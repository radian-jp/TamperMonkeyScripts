// ==UserScript==
// @name         Misskey Media Saver 1.5
// @namespace    http://tampermonkey.net/
// @version      1.5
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
    const DRAG_THRESHOLD_PX = 6;      // これ以上動いたらクリックではなく囲み選択とみなす
    const AUTO_SCROLL_EDGE_PX = 50;   // 表示領域の上下端からこの範囲に入ると自動スクロール
    const AUTO_SCROLL_STEP_PX = 15;
    let checkedNotes = new Map();
    const checkboxInfo = new WeakMap(); // チェックボックス → { noteId, img }
    let lastClicked = null; // Shift+クリックの範囲選択の起点
    let marquee = null;     // 囲み選択中の状態
    let progressBar, progressLabel, downloadButton;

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
            <div id="mk-hint">ドラッグ: 囲んで選択<br>Ctrl+ドラッグ: 囲んで解除<br>Shift+クリック: 間を選択</div>
            <button id="mk-dl">Download (0)</button>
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

        Object.assign(body.querySelector('#mk-hint').style, { fontSize: '11px', lineHeight: '1.4', userSelect: 'none' });
        downloadButton = body.querySelector('#mk-dl');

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
     * チェック状態の管理
     ********************************************************/
    function getCheckboxes() {
        return [...document.querySelectorAll('input[type="checkbox"][data-mk-cb]')];
    }

    function isChecked(cb) {
        const { noteId, img } = checkboxInfo.get(cb);
        return checkedNotes.get(noteId)?.includes(img.src) ?? false;
    }

    function setChecked(cb, state) {
        const { noteId, img } = checkboxInfo.get(cb);
        const urls = (checkedNotes.get(noteId) || []).filter(src => src !== img.src);
        if (state) urls.push(img.src);
        if (urls.length) checkedNotes.set(noteId, urls);
        else checkedNotes.delete(noteId);
    }

    // チェックボックスと枠線を選択状態に合わせる
    function refresh() {
        getCheckboxes().forEach(cb => {
            // 囲み選択中は、離したときの結果を先に表示する
            const checked = marquee?.hits.has(cb) ? marquee.state : isChecked(cb);
            const { img } = checkboxInfo.get(cb);
            cb.checked = checked;
            img.style.outline = checked ? '3px solid #4c8bf5' : '';
            img.style.outlineOffset = checked ? '-3px' : '';
        });

        let count = 0;
        checkedNotes.forEach(urls => { count += urls.length; });
        downloadButton.textContent = `Download (${count})`;
    }

    function setAllChecked(state) {
        getCheckboxes().forEach(cb => setChecked(cb, state));
        refresh();
    }

    // 2つの間にあるチェックボックス（両端を含む）。起点がなければクリックした1つだけ
    function getCheckboxesBetween(from, to) {
        const all = getCheckboxes();
        const a = all.indexOf(from);
        const b = all.indexOf(to);
        if (a < 0) return [to];
        return all.slice(Math.min(a, b), Math.max(a, b) + 1);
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
    // アイコン・絵文字・リンクのプレビューなど、添付画像ではないものを除く
    function isAttachedImage(img) {
        // アイコンと、その上に重なる飾り（プロフィールへのリンク内、または span._noSelect 内にある）
        if (img.closest('a[href^="/@"], span._noSelect')) return false;
        // URLのプレビュー
        if (img.closest('a[rel~="nofollow"]')) return false;
        // 絵文字（:name: 形式のaltを持つもの、またはURLで判別できるもの）
        if (/^:[^:\s]+:$/.test(img.alt)) return false;
        return !/\/avatar\/|\/emoji\/|[?&]emoji=1|\/twemoji\/|\/fluent-emoji/.test(img.src);
    }

    function addCheckboxes() {
        document.querySelectorAll('img').forEach(img => {
            if (img.dataset.mk) return;
            if (img.width < 80 || img.height < 80) return;
            if (!isAttachedImage(img)) return;

            const noteId = findNoteId(img);
            if (!noteId) return;

            img.dataset.mk = '1';

            const wrap = document.createElement('div');
            wrap.dataset.mkWrap = '1';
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
            // Shift+クリックで文字選択が始まるのを防ぐ
            cb.addEventListener('mousedown', e => {
                if (e.shiftKey) e.preventDefault();
            });
            cb.addEventListener('click', e => {
                e.stopPropagation();
                const targets = e.shiftKey ? getCheckboxesBetween(lastClicked, cb) : [cb];
                const state = cb.checked;
                targets.forEach(target => setChecked(target, state));
                lastClicked = cb;
                refresh();
            });
            checkboxInfo.set(cb, { noteId, img });
            wrap.appendChild(cb);
        });
    }

    /********************************************************
     * 囲み選択（ドラッグで選択、Ctrl+ドラッグで解除、Escで中止）
     ********************************************************/
    function canStartMarquee(target) {
        if (!(target instanceof Element) || target.closest('[data-mk-cb], #misskey-tools-window')) return false;
        if (target.closest('[data-mk-wrap]')) return true;
        // ファイル一覧のタイル、またはタイルの隙間
        const grid = target.closest('a[href*="/notes/"]')?.parentElement ?? target;
        return [...grid.children].some(el => el.matches('a[href*="/notes/"]') && el.querySelector('[data-mk-cb]'));
    }

    // Misskeyはページ全体ではなく内側の要素がスクロールする
    function findScroller(el) {
        for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
            if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e;
        }
        return document.scrollingElement;
    }

    function getViewRange(scroller) {
        if (scroller === document.scrollingElement) return { top: 0, bottom: window.innerHeight };
        const r = scroller.getBoundingClientRect();
        return { top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) };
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
            const { scroller, clientY } = marquee;
            const view = getViewRange(scroller);
            if (clientY < view.top + AUTO_SCROLL_EDGE_PX) scroller.scrollBy({ top: -AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            else if (clientY > view.bottom - AUTO_SCROLL_EDGE_PX) scroller.scrollBy({ top: AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            updateMarquee();
        }, 16);
    }

    function updateMarquee() {
        // スクロールしてもずれないよう、スクロール量を足した座標で比べる
        const { scrollLeft, scrollTop } = marquee.scroller;
        const x = marquee.clientX + scrollLeft;
        const y = marquee.clientY + scrollTop;
        const left = Math.min(x, marquee.startX);
        const right = Math.max(x, marquee.startX);
        const top = Math.min(y, marquee.startY);
        const bottom = Math.max(y, marquee.startY);

        Object.assign(marquee.box.style, {
            left: `${left - scrollLeft}px`,
            top: `${top - scrollTop}px`,
            width: `${right - left}px`,
            height: `${bottom - top}px`
        });

        marquee.hits.clear();
        getCheckboxes().forEach(cb => {
            const r = cb.parentElement.getBoundingClientRect();
            if (r.left + scrollLeft < right && r.right + scrollLeft > left &&
                r.top + scrollTop < bottom && r.bottom + scrollTop > top) marquee.hits.add(cb);
        });
        refresh();
    }

    function endMarquee(commit) {
        const { active, box, scrollTimer, hits, state } = marquee;
        marquee = null;
        if (!active) return;

        clearInterval(scrollTimer);
        box.remove();
        if (commit) hits.forEach(cb => setChecked(cb, state));
        refresh();
    }

    let suppressClick = false;

    function enableMarquee() {
        window.addEventListener('mousedown', e => {
            suppressClick = false;
            if (marquee) endMarquee(false);
            if (e.button !== 0 || e.shiftKey || !canStartMarquee(e.target)) return;
            const scroller = findScroller(e.target);
            marquee = {
                active: false,
                state: !e.ctrlKey,
                scroller,
                startX: e.clientX + scroller.scrollLeft,
                startY: e.clientY + scroller.scrollTop,
                clientX: e.clientX,
                clientY: e.clientY,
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
                const dx = e.clientX + marquee.scroller.scrollLeft - marquee.startX;
                const dy = e.clientY + marquee.scroller.scrollTop - marquee.startY;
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

        // ドラッグ直後のクリックでノートや画像が開くのを防ぐ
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
     * 初期実行 ＆ 監視ループ
     ********************************************************/
    function run() {
        createUI();
        addCheckboxes();
    }

    run();
    enableMarquee();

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
            if (marquee) endMarquee(false);
            checkedNotes = new Map();
            lastClicked = null;
            // 画面上のチェックボックスと枠線の見た目もリセット
            refresh();
            console.log('【Saver】画面遷移を検知したため、チェック状態をクリアしました。', lastUrl);
        }
    }

})();