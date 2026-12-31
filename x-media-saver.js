// ==UserScript==
// @name         X Media Saver 2.1
// @namespace    http://tampermonkey.net/
// @version      2.1
// @description  Xのメディア欄の画像を選択して一括保存
// @match        https://x.com/*
// @require      https://raw.githubusercontent.com/radian-jp/TamperMonkeyScripts/main/media-saver-core.js?v=2.0
// @grant        GM_download
// @connect      pbs.twimg.com
// ==/UserScript==

// 選択・ダウンロード・操作パネルの共通処理は media-saver-core.js にある
/* global MediaSaver, BigInt */

(function () {
    'use strict';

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

    const xSite = {
        title: 'X Media Saver',
        checkboxSide: 'right',

        getPage() {
            const m = location.pathname.match(/^\/([^/]+)\/media\/?$/);
            return m ? m[1].toLowerCase() : null;
        },

        getItem(tile) {
            const link = tile.querySelector('a[href*="/photo/"]');
            const img = link?.querySelector('img[src*="pbs.twimg.com/media/"]');
            const m = link?.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)\/photo\/(\d+)/);
            if (!img || !m) return null;

            const [, username, statusId, number] = m;
            return { key: `${statusId}/${number}`, username, statusId, number, src: img.src };
        },

        getTiles() {
            return [...document.querySelectorAll('[role="listitem"]')]
                .map(tile => ({ host: tile, mark: tile, item: this.getItem(tile) }))
                .filter(t => t.item);
        },

        isGap(target, hasTile) {
            return [...target.children].some(el => el.matches('[role="listitem"]') && hasTile(el));
        },

        // 投稿の新しい順、同じ投稿内は画像番号順
        compare(a, b) {
            const idA = BigInt(a.statusId);
            const idB = BigInt(b.statusId);
            if (idA !== idB) return idA > idB ? -1 : 1;
            return a.number - b.number;
        },

        createSaver() {
            return item => {
                const url = new URL(item.src);
                const ext = url.searchParams.get('format') || 'jpg';
                url.search = `?format=${ext}&name=orig`; // 原寸
                // 拡張機能 Twitter Image Downloader と同じ命名（番号は0始まり）
                return downloadByGM(url.href, `${item.username}-${item.statusId}-${item.number - 1}.${ext}`);
            };
        }
    };

    MediaSaver.start(xSite);

})();
