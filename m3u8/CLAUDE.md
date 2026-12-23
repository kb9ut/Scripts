# m3u82mp4

## ルール: 更新のたびにパッチバージョンを上げる
- `extension/` か `host/` を変更したら、同じ変更の中で `extension/manifest.json` の `version` のパッチ番号を +1 する（1.0.1 → 1.0.2）。ドキュメントやテストだけの変更では上げない。
- `host/m3u82mp4_host.py` だけの変更でも上げる。バージョン番号はこの manifest の1か所だけで管理する。
- 返信では新しい番号を伝える。
- host を変えたら `./install.sh` を再実行する（Chrome が使うのは `~/Library/Application Support/m3u82mp4/` にあるコピー）。
- 拡張を変えたら、ユーザーに chrome://extensions で再読み込みしてもらうよう伝える。

## テスト
- `python3 tests/test_host.py`
- `node tests/test_format.mjs`
