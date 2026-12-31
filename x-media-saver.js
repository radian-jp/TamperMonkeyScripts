// ==UserScript==
// @name         X Media Saver 1.2
// @namespace    http://tampermonkey.net/
// @version      1.2
// @description  メディア欄の画像をチェックボックスで選択して一括保存
// @match        https://x.com/*
// @grant        GM_download
// @connect      pbs.twimg.com
// ==/UserScript==

(function () {
    'use strict';

    const APP_TITLE = 'X Media Saver';
    const MAX_CONCURRENT_DOWNLOADS = 3;
    const RUN_DELAY_MS = 100;
    const URL_CHECK_INTERVAL_MS = 500;
    const DRAG_THRESHOLD_PX = 6;      // これ以上動いたらクリックではなく囲み選択とみなす
    const AUTO_SCROLL_EDGE_PX = 50;   // 画面の上下端からこの範囲に入ると自動スクロール
    const AUTO_SCROLL_STEP_PX = 15;

    // スクロールでタイルがDOMから消えても選択を保持できるよう、状態はMapで持つ
    // キーは「投稿ID/画像番号」
    const seenPhotos = new Map();
    const checkedPhotos = new Map();

    let currentUser = null;
    let lastClickedKey = null; // Shift+クリックの範囲選択の起点
    let downloading = false;
    let marquee = null; // 囲み選択中の状態
    let win, progressLabel, progressFill, downloadButton;

    /********************************************************
     * Logger
     ********************************************************/
    function log(...args) {
        console.log(`[${APP_TITLE}]`, ...args);
    }

    /********************************************************
     * 判定（/ユーザー名/media のときだけユーザー名を返す）
     ********************************************************/
    function getMediaPageUser() {
        const m = location.pathname.match(/^\/([^/]+)\/media\/?$/);
        return m ? m[1].toLowerCase() : null;
    }

    /********************************************************
     * 投稿日（投稿IDに含まれる時刻から計算）
     ********************************************************/
    function getPostDate(statusId) {
        const d = new Date(Number((BigInt(statusId) >> 22n) + 1288834974657n));
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    /********************************************************
     * タイルから画像情報を取得
     ********************************************************/
    function getPhoto(item) {
        const link = item.querySelector('a[href*="/photo/"]');
        const img = link?.querySelector('img[src*="pbs.twimg.com/media/"]');
        if (!img) return null;

        const m = link.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)\/photo\/(\d+)/);
        if (!m) return null;

        const [, username, statusId, number] = m;
        const src = new URL(img.src);
        const ext = src.searchParams.get('format') || 'jpg';
        src.search = `?format=${ext}&name=orig`; // 原寸

        return {
            key: `${statusId}/${number}`,
            url: src.href,
            filename: `${username}_${getPostDate(statusId)}_${statusId}_${number}.${ext}`
        };
    }

    /********************************************************
     * チェックボックス
     ********************************************************/
    function setChecked(photo, state) {
        if (state) checkedPhotos.set(photo.key, photo);
        else checkedPhotos.delete(photo.key);
    }

    // 一覧の並び順（投稿の新しい順、同じ投稿内は画像番号順）
    function comparePhotos(a, b) {
        const [idA, numA] = a.key.split('/').map(BigInt);
        const [idB, numB] = b.key.split('/').map(BigInt);
        if (idA !== idB) return idA > idB ? -1 : 1;
        return Number(numA - numB);
    }

    // 2枚の間にある画像（両端を含む）。起点がなければクリックした1枚だけ
    function getPhotosBetween(keyA, keyB) {
        const photos = [...seenPhotos.values()].sort(comparePhotos);
        const b = photos.findIndex(p => p.key === keyB);
        const a = photos.findIndex(p => p.key === keyA);
        if (a < 0) return [photos[b]];
        return photos.slice(Math.min(a, b), Math.max(a, b) + 1);
    }

    function syncCheckbox(item, cb) {
        const key = cb.dataset.xmsKey;
        // 囲み選択中は、離したときの結果を先に表示する
        const checked = marquee?.hits.has(key) ? marquee.state : checkedPhotos.has(key);
        cb.checked = checked;
        item.style.outline = checked ? '3px solid #4c8bf5' : '';
        item.style.outlineOffset = checked ? '-3px' : '';
    }

    function createCheckbox(item) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'xms-check';
        Object.assign(cb.style, {
            position: 'absolute',
            top: '6px',
            right: '6px',
            zIndex: '10',
            width: '20px',
            height: '20px',
            margin: '0',
            cursor: 'pointer'
        });

        // X側のクリック処理（投稿を開く）を動かさない
        ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(ev => {
            cb.addEventListener(ev, e => e.stopPropagation());
        });

        // Shift+クリックで文字選択が始まるのを防ぐ
        cb.addEventListener('mousedown', e => {
            if (e.shiftKey) e.preventDefault();
        });

        cb.addEventListener('click', e => {
            const key = cb.dataset.xmsKey;
            const targets = e.shiftKey ? getPhotosBetween(lastClickedKey, key) : [seenPhotos.get(key)];
            targets.forEach(photo => setChecked(photo, cb.checked));
            lastClickedKey = key;
            refresh();
        });

        item.style.position = 'relative';
        item.appendChild(cb);
        return cb;
    }

    function updateTiles() {
        document.querySelectorAll('[role="listitem"]').forEach(item => {
            const photo = getPhoto(item);
            let cb = item.querySelector('.xms-check');

            if (!photo) {
                if (cb) {
                    cb.remove();
                    item.style.outline = '';
                }
                return;
            }

            seenPhotos.set(photo.key, photo);
            if (!cb) cb = createCheckbox(item);

            // タイルが別の画像に使い回されることがあるため、毎回合わせ直す
            cb.dataset.xmsKey = photo.key;
            syncCheckbox(item, cb);
        });
    }

    /********************************************************
     * 全チェックON/OFF（スクロールして読み込んだ分すべて）
     ********************************************************/
    function setAllChecked(state) {
        updateTiles();
        if (state) seenPhotos.forEach(photo => setChecked(photo, true));
        else checkedPhotos.clear();
        refresh();
    }

    /********************************************************
     * 囲み選択（ドラッグで選択、Ctrl+ドラッグで解除、Escで中止）
     ********************************************************/
    function isInGrid(target) {
        if (!(target instanceof Element) || target.closest('.xms-check, #xms-window')) return false;
        const item = target.closest('[role="listitem"]');
        if (item) return !!getPhoto(item);
        // タイルの隙間
        return [...target.children].some(el => el.matches('[role="listitem"]') && getPhoto(el));
    }

    function startMarquee() {
        marquee.active = true;
        marquee.box = document.createElement('div');
        Object.assign(marquee.box.style, {
            position: 'fixed',
            zIndex: '999998',
            pointerEvents: 'none',
            boxSizing: 'border-box',
            border: `1px solid ${marquee.state ? '#4c8bf5' : '#f55c4c'}`,
            background: marquee.state ? '#4c8bf533' : '#f55c4c33'
        });
        document.body.appendChild(marquee.box);
        marquee.scrollTimer = setInterval(() => {
            const y = marquee.clientY;
            if (y < AUTO_SCROLL_EDGE_PX) window.scrollBy({ top: -AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            else if (y > window.innerHeight - AUTO_SCROLL_EDGE_PX) window.scrollBy({ top: AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            updateMarquee();
        }, 16);
    }

    function updateMarquee() {
        // スクロールしてもずれないよう、ページ全体の座標で比べる
        const x = marquee.clientX + window.scrollX;
        const y = marquee.clientY + window.scrollY;
        const left = Math.min(x, marquee.startX);
        const right = Math.max(x, marquee.startX);
        const top = Math.min(y, marquee.startY);
        const bottom = Math.max(y, marquee.startY);

        Object.assign(marquee.box.style, {
            left: `${left - window.scrollX}px`,
            top: `${top - window.scrollY}px`,
            width: `${right - left}px`,
            height: `${bottom - top}px`
        });

        // 途中で画面外に消えたタイルも判定できるよう、位置を覚えておく
        document.querySelectorAll('.xms-check').forEach(cb => {
            const r = cb.parentElement.getBoundingClientRect();
            marquee.rects.set(cb.dataset.xmsKey, {
                left: r.left + window.scrollX,
                right: r.right + window.scrollX,
                top: r.top + window.scrollY,
                bottom: r.bottom + window.scrollY
            });
        });

        marquee.hits.clear();
        marquee.rects.forEach((r, key) => {
            if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) marquee.hits.add(key);
        });
        refresh();
    }

    function endMarquee(commit) {
        const { active, box, scrollTimer, hits, state } = marquee;
        marquee = null;
        if (!active) return;

        clearInterval(scrollTimer);
        box.remove();
        if (commit) {
            hits.forEach(key => {
                const photo = seenPhotos.get(key);
                if (photo) setChecked(photo, state);
            });
        }
        refresh();
    }

    let suppressClick = false;

    function enableMarquee() {
        window.addEventListener('mousedown', e => {
            suppressClick = false;
            if (marquee) endMarquee(false);
            if (e.button !== 0 || e.shiftKey || !getMediaPageUser() || !isInGrid(e.target)) return;
            marquee = {
                active: false,
                state: !e.ctrlKey,
                startX: e.clientX + window.scrollX,
                startY: e.clientY + window.scrollY,
                clientX: e.clientX,
                clientY: e.clientY,
                rects: new Map(),
                hits: new Set()
            };
        }, true);

        window.addEventListener('mousemove', e => {
            if (!marquee) return;
            if (!(e.buttons & 1)) {
                endMarquee(false);
                return;
            }
            marquee.clientX = e.clientX;
            marquee.clientY = e.clientY;
            if (!marquee.active) {
                const dx = e.clientX + window.scrollX - marquee.startX;
                const dy = e.clientY + window.scrollY - marquee.startY;
                if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
                startMarquee();
            }
            updateMarquee();
        }, true);

        window.addEventListener('mouseup', e => {
            if (!marquee || e.button !== 0) return;
            suppressClick = marquee.active;
            endMarquee(true);
            // clickが発生しなかった場合に、次の操作を巻き込まないようにする
            setTimeout(() => { suppressClick = false; }, 0);
        }, true);

        // ドラッグ直後のクリックで投稿が開くのを防ぐ
        window.addEventListener('click', e => {
            if (!suppressClick) return;
            suppressClick = false;
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);

        window.addEventListener('keydown', e => {
            if (e.key !== 'Escape' || !marquee?.active) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            endMarquee(false);
            suppressClick = true;
        }, true);

        // ブラウザ標準の画像ドラッグと文字選択を止める
        ['dragstart', 'selectstart'].forEach(ev => {
            window.addEventListener(ev, e => {
                if (marquee) e.preventDefault();
            }, true);
        });

        window.addEventListener('blur', () => {
            if (marquee) endMarquee(false);
        });
    }

    /********************************************************
     * ダウンロード
     ********************************************************/
    function downloadByGM(url, name) {
        return new Promise((resolve, reject) => {
            GM_download({
                url,
                name,
                onload: resolve,
                onerror: reject,
                ontimeout: () => reject(new Error('timeout'))
            });
        });
    }

    async function downloadChecked() {
        if (downloading) return;

        const queue = [...checkedPhotos.values()];
        if (!queue.length) {
            alert('画像が選択されていません');
            return;
        }

        const total = queue.length;
        let done = 0;
        let failed = 0;

        const updateProgress = (isDone = false) => {
            progressFill.style.width = `${((done + failed) / total) * 100}%`;
            progressLabel.textContent =
                `${isDone ? 'Completed' : 'Downloading...'} (${done}/${total})` +
                (failed ? ` Failed: ${failed}` : '');
        };

        const worker = async () => {
            while (queue.length) {
                const photo = queue.shift();
                try {
                    await downloadByGM(photo.url, photo.filename);
                    done++;
                } catch (e) {
                    failed++;
                    log('download error', photo.url, e);
                }
                updateProgress();
            }
        };

        downloading = true;
        refresh();
        updateProgress();
        await Promise.all(Array.from({ length: MAX_CONCURRENT_DOWNLOADS }, worker));
        updateProgress(true);
        downloading = false;
        refresh();
    }

    /********************************************************
     * UI
     ********************************************************/
    function createUI() {
        if (win) return;

        win = document.createElement('div');
        win.id = 'xms-window';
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

        const header = document.createElement('div');
        header.textContent = APP_TITLE;
        Object.assign(header.style, {
            padding: '6px 8px',
            color: '#fff',
            background: '#1591dca0',
            cursor: 'grab',
            userSelect: 'none'
        });
        win.appendChild(header);

        const body = document.createElement('div');
        Object.assign(body.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '8px'
        });
        win.appendChild(body);

        const addButton = (label, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            Object.assign(b.style, {
                padding: '8px 10px',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                background: '#4bb8faa0',
                color: '#fff',
                userSelect: 'none'
            });
            b.addEventListener('click', onClick);
            body.appendChild(b);
            return b;
        };

        addButton('All Check On', () => setAllChecked(true));
        addButton('All Check Off', () => setAllChecked(false));
        downloadButton = addButton('Download', downloadChecked);

        const hint = document.createElement('div');
        hint.textContent = 'ドラッグ: 囲んで選択\nCtrl+ドラッグ: 囲んで解除\nShift+クリック: 間を選択';
        Object.assign(hint.style, { whiteSpace: 'pre-line', fontSize: '11px', userSelect: 'none' });
        body.insertBefore(hint, downloadButton);

        const progressContainer = document.createElement('div');
        progressContainer.style.padding = '0 8px 8px 8px';
        progressLabel = document.createElement('div');
        progressLabel.style.marginBottom = '4px';
        const progressBar = document.createElement('div');
        Object.assign(progressBar.style, {
            height: '8px',
            background: '#fff3',
            borderRadius: '4px',
            overflow: 'hidden'
        });
        progressFill = document.createElement('div');
        Object.assign(progressFill.style, { width: '0%', height: '100%', background: '#4bb8fa' });
        progressBar.appendChild(progressFill);
        progressContainer.append(progressLabel, progressBar);
        win.appendChild(progressContainer);

        document.body.appendChild(win);
        enableDrag(header);
    }

    function enableDrag(header) {
        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        header.addEventListener('mousedown', e => {
            dragging = true;
            const rect = win.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
        });
        document.addEventListener('mousemove', e => {
            if (!dragging) return;
            win.style.left = `${e.clientX - offsetX}px`;
            win.style.top = `${e.clientY - offsetY}px`;
            win.style.right = 'auto';
            win.style.bottom = 'auto';
        });
        document.addEventListener('mouseup', () => {
            dragging = false;
        });
    }

    function refresh() {
        document.querySelectorAll('.xms-check').forEach(cb => {
            syncCheckbox(cb.parentElement, cb);
        });
        downloadButton.textContent = `Download (${checkedPhotos.size})`;
        downloadButton.disabled = downloading;
        downloadButton.style.opacity = downloading ? '0.5' : '1';
    }

    /********************************************************
     * 実行
     ********************************************************/
    function run() {
        const user = getMediaPageUser();

        // 画像を開いている間など、メディア欄以外では隠すだけ（選択は保持）
        if (!user) {
            if (win) win.style.display = 'none';
            return;
        }

        createUI();
        if (!win.isConnected) document.body.appendChild(win);
        win.style.display = 'block';

        // 別ユーザーのメディア欄に移ったら選択をリセット
        if (user !== currentUser) {
            currentUser = user;
            seenPhotos.clear();
            checkedPhotos.clear();
            lastClickedKey = null;
            log('Media page:', user);
        }

        updateTiles();
        refresh();
    }

    /********************************************************
     * DOM変化・URL変化の監視（SPA対応）
     ********************************************************/
    let runTimer = null;

    function scheduleRun() {
        if (runTimer) return;
        runTimer = setTimeout(() => {
            runTimer = null;
            run();
        }, RUN_DELAY_MS);
    }

    // パネル自身の変化には反応しない（反応すると更新が無限に続く）
    new MutationObserver(records => {
        if (records.some(r => !win?.contains(r.target))) scheduleRun();
    }).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['href', 'src']
    });

    let lastUrl = location.href;
    setInterval(() => {
        if (location.href === lastUrl) return;
        lastUrl = location.href;
        run();
    }, URL_CHECK_INTERVAL_MS);

    enableMarquee();
    run();

})();
