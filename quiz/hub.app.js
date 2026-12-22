// hub.html のスクリプト（インラインのスクリプトを禁止しているため別ファイル）
// ===== クイズの一覧 =====
// 新しいクイズを足すときは、ここに { } を1つ追加するだけでOK（上から順に並びます）
//   name: 表示名 / en: 小さな英字 / url: ページの場所（quiz フォルダからの相対） / desc: 説明 / tags: 目安
const QUIZZES = [
  { name:'早押しクイズ', en:'BUZZER', url:'./',
    desc:'みんなのスマホで早押しをするクイズです。いちばん早く押した人やチームが画面に出ます。',
    tags:['チーム対抗OK','問題は自由'] },
  { name:'歌詞パネルクイズ', en:'LYRICS PANEL', url:'lyrics.html',
    desc:'歌詞の単語が書かれた9枚のパネルを1枚ずつ開き、曲名を当てます。少ない枚数で当てるほど高得点です。',
    tags:['9枚パネル','唱歌・童謡'] },
  { name:'連想ワードクイズ', en:'ASSOCIATION', url:'rensou.html',
    desc:'お題から連想する言葉のパネルを1枚ずつ開き、お題を当てます。最初は遠い言葉、だんだんヒントが近づきます。',
    tags:['9枚パネル','1枚30秒'] },
  { name:'顔当てパネルクイズ', en:'FACE PANEL', url:'face.html',
    desc:'1枚の写真を9マスに分けて1マスずつ開き、だれの顔かを当てます。写真は司会が自分の端末から入れます。',
    tags:['9枚パネル','写真は司会が用意'] },
];

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
document.getElementById('list').innerHTML = QUIZZES.map((q,i) => `
  <a class="q" href="${esc(q.url)}">
    <div class="no">No.${String(i+1).padStart(2,'0')}　${esc(q.en||'')}</div>
    <h2>${esc(q.name)}</h2>
    <p>${esc(q.desc||'')}</p>
    ${(q.tags&&q.tags.length) ? `<div class="tags">${q.tags.map(t=>`<span>${esc(t)}</span>`).join('')}</div>` : ''}
    <div class="go">このクイズで遊ぶ</div>
  </a>`).join('');
