const $app = document.getElementById('app');
const $search = document.getElementById('search');
let entries = [];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = async (url, opts) => {
  const r = await fetch(url, opts);
  const j = await r.json();
  if (r.status === 401 && !url.startsWith('/api/auth')) { showLogin(true); throw new Error(j.error || '로그인이 필요해요.'); }
  if (!r.ok) throw new Error(j.error || '오류가 발생했어요');
  return j;
};
/* ---------- 로그인 ---------- */
async function showLogin(setupKnown) {
  document.body.classList.add('locked');
  entries = []; composing = false; editId = null;
  let st = { setup: true };
  try { st = await api('/api/auth'); } catch {}
  if (st.google) return showGoogleLogin(st);
  $app.innerHTML = `<form class="cover" id="loginForm" autocomplete="on">
    <div class="cover-ribbon"></div>
    <div class="cover-emblem">🕯️</div>
    <h1>신부의 일기</h1>
    <p class="cover-sub">${st.setup ? '비밀번호를 입력하면 일기장이 열려요' : '처음이에요. 앞으로 사용할 비밀번호를 정해 주세요'}</p>
    <input id="uid" type="text" value="${esc(st.allowed || '')}" placeholder="아이디 (이메일)" autocomplete="username" spellcheck="false">
    <input id="pw" type="password" placeholder="${st.setup ? '비밀번호' : '새 비밀번호 (4자 이상)'}" autocomplete="${st.setup ? 'current-password' : 'new-password'}" autofocus>
    <button class="cover-btn" type="submit">${st.setup ? '일기장 열기' : '비밀번호 정하고 열기'}</button>
    <div class="cover-err" id="loginErr"></div>
  </form>`;
  const f = document.getElementById('loginForm'), pw = document.getElementById('pw');
  pw.focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: document.getElementById('uid').value, password: pw.value }) });
      document.body.classList.remove('locked');
      if (location.hash === '#/list') route(); else location.hash = '#/list'; // 로그인 후 펼침 화면
    } catch (err) { document.getElementById('loginErr').textContent = err.message; pw.select(); }
  };
}
function showGoogleLogin(st) {
  $app.innerHTML = `<div class="cover">
    <div class="cover-ribbon"></div><div class="cover-emblem">🕯️</div>
    <h1>신부의 일기</h1>
    <p class="cover-sub">Google 계정으로 로그인하면 일기장이 열려요<br><b>${esc(st.allowed)}</b></p>
    <div id="gbtn" class="gbtn"></div>
    <div class="cover-err" id="loginErr"></div></div>`;
  const init = () => {
    google.accounts.id.initialize({
      client_id: st.google, login_hint: st.allowed, auto_select: false,
      callback: async (resp) => {
        try {
          await api('/api/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: resp.credential }) });
          document.body.classList.remove('locked');
          if (location.hash === '#/list') route(); else location.hash = '#/list';
        } catch (err) { document.getElementById('loginErr').textContent = err.message; }
      },
    });
    google.accounts.id.renderButton(document.getElementById('gbtn'), { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with', locale: 'ko', width: 280 });
  };
  if (window.google?.accounts?.id) return init();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = init;
  s.onerror = () => { document.getElementById('loginErr').textContent = '구글 로그인 스크립트를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'; };
  document.head.appendChild(s);
}
async function logout() {
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
  await fetch('/api/auth/logout', { method: 'POST' });
  location.hash = '#/'; showLogin();
}
const fmtDate = (d) => { const x = new Date(d); return isNaN(x) ? '' : x.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }); };
const showErr = (e) => { $app.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; };

/* ---------- 목록 ---------- */
async function loadList(refresh) {
  $app.innerHTML = '<div class="msg">Notion에서 일기를 불러오는 중…</div>';
  try { entries = await api('/api/entries' + (refresh ? '?refresh=1' : '')); } catch (e) { return showErr(e); }
  renderList();
}
let spreadId = null; // 왼쪽 쪽에 펼쳐진 일기
let PAGE_SIZE = +localStorage.getItem("pageSize") || 50;
let listPage = 0, lastQ = '';
function pagerHtml(pages) {
  if (pages < 2) return '';
  // 1 … 현재 주변 … 마지막
  const nums = [...new Set([0, listPage - 1, listPage, listPage + 1, pages - 1].filter(n => n >= 0 && n < pages))].sort((a, b) => a - b);
  let h = `<div class="lp"><button data-p="${listPage - 1}" ${listPage ? '' : 'disabled'}>◀</button>`, prev = -1;
  for (const n of nums) {
    if (n - prev > 1) h += '<span class="gap">…</span>';
    h += `<button data-p="${n}" class="${n === listPage ? 'on' : ''}">${n + 1}</button>`; prev = n;
  }
  return h + `<button data-p="${listPage + 1}" ${listPage < pages - 1 ? '' : 'disabled'}>▶</button></div>`;
}
// 검색: 제목·이름 + 날짜. 날짜는 "2026", "2026-11", "2026.11", "2026년 11월", "11월", "11월 28일", "11-28", "28일" 모두 가능
function searchMatcher(q) {
  if (!q) return () => true;
  const nq = q.replace(/\s+/g, '').replace(/[./]/g, '-');            // 공백 제거, 2026.11 → 2026-11
  const re = new RegExp((/^\d/.test(nq) ? '(?<!\\d)' : '') + nq.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); // 1월이 11월에 걸리지 않게
  return (e) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(e.date || '');
    const dates = m ? `${m[1]}-${m[2]}-${m[3]} ${m[1]}년${+m[2]}월${+m[3]}일 ${m[1]}년${m[2]}월${m[3]}일 ${+m[2]}월 ${m[2]}월` : '';
    return re.test(dates.replace(/ /g, '|')) || re.test(((e.title || '') + (e.label || '')).toLowerCase().replace(/\s+/g, ''));
  };
}
function renderList(keepPage) {
  const q = $search.value.trim().toLowerCase();
  const list = entries.filter(searchMatcher(q));
  if (!list.length) { $app.innerHTML = '<div class="msg">일기가 없어요.</div>'; return; }
  if (q !== lastQ) { lastQ = q; listPage = 0; }
  const pages = Math.ceil(list.length / PAGE_SIZE);
  if (keepPage === 'current') { const i = list.findIndex(e => e.id === curId); if (i >= 0) listPage = Math.floor(i / PAGE_SIZE); }
  listPage = Math.min(Math.max(listPage, 0), pages - 1);
  const slice = list.slice(listPage * PAGE_SIZE, (listPage + 1) * PAGE_SIZE);
  const sizeSel = `<select id="psize" title="한 번에 볼 개수">${[10, 20, 30, 50, 100].map(n => `<option value="${n}"${n === PAGE_SIZE ? ' selected' : ''}>${n}개씩</option>`).join('')}</select>`;
  let html = `<div class="lhead"><span class="date">총 ${list.length}편 · ${listPage * PAGE_SIZE + 1}–${listPage * PAGE_SIZE + slice.length}번째</span>${sizeSel}</div>` + pagerHtml(pages), month = '';
  for (const e of slice) {
    const d = new Date(e.date);
    const m = isNaN(d) ? '날짜 없음' : `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
    if (m !== month) { month = m; html += `<div class="month">${m}</div>`; }
    html += `<div class="entry${e.id === (spreadId || entries[0].id) ? ' sel' : ''}" data-id="${e.id}" role="button" tabindex="0">
      <div class="day"><b>${isNaN(d) ? '-' : d.getDate()}</b><span>${isNaN(d) ? '' : '일월화수목금토'[d.getDay()]}</span></div>
      <div class="emain"><div class="trow"><div class="t ${e.title ? '' : 'empty'}">${esc(e.title || '(제목 없음)')}</div><span class="acts"><button data-act="edit" title="수정">수정</button><button data-act="del" title="삭제">삭제</button></span></div><div class="l">${esc(e.label)}</div></div></div>`;
  }
  $app.innerHTML = '<div class="spread"><aside class="leftpage" id="leftpage"><div class="msg">최근 일기를 펼치는 중…</div></aside><section class="rightpage">' + html + pagerHtml(pages) + '</section></div>';
  fillLeftPage();
  // 목록에서 일기를 고르면 이동하지 않고 왼쪽에 펼쳐 보여준다
  $app.querySelectorAll('.rightpage .entry').forEach(a => a.onclick = async (ev) => {
    ev.preventDefault();
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') return startEdit(a.dataset.id);
    if (act === 'del') return deleteEntry(a.dataset.id);
    flushSave(); // 편집 중이던 일기를 먼저 저장
    composing = false; editId = null;
    spreadId = a.dataset.id;
    $app.querySelectorAll('.entry.sel').forEach(x => x.classList.remove('sel'));
    a.classList.add('sel');
    fillLeftPage(true);
  });
  document.getElementById('psize').onchange = (ev) => { PAGE_SIZE = +ev.target.value; localStorage.setItem('pageSize', PAGE_SIZE); listPage = 0; renderList(); };
  $app.querySelectorAll('.lp button').forEach(b => b.onclick = () => { listPage = +b.dataset.p; renderList(); window.scrollTo(0, 0); });
}

// 읽기 전용으로 일기 본문 그리기
function staticBlocks(list) {
  let n = 0, h = '';
  for (const b of list) {
    n = b.type === 'ol' ? n + 1 : 0;
    const kids = b.children && b.children.length ? '<div class="skids">' + staticBlocks(b.children) + '</div>' : '';
    const t = esc(b.text);
    if (b.type === 'toggle') h += '<details class="sb" open><summary>' + t + '</summary>' + kids + '</details>';
    else if (b.type === 'todo') h += '<div class="sb todo' + (b.checked ? ' done' : '') + '"><span class="g">' + (b.checked ? '☑' : '☐') + '</span><span>' + t + '</span></div>' + kids;
    else if (b.type === 'ul') h += '<div class="sb"><span class="g">•</span><span>' + t + '</span></div>' + kids;
    else if (b.type === 'ol') h += '<div class="sb"><span class="g num">' + n + '.</span><span>' + t + '</span></div>' + kids;
    else if (/^h[123]$/.test(b.type)) h += '<div class="sb ' + b.type + '"><span>' + t + '</span></div>' + kids;
    else h += '<div class="sb"><span>' + (t || '&nbsp;') + '</span></div>' + kids;
  }
  return h;
}
async function fillLeftPage(turn) {
  const box = document.getElementById('leftpage');
  const e = entries.find(x => x.id === spreadId) || entries[0];
  if (!box) return;
  if (composing) return mountComposer(box);
  if (!e) return;
  const mine = e.id; // 빠르게 연달아 고를 때 마지막 선택만 반영
  try {
    const data = await api('/api/entries/' + e.id);
    if (!document.getElementById('leftpage') || (spreadId || entries[0].id) !== mine) return;
    box.scrollTop = 0;
    if (turn) { box.classList.remove('flipin'); void box.offsetWidth; box.classList.add('flipin'); }
    // 왼쪽 쪽에서 바로 편집: 같은 편집기를 이 자리에 붙인다
    curId = e.id; focusPath = null;
    blocks = data.blocks.length ? data.blocks : [mk()];
    box.innerHTML = '<div class="date">' + esc(fmtDate(e.date)) + '</div><h2 class="ltitle">' + esc(e.title || '(제목 없음)') + '</h2><div class="label">' + esc(e.label) + (e.note ? ' · ' + esc(e.note) : '') + '</div>'
      + '<div class="toolbar"><button data-t="p">본문</button><button data-t="todo">☑ 체크박스</button><button data-t="toggle">▸ 토글</button><button data-t="ul">• 점 목록</button><button data-t="ol">1. 숫자 목록</button><button data-t="h2">제목</button><span class="status" id="status"></span></div>'
      + '<div id="editor"></div><div class="hint">Enter 새 줄 · Tab 들여쓰기 / Shift+Tab 내어쓰기 · 줄 시작에 <code>- </code> 점, <code>1. </code> 숫자, <code>[] </code> 체크박스, <code>&gt; </code> 토글</div>';
    box.querySelector('.toolbar').addEventListener('mousedown', (ev) => {
      const t = ev.target.dataset?.t; if (!t) return;
      ev.preventDefault();
      if (!focusPath) return;
      const b = getBlock(focusPath);
      b.type = t; if (t === 'toggle' && b.open === undefined) b.open = true;
      changed(); render(focusPath);
    });
    render();
  } catch (err) { box.innerHTML = '<div class="msg err">' + esc(err.message) + '</div>'; }
}

/* ---------- 글쓰기 ---------- */
let composing = false;
const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
let editId = null; // 수정 중인 일기 id (null이면 새 글)
function startCompose() {
  flushSave();
  composing = true; editId = null;
  if (location.hash !== '#/list') location.hash = '#/list'; // route()가 목록을 그리고 왼쪽에 글쓰기 폼을 붙인다
  else renderList();
}
function startEdit(id) { // 목록의 [수정]: 왼쪽에서 일자·제목·본문 수정
  flushSave();
  composing = true; editId = id;
  if (location.hash !== '#/list') location.hash = '#/list'; else renderList();
}
async function deleteEntry(id) {
  const e = entries.find(x => x.id === id); if (!e) return;
  if (!confirm('"' + (e.title || e.label || '제목 없음') + '" 일기를 삭제할까요?\n(이 앱의 목록에서만 사라지고 Notion 원본은 그대로예요)')) return;
  try {
    await api('/api/entries/' + id, { method: 'DELETE' });
    entries = entries.filter(x => x.id !== id);
    if (spreadId === id || curId === id) { spreadId = null; curId = null; composing = false; editId = null; }
    if (!entries.length) { $app.innerHTML = '<div class="msg">일기가 없어요.</div>'; return; }
    renderList();
  } catch (err) { alert('삭제하지 못했어요: ' + err.message); }
}
async function mountComposer(box) {
  curId = null; focusPath = null; blocks = [mk()];
  const ed = editId && entries.find(x => x.id === editId);
  if (editId && !ed) { composing = false; editId = null; }
  if (ed) {
    try { const data = await api('/api/entries/' + ed.id); blocks = data.blocks.length ? data.blocks : [mk()]; }
    catch (err) { box.innerHTML = '<div class="msg err">' + esc(err.message) + '</div>'; return; }
  }
  box.innerHTML = '<div class="composer-head"><b>' + (ed ? '✏️ 일기 수정' : '✏️ 새 일기') + '</b><span class="status" id="status"></span></div>'
    + '<div class="cfield"><label>일자</label><input type="date" id="cDate" value="' + esc(ed ? String(ed.date).slice(0, 10) : todayStr()) + '"></div>'
    + '<div class="cfield"><label>제목</label><input type="text" id="cTitle" placeholder="제목을 입력하세요" maxlength="200" value="' + esc(ed ? ed.title : '') + '"></div>'
    + '<div class="toolbar"><button data-t="p">본문</button><button data-t="todo">☑ 체크박스</button><button data-t="toggle">▸ 토글</button><button data-t="ul">• 점 목록</button><button data-t="ol">1. 숫자 목록</button><button data-t="h2">제목</button></div>'
    + '<div id="editor"></div>'
    + '<div class="cactions"><button class="btn primary" id="cSave">저장</button><button class="btn" id="cCancel">취소</button></div>';
  box.querySelector('.toolbar').addEventListener('mousedown', (ev) => {
    const t = ev.target.dataset?.t; if (!t || !focusPath) return;
    ev.preventDefault();
    const b = getBlock(focusPath);
    b.type = t; if (t === 'toggle' && b.open === undefined) b.open = true;
    render(focusPath);
  });
  render();
  document.getElementById('cTitle').focus();
  document.getElementById('cCancel').onclick = () => { composing = false; editId = null; renderList('current'); };
  document.getElementById('cSave').onclick = async () => {
    const date = document.getElementById('cDate').value || todayStr();
    const title = document.getElementById('cTitle').value.trim();
    const body = blocks.filter(b => b.text || b.children.length);
    if (!title && !body.length) { document.getElementById('status').textContent = '제목이나 내용을 입력해 주세요'; return; }
    try {
      if (ed) { // 수정 저장: 제목·일자 + 본문
        const hdr = { 'Content-Type': 'application/json' };
        await api('/api/entries/' + ed.id + '/meta', { method: 'PUT', headers: hdr, body: JSON.stringify({ title, date }) });
        await api('/api/entries/' + ed.id, { method: 'PUT', headers: hdr, body: JSON.stringify({ blocks: body }) });
        ed.title = title; ed.date = date; ed.year = +date.slice(0, 4);
        entries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created || 0) - (a.created || 0));
        composing = false; editId = null; spreadId = ed.id; curId = ed.id;
        return renderList('current');
      }
      const entry = await api('/api/entries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, title, blocks: body }) });
      entries.push(entry);
      entries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created || 0) - (a.created || 0));
      composing = false; spreadId = entry.id; curId = entry.id;
      renderList('current');
    } catch (err) { document.getElementById('status').textContent = '저장 실패: ' + err.message; }
  };
}

/* ---------- 편집기 ---------- */
let blocks = [], curId = null, focusPath = null, saveTimer = null;
const mk = (type = 'p', text = '') => ({ type, text, checked: false, open: type === 'toggle' ? true : undefined, children: [] });
const getList = (path) => path.slice(0, -1).reduce((l, i) => l[i].children, blocks);
const getBlock = (path) => getList(path)[path[path.length - 1]];

let turnDir = null; // 'next'(최신 쪽으로) | 'prev'(과거 쪽으로) — 넘기는 방향
async function openEntry(id) {
  const dir = turnDir; turnDir = null;
  curId = id; spreadId = id; // 편집하던 일기가 목록으로 돌아와도 왼쪽에 펼쳐지게
  if (!dir) $app.innerHTML = '<div class="msg">불러오는 중…</div>';
  try {
    if (!entries.length) entries = await api('/api/entries');
    const data = await api('/api/entries/' + id);
    blocks = data.blocks.length ? data.blocks : [mk()];
  } catch (e) { return showErr(e); }
  const e = entries.find(x => x.id === id) || {};
  const idx = entries.findIndex(x => x.id === id);
  const newer = entries[idx - 1], older = entries[idx + 1];
  window.scrollTo(0, 0);
  $app.innerHTML = `
    <div class="page${dir ? ' turn-in-' + dir : ''}" id="page">
    <div class="bar">
      <span class="pager">
        <button class="btn" id="goOlder" ${older ? '' : 'disabled'} title="이전 일기 (←)">◀ 이전</button>
        <span class="date">${idx + 1 > 0 ? entries.length - idx + ' / ' + entries.length : ''}</span>
        <button class="btn" id="goNewer" ${newer ? '' : 'disabled'} title="다음 일기 (→)">다음 ▶</button>
      </span>
      <a class="btn" href="#/list">☰ 목록</a></div>
    <div class="date" id="dt">${esc(fmtDate(e.date))}</div>
    <h1 class="title">${esc(e.title || '(제목 없음)')}</h1>
    <div class="label">${esc(e.label)}${e.note ? ' · ' + esc(e.note) : ''}</div>
    <div class="paper">
      <div class="toolbar">
        <button data-t="p">본문</button><button data-t="todo">☑ 체크박스</button><button data-t="toggle">▸ 토글</button>
        <button data-t="ul">• 점 목록</button><button data-t="ol">1. 숫자 목록</button>
        <button data-t="h2">제목</button>
        <span class="status" id="status"></span>
      </div>
      <div id="editor"></div>
      <div class="hint">Enter 새 줄 · Tab 들여쓰기 / Shift+Tab 내어쓰기 · 줄 시작에 <code>- </code> 점, <code>1. </code> 숫자, <code>[] </code> 체크박스, <code>&gt; </code> 토글</div>
    </div></div>`;
  document.getElementById('goOlder').onclick = () => turnTo(older, 'prev');
  document.getElementById('goNewer').onclick = () => turnTo(newer, 'next');
  document.querySelector('.toolbar').addEventListener('mousedown', (ev) => {
    const t = ev.target.dataset?.t; if (!t) return;
    ev.preventDefault();
    if (!focusPath) return;
    const b = getBlock(focusPath);
    b.type = t; if (t === 'toggle' && b.open === undefined) b.open = true;
    changed(); render(focusPath);
  });
  render();
}

function render(focus) {
  const ed = document.getElementById('editor');
  ed.innerHTML = '';
  ed.appendChild(renderList2(blocks, []));
  if (focus) focusAt(focus);
}
function renderList2(list, base) {
  const wrap = document.createElement('div');
  let n = 0;
  list.forEach((b, i) => {
    const path = [...base, i];
    n = b.type === 'ol' ? n + 1 : 0;
    const row = document.createElement('div');
    row.className = `blk ${b.type}${b.type === 'todo' && b.checked ? ' done' : ''}`;
    const gut = document.createElement('div'); gut.className = 'gut';
    if (b.type === 'todo') {
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = b.checked;
      cb.onchange = () => { b.checked = cb.checked; row.classList.toggle('done', cb.checked); changed(); };
      gut.appendChild(cb);
    } else if (b.type === 'ul') gut.textContent = '•';
    else if (b.type === 'ol') { gut.className = 'gut num'; gut.textContent = n + '.'; }
    else if (b.type === 'toggle') {
      gut.className = 'gut tog' + (b.open ? ' open' : ''); gut.textContent = '▶';
      gut.onclick = () => { b.open = !b.open; changed(); render(); };
    }
    const ta = document.createElement('textarea');
    ta.rows = 1; ta.value = b.text; ta.dataset.path = path.join('.');
    ta.placeholder = i === 0 && !base.length && list.length === 1 ? '여기에 일기를 써 보세요…' : '';
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', () => handleInput(ta, path, fit));
    ta.addEventListener('keydown', (ev) => handleKey(ev, ta, path));
    ta.addEventListener('focus', () => { focusPath = path; });
    row.append(gut, ta);
    wrap.appendChild(row);
    new ResizeObserver(() => { if (ta.clientWidth) fit(); }).observe(ta); // 너비가 정해지면(레이아웃 후) 높이 재계산
    if (b.children.length && (b.type !== 'toggle' || b.open)) {
      const kids = renderList2(b.children, path); kids.className = 'kids'; wrap.appendChild(kids);
    }
  });
  return wrap;
}
function focusAt(path, end = true) {
  const ta = document.querySelector(`textarea[data-path="${path.join('.')}"]`);
  if (!ta) return;
  ta.focus();
  const p = end ? ta.value.length : 0; ta.setSelectionRange(p, p);
}
const SHORTCUTS = [[/^(?:-|\*|•) /, 'ul'], [/^\d+[.)] /, 'ol'], [/^\[ ?\] /, 'todo'], [/^> /, 'toggle']];
function handleInput(ta, path, fit) {
  const b = getBlock(path);
  fit();
  if (b.type === 'p' || b.type === 'h1' || b.type === 'h2' || b.type === 'h3') {
    for (const [re, t] of SHORTCUTS) {
      if (re.test(ta.value)) { b.type = t; b.text = ta.value.replace(re, ''); if (t === 'toggle') b.open = true; changed(); return render(path); }
    }
  }
  b.text = ta.value; changed();
}
function handleKey(ev, ta, path) {
  const b = getBlock(path), list = getList(path), idx = path[path.length - 1];
  if (ev.isComposing) return; // 한글 조합 중에는 무시
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    if (!b.text && b.type !== 'p') { // 빈 줄에서 Enter → 목록 끝내기(본문으로)
      if (path.length > 1) return outdent(path);
      b.type = 'p'; changed(); return render(path);
    }
    const nt = ['todo', 'ul', 'ol'].includes(b.type) ? b.type : 'p';
    const nb = mk(nt);
    if (b.type === 'toggle' && b.open) { b.children.unshift(mk('p')); changed(); return render([...path, 0]); }
    list.splice(idx + 1, 0, nb); changed(); render([...path.slice(0, -1), idx + 1]);
  } else if (ev.key === 'Tab') {
    ev.preventDefault();
    if (ev.shiftKey) return outdent(path);
    if (!idx) return;
    const prev = list[idx - 1]; list.splice(idx, 1); prev.children.push(b);
    if (prev.type === 'toggle') prev.open = true;
    changed(); render([...path.slice(0, -1), idx - 1, prev.children.length - 1]);
  } else if (ev.key === 'Backspace' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
    if (b.type !== 'p') { ev.preventDefault(); b.type = 'p'; changed(); render(path); }
    else if (!b.text && (list.length > 1 || path.length > 1)) {
      ev.preventDefault();
      if (b.children.length) return;
      list.splice(idx, 1); changed();
      const target = idx > 0 ? lastDescendant([...path.slice(0, -1), idx - 1]) : path.slice(0, -1);
      render(target.length ? target : [0]);
    }
  } else if (ev.key === 'ArrowUp' && ta.selectionStart === 0) {
    const all = [...document.querySelectorAll('#editor textarea')], i = all.indexOf(ta);
    if (i > 0) { ev.preventDefault(); all[i - 1].focus(); }
  } else if (ev.key === 'ArrowDown' && ta.selectionEnd === ta.value.length) {
    const all = [...document.querySelectorAll('#editor textarea')], i = all.indexOf(ta);
    if (i < all.length - 1) { ev.preventDefault(); all[i + 1].focus(); }
  }
}
function lastDescendant(path) {
  const b = getBlock(path);
  return b.children.length && (b.type !== 'toggle' || b.open) ? lastDescendant([...path, b.children.length - 1]) : path;
}
function outdent(path) {
  if (path.length < 2) return;
  const list = getList(path), idx = path[path.length - 1], parentPath = path.slice(0, -1);
  const [b] = list.splice(idx, 1);
  const pl = getList(parentPath), pi = parentPath[parentPath.length - 1];
  pl.splice(pi + 1, 0, b);
  changed(); render([...parentPath.slice(0, -1), pi + 1]);
}

/* ---------- 자동 저장 ---------- */
let pendingSave = null;
async function doSave() {
  if (!pendingSave) return;
  const { id, snapshot } = pendingSave; pendingSave = null;
  try {
    await api('/api/entries/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: snapshot });
    const s = document.getElementById('status'); if (s && id === curId) s.textContent = '저장됨 ✓';
  } catch (e) { const s = document.getElementById('status'); if (s) s.textContent = '저장 실패: ' + e.message; }
}
function flushSave() { clearTimeout(saveTimer); doSave(); } // 장을 넘기기 전에 바로 저장
function changed() {
  if (composing) { const st = document.getElementById('status'); if (st) st.textContent = '작성 중 (저장 버튼을 눌러 주세요)'; return; }
  const st = document.getElementById('status'); if (st) st.textContent = '저장 중…';
  clearTimeout(saveTimer);
  pendingSave = { id: curId, snapshot: JSON.stringify({ blocks }) };
  saveTimer = setTimeout(doSave, 600);
}

/* ---------- 라우팅 ---------- */
// 일기장 넘기기: 현재 장을 접어 넘긴 뒤 다음 장을 펼친다
function turnTo(target, dir) {
  if (!target || turning) return;
  turning = true;
  flushSave();
  const pg = document.getElementById('page');
  if (pg) pg.classList.add('turn-out-' + dir);
  setTimeout(() => { turning = false; turnDir = dir; location.hash = '#/e/' + target.id; }, 260);
}
let turning = false;
document.addEventListener('keydown', (ev) => {
  if (!/^#\/e\//.test(location.hash) || ev.isComposing) return;
  const t = ev.target.tagName;
  if (t === 'TEXTAREA' || t === 'INPUT') return;
  const i = entries.findIndex(x => x.id === curId);
  if (ev.key === 'ArrowLeft') turnTo(entries[i + 1], 'prev');
  if (ev.key === 'ArrowRight') turnTo(entries[i - 1], 'next');
});
let sx = 0, sy = 0;
document.addEventListener('touchstart', (ev) => { sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; }, { passive: true });
document.addEventListener('touchend', (ev) => {
  if (!/^#\/e\//.test(location.hash)) return;
  const dx = ev.changedTouches[0].clientX - sx, dy = ev.changedTouches[0].clientY - sy;
  if (Math.abs(dx) < 80 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  const i = entries.findIndex(x => x.id === curId);
  if (dx < 0) turnTo(entries[i - 1], 'next'); else turnTo(entries[i + 1], 'prev');
});

async function route() {
  const h = location.hash;
  const m = h.match(/^#\/e\/([0-9a-f-]+)/i);
  if (m) return openEntry(m[1]);
  if (h === '#/list') { if (entries.length) return renderList('current'); await loadList(); return; }
  // 첫 화면: 왼쪽에 최근 일기, 오른쪽에 목록이 있는 펼침 화면
  location.replace('#/list');
}
$search.addEventListener('input', () => { if (location.hash !== '#/list') location.hash = '#/list'; else renderList(); });
document.getElementById('write').onclick = startCompose;
document.querySelector('.brand').addEventListener('click', async (e) => { // 제목을 누르면 ↻ 새로 불러오기 때와 같은 목록 펼침 화면 (로컬 DB 기준)
  e.preventDefault();
  composing = false; editId = null; spreadId = null; entries = [];
  if (location.hash !== '#/list') location.hash = '#/list'; // route()가 목록을 불러와 그린다
  else await loadList();
});
document.getElementById('logout').onclick = logout;
window.addEventListener('hashchange', () => { if (!document.body.classList.contains('locked')) route(); });
(async function boot() {
  let st = { authed: false };
  try { st = await api('/api/auth'); } catch {}
  if (st.authed) route(); else showLogin();
})();
