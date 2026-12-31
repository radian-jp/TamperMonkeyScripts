// ==UserScript==
// @name         Misskey Media Saver 1.4
// @namespace    http://tampermonkey.net/
// @version      1.4
// @description  メディアのチェックボックス一括保存
// @match        https://misskey.io/*
// @match        https://misskey.art/*
// @match        https://sushi.ski/*
// @match        https://misskey.design/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const APP_TITLE = 'Misskey Media Saver';
    const MAX_CONCURRENT_DOWNLOADS = 3;
    let checkedNotes = new Map();
    let progressBar, progressLabel;

    /********************************************************
     * UI生成
     ********************************************************/
    let uiCreated = false;
    let win, body;

    function createUI() {
        if (uiCreated) return;
        uiCreated = true;

        win = document.createElement('div');
        win.id = 'misskey-tools-window';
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

        body = document.createElement('div');
        Object.assign(body.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '8px'
        });
        body.innerHTML = `
            <button id="mk-on">All Check On</button>
            <button id="mk-off">All Check Off</button>
            <button id="mk-sel-on">Selection Check On</button>
            <button id="mk-sel-off">Selection Check Off</button>
            <button id="mk-dl">Download</button>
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
        progressFill.id = 'mk-progress-fill';
        Object.assign(progressFill.style, { width: '0%', height: '100%', background: '#4bb8fa' });

        progressBar.appendChild(progressFill);
        progressContainer.appendChild(progressLabel);
        progressContainer.appendChild(progressBar);
        win.appendChild(progressContainer);

        // イベントバインド
        body.querySelector('#mk-on').onclick = () => setAllChecked(true);
        body.querySelector('#mk-off').onclick = () => setAllChecked(false);
        // 選択範囲内のチェック操作イベント
        body.querySelector('#mk-sel-on').onclick = () => setSelectionChecked(true);
        body.querySelector('#mk-sel-off').onclick = () => setSelectionChecked(false);
        body.querySelector('#mk-dl').onclick = () => downloadChecked();

        /**********************
         * ドラッグ移動
         **********************/
        let dragging = false;
        let offsetX = 0;
        let offsetY = 0;

        header.addEventListener('mousedown', (e) => {
            dragging = true;
            const rect = win.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            header.style.cursor = 'grabbing';
        });

        document.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            win.style.left = `${e.clientX - offsetX}px`;
            win.style.top = `${e.clientY - offsetY}px`;
            win.style.right = 'auto';
            win.style.bottom = 'auto';
        });

        document.addEventListener('mouseup', () => {
            dragging = false;
            header.style.cursor = 'grab';
        });
    }

    /********************************************************
     * ノートID抽出ロジック
     ********************************************************/
    function findNoteId(el) {
        const note = el.closest('[data-note-id]');
        if (note?.dataset?.noteId) return note.dataset.noteId;

        const aTimeline = el.closest('article')?.querySelector('a[href*="/notes/"]');
        if (aTimeline) {
            const m = aTimeline.href.match(/\/notes\/([a-zA-Z0-9]+)/);
            if (m) return m[1];
        }

        const aGallery = el.closest('a[href*="/notes/"]');
        if (aGallery) {
            const m = aGallery.href.match(/\/notes\/([a-zA-Z0-9]+)/);
            if (m) return m[1];
        }

        return null;
    }

    /********************************************************
     * チェックボックスの一括操作
     ********************************************************/
    function setAllChecked(state) {
        document.querySelectorAll('input[type="checkbox"][data-mk-cb]').forEach(cb => {
            if (cb.checked !== state) {
                cb.checked = state;
                // changeイベントを手動で発火させてMapの更新処理を走らせる
                cb.dispatchEvent(new Event('change'));
            }
        });
    }

    // 選択範囲内のチェックボックスのみを操作する関数
    function setSelectionChecked(state) {
        const selection = window.getSelection();
        if (selection.rangeCount === 0) return;
        const range = selection.getRangeAt(0);
        document.querySelectorAll('input[type="checkbox"][data-mk-cb]').forEach(cb => {
            // チェックボックスが選択範囲内に含まれているか確認
            if (range.intersectsNode(cb)) {
                if (cb.checked !== state) {
                    cb.checked = state;
                    cb.dispatchEvent(new Event('change'));
                }
            }
        });
    }

    /********************************************************
     * API通信 & ダウンロードコア
     ********************************************************/
    async function fetchNoteDetail(noteId) {
        const api = `${location.origin}/api/notes/show`;
        const res = await fetch(api, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ noteId })
        });
        if (!res.ok) throw new Error('API ERROR');
        return await res.json();
    }

    async function saveBlob(url, filename) {
        const res = await fetch(url);
        if (!res.ok) throw new Error('FETCH ERROR');
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { URL.revokeObjectURL(blobUrl); }, 3000);
    }

    function sanitizeFilename(name) {
        return name.replace(/[\\/:*?"<>|]/g, '_');
    }

    function createLimiter(max) {
        let active = 0;
        const queue = [];
        const next = () => {
            if (active >= max || queue.length === 0) return;
            active++;
            const { task, resolve, reject } = queue.shift();
            Promise.resolve()
                .then(task)
                .then(resolve, reject)
                .finally(() => {
                    active--;
                    next();
                });
        };
        return task => new Promise((resolve, reject) => {
            queue.push({ task, resolve, reject });
            next();
        });
    }

    async function downloadChecked() {
        const noteIds = [...checkedNotes.keys()];
        if (!noteIds.length) {
            alert('メディアが選択されていません');
            return;
        }

        // ダウンロード対象をカウント
        let targetFiles = [];
        for (const [noteId, urls] of checkedNotes.entries()) {
            targetFiles.push(...urls);
        }
        const totalCount = targetFiles.length;
        let completedCount = 0;

        // 進捗更新用関数
        const updateProgress = (isDone = false) => {
            const percentage = (completedCount / totalCount) * 100;
            document.getElementById('mk-progress-fill').style.width = `${percentage}%`;
            progressLabel.textContent = isDone
                ? `Completed (${completedCount}/${totalCount})`
                : `Downloading... (${completedCount}/${totalCount})`;
        };

        const limit = createLimiter(MAX_CONCURRENT_DOWNLOADS);
        const tasks = [];

        for (const noteId of noteIds) {
            try {
                const noteDetail = await fetchNoteDetail(noteId);
                const files = noteDetail.files || [];
                const allowedUrls = checkedNotes.get(noteId) || [];

                const authorName = sanitizeFilename(noteDetail.user.username);

                const postDate = new Date(noteDetail.createdAt);
                const yyyy = postDate.getFullYear();
                const mm = String(postDate.getMonth() + 1).padStart(2, '0');
                const dd = String(postDate.getDate()).padStart(2, '0');
                const formattedDate = `${yyyy}-${mm}-${dd}`;

                let mediaCounter = 0;

                for (let i = 0; i < files.length; i++) {
                    const f = files[i];

                    // imageまたはvideoを対象にする
                    const isImage = f.type?.startsWith('image/');
                    const isVideo = f.type?.startsWith('video/');
                    if (!isImage && !isVideo) continue;

                    mediaCounter++;

                    const isChecked = allowedUrls.some(src =>
                        (f.url && src.includes(f.url)) ||
                        (f.thumbnailUrl && src.includes(f.thumbnailUrl)) ||
                        (f.webpUrl && src.includes(f.webpUrl)) ||
                        src.includes(f.id)
                    );

                    if (!isChecked) continue;

                    const ext = (f.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
                    const filename = `${authorName}_${formattedDate}_${noteId}_${mediaCounter}.${ext}`;

                    // タスク実行時に完了数をカウントアップしUI更新
                    tasks.push(limit(async () => {
                        await saveBlob(f.url, filename);
                        completedCount++;
                        updateProgress();
                    }));
                }
            } catch (e) {
                console.error('SAVE FAIL', noteId, e);
            }
        }

        await Promise.all(tasks);
        updateProgress(true); // 全完了後にCompleted表示
    }

    /********************************************************
     * チェックボックスインジェクション
     ********************************************************/
    function addCheckboxes() {
        document.querySelectorAll('img').forEach(img => {
            if (img.dataset.mk) return;
            if (img.width < 80 || img.height < 80) return;
            if (img.src.includes('/emoji/') || img.src.includes('/avatar/')) return;

            const noteId = findNoteId(img);
            if (!noteId) return;

            img.dataset.mk = '1';

            const wrap = document.createElement('div');
            Object.assign(wrap.style, { position: 'relative', display: 'inline-block' });
            img.parentNode.insertBefore(wrap, img);
            wrap.appendChild(img);

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.dataset.mkCb = '1'; // 一括制御用のカスタム属性
            Object.assign(cb.style, {
                position: 'absolute', top: '6px', left: '6px', zIndex: 99999,
                width: '20px', height: '20px', cursor: 'pointer'
            });

            ['mousedown', 'mouseup', 'pointerdown'].forEach(ev => {
                cb.addEventListener(ev, e => { e.stopPropagation(); }, true);
            });
            cb.addEventListener('click', e => { e.stopPropagation(); }, true);
            wrap.appendChild(cb);

            cb.addEventListener('change', () => {
                let urls = checkedNotes.get(noteId) || [];
                if (cb.checked) {
                    if (!urls.includes(img.src)) urls.push(img.src);
                    checkedNotes.set(noteId, urls);
                    img.style.outline = '3px solid #4c8bf5';
                    img.style.outlineOffset = '-3px';
                } else {
                    urls = urls.filter(src => src !== img.src);
                    if (urls.length === 0) checkedNotes.delete(noteId);
                    else checkedNotes.set(noteId, urls);
                    img.style.outline = '';
                    img.style.outlineOffset = '';
                }
            });
        });
    }

    /********************************************************
     * 初期実行 ＆ 監視ループ
     ********************************************************/
    function run() {
        createUI();
        addCheckboxes();
    }

    run();

    // DOM変化の監視
    new MutationObserver(run).observe(document.body, { childList: true, subtree: true });

    /********************************************************
     * SPA用 画面遷移時リセットロジック
     ********************************************************/
    let lastUrl = location.href;
    const pushStateOrg = history.pushState;
    history.pushState = function () {
        pushStateOrg.apply(this, arguments);
        checkUrlChange();
    };
    const replaceStateOrg = history.replaceState;
    history.replaceState = function () {
        replaceStateOrg.apply(this, arguments);
        checkUrlChange();
    };
    window.addEventListener('popstate', checkUrlChange);

    function checkUrlChange() {
        if (location.href !== lastUrl) {
            lastUrl = location.href;
            checkedNotes = new Map();
            // 画面遷移時は画面上の全チェックボックスの見た目も一応リセット
            document.querySelectorAll('input[type="checkbox"][data-mk-cb]').forEach(cb => cb.checked = false);
            console.log('【Saver】画面遷移を検知したため、チェック状態をクリアしました。', lastUrl);
        }
    }

})();