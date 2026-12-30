// index.html のスクリプト（Content-Security-Policy でインラインのスクリプトを禁止しているため、別ファイルにしている）
// ===== ここにFirebaseの設定を直接書いておくこともできます（書けば初期設定画面は出ません） =====
const FIXED_CONFIG = {
  apiKey: "AIzaSyA7zWSUXVUM6i7wN5-tOZ35gZhpzPSl1m0",
  authDomain: "quiz-buzzer-f03e5.firebaseapp.com",
  databaseURL: "https://quiz-buzzer-f03e5-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "quiz-buzzer-f03e5",
  storageBucket: "quiz-buzzer-f03e5.firebasestorage.app",
  messagingSenderId: "599480271134",
  appId: "1:599480271134:web:91a61110697210067b090f"
};
// ==========================================================================================

import { initializeApp } from "./vendor/firebase-app.js";
import { getAuth, signInAnonymously } from "./vendor/firebase-auth.js";
import { getDatabase, ref, set, get, update, onValue, onDisconnect, remove, serverTimestamp, runTransaction }
  from "./vendor/firebase-database.js";
import { unlockPrep, checkPrepPw } from "./preplock.js?v=20261228f";
import { setupBank } from "./bank.js?v=20261228f";
import { normTags, tagsOf, tagBar } from "./tags.js?v=20261228f";

const COLORS = ['var(--t0)','var(--t1)','var(--t2)','var(--t3)','var(--t4)','var(--t5)','var(--t6)','var(--t7)','var(--t8)','var(--t9)'];
const SOLO_MAX = 10;   // 個人戦の最大人数（色の数）
const SETTLE_MS = 600;   // 最初に押されてから回答者を確定するまでの待ち時間（遅れて届く「実はもっと早い押し」を待つ）
const $ = id => document.getElementById(id);
const LS = {
  get(k,d){ try{ const v=localStorage.getItem('hy.'+k); return v==null?d:JSON.parse(v);}catch(e){return d;} },
  set(k,v){ try{ localStorage.setItem('hy.'+k, JSON.stringify(v)); return true; }catch(e){ return false; } },
  del(k){ try{ localStorage.removeItem('hy.'+k); }catch(e){} }
};
const arr = x => Array.isArray(x) ? x : (x && typeof x==='object' ? Object.keys(x).sort((a,b)=>a-b).map(k=>x[k]) : []);
function norm(st){ if(!st || typeof st!=='object') return null; st.teams=arr(st.teams); st.order=arr(st.order); st.locked=arr(st.locked); st.judged=st.judged||{}; st.solo=(st.solo && typeof st.solo==='object') ? st.solo : {}; if(!st.teams.length && st.mode!=='solo') return null; return st; }
const show = id => { ['setup','home','prep','join','player','host','monitor'].forEach(s => $(s).classList.toggle('hidden', s!==id)); if(typeof keepAwake==='function') keepAwake(); };

// ---------- 設定の読み込み ----------
function parseConfig(text){
  const out = {}; const re = /(\w+)\s*:\s*["']([^"']+)["']/g; let m;
  while((m = re.exec(text))) out[m[1]] = m[2];
  return out;
}
const b64e = s => btoa(unescape(encodeURIComponent(s))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const b64d = s => decodeURIComponent(escape(atob(s.replace(/-/g,'+').replace(/_/g,'/'))));
function readHash(){
  const h = new URLSearchParams(location.hash.slice(1));
  return { c: (h.get('c')||'').toUpperCase(), k: h.get('k'), m: h.get('m')==='1', p: h.get('p')==='1', prep: h.get('prep')==='1' };
}
let CONFIG = FIXED_CONFIG;
{
  const { k } = readHash();
  if(!CONFIG && k){ try{ const c = JSON.parse(b64d(k)); if(c.databaseURL){ CONFIG = c; LS.set('cfg', c); } }catch(e){} }
  if(!CONFIG) CONFIG = LS.get('cfg', null);
}

// ---------- 効果音 ----------
let actx=null, soundOn = LS.get('sound', true);
function audio(){ try{ if(!actx) actx = new (window.AudioContext||window.webkitAudioContext)(); if(actx.state==='suspended') actx.resume(); }catch(e){} return actx; }
function tone(f, st, du, type='square', vol=.18){ const a=audio(); if(!a) return;
  const o=a.createOscillator(), g=a.createGain(); o.type=type; o.frequency.value=f;
  g.gain.setValueAtTime(vol, a.currentTime+st); g.gain.exponentialRampToValueAtTime(.001, a.currentTime+st+du);
  o.connect(g).connect(a.destination); o.start(a.currentTime+st); o.stop(a.currentTime+st+du+.02); }
// クイズ番組風の効果音を、その場で作る（音源ファイルは使わない）
let master=null, verb=null;
function bus(a){ // 音が重なっても割れないよう、まとめて軽く圧縮してから出す
  if(master) return master;
  const c=a.createDynamicsCompressor(); c.threshold.value=-10; c.knee.value=6; c.ratio.value=4; c.attack.value=.003; c.release.value=.15;
  c.connect(a.destination); return master=c; }
function reverb(a){ if(verb) return verb; // ごく短い残響（スタジオの響き程度）
  const len=Math.floor(a.sampleRate*.6), ir=a.createBuffer(2,len,a.sampleRate);
  for(let c=0;c<2;c++){ const d=ir.getChannelData(c); for(let i=0;i<len;i++) d[i]=(Math.random()*2-1)*Math.pow(1-i/len,4); }
  const cv=a.createConvolver(); cv.buffer=ir; const g=a.createGain(); g.gain.value=.12; cv.connect(g).connect(bus(a));
  return verb=cv; }
// 正解のチャイム1音（電子音：矩形波の和音。根音＋長3度＋5度を、少しずらした2本ずつで重ねる。
// 前より1オクターブ高い。低い音は足さない。余韻は du 秒）
function chime(f, st, du, vol=.2){ const a=audio(); if(!a) return;
  const t=a.currentTime+st, out=a.createGain(); out.gain.value=vol;
  out.connect(bus(a)); out.connect(reverb(a));
  const lp=a.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=9000; lp.connect(out); // 耳に痛い高すぎる成分だけ切る
  [[1,1],[1.2599,.6],[1.4983,.55]].forEach(([r,v]) => [-4, 4].forEach(cents => {
    const o=a.createOscillator(), g=a.createGain(); o.type='square'; o.frequency.value=f*r*Math.pow(2, cents/1200);
    g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(v*.5,t+.003); g.gain.exponentialRampToValueAtTime(.0001,t+du);
    o.connect(g).connect(lp); o.start(t); o.stop(t+du+.05); }));
}
// 不正解のブザー1回（低い音を2つ少しずらして重ね、ビリビリした濁りを出す。鳴っている間は音量一定）
function buzzer(st, du, vol=.26){ const a=audio(); if(!a) return;
  const t=a.currentTime+st, out=a.createGain();
  out.gain.setValueAtTime(0.0001,t); out.gain.exponentialRampToValueAtTime(vol,t+.008);
  out.gain.setValueAtTime(vol,t+du-.03); out.gain.exponentialRampToValueAtTime(.0001,t+du);
  const lp=a.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=2200; lp.Q.value=.7;
  lp.connect(out).connect(bus(a));
  [['square',147,.55],['square',156,.45],['sawtooth',73.5,.35]].forEach(([type,f,v])=>{
    const o=a.createOscillator(), g=a.createGain(); o.type=type; o.frequency.value=f; g.gain.value=v;
    o.connect(g).connect(lp); o.start(t); o.stop(t+du+.02); });
}
const sfx = {
  buzz(){ if(soundOn){ tone(1046,0,.14); tone(1318,.12,.35); } },
  press(){ tone(880,0,.12,'triangle',.22); },
  ok(){ if(soundOn){ // ピンポンピンポーン（高い和音→3度下の和音を2回。最後の「ポーン」は長く伸ばす）
    chime(2637,0,.26); chime(2093,.13,.28); chime(2637,.28,.26); chime(2093,.41,1.3,.22); } },
  ng(){ if(soundOn){ // ブッブー（短いブザーのあと、長いブザー）
    buzzer(0,.14); buzzer(.22,.75); } },
  open(){ if(soundOn) tone(660,0,.1,'sine',.18); }
};

// ---------- 初期設定画面 ----------
$('cfgSave').onclick = () => {
  const c = parseConfig($('cfgInput').value);
  if(!c.apiKey || !c.databaseURL){
    $('cfgErr').textContent = c.apiKey ? 'databaseURL が見つかりません。Realtime Database を作成してから設定をコピーし直してください。' : '設定が読み取れませんでした。firebaseConfig の { } の中身ごと貼り付けてください。';
    return;
  }
  LS.set('cfg', c); location.reload();
};
if(FIXED_CONFIG) $("resetCfg").parentElement.classList.add("hidden");
$('resetCfg').onclick = e => { e.preventDefault(); LS.del('cfg'); location.hash=''; location.reload(); };

if(!CONFIG){ show('setup'); }
else boot();

async function boot(){
const app = initializeApp(CONFIG);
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
const roomDb = code => 'rooms/' + code;
function myRooms(){
  const v = LS.get('myRooms', null); if(v && typeof v === 'object') return v;
  const o = {}; Object.keys(localStorage).forEach(k => { if(k.startsWith('hy.host.')) o[k.slice(8)] = Date.now(); }); const lh = LS.get('lastHostRoom', null); if(lh) o[lh] = Date.now(); LS.set('myRooms', o); return o;
}
function touchRoom(code){ const o = myRooms(); o[code] = Date.now(); LS.set('myRooms', o); }
function forgetRoom(code){ const o = myRooms(); delete o[code]; LS.set('myRooms', o); LS.del('host.' + code); if(LS.get('lastHostRoom', null) === code) LS.del('lastHostRoom'); }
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
  ['jDot','pDot','hDot'].forEach(id => $(id).classList.toggle('on', connected)); monConnected = connected;
  $('jConn').textContent = connected ? '接続しました' : '接続中…';
});

const newPid = () => Math.random().toString(36).slice(2,10);
// テスト用（#p=1）のタブは、タブごとに別人として扱う
const myId = readHash().p
  ? ((()=>{ try{ let v=sessionStorage.getItem('hy.tpid'); if(!v){ v='t'+newPid(); sessionStorage.setItem('hy.tpid', v); } return v; }catch(e){ return 't'+newPid(); } })())
  : (LS.get('pid', null) || (()=>{ const id = newPid(); LS.set('pid', id); return id; })());
const joinLink = code => {
  const base = location.href.split('#')[0];
  return base + '#c=' + code + (FIXED_CONFIG ? '' : '&k=' + b64e(JSON.stringify({
    apiKey:CONFIG.apiKey, authDomain:CONFIG.authDomain, databaseURL:CONFIG.databaseURL, projectId:CONFIG.projectId, appId:CONFIG.appId })));
};

let room = '', isHost = false, monConnected = false;
// 問題文の表示文字数／音の再生位置（司会とモニターで同じ計算）
function revealElapsed(rv){ if(!rv) return 0; const now = (rv.paused!=null) ? rv.paused : serverNow(); return Math.max(0, now - rv.start); }
// ----- 押しが届いた瞬間に、その画面で文字を止める（司会の端末が回答者を決めるのを待たない） -----
// モニターと回答者のスマホは、押しの記録（buzz）を自分でも見て、いちばん早い押しの時刻で文字送りを止めて表示する。
// 押した本人のスマホは押した瞬間に止める。司会が止めた位置（state.rv.paused）が届いたら、そちらに合わせる。
const LB = { round: null, buzz: {}, mine: null, unsub: null, onChange: null };
function watchBuzz(round){
  if(LB.round === round) return;
  if(LB.unsub){ LB.unsub(); LB.unsub = null; }
  LB.round = round; LB.buzz = {}; LB.mine = null;
  if(round == null || !room) return;
  LB.unsub = onValue(ref(db,'rooms/'+room+'/buzz/'+round), s => { LB.buzz = s.val() || {}; if(LB.onChange) LB.onChange(); }, () => {});
}
function effRv(st){
  const rv = st && st.rv;
  if(!rv || rv.full || rv.paused != null || st.phase !== 'open' || LB.round !== st.round) return rv;
  const from = rv.resumed || rv.start, locked = Array.isArray(st.locked) ? st.locked : [], nT = Number(st.nTeams) || 99;
  let t = Infinity;
  const list = Object.values(LB.buzz || {}); if(LB.mine) list.push(LB.mine);
  for(const b of list){
    if(!b || typeof b !== 'object') continue;
    const team = Number(b.team); if(!(team >= 0 && team < nT) || locked.includes(team)) continue;
    const pt = pressTime(b); if(typeof pt !== 'number' || pt < from - 50) continue;
    if(pt < t) t = pt;
  }
  return t === Infinity ? rv : { ...rv, paused: Math.max(rv.start, t) };
}
function revealCount(rv, text, speed){ const L=[...(text||'')].length; if(!rv || rv.full) return L; return Math.min(L, Math.floor(revealElapsed(rv) * (speed||8) / 1000)); }

