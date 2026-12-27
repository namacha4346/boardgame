// 問題リストのクラウド保存（歌詞パネル・連想ワード・顔当ての3つで共通）
//
// しくみ
// - 司会が決めた「合言葉」から、PBKDF2 で「保存場所の名前（64桁）」と「暗号のかぎ」を作る。合言葉そのものはどこにも送らない・残さない。
// - Firebase の banks/<保存場所の名前>/<ページ> に、問題リストを AES-GCM で暗号にして置く。
//   ルールで banks の一覧は読めないので、合言葉を知らない人は保存場所の名前が分からず、読めても中身は暗号のまま。
// - 顔当ての写真は1枚ずつ banks/<名前>/fcimg/<写真のハッシュ> に置き、新しい写真だけを送る。
// - 端末には保存場所の名前と暗号のかぎだけを覚える（localStorage quizBank）。同じ合言葉を別の端末で入れると、同じ問題リストが出る。
// - いちばん新しい変更が勝つ。2つの端末で同時に変えていたときは、両方の問題を残す（同じ問題はこの端末の内容を使う）。

const LINK_KEY = 'quizBank';
const SALT = 'namacha-quiz-bank-v1';
const ITER = 300000;
const MIN_LEN = 8;

const te = new TextEncoder(), td = new TextDecoder();
function b64(u8){ let s = ''; for(let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
const jget = k => { try{ const v = localStorage.getItem(k); return v == null ? null : JSON.parse(v); }catch(e){ return null; } };
const jset = (k, v) => { try{ v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); }catch(e){} };
const el = (tag, attrs = {}, text = '') => { const e = document.createElement(tag); Object.assign(e, attrs); if(text) e.textContent = text; return e; };
const hhmm = t => { const d = new Date(t); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };

async function deriveLink(word){
  const pw = word.normalize('NFKC').trim();
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(SALT), iterations: ITER }, base, 512));
  return { id: hex(bits.slice(0, 32)), k: b64(bits.slice(32)), v: 1 };
}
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
const imgHash = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)))).slice(0, 32);
const isData = s => typeof s === 'string' && s.startsWith('data:image/');

