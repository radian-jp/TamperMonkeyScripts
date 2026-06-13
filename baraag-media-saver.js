// ==UserScript==
// @name         Baraag Media Saver 1.4
// @namespace    http://tampermonkey.net/
// @version      1.4
// @description  メディア保存 + Spoiler自動解除
// @match        https://baraag.net/*
// @grant        GM_download
// ==/UserScript==

(function () {
    'use strict';

    const APP_TITLE = 'Baraag Media Saver';
    const MAX_CONCURRENT_DOWNLOADS = 3;
    const DOWNLOAD_RETRY_DELAY_MS = 100;
    let progressBar, progressLabel;

    /********************************************************
     * Logger
     ********************************************************/
    function log(...args) {
        console.log(`[${APP_TITLE}]`, ...args);
    }

    /********************************************************
     * URL監視（SPA対応）
     ********************************************************/
    let currentUrl = location.href;

    function observeUrlChange(callback) {

        const pushState = history.pushState;
        const replaceState = history.replaceState;

        history.pushState = function () {
            pushState.apply(this, arguments);
            window.dispatchEvent(new Event('locationchange'));
        };

        history.replaceState = function () {
            replaceState.apply(this, arguments);
            window.dispatchEvent(new Event('locationchange'));
        };

        window.addEventListener('popstate', () => {
            window.dispatchEvent(new Event('locationchange'));
        });

        window.addEventListener('locationchange', () => {
            if (currentUrl !== location.href) {
                currentUrl = location.href;
                log('URL Changed:', currentUrl);

                setTimeout(() => {
                    callback();
                }, 300);
            }
        });
    }

    /********************************************************
     * 判定
     ********************************************************/
    function isMediaPage() {
        return /^\/@[^\/]+\/media$/.test(location.pathname);
    }

    /********************************************************
     * 日付
     ********************************************************/
    function formatDate(dateStr) {

        const d = new Date(dateStr);

        if (isNaN(d)) return 'unknown-date';

        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');

        return `${yyyy}-${mm}-${dd}`;
    }

    /********************************************************
     * mediaページ username
     ********************************************************/
    function getUsername() {
        const m = location.pathname.match(/^\/@([^\/]+)\/media$/);
        return m ? m[1] : 'unknown';
    }

    /********************************************************
     * status ID
     ********************************************************/
    function getStatusId(url) {

        if (!url) return null;

        if (url.includes('media.baraag.net')) {
            const m = url.match(/media_attachments\/files\/(\d+)\/original\//);
            return m ? m[1] : null;
        }

        const m = url.match(/\/(\d+)$/);
        return m ? m[1] : null;
    }

    /********************************************************
     * 投稿日取得
     ********************************************************/
    async function getPostDate(id) {

        if (!id) return 'unknown-date';

        try {

            const res = await fetch(`https://baraag.net/api/v1/statuses/${id}`);
            const json = await res.json();

            if (json?.created_at) {
                return formatDate(json.created_at);
            }

        } catch (e) {
            log(e);
        }

        return 'unknown-date';
    }

    /********************************************************
     * /media チェックボックス
     ********************************************************/
    function addCheckboxes() {

        if (!isMediaPage()) return;

        document.querySelectorAll('.media-gallery__item').forEach(item => {

            if (item.dataset.chkDone) return;

            const link = item.querySelector('.media-gallery__item-thumbnail');

            if (!link) return;

            item.dataset.chkDone = '1';

            const cb = document.createElement('input');

            cb.type = 'checkbox';
            cb.className = 'baraag-check';

            cb.style.position = 'absolute';
            cb.style.top = '6px';
            cb.style.right = '6px';
            cb.style.transform = 'scale(1.2)';
            cb.style.zIndex = '99999';

            item.style.position = 'relative';

            item.appendChild(cb);
        });
    }

    /********************************************************
     * /media 全チェックON/OFF
     ********************************************************/
    function setAllChecked(state) {

        document.querySelectorAll('.baraag-check')
            .forEach(cb => cb.checked = state);
    }

    /********************************************************
     * /media 選択範囲チェックON/OFF
     ********************************************************/
    function setSelectionChecked(state) {
        const selection = window.getSelection();
        if (selection.rangeCount === 0) return;

        const range = selection.getRangeAt(0);

        document.querySelectorAll('.media-gallery__item').forEach(item => {
            // 要素が選択範囲内にあるか（開始地点と終了地点を比較）
            if (range.comparePoint(item, 0) === 0 ||
                (range.startContainer.contains(item) || item.contains(range.startContainer)) ||
                (range.endContainer.contains(item) || item.contains(range.endContainer))) {

                const cb = item.querySelector('.baraag-check');
                if (cb) cb.checked = state;
            }
        });
    }

    /********************************************************
     * ダウンロード制御
     ********************************************************/
    function createDownloadQueue(limit) {
        let active = 0;
        const queue = [];

        function next() {
            if (active >= limit) return;

            const task = queue.shift();
            if (!task) return;

            active++;

            Promise.resolve()
                .then(task)
                .catch(() => {})
                .finally(() => {
                    active--;
                    setTimeout(next, DOWNLOAD_RETRY_DELAY_MS);
                });
        }

        return function enqueue(task) {
            queue.push(task);
            next();
        };
    }

    const enqueueDownload = createDownloadQueue(MAX_CONCURRENT_DOWNLOADS);

    function downloadByGM(url, name) {
        return new Promise((resolve, reject) => {
            try {
                GM_download({
                    url,
                    name,
                    onload: resolve,
                    onerror: reject,
                    ontimeout: reject
                });
            } catch (e) {
                reject(e);
            }
        });
    }

    /********************************************************
     * /media DL
     ********************************************************/
    async function downloadChecked() {

        const username = getUsername();

        const items = [...document.querySelectorAll('.media-gallery__item')];
        const targetItems = items.filter(item => item.querySelector('.baraag-check')?.checked);

        if (!targetItems.length) {
            alert('メディアが選択されていません');
            return;
        }

        const totalCount = targetItems.length;
        let completedCount = 0;

        // 進捗表示更新関数
        const updateProgress = (isDone = false) => {
            const percentage = (completedCount / totalCount) * 100;
            document.getElementById('baraag-progress-fill').style.width = `${percentage}%`;
            progressLabel.textContent = isDone
                ? `Completed (${completedCount}/${totalCount})`
                : `Downloading... (${completedCount}/${totalCount})`;
        };

        updateProgress();

        for (const item of targetItems) {

            const article = item.closest('article');
            const imageId = article?.dataset.id || 'unknown-post';
            const link = item.querySelector('.media-gallery__item-thumbnail');
            if (!link) continue;

            try {
                // 動画または画像のURL取得
                const video = link.querySelector('video');
                let url;

                if (video) {
                    url = video.src;
                } else {
                    const img = link.querySelector('img');
                    if (!img?.src) continue;
                    url = img.src
                        .replace('/small/', '/original/')
                        .replace(/\/static\/[^/]+\//, '/');
                }

                const file = url.split('/').pop().split('?')[0];

                const statusId = getStatusId(link.href);
                const date = await getPostDate(statusId);

                const ext = file.match(/\.[^.]+$/)?.[0] || '';

                const filename =
                      `${username}_${date}_${imageId}${ext}`;

                enqueueDownload(async () => {
                    await downloadByGM(url, filename);
                    completedCount++;
                    updateProgress(completedCount === totalCount);
                });

            } catch (e) {
                log('download error', e);
            }
        }
    }

    /********************************************************
     * 通常ページ Saveボタン
     ********************************************************/
    function addSaveButtons() {

        if (isMediaPage()) return;

        // 画像または動画のコンテナ要素を対象にする
        const mediaContainers = document.querySelectorAll('.media-gallery__item');

        mediaContainers.forEach(container => {

            if (container.dataset.saveDone) return;

            // 動画か画像かを判定
            const video = container.querySelector('video');
            const img = container.querySelector('img');
            const targetMedia = video || img;

            if (!targetMedia) return;

            // URL取得ロジック
            let mediaUrl = '';
            if (video) {
                mediaUrl = video.src;
            } else if (img && img.src.includes('media_attachments')) {
                mediaUrl = img.src
                    .replace('/small/', '/original/')
                    .replace(/\/static\/[^/]+\//, '/');
            } else {
                return;
            }

            container.dataset.saveDone = '1';

            const article = container.closest('article');

            let username = 'unknown';
            let datetime = 'unknown-date';

            if (article) {
                const account = article.querySelector('.display-name__account');
                const time = article.querySelector('time');

                if (account) {
                    username = account.textContent
                        .trim()
                        .replace('@', '')
                        .replace(/[\\/:*?"<>|]/g, '_');
                }

                if (time) {
                    datetime = formatDate(time.getAttribute('datetime'));
                }
            }

            // ID抽出とファイル名生成
            // files/以降の数値を抽出
            const idMatch = mediaUrl.match(/files\/([^/]+(?:\/[^/]+)*)\/(original|small)\//);
            const imageId = idMatch ? idMatch[1].replace(/\//g, '') : 'unknown-id';
            const ext = mediaUrl.split('.').pop().split('?')[0] || 'jpg';
            const filename = `${username}_${datetime}_${imageId}.${ext}`;

            // ボタン作成
            const btn = document.createElement('button');
            btn.textContent = 'Save';
            Object.assign(btn.style, {
                position: 'absolute',
                top: '6px',
                left: '6px',
                zIndex: '99999',
                background: 'rgba(0,0,0,0.5)',
                color: '#fff',
                border: 'none',
                padding: '6px 10px',
                borderRadius: '5px',
                cursor: 'pointer',
                fontSize: '12px'
            });

            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                enqueueDownload(() => downloadByGM(mediaUrl, filename));
            };

            container.style.position = 'relative';
            container.appendChild(btn);
        });
    }

    /********************************************************
     * Spoiler解除
     ********************************************************/
    function revealSpoiler() {

        if (isMediaPage()) {

            document.querySelectorAll('.media-gallery__item').forEach(item => {

                if (item.dataset.SpoilerDone) return;

                const overlay = item.querySelector('.media-gallery__item__overlay');

                if (!overlay) return;

                const link = item.querySelector('.media-gallery__item-thumbnail');

                if (!link) return;

                item.dataset.SpoilerDone = '1';

                link.click();
            });

        } else {

            document.querySelectorAll('.spoiler-button__overlay')
                .forEach(btn => {

                btn.click();

                setTimeout(() => {
                    btn.remove();
                }, 50);
            });
        }
    }

    /********************************************************
     * UI
     ********************************************************/
    let uiCreated = false;

    function createUI() {

        if (uiCreated) return;

        uiCreated = true;

        const win = document.createElement('div');
        win.id = 'baraag-tools-window';
        Object.assign(win.style, {
            position: 'fixed',
            right: '20px',
            bottom: '20px',
            zIndex: '999999',
            width: '180px',
            background: '#2c5ead50',
            backdropFilter: 'blur(6px)',
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: '10px',
            boxShadow: '0 6px 20px rgba(0,0,0,0.4)',
            overflow: 'hidden',
            fontFamily: 'sans-serif',
            fontSize: '12px',
            fontWeight: 'bold'
        });
        document.body.appendChild(win);

        const header = document.createElement('div');
        Object.assign(header.style, {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '6px 8px',
            color: '#fff',
            background: '#1591dca0',
            cursor: 'grab',
            userSelect: 'none'
        });
        const title = document.createElement('div');
        title.textContent = APP_TITLE;
        header.appendChild(title);

        win.appendChild(header);

        const body = document.createElement('div');
        Object.assign(body.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '8px'
        });
        body.innerHTML = `
            <button id="on">All Check On</button>
            <button id="off">All Check Off</button>
            <button id="sel-on">Selection Check On</button>
            <button id="sel-off">Selection Check Off</button>
            <button id="dl">Download</button>
        `;
        body.querySelectorAll('button').forEach(b => {
            Object.assign(b.style, {
                padding: '8px 10px',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                background: '#4bb8faa0',
                color: '#fff'
            });
        });

        win.appendChild(body);

        // プログレスバーUIの生成
        const progressContainer = document.createElement('div');
        Object.assign(progressContainer.style, { padding: '0 8px 8px 8px' });
        progressLabel = document.createElement('div');
        progressLabel.style.marginBottom = '4px';
        progressLabel.textContent = ''; // 初期状態は文字無し
        progressBar = document.createElement('div');
        Object.assign(progressBar.style, {
            width: '100%',
            height: '8px',
            background: '#fff3',
            borderRadius: '4px',
            overflow: 'hidden'
        });
        const progressFill = document.createElement('div');
        progressFill.id = 'baraag-progress-fill';
        Object.assign(progressFill.style, { width: '0%', height: '100%', background: '#4bb8fa' });
        progressBar.appendChild(progressFill);
        progressContainer.appendChild(progressLabel);
        progressContainer.appendChild(progressBar);
        win.appendChild(progressContainer);

        // イベントバインド
        body.querySelector('#on').onclick = () => setAllChecked(true);
        body.querySelector('#off').onclick = () => setAllChecked(false);
        body.querySelector('#sel-on').onclick = () => setSelectionChecked(true);
        body.querySelector('#sel-off').onclick = () => setSelectionChecked(false);
        body.querySelector('#dl').onclick = () => downloadChecked();

        /**********************
         * Drag
         **********************/
        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        header.addEventListener('mousedown', (e) => {

            dragging = true;

            const rect = win.getBoundingClientRect();

            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
        });

        document.addEventListener('mousemove', (e) => {

            if (!dragging) return;

            win.style.left =
                `${e.clientX - offsetX}px`;

            win.style.top =
                `${e.clientY - offsetY}px`;

            win.style.right = 'auto';
            win.style.bottom = 'auto';
        });

        document.addEventListener('mouseup', () => {
            dragging = false;
        });
    }

    function updateUIVisibility() {

        const ui = document.getElementById('baraag-tools-window');

        if (!ui) return;

        ui.style.display = isMediaPage()
            ? 'block'
        : 'none';
    }

    /********************************************************
     * observer
     ********************************************************/
    let observer = null;

    function startObserver() {

        if (observer) {
            observer.disconnect();
        }

        observer = new MutationObserver(() => {
            run();
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });

        log('Observer Started');
    }

    /********************************************************
     * 実行
     ********************************************************/
    function run() {
        createUI();
        updateUIVisibility();
        addCheckboxes();
        addSaveButtons();
        revealSpoiler();
    }

    /********************************************************
     * 初期化
     ********************************************************/
    function initialize() {
        log('Initialize');
        run();
        startObserver();
    }

    initialize();

    /********************************************************
     * URL変更検知
     ********************************************************/
    observeUrlChange(() => {
        log('Reinitialize');
        initialize();
    });

})();