// ---------- 時計あわせ（サーバー時刻との差を測る） ----------
let offset = 0, rtt = null, synced = false;
let syncP = null;   // 時計あわせを同時に2つ走らせない
function syncClock(){
  if(!syncP) syncP = syncClockOnce().finally(() => { syncP = null; });
  return syncP;
}
// 画面が消えて戻ったとき・通信が戻ったときは、すぐ時計を合わせ直す
function resyncOnWake(fn){
  document.addEventListener('visibilitychange', () => { if(document.visibilityState==='visible') fn(); });
  window.addEventListener('online', () => fn());
}
async function syncClockOnce(){
  const r = ref(db, 'rooms/'+room+'/sync/'+(UID ? UID+'_'+myId : myId));
  let best = null;
  for(let i=0;i<5;i++){
    try{
      const t0 = Date.now();
      await set(r, serverTimestamp());
      const t1 = Date.now();
      const snap = await get(r);
      const s = snap.val();
      if(typeof s === 'number'){
        const sample = { rtt: t1 - t0, off: s - (t0 + t1)/2 };
        if(!best || sample.rtt < best.rtt) best = sample;
      }
    }catch(e){}
    await new Promise(res=>setTimeout(res, 120));
  }
  if(best){ offset = best.off; rtt = best.rtt; synced = true; }
  remove(r).catch(()=>{});
  return best;
}
const serverNow = () => Date.now() + offset;

// 部屋を作る（mode：'solo'＝個人戦／'team'＝チーム戦）
function makeRoom(mode){
  const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c='';
  for(let i=0;i<4;i++) c += chars[Math.floor(Math.random()*chars.length)];
  LS.set('host.'+c, true); LS.set('lastHostRoom', c); touchRoom(c);
  LS.set('newMode', { room:c, mode: mode==='solo' ? 'solo' : 'team' });
  if(prepList().length) LS.set('prepFor', c); else LS.del('prepFor');   // 準備した問題を、この部屋に最初から入れる
  location.hash = 'c='+c; location.reload();
}
$('makeSolo').onclick = () => makeRoom('solo');
$('makeTeam').onclick = () => makeRoom('team');
$('joinCode').onclick = () => {
  const c = $('codeInput').value.trim().toUpperCase(); if(!/^[A-Z0-9]{4}$/.test(c)) return;
  location.hash = 'c='+c; location.reload();
};

// =========================================================
// 回答者
// =========================================================
let S = null;            // 部屋の状態（司会が書く）
let stLoaded = false;    // 部屋の状態を一度でも読めたか（読む前にチームのボタンが一瞬出ないように）
const TEST_TAB = readHash().p;
const loadMe = () => { if(TEST_TAB){ try{ return JSON.parse(sessionStorage.getItem('hy.tme')) || {team:null,name:''}; }catch(e){ return {team:null,name:''}; } } return LS.get('me', { team:null, name:'' }); };
const saveMe = m => { if(TEST_TAB){ try{ sessionStorage.setItem('hy.tme', JSON.stringify(m)); }catch(e){} } else LS.set('me', m); };
let me = loadMe();
let myPressRound = null;
let pImg = null, pImgOk = true;   // いまの問題の画像 {id,url}、画像を読めるか

// ----- 回答者のスマホに出す問題文（モニターと同じ速さで1文字ずつ。押されたらモニターと同じところで止まる）-----
function renderPQ(){
  const box = $('pQ'); if(!box || $('player').classList.contains('hidden')) return;
  const q = S && S.pq && S.pq.id ? S.pq : null;
  $('player').classList.toggle('hasQ', !!q);
  box.classList.toggle('hidden', !q);
  if(!q){ if(box.dataset.k!=='none'){ box.dataset.k='none'; $('pQText').textContent=''; $('pQImg').innerHTML=''; } return; }
  const rv = effRv(S);
  const chars = [...(q.text||'')], n = revealCount(rv, q.text, S.speed);
  const paused = !!(rv && rv.paused!=null);
  const imgKey = q.type==='image' ? (pImg && pImg.id===q.id ? 'img' : (pImgOk ? 'wait' : 'no')) : '';
  const k = q.id+':'+n+':'+paused+':'+imgKey+':'+(S.round||0);
  if(box.dataset.k===k) return;
  box.dataset.k = k;
  $('pQNo').textContent = '第'+((Number(S.qi)||0)+1)+'問' + (q.type==='image' ? '　🖼 画像' : q.type==='audio' ? '　🎵 音' : '');
  const t = $('pQText'); t.textContent = chars.slice(0,n).join('');
  if(n < chars.length && !paused){ const c=document.createElement('span'); c.className='caret'; t.appendChild(c); }
  t.classList.toggle('hidden', !chars.length);
  t.scrollTop = t.scrollHeight;
  const im = $('pQImg');
  if(q.type==='image'){
    if(imgKey==='img'){ const cur = im.querySelector('img'); if(!cur || cur.dataset.id!==q.id){ im.innerHTML=''; const e=document.createElement('img'); e.src=pImg.url; e.alt='問題の画像'; e.dataset.id=q.id; im.appendChild(e); } }
    else { im.innerHTML=''; const m=document.createElement('div'); m.className='pQNote'; m.textContent = imgKey==='wait' ? '画像を読み込み中…' : '画像はモニターを見てください'; im.appendChild(m); }
  } else if(q.type==='audio'){ im.innerHTML=''; const m=document.createElement('div'); m.className='pQNote'; m.textContent='会場に流れる音を聞いてください'; im.appendChild(m); }
  else im.innerHTML='';
}

// 個人戦では、司会が参加した順に一人ずつ番号（色）を割り当てる（state.solo = {参加者id: 番号}）
const isSolo = () => !!(S && S.mode==='solo');
function myTeam(){
  if(!isSolo()) return me.team;
  const v = S.solo[myId]; return (v==null || isNaN(Number(v))) ? null : Number(v);
}
function teamsShown(){
  if(S && Array.isArray(S.teams)) return S.teams.slice(0, S.nTeams||4);
  return [{name:'チーム1'},{name:'チーム2'},{name:'チーム3'},{name:'チーム4'}];
}
function startJoin(){
  show('join'); $('jCode').textContent = '部屋 '+room;
  $('nameInput').value = me.name||'';
  LB.onChange = renderPQ;
  let autoTried = false;
  onValue(ref(db,'rooms/'+room+'/state'), s => {
    S = norm(s.val()); stLoaded = true; watchBuzz(S ? S.round : null);
    // ページが開き直された（スマホが裏で閉じた等）ときは、前に参加した部屋なら名前とチームのまま自動で戻る
    if(!autoTried && S){ autoTried = true;
      if(me.room===room && me.name && (isSolo() || (me.team!=null && me.team < (S.nTeams||4)))){ writeMe(); show('player'); }
    }
    renderPicks(); renderPlayer();
  });
  // 通信が切れてつながり直したら、参加者の印を書き直す（切れると自動で消えるため）
  onValue(ref(db,'.info/connected'), s => { if(s.val() && stLoaded && !$('player').classList.contains('hidden')) writeMe(); });
  // いまの問題の画像（Firebase のルールを貼る前は読めないので、そのときは「モニターを見てください」と出す）
  onValue(ref(db,'rooms/'+room+'/pqm'), s => { const v = s.val(); pImg = v && typeof v.url==='string' && /^data:image\/(jpeg|png|gif|webp);base64,/.test(v.url) ? { id: String(v.id||''), url: v.url } : null; pImgOk = true; renderPQ(); },
    () => { pImg = null; pImgOk = false; renderPQ(); });
  setInterval(renderPQ, 100);
  renderPicks(); validateJoin();
  const resync = () => syncClock().then(b => { if(b && !$('player').classList.contains('hidden')) writeMe(); renderPlayer(); });
  resync();
  setInterval(resync, 60000);
  resyncOnWake(resync);
}
function renderPicks(){
  const solo = isSolo();
  $('teamPicks').classList.toggle('hidden', solo || !stLoaded); $('jTeamLabel').classList.toggle('hidden', solo || !stLoaded);
  $('jSoloNote').classList.toggle('hidden', !solo);
  validateJoin();
  const box=$('teamPicks'); box.innerHTML=''; if(solo || !stLoaded) return;
  teamsShown().forEach((t,i)=>{
    const b=document.createElement('button'); b.className='teamPick'+(me.team===i?' sel':''); b.style.background=COLORS[i];
    b.textContent=t.name; b.onclick=()=>{ me.team=i; renderPicks(); validateJoin(); }; box.appendChild(b);
  });
}
function validateJoin(){ $('joinBtn').disabled = !(stLoaded && (isSolo() || me.team!=null) && $('nameInput').value.trim()); }
$('nameInput').addEventListener('input', validateJoin);
function writeMe(){
  const r = ref(db,'rooms/'+room+'/players/'+myId);
  set(r, { team: isSolo() ? null : me.team, name: me.name, uid: UID, rtt: rtt, at: serverTimestamp() }).catch(()=>{});
  onDisconnect(r).remove();
}
$('joinBtn').onclick = () => {
  me.name = $('nameInput').value.trim().slice(0,12); me.room = room; saveMe(me); audio();
  writeMe(); show('player'); renderPlayer(); renderPQ();
};
$('pChange').onclick = () => { remove(ref(db,'rooms/'+room+'/players/'+myId)).catch(()=>{}); me.room = ''; saveMe(me); show('join'); renderPicks(); };

function renderPlayer(){
  const solo = isSolo();
  // チーム戦に切り替わったのにチームを選んでいない人は、チームを選ぶ画面に戻す
  if(S && !solo && me.team==null && !$('player').classList.contains('hidden')){ show('join'); renderPicks(); return; }
  const mt = myTeam();
  $('player').classList.toggle('solo', solo);
  const t = teamsShown()[mt] || {name: solo ? '個人戦' : 'チーム'};
  $('pBadge').textContent = solo ? (mt!=null ? '個人戦 '+(mt+1)+'番' : '個人戦') : t.name; $('pBadge').style.background = COLORS[mt]||'#888';
  $('pName').textContent = me.name;
  $('pSync').textContent = synced ? ('時計あわせ済み（通信 '+(rtt/1000).toFixed(2)+'秒）') : '時計あわせ中…';
  const btn=$('bigBtn'); btn.style.background = COLORS[mt]||'#888'; btn.classList.remove('first');
  const sc=$('pScores'); sc.innerHTML='';
  if(S && S.teams) S.teams.slice(0,S.nTeams).forEach((tm,i)=>{ const c=document.createElement('span'); c.className='chip'+(i===mt?' me':''); c.style.background=COLORS[i]; const cn=document.createElement('span'); cn.textContent=tm.name; const cb=document.createElement('b'); cb.textContent=tm.score; c.append(cn,cb); sc.appendChild(c); });

  let msg='司会の合図を待っています', can=false, label='押す！';
  if(!S){ msg='司会が部屋を開くのを待っています'; }
  else {
    const order = S.order||[]; const locked = S.locked||[];
    const rank = order.findIndex(o=>o.pid===myId);
    const ans = S.answerer ? order.find(o=>o.pid===S.answerer) : null;
    const teamIn = mt!=null && order.some(o=>o.team===mt);
    if(solo && mt==null){ msg = Object.keys(S.solo).length >= SOLO_MAX ? '満員です（個人戦は'+SOLO_MAX+'人まで）' : '司会が番号を割り当てています…'; label='待機'; }
    else if(S.phase==='idle'){ msg='司会の合図を待っています'; label='待機'; }
    else if(S.phase==='closed'){ msg = S.result!=null ? ((S.teams[S.result]?.name||'')+' 正解！') : 'この問題は締め切りました'; label='—'; }
    else if(locked.includes(mt)){ msg='お手つき。この問題はもう押せません'; label='×'; }
    else if(ans && ans.pid===myId){ msg='あなたが回答者です！答えてください'; btn.classList.add('first'); label='回答！'; }
    else if(ans && ans.team===mt){ msg='チームの '+ans.name+' さんが回答中'; label='回答中'; }
    else if(myPressRound===S.round || teamIn){
      if(rank>=0) msg = (rank+1)+'番目に押しました' + (rank>0 && order[rank].dt!=null ? '（+'+(order[rank].dt/1000).toFixed(2)+'秒）' : '');
      else msg = teamIn ? 'チームの仲間が先に押しました' : '押しました！ 判定中…';
      label='押した';
    }
    else if(S.phase==='open'){
      can = true;
      msg = ans ? ((S.teams[ans.team]?.name||'')+' が回答中（押すと順番待ち）') : '今だ！ 押して！';
    }
  }
  btn.disabled = !can; btn.textContent = label; $('pMsg').textContent = msg;
  renderPOrd();
}
// 読み上げで出題するときは、スマホに「押した順」を出す（問題文は出さない）
function renderPOrd(){
  const box = $('pOrd'), list = $('pOrdList');
  const on = !!(S && S.qmode==='voice' && S.phase!=='idle');
  box.classList.toggle('hidden', !on);
  if(!on){ list.innerHTML=''; return; }
  const order = S.order || [], judged = S.judged || {}, tms = teamsShown();
  list.innerHTML = '';
  if(!order.length){ const li=document.createElement('li'); li.textContent = S.phase==='open' ? 'まだ誰も押していません' : '押した人はいません'; list.appendChild(li); return; }
  order.forEach((o,i) => {
    const li = document.createElement('li');
    li.className = (o.pid===S.answerer ? 'ans ' : '') + (judged[o.pid]==='ng' ? 'ng ' : '') + (o.pid===myId ? 'me' : '');
    const no=document.createElement('span'); no.className='no'; no.textContent=i+1;
    const tm=document.createElement('span'); tm.className='tm'; tm.style.background=COLORS[o.team]||'#888';
    const nm=document.createElement('span'); nm.className='nm';
    const tn = (tms[o.team]||{}).name || '';
    nm.textContent = isSolo() ? (o.name||tn) : (tn + (o.name ? '　'+o.name : ''));
    const dt=document.createElement('span'); dt.className='dt'; dt.textContent = i>0 && typeof o.dt==='number' ? '+'+(o.dt/1000).toFixed(2)+'秒' : '';
    if(o.pid===S.answerer) dt.textContent = '回答中';
    else if(judged[o.pid]==='ng') dt.textContent = '×';
    li.append(no,tm,nm,dt); list.appendChild(li);
  });
}
$('bigBtn').addEventListener('pointerdown', e => {
  const tPress = Date.now();             // 押した瞬間を最初に記録
  e.preventDefault();
  if($('bigBtn').disabled || !S || myTeam()==null) return;
  myPressRound = S.round;
  if(LB.round === S.round) LB.mine = { t: tPress + offset, team: myTeam(), synced: true };   // 自分の画面は押した瞬間に文字を止める
  set(ref(db,'rooms/'+room+'/buzz/'+S.round+'/'+myId), {
    t: tPress + offset, srv: serverTimestamp(), team: myTeam(), name: me.name, uid: UID, synced
  }).catch(()=>{});
  renderPQ();
  sfx.press(); try{ navigator.vibrate && navigator.vibrate(60); }catch(err){}
  renderPlayer();
});