// opts:
//   page: 'ly' | 'rs' | 'fc'   box: 表示を入れる要素   db, fb: { ref, get, set, remove, onValue, tx(runTransaction) }
//   signedIn: 匿名ログインできたか
//   getQ(), setQ(arr)（端末に保存して画面を描き直す。クラウドには送らない）
//   toCloud(q), fromCloud(q)：送る前・受け取った後の形を整える（顔当てのサンプルの絵など）
//   isSample(q)：手を入れていないサンプル問題か   keyOf(q)：同じ問題かを見分ける文字
//   isEditing()：問題の編集画面を開いているか
export function setupBank(o){
  const P = o.page, base = id => 'banks/' + id + '/';
  const imgField = P === 'fc' ? 'img' : '';
  const syncKey = P + '.bankSync', modKey = P + '.qsT';
  let link = jget(LINK_KEY);
  if(!link || !/^[0-9a-f]{64}$/.test(link.id || '') || !link.k) link = null;
  let status = '', busy = false, again = false, timer = null, unsub = null;

  const sync = () => { const s = jget(syncKey); return s && link && s.id === link.id ? s : null; };
  const setSync = s => jset(syncKey, s);
  const localT = () => +jget(modKey) || 0;

  // ---------- 送る・受け取る ----------
  async function pack(Q){
    const list = [], imgs = {};
    for(const q0 of Q){
      const q = { ...(o.toCloud ? o.toCloud(q0) : q0) };
      if(imgField && isData(q[imgField])){ const h = await imgHash(q[imgField]); imgs[h] = q[imgField]; q[imgField] = '#' + h; }
      list.push(q);
    }
    return { list, imgs };
  }
  async function push(){
    if(!link) return;
    if(busy){ again = true; return; }
    busy = true; draw('saving');
    try{
      for(let tries = 0; ; tries++){
        const s = sync();
        const { list, imgs } = await pack(o.getQ());
        const known = new Set((s && s.imgs) || []);
        for(const [h, data] of Object.entries(imgs)){
          if(known.has(h)) continue;
          await o.fb.set(o.fb.ref(o.db, base(link.id) + 'fcimg/' + h), await enc(link, data));
        }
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
          // 使わなくなった写真を消す
          for(const h of known) if(!imgs[h]) await o.fb.remove(o.fb.ref(o.db, base(link.id) + 'fcimg/' + h)).catch(() => {});
          setSync({ id: link.id, t, imgs: [...new Set([...Object.keys(imgs), ...known].filter(h => imgs[h]))] });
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
    // 写真：この端末にある写真はそのまま使い、ない写真だけ受け取る
    const imgs = new Set();
    if(imgField){
      const have = new Map();
      for(const q of o.getQ()) if(isData(q[imgField])) have.set(await imgHash(q[imgField]), q[imgField]);
      for(const q of list){
        const v = q[imgField];
        if(typeof v !== 'string' || !v.startsWith('#')) continue;
        const h = v.slice(1); imgs.add(h);
        if(have.has(h)){ q[imgField] = have.get(h); continue; }
        const im = await o.fb.get(o.fb.ref(o.db, base(link.id) + 'fcimg/' + h));
        q[imgField] = im.exists() ? await dec(link, im.val()) : '';
      }
    }
    list = list.map(q => o.fromCloud ? o.fromCloud(q) : q);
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
    setSync({ id: link.id, t: doc.t, imgs: [...imgs] });
    // まぜたときは、この端末の内容もあとで送れるよう「この端末で変えた」印をクラウドより新しくしておく
    jset(modKey, merge ? Math.max(localT(), doc.t + 1) : doc.t);
    if(!quiet){ status = 'ok:' + doc.t; draw(); }
    return { found: true, added };
  }
  // ページを開いたとき・合言葉を入れたときの合わせ方
  async function start(first){
    if(!link || !o.signedIn) return;
    busy = true; draw('loading');
    let msg = '';
    try{
      const s = sync();
      if(!s){
        // この合言葉で初めて：クラウドの問題に、この端末の問題を足す（手を入れていないサンプルは足さない）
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
    draw(); if(msg) note(msg);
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

  // ---------- 表示 ----------
  let noteText = '';
  function note(t){ noteText = t; draw(); }
  function draw(now){
    const box = o.box; if(!box) return;
    box.innerHTML = '';
    box.className = 'bankBox';
    box.style.cssText = 'border:1px solid var(--line); border-radius:10px; padding:10px; margin:6px 0 10px; font-size:13px';
    if(!o.signedIn){
      box.append(el('div', { className: 'muted' }, 'いまは通信できないため、問題はこの端末だけに保存されます。ページを開き直すと、合言葉でのクラウド保存が使えます。'));
      return;
    }
    if(!link){
      box.append(el('div', { style: 'font-weight:700; margin-bottom:4px' }, '合言葉でクラウドに保存'),
        el('div', { className: 'muted' }, `今は、この端末にだけ保存されています。合言葉（${MIN_LEN}文字以上）を決めて入れると、問題がクラウドにも保存され、別のスマホやPCで同じ合言葉を入れると同じ問題が出ます。歌詞・連想・顔当ての3つで共通です。`));
      if(noteText) box.append(el('div', { className: 'muted', style: 'margin-top:4px' }, noteText));
      const inp = el('input', { type: 'text', placeholder: `合言葉（${MIN_LEN}文字以上）`, autocomplete: 'off', spellcheck: false });
      inp.setAttribute('autocapitalize', 'off'); inp.style.marginTop = '8px';
      const err = el('div', { className: 'err' });
      const btn = el('button', { className: 'btn primary sm' }, 'この合言葉で保存する'); btn.style.cssText = 'width:100%; margin-top:8px';
      const go = async () => {
        const w = inp.value.normalize('NFKC').trim();
        if(w.length < MIN_LEN){ err.textContent = `合言葉は${MIN_LEN}文字以上にしてください`; return; }
        btn.disabled = true; btn.textContent = '準備しています…'; err.textContent = '';
        try{ link = await deriveLink(w); }catch(e){ btn.disabled = false; btn.textContent = 'この合言葉で保存する'; err.textContent = 'この端末では使えませんでした'; return; }
        inp.value = '';
        jset(LINK_KEY, link);
        await start(true);
      };
      btn.onclick = go;
      inp.addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing) go(); });
      box.append(inp, err, btn,
        el('div', { className: 'muted', style: 'margin-top:6px' }, '合言葉は自分でメモしておいてください（あとから調べることはできません）。準備画面のパスワードとは別の言葉にしてください。'));
      return;
    }
    const st = now === 'saving' ? 'クラウドに保存しています…' : now === 'loading' ? 'クラウドの問題を読んでいます…'
      : status === 'ng' ? 'クラウドに保存できませんでした。通信を確かめてください（この端末には保存されています。次に開いたときにもう一度送ります）'
      : status === 'ng-load' ? 'クラウドの問題を読めませんでした。通信を確かめて、「読み込み直す」を押してください'
      : status.startsWith('ok:') ? `クラウドに保存済み（${hhmm(+status.slice(3))}）` : '';
    box.append(el('div', { style: 'font-weight:700' }, '合言葉でクラウドに保存しています'),
      el('div', { className: status.startsWith('ng') && !now ? 'err' : 'muted', style: 'margin-top:2px' }, st));
    if(noteText) box.append(el('div', { className: 'muted', style: 'margin-top:4px' }, noteText));
    const row = el('div', { className: 'row', style: 'margin-top:8px' });
    const re = el('button', { className: 'btn sm' }, '読み込み直す');
    re.onclick = async () => {
      if(o.isEditing() && !confirm('編集中の問題があります。保存せずにクラウドの問題を読み込みますか？')) return;
      noteText = ''; busy = true; draw('loading');
      try{ const s = sync(); await pull({ merge: !!s && localT() > s.t }); }catch(e){ status = 'ng-load'; }
      busy = false; draw(); if(localT() > (sync() || {}).t) push();
    };
    const off = el('button', { className: 'btn sm' }, 'この端末から合言葉を外す');
    off.onclick = () => {
      if(!confirm('この端末から合言葉を外しますか？\n（クラウドの問題も、この端末の問題も消えません。外したあとの変更はクラウドに送られません。3つのクイズすべてで外れます）')) return;
      if(unsub){ unsub(); unsub = null; }
      jset(LINK_KEY, null); link = null; noteText = ''; status = ''; draw();
    };
    const del = el('button', { className: 'btn sm' }, 'クラウドから消す');
    del.onclick = async () => {
      if(!confirm('このクイズの問題を、合言葉のクラウドから消しますか？\n（この端末の問題は残ります。この端末の合言葉も外れます。ほかの端末で同じ合言葉を使っていると、その端末の問題がまた保存されます）')) return;
      try{
        await o.fb.remove(o.fb.ref(o.db, base(link.id) + P));
        if(imgField) await o.fb.remove(o.fb.ref(o.db, base(link.id) + 'fcimg'));
      }catch(e){ alert('消せませんでした。通信を確かめてください'); return; }
      if(unsub){ unsub(); unsub = null; }
      jset(syncKey, null); jset(LINK_KEY, null); link = null; status = ''; noteText = 'クラウドから消して、この端末の合言葉を外しました。'; draw();
    };
    row.append(re, off, del); box.append(row);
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
    redraw: () => draw()
  };
}
