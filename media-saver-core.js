/**
 * Media Saver 共通処理 2.0
 *
 * 画像の選択（チェックボックス・囲み選択・Shift+クリック）、一括ダウンロード、操作パネル。
 * 単体では動かない。各サイトのスクリプトが @require で読み込み、MediaSaver.start() で開始する。
 *
 * 変更したら、各スクリプトの @require の「?v=」と @version を上げること。
 * （Tampermonkeyは同じURLのファイルをキャッシュするため、URLを変えないと反映されない）
 */
// eslint-disable-next-line no-var, no-unused-vars
var MediaSaver = (function () {
    'use strict';

    const MAX_CONCURRENT_DOWNLOADS = 3;
    const RUN_DELAY_MS = 100;
    const URL_CHECK_INTERVAL_MS = 500;
    const DRAG_THRESHOLD_PX = 6;      // これ以上動いたらクリックではなく囲み選択とみなす
    const AUTO_SCROLL_EDGE_PX = 50;   // 表示領域の上下端からこの範囲に入ると自動スクロール
    const AUTO_SCROLL_STEP_PX = 15;

    const COLOR_CHECKED = '#4c8bf5';
    const COLOR_UNCHECK = '#f55c4c';
    const COLOR_SAVED = '#2eb872';

    /********************************************************
     * サイトごとの処理（各スクリプトが MediaSaver.start() に渡すオブジェクト）
     *
     *  title            パネルの見出し
     *  checkboxSide     チェックボックスを置く側（left / right）
     *  getPage()        対象ページなら識別用の文字列、対象外なら null
     *                   （対象ページ同士で値が変わると選択をリセットする）
     *  getTiles()       画面にある画像の一覧 [{ host, mark, item }]
     *                     host: チェックボックスを入れる要素
     *                     mark: 枠線を付ける要素
     *                     item: { key, ... }  key は画像ごとに一意
     *  isGap(target, hasTile)
     *                   画像以外で囲み選択を始めてよい場所か
     *                   （hasTile(el) は el の中に対象の画像があるかを返す）
     *  compare(a, b)    一覧での並び順。スクロールで画像がDOMから消えるサイトだけ定義する
     *  createSaver()    1回のダウンロードで使う保存関数 item => Promise を返す
     ********************************************************/
    let site = null;

    /********************************************************
     * 共通の補助関数
     ********************************************************/
    function log(...args) {
        console.log(`[${site.title}]`, ...args);
    }

    function formatDate(d) {
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${d.getFullYear()}-${mm}-${dd}`;
    }

    function getExtension(mimeType) {
        const subtype = mimeType.split(';')[0].split('/')[1];
        return { jpeg: 'jpg', apng: 'png', 'svg+xml': 'svg', quicktime: 'mov', 'x-matroska': 'mkv' }[subtype] ?? subtype;
    }

    function saveBlob(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    /********************************************************
     * 選択状態
     * 画像がDOMから消えたり作り直されたりしても残るよう、keyで管理する
     ********************************************************/
    const seen = new Map();    // key → item（このページで一度でも表示された画像）
    const checked = new Map(); // key → item
    const saved = new Set();   // 保存済みの key

    let currentPage = null;
    let tiles = [];
    let lastClickedKey = null; // Shift+クリックの起点
    let marquee = null;        // 囲み選択中の状態

    function setChecked(key, state) {
        if (!state) checked.delete(key);
        else if (seen.has(key)) checked.set(key, seen.get(key));
    }

    // 並び順どおりの key 一覧
    function getOrderedKeys() {
        if (site.compare) return [...seen.values()].sort(site.compare).map(item => item.key);
        return [...new Set(tiles.map(t => t.item.key))];
    }

    // 2枚の間（両端を含む）。起点がなければクリックした1枚だけ
    function getKeysBetween(from, to) {
        const keys = getOrderedKeys();
        const a = keys.indexOf(from);
        const b = keys.indexOf(to);
        if (a < 0 || b < 0) return [to];
        return keys.slice(Math.min(a, b), Math.max(a, b) + 1);
    }

    function setAllChecked(state) {
        updateTiles();
        if (state) getOrderedKeys().forEach(key => setChecked(key, true));
        else checked.clear();
        refresh();
    }

    function resetSelection() {
        if (marquee) endMarquee(false);
        seen.clear();
        checked.clear();
        lastClickedKey = null;
    }

    /********************************************************
     * チェックボックス
     ********************************************************/
    function createCheckbox(host) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'ms-check';
        Object.assign(cb.style, {
            position: 'absolute',
            top: '6px',
            [site.checkboxSide]: '6px',
            zIndex: '10',
            width: '20px',
            height: '20px',
            margin: '0',
            cursor: 'pointer'
        });

        // サイト側のクリック処理（投稿や画像を開く）を動かさない
        ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(ev => {
            cb.addEventListener(ev, e => e.stopPropagation());
        });
        // Shift+クリックで文字選択が始まるのを防ぐ
        cb.addEventListener('mousedown', e => {
            if (e.shiftKey) e.preventDefault();
        });
        cb.addEventListener('click', e => {
            const key = cb.dataset.msKey;
            const state = cb.checked;
            const keys = e.shiftKey ? getKeysBetween(lastClickedKey, key) : [key];
            keys.forEach(k => setChecked(k, state));
            lastClickedKey = key;
            refresh();
        });

        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        host.appendChild(cb);
        return cb;
    }

    function findCheckbox(host) {
        return [...host.children].find(el => el.classList.contains('ms-check'));
    }

    function clearOutline(el) {
        el.style.outline = '';
        el.style.outlineOffset = '';
        delete el.dataset.msMark;
    }

    // 画面上の画像を調べ、チェックボックスを過不足なく付ける
    function updateTiles() {
        tiles = site.getTiles();
        const boxes = new Set();
        const marks = new Set();

        tiles.forEach(tile => {
            const { host, mark, item } = tile;
            seen.set(item.key, item);
            tile.cb = findCheckbox(host) ?? createCheckbox(host);
            // 要素が別の画像に使い回されることがあるため、毎回合わせ直す
            if (tile.cb.dataset.msKey !== item.key) tile.cb.dataset.msKey = item.key;
            boxes.add(tile.cb);
            marks.add(mark);
        });

        document.querySelectorAll('.ms-check').forEach(cb => {
            if (!boxes.has(cb)) cb.remove();
        });
        document.querySelectorAll('[data-ms-mark]').forEach(el => {
            if (!marks.has(el)) clearOutline(el);
        });
    }

    // 見た目を選択状態に合わせる
    function refresh() {
        tiles.forEach(({ cb, mark, item }) => {
            // 囲み選択中は、離したときの結果を先に表示する
            const isChecked = marquee?.hits.has(item.key) ? marquee.state : checked.has(item.key);
            cb.checked = isChecked;

            const color = isChecked ? COLOR_CHECKED : saved.has(item.key) ? COLOR_SAVED : null;
            if (color) {
                mark.style.outline = `3px solid ${color}`;
                mark.style.outlineOffset = '-3px';
                mark.dataset.msMark = '1';
            } else if (mark.dataset.msMark) {
                clearOutline(mark);
            }
        });
        updateDownloadButton();
    }

    /********************************************************
     * 囲み選択（ドラッグで選択、Ctrl+ドラッグで解除、Escで中止）
     ********************************************************/
    function hasTile(el) {
        return tiles.some(t => el.contains(t.host));
    }

    function canStartMarquee(target) {
        if (!(target instanceof Element) || target.closest('.ms-check, #ms-window')) return false;
        return tiles.some(t => t.host.contains(target)) || site.isGap(target, hasTile);
    }

    // ページ全体ではなく内側の要素がスクロールするサイトがある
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
        const color = marquee.state ? COLOR_CHECKED : COLOR_UNCHECK;
        marquee.active = true;
        marquee.box = document.createElement('div');
        Object.assign(marquee.box.style, {
            position: 'fixed',
            zIndex: '999998',
            pointerEvents: 'none',
            boxSizing: 'border-box',
            border: `1px solid ${color}`,
            background: `${color}33`
        });
        document.body.appendChild(marquee.box);

        marquee.scrollTimer = setInterval(() => {
            const { scroller, clientY } = marquee;
            const view = getViewRange(scroller);
            const before = scroller.scrollTop;
            if (clientY < view.top + AUTO_SCROLL_EDGE_PX) scroller.scrollBy({ top: -AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            else if (clientY > view.bottom - AUTO_SCROLL_EDGE_PX) scroller.scrollBy({ top: AUTO_SCROLL_STEP_PX, behavior: 'instant' });
            if (scroller.scrollTop !== before) updateMarquee();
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

        // 途中でDOMから消えた画像も判定できるよう、位置を覚えておく
        // （同じ画像が画面に複数あることもあるので、keyごとに配列で持つ）
        const current = new Map();
        tiles.forEach(({ host, item }) => {
            if (!host.isConnected) return;
            const r = host.getBoundingClientRect();
            if (!current.has(item.key)) current.set(item.key, []);
            current.get(item.key).push({
                left: r.left + scrollLeft,
                right: r.right + scrollLeft,
                top: r.top + scrollTop,
                bottom: r.bottom + scrollTop
            });
        });
        current.forEach((rects, key) => marquee.rects.set(key, rects));

        marquee.hits.clear();
        marquee.rects.forEach((rects, key) => {
            const hit = rects.some(r => r.left < right && r.right > left && r.top < bottom && r.bottom > top);
            if (hit) marquee.hits.add(key);
        });
        refresh();
    }

    function endMarquee(commit) {
        const { active, box, scrollTimer, hits, state } = marquee;
        marquee = null;
        if (!active) return;

        clearInterval(scrollTimer);
        box.remove();
        if (commit) hits.forEach(key => setChecked(key, state));
        refresh();
    }

    function enableMarquee() {
        let suppressClick = false;

        window.addEventListener('mousedown', e => {
            suppressClick = false;
            if (marquee) endMarquee(false);
            if (e.button !== 0 || e.shiftKey || site.getPage() === null || !canStartMarquee(e.target)) return;
            const scroller = findScroller(e.target);
            marquee = {
                active: false,
                state: !e.ctrlKey,
                scroller,
                startX: e.clientX + scroller.scrollLeft,
                startY: e.clientY + scroller.scrollTop,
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
                const dx = e.clientX + marquee.scroller.scrollLeft - marquee.startX;
                const dy = e.clientY + marquee.scroller.scrollTop - marquee.startY;
                if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
                startMarquee();
            }
            updateMarquee();
        }, true);

        window.addEventListener('mouseup', e => {
            if (e.button !== 0) return;
            if (marquee) {
                suppressClick = marquee.active;
                endMarquee(true);
            }
            // clickが発生しなかった場合に、次の操作を巻き込まないようにする
            setTimeout(() => { suppressClick = false; }, 0);
        }, true);

        // ドラッグ直後のクリックで投稿や画像が開くのを防ぐ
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
    let downloading = null; // 実行中の状態 { queue, canceled }

    function cancelDownload() {
        downloading.canceled = true;
        downloading.queue.length = 0;
        updateDownloadButton();
    }

    async function downloadChecked() {
        if (downloading) {
            cancelDownload();
            return;
        }
        if (!checked.size) {
            alert('画像が選択されていません');
            return;
        }

        const queue = [...checked.values()];
        const total = queue.length;
        const save = site.createSaver();
        const job = { queue, canceled: false };
        let done = 0;
        let failed = 0;

        const showProgress = status => {
            ui.fill.style.width = `${((done + failed) / total) * 100}%`;
            ui.label.textContent = `${status} (${done}/${total})` + (failed ? ` 失敗: ${failed}` : '');
        };

        const worker = async () => {
            while (queue.length) {
                const item = queue.shift();
                try {
                    await save(item);
                    done++;
                    saved.add(item.key);
                    // 保存できたものだけ選択を外す。失敗した分は残るので、もう一度押せば再試行できる
                    checked.delete(item.key);
                } catch (e) {
                    failed++;
                    log('保存に失敗', item, e);
                }
                showProgress('保存中');
                refresh();
            }
        };

        downloading = job;
        updateDownloadButton();
        showProgress('保存中');
        await Promise.all(Array.from({ length: MAX_CONCURRENT_DOWNLOADS }, worker));
        downloading = null;
        showProgress(job.canceled ? '中止' : '完了');
        refresh();
    }

    /********************************************************
     * 操作パネル
     ********************************************************/
    let ui = null;

    function createElement(tag, style, text = '') {
        const el = document.createElement(tag);
        Object.assign(el.style, style);
        el.textContent = text;
        return el;
    }

    function createUI() {
        const win = createElement('div', {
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
            fontWeight: 'bold',
            lineHeight: '1.4'
        });
        win.id = 'ms-window';

        const header = createElement('div', {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '6px 8px',
            color: '#fff',
            background: '#1591dca0',
            cursor: 'grab',
            userSelect: 'none'
        });
        const toggle = createElement('button', {
            width: '20px',
            padding: '0',
            border: 'none',
            background: 'none',
            color: '#fff',
            font: 'inherit',
            cursor: 'pointer'
        }, '－');
        toggle.type = 'button';
        toggle.title = 'たたむ / 開く';
        header.append(createElement('span', {}, site.title), toggle);

        const body = createElement('div', {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '8px'
        });
        toggle.addEventListener('mousedown', e => e.stopPropagation());
        toggle.addEventListener('click', () => {
            const open = body.style.display === 'none';
            body.style.display = open ? 'flex' : 'none';
            toggle.textContent = open ? '－' : '＋';
        });

        const addButton = (label, onClick) => {
            const b = createElement('button', {
                padding: '8px 10px',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                background: '#4bb8faa0',
                color: '#fff'
            }, label);
            b.type = 'button';
            b.addEventListener('click', onClick);
            body.appendChild(b);
            return b;
        };

        addButton('All Check On', () => setAllChecked(true));
        addButton('All Check Off', () => setAllChecked(false));
        body.appendChild(createElement('div', { whiteSpace: 'pre-line', fontSize: '11px', userSelect: 'none' },
            'ドラッグ: 囲んで選択\nCtrl+ドラッグ: 囲んで解除\nShift+クリック: 間を選択'));
        const downloadButton = addButton('', downloadChecked);

        const label = createElement('div', {});
        const bar = createElement('div', {
            height: '8px',
            background: '#fff3',
            borderRadius: '4px',
            overflow: 'hidden'
        });
        const fill = createElement('div', { width: '0%', height: '100%', background: '#4bb8fa' });
        bar.appendChild(fill);
        body.append(label, bar);

        win.append(header, body);
        enableDrag(win, header);
        ui = { win, downloadButton, label, fill };
    }

    function updateDownloadButton() {
        if (!ui) return;
        const text = !downloading ? `Download (${checked.size})`
            : downloading.canceled ? '中止しています...' : 'Cancel';
        // 同じ文字なら書き換えない（DOM変化の監視を無駄に動かさない）
        if (ui.downloadButton.textContent !== text) ui.downloadButton.textContent = text;
    }

    function enableDrag(win, header) {
        let offset = null;

        header.addEventListener('mousedown', e => {
            const rect = win.getBoundingClientRect();
            offset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            e.preventDefault();
        });
        document.addEventListener('mousemove', e => {
            if (!offset) return;
            // 画面の外に出て戻せなくなるのを防ぐ
            const maxX = window.innerWidth - win.offsetWidth;
            const maxY = window.innerHeight - header.offsetHeight;
            win.style.left = `${Math.max(0, Math.min(e.clientX - offset.x, maxX))}px`;
            win.style.top = `${Math.max(0, Math.min(e.clientY - offset.y, maxY))}px`;
            win.style.right = 'auto';
            win.style.bottom = 'auto';
        });
        document.addEventListener('mouseup', () => {
            offset = null;
        });
    }

    /********************************************************
     * 実行と監視（SPA対応）
     ********************************************************/
    function run() {
        const page = site.getPage();

        // 対象外のページ（Xで画像を開いている間など）では隠すだけにして、選択は残す
        if (page === null) {
            if (ui) ui.win.style.display = 'none';
            return;
        }

        if (!ui) createUI();
        if (!ui.win.isConnected) document.body.appendChild(ui.win);
        ui.win.style.display = 'block';

        if (page !== currentPage) {
            currentPage = page;
            resetSelection();
        }
        updateTiles();
        refresh();
    }

    let runTimer = null;

    function scheduleRun() {
        if (runTimer) return;
        runTimer = setTimeout(() => {
            runTimer = null;
            run();
        }, RUN_DELAY_MS);
    }

    function start(siteDefinition) {
        if (site) throw new Error('MediaSaver.start() は1回だけ呼び出せます');
        site = siteDefinition;

        // パネル自身の変化には反応しない
        new MutationObserver(records => {
            if (records.some(r => !ui?.win.contains(r.target))) scheduleRun();
        }).observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['href', 'src']
        });

        // 読み込みが終わって初めて大きさが決まる画像がある（loadは伝播しないのでcaptureで受ける）
        document.addEventListener('load', e => {
            if (e.target instanceof HTMLImageElement) scheduleRun();
        }, true);

        let lastUrl = location.href;
        setInterval(() => {
            if (location.href === lastUrl) return;
            lastUrl = location.href;
            run();
        }, URL_CHECK_INTERVAL_MS);

        enableMarquee();
        run();
    }

    return { start, formatDate, getExtension, saveBlob };

})();