// =========================================================
// 司会
// =========================================================
let H = null;                 // 司会のもつ状態
let buzzes = {};              // 今の問題の押し記録 {pid: {t,srv,team,name}}
let settleTimer = null, buzzUnsub = null;
let Q = [];                   // 問題リスト [{id,type,text,answer,hasMedia}]
let monitorsOn = 0;           // モニター画面が開いている数（開いていれば効果音はモニター側で鳴らす）
const hs = name => { if(!monitorsOn) sfx[name](); };
let MKEY = '';                // モニター用の合言葉（モニター用リンクにだけ入る。これがないと問題と答えは読めない）
const monLink = code => location.href.split('#')[0] + '#c=' + code + '&m=1' + (MKEY ? '&mk=' + MKEY : '');
const stateRef = () => ref(db,'rooms/'+room+'/state');

async function startHost(){
  if(!(await ensureOwner('rooms/'+room))){ forgetRoom(room); location.hash = ''; location.reload(); return; }
  touchRoom(room);
  if(UID){ try{
    const ks = await get(ref(db,'rooms/'+room+'/secret/mkey')); MKEY = ks.val() || '';
    if(!MKEY){ MKEY = newPid() + newPid(); await set(ref(db,'rooms/'+room+'/secret/mkey'), MKEY); }
  }catch(e){ MKEY = ''; } }
  // 準備した問題は裏で入れる（通信が遅くても司会画面をすぐ出す）。入れ終わってから印を消すので、途中で開き直しても入る
  if(LS.get('prepFor', null) === room){ addPrepToRoom().then(n => { if(n) LS.del('prepFor'); }); }
  $('host').inert = true;   // 部屋の状態を読み終わるまでは押せない（開き直した直後に「待機中」に見えて押し間違えないように）
  show('host'); audio();
  $('hCode').textContent = room; $('hCodeBig').textContent = room;
  const link = joinLink(room); $('hLink').textContent = link;
  try{ new QRCode($('qr'), { text: link, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.L }); }catch(e){ $('qr').textContent='QRコードを表示できませんでした'; }
  $('hCopy').onclick = async () => { try{ await navigator.clipboard.writeText(link); $('hCopy').textContent='コピーしました'; }catch(e){ $('hCopy').textContent='コピーできませんでした'; } setTimeout(()=>$('hCopy').textContent='リンクをコピー',2000); };

  const snap = await get(stateRef()).catch(()=>null);
  const nm = LS.get('newMode', null);
  const startSolo = !!(nm && nm.room===room && nm.mode==='solo');   // ホームの「個人戦で作る」から来た新しい部屋
  H = (snap && norm(snap.val())) || (startSolo ? {
    round:0, phase:'idle', nTeams:0, mode:'solo', solo:{}, teams:[],
    order:[], locked:[], answerer:null, judged:{}, result:null
  } : {
    round:0, phase:'idle', nTeams:4, mode:'team', solo:{},
    teams:[{name:'チーム1',score:0},{name:'チーム2',score:0},{name:'チーム3',score:0},{name:'チーム4',score:0}],
    order:[], locked:[], answerer:null, judged:{}, result:null
  });
  if(nm && nm.room===room) LS.del('newMode');
  H.order = H.order||[]; H.locked = H.locked||[]; H.judged = H.judged||{}; H.solo = H.solo||{}; if(H.mode!=='solo') H.mode='team';
  if(H.qi==null) H.qi = -1; if(H.speed==null) H.speed = 8; if(H.autoAns==null) H.autoAns = true;
  $('host').classList.remove('loading'); $('host').inert = false;
  if(H.rv===undefined) H.rv = null; if(H.showAns==null) H.showAns = false; if(H.qmode!=='voice' && H.qmode!=='text') H.qmode = 'text';
  syncClock(); setInterval(syncClock, 60000); resyncOnWake(syncClock);
  onValue(ref(db,'rooms/'+room+'/qs'), s => { Q = arr(s.val()); qLoaded = true; renderQList(); renderCur(); if(H && !samePq(H.pq, pubQ())) save(); else if(H) syncPqm(); });
  onValue(ref(db,'rooms/'+room+'/monitors'), s => { monitorsOn = Object.keys(s.val()||{}).length; renderMonState(); });
  const ml = monLink(room); $('hMonLink').textContent = ml;
  $('tMon').href = ml; $('tPlayer').href = location.href.split('#')[0] + '#c=' + room + '&p=1';
  $('hMonCopy').onclick = async () => { try{ await navigator.clipboard.writeText(ml); $('hMonCopy').textContent='コピーしました'; }catch(e){ $('hMonCopy').textContent='コピーできませんでした'; } setTimeout(()=>$('hMonCopy').textContent='モニター用リンクをコピー',2000); };
  setInterval(renderCur, 150);
  listenBuzz();
  onValue(ref(db,'rooms/'+room+'/players'), s => { lastPlayers = s.val()||{}; if(H.mode==='solo') assignSolo(lastPlayers); renderPlayers(lastPlayers); });
  // 古い押し記録を片付け（前の問題）
  renderHost(); save();
}
// 回答者のスマホに出す「いまの問題」（問題文と種類だけ。答えは入れない）。部屋の状態 state に入れるので誰でも読める
function pubQ(){
  const q = H && H.qi>=0 ? Q[H.qi] : null;
  if(!q || H.qmode==='voice') return null;   // 読み上げのときは、スマホに問題文を出さない
  return { id: String(q.id||''), type: q.type==='image'||q.type==='audio' ? q.type : 'text', text: String(q.text||'').slice(0,400) };
}
// 画像の問題は、その画像だけを pqm（いまの問題の画像）に写す。問題リストと他の画像は合言葉がないと読めないまま
let pqmFor;   // pqm に今入っている問題のid（'' ＝空）
async function syncPqm(){
  const q = H && H.qi>=0 ? Q[H.qi] : null;
  const want = q && q.type==='image' && q.hasMedia && H.qmode!=='voice' ? String(q.id) : '';
  if(want === pqmFor) return;
  pqmFor = want;
  const r = ref(db,'rooms/'+room+'/pqm');
  if(!want){ remove(r).catch(()=>{}); return; }
  try{
    const m = await get(ref(db,'rooms/'+room+'/media/'+want));
    if(pqmFor !== want) return;   // 待っている間に次の問題へ進んだ
    if(m.exists()) await set(r, { id: want, url: m.val() }); else await remove(r);
  }catch(e){ if(pqmFor === want) pqmFor = undefined; }
}
const samePq = (a,b) => JSON.stringify(a||null) === JSON.stringify(b||null);
let qLoaded = false;   // 問題リストを読み終えるまでは「いまの問題」を書き換えない（司会画面を開き直したとき、回答者の問題文が一瞬消えないように）
function save(){ if(qLoaded) H.pq = pubQ(); set(stateRef(), H).catch(()=>{}); if(qLoaded) syncPqm(); }

function listenBuzz(){
  if(buzzUnsub) buzzUnsub();
  buzzes = {};
  buzzUnsub = onValue(ref(db,'rooms/'+room+'/buzz/'+H.round), s => {
    buzzes = s.val()||{};
    onBuzzChange();
  });
}
function pressTime(b){
  // 時計あわせが済んでいない／大きくずれている場合はサーバー到着時刻を使う
  if(typeof b.t!=='number') return b.srv;
  if(typeof b.srv==='number' && (Math.abs(b.t - b.srv) > 3000 || !b.synced)) return b.srv;
  return b.t;
}
function computeOrder(){
  const list = Object.entries(buzzes).map(([pid,b])=>({ pid, team:Number(b.team), name:String(b.name||'').slice(0,12), t:pressTime(b) }))
    .filter(x => x.team>=0 && x.team<H.nTeams && typeof x.t==='number')
    .sort((a,b)=>a.t-b.t);
  const seen = new Set(), out=[];
  for(const x of list){ if(seen.has(x.team)) continue; seen.add(x.team); out.push(x); } // チームごとに最初の1人
  const t0 = out.length ? out[0].t : 0;
  return out.map(x=>({ pid:x.pid, team:x.team, name:x.name, t:x.t, dt: x.t - t0 }));
}
function nextAnswerer(){
  return (H.order.find(o => !H.judged[o.pid] && !H.locked.includes(o.team)) || {}).pid || null;
}
function pauseOnBuzz(){
  if(!H.rv || H.rv.paused!=null) return;
  const from = H.rv.resumed || H.rv.start;
  const ts = H.order.filter(o => !H.judged[o.pid] && !H.locked.includes(o.team) && typeof o.t==='number' && o.t >= from - 50).map(o=>o.t);
  if(ts.length) H.rv.paused = Math.max(H.rv.start, Math.min(...ts));
}
function onBuzzChange(){
  if(H.phase!=='open') return;
  H.order = computeOrder();
  // 回答者が決まった後でも、○×を付ける前に「実はもっと早い押し」が遅れて届いたら、その人に回答者を差し替える
  if(H.answerer){
    const cur = H.order.find(o => o.pid===H.answerer), nx = nextAnswerer(), cand = H.order.find(o => o.pid===nx);
    if(cand && cur && cand.pid!==cur.pid && cand.t < cur.t){
      H.answerer = cand.pid;
      if(H.rv && H.rv.paused!=null && !H.rv.resumed){ H.rv.paused = null; }
      hs('buzz');
    }
  }
  pauseOnBuzz();
  if(!H.answerer && H.order.length && !settleTimer){
    // 最初の押しが届いてから少し待って、遅れて届いた「もっと早い押し」も含めて確定
    settleTimer = setTimeout(() => {
      settleTimer = null;
      H.order = computeOrder();
      if(H.rv && H.rv.paused!=null && !H.rv.resumed){ H.rv.paused = null; pauseOnBuzz(); } // もっと早い押しが届いていたら、その時刻で止め直す
      H.answerer = nextAnswerer();
      if(H.answerer) hs('buzz');
      renderHost(); save();
    }, SETTLE_MS);
  }
  renderHost(); save();
}
// ----- 個人戦：参加した順に番号（色）を割り当てる -----
let lastPlayers = {};
function assignSolo(ps){
  let changed = false;
  const list = Object.entries(ps||{}).filter(([pid,p]) => p && typeof p==='object' && String(p.name||'').trim())
    .sort((a,b) => (Number(a[1].at)||0) - (Number(b[1].at)||0) || (a[0] < b[0] ? -1 : 1));
  for(const [pid,p] of list){
    const name = String(p.name).trim().slice(0,12);
    if(H.solo[pid]==null){
      if(H.teams.length >= SOLO_MAX) continue;
      H.solo[pid] = H.teams.length; H.teams.push({ name, score:0 }); changed = true;
    } else {
      const t = H.teams[H.solo[pid]];
      if(t && t.name !== name){ t.name = name; changed = true; }
    }
  }
  if(H.nTeams !== H.teams.length){ H.nTeams = H.teams.length; changed = true; }
  if(changed){ renderHost(); save(); }
}
const clearRound = () => { if(settleTimer){ clearTimeout(settleTimer); settleTimer=null; } H.phase='idle'; H.order=[]; H.locked=[]; H.answerer=null; H.judged={}; H.result=null; H.qi=-1; H.rv=null; H.showAns=false; };
const hasScores = () => H.round>0 || H.teams.some(t=>t.score);
function setMode(mode, n){
  if(mode===H.mode && mode==='team'){ H.nTeams=n; renderHost(); save(); return; }
  if(mode===H.mode) return;
  if(hasScores() && !confirm((mode==='solo' ? '個人戦' : 'チーム戦') + 'に切り替えると、得点と問題の進み具合が0に戻ります。切り替えますか？')) return;
  clearRound(); H.round=0; H.mode=mode; H.solo={};
  if(mode==='solo'){ H.teams=[]; H.nTeams=0; listenBuzz(); assignSolo(lastPlayers); }
  else {
    H.teams=[1,2,3,4].map(i=>({name:'チーム'+i, score:0})); H.nTeams=n||4; listenBuzz();
    // 個人戦のテストで足した仮の回答者は、チーム戦では使わないので消す
    Object.keys(lastPlayers).filter(k=>/^tp\d+$/.test(k)).forEach(k=>remove(ref(db,'rooms/'+room+'/players/'+k)).catch(()=>{}));
  }
  renderHost(); save(); renderPlayers(lastPlayers);
}
// テスト用の仮の回答者（個人戦のとき、一人で9人分を試せるように）
$('tAddFake').onclick = () => {
  if(!H || H.mode!=='solo') return;
  const used = Object.keys(lastPlayers).filter(k=>/^tp\d+$/.test(k)).map(k=>Number(k.slice(2)));
  const k = used.length ? Math.max(...used)+1 : 1;
  set(ref(db,'rooms/'+room+'/players/tp'+k), { team:null, name:'テスト'+k, uid: UID, rtt: 0, at: serverTimestamp() }).catch(()=>{});
};
$('tDelFake').onclick = () => {
  if(!H || H.mode!=='solo' || H.phase==='open') return;
  Object.keys(lastPlayers).filter(k=>/^tp\d+$/.test(k)).forEach(k=>remove(ref(db,'rooms/'+room+'/players/'+k)).catch(()=>{}));
  const keep = Object.entries(H.solo).filter(([pid])=>!/^tp\d+$/.test(pid)).sort((a,b)=>a[1]-b[1]);
  const teams = [], solo = {};
  keep.forEach(([pid,slot]) => { const t = H.teams[slot]; if(!t) return; solo[pid] = teams.length; teams.push(t); });
  clearRound(); H.solo = solo; H.teams = teams; H.nTeams = teams.length; listenBuzz();
  renderHost(); save();
};

