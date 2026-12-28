// face.html のスクリプト（Content-Security-Policy でインラインのスクリプトを禁止しているため、別ファイルにしている）
const FIXED_CONFIG = {
  apiKey: "AIzaSyA7zWSUXVUM6i7wN5-tOZ35gZhpzPSl1m0",
  authDomain: "quiz-buzzer-f03e5.firebaseapp.com",
  databaseURL: "https://quiz-buzzer-f03e5-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "quiz-buzzer-f03e5",
  storageBucket: "quiz-buzzer-f03e5.firebasestorage.app",
  messagingSenderId: "599480271134",
  appId: "1:599480271134:web:91a61110697210067b090f"
};

import { initializeApp } from "./vendor/firebase-app.js";
import { getAuth, signInAnonymously } from "./vendor/firebase-auth.js";
import { getDatabase, ref, set, get, update, onValue, remove, serverTimestamp, runTransaction }
  from "./vendor/firebase-database.js";
import { unlockPrep, checkPrepPw } from "./preplock.js?v=20261228f";
import { setupBank } from "./bank.js?v=20261228f";
import { normTags, tagsOf, tagChips, tagBar } from "./tags.js?v=20261228f";

const $ = id => document.getElementById(id);
const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = {
  get(k,d){ try{ const v=localStorage.getItem('fc.'+k); return v==null?d:JSON.parse(v);}catch(e){return d;} },
  set(k,v){ try{ localStorage.setItem('fc.'+k, JSON.stringify(v)); return true; }catch(e){ return false; } },
  del(k){ try{ localStorage.removeItem('fc.'+k); }catch(e){} }
};
const show = id => { ['home','prep','join','player','host','monitor'].forEach(s => $(s).classList.toggle('hidden', s!==id)); document.body.classList.toggle('pl', id !== 'monitor'); };
const readHash = () => { const h = new URLSearchParams(location.hash.slice(1)); return { c:(h.get('c')||'').toUpperCase(), m:h.get('m')==='1', p:h.get('p')==='1', h:h.get('h')==='1', prep:h.get('prep')==='1' }; };
const validCode = c => /^[A-Z0-9]{4}$/.test(c);   // 部屋コードは英数字4文字だけ（URLに変な文字を入れられても使わない）
const newId = () => Math.random().toString(36).slice(2,10);
const roomPath = code => 'rooms/fc_' + code;   // ほかのクイズの部屋とは別の場所に保存する

// ---------- 判定・点数（純粋な関数） ----------
function nz(s){
  s = String(s||'').normalize('NFKC').toLowerCase();
  s = s.replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));   // カタカナ→ひらがな
  s = s.replace(/[\s・･,，.。、!！?？「」『』（）()\[\]【】〈〉《》〜~\-‐－–—―'"`’‘“”:：;；…☆★♪♡&＆\/]/g, '');
  return s;
}
function isCorrect(text, title, alias){
  const t = nz(text); if(!t) return false;
  return [title, ...String(alias||'').split(/[,，、\n]/)].map(nz).filter(Boolean).includes(t);
}
function splitPanels(lyric){ return String(lyric||'').split(/[\/／\n]/).map(s => s.trim()).filter(Boolean); }
function ptsFor(step, n, top, dec){
  const T = Number(top) > 0 ? Number(top) : n;
  const D = Number(dec) >= 0 && dec !== '' && dec != null ? Number(dec) : 1;
  return Math.max(1, Math.round(T - (step - 1) * D));
}
function cols(n){ return n <= 4 ? n : n <= 6 ? 3 : n === 9 ? 3 : n <= 12 ? 4 : 5; }   // 9枚は3×3
function ranking(scores, names){
  const ids = Object.keys(names || {});
  Object.keys(scores || {}).forEach(id => { if(!ids.includes(id)) ids.push(id); });
  const list = ids.map(id => ({ id, name: (names||{})[id] || '（退出）', pts: (scores||{})[id] || 0 }))
    .sort((a,b) => b.pts - a.pts || a.name.localeCompare(b.name, 'ja'));
  let r = 0, prev = null; list.forEach((x,i) => { if(x.pts !== prev){ r = i+1; prev = x.pts; } x.rank = r; });
  return list;
}

// ---------- 効果音 ----------
let actx = null;
function audio(){ try{ if(!actx) actx = new (window.AudioContext||window.webkitAudioContext)(); if(actx.state==='suspended') actx.resume(); }catch(e){} return actx; }
function tone(f, st, du, type='sine', vol=.2){ const a=audio(); if(!a) return;
  const o=a.createOscillator(), g=a.createGain(); o.type=type; o.frequency.value=f;
  g.gain.setValueAtTime(vol, a.currentTime+st); g.gain.exponentialRampToValueAtTime(.001, a.currentTime+st+du);
  o.connect(g).connect(a.destination); o.start(a.currentTime+st); o.stop(a.currentTime+st+du+.02); }
const sfx = {
  open(){ tone(523,0,.12,'triangle'); tone(784,.08,.25,'triangle'); },
  close(){ tone(440,0,.18,'square',.12); },
  hit(){ [0,.12,.24].forEach((t,i)=>tone([784,988,1319][i],t,.35,'sine',.25)); },
  reveal(){ [0,.15,.3,.5].forEach((t,i)=>tone([523,659,784,1047][i],t,.5,'triangle',.22)); },
  send(){ tone(880,0,.08,'triangle',.15); }
};

// ---------- Firebase ----------
const app = initializeApp(FIXED_CONFIG);
const db = getDatabase(app);

// ---------- 見えないログイン（匿名） ----------
// Firebase のルールで「部屋を作った司会の端末」「答えを出した本人」を見分けるために使う。
// ログインできなくても（Firebase 側の設定前など）今までどおり動くよう、失敗したら UID なしで続ける。
let UID = null;
try{
  const au = getAuth(app);
  const cred = await Promise.race([signInAnonymously(au), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]);
  UID = cred.user.uid;
}catch(e){ console.warn('匿名ログインできませんでした', e); }
// 部屋の持ち主（司会の端末）を記録する。前からある部屋は、最初に司会画面を開いた端末が持ち主になる
async function ensureOwner(path){
  if(!UID) return true;
  try{
    const s = await get(ref(db, path + '/owner'));
    if(!s.exists()){ await set(ref(db, path + '/owner'), UID); return true; }
    if(s.val() === UID) return true;
  }catch(e){ return true; }
  alert('この部屋は別の端末の司会が使っています。新しい部屋を作ってください。');
  return false;
}
// ---------- この端末の部屋（古い部屋の片付け） ----------
// この端末で司会をした部屋を覚えておき、7日開いていない部屋はホーム画面を開いたときに消す。
// 消せるのは持ち主（この端末）の部屋だけ。別の端末が持ち主の部屋は一覧から外すだけ。
const ROOM_KEEP_DAYS = 7;
const roomDb = code => roomPath(code);
function myRooms(){
  const v = LS.get('myRooms', null); if(v && typeof v === 'object') return v;
  const o = {}; const h = LS.get('hostRoom', null); if(h) o[h] = Date.now(); LS.set('myRooms', o); return o;
}
function touchRoom(code){ const o = myRooms(); o[code] = Date.now(); LS.set('myRooms', o); }
function forgetRoom(code){ const o = myRooms(); delete o[code]; LS.set('myRooms', o); if(LS.get('hostRoom', null) === code) LS.del('hostRoom'); }
async function deleteRoom(code){
  const path = roomDb(code);
  if(UID){
    let s = null; try{ s = await get(ref(db, path + '/owner')); }catch(e){ return false; }
    if(s.exists() && s.val() !== UID){ forgetRoom(code); return true; }
    if(!s.exists()){ try{ await set(ref(db, path + '/owner'), UID); }catch(e){ return false; } }
  }
  try{ await remove(ref(db, path)); }catch(e){ return false; }
  forgetRoom(code); return true;
}
async function cleanOldRooms(except){
  const o = myRooms(), limit = Date.now() - ROOM_KEEP_DAYS * 864e5;
  for(const [code, t] of Object.entries(o)){ if(code !== except && !(t > limit)) await deleteRoom(code); }
}
const fmtDay = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate(); };
function renderMyRooms(openFn){
  const box = $('lastRoomLine'), o = myRooms(), codes = Object.keys(o).sort((a, b) => o[b] - o[a]);
  if(!codes.length){ box.innerHTML = ''; return; }
  box.innerHTML = `<div style="margin-bottom:4px">この端末で司会をした部屋（${ROOM_KEEP_DAYS}日開かないと自動で消えます）</div>` +
    codes.map(c => `<div style="display:flex;gap:10px;align-items:center;padding:3px 0"><b>${esc(c)}</b><span>${fmtDay(o[c])}</span>` +
      `<a href="#" data-open="${esc(c)}">司会として戻る</a><a href="#" data-del="${esc(c)}" style="margin-left:auto">消す</a></div>`).join('');
  box.querySelectorAll('[data-open]').forEach(a => a.onclick = e => { e.preventDefault(); openFn(a.dataset.open); });
  box.querySelectorAll('[data-del]').forEach(a => a.onclick = async e => {
    e.preventDefault(); const c = a.dataset.del;
    if(!confirm(`部屋 ${c} を消しますか？\n参加者の画面も止まり、元に戻せません。`)) return;
    if(!(await deleteRoom(c))) alert('消せませんでした。通信を確かめてください。');
    renderMyRooms(openFn);
  });
}
let connected = false;
onValue(ref(db, '.info/connected'), s => {
  connected = !!s.val();
  ['jDot','pDot','hDot'].forEach(id => $(id).classList.toggle('on', connected));
  $('jConn').textContent = connected ? '接続しました' : '接続中…';
});

