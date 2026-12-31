# TamperMonkeyScripts

SNSの画像一覧から画像を選択し、まとめてダウンロードするTampermonkey用スクリプトです。

| ファイル | 対象 |
|---|---|
| [x-media-saver.js](x-media-saver.js) | X のメディア欄（`https://x.com/ユーザー名/media`） |
| [misskey-media-saver.js](misskey-media-saver.js) | misskey.io / misskey.art / sushi.ski / misskey.design |
| [media-saver-core.js](media-saver-core.js) | 上の2つが使う共通処理（単体では動きません） |

## インストール

1. ブラウザに [Tampermonkey](https://www.tampermonkey.net/) を入れます。
2. Tampermonkeyのメニューから「新規スクリプトを追加」を開きます。
3. 最初から入っている内容を消し、使いたいサイトのスクリプト（`x-media-saver.js` または `misskey-media-saver.js`）の中身を貼り付けて保存します。
4. 対象サイトのタブを再読み込みします。

`media-saver-core.js` はGitHubから自動で読み込まれるため、登録は不要です。

## 使い方

画像にチェックボックスが付き、画面の右下に操作パネルが表示されます。画像を選んで「Download」を押すと保存されます。

Xでは `https://x.com/ユーザー名/media?filter=photo` を開くと、画像だけの一覧になります。

### 画像の選択

| 操作 | 動作 |
|---|---|
| チェックボックスをクリック | 1枚ずつ選択・解除 |
| 画像の上か隙間からドラッグ | 四角で囲んだ画像を選択 |
| Ctrl+ドラッグ | 四角で囲んだ画像の選択を解除 |
| ドラッグ中にEsc | 囲み選択を中止 |
| チェックボックスをShift+クリック | 直前にクリックした画像との間をまとめて選択・解除 |
| All Check On / Off | すべて選択・解除 |

- ドラッグしたまま画面の上端や下端に近づけると、自動でスクロールします。
- All Check On の対象は読み込み済みの画像だけです。全件を選ぶときは、先に最後までスクロールしてください。
- 別のユーザーのメディア欄（X）や別のページ（Misskey）に移ると、選択はリセットされます。

### ダウンロード

- 青い枠は選択中、緑の枠は保存済みの画像です。緑の枠はページを再読み込みすると消えます。
- 失敗した画像は選択されたまま残ります。もう一度「Download」を押すと再試行します。
- 保存中は「Download」が「Cancel」に変わり、押すと中止できます。
- 複数ファイルのダウンロードの許可をブラウザに求められたら、許可してください。

ファイル名はサイトごとに次の形式です。

| サイト | 形式 | 例 |
|---|---|---|
| X | `ユーザー名-投稿ID-番号.拡張子`（番号は0から） | `username-1234567890123456789-0.jpg` |
| Misskey | `ユーザー名_投稿日_ノートID_番号.拡張子`（番号は1から） | `username_2026-12-16_abcdefghijklmnop_1.webp` |

Xの形式は、拡張機能 [Twitter Image Downloader](https://chromewebstore.google.com/detail/twitter-image-downloader/ljfafhkjifmbnflpbpeoepeponlkodel) に合わせています。

### 制限

- X: 複数の画像がある投稿は一覧で1枚のタイルにまとめて表示されます。タイルを選ぶと、投稿内のすべての画像を保存します（1枚ずつは選べません）。「Download」の件数は画像の枚数ではなくタイルの数です。
- X: 動画には対応していません。
- Misskey: 「センシティブ」で隠れている画像は、表示してから選択するか、  
表示する前に、「環境設定」→「全般」で、  
「センシティブ設定されたメディアを隠さない」  
「メディアがセンシティブであることを分かりやすく表示」をOFF  
「センシティブなメディアを表示するとき確認する」をOFF  
に設定してください。

- Misskey: フォロワー限定など、ログインしていないと見られないノートの画像は保存できません。

## 開発メモ

サイトごとのスクリプトは `@require` で `media-saver-core.js` を読み込み、`MediaSaver.start()` にサイト固有の処理を渡します。渡す内容は `media-saver-core.js` の先頭のコメントを参照してください。

Tampermonkeyは `@require` のファイルをキャッシュします。`media-saver-core.js` を変更したときは、次の手順で反映します。

1. 両スクリプトの `@require` の `?v=` と `@version` を上げる
2. `main` にプッシュする
3. Tampermonkeyに登録したスクリプトを新しい内容に置き換える

## ライセンス

[LICENSE](LICENSE) を参照してください。
