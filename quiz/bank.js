// 問題リストのクラウド保存（歌詞パネル・連想ワード・顔当て・早押しの準備した問題で共通）
//
// しくみ
// - 準備画面のパスワード（preplock.js と同じもの）から、PBKDF2 で「保存場所の名前（64桁）」と「暗号のかぎ」を作る。
//   パスワードそのものはどこにも送らない・残さない。準備画面でパスワードを入れると、その端末は自動でつながる（端末ごとに1回）。
// - Firebase の banks/<保存場所の名前>/<ページ> に、問題リストを AES-GCM で暗号にして置く。消すのは司会が自分で消したときだけ。
//   ルールで banks の一覧は読めないので、パスワードを知らない人は保存場所の名前が分からず、読めても中身は暗号のまま。
// - 写真・画像・音は1つずつ banks/<名前>/m/<ページ>_<ハッシュ> に置き、新しいものだけを送る。
// - 端末には保存場所の名前と暗号のかぎだけを覚える（localStorage quizBank）。
// - いちばん新しい変更が勝つ。2つの端末で同時に変えていたときは、両方の問題を残す（同じ問題はこの端末の内容を使う）。
// - 準備画面のパスワードを変えると保存場所も変わるので、変えるときは前の問題を書き出してから移すこと。

const LINK_KEY = 'quizBank';
const SALT = 'namacha-quiz-bank-v1';
const ITER = 300000;
const MAX_BOX = 9500000;   // Firebase の1つの文字の上限（10MB）より少し小さく

const te = new TextEncoder(), td = new TextDecoder();
function b64(u8){ let s = ''; for(let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
const jget = k => { try{ const v = localStorage.getItem(k); return v == null ? null : JSON.parse(v); }catch(e){ return null; } };
const jset = (k, v) => { try{ v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); }catch(e){} };
const el = (tag, attrs = {}, text = '') => { const e = document.createElement(tag); Object.assign(e, attrs); if(text) e.textContent = text; return e; };
const hhmm = t => { const d = new Date(t); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };

export async function deriveLink(word){
  const pw = String(word).normalize('NFKC').trim();
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(SALT), iterations: ITER }, base, 512));
  return { id: hex(bits.slice(0, 32)), k: b64(bits.slice(32)), v: 1 };
}
// この端末のつながりを外す（準備画面の「鍵をかけ直す」から呼ぶ）
export function forgetLink(){ jset(LINK_KEY, null); }
const keyCache = new Map();
async function aesKey(link){
  if(!keyCache.has(link.k)) keyCache.set(link.k, await crypto.subtle.importKey('raw', unb64(link.k), 'AES-GCM', false, ['encrypt', 'decrypt']));
  return keyCache.get(link.k);
}
async function enc(link, obj){
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(link), te.encode(JSON.stringify(obj))));
  return { iv: b64(iv), d: b64(ct) };
}
async function dec(link, box){
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, await aesKey(link), unb64(box.d));
  return JSON.parse(td.decode(pt));
}
const mediaHash = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)))).slice(0, 32);