// サーバーの時刻に合わせる（端末の時計がずれていてもタイマーが同じになるように）
let srvOff = 0;
onValue(ref(db, '.info/serverTimeOffset'), s => { srvOff = s.val() || 0; });
const nowS = () => Date.now() + srvOff;
const limitOf = st => st && st.limit != null && st.limit !== '' ? +st.limit : 30;
// 残り秒数（タイマーなし・受付中でないときは null）
function remainSec(st){
  if(!st || st.phase !== 'open' || !st.openAt || !(+st.limit > 0)) return null;
  return Math.max(0, Math.ceil((st.openAt + st.limit * 1000 - nowS()) / 1000));
}
// 締め切りまでの残りミリ秒（過ぎたらマイナス）
function remainMs(st){
  if(!st || st.phase !== 'open' || !st.openAt || !(+st.limit > 0)) return null;
  return st.openAt + st.limit * 1000 - nowS();
}
// 前のパネルで正解した人（この問題ではもう答えられない・判定しない）
const priorHit = (st, pid) => { const r = ((st && st.results) || {})[pid]; return !!r && r.step !== st.step; };
// この問題の正解者（枚数の少ない順）を「別枠」で表示する
function hitsHTML(st, nm, me){
  const r = (st && st.results) || {};
  const ids = Object.keys(r).sort((a, b) => (r[a].step - r[b].step) || String(nm[a] || '').localeCompare(String(nm[b] || ''), 'ja'));
  if(!ids.length) return '';
  return `<div class="hh">この問題の正解者（${ids.length}人）</div>` + ids.map(id => `<div class="hl${id === me ? ' me' : ''}"><span class="n">${esc(nm[id] || '?')}</span><span class="s">${Number(r[id].step) || 0}枚目</span><b>+${Number(r[id].pts) || 0}点</b></div>`).join('');
}
const LAST_SEND_MS = 300;   // 参加者：締め切りの0.3秒前になったら、書いてある答えを自動で出す
const CLOSE_GRACE_MS = 1500;   // 司会：0秒のあと1.5秒待ってから締め切る（最後の瞬間に出た答えを受け取るため）

const myId = readHash().p
  ? (()=>{ try{ let v=sessionStorage.getItem('fc.tpid'); if(!v){ v='t'+newId(); sessionStorage.setItem('fc.tpid', v); } return v; }catch(e){ return 't'+newId(); } })()
  : (LS.get('pid', null) || (()=>{ const id = newId(); LS.set('pid', id); return id; })());
const baseUrl = () => location.href.split('#')[0];
const joinLink = code => baseUrl() + '#c=' + code;

let room = '';
let S = null;          // 部屋の状態（state）
let names = {};        // pid → 名前
const stateRef = () => ref(db, roomPath(room) + '/state');

// =====================================================================
// ホーム
// =====================================================================
function goHome(){
  history.replaceState(null, '', baseUrl());
  placeQ(false);
  show('home');
  renderPrepLine();
  renderMyRooms(startHost);
  cleanOldRooms('').then(() => renderMyRooms(startHost));
}
$('makeRoom').onclick = async () => {
  $('makeRoom').disabled = true;
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for(let i=0;i<8;i++){
    code = Array.from({length:4}, () => A[Math.floor(Math.random()*A.length)]).join('');
    const s = await get(ref(db, roomPath(code) + '/state')).catch(() => null);
    if(!s || !s.exists()) break;
  }
  if(UID) await set(ref(db, roomPath(code) + '/owner'), UID).catch(() => {});
  await set(ref(db, roomPath(code) + '/state'), {
    created: serverTimestamp(), host: myId, phase: 'idle', qno: 0, qid: '', n: 0, step: 0,
    shown: {}, scores: {}, base: {}, results: {}, last: null, answer: null, top: '', dec: 1
  }).catch(() => {});
  LS.set('hostRoom', code);
  $('makeRoom').disabled = false;
  startHost(code);
};
$('joinCode').onclick = () => { const c = $('codeInput').value.trim().toUpperCase(); if(validCode(c)) location.hash = 'c=' + c; };
$('codeInput').addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing) $('joinCode').click(); });

// =====================================================================
// 参加者
// =====================================================================
let pSentStep = -1, pResKey = '', pLockKey = '', pLockText = '';
function lockForm(key, text){ pLockKey = key; pLockText = text; }
let pComposing = false, pAutoKey = '';
// 書いた答えをまだ出していないか（出した答えと違う文字が入っているか）
function pDirty(){ if(!S || S.phase !== 'open' || (S.results || {})[myId]) return false; const v = $('pInput').value.trim().slice(0, 40); return !!v && !(pLockKey === S.qid + ':' + S.step && pLockText === v); }
function pMark(){
  const key = S && S.qid + ':' + S.step, sent = pLockKey === key && !!pLockText, open = S && S.phase === 'open' && remainSec(S) !== 0;
  const dirty = open && pDirty();
  $('pFlip').classList.toggle('sent', sent && !dirty && S.phase === 'open');
  $('pSend').classList.toggle('pending', dirty);
  $('pSend').textContent = sent ? 'フリップを出し直す' : 'フリップを出す';
  const ps = $('pSent'); ps.classList.toggle('warn', dirty); ps.classList.toggle('ok', open && sent && !dirty);
  if(dirty) ps.textContent = 'まだ出していません。「フリップを出す」を押してください（締め切りの瞬間には自動で出ます）';
  else if(open && sent) ps.textContent = `「${pLockText}」を出しました（締め切りまでは出し直せます）`;
}   // このパネルで最後に出した答えを覚えておく（締め切りまでは出し直せる）
function startPlayer(code){
  room = code;
  $('jCode').textContent = code;
  const saved = LS.get('name', '');
  $('nameInput').value = saved;
  $('joinBtn').disabled = !saved;
  onValue(ref(db, roomPath(room) + '/players'), s => {
    const v = s.val() || {}; names = {}; Object.keys(v).forEach(k => names[k] = v[k].name);
    renderPlayer();
  });
  onValue(stateRef(), s => {
    S = s.val();
    if(!S){ $('joinErr').textContent = 'この部屋は見つかりません。コードを確かめてください。'; return; }
    $('joinErr').textContent = '';
    watchPlayerAns();
    renderPlayer();
  });
  get(ref(db, roomPath(room) + '/players/' + myId)).then(s => {
    if(s.exists() && saved){ show('player'); renderPlayer(); }
    else show('join');
  }).catch(() => show('join'));
}
$('nameInput').addEventListener('input', () => { $('joinBtn').disabled = !$('nameInput').value.trim(); });
$('nameInput').addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && $('nameInput').value.trim()) $('joinBtn').click(); });
$('joinBtn').onclick = async () => {
  const name = $('nameInput').value.trim().slice(0, 12); if(!name) return;
  LS.set('name', name);
  await set(ref(db, roomPath(room) + '/players/' + myId), { name, uid: UID, joined: serverTimestamp() }).catch(() => { $('joinErr').textContent = '参加できませんでした。通信を確かめてください。'; });
  show('player'); renderPlayer();
};
$('pChange').onclick = () => show('join');

// 写真のマス（開いたマスには、そのマスの部分だけの画像が入る）
const isImg = t => typeof t === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(t);
const allShown = st => !!(st && st.n) && Object.keys(st.shown || {}).length >= st.n;
function tilesHTML(n, shown, cls, opts={}){
  let h = '';
  for(let i=0;i<n;i++){
    const t = shown && shown['p'+i];
    if(t != null && isImg(t)) h += `<div class="${cls} open img${opts.newIdx===i?' new':''}"><img src="${t}" alt=""></div>`;
    else if(t != null) h += `<div class="${cls} open"><span></span></div>`;
    else {
      const pk = opts.peek && isImg(opts.peek[i]) ? opts.peek[i] : '', rk = opts.rank ? opts.rank[i] : null;
      h += `<div class="${cls} closed${opts.pick?' pick':''}${opts.nextIdx===i?' nextup':''}" data-i="${i}">${pk ? `<img class="peekImg" src="${pk}" alt="">` : ''}<span class="tno">${i+1}</span>${rk ? `<span class="ordr">${rk}番目</span>` : ''}</div>`;
    }
  }
  return h;
}
// 同じ中身なら作り直さない（写真がちらつかないように）
function setHTML(el, html){ if(el._h !== html){ el._h = html; el.innerHTML = html; } }
// 写真の縦横比に合わせて 3×3 のマスを並べる
function picGrid(el, ar, maxW, maxVh, n, shown){
  ar = +ar || .75;
  el.classList.add('pic'); el.classList.toggle('whole', allShown({ n, shown }));
  el.style.gridTemplateColumns = 'repeat(3,1fr)';
  el.style.aspectRatio = n ? String(ar) : 'auto';
  el.style.width = n ? `min(100%, ${maxW}px, calc(${maxVh}vh * ${ar}))` : 'auto';
}