// ----- テストモード -----
let tTimers = [];
function testBuzz(team){
  if(!H || H.phase!=='open') return;
  if(H.locked.includes(team)) return;
  const pid = 'test'+team;
  if(buzzes[pid]) return;
  const now = serverNow();
  const nm = H.mode==='solo' ? String(H.teams[team]?.name||'') : 'テスト'+(team+1);
  set(ref(db,'rooms/'+room+'/buzz/'+H.round+'/'+pid), { t: now, srv: serverTimestamp(), team, name: nm, synced: true }).catch(()=>{});
}
function renderTest(){
  const box=$('tBtns'); if(!box || !H) return; box.innerHTML='';
  $('tFake').classList.toggle('hidden', H.mode!=='solo'); $('tDelFake').disabled = H.phase==='open';
  if(H.mode==='solo' && !H.teams.length){ box.innerHTML='<div class="muted">個人戦は、参加した人ごとに押すボタンが出ます。下の「仮の回答者を足す」で試せます。</div>'; }
  H.teams.slice(0,H.nTeams).forEach((t,i)=>{
    const b=document.createElement('button'); b.className='teamPick'; b.style.background=COLORS[i];
    b.textContent=t.name+' が押す'; b.disabled = H.phase!=='open' || H.locked.includes(i) || !!buzzes['test'+i];
    b.addEventListener('pointerdown', e=>{ e.preventDefault(); testBuzz(i); });
    box.appendChild(b);
  });
}
function scheduleTestBuzz(){
  tTimers.forEach(clearTimeout); tTimers=[];
  if(!$('tAuto').checked) return;
  const L = H.qi>=0 && Q[H.qi] ? [...(Q[H.qi].text||'')].length : 10;
  const readMs = Math.max(1500, Math.min(7000, L*1000/(H.speed||8)));
  for(let i=0;i<H.nTeams;i++){
    const delay = 700 + readMs*(.25 + Math.random()*.6) + Math.random()*400;
    tTimers.push(setTimeout(()=>testBuzz(i), delay));
  }
}
$('tAuto').checked = LS.get('testAuto', false);
$('tAuto').onchange = () => LS.set('testAuto', $('tAuto').checked);

function startQuestion(idx){
  if(settleTimer){ clearTimeout(settleTimer); settleTimer=null; }
  const old = H.round;
  H.round += 1; H.phase='open'; H.order=[]; H.locked=[]; H.answerer=null; H.judged={}; H.result=null;
  H.qi = (idx!=null && idx>=0 && idx<Q.length) ? idx : -1;
  H.rv = H.qi>=0 ? { start: serverNow() + 700, paused: null, full: false, resumed: null } : null;
  H.showAns = false;
  remove(ref(db,'rooms/'+room+'/buzz/'+old)).catch(()=>{});
  listenBuzz(); hs('open'); renderHost(); renderQList(); save(); scheduleTestBuzz();
}
const newQuestion = () => startQuestion(Q.length && H.qi+1 < Q.length ? H.qi+1 : -1);
const num = (id,d) => { const n=parseInt($(id).value,10); return isNaN(n)?d:n; };
$('hNext').onclick = newQuestion;
$('hReopen').onclick = () => startQuestion(H.qi);
$('hOk').onclick = () => {
  const a = H.order.find(o=>o.pid===H.answerer); if(!a) return;
  H.judged[a.pid]='ok'; H.teams[a.team].score += num('hPts',1);
  H.phase='closed'; H.result=a.team; H.answerer=null;
  if(H.rv) H.rv.full = true;   // 正解が出たら、問題文を最後まで出す（「全文を出す」と同じ）
  if(H.autoAns && H.qi>=0) H.showAns = true;
  hs('ok'); renderHost(); save();
};
$('hNg').onclick = () => {
  const a = H.order.find(o=>o.pid===H.answerer); if(!a) return;
  H.judged[a.pid]='ng'; H.teams[a.team].score -= num('hPen',0);
  if(!H.locked.includes(a.team)) H.locked.push(a.team);
  H.answerer = nextAnswerer();
  if(H.locked.length >= H.nTeams){ H.phase='closed'; H.result=null; }
  hs('ng'); if(H.answerer) setTimeout(()=>hs('buzz'), 600);
  renderHost(); save();
};
$('hClose').onclick = () => { H.phase='closed'; H.result=null; H.answerer=null; renderHost(); save(); };
// 一番上の大きいボタン：受付中は「締め切る」、回答中は○×、判定のあとだけ「次の問題」
$('hMainClose').onclick = () => $('hClose').onclick();
$('hMainOk').onclick = () => $('hOk').onclick();
$('hMainNg').onclick = () => $('hNg').onclick();
[2,3,4].forEach(n => $('hT'+n).onclick = () => setMode('team', n));
$('hSolo').onclick = () => setMode('solo');
$('hSound').onclick = () => { soundOn=!soundOn; LS.set('sound',soundOn); renderHost(); };
$('hDelRoom').onclick = async () => {
  if(!confirm('この部屋（' + room + '）を消しますか？\n参加者の画面も止まり、元に戻せません。')) return;
  if(await deleteRoom(room)){ location.hash = ''; location.reload(); } else alert('消せませんでした。通信を確かめてください。');
};
$('hResetScore').onclick = () => {
  const b=$('hResetScore');
  if(b.dataset.c!=='1'){ b.dataset.c='1'; b.textContent='もう一度押すと0に戻します'; setTimeout(()=>{b.dataset.c=''; b.textContent='得点を0に戻す';},3000); return; }
  H.teams.forEach(t=>t.score=0); H.round=0; H.phase='idle'; H.order=[]; H.locked=[]; H.answerer=null; H.judged={}; H.result=null; H.qi=-1; H.rv=null; H.showAns=false;
  b.dataset.c=''; b.textContent='得点を0に戻す'; listenBuzz(); renderHost(); save();
};

function renderHost(){
  renderTest();
  $('hRound').textContent = H.round;
  const st=$('hState'); const a = H.order.find(o=>o.pid===H.answerer);
  if(H.phase==='idle'){ st.textContent='待機中'; st.style.background='var(--st-wait)'; }
  else if(H.phase==='open' && a){ st.textContent = H.mode==='solo' ? a.name+' さん' : H.teams[a.team].name+'（'+a.name+'）'; st.style.background=COLORS[a.team]; }
  else if(H.phase==='open' && H.order.length){ st.textContent='判定中…'; st.style.background='var(--st-judge)'; }
  else if(H.phase==='open'){ st.textContent = H.locked.length ? '受付中（お手つき以外）' : '受付中！'; st.style.background='var(--st-open)'; }
  else if(H.phase==='closed'){ if(H.result!=null){ st.textContent=H.teams[H.result].name+' 正解！'; st.style.background='var(--st-reveal)'; } else { st.textContent='締め切り'; st.style.background='var(--st-wait)'; } }

  const ol=$('hOrder'); ol.innerHTML='';
  if(!H.order.length){ const li=document.createElement('li'); li.className='muted'; li.textContent = H.phase==='open'?'押されるのを待っています…':'まだ誰も押していません'; ol.appendChild(li); }
  // 押した順は2〜3列のマスで並べる（1行目：順位・番号・名前／2行目：差の秒数・状態）
  H.order.forEach((o,i)=>{
    const li=document.createElement('li'); const jd=H.judged[o.pid];
    const top=document.createElement('div'); top.className='oTop';
    const r=document.createElement('span'); r.className='rank'; r.textContent=i+1;
    const c=document.createElement('span'); c.className='chip'; c.style.background=COLORS[o.team]; c.textContent = H.mode==='solo' ? (o.team+1)+'番' : H.teams[o.team].name;
    const n=document.createElement('span'); n.className='nm'; n.textContent=o.name; n.title=o.name;
    top.append(r,c,n);
    const sub=document.createElement('div'); sub.className='oSub';
    const d=document.createElement('span'); d.className='dt'; d.textContent = i===0 ? '一番乗り' : '+'+(o.dt/1000).toFixed(2)+'秒';
    const j=document.createElement('span'); j.className='st';
    j.textContent = jd==='ok'?'⭕ 正解':jd==='ng'?'❌':(o.pid===H.answerer?'回答中':'');
    sub.append(d,j); li.append(top,sub);
    if(i===0) li.classList.add('first');
    if(o.pid===H.answerer && !jd) li.classList.add('ans');
    if(jd==='ng') li.classList.add('ng');
    ol.appendChild(li);
  });
  $('hOk').disabled = $('hNg').disabled = !(H.phase==='open' && a);
  const main = H.phase==='open' ? (a ? 'judge' : 'close') : 'next';
  $('hNext').classList.toggle('hidden', main!=='next');
  $('hMainClose').classList.toggle('hidden', main!=='close');
  $('hMainOk').classList.toggle('hidden', main!=='judge');
  $('hMainNg').classList.toggle('hidden', main!=='judge');
  $('hReopen').disabled = H.phase==='idle';
  $('hClose').disabled = H.phase!=='open';

  const box=$('hScores'); box.innerHTML='';
  H.teams.slice(0,H.nTeams).forEach((t,i)=>{
    const row=document.createElement('div'); row.className='sc';
    const sw=document.createElement('span'); sw.className='sw'; sw.style.background=COLORS[i];
    const inp=document.createElement('input'); inp.type='text'; inp.value=t.name; inp.maxLength=16; if(H.mode==='solo'){ inp.readOnly=true; inp.title='個人戦の名前は参加者が入れた名前です'; }
    inp.onchange=()=>{ t.name=inp.value.trim()||('チーム'+(i+1)); renderHost(); save(); };
    const mi=document.createElement('button'); mi.textContent='−'; mi.onclick=()=>{t.score--; renderHost(); save();};
    const p=document.createElement('span'); p.className='pts'; p.textContent=t.score;
    const pl=document.createElement('button'); pl.textContent='＋'; pl.onclick=()=>{t.score++; renderHost(); save();};
    row.append(sw,inp,mi,p,pl); box.appendChild(row);
  });
  [2,3,4].forEach(n=>$('hT'+n).classList.toggle('primary', H.mode!=='solo' && H.nTeams===n));
  $('hSolo').classList.toggle('primary', H.mode==='solo');
  if(H.mode==='solo' && !H.teams.length){ const m=document.createElement('div'); m.className='muted'; m.textContent='個人戦：参加した人から順に番号と色が付きます（'+SOLO_MAX+'人まで）'; box.appendChild(m); }
  $('hSound').textContent='効果音：'+(soundOn?'ON':'OFF');
}
// ----- いまの問題（司会） -----
$('hAns').onclick = () => { H.showAns = !H.showAns; renderCur(); save(); };
$('hResume').onclick = () => {
  if(!H.rv || H.rv.paused==null) return;
  const el = H.rv.paused - H.rv.start, now = serverNow() + 300;
  H.rv.start = now - el; H.rv.paused = null; H.rv.resumed = now;
  renderCur(); save();
};
$('hFull').onclick = () => { if(!H.rv) return; H.rv.full = true; renderCur(); save(); };
function renderCur(){
  if(!H) return;
  const q = H.qi>=0 ? Q[H.qi] : null;
  const box = $('hCurQ'); box.innerHTML = '';
  $('hCurNo').textContent = q ? '第'+(H.qi+1)+'問／全'+Q.length+'問' : (Q.length ? '（問題を出していません）' : '');
  if(!q){
    const m=document.createElement('span'); m.className='muted';
    m.textContent = Q.length ? '「次の問題」で第'+(Math.min(H.qi+1,Q.length-1)+1)+'問を出します' : '問題リストが空のときは、押した順だけをモニターに出します';
    if(Q.length && H.qi+1>=Q.length && H.qi>=0) m.textContent='問題リストの最後まで出しました';
    box.appendChild(m);
  } else {
    const chars=[...(q.text||'')], n=revealCount(H.rv, q.text, H.speed);
    const icon = q.type==='image'?'🖼 ':q.type==='audio'?'🎵 ':'';
    const a=document.createElement('span'); a.textContent = icon + chars.slice(0,n).join('');
    const b=document.createElement('span'); b.className='rest'; b.textContent = chars.slice(n).join('');
    box.append(a,b);
    $('hCurA').textContent = q.answer || '（答えが入っていません）';
  }
  // 解説は司会画面だけ。正解が出たか、答えをモニターに出したあとに見せる（モニターと回答者のスマホには出さない）
  const done = q && (H.showAns || (H.phase==='closed' && H.result!=null));
  const note = done ? String(q.note||'').trim() : '';
  $('hCurNote').textContent = note ? '解説：' + note : '';
  $('hCurNote').classList.toggle('hidden', !note);
  // 答えは、正解・不正解ボタンのすぐ上に大きく出す（司会画面だけ）
  $('hJAns').classList.toggle('hidden', !q);
  $('hJAnsMon').textContent = q && H.showAns ? '［モニターに表示中］' : '';
  const paused = !!(H.rv && H.rv.paused!=null && !H.rv.full);
  $('hAns').disabled = !q; $('hAns').textContent = H.showAns ? '答えを隠す' : '答えをモニターに出す';
  $('hResume').disabled = !(q && paused && !H.answerer && H.phase==='open');
  $('hFull').disabled = !(q && H.rv && !H.rv.full);
  const nx = Q.length && H.qi+1 < Q.length ? '（第'+(H.qi+2)+'問）' : '';
  $('hNext').textContent = '次の問題'+nx+'（受付開始）';
}
function renderMonState(){
  $('hMonState').textContent = monitorsOn ? '● モニター接続中（効果音はモニターから鳴ります）' : 'モニターは開いていません（効果音はこの端末から鳴ります）';
}

