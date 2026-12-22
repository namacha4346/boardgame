# 外部ライブラリ（このフォルダに置いて自分のサイトから読み込む）

外のサイト（CDN）から読み込まないことで、そのサイトが改ざんされてもクイズのページに影響しないようにしています。
ページの Content-Security-Policy は、スクリプトをこのサイト自身からしか読み込めない設定です。

| ファイル | 元 | 版 | ライセンス |
|---|---|---|---|
| firebase-app.js / firebase-auth.js / firebase-database.js | npm `firebase@10.12.2` のブラウザ用ビルド（中の `https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js` を `./firebase-app.js` に書き換え、sourceMappingURL を削除） | 10.12.2 | Apache-2.0 |
| qrcode.min.js | npm `qrcodejs@1.0.0`（cdnjs の qrcodejs/1.0.0/qrcode.min.js と同じ中身。sha512-CNgIRecGo7nphbeZ04Sc13ka07paqdeTu0WR1IM4kNcpmBAUSHSQX0FslNhTDadL4O5SAGapGt4FodqL8My0mA==） | 1.0.0 | MIT（Copyright (c) 2012 davidshimjs） |

Firebase の版を上げるときは、同じ手順で3ファイルをまとめて入れ替えてください。
