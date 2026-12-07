"""python3 build.py <Takeoutの保存リストCSVのフォルダ> -> places.csv と extension/places.js(場所IDで重複除去)"""
import csv, json, pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent
places = {}
rows = 0
for f in sorted(pathlib.Path(sys.argv[1]).glob('*.csv')):
    table = list(csv.reader(f.open(encoding='utf-8-sig', newline='')))
    head = next(i for i, r in enumerate(table) if 'URL' in r)  # one file has a description above the header
    for r in table[head + 1:]:
        d = dict(zip(table[head], r))
        if not d.get('URL'):
            continue
        pid = re.search(r'!1s(0x[0-9a-f]+:0x[0-9a-f]+)', d['URL'])
        assert pid and d['URL'].startswith('https://www.google.com/maps/place/'), (f.name, d['URL'])
        p = places.setdefault(pid[1], {'title': d['タイトル'], 'url': d['URL'], 'lists': []})
        p['lists'].append(f.stem)
        rows += 1

with (root / 'places.csv').open('w', encoding='utf-8-sig', newline='') as out:
    w = csv.writer(out)
    w.writerow(['タイトル', 'URL', '元のリスト'])
    w.writerows([p['title'], p['url'], ' / '.join(p['lists'])] for p in places.values())

data = [[p['title'], p['url']] for p in places.values()]
(root / 'extension' / 'places.js').write_text('const PLACES = ' + json.dumps(data, ensure_ascii=False) + ';\n', encoding='utf-8')
assert sum(len(p['lists']) for p in places.values()) == rows
print(f'{rows} rows -> {len(places)} places')