// ----- 問題リスト -----
let qType = 'text';
document.querySelectorAll('#qType button').forEach(b => b.onclick = () => {
  qType = b.dataset.t;
  document.querySelectorAll('#qType button').forEach(x=>x.classList.toggle('on', x===b));
  $('qFileWrap').classList.toggle('hidden', qType==='text');
  $('qFile').accept = qType==='image' ? 'image/*' : 'audio/*';
  $('qFile').value=''; $('qFileInfo').textContent='';
});
document.querySelectorAll('#qSpeed button').forEach(b => b.onclick = () => { H.speed = Number(b.dataset.s); renderQList(); save(); });
$('qAuto').onchange = () => { H.autoAns = $('qAuto').checked; save(); };
document.querySelectorAll('#qMode button').forEach(b => b.onclick = () => { H.qmode = b.dataset.m === 'voice' ? 'voice' : 'text'; renderQList(); save(); });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2,6);
function saveQ(){
  if(prepMode){ if(!LS.set('prep', Q)) $('qErr').textContent='この端末の保存容量がいっぱいで保存できませんでした'; if(bank) bank.changed(); renderQList(); return; }
  set(ref(db,'rooms/'+room+'/qs'), Q).catch(()=>{ $('qErr').textContent='保存できませんでした。通信を確認してください'; });
}
function readAsDataURL(file){ return new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(r.result); r.onerror=rej; r.readAsDataURL(file); }); }
async function shrinkImage(file){
  const url = await readAsDataURL(file);
  const img = await new Promise((res,rej)=>{ const i=new Image(); i.onload=()=>res(i); i.onerror=rej; i.src=url; });
  const k = Math.min(1, 1600/Math.max(img.width,img.height));
  const c=document.createElement('canvas'); c.width=Math.round(img.width*k); c.height=Math.round(img.height*k);
  c.getContext('2d').drawImage(img,0,0,c.width,c.height);
  return c.toDataURL('image/jpeg', .85);
}
$('qAdd').onclick = async () => {
  $('qErr').textContent='';
  const text=$('qText').value.trim(), answer=$('qAnswer').value.trim(), yomi=$('qYomi').value.trim(), note=$('qNote').value.trim().slice(0,600), f=$('qFile').files[0];
  if(qType==='text' && !text){ $('qErr').textContent='問題文を入れてください'; return; }
  if(qType!=='text' && !f){ $('qErr').textContent = qType==='image' ? '画像を選んでください' : '音のファイルを選んでください'; return; }
  const btn=$('qAdd'); btn.disabled=true; btn.textContent='追加中…';
  try{
    const id=newId(); let media=null;
    if(f){
      media = qType==='image' ? await shrinkImage(f) : await readAsDataURL(f);
      if(media.length > 8*1024*1024){ throw new Error('big'); }
      if(prepMode) await pmPut(id, media); else await set(ref(db,'rooms/'+room+'/media/'+id), media);
    }
    Q.push({ id, type:qType, text, answer, yomi, note, hasMedia: !!media, tags: normTags($('qTags').value) }); saveQ();
    $('qText').value=''; $('qAnswer').value=''; $('qYomi').value=''; $('qNote').value=''; $('qTags').value=''; $('qFile').value=''; $('qFileInfo').textContent='';
  }catch(e){
    $('qErr').textContent = e && e.message==='big' ? 'ファイルが大きすぎます（音は5MBくらいまで）。短く切ったものを使ってください' : prepMode ? 'この端末に保存できませんでした（容量がいっぱいか、プライベートブラウズでは保存できないことがあります）' : '追加できませんでした。もう一度試してください';
  }
  btn.disabled=false; btn.textContent='追加する';
};
$('qFile').onchange = () => { const f=$('qFile').files[0]; $('qFileInfo').textContent = f ? f.name+'（'+(f.size/1024/1024).toFixed(1)+'MB）' : ''; };
const SAMPLE_Q = [
  ['日本で一番高い山は何でしょう？','富士山'],
  ['1年のうちで、昼の時間が一番長い日を何というでしょう？','夏至'],
  ['オセロで、ゲームを始めるときに盤に置かれている石は全部で何個でしょう？','4個'],
  ['日本の都道府県で、面積が一番小さいのはどこでしょう？','香川県'],
  ['トランプ1組から、ジョーカーを除いた枚数は何枚でしょう？','52枚'],
  ['「カタン」で、勝利点を何点集めると勝ちになるでしょう？','10点'],
  ['普通のサイコロで、向かい合う面の目を足すといくつになるでしょう？','7'],
  ['将棋で、成ると「と金」になる駒は何でしょう？','歩兵（歩）'],
  ['人狼ゲームで、夜に誰か1人を人狼の襲撃から守れる役職は何でしょう？','騎士（狩人）'],
  ['月の満ち欠けの周期は、およそ何日でしょう？','約29.5日'],
  ['チェスで、最初に盤に並べる駒は1人あたり何個でしょう？','16個'],
  ['日本語で「ありがとう」、英語で「サンキュー」。では、フランス語では何というでしょう？','メルシー（Merci）']
];
$('qSample').onclick = () => {
  SAMPLE_Q.forEach(([t,a]) => Q.push({ id:newId(), type:'text', text:t, answer:a, hasMedia:false }));
  saveQ(); $('qSample').textContent = '12問追加しました';
  setTimeout(()=>$('qSample').textContent='🎲 サンプル問題を入れる（12問）', 2000);
};
$('qBulkAdd').onclick = () => {
  const lines = $('qBulk').value.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  let n=0;
  for(const l of lines){ const [t,a,y,...rest] = l.split(/\t|｜|\|/); if(!t || !t.trim()) continue; const note = rest.join('｜').trim().slice(0,600); Q.push({ id:newId(), type:'text', text:t.trim(), answer:(a||'').trim(), yomi:(y||'').trim(), note, hasMedia:false }); n++; }
  if(n){ saveQ(); $('qBulk').value=''; $('qBulkAdd').textContent=n+'問追加しました'; setTimeout(()=>$('qBulkAdd').textContent='まとめて追加',2000); }
};
function renderQList(){
  if(!H && !prepMode) return;
  $('qCount').textContent = Q.length ? '（'+Q.length+'問）' : '（まだありません）';
  $('qRoomOpts').classList.toggle('hidden', prepMode);
  $('qAddBox').classList.toggle('hidden', !prepMode);   // 問題の追加は準備画面だけ（部屋の中では追加しない）
  const pn = prepMode ? 0 : prepList().length;
  const rest = H ? Q.length - (H.qi + 1) : 0;   // まだ出していない（今の問題より後ろの）問題の数
  $('qShuffle').classList.toggle('hidden', prepMode || rest < 2);
  $('qFromPrep').classList.toggle('hidden', !pn); $('qFromPrep').textContent = '準備した問題を入れる（'+pn+'問）';
  if(H){
    document.querySelectorAll('#qSpeed button').forEach(b=>b.classList.toggle('on', Number(b.dataset.s)===H.speed));
    $('qAuto').checked = !!H.autoAns;
    document.querySelectorAll('#qMode button').forEach(b=>b.classList.toggle('on', b.dataset.m===(H.qmode||'text')));
    $('qModeNote').textContent = H.qmode==='voice'
      ? '問題文はモニターだけに出て、モニターが読み上げます（文字は声に合わせて出ます）。スマホには早押しボタンと押した順だけ出ます。モニターで「開始する」を押すと声が出ます。'
      : 'スマホにも問題文が流れます。読み上げはしません。';
  }
  const box=$('qList'); box.innerHTML='';
  tbar.render();
  if(!Q.length){ box.innerHTML='<div class="muted">'+(prepMode ? '下のフォームから問題を追加してください' : '問題がありません。「準備した問題を入れる」で入れられます')+'</div>'; return; }
  let vis = 0;
  Q.forEach((q,i)=>{
    if(!tbar.match(q)) return;
    vis++;
    const row=document.createElement('div'); row.className='qrow'+(H && i===H.qi?' cur':'');
    const n=document.createElement('span'); n.className='qn'; n.textContent=i+1;
    const t=document.createElement('div'); t.className='qt'; t.textContent=(q.type==='image'?'🖼 ':q.type==='audio'?'🎵 ':'')+(q.text||'（問題文なし）');
    const tg=document.createElement('div'); tg.className='qtags';
    tagsOf(q).forEach(x=>{ const c=document.createElement('span'); c.className='qtag'; c.textContent='#'+x; tg.appendChild(c); });
    const tb=document.createElement('button'); tb.textContent='#'; tb.title='タグを付ける';
    tb.onclick=()=>{ const v=prompt('タグ（ジャンルなど）を「,」かスペースで区切って入れてください', tagsOf(q).join(', ')); if(v==null) return; Q[i]={ ...Q[i], tags: normTags(v) }; saveQ(); if(H) save(); };
    const a=document.createElement('div'); a.className='qa'; a.textContent=(q.answer||'（答えなし）') + (String(q.note||'').trim() ? '　📝' : ''); if(String(q.note||'').trim()) a.title='解説：'+q.note;
    const go=document.createElement('button'); go.textContent='出す'; go.onclick=()=>startQuestion(i);
    const up=document.createElement('button'); up.textContent='↑'; up.disabled=i===0;
    up.onclick=()=>{ [Q[i-1],Q[i]]=[Q[i],Q[i-1]]; if(H){ if(H.qi===i) H.qi=i-1; else if(H.qi===i-1) H.qi=i; } saveQ(); if(H) save(); };
    const del=document.createElement('button'); del.textContent='✕';
    del.onclick=()=>{ if(del.dataset.c!=='1'){ del.dataset.c='1'; del.textContent='消す?'; setTimeout(()=>{del.dataset.c=''; del.textContent='✕';},2500); return; }
      if(q.hasMedia){ if(prepMode) pmDel(q.id).catch(()=>{}); else remove(ref(db,'rooms/'+room+'/media/'+q.id)).catch(()=>{}); }
      Q.splice(i,1);
      if(H){ if(H.qi===i){ H.qi=-1; H.rv=null; H.showAns=false; } else if(H.qi>i) H.qi--; }
      saveQ(); if(H) save(); };
    const body=document.createElement('div'); body.className='qbody'; body.append(a,t); if(tg.childNodes.length) body.appendChild(tg);
    const btns=document.createElement('div'); btns.className='qbtns';
    if(prepMode) btns.append(tb,up,del); else btns.append(go,tb,up,del);
    row.append(n,body,btns);
    box.appendChild(row);
  });
  if(!vis) box.innerHTML='<div class="muted">当てはまる問題がありません</div>';
}
// これから出す問題（今の問題より後ろ）の順番をばらばらにする。出した問題と今の問題は動かさない。
$('qShuffle').onclick = () => {
  if(!H || prepMode) return;
  const from = H.qi + 1;
  if(Q.length - from < 2) return;
  const rest = Q.slice(from);
  for(let i = rest.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  Q = Q.slice(0, from).concat(rest);
  saveQ(); renderQList(); renderHost();
  const b = $('qShuffle'); b.textContent = (from ? '第'+(from+1)+'問から後ろの' : '全部の') + rest.length + '問を並べ替えました';
  setTimeout(() => { b.textContent = '🔀 これから出す問題の順番をばらばらにする'; }, 2500);
};
// タグで絞り込む欄（tags.js）
const tbar = tagBar($('qTagBar'), () => Q, q => (q.text || '') + ' ' + (q.answer || '') + ' ' + (q.note || ''), () => renderQList(), '問題の行の「#」でタグを付けると、ここでタグごとに絞り込めます');

// ----- 問題の準備（部屋を作る前に、この端末に問題リストを作っておく） -----
// 文字は localStorage（hy.prep）、画像・音は容量の大きい IndexedDB（hyPrep）に保存する。
// 新しい部屋を作ると、その部屋の問題リスト（rooms/<部屋>/qs と media）に写す。部屋が消えても準備した問題は残る。
let prepMode = false;
let bank = null;   // クラウド保存（下の setupBank）
const prepList = () => arr(LS.get('prep', []));
let pdbP = null;
const pdb = () => pdbP || (pdbP = new Promise((res, rej) => {
  const r = indexedDB.open('hyPrep', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('media');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
async function pmTx(mode, fn){
  const d = await pdb();
  return new Promise((res, rej) => {
    const tx = d.transaction('media', mode); const st = tx.objectStore('media'); let out;
    const r = fn(st); if(r) r.onsuccess = () => { out = r.result; };
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  });
}
const pmGet = id => pmTx('readonly', st => st.get(id));
const pmPut = (id, v) => pmTx('readwrite', st => st.put(v, id));
const pmDel = id => pmTx('readwrite', st => st.delete(id));
// 準備した問題を、今の部屋の問題リストの後ろに足す
async function addPrepToRoom(){
  const list = prepList(); if(!list.length) return 0;
  let cur = [];
  try{ cur = arr((await get(ref(db,'rooms/'+room+'/qs'))).val()); }catch(e){}
  let lost = 0; const add = [];
  for(const q of list){
    const nq = { ...q, id: newId() };
    if(q.hasMedia){
      let m = null; try{ m = await pmGet(q.id); }catch(e){}
      if(!m){ lost++; continue; }
      try{ await set(ref(db,'rooms/'+room+'/media/'+nq.id), m); }catch(e){ lost++; continue; }
    }
    add.push(nq);
  }
  try{ await set(ref(db,'rooms/'+room+'/qs'), cur.concat(add)); }catch(e){ alert('準備した問題を部屋に入れられませんでした。通信を確かめて、問題リストの「準備した問題を入れる」を押してください。'); return 0; }
  if(lost) alert('画像・音が見つからなかった問題が '+lost+' 問あり、入れられませんでした。');
  return add.length;
}
$('qFromPrep').onclick = async () => {
  if(Q.length && !confirm('今の問題リストの後ろに、準備した問題 '+prepList().length+' 問を足しますか？')) return;
  const b = $('qFromPrep'); b.disabled = true; b.textContent = '入れています…';
  const n = await addPrepToRoom();
  b.disabled = false; b.textContent = n ? n+'問を入れました' : '準備した問題を入れる';
  setTimeout(renderQList, 2000);
};
function renderPrepLine(){
  const n = prepList().length;
  $('prepLine').textContent = n ? '準備した問題：'+n+'問（新しい部屋を作ると最初から入ります）' : 'まだ準備した問題はありません。部屋を作る前に準備しておけます。';
}
async function openPrep(){
  history.replaceState(null, '', location.href.split('#')[0] + '#prep=1');
  show('prep'); window.scrollTo(0, 0);
  $('prepMake').classList.add('hidden');
  if(!(await unlockPrep($('prepLock'), pw => bank && bank.linkWith(pw)))) return;   // パスワード（preplock.js）
  $('prepMake').classList.remove('hidden');
  prepMode = true; Q = prepList();
  $('prepBox').appendChild($('qDetails').closest('.card'));
  $('qDetails').open = true;
  renderQList();
}
$('prepOpen').onclick = openPrep;
$('prepBack').onclick = () => { history.replaceState(null, '', location.href.split('#')[0]); location.reload(); };
$('prepMakeSolo').onclick = () => makeRoom('solo');
$('prepMakeTeam').onclick = () => makeRoom('team');

// ----- 画面が消えないようにする（回答者・司会・モニター。対応している端末だけ）-----
var wakeLock = null;   // var：表示を切り替える show() から、読み込みの途中でも呼べるように
async function keepAwake(){
  if(!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  if(['player','host','monitor'].every(id => $(id).classList.contains('hidden'))) return;
  try{ wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }catch(e){}
}
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') keepAwake(); });
document.addEventListener('click', () => keepAwake(), true);

// =========================================================
// モニター（会場に映す）
// =========================================================
let M = null, MQ = [], mPrev = null, mMedia = {}, mAudioEl = null, mNgUntil = 0;
// ----- 読み上げ（ブラウザ内蔵の音声） -----
const TTS = window.speechSynthesis || null;
let ttsKey = null, ttsVoice = null, ttsReady = false;
function pickVoice(){
  if(!TTS) return null;
  const vs = TTS.getVoices().filter(v => /^ja/i.test(v.lang));
  const pref = ['Google','Nanami','Keita','Kyoko','Otoya','O-ren','Haruka','Ayumi','Ichiro'];
  for(const n of pref){ const v = vs.find(v=>v.name.includes(n)); if(v) return v; }
  return vs[0] || null;
}
if(TTS){ ttsVoice = pickVoice(); try{ TTS.addEventListener('voiceschanged', ()=>{ ttsVoice = pickVoice(); }); }catch(e){ TTS.onvoiceschanged = ()=>{ ttsVoice = pickVoice(); }; } }
function speak(text, speed){
  if(!TTS || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP'; if(ttsVoice) u.voice = ttsVoice;
  u.rate = Math.max(.7, Math.min(1.7, (speed||8) / 7.5)); u.volume = 1;
  TTS.speak(u);
}
// 読み上げで出題（state.qmode==='voice'）するときは、モニターの文字を声の進みに合わせて出す。
// 声が読んだところ（単語の区切りの合図 onboundary）まで文字を出し、押されて声が止まったら文字もそこで止める。
// 区切りの合図が来ない声では、読む速さから見積もって出す（読み終わりで全部出す）。
const isVoice = st => !!(st && st.qmode === 'voice');
let monSp = { k: '', n: 0 };        // いまの問題で、声に合わせて出した文字数
let ttsUtt = null, ttsT0 = 0, ttsN0 = 0, ttsBound = false, ttsRate = 1;
const TTS_CPS = 5.5;                 // 区切りの合図が来ないときの見積もり（1秒に読む文字数、速さ1のとき）
function spoken(q){ const k = q.id + ':' + (M && M.round); if(monSp.k !== k) monSp = { k, n: 0 }; return monSp; }
const voiceShows = q => !!(q && isVoice(M) && TTS && ttsReady && ttsVoice && q.type !== 'audio');
function ttsTick(q){
  if(!TTS) return;
  const rv = effRv(M);
  const want = ttsReady && isVoice(M) && q && q.type!=='audio' && rv && !rv.full && rv.paused==null
    && serverNow() >= rv.start && !M.showAns && M.phase==='open';
  const key = want ? q.id+':'+M.round+':'+(rv.resumed||0) : null;
  if(key===ttsKey){
    if(key && ttsUtt && !ttsBound && ttsT0){   // 区切りの合図が来ない声：時間から見積もる
      const sp = spoken(q), L = [...(q.text||'')].length;
      sp.n = Math.max(sp.n, Math.min(L - 1, ttsN0 + Math.floor((performance.now() - ttsT0) / 1000 * TTS_CPS * ttsRate)));
    }
    return;
  }
  if(ttsUtt){ ttsUtt._stop = true; ttsUtt = null; }
  TTS.cancel(); ttsKey = key;
  if(!key) return;
  const sp = spoken(q), L = [...(q.text||'')].length;
  const src = q.yomi || q.text || '';
  const sc = [...src], from = L ? Math.floor(sc.length * sp.n / L) : 0;
  const rest = sc.slice(from).join('');
  if(!rest.trim()){ sp.n = L; return; }
  const u = new SpeechSynthesisUtterance(rest);
  u.lang = 'ja-JP'; if(ttsVoice) u.voice = ttsVoice;
  u.rate = ttsRate = Math.max(.7, Math.min(1.7, (M.speed||8) / 7.5)); u.volume = 1;
  const toText = i => Math.min(L, Math.ceil((from + i) * L / Math.max(1, sc.length)));
  u.onstart = () => { if(!u._stop){ ttsT0 = performance.now(); ttsN0 = sp.n; } };
  u.onboundary = e => { if(u._stop) return; ttsBound = true; sp.n = Math.max(sp.n, toText((e.charIndex||0) + Math.max(1, e.charLength||0))); };
  u.onend = () => { if(u._stop) return; sp.n = L; if(ttsUtt === u) ttsUtt = null; };
  ttsUtt = u; ttsT0 = 0; ttsN0 = sp.n; ttsBound = false;
  TTS.speak(u);
}
async function startMonitor(){
  document.body.classList.add('mon'); show('monitor');
  $('monStart').classList.remove('hidden');
  $('monGo').onclick = () => {
    audio(); mAudioEl = new Audio(); mAudioEl.preload='auto';
    if(TTS){ try{ const u=new SpeechSynthesisUtterance(' '); u.volume=0; TTS.speak(u); }catch(e){} ttsReady = true; ttsVoice = pickVoice(); }
    setTimeout(()=>{ $('mTtsWarn').classList.toggle('hidden', !!(TTS && pickVoice())); }, 1500);
    $('monStart').classList.add('hidden');
    try{ document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(()=>{}); }catch(e){}
  };
  $('mFs').onclick = () => { try{ document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }catch(e){} };
  const mk = new URLSearchParams(location.hash.slice(1)).get('mk') || '';
  if(UID && mk) await set(ref(db,'rooms/'+room+'/mon/'+UID), mk).catch(()=>{});   // 合言葉が合えば問題リストを読める
  const mr = ref(db,'rooms/'+room+'/monitors/'+(UID || myId));
  onValue(ref(db,'.info/connected'), s => { if(s.val()){ set(mr, true).catch(()=>{}); onDisconnect(mr).remove(); } });
  syncClock(); setInterval(syncClock, 60000); resyncOnWake(syncClock);
  onValue(ref(db,'rooms/'+room+'/qs'), s => { MQ = arr(s.val()); });
  onValue(ref(db,'rooms/'+room+'/state'), s => { const st = norm(s.val()); monSounds(mPrev, st); mPrev = M = st; watchBuzz(M ? M.round : null); renderMonitor(); });
  const loop = () => { monTick(); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
}
function monSounds(a, b){
  if(!a || !b) return;
  if(b.round!==a.round && b.phase==='open'){ sfx.open(); mNgUntil = 0; }
  if(b.answerer && b.answerer!==a.answerer) sfx.buzz();
  for(const pid in (b.judged||{})){
    if((a.judged||{})[pid]) continue;
    if(b.judged[pid]==='ok'){ sfx.ok(); mNgUntil = 0; }
    if(b.judged[pid]==='ng'){ sfx.ng(); mNgUntil = Date.now()+1400; }
  }
}
function monQ(){ return (M && M.qi>=0) ? MQ[M.qi] : null; }
function renderMonitor(){
  if(!M) return;
  $('monitor').classList.toggle('solo', M.mode==='solo'); $('monitor').classList.toggle('many', (M.nTeams||0) > 4);
  const q = monQ();
  $('mNo').textContent = q ? '第'+(M.qi+1)+'問' : (M.round ? '第'+M.round+'問' : '早押しクイズ');
  // 画像・音
  $('mImg').classList.toggle('hidden', !(q && q.type==='image'));
  $('mAudio').classList.toggle('hidden', !(q && q.type==='audio'));
  if(q && q.hasMedia && !(q.id in mMedia)){
    mMedia[q.id] = null;
    get(ref(db,'rooms/'+room+'/media/'+q.id)).then(s=>{ mMedia[q.id]=s.val(); renderMonitor(); }).catch(()=>{ delete mMedia[q.id]; });
  }
  if(q && q.type==='image'){
    const url = mMedia[q.id];
    const cur = $('mImg').querySelector('img');
    if(url && (!cur || cur.dataset.id!==q.id)){ $('mImg').innerHTML=''; const im=document.createElement('img'); im.src=url; im.dataset.id=q.id; $('mImg').appendChild(im); }
    if(!url) $('mImg').innerHTML='';
  } else $('mImg').innerHTML='';
  // 答え
  $('mAnsT').textContent = q ? (q.answer||'') : '';
  $('mAns').classList.toggle('on', !!(q && M.showAns && q.answer));
  // 押した順
  const ol=$('mOrd'); ol.innerHTML='';
  (M.order||[]).forEach((o,i)=>{
    const li=document.createElement('li'); const jd=(M.judged||{})[o.pid];
    if(o.pid===M.answerer) li.classList.add('ans'); if(jd==='ng') li.classList.add('ng');
    const rk=document.createElement('span'); rk.className='rk'; rk.textContent=i+1;
    const tm=document.createElement('span'); tm.className='tm'; tm.style.background=COLORS[o.team];
    const nm=document.createElement('span'); nm.className='nm'; const nb=document.createElement('b'); nb.textContent=o.name; const ns=document.createElement('small'); ns.textContent=M.teams[o.team]?.name||''; nm.append(nb,ns);
    const df=document.createElement('span'); df.className='df'; df.textContent = jd==='ok'?'⭕':jd==='ng'?'❌':(i===0?'':'+'+(o.dt/1000).toFixed(2)+'秒');
    li.append(rk,tm,nm,df); ol.appendChild(li);
  });
  // 得点
  const sc=$('mScores'); sc.innerHTML='';
  M.teams.slice(0,M.nTeams).forEach((t,i)=>{ const d=document.createElement('div'); d.style.background=COLORS[i];
    const n=document.createElement('span'); n.textContent=t.name; const b=document.createElement('b'); b.textContent=t.score; d.append(n,b); sc.appendChild(d); });
}
function monStatus(){
  const st=$('mStat'); if(!M){ st.textContent='まもなく開始'; return; }
  const a=(M.order||[]).find(o=>o.pid===M.answerer);
  let txt='まもなく開始', bg='var(--st-wait)';
  if(Date.now() < mNgUntil){ txt='不正解…'; bg='var(--st-ng)'; }
  else if(M.phase==='open' && a){ txt=(M.mode==='solo' ? '' : (M.teams[a.team]?.name||'')+'　')+a.name+' さん　回答中'; bg=COLORS[a.team]; }
  else if(M.phase==='open' && (M.order||[]).some(o=>!(M.judged||{})[o.pid] && !(M.locked||[]).includes(o.team))){ txt='判定中…'; bg='var(--st-judge)'; }
  else if(M.phase==='open'){ txt = (M.locked||[]).length ? '受付中（お手つき以外）' : '受付中'; bg='var(--st-open)'; }
  else if(M.phase==='closed'){ if(M.result!=null){ txt=(M.teams[M.result]?.name||'')+'　正解！'; bg='var(--st-reveal)'; } else txt='締め切り'; }
  if(st.textContent!==txt) st.textContent=txt;
  st.style.background=bg;
  monBig(a);
}
// 問題文がないときは、大きな画面に「今起きていること」を大きく出す（始まる前は参加用QR）
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function monBig(a){
  const big=$('mBig'), jn=$('mJoin');
  const noQ = !monQ();
  const before = !M.round && M.phase==='idle';
  jn.classList.toggle('hidden', !before);
  if(before && jn.dataset.room!==room){
    jn.dataset.room=room; $('mJoinCode').textContent=room; $('mJoinQr').innerHTML='';
    const sz=Math.round(Math.max(140, Math.min(innerHeight*.34, innerWidth*.22)));
    try{ new QRCode($('mJoinQr'), { text: joinLink(room), width: sz, height: sz, correctLevel: QRCode.CorrectLevel.L }); }catch(e){}
  }
  let html='';
  if(noQ && !before){
    if(Date.now() < mNgUntil) html='<div class="bt" style="color:#ff8a8e">不正解…</div>';
    else if(M.phase==='open' && a) html = M.mode==='solo' ? `<div class="bl">回答中</div><div class="bt" style="color:${COLORS[a.team]}">${esc(a.name)} さん</div>`
      : `<div class="bl">回答中</div><div class="bt" style="color:${COLORS[a.team]}">${esc(M.teams[a.team]?.name||'')}</div><div class="bs">${esc(a.name)} さん</div>`;
    else if(M.phase==='open') html=`<div class="bl">第${Number(M.round)||0}問</div><div class="bt">${(M.locked||[]).length?'受付中（お手つき以外）':'受付中'}</div>`;
    else if(M.phase==='closed' && M.result!=null) html=`<div class="bl">第${Number(M.round)||0}問</div><div class="bt" style="color:${COLORS[M.result]}">${esc(M.teams[M.result]?.name||'')}</div><div class="bs">正解！</div>`;
    else if(M.phase==='closed') html=`<div class="bl">第${Number(M.round)||0}問</div><div class="bt">締め切り</div>`;
    else html=`<div class="bt">まもなく開始</div>`;
  }
  big.classList.toggle('hidden', !html);
  if(big.dataset.h!==html){ big.dataset.h=html; big.innerHTML=html; }
}
function monTick(){
  if(!M) return;
  monStatus();
  const q = monQ();
  ttsTick(q);
  // 問題文（1文字ずつ）
  const box=$('mText');
  if(!q){ if(box.dataset.k!=='none'){ box.textContent=''; box.dataset.k='none'; } }
  else {
    const mrv = effRv(M);
    const byVoice = voiceShows(q) && !(mrv && mrv.full);
    const n = byVoice ? spoken(q).n : revealCount(mrv, q.text, M.speed);
    const mPaused = byVoice ? !ttsUtt : !!(mrv && mrv.paused!=null);
    const k = q.id+':'+n+':'+mPaused;
    if(box.dataset.k!==k){
      box.dataset.k=k; box.textContent=[...(q.text||'')].slice(0,n).join('');
      const L=[...(q.text||'')].length;
      if(n<L && !mPaused){ const c=document.createElement('span'); c.className='caret'; box.appendChild(c); }
    }
  }
  // 音の問題
  const au = mAudioEl;
  if(au){
    const url = q && q.type==='audio' ? mMedia[q.id] : null;
    if(!url){ if(!au.paused) au.pause(); $('mAudio').classList.remove('play'); return; }
    if(au.dataset.id!==q.id){ au.src=url; au.dataset.id=q.id; }
    const rv=effRv(M), el=revealElapsed(rv)/1000;
    const playing = rv && rv.paused==null && serverNow() >= rv.start && !(au.duration && el >= au.duration);
    if(playing){
      if(au.paused){ try{ au.currentTime = el; }catch(e){} au.play().catch(()=>{}); }
      else if(Math.abs(au.currentTime - el) > .35){ try{ au.currentTime = el; }catch(e){} }
    } else if(!au.paused){ au.pause(); try{ au.currentTime = Math.min(el, au.duration||el); }catch(e){} }
    $('mAudio').classList.toggle('play', !!playing && !au.paused);
  }
}

function renderPlayers(ps){
  if(H && H.mode==='solo'){
    const ent = Object.entries(ps).filter(([pid,p]) => p && String(p.name||'').trim());
    $('hCount').textContent = ent.length ? '（'+ent.length+'人）' : '';
    const box=$('hPlayers'); box.innerHTML='';
    if(!ent.length){ box.textContent='まだいません'; return; }
    ent.sort((a,b)=>(H.solo[a[0]]??99)-(H.solo[b[0]]??99)).forEach(([pid,p]) => {
      const line=document.createElement('div'); const slot=H.solo[pid];
      const c=document.createElement('span'); c.className='chip'; c.style.background=COLORS[slot]||'#888'; c.textContent = slot!=null ? (slot+1)+'番' : '満員'; line.appendChild(c);
      const s=document.createElement('span'); s.style.color='var(--ink)';
      const r = typeof p.rtt==='number' ? (p.rtt/1000).toFixed(2)+'秒' : '計測中';
      s.textContent = String(p.name||'?').slice(0,12)+'（'+r+'）'; if(p.rtt>300) s.style.color='#e5484d'; line.appendChild(s);
      box.appendChild(line);
    });
    return;
  }
  const list = Object.values(ps).filter(p=>p && p.team!=null);
  $('hCount').textContent = list.length ? '（'+list.length+'人）' : '';
  const box=$('hPlayers'); box.innerHTML='';
  if(!list.length){ box.textContent='まだいません'; return; }
  for(let i=0;i<H.nTeams;i++){
    const line=document.createElement('div');
    const c=document.createElement('span'); c.className='chip'; c.style.background=COLORS[i]; c.textContent=H.teams[i].name; line.appendChild(c);
    const mem = list.filter(p=>Number(p.team)===i);
    if(!mem.length){ const s=document.createElement('span'); s.textContent='—'; line.appendChild(s); }
    mem.forEach(p=>{ const s=document.createElement('span'); s.style.color='var(--ink)';
      const r = typeof p.rtt==='number' ? (p.rtt/1000).toFixed(2)+'秒' : '計測中';
      s.textContent = String(p.name||'?').slice(0,12)+'（'+r+'）'; if(p.rtt>300) s.style.color='#e5484d'; line.appendChild(s); });
    box.appendChild(line);
  }
}
// 本番用の早押し問題60問（40問は2026-12-27、20問は2026-12-30に追加。quiz/hayaoshi-questions.md と同じ中身）。[問題, 答え, 解説]
const BUILTIN_Q = [
  ["1973年に発売され、名前はシェイクスピアの悲劇から取られた、黒と白の石を挟んでひっくり返していくボードゲームは何でしょう？", "オセロ", "茨城県出身の長谷川五郎さんが発明し、ツクダから発売されました。今はメガハウスが販売しています。"],
  ["幼いころは今川氏のもとで人質として過ごし、関ヶ原の戦いに勝って江戸幕府を開いた武将は誰でしょう？", "徳川家康", "幼いころの名前は竹千代で、今川家の人質として駿府で過ごしました。静岡市には、その頃の姿の竹千代像があります。"],
  ["オーストラリアの国章にエミューと並んで描かれ、お腹の袋で子どもを育て、大きな後ろ足で跳ねて進む動物は何でしょう？", "カンガルー", "1908年に定められた最初の国章から、カンガルーとエミューが盾を両側から支えています。"],
  ["1994年9月に開港し、大阪湾の泉州沖の海上に作られた、完全24時間運用の空港はどこでしょう？", "関西国際空港（関空）", "泉州沖約5キロメートルの海の上にあり、1期島と2期島の2つの島に分けて造られました。"],
  ["1988年に『火垂るの墓』と同時に公開され、サツキとメイの姉妹が森の不思議な生き物と出会うジブリ映画は何でしょう？", "となりのトトロ", "1988年4月に『火垂るの墓』との2本立てで映画館にかかりました。"],
  ["1770年にドイツのボンで生まれ、耳が聞こえなくなっても作曲を続け、年末によく演奏される『第九』を作った作曲家は誰でしょう？", "ベートーヴェン", "耳が聞こえにくくなっていくことに悩んだ1802年に、「ハイリゲンシュタットの遺書」を書いています。"],
  ["日本で一番長い川は信濃川ですが、流域面積が一番広い川は何でしょう？", "利根川", "流域面積は約1万6840平方キロメートルで日本一、長さは約322キロメートルで信濃川に次ぐ2位です。"],
  ["1958年に安藤百福が発明し、お湯を注いで2分で食べられる世界初のインスタントラーメンとして発売された、日清食品の商品は何でしょう？", "チキンラーメン", "お湯を注ぐとたった2分で食べられるラーメンとして、1958年8月に発売されました。"],
  ["1869年にロシアのメンデレーエフが発表し、今は118の元素が性質ごとに並んでいる表を何というでしょう？", "周期表（元素周期表）", "メンデレーエフが並べたのは、当時知られていた63種類の元素でした。118番まで名前がそろったのは2016年です。"],
  ["1935年にアメリカで発売され、土地を買って家を建て、止まった相手から家賃を取って破産させていくボードゲームは何でしょう？", "モノポリー", "パーカー・ブラザーズが1935年11月5日に「モノポリー」として売り出しました。"],
  ["古代ギリシャの数学者の名前がつき、「3・4・5」の組み合わせでも知られる、直角三角形の辺の長さの関係を表す定理は何でしょう？", "三平方の定理（ピタゴラスの定理）", "3・4・5は、この定理が成り立つ一番小さい整数の組です（3×3＋4×4＝5×5）。"],
  ["1984年に週刊少年ジャンプで連載が始まり、7つ集めるとどんな願いも叶う玉を探す、孫悟空が主人公の漫画は何でしょう？", "ドラゴンボール", "連載は週刊少年ジャンプ1984年51号から1995年25号まで、10年半続きました。"],
  ["1891年にアメリカのネイスミスが考案し、床から3.05メートルの高さのリングにボールを入れ合う、1チーム5人で戦うスポーツは何でしょう？", "バスケットボール", "最初のゴールの高さ3.05メートル（10フィート）は、1891年から今まで変わっていません。"],
  ["1930年にアメリカの天文台で発見され、2006年に惑星から外されて「準惑星」になった天体は何でしょう？", "冥王星", "見つけたのはアメリカの天文学者クライド・トンボーで、1930年2月18日のことでした。"],
  ["『走れメロス』を書いたのは太宰治ですが、『蜘蛛の糸』を書いたのは誰でしょう？", "芥川龍之介", "『蜘蛛の糸』は、1918年7月に出た雑誌『赤い鳥』の創刊号に載りました。"],
  ["1チーム15人で戦う形が基本で、楕円形のボールを前に投げてはいけない、2019年に日本でワールドカップが開かれたスポーツは何でしょう？", "ラグビー", "2019年の日本大会は、ラグビーワールドカップがアジアで開かれた初めての大会です。"],
  ["ジェームズ・キャメロンが監督し、1997年に公開された、豪華客船の沈没を描いた映画は何でしょう？", "タイタニック", "ジェームズ・キャメロンは監督だけでなく、製作・脚本・編集も自分で担当しています。"],
  ["地球からの平均距離は約38万キロメートル、約27.3日で地球のまわりを1周する、地球のただ一つの自然の衛星は何でしょう？", "月", "地球の中心から月の中心までの平均距離は38万4400キロメートルです。"],
  ["大きいものでは体長30メートルほどにもなるヒゲクジラの仲間で、地球上で一番大きな動物は何でしょう？", "シロナガスクジラ", "体長32メートル、体重200トンまで育つことがあります。"],
  ["2024年からの新しい一万円札の肖像は渋沢栄一ですが、新しい千円札の肖像は誰でしょう？", "北里柴三郎", "新しい千円札の裏は葛飾北斎の「神奈川沖浪裏」、新しい五千円札の肖像は津田梅子です。"],
  ["1975年に特許が取られ、もとは「マジックキューブ」という名前でハンガリーで売り出された、6つの面の色をそろえる立体パズルは何でしょう？", "ルービックキューブ", "ハンガリーで1977年に売り出され、多くの人に広まったのは1980年代です。"],
  ["1993年に白神山地とともに日本で初めて世界自然遺産に登録され、樹齢数千年のヤクスギが生える、鹿児島県の島はどこでしょう？", "屋久島", "世界自然遺産の地域は1万747ヘクタールで、島全体の約21％です。"],
  ["1853年にアメリカ東インド艦隊を率いて浦賀沖に来航し、翌年に日米和親条約を結んだ人物は誰でしょう？", "ペリー", "浦賀沖に錨を下ろしたのは1853年7月8日。翌年の日米和親条約では、下田と箱館の2つの港を開くことが決まりました。"],
  ["1964年10月1日、東京オリンピックの開会を前に開業した、東京と新大阪を結ぶ新幹線は何でしょう？", "東海道新幹線", "東京オリンピックの開会を前にして、1964年10月1日に開業しました。"],
  ["1895年にドイツの物理学者が発見し、骨折の診断などの撮影に使われる、物を通り抜ける電磁波を何というでしょう？", "X線（レントゲン線）", "見つけたのはヴュルツブルク大学教授のレントゲンです。今は骨折の診断のほか、CT検査にも使われています。"],
  ["1円玉はアルミニウムでできていますが、10円玉は何という金属でできているでしょう？", "青銅（銅も○）", "1円玉は直径2センチメートル、重さはちょうど1グラムです。"],
  ["1972年10月、中国から上野動物園にカンカンとランランの2頭が贈られ、日本に初めてやって来た、白と黒の模様の動物は何でしょう？", "ジャイアントパンダ", "カンカンとランランが上野動物園に来たのは1972年10月28日で、2頭を見ようと大行列ができました。"],
  ["インドゾウよりはるかに大きな耳を持ち、長い鼻の先に指のような突起が2つある、陸上で一番大きな動物は何でしょう？", "アフリカゾウ", "大きな耳は、体の熱を逃がす放熱器の役目もしています。"],
  ["2013年12月にユネスコ無形文化遺産に登録された、「日本人の伝統的な食文化」という説明がつく言葉は何でしょう？", "和食", "ユネスコの政府間委員会で登録が決まったのは2013年12月4日です。"],
  ["1年に6回開かれ、3月は大阪、7月は名古屋、11月は福岡で行われる、1場所15日間の競技は何でしょう？", "大相撲（相撲）", "1月・5月・9月の場所は、東京の国技館で開かれます。"],
  ["ロンドン郊外で毎年開かれ、芝のコートで行われる、テニスの四大大会の一つは何でしょう？", "ウィンブルドン選手権（全英オープン）", "「全英オープン」とも呼ばれ、ロンドン郊外のウィンブルドンで毎年開かれます。"],
  ["『フィガロの結婚』を作曲したのはモーツァルトですが、バレエ音楽『白鳥の湖』を作曲したのは誰でしょう？", "チャイコフスキー", "『白鳥の湖』はバレエのために作られた音楽で、そのバレエ作品の名前でもあります。"],
  ["パリのルーヴル美術館で、透明度の高い防弾ガラスの奥に飾られている、レオナルド・ダ・ヴィンチが描いた女性の肖像画は何でしょう？", "モナ・リザ", "2019年に、前よりも透明度の高い新しい防弾ガラスに替えられました。"],
  ["1605年に第1部が出版され、騎士道物語を読みすぎて自分を騎士だと思い込んだ男が、従者サンチョ・パンサと旅をする小説は何でしょう？", "ドン・キホーテ", "作者はスペインのセルバンテスで、第1部は1605年に出版されました。"],
  ["1969年10月5日にフジテレビで放送が始まり、「最も長く放送されているテレビアニメ」としてギネス世界記録に認定されている作品は何でしょう？", "サザエさん", "ギネス世界記録の名前は「最も長く放送されているテレビアニメ」で、放送開始は1969年10月5日です。"],
  ["1954年に東宝の映画で初めて登場し、水爆実験によって生まれ、大戸島を襲ったあと東京を火の海にした怪獣は何でしょう？", "ゴジラ", "第1作では、大戸島を襲ったゴジラが本土に上陸し、東京を火の海にします。"],
  ["1985年9月13日に任天堂からファミリーコンピュータ用ソフトとして発売された、マリオが主人公のアクションゲームは何でしょう？", "スーパーマリオブラザーズ", "発売日の1985年9月13日は、昭和60年にあたります。"],
  ["1889年の第4回パリ万国博覧会の目玉として建てられた、鉄でできたパリの塔は何でしょう？", "エッフェル塔", "1889年の完成時の高さは312メートルでした。"],
  ["1969年7月にアポロ11号で月に着陸し、人類で初めて月面を歩いた宇宙飛行士は誰でしょう？", "ニール・アームストロング", "アポロ11号の打ち上げは1969年7月16日、月面に降りたのは7月20日です。"],
  ["752年に大仏の開眼供養が行われ、高さ約15メートルの大仏がある奈良の寺は何でしょう？", "東大寺", "大仏の開眼供養は752年4月9日。大仏の体の重さは約250トンと見積もられています。"],
  ["1983年1月にロンドンのおもちゃ見本市で発表され、スワヒリ語で「建てる」を意味する言葉から名付けられた、54本の木のブロックを積んだ塔から1本ずつ抜いていくゲームは何でしょう？", "ジェンガ", "考えたのは、東アフリカで生まれ、英語とスワヒリ語の両方を話して育ったレスリー・スコットさんです。"],
  ["1583年に石山本願寺の跡地で大坂城を築き始め、1590年に天下統一を果たした、のちに「太閤」と呼ばれる武将は誰でしょう？", "豊臣秀吉", "「太閤」は関白を引退した人の呼び名です。秀吉は甥の秀次に関白を譲ったあとも、太閤として実権を握り続けました。"],
  ["1953年にワトソンとクリックが「二重らせん」の形をしていると発表した、遺伝情報を伝える物質は何でしょう？", "DNA（デオキシリボ核酸）", "2人の論文は、1953年4月25日に科学雑誌『ネイチャー』に載りました。"],
  ["1924年8月1日に開場し、その年が干支の「甲子」だったことから名付けられた、兵庫県西宮市にある球場は何でしょう？", "阪神甲子園球場（甲子園）", "「甲子」は十干と十二支の最初の組み合わせで、60年に一度めぐってきます。完成したときの名前は「甲子園大運動場」でした。"],
  ["首の骨は人間と同じ7個しかないのに、陸上の動物の中で一番背が高い動物は何でしょう？", "キリン", "心臓から脳までの高さの差は約2メートルもあります。"],
  ["1996年2月27日にゲームボーイ用ソフト『赤・緑』が発売され、モンスターを捕まえて育てたり交換したりできるゲームシリーズは何でしょう？", "ポケットモンスター（ポケモン）", "発売日にちなんで、2月27日は「ポケモンデー」として日本記念日協会に認定されています。"],
  ["1905年に俳句雑誌『ホトトギス』で『吾輩は猫である』を発表し、1984年からの千円札の肖像にもなった作家は誰でしょう？", "夏目漱石", "『吾輩は猫である』は、はじめは1回だけの読み切りのつもりで書かれました。漱石の千円札は1984年11月1日に発行が始まりました。"],
  ["1971年にアメリカの理髪師マール・ロビンズが考え、手札が残り1枚になったら名前を宣言する、カードゲームは何でしょう？", "UNO（ウノ）", "最初はロビンズ家がお金を出して5000個を作り、ロビンズの理髪店で売っていました。"],
  ["1912年に初代がルナパークのシンボルタワーとして建てられ、今の塔は1956年完成の2代目、展望台に幸運の神様ビリケンさんがいる、大阪・新世界の塔は何でしょう？", "通天閣", "2代目は1956年10月28日に開業し、高さは約103メートルです。今のビリケンさんは1980年に復活した2代目です。"],
  ["地球のすぐ内側を回り、夕方には「宵の明星」、明け方には「明けの明星」と呼ばれる惑星は何でしょう？", "金星", "水星と金星は、地球より内側を回る「内惑星」です。"],
  ["1962年10月5日にシングル『ラヴ・ミー・ドゥ』でデビューし、1966年に日本武道館で公演した、リヴァプール出身の4人組バンドは何でしょう？", "ビートルズ", "日本武道館の公演は1966年6月30日から7月2日までの3日間で、全部で5回行われました。"],
  ["面積は約670平方キロメートルで、滋賀県の面積の約6分の1を占める、日本で一番大きな湖は何でしょう？", "琵琶湖", "一番深いところは約104メートル、湖岸の長さは約235キロメートルです。"],
  ["1937年4月にスペインの町が爆撃されたことを受けて描かれ、同じ年のパリ万博のスペイン館に展示された、ピカソの大作は何でしょう？", "ゲルニカ", "今はスペイン・マドリードのソフィア王妃芸術センターにあり、1992年からそこで展示されています。"],
  ["岩手県の水沢市（今の奥州市）で生まれ、2018年にエンゼルスでメジャーデビューし、2024年に史上初の「50本塁打・50盗塁」を達成した選手は誰でしょう？", "大谷翔平", "「50本塁打・50盗塁」は、ドジャース移籍1年目の2024年9月19日、マイアミでのマーリンズ戦で達成しました。"],
  ["1966年に江崎グリコが発売し、名前は食べるときの「ポッキン」という音から付けられた、チョコレートがけの細長いお菓子は何でしょう？", "ポッキー", "グリコは「世界で初めてのスティック状チョコレート」として紹介しています。"],
  ["1993年に日本で初めての世界文化遺産の一つとなり、「白鷺城」とも呼ばれる、兵庫県にある城は何でしょう？", "姫路城", "「白鷺城」の名前は、白い漆喰で塗り固めた姿が、羽を広げた白鷺のように見えることからです。"],
  ["1871年に東京と大阪の間で官営の郵便を始め、「郵便の父」と呼ばれ、1円切手の肖像にもなっている人物は誰でしょう？", "前島密", "「郵便」や「切手」という言葉も前島密が選びました。1円切手の図案になったのは1951年からです。"],
  ["1983年4月15日に千葉県浦安市の埋め立て地で開園した、ミッキーマウスたちに会えるテーマパークは何でしょう？", "東京ディズニーランド", "開業1年目の入場者は約1040万人で、目標を達成しました。"],
  ["2020年12月に中国とネパールが、標高を8848.86メートルと共同で発表した、世界で一番高い山は何でしょう？", "エベレスト（チョモランマ）", "それまでの公式の標高は8848メートルでした。"],
  ["都道府県で一番面積が大きいのは北海道ですが、2番目に大きいのはどこでしょう？", "岩手県", "岩手県は約1万5279平方キロメートル、北海道は約8万3457平方キロメートルです。"]
];
const BUILTIN_VER = 2;
const BUILTIN_SIZES = [40, 60];   // 版ごとの問題数（1版＝最初の40問、2版＝20問を追加）
// この端末の「準備した問題」に、まだ足していない版の問題を1回だけ足す（保存済みの問題は消さない。同じ問題文がすでにあれば足さない）。
// 40問が入った端末には、新しい20問だけが入る。新しい部屋を作ると、準備した問題が最初から部屋に入る。消した後にもう一度足されないよう、足したことを覚える。
function seedBuiltinQ(){
  const ver = Number(LS.get('builtinVer', 0)) || 0;
  if(ver >= BUILTIN_VER) return;
  const from = ver > 0 ? BUILTIN_SIZES[Math.min(ver, BUILTIN_SIZES.length) - 1] : 0;
  const list = prepList();
  const have = new Set(list.map(q => String(q && q.text || '').trim()));
  let n = 0;
  BUILTIN_Q.slice(from).forEach(([t,a,note], i) => {
    if(have.has(t)) return;
    list.push({ id: newId() + (from + i).toString(36), type:'text', text:t, answer:a, yomi:'', note, hasMedia:false }); have.add(t); n++;
  });
  if(n && !LS.set('prep', list)) return;   // 保存できなかったときは、次に開いたときにまた試す
  if(n) LS.set('qsT', Date.now());   // クラウド保存につながっている端末では、足した問題をクラウドにも送る（bank.js の hy.qsT）
  LS.set('builtinVer', BUILTIN_VER);
}
seedBuiltinQ();
// ---------- 準備した問題をクラウドに保存（bank.js）。準備画面のパスワードでつながる ----------
const builtinText = new Set(BUILTIN_Q.map(x => x[0]).concat(SAMPLE_Q.map(x => x[0])));
bank = setupBank({
  page: 'hy', box: $('bankBox'), db, fb: { ref, get, set, remove, onValue, tx: (r, fn) => runTransaction(r, fn, { applyLocally: false }) }, signedIn: !!UID, verify: checkPrepPw,
  getQ: () => prepList(),
  setQ(arr){ LS.set('prep', arr); if(prepMode){ Q = arr; renderQList(); } renderPrepLine(); },
  mediaOf: async q => { if(!q.hasMedia) return ''; try{ return (await pmGet(q.id)) || ''; }catch(e){ return ''; } },
  withMedia: async (q, data) => { try{ await pmPut(q.id, data); }catch(e){} return { ...q, hasMedia: true }; },
  isSample: q => q.type === 'text' && builtinText.has(String(q.text || '').trim()) && !tagsOf(q).length,
  keyOf: q => (q.type || 'text') + '|' + String(q.text || '').trim() + '|' + String(q.answer || '').trim(),
  isEditing: () => false
});
// ---------- ルーティング（状態の宣言がすべて済んでから実行） ----------
room = readHash().c;
if(room && !/^[A-Z0-9]{4}$/.test(room)) room = '';   // 部屋コードは英数字4文字だけ（URLに変な文字を入れられても使わない）
if(room){
  if(new URLSearchParams(location.hash.slice(1)).get('h') === '1') LS.set('host.'+room, true);   // h=1 は司会として開く（持ち主の端末だけ）
  isHost = LS.get('host.'+room, false);
  if(readHash().m) startMonitor(); else if(TEST_TAB) startJoin(); else if(isHost) startHost(); else startJoin();
} else {
  const openRoom = c => { LS.set('host.'+c, true); LS.set('lastHostRoom', c); location.hash = 'c=' + c; location.reload(); };
  renderMyRooms(openRoom);
  cleanOldRooms('').then(() => renderMyRooms(openRoom));
  renderPrepLine();
  if(readHash().prep) openPrep(); else show('home');
}
} // boot