// opts:
//   page: 'ly' | 'rs' | 'fc' | 'hy'   box: 表示を入れる要素   db, fb: { ref, get, set, remove, onValue, tx(runTransaction) }
//   signedIn: 匿名ログインできたか   verify(pw)：準備画面のパスワードとして正しいか（preplock.js の checkPrepPw）
//   getQ(), setQ(arr)（端末に保存して画面を描き直す。クラウドには送らない）
//   toCloud(q), fromCloud(q)：送る前・受け取った後の形を整える
//   mediaOf(q)：この問題の写真・画像・音（data: の文字）。なければ ''（非同期でもよい）
//   withMedia(q, data)：受け取った写真などを問題に戻す（非同期でもよい）。戻した問題を返す
//   isSample(q)：手を入れていないサンプル問題か   keyOf(q)：同じ問題かを見分ける文字
//   isEditing()：問題の編集画面を開いているか
export function setupBank(o){
  const P = o.page, base = id => 'banks/' + id + '/';
  const mpath = (id, h) => base(id) + 'm/' + P + '_' + h;
  const syncKey = P + '.bankSync', modKey = P + '.qsT';
  let link = jget(LINK_KEY);
  if(!link || !/^[0-9a-f]{64}$/.test(link.id || '') || !link.k) link = null;
  let status = '', busy = false, again = false, timer = null, unsub = null, bigCount = 0, noteText = '';

  const sync = () => { const s = jget(syncKey); return s && link && s.id === link.id ? s : null; };
  const setSync = s => jset(syncKey, s);
  const localT = () => +jget(modKey) || 0;

  // ---------- 送る・受け取る ----------
  async function pack(Q){
    const list = [], media = {};
    for(const q0 of Q){
      const q = { ...(o.toCloud ? o.toCloud(q0) : q0) };
      const m = o.mediaOf ? await o.mediaOf(q0) : '';
      if(m){ const h = await mediaHash(m); media[h] = m; q.__m = h; }
      list.push(q);
    }
    return { list, media };
  }
  async function push(){
    if(!link) return;
    if(busy){ again = true; return; }
    busy = true; draw('saving');
    try{
      for(let tries = 0; ; tries++){
        const s = sync();
        const { list, media } = await pack(o.getQ());
        const known = new Set((s && s.media) || []), sent = new Set();
        let big = 0;
        for(const [h, data] of Object.entries(media)){
          if(known.has(h)){ sent.add(h); continue; }
          const box = await enc(link, data);
          if(box.d.length > MAX_BOX){ big++; continue; }   // 大きすぎるものはこの端末にだけ残す
          await o.fb.set(o.fb.ref(o.db, mpath(link.id, h)), box);
          sent.add(h);
        }
        bigCount = big;
        const box = await enc(link, list);
        let t = 0;
        // 最後に読んだ（送った）ときから、別の端末が変えていなければ送る（変えていたら止まる）
        const r = await o.fb.tx(o.fb.ref(o.db, base(link.id) + P), cur => {
          // 初めは手元に何もない（null）ことがあるので、そのときは「何もしない」を出して、サーバーの本当の値でやり直してもらう
          if(cur == null && s && s.t) return null;
          const ct = cur && typeof cur.t === 'number' ? cur.t : 0;
          if(ct !== (s ? s.t : 0)) return;
          t = Math.max(Date.now(), ct + 1);
          return { t, iv: box.iv, d: box.d };
        });
        if(r.committed && !t){ setSync({ ...s, t: 0 }); continue; }   // クラウドの問題が消えていた：新しく送り直す
        if(r.committed){
          // 使わなくなった写真などを消す
          for(const h of known) if(!media[h]) await o.fb.remove(o.fb.ref(o.db, mpath(link.id, h))).catch(() => {});
          setSync({ id: link.id, t, media: [...sent] });
          jset(modKey, t);
          status = 'ok:' + t;
          break;
        }
        // 別の端末が先に変えていた：両方の問題を残してから、もう一度送る
        if(tries >= 4) throw new Error('conflict');
        await pull({ merge: true, quiet: true });
      }
    }catch(e){ console.warn('クラウドに保存できませんでした', e); status = 'ng'; }
    busy = false; draw();
    if(again){ again = false; push(); }
  }
  // クラウドの内容を受け取る。merge のときは、この端末だけにある問題も残す（skipSamples ならサンプルは足さない）
  async function pull({ merge = false, skipSamples = false, quiet = false } = {}){
    const snap = await o.fb.get(o.fb.ref(o.db, base(link.id) + P));
    if(!snap.exists()) return { found: false, added: 0 };
    const doc = snap.val();
    let list = await dec(link, doc);
    if(!Array.isArray(list)) list = [];
    // 写真など：この端末にあるものはそのまま使い、ないものだけ受け取る
    const used = new Set(), have = new Map();
    if(o.mediaOf) for(const q of o.getQ()){ const m = await o.mediaOf(q); if(m) have.set(await mediaHash(m), m); }
    const out = [];
    for(let q of list){
      const h = q.__m; delete q.__m;
      if(o.fromCloud) q = o.fromCloud(q);
      if(h && o.withMedia){
        used.add(h);
        let m = have.get(h);
        if(!m){ const im = await o.fb.get(o.fb.ref(o.db, mpath(link.id, h))); m = im.exists() ? await dec(link, im.val()) : ''; }
        if(m) q = await o.withMedia(q, m);
      }
      out.push(q);
    }
    list = out;
    let added = 0;
    if(merge){
      const local = o.getQ();
      const byId = new Map(local.map(q => [q.id, q]));
      const keys = new Set(list.map(o.keyOf));
      list = list.map(q => byId.get(q.id) || q);
      const ids = new Set(list.map(q => q.id));
      for(const q of local){
        if(ids.has(q.id) || keys.has(o.keyOf(q)) || (skipSamples && o.isSample(q))) continue;
        list.push(q); added++;
      }
    }
    o.setQ(list);
    setSync({ id: link.id, t: doc.t, media: [...used] });
    // まぜたときは、この端末の内容もあとで送れるよう「この端末で変えた」印をクラウドより新しくしておく
    jset(modKey, merge ? Math.max(localT(), doc.t + 1) : doc.t);
    if(!quiet){ status = 'ok:' + doc.t; draw(); }
    return { found: true, added };
  }
  // ページを開いたとき・パスワードを入れたときの合わせ方
  async function start(first){
    if(!link || !o.signedIn) return;
    busy = true; draw('loading');
    let msg = '';
    try{
      const s = sync();
      if(!s){
        // この端末で初めて：クラウドの問題に、この端末の問題を足す（手を入れていないサンプルは足さない）
        const r = await pull({ merge: true, skipSamples: true, quiet: true });
        busy = false;
        if(!r.found || r.added){ await push(); }
        else { jset(modKey, sync().t); status = 'ok:' + sync().t; }
        if(first) msg = !r.found ? 'この端末の問題をクラウドに保存しました。' : r.added ? `クラウドの問題を読み込み、この端末にあった${r.added}問を足しました。` : 'クラウドの問題を読み込みました。';
      }else{
        const meta = await o.fb.get(o.fb.ref(o.db, base(link.id) + P + '/t'));
        busy = false;
        if(!meta.exists()) await push();
        else if(meta.val() > s.t) await pull({ merge: localT() > s.t });
        else if(localT() > s.t) await push();
        else status = 'ok:' + s.t;
        if(localT() > (sync() || {}).t) await push();   // 足した問題があれば送る
      }
    }catch(e){ console.warn('クラウドの問題を読めませんでした', e); busy = false; status = 'ng-load'; }
    noteText = msg; draw();
    watch();
  }
  // 別の端末で変わったら、編集していないときに読み込み直す
  function watch(){
    if(unsub) unsub();
    unsub = o.fb.onValue(o.fb.ref(o.db, base(link.id) + P + '/t'), snap => {
      const s = sync();
      if(!snap.exists() || !s || snap.val() <= s.t || busy || o.isEditing()) return;
      busy = true;
      pull({ merge: localT() > s.t }).catch(() => {}).finally(() => { busy = false; if(localT() > (sync() || {}).t) push(); });
    }, () => {});
  }
  async function linkWith(pw){
    if(!o.signedIn) return;
    const nl = await deriveLink(pw);
    if(link && link.id === nl.id){ if(!unsub) start(false); return; }
    link = nl; jset(LINK_KEY, link);
    await start(true);
  }

  // ---------- 表示 ----------
  function draw(now){
    const box = o.box; if(!box) return;
    box.innerHTML = '';
    box.className = 'bankBox';
    box.style.cssText = 'border:1px solid var(--line); border-radius:10px; padding:10px; margin:6px 0 10px; font-size:13px';
    if(!o.signedIn){
      box.append(el('div', { className: 'muted' }, 'いまは通信できないため、問題はこの端末だけに保存されます。ページを開き直すと、クラウドに保存できます。'));
      return;
    }
    if(!link){
      box.append(el('div', { style: 'font-weight:700; margin-bottom:4px' }, 'この端末はまだクラウドにつながっていません'),
        el('div', { className: 'muted' }, '準備画面のパスワードを入れると、問題がクラウドに保存されて、どの端末でも同じ問題が出ます（端末ごとに1回だけ）。'));
      if(noteText) box.append(el('div', { className: 'muted', style: 'margin-top:4px' }, noteText));
      const inp = el('input', { type: 'password', placeholder: '準備画面のパスワード', autocomplete: 'current-password' });
      inp.style.marginTop = '8px';
      const err = el('div', { className: 'err' });
      const btn = el('button', { className: 'btn primary sm' }, 'クラウドにつなぐ'); btn.style.cssText = 'width:100%; margin-top:8px';
      const go = async () => {
        const w = inp.value;
        if(!w){ err.textContent = 'パスワードを入れてください'; return; }
        btn.disabled = true; btn.textContent = '確かめています…'; err.textContent = '';
        let ok = false; try{ ok = await o.verify(w); }catch(e){}
        if(!ok){ btn.disabled = false; btn.textContent = 'クラウドにつなぐ'; err.textContent = 'パスワードが違います'; inp.select(); return; }
        inp.value = '';
        try{ await linkWith(w); }catch(e){ btn.disabled = false; btn.textContent = 'クラウドにつなぐ'; err.textContent = 'この端末ではつなげませんでした'; }
      };
      btn.onclick = go;
      inp.addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing) go(); });
      box.append(inp, err, btn);
      return;
    }
    const st = now === 'saving' ? 'クラウドに保存しています…' : now === 'loading' ? 'クラウドの問題を読んでいます…'
      : status === 'ng' ? 'クラウドに保存できませんでした。通信を確かめてください（この端末には保存されています。次に開いたときにもう一度送ります）'
      : status === 'ng-load' ? 'クラウドの問題を読めませんでした。通信を確かめて、「読み込み直す」を押してください'
      : status.startsWith('ok:') ? `クラウドに保存済み（${hhmm(+status.slice(3))}）` : '';
    const line = el('div', { className: 'row', style: 'align-items:center' });
    const left = el('div', { style: 'flex:1 1 auto' });
    left.append(el('div', { style: 'font-weight:700' }, '☁ 問題はクラウドに保存されます'),
      el('div', { className: status.startsWith('ng') && !now ? 'err' : 'muted', style: 'margin-top:2px' }, st));
    const re = el('button', { className: 'btn sm' }, '読み込み直す'); re.style.flex = '0 0 auto';
    re.onclick = async () => {
      if(o.isEditing() && !confirm('編集中の問題があります。保存せずにクラウドの問題を読み込みますか？')) return;
      noteText = ''; busy = true; draw('loading');
      try{ const s = sync(); await pull({ merge: !!s && localT() > s.t }); }catch(e){ status = 'ng-load'; }
      busy = false; draw(); if(localT() > (sync() || {}).t) push();
    };
    line.append(left, re); box.append(line);
    if(bigCount) box.append(el('div', { className: 'err', style: 'margin-top:4px' }, `大きすぎてクラウドに入らなかった写真・音が${bigCount}つあります（この端末には残っています）。小さくしたものに入れ替えてください。`));
    if(noteText) box.append(el('div', { className: 'muted', style: 'margin-top:4px' }, noteText));
    // めったに使わないので小さく：クラウドから消す
    const del = el('a', { href: '#' }, 'このクイズの問題をクラウドから消す');
    const dline = el('div', { className: 'muted', style: 'margin-top:6px; font-size:11px; text-align:right' }); dline.append(del);
    del.onclick = async e => {
      e.preventDefault();
      if(!confirm('このクイズの問題を、クラウドから消しますか？\n（この端末の問題は残ります。この端末のクラウドへのつながりも外れます。ほかの端末を開くと、その端末の問題がまた保存されます）')) return;
      try{
        await o.fb.remove(o.fb.ref(o.db, base(link.id) + P));
        for(const h of ((sync() || {}).media || [])) await o.fb.remove(o.fb.ref(o.db, mpath(link.id, h))).catch(() => {});
      }catch(err){ alert('消せませんでした。通信を確かめてください'); return; }
      if(unsub){ unsub(); unsub = null; }
      jset(syncKey, null); jset(LINK_KEY, null); link = null; status = ''; noteText = 'クラウドから消して、この端末のつながりを外しました。'; draw();
    };
    box.append(dline);
  }

  draw();
  if(link) start(false);
  return {
    // 問題リストを変えたら呼ぶ（少し待ってからクラウドに送る）
    changed(){
      jset(modKey, Date.now());
      if(!link || !o.signedIn) return;
      clearTimeout(timer); timer = setTimeout(push, 1200);
      draw('saving');
    },
    linkWith: pw => linkWith(pw).catch(e => console.warn(e)),
    redraw: () => draw()
  };
}
