// Saves PLACES into the "行ってみたい" list, one page load per place. Several tabs can share the queue.
const ACCOUNT = 'you@example.com'; // 保存先のGoogleアカウントに書き換える
const LIST = '行ってみたい';
const MAX_ERRORS_IN_A_ROW = 5; // across all tabs
const STALE_MS = 120000; // a claim this old belongs to a closed or stuck tab

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(find, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
    const found = find();
    if (found) return found;
  }
  return null;
}

const load = () => ({ next: 0, failed: [], count: 0, claims: {}, ...JSON.parse(localStorage.getItem('bulkSave') || '{}') });
const store = s => localStorage.setItem('bulkSave', JSON.stringify(s));
// Read-modify-write of the shared state, one tab at a time
const update = change => navigator.locks.request('bulkSave', () => {
  const s = load();
  const result = change(s);
  store(s);
  return result;
});

// Takes the next place: an abandoned one, then the queue, then one retry pass over the failures
const claim = () => update(s => {
  if (s.halted) return { stop: 'Googleの確認画面が出たので停止' };
  if ((s.errors || 0) >= MAX_ERRORS_IN_A_ROW) return { stop: 'エラーが続いたので停止' };
  const active = Object.values(s.claims).filter(t => Date.now() - t <= STALE_MS).length;
  let i = Object.keys(s.claims).find(k => Date.now() - s.claims[k] > STALE_MS);
  if (i === undefined && s.next < PLACES.length) i = s.next++;
  if (i === undefined && !s.retried && !active) {
    s.retried = true;
    s.retry = s.failed.map(f => f.i);
    s.failed = [];
  }
  if (i === undefined) i = s.retry?.shift();
  if (i === undefined) return { stop: Object.keys(s.claims).length ? '処理中の店があります。2分後に開始を押してください' : '完了' };
  s.claims[i] = Date.now();
  return { i: Number(i) };
});
const pageUrl = i => `${PLACES[i][1].replace('https://www.google.com', location.origin)}?authuser=${ACCOUNT}&hl=ja`;

const saveButton = () => document.querySelector('button[data-value^="保存"]');
const listItems = () => [...document.querySelectorAll('[role="menuitemradio"]')]
  .filter(e => e.innerText.split('\n').some(line => line.trim() === LIST));

async function openMenu() {
  const button = await waitFor(saveButton);
  if (!button) throw new Error('保存ボタンがない');
  button.click();
  if (!await waitFor(() => listItems().length)) throw new Error(`「${LIST}」がメニューにない`);
  return listItems();
}
const isChecked = items => items.some(e => e.getAttribute('aria-checked') === 'true');

// Returns 'saved' or 'already'. Throws if the place could not be verified as saved.
async function saveCurrent(url) {
  const account = await waitFor(() => document.querySelector('[aria-label*="Google アカウント"]'));
  if (!account?.getAttribute('aria-label').includes(ACCOUNT)) {
    throw Object.assign(new Error(`${ACCOUNT} でログインしていない`), { fatal: true });
  }
  const cid = url.match(/!1s0x[0-9a-f]+(:0x[0-9a-f]+)/)[1];
  // Maps adds "/@lat,lng" once it has resolved the place; before that the URL is just the one we asked for
  const onPlace = () => location.href.includes('/@') && location.href.includes(cid);
  if (!await waitFor(onPlace)) throw new Error('店のページが開かない');

  let items = await openMenu();
  if (isChecked(items)) return 'already';
  if (!onPlace()) throw new Error('別の場所が開いた');
  items[0].click();
  await sleep(3000);
  if (!listItems().length) items = await openMenu(); else items = listItems();
  if (!isChecked(items)) throw new Error('保存を確認できない');
  return 'saved';
}

function panel() {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:99999;right:12px;bottom:40px;background:#fff;color:#000;padding:8px 12px;border:2px solid #1a73e8;border-radius:8px;font:13px sans-serif';
  const text = document.createElement('div');
  text.setAttribute('role', 'status');
  const button = (label, onClick) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'margin:6px 8px 0 0;padding:6px 16px;border:0;border-radius:4px;background:#1a73e8;color:#fff;font:bold 14px sans-serif;cursor:pointer';
    b.onclick = onClick;
    return b;
  };
  const running = sessionStorage.getItem('bulkSaveRunning'); // per tab, so other Maps tabs stay idle
  const show = message => {
    const s = load();
    text.textContent = `${s.next}/${PLACES.length} 件 ・ 保存 ${s.count} ・ 失敗 ${s.failed.length}${message ? ' ・ ' + message : ''}`;
  };
  box.append(text, button(running ? '停止' : '開始', async () => {
    if (running) {
      sessionStorage.removeItem('bulkSaveRunning');
      location.reload();
    } else {
      sessionStorage.setItem('bulkSaveRunning', '1');
      await update(s => { s.errors = 0; s.halted = false; });
      location.reload();
    }
  }), button('失敗一覧', () => {
    const lines = load().failed.map(f => [...PLACES[f.i], f.why].map(v => `"${v.replace(/"/g, '""')}"`).join(','));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv' }));
    a.download = 'failed.csv';
    a.click();
  }));
  document.body.append(box);
  show();
  return show;
}

async function run() {
  // Google's CAPTCHA page: stop every tab, not only this one
  if (location.pathname.startsWith('/sorry')) return update(s => { s.halted = true; }); // a flag no other tab's success can reset
  const show = panel();
  if (!sessionStorage.getItem('bulkSaveRunning')) return;
  const stop = message => { sessionStorage.removeItem('bulkSaveRunning'); show(message); };
  const openNext = async () => {
    const next = await claim();
    if (next.stop) return stop(next.stop);
    sessionStorage.setItem('bulkSaveItem', next.i);
    location.href = pageUrl(next.i);
  };

  // The place this tab claimed before navigating here, unless another tab has taken it over
  const item = sessionStorage.getItem('bulkSaveItem');
  const mine = item !== null && await update(s => item in s.claims && (s.claims[item] = Date.now()));
  if (!mine) return openNext();
  const i = Number(item);
  let result, error;
  try {
    // Two tabs on one place (e.g. a duplicated tab) would toggle the save off again
    result = await navigator.locks.request('place' + i, { ifAvailable: true },
      lock => lock ? saveCurrent(PLACES[i][1]) : 'busy');
  } catch (e) {
    error = e;
  }
  sessionStorage.removeItem('bulkSaveItem');
  if (result === 'busy') return openNext(); // the other tab keeps the claim
  if (error?.fatal) {
    await update(s => { s.claims[i] = 0; }); // hand it back
    return stop(error.message);
  }
  await update(s => {
    delete s.claims[i];
    if (error) {
      s.failed.push({ i, why: error.message });
      s.errors = (s.errors || 0) + 1;
    } else {
      s.errors = 0;
      if (result === 'saved') s.count++;
    }
  });
  show();
  await sleep(1500 + Math.random() * 1500);
  if (sessionStorage.getItem('bulkSaveRunning')) await openNext();
}

if (typeof PLACES !== 'undefined') run();