// ほかの人が送ったかどうかだけを見る（答えの中身と正誤は出さない）
let pAns = {}, pAnsUnsub = null;
function watchPlayerAns(){
  const key = S && S.qid && S.step ? S.qid + ':' + S.step : '';
  if(watchPlayerAns.key === key) return; watchPlayerAns.key = key;
  if(pAnsUnsub){ pAnsUnsub(); pAnsUnsub = null; } pAns = {};
  if(key) pAnsUnsub = onValue(ref(db, `${roomPath(room)}/sub/${S.qid}/s${S.step}`), s => { pAns = s.val() || {}; renderOthers(); });
  renderOthers();
}
function renderOthers(){
  const box = $('pOthers');
  const active = S && S.qid && S.step && (S.phase === 'open' || S.phase === 'judging' || S.phase === 'closed');
  box.classList.toggle('hidden', !active);
  if(!active){ $('pLamp').className = 'lamp'; return; }
  const results = S.results || {};
  const ids = Object.keys(names).sort((a,b) => (a === myId ? -1 : b === myId ? 1 : (names[a]||'').localeCompare(names[b]||'', 'ja')));
  let sent = 0, need = 0;
  let myState = '';
  $('pOthersList').innerHTML = ids.map(id => {
    let cls = '', st = S.phase === 'open' ? '考え中' : '未回答';
    if(results[id] && results[id].step !== S.step){ cls = 'done'; st = '正解済み'; }
    else { need++; if(pAns[id]){ sent++; cls = 'sent'; st = '回答済み'; } }
    if(id === myId){ myState = cls; return ''; }
    return `<div class="seat ${cls}"><span class="sl"></span><div class="sb"><span class="sn">${esc(names[id] || '?')}</span><span class="ss">${st}</span></div></div>`;
  }).join('') || '<div class="muted" style="font-size:12px">ほかの回答者はまだいません</div>';
  $('pLamp').className = 'lamp ' + myState;
  $('pOthersCnt').textContent = need ? `${sent}／${need}人 回答` : '';
}
function renderPlayer(){
  if(!S || $('player').classList.contains('hidden')) return;
  renderOthers();
  $('pName').textContent = names[myId] || LS.get('name','');
  $('pScore').textContent = ((S.scores||{})[myId] || 0);
  const n = S.n || 0;
  $('pQno').textContent = S.qno ? `第${S.qno}問　${S.step||0}／${n}枚目` : '';
  picGrid($('pTiles'), S.ar, 520, 44, n, S.shown);
  setHTML($('pTiles'), n ? tilesHTML(n, S.shown, 'tile') : '');
  const myRes = (S.results||{})[myId];
  { const ph = $('pHits'), h = S.qid && S.phase !== 'idle' ? hitsHTML(S, names, myId) : ''; ph.innerHTML = h; ph.classList.toggle('hidden', !h); }
  const form = $('pForm'), res = $('pRes'), msg = $('pMsg');
  form.classList.add('off'); $('pNote').classList.add('hidden'); $('pInput').disabled = true; $('pSend').disabled = true; res.classList.add('hidden');
  $('pFlip').classList.remove('sent'); $('pSend').classList.remove('pending'); $('pSent').classList.remove('warn', 'ok');
  if(S.phase === 'idle' || !S.qid){ msg.textContent = '司会の合図を待っています'; return; }
  if(S.phase === 'reveal'){
    msg.textContent = S.answer ? `正解は「${S.answer.title}」` : '正解発表';
    if(S.answer && S.answer.note){ const pn = $('pNote'); pn.innerHTML = '<div class="nHead">解説</div>' + noteHTML(S.answer.note); pn.classList.remove('hidden'); }
    if(myRes){ res.classList.remove('hidden'); res.style.background = 'var(--ok)'; res.innerHTML = `正解！ +${Number(myRes.pts)||0}点<small>${Number(myRes.step)||0}枚目で当てました</small>`; }
    return;
  }
  if(myRes){
    msg.textContent = ''; $('pInput').value = '';
    res.classList.remove('hidden'); res.style.background = 'var(--ok)';
    res.innerHTML = `正解！ +${Number(myRes.pts)||0}点<small>${Number(myRes.step)||0}枚目で当てました。発表まで待っていてください</small>`;
    const k = S.qid + ':' + myRes.step; if(pResKey !== k){ pResKey = k; try{ navigator.vibrate && navigator.vibrate([60,40,60]); }catch(e){} }
    return;
  }
  if(S.phase === 'wait'){ msg.textContent = '最初のパネルが開くのを待っています'; return; }
  if(S.phase === 'open'){
    msg.textContent = `${S.step}枚目　いま当てると ${S.pts}点`;
    const key = S.qid + ':' + S.step;
    if(form.dataset.key !== key){
      form.dataset.key = key; pLockKey = ''; pLockText = ''; $('pInput').value = ''; pSentStep = -1;
      $('pSent').textContent = '締め切りまでは何度でも出し直せます（判定は最後に出した答えで1回）';
      // 開き直したときも、このパネルで出した答えを表示する
      get(ref(db, `${roomPath(room)}/ans/${S.qid}/s${S.step}/${myId}`)).then(a => {
        if(a.exists() && form.dataset.key === key){ lockForm(key, a.val().text); if(!$('pInput').value) $('pInput').value = a.val().text; renderPlayer(); }
      }).catch(() => {});
    }
    const left = remainSec(S);
    if(left === 0){
      $('pSent').textContent = pLockKey === key ? `「${pLockText}」で締め切りました。判定を待っています` : '時間切れです。次のパネルで答えてください';
    } else {
      form.classList.remove('off'); $('pInput').disabled = false; $('pSend').disabled = false;
      if(pLockKey === key) $('pSent').textContent = `「${pLockText}」を出しました（締め切りまでは出し直せます）`;
    }
    pMark();
    return;
  }
  if(S.phase === 'judging'){ msg.textContent = '締め切りました。判定中です…'; return; }
  if(S.phase === 'closed'){
    const L = S.last || {};
    const mine = L.ok && Object.prototype.hasOwnProperty.call(L.ok, myId) ? L.ok[myId] : null;
    msg.textContent = (S.step || 0) >= (S.n || 0) ? '全部のパネルが開きました。正解発表を待っています' : '締め切りました。次のパネルを待っています';
    if(mine === false){ res.classList.remove('hidden'); res.style.background = 'var(--ng)'; res.innerHTML = `残念…<small>次のパネルでもう一度答えられます</small>`; }
    else if(mine == null){ res.classList.remove('hidden'); res.style.background = 'var(--st-wait)'; res.innerHTML = `この回は未回答<small>次のパネルで答えられます</small>`; }
  }
}
async function sendAnswer(auto){
  if(!S || S.phase !== 'open') return;
  if((S.results || {})[myId]) return;   // 正解した人は、この問題ではもう答えを出せない
  const key = S.qid + ':' + S.step;
  const rm = remainMs(S);
  if(remainSec(S) === 0 && !(auto === true && rm != null && rm > -CLOSE_GRACE_MS)) return;   // 自動提出だけは締め切りの瞬間でも送る
  const text = $('pInput').value.trim().slice(0, 40); if(!text) return;
  $('pSend').disabled = true; $('pInput').disabled = true;
  const path = `${roomPath(room)}/ans/${S.qid}/s${S.step}/${myId}`;
  try{
    await set(ref(db, path), { text, name: names[myId] || LS.get('name',''), t: serverTimestamp() });
    set(ref(db, path.replace('/ans/', '/sub/')), true).catch(() => {});   // 出したことだけを全員に見せる（答えの中身は司会だけが読める）   // 出し直したら上書き（最後の答えで判定）
    lockForm(key, text); pSentStep = S.step; sfx.send(); $('pInput').blur(); renderPlayer();
  }catch(e){
    $('pSent').textContent = '送れませんでした。通信を確かめてもう一度押してください。';
    $('pSend').disabled = false; $('pInput').disabled = false;
  }
}
$('pSend').onclick = () => sendAnswer();
$('pInput').addEventListener('input', () => { if(S && S.phase === 'open') pMark(); });
$('pInput').addEventListener('compositionstart', () => { pComposing = true; });
$('pInput').addEventListener('compositionend', () => { pComposing = false; if(S && S.phase === 'open') pMark(); });
$('pInput').addEventListener('keydown', e => { if(e.key === 'Enter' && !e.isComposing && e.keyCode !== 229){ e.preventDefault(); sendAnswer(); } });

