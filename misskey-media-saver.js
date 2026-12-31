// ==UserScript==
// @name         Misskey Media Saver 2.0
// @namespace    http://tampermonkey.net/
// @version      2.0
// @description  Misskeyの添付画像を選択して一括保存
// @match        https://misskey.io/*
// @match        https://misskey.art/*
// @match        https://sushi.ski/*
// @match        https://misskey.design/*
// @require      https://raw.githubusercontent.com/radian-jp/TamperMonkeyScripts/main/media-saver-core.js?v=2.0
// @grant        none
// ==/UserScript==

// 選択・ダウンロード・操作パネルの共通処理は media-saver-core.js にある
/* global MediaSaver */

(function () {
    'use strict';

    const { formatDate, getExtension, saveBlob } = MediaSaver;

    const misskeySite = {
        title: 'Misskey Media Saver',
        checkboxSide: 'left',

        getPage() {
            return location.pathname;
        },

        // アイコン・絵文字・リンクのプレビューなど、添付画像ではないものを除く
        isAttachedImage(img) {
            if (img.width < 80 || img.height < 80) return false;
            // アイコンと、その上に重なる飾り（プロフィールへのリンク内、または span._noSelect 内にある）
            if (img.closest('a[href^="/@"], span._noSelect')) return false;
            // URLのプレビュー
            if (img.closest('a[rel~="nofollow"]')) return false;
            // 絵文字（:name: 形式のaltを持つもの、またはURLで判別できるもの）
            if (/^:[^:\s]+:$/.test(img.alt)) return false;
            return !/\/avatar\/|\/emoji\/|[?&]emoji=1|\/twemoji\/|\/fluent-emoji/.test(img.src);
        },

        getNoteId(img) {
            const link = img.closest('article')?.querySelector('a[href*="/notes/"]')
                ?? img.closest('a[href*="/notes/"]');
            return link?.getAttribute('href').match(/\/notes\/([a-zA-Z0-9]+)/)?.[1] ?? null;
        },

        getTiles() {
            const tiles = [];
            document.querySelectorAll('img').forEach(img => {
                if (!this.isAttachedImage(img)) return;
                const noteId = this.getNoteId(img);
                if (!noteId) return;
                tiles.push({
                    host: img.parentElement,
                    mark: img,
                    item: { key: `${noteId} ${img.src}`, noteId, src: img.src }
                });
            });
            return tiles;
        },

        // ファイル一覧のタイル、またはタイルの隙間
        isGap(target, hasTile) {
            const grid = target.closest('a[href*="/notes/"]')?.parentElement ?? target;
            return [...grid.children].some(el => el.matches('a[href*="/notes/"]') && hasTile(el));
        },

        async fetchNote(noteId) {
            const res = await fetch(`${location.origin}/api/notes/show`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ noteId })
            });
            if (!res.ok) throw new Error(`ノートを取得できません (${res.status})`);
            return res.json();
        },

        // 表示中の画像に対応するファイルを、ノート本体・引用元・返信先から探す
        findFile(root, src) {
            const candidates = [root, root.renote, root.reply].filter(Boolean).flatMap(note =>
                (note.files || [])
                    .filter(f => /^(image|video)\//.test(f.type))
                    .map((file, i) => ({ note, file, number: i + 1 }))
            );
            let decoded = src;
            try { decoded = decodeURIComponent(src); } catch { /* そのまま比べる */ }

            const matches = ({ file }) => [file.url, file.thumbnailUrl, file.webpUrl, file.id]
                .some(v => v && (src.includes(v) || decoded.includes(v)));
            const found = candidates.find(matches) ?? (candidates.length === 1 ? candidates[0] : null);
            if (!found) throw new Error('ノート内に対応するファイルが見つかりません');
            return found;
        },

        createSaver() {
            const notes = new Map(); // 同じノートを何度も取得しない
            return async item => {
                if (!notes.has(item.noteId)) notes.set(item.noteId, this.fetchNote(item.noteId));
                const { note, file, number } = this.findFile(await notes.get(item.noteId), item.src);

                const res = await fetch(file.url);
                if (!res.ok) throw new Error(`ファイルを取得できません (${res.status})`);
                const blob = await res.blob();

                // 元がJPEGでもWebPで配信されることがあるため、拡張子は実際の中身に合わせる
                const type = /^(image|video)\//.test(blob.type) ? blob.type : file.type;
                const username = note.user.username.replace(/[\\/:*?"<>|]/g, '_');
                const date = formatDate(new Date(note.createdAt));
                saveBlob(blob, `${username}_${date}_${note.id}_${number}.${getExtension(type)}`);
            };
        }
    };

    MediaSaver.start(misskeySite);

})();
