// ==UserScript==
// @name         X 見やすく＋しおり
// @namespace    x-tuning-local
// @version      2.7.0
// @description  文字・画像を小さく表示し、ホーム（フォロー中）の読んだ位置を覚えて古い順に読めるようにする
// @match        https://x.com/*
// @match        https://mobile.x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.twitter.com/*
// @run-at       document-start
// @inject-into  content
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  /* ================= 設定（数字を変えて保存すれば反映） ================= */
  const CONFIG = {
    textSize: 13,        // 本文の文字サイズ px（公式は15前後）
    nameSize: 12,        // 名前・ID・日時の文字サイズ px
    mediaWidth: 60,      // 横長の画像・動画・カードの最大幅 %（100で元の大きさ）
    mediaMaxHeight: 200, // 画像・動画の最大の高さ px
    buttonSize: 84,      // 🔖ボタンの大きさ px
    buttonRight: 20,     // 🔖ボタンの右端からの距離 px
    buttonBottom: 28,    // 🔖ボタンの下端からの距離 px（下にメニューバーがある表示なら90くらいに）
    shrinkMedia: true,   // false にすると画像・動画を縮めない
    autoRestore: true,   // ホームを開いた時／勝手に最新へ飛んだ時に、しおり位置へ戻す
    maxSearchSteps: 120, // しおりを探して下へ遡る最大距離（画面2.5枚分×この数。120なら画面300枚分）
    searchStep: 0.5,     // しおりを探す時に1回で進む量（画面何枚分か）。小さいほど確実、大きいほど速い（1以下に）
    searchWait: 150,     // 1回進むごとに、Xが投稿を描いて高さを測るのを待つ時間 ms。大きいほど確実、小さいほど速い
    headerFallback: 110, // 上部バーの高さが測れない時に使う値 px
    showAutoScroll: true // スクリプトが自分でスクロールした時に、画面左上に理由を小さく表示する（原因調べ用）
  };
  /* ===================================================================== */

  const KEY = 'xTuning.bookmark.v1';
  // Xは2026年末から新しい画面（新版）に切り替わっている。旧版・新版どちらでも動くよう両方の形を扱う
  //  旧版：<article data-testid="tweet">
  //  新版：<div data-href="/ユーザー名/status/ID"><article>…（引用ツイートの中の article は除く）
  const ART = 'article[data-testid="tweet"], [data-href*="/status/"] > article';
  const OLD_ART = 'article[data-testid="tweet"]';
  const NEW_TEXT = 'div[dir="auto"][class~="whitespace-pre-wrap"]';   // 新版の本文
  // 写真・動画・リンクカードの画像部分、記事カードの表紙など
  const MEDIA_SEL = '[data-testid="tweetPhoto"],[data-testid="videoPlayer"],[data-testid="videoComponent"],' +
    '[data-testid="card.layoutLarge.media"],img[src*="pbs.twimg.com"]:not([src*="profile_images"]),video';
  const STOP_SEL = '[data-testid="tweetText"],[data-testid="User-Name"],[data-testid="reply"],' +
    NEW_TEXT + ',[data-engagement-action]:not([data-engagement-action="media"]),.x-avatar';   // media は画像へのリンク

  const now = () => Date.now();
  // スクリプト自身が動かしたスクロールは「指の操作」と区別するため印を付ける
  let selfScrollAt = 0;
  const scrollToY = y => { selfScrollAt = now(); window.scrollTo(0, y); };
  const scrollByY = dy => { selfScrollAt = now(); window.scrollBy(0, dy); };
  // 原因調べ用：スクリプトが自分でスクロールした理由を左上に小さく出す
  let autoTag = null, autoTimer = 0;
  function autoNote(why) {
    if (!CONFIG.showAutoScroll || !document.body) return;
    if (!autoTag || !autoTag.isConnected) {
      autoTag = document.createElement('div');
      autoTag.style.cssText = 'position:fixed;left:4px;top:4px;z-index:2147483003;padding:2px 6px;border-radius:6px;' +
        'background:#ff8c1a;color:#000;font:11px/1.3 sans-serif;pointer-events:none';
      document.body.appendChild(autoTag);
    }
    autoTag.textContent = '🔖自動: ' + why;
    autoTag.style.display = 'block';
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { autoTag.style.display = 'none'; }, 2500);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const isHome = () => location.pathname === '/home';

  /* ---------- 1. 見た目 ---------- */
  // 新版の画像は、スクリプトが縮めるより先にXが高さを測ってスクロール位置を合わせるため、
  // 縮めた時に画面が上下にずれる。そこで、追加された瞬間から「最終的な高さ」になるCSSを先に当てておく。
  //  ・画像の枠の幅を mediaWidth% に、高さを mediaMaxHeight px までに抑える（はみ出た分は隠す）
  //  ・最終的な高さ ＝ min(幅×縦横比, mediaMaxHeight) なので、この時点で高さはもう最終の値と同じ
  //  ・その後スクリプトが縦横比から幅を細かく決める（変わるのは幅だけなので、縦にはずれない）
  const NP = '[data-href*="/status/"] > article';
  const PENDING = ':not([data-xt-root]):not([data-xt-root] *)';
  const NEW_MEDIA_CSS = `
    ${NP} [class~="empty:hidden"]${PENDING}:has([style*="aspect-ratio"], [style*="padding-bottom"]):not(:has([data-slot="embedded-tweet-frame"])) {
      max-width: ${CONFIG.mediaWidth}% !important;
    }
    ${NP} [style*="aspect-ratio"]${PENDING} {
      max-height: ${CONFIG.mediaMaxHeight}px !important;
    }
    ${NP} :has(> [style*="padding-bottom"][style*="%"])${PENDING} {
      max-height: ${CONFIG.mediaMaxHeight}px !important; overflow: hidden !important;
    }
  `;
  const css = `
    ${OLD_ART} [data-testid="tweetText"],
    ${OLD_ART} [data-testid="tweetText"] span,
    ${OLD_ART} [data-testid="tweetText"] a {
      font-size: ${CONFIG.textSize}px !important;
      line-height: 1.4 !important;
    }
    /* 新版：ツイート内の文字全体の倍率（名前・日時も含む）と、本文の大きさ */
    [data-href*="/status/"] > article { --x-font-scale: ${(CONFIG.nameSize / 15).toFixed(3)}; }
    [data-href*="/status/"] > article ${NEW_TEXT},
    [data-href*="/status/"] > article ${NEW_TEXT} :is(span, a) {
      font-size: ${CONFIG.textSize}px !important;
      line-height: 1.4 !important;
    }
    ${OLD_ART} [data-testid="User-Name"] span,
    ${OLD_ART} [data-testid="User-Name"] a,
    ${OLD_ART} [data-testid="User-Name"] time {
      font-size: ${CONFIG.nameSize}px !important;
      line-height: 1.3 !important;
    }
    /* 画像・動画：Xが表示する前に最終的な大きさを指定しておく（後から縮まないのでずれない） */
    ${CONFIG.shrinkMedia ? NEW_MEDIA_CSS : ''}
    [data-xt-ar] { max-width: var(--xt-mw) !important; }
    a[data-xt-ar] { display: block !important; }
    [data-xt-fw] { width: var(--xt-w) !important; height: var(--xt-h) !important; }
    [data-xt-fm] { max-width: var(--xt-m) !important; }
    article[data-xt-mark] { box-shadow: inset 0 3px 0 #ff8c1a !important; }
    #xt-btn {
      position: fixed; right: ${CONFIG.buttonRight}px; bottom: ${CONFIG.buttonBottom}px; z-index: 2147483000;
      width: ${CONFIG.buttonSize}px; height: ${CONFIG.buttonSize}px; padding: 0; border: none;
      border-radius: 50%; background: rgba(29,155,240,.9); color: #fff;
      font-size: ${Math.round(CONFIG.buttonSize * 0.5)}px; line-height: ${CONFIG.buttonSize}px;
      text-align: center; box-shadow: 0 3px 12px rgba(0,0,0,.4); display: none;
      -webkit-tap-highlight-color: transparent;
    }
    #xt-btn.xt-show { display: block; }
    #xt-btn:active { transform: scale(.92); }
    #xt-toast {
      position: fixed; left: 50%; bottom: ${CONFIG.buttonBottom + CONFIG.buttonSize + 20}px; transform: translateX(-50%);
      z-index: 2147483001; max-width: 80vw; padding: 8px 14px; border-radius: 16px;
      background: rgba(0,0,0,.82); color: #fff; font: 13px/1.4 sans-serif; text-align: center;
      pointer-events: none; opacity: 0; transition: opacity .2s;
    }
    #xt-toast.xt-on { opacity: 1; }
    #xt-cover {
      position: fixed; inset: 0; z-index: 2147482999; display: none;
      background: rgba(10,15,25,.88);
    }
    #xt-cover.xt-on { display: block; }
  `;

  let styled = false;
  function addStyle() {                                          // ページの骨組みがまだ無い時は、できた時にもう一度
    if (styled) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    const s = document.createElement('style');
    s.id = 'xt-style';
    s.textContent = css;
    root.appendChild(s);
    styled = true;
  }

  // 画像・動画を包む一番外側の箱（本文・名前・ボタン列を含まない範囲）。
  // 記事カード・リンクカードは、タイトル等の文字が入る手前で止めて画像部分だけにする
  // （写真・動画は再生時間などの文字が重なっているので、文字では止めない）
  const IMG_SKIP = '[data-testid="tweetPhoto"],[data-testid="videoPlayer"],[data-testid="videoComponent"],[data-testid^="card."]';
  function hasStopOutside(container, inner) {
    for (const s of container.querySelectorAll(STOP_SEL)) if (!inner.contains(s)) return true;
    return false;
  }
  const blocked = (parent, el, byText) =>
    hasStopOutside(parent, el) || (byText && parent.textContent.length - el.textContent.length > 24);

  // Xは画像を次の2通りで作っている（本物のXで確認済み）
  //  ・縦横比の箱（padding-bottom: ○%）… 写真1〜4枚、動画、リンクカード
  //  ・固定サイズ（width: ○px; height: 510px）… 縦長の写真1枚
  // どちらもHTMLの数字だけで最終的な大きさが決まるので、表示される前（追加された瞬間）に指定する。
  // 測る必要がなく、Xは最初から小さい大きさで並べるため、後から縮んで表示がずれることがない。
  // 大きさを決められなかった時（中身がまだ組み立て途中など）は印を付けず、次の追加時にもう一度試す。
  function sizeRoot(root) {
    const styled = root.querySelectorAll('[style]');
    for (const x of styled) {                                    // 固定サイズ（縦長の写真）
      const w = x.style.width, h = x.style.height;
      if (!w.endsWith('px') || !h.endsWith('px') || parseFloat(h) < 100) continue;
      // 写真の箱そのもの（中に縦横比の箱を直接持ち、写真を含む）だけを対象にする
      if (![...x.children].some(c => c.style && c.style.paddingBottom.includes('%')) || !x.querySelector('[data-testid="tweetPhoto"]')) continue;
      root.setAttribute('data-xt-root', '');
      const s = Math.min(1, CONFIG.mediaMaxHeight / parseFloat(h));
      if (s >= 1) return;
      x.style.setProperty('--xt-w', (parseFloat(w) * s).toFixed(1) + 'px');
      x.style.setProperty('--xt-h', (parseFloat(h) * s).toFixed(1) + 'px');
      x.setAttribute('data-xt-fw', '');
      for (const y of styled) {                                  // 枠の幅の上限も同じ比率で
        const mw = y.style.maxWidth;
        if (mw.endsWith('px')) { y.style.setProperty('--xt-m', (parseFloat(mw) * s).toFixed(1) + 'px'); y.setAttribute('data-xt-fm', ''); }
      }
      return;
    }
    for (const x of styled) {                                    // 縦横比の箱（2枚組などは calc(55.5% - 2px) の形）
      let ratio = 0;                                             // 高さ÷幅
      const pb = x.style.paddingBottom.match(/([\d.]+)%/);
      if (pb) ratio = parseFloat(pb[1]) / 100;
      else if (x.style.aspectRatio) {                            // 新版は aspect-ratio: 16 / 9 の形
        const ar = x.style.aspectRatio.split('/').map(parseFloat);
        if (ar[0] > 0) ratio = (ar.length > 1 && ar[1] > 0 ? ar[1] : 1) / ar[0];
      }
      if (!(ratio > 0)) continue;
      root.style.setProperty('--xt-mw', `min(${CONFIG.mediaWidth}%, ${(CONFIG.mediaMaxHeight / ratio).toFixed(1)}px)`);
      root.setAttribute('data-xt-root', '');
      root.setAttribute('data-xt-ar', '');
      return;
    }
  }
  // 新版：写真・動画・リンクカードの画像（<img>、背景画像、写真・動画へのリンクのどれかで見つける）
  const NEW_MEDIA = 'img[src*="pbs.twimg.com/"]:not([src*="profile_images"]),video,' +
    '[style*="pbs.twimg.com/"]:not([style*="profile_images"]),a[href*="/photo/"],a[href*="/video/"],' +
    // 画像を読み込む前の、縦横比だけが決まった仮の枠（高速スクロール時はこれが先に表示される）
    '[style*="aspect-ratio"],[style*="padding-bottom"]';
  // 高さ÷幅。padding-bottom: 56.25% または aspect-ratio: 16 / 9 の形
  function ratioOf(x) {
    const pb = x.style.paddingBottom.match(/([\d.]+)%/);
    if (pb) return parseFloat(pb[1]) / 100;
    if (x.style.aspectRatio) {
      const ar = x.style.aspectRatio.split('/').map(parseFloat);
      if (ar[0] > 0) return (ar.length > 1 && ar[1] > 0 ? ar[1] : 1) / ar[0];
    }
    return 0;
  }
  // 箱の縦横比（中の最初の padding-bottom / aspect-ratio。複数枚の時は全体の枠が先に来る）から最大幅を決める。
  // 値が変わらない時は書き換えない（書き換えると見張りが反応して、無限に繰り返すため）
  // 複数枚の枠は calc(79.8% - 3.192px) のように px を引いてあるので、その分も入れて
  // 枠の高さがちょうど mediaMaxHeight になる幅を出す（先に当てたCSSの高さとそろえ、縦にずれないように）
  const offOf = x => { const m = x.style.paddingBottom.match(/%\s*-\s*([\d.]+)px/); return m ? parseFloat(m[1]) : 0; };
  function applyRoot(el) {
    let ratio = ratioOf(el), off = ratio ? offOf(el) : 0;
    if (!ratio) for (const x of el.querySelectorAll('[style]')) if ((ratio = ratioOf(x))) { off = offOf(x); break; }
    const mw = ratio > 0 ? `min(${CONFIG.mediaWidth}%, ${((CONFIG.mediaMaxHeight + off) / ratio).toFixed(1)}px)` : `${CONFIG.mediaWidth}%`;
    if (el.style.getPropertyValue('--xt-mw') !== mw) el.style.setProperty('--xt-mw', mw);
    if (!el.hasAttribute('data-xt-ar')) el.setAttribute('data-xt-ar', '');
    if (ratio > 0 && !el.hasAttribute('data-xt-root')) el.setAttribute('data-xt-root', '');   // 比率が分からない時は幅だけ縮め、後でもう一度試す
  }
  function sizeNewArticle(art) {
    for (const m of art.querySelectorAll(NEW_MEDIA)) {
      if (m.closest('[data-xt-root]') || m.closest('.x-avatar,[data-post-avatar],' + NEW_TEXT)) continue;
      // 縦横比の枠は、本当に縦横比（% か aspect-ratio）が付いているものだけ
      if (!/^(IMG|VIDEO|A)$/.test(m.tagName) && !m.style.backgroundImage && !(ratioOf(m) > 0)) continue;
      // 本文・名前（アイコン）・ボタン列を含まない、いちばん外側の箱まで広げる
      let el = m;
      while (el.parentElement && el.parentElement !== art && !hasStopOutside(el.parentElement, el)) el = el.parentElement;
      if (el === art || el.contains(art)) continue;
      applyRoot(el);
    }
  }
  function sizeArticle(art) {
    if (!art.matches(OLD_ART)) { sizeNewArticle(art); return; }  // 新版（data-href が後から付く場合も含む）
    for (const m of art.querySelectorAll(MEDIA_SEL)) {
      if (m.closest('[data-xt-root]') || m.closest(STOP_SEL)) continue;
      if (m.tagName === 'IMG' && m.closest(IMG_SKIP)) continue;   // 写真・動画・カードの中の画像は、それぞれの側で扱う
      const byText = m.tagName === 'IMG' || m.matches('[data-testid="card.layoutLarge.media"]');
      let el = m;
      while (el.parentElement && el.parentElement !== art && !blocked(el.parentElement, el, byText)) el = el.parentElement;
      if (el !== art) sizeRoot(el);
    }
  }
  // 追加された部分を含むツイートごとに見直す（画像の箱が後から組み立てられても拾えるように）
  function sizeMediaIn(nodes) {
    if (!CONFIG.shrinkMedia) return;
    const arts = new Set();
    for (const n of nodes) {
      if (n.nodeType !== 1) continue;
      const a = n.closest('article');
      if (a) arts.add(outerArticle(a));
      else for (const x of n.querySelectorAll('article')) arts.add(outerArticle(x));
    }
    for (const a of arts) sizeArticle(a);
  }

  /* ---------- 2. しおり ---------- */
  // 投稿の識別情報。リポストは元ツイートのIDになるので、誰のリポストか（by）も持つ
  // 引用ツイートの中の article ではなく、いちばん外側の article
  function outerArticle(a) {
    for (let p = a.parentElement && a.parentElement.closest('article'); p; p = p.parentElement && p.parentElement.closest('article')) a = p;
    return a;
  }
  // タイムラインの1件分の article か（引用ツイートの中身は除く）
  const isMainArticle = art => !art.parentElement.closest('article, [data-slot="embedded-tweet-frame"]');
  function tweetArticles() {
    return [...document.querySelectorAll(ART)].filter(isMainArticle);
  }
  const has = (el, sel) => { try { return !!el.querySelector(sel); } catch (e) { return false; } };
  // 新版の広告（「広告」表示の横にプロフィールへのリンク、またはブーストのロケットアイコン）
  function isAdNew(art) {
    const body = art.querySelector(':scope > article') || art;
    let d = null;
    try { d = body.querySelector('a[href]:has(+ button use[href="#icon-more-dots-hor"])'); } catch (e) {}
    if (d && /^\/[A-Za-z\d_]{1,20}$/.test(d.getAttribute('href') || '')) return true;
    return has(body, ':scope > :is(span, button) [data-icon="icon-rocket"]');
  }
  // 新版の判定は重い（広告の判定など）ので、同じ投稿は覚えておく（中身が入れ替わったら判定し直す）
  const infoCache = new WeakMap();
  function info(art) {
    const href = art.parentElement && art.parentElement.getAttribute('data-href');
    if (href) {
      const sig = href + '|' + art.children.length + '|' + art.childElementCount;
      const c = infoCache.get(art);
      if (c && c.sig === sig) return c.v;
      const v = infoNew(art, href);
      infoCache.set(art, { sig, v });
      return v;
    }
    return infoOld(art);
  }
  function infoNew(art, href) {
    {                                                            // 新版
      const m = href.match(/^\/[A-Za-z\d_]{1,20}\/status\/(\d+)/);
      if (!m || !isMainArticle(art) || isAdNew(art)) return null;
      // リポストは、ツイートの上に「○○さんがリポスト」の行（リポストのアイコン付き）が付く
      const first = art.children.length > 1 ? art.children[0] : null;
      const icon = first && first.querySelector('[data-icon]');
      const rt = !!icon && icon.closest('article') === art && icon.getAttribute('data-icon') === 'icon-repost-fill';
      let by = '';
      if (rt) { const l = first.querySelector('a[href]'); by = l ? l.getAttribute('href') : (first.textContent || '').trim(); }
      return { id: m[1], rt, by };
    }
  }
  function infoOld(art) {
    const t = art.querySelector('time');                       // 広告には時刻がない
    const a = t && t.closest('a[href*="/status/"]');
    const m = a && a.getAttribute('href').match(/\/status\/(\d+)/);
    if (!m) return null;
    const sc = art.querySelector('[data-testid="socialContext"]');
    let by = '';
    if (sc) { const l = sc.closest('a[href]'); by = l ? l.getAttribute('href') : (sc.textContent || '').trim(); }
    return { id: m[1], rt: !!sc, by };                          // rt=リポスト
  }

  // しおりの鍵：{ id, rt, by, ref }。ref は並び順の判定に使う「その位置以下で最初の普通の投稿」のID
  // （リポストのIDは元ツイートの古いIDなので、新しい・古いの判定に使えないため）
  const ordOf = k => k.ref || (k.rt ? null : k.id);

  function onFollowing() {
    // 新版：ホームのタブに data-pinned-timeline="following" などが付いている
    const tabs = document.querySelectorAll('[role="tab"][data-pinned-timeline]');
    if (tabs.length) {
      const f = document.querySelector('[role="tab"][data-pinned-timeline="following"]');
      if (!f) return true;                                      // フォロー中のタブが無い＝おすすめを隠している等
      return f.getAttribute('aria-selected') === 'true' || f.hasAttribute('data-active');
    }
    const sel = document.querySelectorAll('[role="tab"][aria-selected="true"]');
    if (!sel.length) return true;                               // タブが無い＝おすすめを隠している
    for (const t of sel) if (/フォロー中|Following/.test(t.textContent || '')) return true;
    return false;
  }

  // 上部バーの下端（ここより下がタイムライン）。測るのは少し重いので、続けて呼ばれた時は前の値を使う
  let hbVal = 0, hbAt = 0;
  function headerBottom() {
    if (now() - hbAt < 3000) return hbVal;                     // 上部バーの高さはめったに変わらないので3秒覚えておく
    hbVal = CONFIG.headerFallback;
    const x = Math.round(innerWidth * 0.85);
    for (let y = 0; y <= 260; y += 8) {
      const el = document.elementFromPoint(x, y);
      if (el && el.closest('[data-testid="cellInnerDiv"], li[data-index], [data-href], article')) { hbVal = y; break; }
    }
    hbAt = now();
    return hbVal;
  }

  function rendered() {
    const list = [];
    for (const art of tweetArticles()) {
      const r = art.getBoundingClientRect();
      if (r.height > 0) list.push({ art, r });
    }
    return list.sort((a, b) => a.r.top - b.r.top);
  }

  // 画面のいちばん上の投稿（リポストも含む。広告は飛ばす）
  function topTweet() {
    const top = headerBottom();
    const list = rendered();
    for (let n = 0; n < list.length; n++) {
      const { art, r } = list[n];
      if (r.bottom <= top + 24) continue;
      if (r.top >= innerHeight) break;
      const i = info(art);
      if (!i) continue;
      let ref = i.rt ? null : i.id;
      for (let k = n + 1; !ref && k < list.length; k++) {
        const j = info(list[k].art);
        if (j && !j.rt) ref = j.id;
      }
      return { id: i.id, rt: i.rt, by: i.by, ref };
    }
    return null;
  }

  function findArticle(k) {
    if (!k) return null;
    if (typeof k === 'string') k = { id: k };
    let loose = null;
    for (const art of tweetArticles()) {
      const i = info(art);
      if (!i || i.id !== k.id) continue;
      if (k.rt) { if (i.rt && (!k.by || i.by === k.by)) return art; }   // リポストは「誰の」まで一致させる
      else if (!i.rt) return art;
      else loose = loose || art;
    }
    return loose;
  }

  // しおりより古い投稿まで来てしまったか（会話の親ツイート対策で、末尾3件が全部古い時だけ判定）
  function passed(id) {
    if (!id) return null;
    const target = BigInt(id);
    const tw = [];
    for (const { art } of rendered()) {
      const i = info(art);
      if (i && !i.rt) tw.push({ art, id: BigInt(i.id) });
    }
    if (tw.length < 3 || !tw.slice(-3).every(t => t.id < target)) return null;
    let k = tw.length - 1;
    while (k > 0 && tw[k - 1].id < target) k--;
    return tw[k].art;                                            // しおり直後（より古い側）の投稿
  }

  // 読み込み済みの中で、しおりの次に古い投稿
  function closestOlder(id) {
    if (!id) return null;
    const target = BigInt(id);
    let best = null;
    for (const { art } of rendered()) {
      const i = info(art);
      if (!i || i.rt) continue;
      const v = BigInt(i.id);
      if (v < target && (!best || v > best.v)) best = { art, id: i.id, v };
    }
    return best;
  }

  let bmCache;                                                   // 毎回ストレージを読まないよう記憶しておく
  const load = () => {
    if (bmCache === undefined) {
      try { bmCache = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { bmCache = null; }
    }
    return bmCache;
  };
  function save() {
    if (!isHome() || !onFollowing()) return;
    const t = topTweet();
    if (!t) return;
    setBookmark(t);
  }
  function setBookmark(k) {
    bmCache = { id: k.id, rt: !!k.rt, by: k.by || '', ref: k.ref || null, at: now() };
    try { localStorage.setItem(KEY, JSON.stringify(bmCache)); } catch (e) {}
  }

  let state = 'idle';        // idle | tracking | restoring
  let abort = false;
  let suppressUntil = 0;
  let markKey = null;

  function setMark(k) {
    markKey = k;
    document.querySelectorAll('article[data-xt-mark]').forEach(a => a.removeAttribute('data-xt-mark'));
    reMark();
  }
  function reMark() {
    if (!markKey || document.querySelector('article[data-xt-mark]')) return;
    const a = findArticle(markKey);
    if (a && !a.hasAttribute('data-xt-mark')) a.setAttribute('data-xt-mark', '');
  }

  function landOn(art, k, why) {
    if (why) autoNote(why);
    suppressUntil = now() + 1500;
    scrollToY(Math.max(0, art.getBoundingClientRect().top + scrollY - headerBottom()));
    if (k) setMark(k);
    setTimeout(() => {                                           // 画像の読み込みでずれた分を補正
      const a = (k && findArticle(k)) || (art.isConnected ? art : null);
      if (a) {
        const d = a.getBoundingClientRect().top - headerBottom();
        if (Math.abs(d) > 12) { suppressUntil = now() + 1200; if (why) autoNote(why + '(微調整)'); scrollByY(d); }
      }
      captureAnchor();
    }, 700);
  }

  const STEP = Math.min(1, Math.max(0.2, CONFIG.searchStep || 0.5));   // 探す時に1回で進む量（画面何枚分か）
  // 画面内に投稿が描かれるまで待つ（読み込みが遅い時に、描かれないまま先へ進まないように）
  async function waitDrawn() {
    for (let i = 0; i < 20; i++) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const vis = rendered().filter(x => x.r.bottom > 0 && x.r.top < innerHeight);
      if (vis.length && vis.every(x => x.art.isConnected)) return;
      await sleep(50);
    }
  }
  async function stepDown() {
    const de = document.scrollingElement || document.documentElement;
    const h0 = de.scrollHeight;
    // 上から少しずつ進め、すべての投稿をXに一度表示させる（飛ばすと、途中の投稿をXが高さを知らないままになり、
    // その後しおりから上へ読み進めた時、上に現れるたびにXが位置を合わせ直して画面がガクッとずれるため）
    scrollByY(Math.round(innerHeight * STEP));
    await waitDrawn();                                           // 画面内の投稿が描かれるまで待つ
    await sleep(Math.max(0, CONFIG.searchWait));                 // Xが高さを測り終えるのを待つ
    if (innerHeight + scrollY >= de.scrollHeight - 200) {       // 一番下：続きの読み込みを待つ
      for (let i = 0; i < 25; i++) {
        await sleep(200);
        if (de.scrollHeight > h0 + 100) return true;
      }
      return false;
    }
    return true;
  }

  async function restore(manual) {
    if (state === 'restoring' || !isHome()) return;
    if (!manual && !onFollowing()) return;
    const bm = load();
    if (!bm) {
      if (manual) toast('まだしおりがありません（フォロー中を指でスクロールすると記録されます）', 3000);
      return;
    }
    state = 'restoring';
    abort = false;
    let msg = '', target = null, blind = 0;
    const HIT = '前回の続きです（オレンジ線より上が新着）';
    try {
      for (let step = 0; ; step++) {
        if (abort) { msg = '探すのをやめました'; break; }
        if (!isHome()) break;
        toast(`前回の位置を探しています…${step ? ` (${step})` : ''}　触ると中止`, 0);
        if (step === 1) cover(true);                             // 探している間の画面の動きを隠す
        const hit = findArticle(bm);
        if (hit) { target = { art: hit, key: bm }; msg = HIT; break; }
        // 投稿を1件も見分けられない（Xの画面の作りが変わった等）→ 遡り続けないで止める
        if (rendered().some(x => info(x.art))) blind = 0;
        else if (++blind >= 5) { msg = '投稿を見つけられません（Xの画面の作りが変わったかもしれません）'; break; }
        const ord = ordOf(bm);
        if (passed(ord)) {
          // 行き過ぎた：半画面ずつ戻って細かく探す。しおりより新しい投稿が画面上端に来たら打ち切り
          let found = null;
          for (let k = 0; k < 40 && !found && !abort; k++) {
            scrollByY(-Math.round(innerHeight * 0.5));
            await sleep(200);
            found = findArticle(bm);
            const t = topTweet();
            if (!found && t && t.ref && BigInt(t.ref) > BigInt(ord)) break;
          }
          if (found) { target = { art: found, key: bm }; msg = HIT; break; }
          // 消えていた（リポスト取り消し・削除）→ すぐ下にあった投稿、無ければ次に古い投稿を新しいしおりに
          const fbArt = (bm.rt && findArticle(ord)) || (closestOlder(ord) || {}).art;
          const fi = fbArt && info(fbArt);
          if (fi) {
            const key = { id: fi.id, rt: false, by: '', ref: fi.id };
            setBookmark(key);
            target = { art: fbArt, key };
          }
          msg = 'しおりの投稿が消えていたので、その近くに移動しました';
          break;
        }
        if (step >= CONFIG.maxSearchSteps * 2.5 / STEP) { msg = 'しおりが遠すぎて見つかりませんでした'; break; }
        if (!(await stepDown())) { msg = 'これ以上さかのぼれず、見つかりませんでした'; break; }
      }
      if (target) landOn(target.art, target.key);
    } finally {
      cover(false);
      state = 'tracking';
      suppressUntil = Math.max(suppressUntil, now() + 1200);
      toast(msg, msg ? 2500 : -1);
    }
  }

  /* ---------- 3. 指の操作の見分け（指で動かしたスクロールか、Xが勝手に動かしたか） ---------- */
  // スマホのFirefoxでは指の移動の通知（touchmove）が届かないことがあるため、
  // 確実に届く「触れた（touchstart）・離した（touchend）」とスクロールの続き具合で判定する。
  let touchDown = false, touchSeen = 0, touchScrolled = false, lastTouchEnd = 0, lastEndScrolled = false, lastWheel = 0;
  let lastScrollTs = 0, newSeq = false, seqUser = false, seqStartY = 0, lastY = 0, idleTimer = 0, lastUserScrollAt = 0;
  let anchorTop = null, anchorAt = 0;   // しおりの投稿が最後に確認された画面上の位置と、その時刻
  let seqSaved = true;                  // 指で動かした分をしおりに記録済みか

  const fingerDown = () => touchDown && now() - touchSeen < 8000;   // touchend を取りこぼした時の保険つき
  // 指が触れている／指で動かしたスクロール（惰性を含む）が続いている間は「操作中」。この間しおり機能は何もしない
  const busy = () => fingerDown() || now() - lastWheel < 300 || (seqUser && now() - lastScrollTs < 400);

  function saveUserPosition() {
    if (seqSaved || state !== 'tracking' || !isHome() || now() < suppressUntil) return;
    seqSaved = true;
    save();
    captureAnchor();
  }
  addEventListener('touchstart', () => {
    // 読み終えた直後に新着ボタン等をタップしても、直前に読んでいた位置が先に記録されるように
    // ただし惰性で流れている最中に指を置いた（続けて弾いた）時は、画面の位置を測る重い処理をしない。
    // スクロール中に測ると、スマホのFirefoxは描画が遅れて、描き終わっていない部分が一瞬見えるため
    // （位置は、スクロールが止まった時に記録される）
    if (seqUser && !touchDown && now() - lastScrollTs > 200) saveUserPosition();
    touchDown = true; touchSeen = now(); touchScrolled = false; newSeq = true;
    if (state === 'restoring') abort = true;                     // 探している最中に触ったら中止
  }, { passive: true, capture: true });
  const onTouchEnd = () => { touchDown = false; lastTouchEnd = now(); lastEndScrolled = touchScrolled; };
  addEventListener('touchend', onTouchEnd, { passive: true, capture: true });
  addEventListener('touchcancel', onTouchEnd, { passive: true, capture: true });
  addEventListener('touchmove', () => { touchSeen = now(); if (state === 'restoring') abort = true; }, { passive: true, capture: true });
  addEventListener('wheel', () => { lastWheel = now(); newSeq = true; if (state === 'restoring') abort = true; }, { passive: true, capture: true });

  addEventListener('scroll', () => {
    const t = now();
    const mine = t - selfScrollAt < 100;
    // 新しいひと続きのスクロール：触れ直した時、または0.6秒以上止まっていた後
    if (newSeq || t - lastScrollTs > 600) { newSeq = false; seqStartY = lastY; seqUser = false; }
    if (!mine && (fingerDown() || t - lastWheel < 300 || (lastEndScrolled && t - lastTouchEnd < 300))) seqUser = true;
    if (touchDown && !mine) { touchScrolled = true; touchSeen = t; }
    lastScrollTs = t;
    if (seqUser && !mine) { lastUserScrollAt = t; seqSaved = false; }
    lastY = scrollY;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(onIdle, 450);
  }, { passive: true });

  function captureAnchor() {
    const bm = load();
    const a = bm && findArticle(bm);
    anchorTop = a ? a.getBoundingClientRect().top : null;
    anchorAt = now();
  }

  function onIdle() {
    lastY = scrollY;
    if (busy()) { idleTimer = setTimeout(onIdle, 300); return; }   // まだ指が触れている → 離れて止まるまで待つ
    reMark();
    if (state !== 'tracking' || !isHome() || now() < suppressUntil) return;
    if (seqUser) { saveUserPosition(); return; }
    // 指を使っていないのに画面1枚以上上へ飛んだ＝Xが最新へ飛ばした（新着ボタン・ホームボタン等）
    if (CONFIG.autoRestore && seqStartY - scrollY > innerHeight * 1.2) { autoNote(`最新へ飛んだ(${Math.round(seqStartY - scrollY)}px)`); restore(false); return; }
    checkDisplaced(true);
  }

  // 自分でスクロールしていないのに、しおりの投稿が画面上でずれた
  // （引っぱって更新・新着の差し込み・Xの描き直し）→ 元の位置へ戻し、オレンジ線もそこへ移す
  let lastCheck = 0;
  function checkDisplaced(force) {
    if (state !== 'tracking' || !CONFIG.autoRestore || !isHome() || now() < suppressUntil) return;
    if (busy() || document.hidden || anchorTop === null || !onFollowing()) return;
    if (lastUserScrollAt > anchorAt) { anchorTop = null; return; }  // 指で動かした後の位置はまだ記録前 → 何もしない
    if (!force && (now() - lastScrollTs < 450 || now() - lastCheck < 500)) return;
    lastCheck = now();
    const bm = load();
    if (!bm) return;
    const a = findArticle(bm);
    if (a) {
      const moved = a.getBoundingClientRect().top - anchorTop;
      if (Math.abs(moved) > innerHeight * 0.4) landOn(a, bm, `しおりがずれた(${Math.round(moved)}px)`);
      return;
    }
    // しおりの投稿ごと描き直された（更新で大量に差し込まれた等）→ 探し直す
    if (tweetArticles().length >= 5) { anchorTop = null; autoNote('しおりが消えた→探し直し'); restore(false); }
  }

  /* ---------- 4. ボタン・通知 ---------- */
  let btn = null, toastEl = null, toastTimer = 0, coverEl = null;
  function cover(on) {
    if (!ensureUI()) return;
    coverEl.classList.toggle('xt-on', on);
  }
  function ensureUI() {
    if (!document.body) return false;
    if (!coverEl || !coverEl.isConnected) {
      coverEl = document.createElement('div');
      coverEl.id = 'xt-cover';
      coverEl.addEventListener('click', () => { if (state === 'restoring') abort = true; });
      document.body.appendChild(coverEl);
    }
    if (!btn || !btn.isConnected) {
      btn = document.createElement('button');
      btn.id = 'xt-btn';
      btn.type = 'button';
      btn.textContent = '🔖';
      btn.setAttribute('aria-label', '前回の続きへ');
      btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); restore(true); });
      btn.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); showDiag(); });   // 長押し
      document.body.appendChild(btn);
    }
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.id = 'xt-toast';
      document.body.appendChild(toastEl);
    }
    return true;
  }
  function updateBtn() {
    if (ensureUI()) btn.classList.toggle('xt-show', isHome());
  }
  function toast(text, ms) {
    if (!ensureUI()) return;
    clearTimeout(toastTimer);
    if (!text || ms === -1) { toastEl.classList.remove('xt-on'); return; }
    toastEl.textContent = text;
    toastEl.classList.add('xt-on');
    if (ms > 0) toastTimer = setTimeout(() => toastEl.classList.remove('xt-on'), ms);
  }

  /* ---------- 診断（🔖を長押し）：画像付きの投稿の作りを、本文・名前を除いて表示する ---------- */
  function outline(el, depth, out) {
    if (out.length > 400 || depth > 30) return;
    let line = '  '.repeat(depth) + el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
    if (cls.length) line += '.' + cls.slice(0, 8).join('.') + (cls.length > 8 ? '…' : '');
    for (const a of el.attributes) {
      if (a.name === 'class') continue;
      let v = a.value;
      if (a.name === 'href' || a.name === 'data-href') v = v.replace(/^\/[^/]+\//, '/~/').replace(/\d{6,}/g, 'N');
      else if (a.name === 'src') v = v.replace(/^(https:\/\/[^/]+\/[^/]+\/).*$/, '$1…');
      else if (a.name === 'style') v = v.replace(/url\([^)]*\)/g, 'url(…)');
      else if (!/^(data-|role$|aria-selected$|type$|dir$|style$)/.test(a.name)) continue;
      line += ` ${a.name}="${v.slice(0, 80)}"`;
    }
    if (el.hasAttribute('data-xt-ar')) line += '  ◀縮小' + (el.hasAttribute('data-xt-root') ? '' : '(比率不明)');
    out.push(line);
    for (const c of el.children) if (!/^(svg|path|use|g)$/i.test(c.tagName)) outline(c, depth + 1, out);
  }
  function showDiag() {
    const arts = rendered().map(x => x.art).filter(a => a.querySelector(NEW_MEDIA + ',' + MEDIA_SEL));
    const a = arts.find(x => x.getBoundingClientRect().bottom > 0) || arts[0];
    const out = [`x-tuning ${typeof GM_info !== 'undefined' ? GM_info.script.version : ''} ${innerWidth}x${innerHeight} 投稿${tweetArticles().length}件`];
    if (a) outline(a.parentElement || a, 0, out); else out.push('画像付きの投稿が見つかりません');
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:5vh 4vw;z-index:2147483002;background:#fff;color:#000;display:flex;flex-direction:column;padding:8px;border-radius:8px;box-shadow:0 4px 20px #0008';
    const ta = document.createElement('textarea');
    ta.readOnly = true; ta.value = out.join('\n');
    ta.style.cssText = 'flex:1;font:10px/1.3 monospace;white-space:pre;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;margin-top:8px';
    const mk = (t, f) => { const b = document.createElement('button'); b.textContent = t; b.style.cssText = 'flex:1;padding:10px;font-size:15px'; b.onclick = f; row.appendChild(b); };
    mk('コピー', () => { ta.select(); try { navigator.clipboard.writeText(ta.value).then(() => toast('コピーしました', 1500), () => document.execCommand('copy')); } catch (e) { document.execCommand('copy'); } });
    mk('閉じる', () => box.remove());
    box.append(ta, row);
    document.body.appendChild(box);
  }

  /* ---------- 5. 起動・ページ移動 ---------- */
  let entering = false;
  async function onEnterHome(initial) {
    if (entering) return;
    entering = true;
    try {
      for (let i = 0; i < 50 && !document.querySelector(ART); i++) await sleep(200);
      await sleep(initial ? 1200 : 700);
      if (!isHome()) return;
      if (state === 'idle') state = 'tracking';
      lastY = scrollY;
      if (!CONFIG.autoRestore) return;
      for (let i = 0; i < 15 && !onFollowing(); i++) await sleep(200);
      if (!onFollowing() || !isHome()) return;
      const bm = load();
      if (!bm) return;
      const a = findArticle(bm);
      if (a) {
        const r = a.getBoundingClientRect();
        if (r.bottom > 0 && r.top < innerHeight) {                // もう見えている → 上端にそろえるだけ
          if (Math.abs(r.top - headerBottom()) > 40) landOn(a, initial ? bm : null);
          else { if (initial) setMark(bm); captureAnchor(); }
          return;
        }
      }
      restore(false);
    } finally {
      entering = false;
    }
  }

  // 画面の書き換えの見張り：
  //  ・画像の大きさ指定は、追加されたその場で（表示より前に）行う
  //  ・しおりの見回りは、操作中は待って、止まってからまとめて行う
  let scanTimer = 0;
  function scan() {
    if (busy()) { scanTimer = setTimeout(scan, 300); return; }
    scanTimer = 0;
    if (CONFIG.shrinkMedia) {                                    // 画像の枠が後から整えられた時のため、画面内をもう一度
      // 位置は測らない（測ると画面の描き直しが起きる）。大きさが決まっていない投稿だけ調べ直す
      for (const art of tweetArticles()) if (!art.querySelector('[data-xt-root]')) sizeArticle(art);
    }
    reMark();
    checkDisplaced(false);
  }
  const mo = new MutationObserver(records => {
    addStyle();
    const added = [];
    for (const r of records) {
      if (r.type === 'childList') { for (const n of r.addedNodes) added.push(n); continue; }
      // 新版は画像の縦横比（aspect-ratio / padding-bottom）を後から付けることがある。
      // 付いたその場で（画面に描かれる前に）大きさを決めて、スクロール後に縮んでずれるのを防ぐ
      const t = r.target;
      if (r.attributeName === 'data-href') added.push(t);
      else if (t.style && (t.style.aspectRatio || t.style.paddingBottom.includes('%'))) {
        // Xが枠を別の投稿に使い回した時は、縮める幅を新しい画像の縦横比で計算し直す
        const root = t.closest('[data-xt-root]');
        if (root) { if (!root.matches(OLD_ART + ' *')) applyRoot(root); }
        else added.push(t);
      }
    }
    if (added.length) sizeMediaIn(added);
    if (!scanTimer) scanTimer = setTimeout(scan, 200);
  });
  mo.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'data-href'] });   // ページの最初から見張る

  let lastPath = location.pathname;
  function boot() {
    addStyle();
    updateBtn();
    if (document.body) sizeMediaIn([document.body]);
    if (isHome()) onEnterHome(true);
    let wasFollowing = isHome() && onFollowing();
    setInterval(() => {
      const p = location.pathname;
      if (p !== lastPath) {
        lastPath = p;
        if (p === '/home') onEnterHome(false);
      } else if (p === '/home') {                                 // リスト等のタブから「フォロー中」に戻った
        const f = onFollowing();
        if (f && !wasFollowing) onEnterHome(false);
        wasFollowing = f;
      }
      updateBtn();
    }, 700);
  }

  addStyle();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
