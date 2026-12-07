# Googleマップ「行ってみたい」一括保存

Google Takeoutで書き出した保存リストの場所を、別のアカウントの「行ってみたい」に保存するChrome拡張。

1. `extension/content.js` の `ACCOUNT` を保存先のアカウントにする
2. `python3 build.py <CSVのフォルダ>` を実行する
3. `chrome://extensions` でデベロッパーモードをオンにし、`extension/` を読み込む
4. https://www.google.com/maps を開き、右下の「開始」を押す(日本語表示が前提)

- 複数のウィンドウで「開始」を押すと並列で動く(タブの複製はしない)
- 連続エラーやGoogleの確認画面で停止する
- メモは移行しない
- 自動操作はGoogleに制限される可能性がある。自己責任で使うこと

`places.js` / `places.csv` は自分の保存データなのでコミットしない。
