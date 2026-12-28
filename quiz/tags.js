// 問題のタグ（ジャンル分け）と、問題リストの絞り込み（4つのクイズで共通）
// タグは問題ごとに配列で持つ（q.tags = ['アニメ', '90年代']）。入力は「,」「、」かスペースで区切る。

export const normTags = s => {
  const src = Array.isArray(s) ? s.join(',') : String(s || '');
  return [...new Set(src.split(/[,、，\s#＃]+/).map(t => t.normalize('NFKC').trim().slice(0, 20)).filter(Boolean))].slice(0, 12);
};
export const tagsOf = q => normTags(q && q.tags);
const fold = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
const escH = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 問題の行に付けるタグの表示
export const tagChips = q => tagsOf(q).map(t => `<span class="qtag">#${escH(t)}</span>`).join('');

// box：絞り込みの欄を入れる要素。getQ()：問題リスト。textOf(q)：言葉で探すときの対象の文字。onChange()：絞り込みが変わったとき
export function tagBar(box, getQ, textOf, onChange, hint){
  let sel = '', word = '';
  box.innerHTML = '';
  box.className = 'tagbar';
  const inp = document.createElement('input');
  inp.type = 'text'; inp.placeholder = '🔍 タグや言葉で探す'; inp.autocomplete = 'off'; inp.enterKeyHint = 'search';
  const chips = document.createElement('div'); chips.className = 'tagchips';
  box.append(inp, chips);
  inp.addEventListener('input', () => { word = inp.value; onChange(); });
  chips.onclick = e => {
    const b = e.target.closest('button[data-tag]'); if(!b) return;
    sel = b.dataset.tag === sel ? '' : b.dataset.tag; onChange();
  };
  const match = q => {
    if(sel && !tagsOf(q).includes(sel)) return false;
    const w = fold(word).trim();
    if(!w) return true;
    const hay = fold(tagsOf(q).join(' ') + ' ' + textOf(q));
    return w.split(/\s+/).every(x => hay.includes(x));
  };
  function render(){
    const count = new Map();
    getQ().forEach(q => tagsOf(q).forEach(t => count.set(t, (count.get(t) || 0) + 1)));
    if(sel && !count.has(sel)) sel = '';
    const list = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
    box.classList.toggle('hidden', getQ().length < 2 && !list.length);
    chips.innerHTML = list.length
      ? `<button data-tag="" class="${sel ? '' : 'on'}">すべて</button>` + list.map(([t, n]) => `<button data-tag="${escH(t)}" class="${t === sel ? 'on' : ''}">#${escH(t)} <small>${n}</small></button>`).join('')
      : `<span class="muted" style="font-size:12px">${escH(hint || '問題の「編集」でタグを付けると、ここでタグごとに絞り込めます')}</span>`;
  }
  return { match, render, active: () => !!(sel || word.trim()) };
}

