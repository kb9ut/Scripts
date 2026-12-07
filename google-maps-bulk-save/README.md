# Googleマップ「行ってみたい」一括保存

Google Takeoutで書き出した保存リストの場所を、別のアカウントの「行ってみたい」に保存するChrome拡張。

0. 移行元のアカウントで [Google Takeout](https://takeout.google.com/) を開き、「選択をすべて解除」してから **「保存済み」(Saved)** だけを選んでダウンロードし、展開する(中の `Saved` フォルダのCSVを使う。「マップ(マイプレイス)」とは別の項目)
1. `extension/content.js` の `ACCOUNT` を保存先のアカウントにする
2. `python3 build.py <CSVのフォルダ>` を実行する
3. `chrome://extensions` でデベロッパーモードをオンにし、`extension/` を読み込む
4. https://www.google.com/maps か https://www.google.co.jp/maps を開き、右下の「開始」を押す(日本語表示が前提)

- 複数のウィンドウで「開始」を押すと並列で動く(タブの複製はしない)
- 連続エラーやGoogleの確認画面で停止する
- 進み具合はドメインごとに保存される。途中で google.com と google.co.jp を切り替えない
- メモは移行しない
- 自動操作はGoogleに制限される可能性がある。自己責任で使うこと

`places.js` / `places.csv` は自分の保存データなのでコミットしない。