// =====================================================================
// 司会
// =====================================================================
// 「次を開く」で開く順（おすすめ）：下の角 → 上の角 → 下の真ん中 → 上の真ん中 → 左右 → 真ん中
const DEFAULT_ORDER = [6, 8, 0, 2, 7, 1, 3, 5, 4];
function orderOf(q){
  const o = String((q && q.order) || '').split(',').filter(x => x !== '').map(Number);
  return o.length === 9 && new Set(o).size === 9 && o.every(k => k >= 0 && k < 9) ? o : DEFAULT_ORDER.slice();
}
// 動作確認用のサンプル（有名人ではなく、このページで描いた絵）
const sampleCache = {};
function sampleImg(kind){
  if(sampleCache[kind]) return sampleCache[kind];
  const W = 540, Hh = 720, c = document.createElement('canvas'); c.width = W; c.height = Hh; const g = c.getContext('2d');
  const fill = col => { g.fillStyle = col; g.fill(); };
  const ell = (x, y, rx, ry, col, rot = 0) => { g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); fill(col); };
  const poly = (pts, col) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); fill(col); };
  const line = (x1, y1, x2, y2, col, w) => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
  const grad = (a, b) => { const gr = g.createLinearGradient(0, 0, 0, Hh); gr.addColorStop(0, a); gr.addColorStop(1, b); g.fillStyle = gr; g.fillRect(0, 0, W, Hh); };
  if(kind === 'cat'){
    grad('#ffe7c2', '#f3b98a');
    g.fillStyle = '#c96f4a'; g.fillRect(0, 600, W, 120);                       // 床
    for(let x = 20; x < W; x += 70) ell(x, 640, 14, 6, '#b45d3c');
    ell(270, 640, 190, 120, '#f0a050');                                         // からだ
    ell(270, 360, 175, 160, '#f5a85a');                                         // 顔
    poly([[120, 280], [140, 120], [230, 225]], '#f5a85a'); poly([[420, 280], [400, 120], [310, 225]], '#f5a85a');
    poly([[145, 255], [155, 160], [210, 225]], '#ffc9c0'); poly([[395, 255], [385, 160], [330, 225]], '#ffc9c0');
    [[200, 255], [270, 245], [340, 255]].forEach(([x, y]) => line(x, y, x, y + 40, '#d9823a', 10));   // しま
    ell(205, 350, 30, 36, '#fff'); ell(335, 350, 30, 36, '#fff');
    ell(208, 355, 13, 26, '#2a7a3a'); ell(332, 355, 13, 26, '#2a7a3a');
    ell(208, 355, 5, 18, '#111'); ell(332, 355, 5, 18, '#111');
    poly([[255, 405], [285, 405], [270, 422]], '#e8707a');
    line(270, 422, 250, 440, '#7a3a20', 4); line(270, 422, 290, 440, '#7a3a20', 4);
    [[-1], [1]].forEach(([d]) => [0, 18, 36].forEach(k => line(270 + d * 60, 415 + k / 2, 270 + d * 170, 395 + k, '#7a3a20', 3)));
  } else if(kind === 'panda'){
    grad('#d9f2d0', '#9fd38a');
    for(const x of [40, 500]){ g.fillStyle = '#5a9a3c'; g.fillRect(x - 12, 0, 24, Hh); for(let y = 60; y < Hh; y += 120) line(x - 14, y, x + 14, y, '#3f7a28', 5); ell(x + (x < 270 ? 40 : -40), 200, 40, 12, '#4f8f30', x < 270 ? -.5 : .5); }
    ell(270, 660, 200, 130, '#fff');
    ell(130, 620, 60, 90, '#1b1b1b', .4); ell(410, 620, 60, 90, '#1b1b1b', -.4);    // 腕
    ell(150, 200, 62, 62, '#1b1b1b'); ell(390, 200, 62, 62, '#1b1b1b');            // 耳
    ell(270, 360, 185, 165, '#fff');
    ell(200, 350, 48, 62, '#1b1b1b', -.5); ell(340, 350, 48, 62, '#1b1b1b', .5);   // 目のまわり
    ell(208, 345, 16, 18, '#fff'); ell(332, 345, 16, 18, '#fff'); ell(210, 348, 8, 10, '#111'); ell(330, 348, 8, 10, '#111');
    ell(270, 425, 26, 18, '#1b1b1b');
    line(270, 440, 270, 462, '#1b1b1b', 5); line(270, 462, 245, 475, '#1b1b1b', 5); line(270, 462, 295, 475, '#1b1b1b', 5);
  } else {
    grad('#2b4a8a', '#8fb5e8');
    for(let i = 0; i < 40; i++){ const x = (i * 137) % W, y = (i * 211) % 560; ell(x, y, 5, 5, 'rgba(255,255,255,.85)'); }
    g.fillStyle = '#f4f8ff'; g.fillRect(0, 620, W, 100);
    ell(270, 610, 190, 150, '#fbfdff');
    ell(270, 360, 140, 130, '#fbfdff');
    g.fillStyle = '#c0262c'; g.fillRect(140, 455, 260, 44); g.fillRect(300, 470, 50, 120);   // マフラー
    g.fillStyle = '#222'; g.fillRect(160, 230, 220, 22); g.fillRect(195, 110, 150, 125);       // ぼうし
    g.fillStyle = '#c0262c'; g.fillRect(195, 200, 150, 18);
    ell(222, 345, 15, 17, '#222'); ell(318, 345, 15, 17, '#222');
    poly([[265, 380], [280, 385], [350, 405]], '#f07a1a');
    [[220, 425], [245, 438], [270, 442], [295, 438], [320, 425]].forEach(([x, y]) => ell(x, y, 7, 7, '#333'));
    [560, 620, 680].forEach(y => ell(270, y, 11, 11, '#333'));
    line(120, 560, 30, 470, '#6b4423', 10); line(420, 560, 510, 470, '#6b4423', 10);   // 枝の腕
  }
  return (sampleCache[kind] = c.toDataURL('image/jpeg', .85));
}
const SAMPLES = [
  { sample: 'cat', title: 'ネコ', alias: 'ねこ, 猫, にゃんこ', artist: '動作確認用のサンプル', note: '', ar: 0.75, order: DEFAULT_ORDER.join(',') },
  { sample: 'panda', title: 'パンダ', alias: 'ジャイアントパンダ', artist: '動作確認用のサンプル', note: '', ar: 0.75, order: DEFAULT_ORDER.join(',') },
  { sample: 'snowman', title: '雪だるま', alias: 'ゆきだるま, スノーマン', artist: '動作確認用のサンプル', note: '', ar: 0.75, order: DEFAULT_ORDER.join(',') }
];
let Q = LS.get('qs', null);
if(!Array.isArray(Q)) Q = SAMPLES.map(x => ({ id: newId(), ...x }));
Q.forEach(q => { if(q.sample && !q.img) q.img = sampleImg(q.sample); });
// 問題リストはこの端末に保存する（サンプルの絵は保存せず、開くたびに描き直す）
let bank = null;   // クラウド保存（下の setupBank）
const saveLocalQ = () => LS.set('qs', Q.map(q => q.sample ? { ...q, img: '' } : q));
function saveQ(){
  const ok = saveLocalQ();
  if(bank) bank.changed();
  if(!ok) alert(localStorage.getItem('quizBank') ? 'この端末の保存容量がいっぱいで、この端末には保存できませんでした。クラウドには保存します。' : 'この端末の保存容量がいっぱいで、問題リストを保存できませんでした。使わない問題を削除するか、問題リストの上でクラウドにつないでください。');
  return ok;
}
// 写真を9つのマスに切り分ける（出題中は、開いたマスの画像だけを部屋に書く）
const pieceCache = new Map();
function loadImg(src){ return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; }); }
async function piecesFor(q){
  if(!q || !q.img) return [];
  const k = q.id + ':' + q.img.length + ':' + q.img.slice(-48);
  if(pieceCache.has(k)) return pieceCache.get(k);
  const im = await loadImg(q.img);
  const W = im.naturalWidth, Hh = im.naturalHeight, out = [];
  const c = document.createElement('canvas'), g = c.getContext('2d');
  for(let r = 0; r < 3; r++) for(let col = 0; col < 3; col++){
    const x0 = Math.round(W * col / 3), x1 = Math.round(W * (col + 1) / 3), y0 = Math.round(Hh * r / 3), y1 = Math.round(Hh * (r + 1) / 3);
    c.width = x1 - x0; c.height = y1 - y0; g.drawImage(im, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    out.push(c.toDataURL('image/jpeg', .8));
  }
  pieceCache.set(k, out); return out;
}
let curPieces = [], curPiecesKey = '';
function ensurePieces(){
  const k = curQ && curQ.img ? curQ.id + ':' + curQ.img.length + ':' + curQ.img.slice(-48) : '';
  if(k === curPiecesKey) return; curPiecesKey = k; curPieces = [];
  if(k) piecesFor(curQ).then(p => { if(curPiecesKey === k){ curPieces = p; renderHost(); } }).catch(() => {});
}
const hostOrder = () => { const o = String((H && H.order) || '').split(',').filter(x => x !== '').map(Number); return o.length === 9 ? o : DEFAULT_ORDER.slice(); };
let H = null, ans = {}, ansUnsub = null, editIdx = -1, curQ = null;

async function startHost(code){
  if(!(await ensureOwner(roomPath(code)))){ forgetRoom(code); goHome(); return; }
  touchRoom(code);
  room = code; LS.set('hostRoom', code);
  placeQ(false);
  history.replaceState(null, '', baseUrl());
  $('host').classList.add('loading'); $('host').inert = true; $('hPhase').textContent = '読み込み中…'; $('hPhase').style.background = 'var(--st-wait)';   // 部屋の状態を読み終わるまでは押せない
  show('host'); keepAwake();
  $('hCode').textContent = code; $('hBigCode').textContent = code;
  const link = joinLink(code);
  $('hJoinLink').textContent = link;
  $('qr').innerHTML = ''; try{ new QRCode($('qr'), { text: link, width: 180, height: 180 }); }catch(e){}
  $('hTestLink').textContent = link + '&p=1';
  onValue(ref(db, roomPath(room) + '/players'), s => {
    const v = s.val() || {}; names = {}; Object.keys(v).forEach(k => names[k] = v[k].name);
    $('hPlayerCnt').textContent = Object.keys(names).length;
    renderHost();
  });
  onValue(stateRef(), s => {
    H = s.val();
    if(!H){ $('hPhase').textContent = 'この部屋は見つかりません'; return; }
    $('host').classList.remove('loading'); $('host').inert = false;
    H.shown = H.shown || {}; H.scores = H.scores || {}; H.base = H.base || {}; H.results = H.results || {};
    if($('sTop').dataset.init !== '1'){ $('sTop').value = H.top || ''; $('sDec').value = H.dec == null ? 1 : H.dec; $('sLimit').value = limitOf(H); $('sTop').dataset.init = '1'; }
    curQ = Q.find(q => q.id === H.qsrc) || null;
    watchAns();
    renderHost();
  });
  renderQList();
}
let errTimer = 0;
function saveErr(){
  let el = document.querySelector('.saveErr');
  if(!el){ el = document.createElement('div'); el.className = 'saveErr'; document.body.appendChild(el); }
  el.textContent = '部屋に書き込めませんでした。通信を確かめて、もう一度押してください';
  el.classList.remove('hidden'); clearTimeout(errTimer); errTimer = setTimeout(() => el.classList.add('hidden'), 5000);
}
const saveH = patch => update(stateRef(), patch).catch(() => saveErr());
function watchAns(){
  const key = H && H.qid ? H.qid + ':' + H.step : '';
  if(watchAns.key === key) return;
  watchAns.key = key;
  if(ansUnsub){ ansUnsub(); ansUnsub = null; }
  ans = {};
  if(!key || !H.step) { renderAns(); return; }
  ansUnsub = onValue(ref(db, `${roomPath(room)}/ans/${H.qid}/s${H.step}`), s => { ans = s.val() || {}; renderAns(); });
}
function curPts(step){ return ptsFor(step, H.n, H.top, H.dec); }

// 判定の直前に、そのパネルの回答を取り直す（画面を開き直した直後でも取りこぼさないように）
async function freshAns(){
  try{ const s = await get(ref(db, `${roomPath(room)}/ans/${H.qid}/s${H.step}`)); ans = s.val() || {}; }catch(e){}
}
let busy = false, sendingPics = false;
async function guard(fn){ if(busy) return; busy = true; try{ await fn(); } finally { busy = false; } }
// パネルを開く（受付中なら先に締め切る）
function openPanel(i){ return guard(async () => {
  if(!H || !H.qid || !curQ || H.phase === 'reveal') return;
  if(i == null || H.shown['p'+i] != null) return;
  if(H.phase === 'open') return;   // 受付中は先に締め切る
  const panels = await piecesFor(curQ).catch(() => []);
  if(!panels[i]){ alert('写真を切り分けられませんでした。問題の写真を入れ直してください'); return; }
  const patch = {};
  if(H.phase === 'judging') Object.assign(patch, confirmPatch());   // 判定確認中なら、その判定で確定してから開く
  const step = (H.step || 0) + 1;
  patch['shown/p'+i] = panels[i];
  patch.step = step; patch.phase = 'open'; patch.newIdx = i; patch.pts = curPts(step);
  patch.openAt = serverTimestamp(); patch.limit = limitOf(H);
  await saveH(patch);
}); }
function closedIdx(){ const out=[]; for(let i=0;i<(H?H.n:0);i++) if(H.shown['p'+i]==null) out.push(i); return out; }
$('hNext').onclick = () => { const k = hostOrder().find(i => H && H.shown['p'+i] == null); if(k != null) openPanel(k); };
$('hRand').onclick = () => { const c = closedIdx(); if(c.length) openPanel(c[Math.floor(Math.random()*c.length)]); };
// 残りのパネルを全部めくって、最後の回答受付にする（点数は最後の1枚と同じ）
function openAll(){ return guard(async () => {
  if(!H || !H.qid || !curQ || H.phase === 'reveal' || H.phase === 'open') return;
  const rest = closedIdx(); if(!rest.length) return;
  if(!confirm(`残りの${rest.length}マスを全部めくって、最後の回答受付にしますか？\n正解した人は最後の1マスと同じ ${curPts(H.n)}点です。`)) return;
  const pcs = await piecesFor(curQ).catch(() => []);
  if(rest.some(i => !pcs[i])){ alert('写真を切り分けられませんでした。問題の写真を入れ直してください'); return; }
  const patch = {};
  if(H.phase === 'judging') Object.assign(patch, confirmPatch());
  // 写真は1マスずつ書く（まとめて送ると重くなるため）。書き終わってから受付を始める
  sendingPics = true; renderHost();
  try{
    for(const i of rest){ try{ await set(ref(db, roomPath(room) + '/state/shown/p' + i), pcs[i]); }catch(e){ saveErr(); return; } }
  } finally { sendingPics = false; }
  patch.step = H.n; patch.phase = 'open'; patch.newIdx = -1; patch.pts = curPts(H.n);
  patch.openAt = serverTimestamp(); patch.limit = limitOf(H);
  await saveH(patch);
}); }
$('hAll').onclick = () => openAll();
// 回答時間をその場で変える（受付中に変えると、いま開いているパネルの締め切りにもすぐ反映）
function setLimit(v){ v = Math.max(0, Math.min(600, Math.round(v))); $('sLimit').value = v; saveH({ limit: v }); }
$('hLimDn').onclick = () => { if(H) setLimit(limitOf(H) - 5); };
$('hLimUp').onclick = () => { if(H) setLimit(limitOf(H) + 5); };
$('hTiles').onclick = e => { const t = e.target.closest('.tile.closed'); if(t) openPanel(+t.dataset.i); };

// 自動判定（まだ参加者には出さない下書き）
function autoJudge(){
  const ok = {};
  const already = H.results || {};
  Object.keys(ans).forEach(pid => {
    if(already[pid] && already[pid].step !== H.step) return;   // 前のパネルで正解済み
    ok[pid] = isCorrect(ans[pid].text, curQ ? curQ.title : '', curQ ? curQ.alias : '');
  });
  return ok;
}
// 下書きの判定を確定して、得点と結果を参加者・モニターに出す
function confirmPatch(){
  const d = H.draft && H.draft.step === H.step ? (H.draft.ok || {}) : {};
  return { ...resultsPatch(d, H.step), draft: null };
}
function resultsPatch(ok, step){
  const results = {};
  Object.keys(H.results || {}).forEach(pid => { if(H.results[pid].step !== step) results[pid] = H.results[pid]; });
  const pts = curPts(step);
  Object.keys(ok).forEach(pid => { if(ok[pid]) results[pid] = { step, pts }; });
  const scores = { ...(H.base || {}) };
  Object.keys(results).forEach(pid => { scores[pid] = (scores[pid] || 0) + results[pid].pts; });
  return { results, scores, last: { step, ok }, phase: 'closed' };
}
$('hClose').onclick = () => guard(async () => {
  if(!H) return;
  if(H.phase === 'open'){ await freshAns(); await saveH({ phase: 'judging', draft: { step: H.step, ok: autoJudge() } }); }
  else if(H.phase === 'judging'){ await saveH(confirmPatch()); }
});
function setJudge(pid, val){
  if(!H || priorHit(H, pid)) return;   // 前のパネルで正解した人は判定し直さない（点数が下がるため）
  if(H.phase === 'judging'){   // 確定前：下書きだけ直す（参加者にはまだ出ない）
    saveH({ ['draft/ok/' + pid]: val });
    return;
  }
  if(H.phase === 'open' || !H.last || H.last.step !== H.step) return;
  const ok = { ...(H.last.ok || {}) }; ok[pid] = val;   // 確定後・発表後に直したときはすぐ反映
  const p = resultsPatch(ok, H.step);
  if(H.phase === 'reveal') p.phase = 'reveal';
  saveH(p);
}
$('hAnsList').onclick = e => { const b = e.target.closest('button[data-pid]'); if(b) setJudge(b.dataset.pid, b.dataset.v === '1'); };
// 「答えを発表」は、参加者全員が正解したとき、または全部のパネルを開いて判定を確定したあとだけ押せる（押し間違い防止）
function canReveal(){
  if(!H || !H.qid || !curQ || H.phase === 'reveal') return false;
  const ids = Object.keys(names), res = H.results || {};
  const allHit = ids.length > 0 && ids.every(id => res[id]) && H.phase !== 'open' && H.phase !== 'judging';
  const lastDone = (H.step || 0) >= (H.n || 0) && H.phase === 'closed';
  return allHit || lastDone;
}
$('hReveal').onclick = () => guard(async () => {
  if(!canReveal()) return;
  let patch = {};
  if(H.phase === 'judging') patch = confirmPatch();
  // 残りのマスは1枚ずつ書く（9枚まとめて送ると重くなり、通信が詰まることがあるため）
  const pcs = await piecesFor(curQ).catch(() => []);
  sendingPics = true; renderHost();
  try{
    for(let i = 0; i < pcs.length; i++){
      if(H.shown['p'+i] != null) continue;
      try{ await set(ref(db, roomPath(room) + '/state/shown/p' + i), pcs[i]); }catch(e){ saveErr(); return; }
    }
  } finally { sendingPics = false; }
  patch.phase = 'reveal'; patch.answer = { title: curQ.title, artist: curQ.artist || '', note: (curQ.note || '').trim() }; patch.noteSel = noteItems(curQ.note).some(e => e.n) ? -1 : 0; patch.newIdx = -1;
  await saveH(patch);
});
function startQuestion(idx){
  const q = Q[idx]; if(!q) return;
  if(!q.img){ alert('写真が入っていません。「編集」から写真を入れてください'); return; }
  if(H && (H.phase === 'open' || H.phase === 'judging') && !confirm('いまの問題はまだ判定を確定していません。このパネルの回答は得点にせずに次の問題へ進みますか？')) return;
  if(H && H.phase === 'closed' && !confirm('まだ答えを発表していません。発表せずに次の問題へ進みますか？')) return;
  const base = { ...(H.scores || {}) };
  piecesFor(q).catch(() => {});
  saveH({ draft: null, qid: newId(), qsrc: q.id, qno: (H.qno || 0) + 1, n: 9, ar: +q.ar || .75, step: 0, shown: {}, results: {}, base, scores: base,
    last: null, answer: null, phase: 'wait', pts: ptsFor(1, 9, H.top, H.dec), newIdx: -1, order: orderOf(q).join(',') });
  q.used = true; saveQ(); renderQList();
  try{ $('hPhase').scrollIntoView({ behavior: 'smooth', block: 'start' }); }catch(e){}
}
$('hNextQ').onclick = () => {
  const i = Q.findIndex(q => q.id === (H && H.qsrc));
  let j = Q.findIndex((q,k) => k > i && !q.used); if(j < 0) j = Q.findIndex(q => !q.used); if(j < 0) j = i + 1;
  if(Q[j]) startQuestion(j); else alert('問題リストの最後です。問題リストから選んでください。');
};
$('hResetScores').onclick = () => { if(confirm('全員の得点を0に戻しますか？')) saveH({ scores: {}, base: {}, results: {} }); };
$('hRank').onclick = e => {
  const b = e.target.closest('button[data-adj]'); if(!b || !H) return;
  const pid = b.dataset.pid, d = +b.dataset.adj;
  saveH({ ['scores/'+pid]: Math.max(0, ((H.scores||{})[pid]||0) + d), ['base/'+pid]: Math.max(0, ((H.base||{})[pid]||0) + d) });
};
['sTop','sDec'].forEach(id => $(id).addEventListener('change', () => {
  const top = $('sTop').value.trim(), dec = $('sDec').value.trim() === '' ? 1 : +$('sDec').value;
  const p = { top: top === '' ? '' : +top, dec };
  if(H && H.qid && H.phase !== 'reveal') p.pts = ptsFor(Math.max(1, H.phase === 'open' ? H.step : (H.step||0)+1), H.n, p.top, p.dec);
  saveH(p);
}));

$('sLimit').addEventListener('change', () => { const v = Math.max(0, Math.round(+$('sLimit').value || 0)); $('sLimit').value = v; saveH({ limit: v }); });
function renderHost(){
  if(!H || $('host').classList.contains('hidden')) return;
  ensurePieces();
  const ph = $('hPhase');
  const map = { idle:['問題を選んでください','var(--st-wait)'], wait:['最初のパネルを開いてください','var(--st-wait)'], open:[`${H.step}枚目　回答受付中`,'var(--st-open)'], judging:[`${H.step}枚目　締め切り（○×を確認して確定）`,'var(--st-judge)'], closed:[`${H.step}枚目　判定確定済み`,'var(--st-done)'], reveal:['正解発表','var(--st-reveal)'] };
  const m = map[H.phase] || map.idle; ph.textContent = m[0]; ph.style.background = m[1];
  if(sendingPics){ ph.textContent = '答えの写真を送っています…'; ph.style.background = 'var(--st-judge)'; }
  const hl = remainSec(H); if(hl != null) ph.textContent = `${H.step}枚目　回答受付中　残り ${hl}秒`;
  if(H.phase === 'closed' && (H.step || 0) >= (H.n || 0) && !Object.keys(H.results || {}).length) ph.textContent = `${H.n}枚目まで正解者なし（0点）。「答えを発表」→「次の問題へ」`;
  if(H.qid && curQ && !curQ.img) $('hQSub').textContent = '';
  $('hQTitle').textContent = curQ ? `第${H.qno}問　${curQ.title}` : (H.qid ? `第${H.qno}問` : '―');
  $('hQSub').textContent = H.qid ? `${H.step||0}／${H.n}枚` : '';
  const nextStep = H.phase === 'open' ? H.step : (H.step||0) + 1;
  $('hPts').textContent = H.qid && H.phase !== 'reveal' && nextStep <= H.n ? (H.phase === 'open' ? `いま正解で ${curPts(H.step)}点` : `次のパネルで ${curPts(nextStep)}点`) : '';
  picGrid($('hTiles'), H.ar, 440, 55, H.n || 0, H.shown);
  const ho = hostOrder(), rank = {}; ho.forEach((k,j) => rank[k] = j + 1);
  const canOpen = !!H.qid && H.phase !== 'reveal' && H.phase !== 'open' && closedIdx().length > 0 && !!curQ;
  const nx = ho.find(k => H.shown['p'+k] == null);
  setHTML($('hTiles'), H.n ? tilesHTML(H.n, H.shown, 'tile', { pick: canOpen, peek: curPieces, rank, nextIdx: canOpen ? nx : -1 }) : '');
  $('hNext').disabled = $('hRand').disabled = !canOpen;
  $('hAll').disabled = !canOpen;
  { const L = limitOf(H); $('hLim').textContent = L > 0 ? L + '秒' : 'タイマーなし'; $('hLimDn').disabled = L <= 0; if(document.activeElement !== $('sLimit')) $('sLimit').value = L; }
  $('hNext').textContent = H.phase === 'judging' ? '確定して次を開く' : '次を開く';
  $('hClose').disabled = !(H.phase === 'open' || H.phase === 'judging');
  $('hClose').textContent = H.phase === 'judging' ? '判定を確定' : '締め切る';
  const rv = canReveal();
  $('hReveal').disabled = !rv;
  $('hReveal').textContent = rv || !H.qid || H.phase === 'reveal' ? '答えを発表' : '答えを発表（全員正解か最後の判定後）';
  if(H.qid && !curQ) $('hQSub').textContent += '（この端末の問題リストにない問題です）';
  renderMain(canOpen, rv);
  const hasNote = H.phase === 'reveal' && H.answer && H.answer.note;
  $('hNoteRow').classList.toggle('hidden', !hasNote);
  if(hasNote) $('hNoteBtns').innerHTML = '<div class="nHead">解説</div>' + noteHTML(H.answer.note);
  renderRank(); renderAns(); renderQList(); renderNote();
}
// 次に押すボタンを1つだけ大きく出す（中身は下の各ボタンと同じ動き）
let mainAct = null;
function renderMain(canOpen, rv){
  const b = $('hMain'); let label = '次の問題を出す', act = 'hNextQ', ok = true;
  if(!H.qid || H.phase === 'idle'){ label = '次の問題を出す'; act = 'hNextQ'; }
  else if(H.phase === 'wait'){ label = '1枚目を開く'; act = 'hNext'; ok = canOpen; }
  else if(H.phase === 'open'){ label = '締め切る'; act = 'hClose'; }
  else if(H.phase === 'judging'){ label = '判定を確定'; act = 'hClose'; }
  else if(H.phase === 'closed'){
    if(rv){ label = '答えを発表'; act = 'hReveal'; }
    else if(canOpen){ label = `${(H.step || 0) + 1}枚目を開く`; act = 'hNext'; }
    else { label = '次のパネルはありません'; ok = false; }
  }
  else if(H.phase === 'reveal'){ label = '次の問題へ'; act = 'hNextQ'; }
  b.textContent = label; b.disabled = !ok; mainAct = act;
  // ○×確認中は、回答一覧をこのボタンのすぐ下に移す（スクロールしなくても直せるように）
  const card = $('hAnsCard'), slot = $('hJudgeSlot');
  if(H.phase === 'judging'){ if(card.parentNode !== slot) slot.appendChild(card); }
  else if(card.parentNode === slot){ ansHome.parent.insertBefore(card, ansHome.next); }
}
const ansHome = { parent: $('hAnsCard').parentNode, next: $('hAnsCard').nextElementSibling };
$('hNoteBtns').onclick = ev => {
  const b = ev.target.closest('button[data-n]'); if(!b || !H || H.phase !== 'reveal') return;
  const n = Number(b.dataset.n), cur = noteSelOf(H);
  guard(async () => { await saveH({ noteSel: n > 0 && cur === n ? -1 : n }); });
};
// 解説の表示：-1＝パネルと答え、0＝まとめて、1〜＝その番号だけ（前の版の noteOn にも合わせる）
function noteSelOf(st){ if(st.noteSel != null) return Number(st.noteSel); return st.noteOn === false ? -1 : 0; }
function noteItems(t){
  return String(t || '').split(/\n/).map(l => {
    l = l.replace(/^\s*[-・*]\s*/, '').trim(); if(!l) return null;
    const m = l.match(/^(\d{1,2})[\s.．、)）]*([^：:]{1,24})[：:]\s*(.+)$/);
    return m ? { n: Number(m[1]), w: m[2].trim(), t: m[3] } : { n: 0, w: '', t: l };
  }).filter(Boolean);
}
// 解説の文を行ごとに並べる（「1 言葉：説明」の形なら番号付き）
function noteHTML(t){
  return noteItems(t).map(e => e.n ? `<div class="nl"><span class="nn">${e.n}</span><span class="nw">${esc(e.w)}</span><span class="nt">${esc(e.t)}</span></div>` : `<div class="nl"><span class="nt">${esc(e.t)}</span></div>`).join('');
}
function fitNote(el, start){
  let z = start || 2.4; el.style.fontSize = z + 'vw';
  while(el.scrollHeight > el.clientHeight + 1 && z > 1.1){ z -= .1; el.style.fontSize = z.toFixed(2) + 'vw'; }
}
$('hMain').onclick = () => { if(mainAct && !$('hMain').disabled) $(mainAct).click(); };
function renderRank(){
  const list = ranking(H.scores, names);
  $('hRank').innerHTML = list.length ? list.map(x => `<li><span class="r">${Number(x.rank)||0}</span><span class="n">${esc(x.name)}</span>
    <button data-adj="-1" data-pid="${esc(x.id)}">−</button><span class="p">${Number(x.pts)||0}</span><button data-adj="1" data-pid="${esc(x.id)}">＋</button></li>`).join('')
    : '<li class="muted">まだ参加者がいません</li>';
}
function renderAns(){
  if(!H) return;
  const ids = Object.keys(ans).filter(pid => !priorHit(H, pid)).sort((a,b) => ((ans[a].t||0) - (ans[b].t||0)));
  { const hh = $('hHits'), h = H.qid ? hitsHTML(H, names, '') : ''; hh.innerHTML = h; hh.classList.toggle('hidden', !h); }
  const total = Object.keys(names).filter(id => !(H.results||{})[id] || (H.results[id].step === H.step)).length;
  $('hAnsCnt').textContent = H.step ? `（${H.step}枚目：${ids.length}／${total}人）` : '';
  const J = H.phase === 'judging' ? H.draft : H.last;
  const judged = J && J.step === H.step && H.phase !== 'open';
  $('hAnsNote').textContent = H.phase === 'judging' ? 'まだ参加者には結果が出ていません。○×を直したら「判定を確定」を押してください。'
    : '締め切ると自動で判定します。表記ゆれなどは ○／× を押して直せます。';
  $('hAnsList').innerHTML = ids.length ? ids.map(pid => {
    const a = ans[pid];
    let right;
    if(judged){
      const v = (J.ok||{})[pid];
      right = `<span class="jb"><button class="ok${v===true?' on':''}" data-pid="${esc(pid)}" data-v="1">○</button><button class="ng${v===false?' on':''}" data-pid="${esc(pid)}" data-v="0">×</button></span>`;
    }else{
      const guess = isCorrect(a.text, curQ ? curQ.title : '', curQ ? curQ.alias : '');
      right = `<span class="mark" style="color:${guess?'var(--ok)':'var(--sub)'}">${guess?'○の予定':'×の予定'}</span>`;
    }
    return `<li><span class="nm">${esc(names[pid] || a.name || '?')}</span><span class="tx">${esc(a.text)}</span>${right}</li>`;
  }).join('') : `<li class="muted">${H.phase === 'open' ? 'まだ回答はありません' : 'このパネルの回答はありません'}</li>`;
}
function renderNote(){
  const n = (H && H.n) || 9;
  const ex = [1,2,3].filter(k => k <= n).map(k => `${k}枚目 ${ptsFor(k, n, $('sTop').value.trim(), $('sDec').value.trim()===''?1:+$('sDec').value)}点`).join('、');
  $('sNote').textContent = `例（${n}枚の問題）：${ex}…　最低でも1点です。`;
}
// タグで絞り込む欄（tags.js）
const tbar = tagBar($('qTagBar'), () => Q, q => q.title + ' ' + (q.alias || '') + ' ' + (q.artist || ''), () => renderQList());
function renderQList(){
  tbar.render();
  const vis = Q.filter(q => tbar.match(q)).length;
  $('qList').innerHTML = Q.length ? Q.map((q,i) => {
    if(!tbar.match(q)) return '';
    const cur = H && q.id === H.qsrc;
    return `<div class="qrow${cur?' cur':''}${q.used && !cur && !prepMode?' done':''}"><span class="qn">${i+1}</span><span class="qt">${esc(q.title)}${tagChips(q)}</span>
      ${isImg(q.img) ? `<img class="qimg" src="${q.img}" alt="">` : '<span class="qp">写真なし</span>'}<button class="btn sm" data-edit="${i}">編集</button>${prepMode ? '' : `<button class="btn sm" data-start="${i}">出題</button>`}</div>`;
  }).join('') : '<div class="muted">まだ問題がありません</div>';
  if(Q.length && !vis) $('qList').innerHTML = '<div class="muted">当てはまる問題がありません</div>';
}
$('qList').onclick = e => {
  const b = e.target.closest('button'); if(!b) return;
  if(b.dataset.start != null && !prepMode) startQuestion(+b.dataset.start);
  if(b.dataset.edit != null) openEdit(+b.dataset.edit);
};
// ---------- 問題の編集（写真の切り抜き・開く順） ----------
let eSrc = null, eImg = '', eAr = .75, eOrder = DEFAULT_ORDER.slice(), eOrdering = null;
function openEdit(i){
  editIdx = i; const q = i >= 0 ? Q[i] : { title:'', alias:'', artist:'', note:'', img:'', ar:.75, order:'' };
  $('qEditTitle').textContent = i >= 0 ? `第${i+1}問を編集` : '問題を追加';
  $('eTitle').value = q.title; $('eTags').value = tagsOf(q).join(', '); $('eAlias').value = q.alias || ''; $('eArtist').value = q.artist || ''; $('eNote').value = q.note || '';
  eOrder = orderOf(q); eOrdering = null; eImg = q.img || ''; eAr = +q.ar || .75; eSrc = null;
  $('eZoom').value = 100; $('eX').value = 50; $('eY').value = 50;
  if(eImg) loadImg(eImg).then(im => { if(eImg === q.img){ eSrc = im; renderCrop(); } }).catch(() => {});
  $('eDel').classList.toggle('hidden', i < 0); $('eErr').textContent = '';
  $('qEdit').classList.remove('hidden'); renderCrop(); $('qEdit').scrollIntoView({ behavior:'smooth' });
}
function setSrc(file){
  $('eErr').textContent = '';
  if(!file || !/^image\//.test(file.type || 'image/')){ $('eErr').textContent = '画像のファイルを選んでください'; return; }
  const url = URL.createObjectURL(file);
  loadImg(url).then(im => {
    eSrc = im; const r = im.naturalWidth / im.naturalHeight;
    eAr = r < .9 ? .75 : r > 1.15 ? 4/3 : 1;
    $('eZoom').value = 100; $('eX').value = 50; $('eY').value = r < .7 ? 30 : 50;
    makeCrop();
  }).catch(() => { $('eErr').textContent = 'この画像は読み込めませんでした。JPEGかPNGの画像にしてください'; });
}
// 選んだ形・ズーム・位置で切り抜いて、長い辺720pxのJPEGにする
function makeCrop(){
  if(!eSrc) return;
  const W0 = eSrc.naturalWidth, H0 = eSrc.naturalHeight, r = eAr, z = (+$('eZoom').value || 100) / 100;
  let cw, ch; if(W0 / H0 > r){ ch = H0; cw = H0 * r; } else { cw = W0; ch = W0 / r; }
  cw /= z; ch /= z;
  const sx = (W0 - cw) * (+$('eX').value) / 100, sy = (H0 - ch) * (+$('eY').value) / 100;
  const L = 720; let ow = r >= 1 ? L : L * r, oh = r >= 1 ? L / r : L;
  ow = Math.round(ow / 3) * 3; oh = Math.round(oh / 3) * 3;
  const c = document.createElement('canvas'); c.width = ow; c.height = oh; const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.fillStyle = '#000'; g.fillRect(0, 0, ow, oh);
  g.drawImage(eSrc, sx, sy, cw, ch, 0, 0, ow, oh);
  eImg = c.toDataURL('image/jpeg', .8);
  renderCrop();
}
let cropRaf = 0;
['eZoom','eX','eY'].forEach(id => $(id).addEventListener('input', () => { if(cropRaf) return; cropRaf = requestAnimationFrame(() => { cropRaf = 0; makeCrop(); }); }));
function renderCrop(){
  $('eCropBox').classList.toggle('hidden', !eImg);
  $('ePickMsg').innerHTML = eImg ? '写真を選び直す<br><span class="muted">（ドラッグや貼り付けでもOK）</span>' : 'ここを押して写真を選ぶ<br><span class="muted">（PCなら画像をドラッグするか、コピーして貼り付けてもOK）</span>';
  if(!eImg) return;
  $('eCropImg').src = eImg;
  const box = $('eCrop'); box.style.aspectRatio = String(eAr); box.style.width = `min(100%, 360px, calc(50vh * ${eAr}))`;
  [...$('eShape').children].forEach(b => b.classList.toggle('on', Math.abs(+b.dataset.r - eAr) < .02));
  ['eZoom','eX','eY'].forEach(id => $(id).disabled = !eSrc);
  const ord = eOrdering || eOrder, rank = {}; ord.forEach((k,j) => rank[k] = j + 1);
  $('eGrid').innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" data-i="${i}" class="${eOrdering && rank[i] ? 'set' : ''}">${rank[i] || ''}<small>${rank[i] ? '番目' : '押す'}</small></button>`).join('');
  $('eOrderMsg').textContent = eOrdering ? `開く順に、マスを1つずつ押してください（${eOrdering.length}／9）` : '';
  $('eOrderSet').textContent = eOrdering ? '決め直しをやめる' : '開く順を決め直す';
}
$('eGrid').onclick = e => {
  const b = e.target.closest('button[data-i]'); if(!b || !eOrdering) return;
  const i = +b.dataset.i; if(!eOrdering.includes(i)) eOrdering.push(i);
  if(eOrdering.length === 8){ for(let k = 0; k < 9; k++) if(!eOrdering.includes(k)) eOrdering.push(k); }   // 最後の1マスは自動で9番目
  if(eOrdering.length === 9){ eOrder = eOrdering; eOrdering = null; }
  renderCrop();
};
$('eOrderSet').onclick = () => { eOrdering = eOrdering ? null : []; renderCrop(); };
$('eOrderDef').onclick = () => { eOrder = DEFAULT_ORDER.slice(); eOrdering = null; renderCrop(); };
$('eShape').onclick = e => { const b = e.target.closest('button[data-r]'); if(!b) return; eAr = +b.dataset.r > 1.2 ? 4/3 : +b.dataset.r; if(eSrc) makeCrop(); else renderCrop(); };
$('eFile').onchange = e => { const f = e.target.files && e.target.files[0]; if(f) setSrc(f); e.target.value = ''; };
const pickEl = $('ePick');
['dragenter','dragover'].forEach(t => pickEl.addEventListener(t, e => { e.preventDefault(); pickEl.classList.add('drag'); }));
['dragleave','drop'].forEach(t => pickEl.addEventListener(t, e => { e.preventDefault(); pickEl.classList.remove('drag'); }));
pickEl.addEventListener('drop', e => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if(f) setSrc(f); });
document.addEventListener('paste', e => {
  if($('qEdit').classList.contains('hidden')) return;
  const it = [...((e.clipboardData && e.clipboardData.items) || [])].find(x => x.type && x.type.startsWith('image/'));
  if(it){ e.preventDefault(); setSrc(it.getAsFile()); }
});
$('qAdd').onclick = () => openEdit(-1);
$('qSamples').onclick = () => {
  const have = new Set(Q.map(q => q.sample).filter(Boolean));
  const add = SAMPLES.filter(x => !have.has(x.sample)).map(x => ({ id: newId(), ...x, img: sampleImg(x.sample) }));
  Q.push(...add); saveQ(); renderQList();
  $('qSampleNote').textContent = add.length ? `サンプルを${add.length}問入れました。` : 'サンプルはもう全部入っています。';
};
$('eCancel').onclick = () => { eOrdering = null; $('qEdit').classList.add('hidden'); };
$('eSave').onclick = () => {
  if(eOrdering){ $('eErr').textContent = '開く順を最後まで決めるか、「決め直しをやめる」を押してください'; return; }
  const q = { tags: normTags($('eTags').value), title: $('eTitle').value.trim(), alias: $('eAlias').value.trim(), artist: $('eArtist').value.trim(), note: $('eNote').value.trim(), img: eImg, ar: eAr, order: eOrder.join(',') };
  if(!q.title){ $('eErr').textContent = '正解（だれ？）を入れてください'; return; }
  if(!isImg(q.img)){ $('eErr').textContent = '写真を入れてください'; return; }
  if(editIdx >= 0){ const was = Q[editIdx]; Q[editIdx] = { ...was, ...q }; if(was.sample && was.img !== q.img) Q[editIdx].sample = ''; }
  else Q.push({ id: newId(), ...q });
  saveQ(); $('qEdit').classList.add('hidden'); renderQList();
  if(H && editIdx >= 0 && Q[editIdx].id === H.qsrc){ curQ = Q[editIdx]; renderHost(); }
};
$('eDel').onclick = () => { if(editIdx >= 0 && confirm('この問題を削除しますか？')){ Q.splice(editIdx, 1); saveQ(); $('qEdit').classList.add('hidden'); renderQList(); } };
$('ioExport').onclick = () => { $('ioText').value = JSON.stringify(Q.map(({title,alias,artist,note,img,ar,order,tags}) => ({title,alias,artist,note:note||'',img,ar,order,tags:normTags(tags)}))); $('ioErr').textContent = '写真も文字にして入っているので長くなります。全部コピーして、移した先の「読み込む」に貼り付けてください'; };
$('ioImport').onclick = () => {
  try{
    const arr = JSON.parse($('ioText').value);
    if(!Array.isArray(arr)) throw 0;
    const add = arr.filter(x => x && x.title && isImg(x.img)).map(x => ({ id: newId(), title: String(x.title), alias: String(x.alias||''), artist: String(x.artist||''), note: String(x.note||''), img: x.img, ar: +x.ar || .75, order: orderOf(x).join(','), tags: normTags(x.tags) }));
    Q.push(...add); saveQ(); renderQList(); $('ioErr').textContent = `${add.length}問を読み込みました`;
  }catch(e){ $('ioErr').textContent = '読み込めませんでした。書き出した文字をそのまま貼り付けてください'; }
};
$('copyJoin').onclick = () => { navigator.clipboard && navigator.clipboard.writeText(joinLink(room)).then(() => { $('copyJoin').textContent = 'コピーしました'; setTimeout(() => $('copyJoin').textContent = '参加リンクをコピー', 1500); }); };
$('openMon').onclick = () => window.open(joinLink(room) + '&m=1', '_blank');
$('openTest').onclick = () => window.open(joinLink(room) + '&p=1', '_blank');
$('hLeave').onclick = () => goHome();
$('hDelRoom').onclick = async () => {
  if(!confirm('この部屋（' + room + '）を消しますか？\n参加者の画面も止まり、元に戻せません。')) return;
  if(await deleteRoom(room)) location.reload(); else alert('消せませんでした。通信を確かめてください。');
};

