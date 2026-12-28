// 「問題を準備する」画面の鍵（4つのクイズで共通）
// 公開リポジトリなので、パスワードそのものは書かない。PBKDF2 で作った「設定用の文字」だけを PREP_PW に入れる。
// 静的サイトなので、これは軽い鍵（ページのコードを読める人なら外せる）。部屋の問題を守っているのは Firebase のルールのほう。
// 形式：pbkdf2$<回数>$<salt(base64)>$<hash(base64)>。空のときは鍵なし（画面の上で設定用の文字を作れる）。
export const PREP_PW = 'pbkdf2$150000$Iq2rugqSLboUIjmnjfwXHA==$wblS2BKCr+X8uaQ3krGVBNSGpddmMFa7kQ5JJ93K2q4=';

import { forgetLink } from './bank.js?v=20261228d';

const OK_KEY = 'quizPrepOk';   // この端末で開けたことの印（同じサイトの4つのクイズで共通）
const ITER = 150000;
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function derive(pw, salt, iter){
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return new Uint8Array(bits);
}
async function makeCode(pw){
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(await derive(pw, salt, ITER))}`;
}
export const checkPrepPw = pw => check(pw);
async function check(pw){
  const [kind, iter, salt, hash] = PREP_PW.split('$');
  if(kind !== 'pbkdf2') return false;
  const got = b64(await derive(pw, unb64(salt), Number(iter)));
  return got === hash;
}
const el = (tag, attrs = {}, text = '') => { const e = document.createElement(tag); Object.assign(e, attrs); if(text) e.textContent = text; return e; };
const getOk = () => { try{ return localStorage.getItem(OK_KEY); }catch(e){ return null; } };
const setOk = v => { try{ v ? localStorage.setItem(OK_KEY, v) : localStorage.removeItem(OK_KEY); }catch(e){} };

// box に鍵の画面を出し、開けてよければ true を返す。onPassword(pw)：正しいパスワードが入ったとき（クラウド保存につなぐ）
export async function unlockPrep(box, onPassword){
  box.innerHTML = '';
  if(!PREP_PW){ box.appendChild(setupCard()); return true; }
  if(getOk() === PREP_PW){ box.appendChild(relockLine(box)); return true; }
  return new Promise(resolve => {
    const card = el('div', { className: 'card' });
    card.append(el('h2', {}, 'パスワードを入れてください'),
      el('p', { className: 'muted' }, '問題を準備する画面は、パスワードを知っている人だけが開けます。'));
    const inp = el('input', { type: 'password', placeholder: 'パスワード', autocomplete: 'current-password' });
    const keep = el('input', { type: 'checkbox', checked: true });
    const keepLab = el('label', { className: 'muted' }); keepLab.style.cssText = 'display:flex; gap:8px; align-items:center; margin-top:8px';
    keepLab.append(keep, document.createTextNode('この端末では次から聞かない'));
    const err = el('div', { className: 'err' });
    const btn = el('button', { className: 'btn primary' }, '開く'); btn.style.cssText = 'width:100%; margin-top:10px';
    const go = async () => {
      if(!inp.value){ err.textContent = 'パスワードを入れてください'; return; }
      btn.disabled = true; btn.textContent = '確かめています…'; err.textContent = '';
      let ok = false; try{ ok = await check(inp.value); }catch(e){}
      btn.disabled = false; btn.textContent = '開く';
      if(!ok){ err.textContent = 'パスワードが違います'; inp.select(); return; }
      if(onPassword) onPassword(inp.value);
      inp.value = '';
      if(keep.checked) setOk(PREP_PW);
      box.innerHTML = ''; if(keep.checked) box.appendChild(relockLine(box));
      resolve(true);
    };
    btn.onclick = go;
    inp.addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing) go(); });
    card.append(inp, keepLab, err, btn);
    box.appendChild(card);
    setTimeout(() => inp.focus(), 50);
  });
}
// この端末で覚えたパスワードを忘れる
function relockLine(box){
  const p = el('p', { className: 'muted' }, 'この端末ではパスワードを覚えています（問題はクラウドに保存されます）。');
  const a = el('a', { href: '#' }, '鍵をかけ直す'); a.style.marginLeft = '8px';
  a.onclick = e => { e.preventDefault(); setOk(null); forgetLink(); location.reload(); };
  p.appendChild(a); return p;
}
// パスワードがまだ決まっていないとき：パスワードから「設定用の文字」を作る
function setupCard(){
  const card = el('details', { className: 'card' });
  card.append(el('summary', {}, 'この画面にパスワードをかける（まだかかっていません）'));
  card.append(el('p', { className: 'muted' }, 'パスワードを2回入れて「設定用の文字を作る」を押すと、長い文字が出ます。その文字をコピーして Claude に送ってください。パスワードそのものは送らないでください（出てくる文字からは、パスワードは分かりません）。'));
  const p1 = el('input', { type: 'password', placeholder: 'パスワード（8文字以上）', autocomplete: 'new-password' });
  const p2 = el('input', { type: 'password', placeholder: 'もう一度', autocomplete: 'new-password' }); p2.style.marginTop = '8px';
  const err = el('div', { className: 'err' });
  const btn = el('button', { className: 'btn' }, '設定用の文字を作る'); btn.style.cssText = 'width:100%; margin-top:10px';
  const out = el('textarea', { readOnly: true }); out.style.cssText = 'display:none; margin-top:10px; font-family:ui-monospace,Menlo,monospace; font-size:12px; min-height:70px';
  const copy = el('button', { className: 'btn sm' }, 'コピー'); copy.style.cssText = 'display:none; margin-top:6px';
  btn.onclick = async () => {
    err.textContent = '';
    if(p1.value.length < 8){ err.textContent = '8文字以上にしてください'; return; }
    if(p1.value !== p2.value){ err.textContent = '2回のパスワードが違います'; return; }
    btn.disabled = true; btn.textContent = '作っています…';
    try{ out.value = await makeCode(p1.value); }catch(e){ err.textContent = 'このブラウザでは作れませんでした'; }
    btn.disabled = false; btn.textContent = '設定用の文字を作る';
    p1.value = p2.value = '';
    if(out.value){ out.style.display = 'block'; copy.style.display = 'inline-block'; }
  };
  copy.onclick = () => { out.select(); navigator.clipboard && navigator.clipboard.writeText(out.value).then(() => { copy.textContent = 'コピーしました'; setTimeout(() => copy.textContent = 'コピー', 1500); }); };
  card.append(p1, p2, err, btn, out, copy);
  return card;
}
