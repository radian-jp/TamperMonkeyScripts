// ==UserScript==
// @name         X Media Saver 2.2
// @namespace    http://tampermonkey.net/
// @version      2.2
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

    /********************************************************
     * 投稿内の全画像の取得
     * メディア欄は複数画像の投稿を1枚のタイルにまとめ、DOMには代表の画像しか出さない。
     * 残りの画像は、X（React）が内部に持つ投稿データから読み取る。
     ********************************************************/
    let store = null;
    let warned = false;
    const partlySaved = new Map(); // statusId → 保存できた画像のindex（一部が失敗した投稿だけ残る）

    // 要素からReactの親をたどり、投稿データの置き場（Reduxのストア）を探す
    function findStore(el) {
        const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber'));
        for (let fiber = el[fiberKey]; fiber; fiber = fiber.return) {
            const props = fiber.memoizedProps;
            const found = [props?.store, props?.value?.store]
                .find(s => typeof s?.getState === 'function' && s.getState()?.entities?.tweets);
            if (found) return found;
        }
        return null;
    }

    // 投稿内の画像 [{ index, id, ext }]（indexは0始まり）。読み取れなければ空
    function getPhotos(img, statusId) {
        store ??= findStore(img);
        const media = store?.getState().entities.tweets.entities?.[statusId]?.extended_entities?.media ?? [];
        return media.flatMap(({ type, media_url_https: url }, index) => {
            const m = type === 'photo' && url?.match(/\/media\/([^/.?]+)\.(\w+)/);
            return m ? [{ index, id: m[1], ext: m[2] }] : [];
        });
    }

    // タイルに表示されている1枚だけ
    function getShownPhoto(img, number) {
        const url = new URL(img.src);
        return {
            index: number - 1,
            id: url.pathname.split('/').pop(),
            ext: url.searchParams.get('format') || 'jpg'
        };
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
            let photos = getPhotos(img, statusId);
            if (!photos.length) {
                if (!warned) console.warn('[X Media Saver] 投稿データを読み取れないため、タイルの画像だけを保存します', statusId);
                warned = true;
                photos = [getShownPhoto(img, number)];
            }
            return { key: statusId, username, statusId, photos };
        },

        getTiles() {
            return [...document.querySelectorAll('[role="listitem"]')]
                .map(tile => ({ host: tile, mark: tile, item: this.getItem(tile) }))
                .filter(t => t.item);
        },

        isGap(target, hasTile) {
            return [...target.children].some(el => el.matches('[role="listitem"]') && hasTile(el));
        },

        // 投稿の新しい順
        compare(a, b) {
            const idA = BigInt(a.statusId);
            const idB = BigInt(b.statusId);
            if (idA === idB) return 0;
            return idA > idB ? -1 : 1;
        },

        createSaver() {
            return async ({ username, statusId, photos }) => {
                // 途中で失敗した投稿を再試行するとき、保存できた画像は飛ばす
                const done = partlySaved.get(statusId) ?? new Set();
                partlySaved.set(statusId, done);
                let error = null;

                for (const { index, id, ext } of photos) {
                    if (done.has(index)) continue;
                    const url = `https://pbs.twimg.com/media/${id}?format=${ext}&name=orig`; // 原寸
                    try {
                        // 拡張機能 Twitter Image Downloader と同じ命名（番号は0始まり）
                        await downloadByGM(url, `${username}-${statusId}-${index}.${ext}`);
                        done.add(index);
                    } catch (e) {
                        error ??= e ?? new Error('download failed');
                    }
                }
                if (error) throw error;
                partlySaved.delete(statusId);
            };
        }
    };

    MediaSaver.start(xSite);

})();