// =====================================================================
// モニター
// =====================================================================
let M = null, mPrev = null;
function startMonitor(code){
  room = code; document.body.classList.add('mon'); show('monitor');
  $('monStart').classList.remove('hidden');
  $('monGo').onclick = () => { audio(); $('monStart').classList.add('hidden'); };
  onValue(ref(db, roomPath(room) + '/players'), s => { const v = s.val() || {}; names = {}; Object.keys(v).forEach(k => names[k] = v[k].name); renderMonitor(); });
  onValue(stateRef(), s => { const st = s.val(); monSounds(mPrev, st); mPrev = M = st; watchMonAns(); renderMonitor(); });
}
let mAns = {}, mUnsub = null;
function watchMonAns(){
  const key = M && M.qid && M.step ? M.qid + ':' + M.step : '';
  if(watchMonAns.key === key) return; watchMonAns.key = key;
  if(mUnsub){ mUnsub(); mUnsub = null; } mAns = {};
  if(key) mUnsub = onValue(ref(db, `${roomPath(room)}/sub/${M.qid}/s${M.step}`), s => { mAns = s.val() || {}; renderMonitor(); });
}
function monSounds(a, b){
  if(!a || !b || $('monStart').classList.contains('hidden') === false) return;
  if(b.phase === 'open' && (a.step !== b.step || a.qid !== b.qid)) sfx.open();
  else if(b.phase === 'reveal' && a.phase !== 'reveal') sfx.reveal();
  else if(b.phase === 'judging' && a.phase === 'open') sfx.close();
  else if(b.phase === 'closed' && a.phase !== 'closed'){
    const hit = b.last && Object.values(b.last.ok || {}).some(Boolean);
    if(hit) sfx.hit();
  }
}
function renderMonitor(){
  if(!M) return;
  $('mNo').textContent = M.qno ? `第${M.qno}問` : '顔当てパネルクイズ';
  const st = $('mStat'), n = M.n || 0;
  const lastHits = M.last ? Object.values(M.last.ok || {}).filter(Boolean).length : 0;
  const map = { idle:['まもなく開始','var(--st-wait)'], wait:['これはだれ？','var(--st-wait)'], open:[`${M.step}枚目　回答受付中！`,'var(--st-open)'], judging:[`${M.step}枚目　締め切り　判定中…`,'var(--st-judge)'], closed:[lastHits ? `${M.step}枚目　正解 ${lastHits}人！` : `${M.step}枚目　正解者なし`, lastHits ? 'var(--st-done)' : 'var(--st-wait)'], reveal:['正解発表','var(--st-reveal)'] };
  const m = map[M.phase] || map.idle; st.textContent = m[0]; st.style.background = m[1];
  const ml = remainSec(M); const mt = $('mTimer'); mt.classList.toggle('hidden', ml == null); if(ml != null){ mt.textContent = ml; mt.classList.toggle('warn', ml <= 5); mt.classList.toggle('zero', ml === 0); }
  const pe = $('mPts');
  const showPts = M.qid && (M.phase === 'open' || M.phase === 'wait');
  pe.classList.toggle('hidden', !showPts); if(showPts) pe.textContent = `いま当てると ${M.pts}点`;
  const tl = $('mTiles'); tl.style.gridTemplateColumns = 'repeat(3,1fr)';
  const shown = M.shown || {};
  tl.classList.toggle('whole', allShown(M));
  setHTML(tl, n ? tilesHTML(n, shown, 'mTile', { newIdx: M.phase === 'open' ? M.newIdx : -1 }) : '');
  // 回答数・正解者
  const results = M.results || {};
  const alive = Object.keys(names).filter(id => !results[id] || results[id].step === M.step).length;
  let cnt = '', who = '';
  if(M.phase === 'open' || M.phase === 'judging') cnt = `回答 ${Object.keys(mAns).length}／${alive}人`;
  if(M.phase === 'closed' && M.last){
    const hits = Object.keys(M.last.ok || {}).filter(id => M.last.ok[id]);
    cnt = hits.length ? `正解 ${hits.length}人！` : '正解者なし';
    who = hits.map(id => names[id] || '?').join('、');
  }
  if(M.phase === 'reveal'){ const hs = Object.keys(results); cnt = `正解 ${hs.length}人`; }
  $('mCnt').textContent = cnt; $('mCnt').classList.toggle('hidden', !cnt);
  $('mWho').textContent = who;
  const ae = $('mAns');
  const isRev = M.phase === 'reveal' && !!M.answer, tall = (+M.ar || .75) < .95;
  $('mStage').parentNode.classList.toggle('rev', isRev && tall);    // 縦長の写真は、写真と答えを横に並べて大きく見せる
  $('mStage').parentNode.classList.toggle('revw', isRev && !tall);
  if(M.phase === 'reveal' && M.answer){ ae.innerHTML = `${esc(M.answer.title)}${M.answer.artist ? `<small>${esc(M.answer.artist)}</small>` : ''}`; ae.classList.add('on'); }
  else ae.classList.remove('on');
  const ne = $('mNote'), nt = M.phase === 'reveal' && M.answer && M.answer.note ? M.answer.note : '';
  const sel = nt ? noteSelOf(M) : -1, one = sel > 0 ? noteItems(nt).find(e => e.n === sel) : null;
  const non = false;   // 解説はモニターに出さない（司会が口頭で説明する）
  ne.parentNode.classList.toggle('noted', non); ne.classList.toggle('on', non);
  if(non){
    const key = sel + '|' + nt;
    if(ne.dataset.t !== key){
      ne.dataset.t = key;
      ne.innerHTML = one ? `<div class="nOne"><div class="nOneHead"><span class="nn">${one.n}</span><span class="nw">${esc(one.w)}</span></div><div class="nOneText">${esc(one.t)}</div></div>` : '<div class="nHead">解説</div>' + noteHTML(nt);
      ne.classList.remove('on'); void ne.offsetWidth; ne.classList.add('on');
    }
    requestAnimationFrame(() => fitNote(ne, one ? 3.6 : 2.4));
  }
  requestAnimationFrame(fitPic);
  const jn = $('mJoin'); jn.classList.toggle('hidden', !!M.qid);
  if(!M.qid && jn.dataset.room !== room){
    jn.dataset.room = room; $('mJoinCode').textContent = room; $('mJoinQr').innerHTML = '';
    const sz = Math.round(Math.max(140, Math.min(innerHeight * .36, innerWidth * .22)));
    try{ new QRCode($('mJoinQr'), { text: joinLink(room), width: sz, height: sz }); }catch(e){}
  }
  const all = ranking(M.scores, names), list = all.slice(0, 12);
  $('mRank').classList.toggle('dense', all.length > 8);
  $('mRank').innerHTML = list.map(x => {
    const r = results[x.id];
    return `<li class="${r && (M.phase==='reveal' || (M.last && M.last.step===r.step && M.phase==='closed')) ? 'hit':''}"><span class="r">${Number(x.rank)||0}</span><span class="n">${esc(x.name)}</span>${r && M.phase==='reveal' ? `<span class="g">+${Number(r.pts)||0}</span>` : ''}<span class="p">${Number(x.pts)||0}</span></li>`;
  }).join('') + (all.length > list.length ? `<li class="more">ほか ${all.length - list.length}人</li>` : '');
}
// 写真の縦横比のまま、画面に収まる一番大きいサイズにする
function fitPic(){
  const st = $('mStage'), tl = $('mTiles');
  if(!M || !M.n){ tl.style.width = tl.style.height = '0px'; return; }
  const ar = +M.ar || .75, W = st.clientWidth, Hh = st.clientHeight;
  const w = Math.max(0, Math.min(W, Hh * ar)), h = w / ar;
  tl.style.width = w + 'px'; tl.style.height = h + 'px';
  [...tl.children].filter(el => el.classList.contains('closed')).forEach(el => el.style.fontSize = Math.min(h / 3 * .5, w / 3 * .45) + 'px');
}
window.addEventListener('resize', () => { if(!$('monitor').classList.contains('hidden')) fitPic(); });
// タイマー（0.25秒ごとに残り秒数を更新し、司会の画面は0秒で自動的に締め切る）
let autoKey = '';
setInterval(() => {
  if(!$('player').classList.contains('hidden') && S){
    const left = remainSec(S), pt = $('pTimer');
    pt.classList.toggle('hidden', left == null);
    if(left != null){ pt.textContent = left; pt.classList.toggle('warn', left <= 5); pt.classList.toggle('zero', left === 0); }
    // 締め切りの直前（0.3秒前〜）に、書いたまま出していない答えを自動で出す（変換中の文字もそのまま）
    const rm = remainMs(S);
    if(rm != null && rm <= LAST_SEND_MS && rm > -CLOSE_GRACE_MS && pDirty()){
      const k = S.qid + ':' + S.step + '|' + $('pInput').value.trim();
      if(pAutoKey !== k){ pAutoKey = k; sendAnswer(true); }
    }
    if(left === 0 && !$('pSend').disabled) renderPlayer();
  }
  if(!$('host').classList.contains('hidden') && H){
    const left = remainSec(H);
    if(left != null){
      $('hPhase').textContent = left > 0 ? `${H.step}枚目　回答受付中　残り ${left}秒` : `${H.step}枚目　締め切り中…（最後の答えを受け取っています）`;
      const key = H.qid + ':' + H.step;
      if(left === 0 && autoKey !== key && remainMs(H) <= -CLOSE_GRACE_MS){
        guard(async () => {
          if(!H || H.phase !== 'open' || H.qid + ':' + H.step !== key || autoKey === key) return;
          autoKey = key;
          await freshAns(); await saveH({ phase: 'judging', draft: { step: H.step, ok: autoJudge() } });
        });
      }
    }
  }
  if(!$('monitor').classList.contains('hidden') && M){
    const left = remainSec(M), mt = $('mTimer');
    mt.classList.toggle('hidden', left == null);
    if(left != null){ mt.textContent = left; mt.classList.toggle('warn', left <= 5); mt.classList.toggle('zero', left === 0); }
    if(left === 0){ const st = $('mStat'); st.textContent = `${M.step}枚目　締め切り　判定中…`; st.style.background = 'var(--st-judge)'; }
  }
}, 250);
// 司会とモニターの画面が消えないようにする（スマホが眠ると0秒の自動締め切りが止まるため）
let wakeLock = null;
async function keepAwake(){
  if(!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  if($('host').classList.contains('hidden') && $('monitor').classList.contains('hidden')) return;
  try{ wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }catch(e){}
}
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') keepAwake(); });
document.addEventListener('click', () => keepAwake(), true);
$('mFs').onclick = () => { const d = document.documentElement; (d.requestFullscreen || d.webkitRequestFullscreen || (()=>{})).call(d); };


// =====================================================================
// 問題の準備（部屋を作る前に、問題リストを作っておく）
// 問題リストはもともとこの端末（localStorage）に保存しているので、
// 司会席の「問題リスト」「編集」「書き出し・読み込み」をそのまま準備画面に移して使う。
// =====================================================================
let prepMode = false;
const prepCards = [$('qList').closest('.card'), $('qEdit'), $('ioText').closest('.card')].map(node => {
  const mark = document.createComment('q-home'); node.before(mark); return { node, mark };
});
function placeQ(toPrep){
  prepMode = !!toPrep;
  $('qAdd').classList.toggle('hidden', !prepMode);   // 問題の追加は準備画面だけ（部屋の中では追加しない）
  prepCards.forEach(c => { if(toPrep) $('prepBox').appendChild(c.node); else c.mark.after(c.node); });
}
function renderPrepLine(){
  $('prepLine').textContent = Q.length ? `問題リスト：${Q.length}問（部屋を作るとそのまま使えます）` : 'まだ問題がありません。部屋を作る前に準備しておけます。';
}
async function openPrep(){
  history.replaceState(null, '', baseUrl() + '#prep=1');
  show('prep'); window.scrollTo(0, 0);
  $('prepMake').classList.add('hidden');
  if(!(await unlockPrep($('prepLock'), pw => bank && bank.linkWith(pw)))) return;   // パスワード（preplock.js）
  $('prepMake').classList.remove('hidden');
  placeQ(true); renderQList();
}
$('prepOpen').onclick = openPrep;
$('prepBack').onclick = () => goHome();
$('prepMake').onclick = () => { if(!$('qEdit').classList.contains('hidden') && !confirm('編集中の問題があります。保存せずに部屋を作りますか？')) return; $('qEdit').classList.add('hidden'); $('makeRoom').click(); };
// =====================================================================
// 起動
// =====================================================================
function route(){
  const { c, m, h } = readHash();
  if(validCode(c)){ if(m) startMonitor(c); else if(h) startHost(c); else startPlayer(c); }   // h=1 は司会として開く（持ち主の端末だけ）
  else if(readHash().prep) openPrep();
  else goHome();
}
window.addEventListener('hashchange', () => location.reload());
// =====================================================================
// クラウドに保存（bank.js）。準備画面のパスワードでつながる。別の端末・時間がたっても問題リストが消えないように
// =====================================================================
bank = setupBank({
  page: 'fc', box: $('bankBox'), db, fb: { ref, get, set, remove, onValue, tx: (r, fn) => runTransaction(r, fn, { applyLocally: false }) }, signedIn: !!UID, verify: checkPrepPw,
  getQ: () => Q,
  setQ(arr){ Q = arr; saveLocalQ(); if(curQ) curQ = Q.find(q => q.id === curQ.id) || curQ; renderQList(); renderPrepLine(); },
  toCloud: q => ({ ...q, img: '' }),   // 写真は mediaOf で別に送る
  fromCloud: q => q.sample ? { ...q, img: sampleImg(q.sample) } : q,
  mediaOf: q => !q.sample && isImg(q.img) ? q.img : '',
  withMedia: (q, data) => isImg(data) ? { ...q, img: data } : q,
  isSample: q => !!q.sample,
  keyOf: q => q.sample ? 's:' + q.sample : nz(q.title) + '|' + String(q.img || '').length + String(q.img || '').slice(-40),
  isEditing: () => !$('qEdit').classList.contains('hidden')
});
route();

// テストから使う
window.__ly = { nz, isCorrect, ptsFor, ranking, orderOf, isImg };
