// 정적(읽기 전용) 배포용: 서버 없이 /api/* 요청을 브라우저 안에서 처리해요.
// 일기 데이터는 data.enc(암호화)에 들어 있고, 비밀번호로 이 브라우저 안에서만 풀려요.
(() => {
  const origFetch = window.fetch.bind(window);
  const ALLOWED = 'urimday@gmail.com';
  let DB = null;
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

  async function unlock(password) {
    const buf = new Uint8Array(await (await origFetch('data.enc', { cache: 'no-cache' })).arrayBuffer());
    const salt = buf.slice(0, 16), iv = buf.slice(16, 28), ct = buf.slice(28);
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct); // 비밀번호가 틀리면 여기서 오류
    const text = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    DB = JSON.parse(text);
  }

  window.fetch = async (input, opts = {}) => {
    const u = typeof input === 'string' ? input : input.url;
    if (!u.startsWith('/api/')) return origFetch(input, opts);
    const url = new URL(u, location.href), method = (opts.method || 'GET').toUpperCase(), p = url.pathname;
    if (p === '/api/auth' && method === 'GET') {
      if (!DB && sessionStorage.getItem('pw')) { try { await unlock(sessionStorage.getItem('pw')); } catch { sessionStorage.removeItem('pw'); } }
      return json({ setup: true, authed: !!DB, google: null, allowed: ALLOWED });
    }
    if (p === '/api/auth/login' && method === 'POST') {
      const pw = String(JSON.parse(opts.body || '{}').password || '');
      try { await unlock(pw); sessionStorage.setItem('pw', pw); return json({ ok: true }); }
      catch { return json({ error: '비밀번호가 맞지 않아요.' }, 401); }
    }
    if (p === '/api/auth/logout') { DB = null; sessionStorage.removeItem('pw'); return json({ ok: true }); }
    if (!DB) return json({ error: '로그인이 필요해요.' }, 401);
    if (p === '/api/entries' && method === 'GET') return json(DB.entries);
    const m = p.match(/^\/api\/entries\/([0-9a-f-]{32,36})$/i);
    if (m && method === 'GET') return json({ blocks: DB.pages[m[1].replace(/-/g, '')] || [], edited: false });
    if (m && method === 'PUT') return json({ ok: true }); // 읽기 전용: 저장하지 않고 무시
    return json({ error: '이 화면은 읽기 전용이에요. 글쓰기·수정·삭제는 내 컴퓨터의 일기장에서 해 주세요.' }, 403);
  };

  // 읽기 전용 표시: 글쓰기·수정·삭제·편집 도구를 숨기고 본문은 고칠 수 없게
  document.documentElement.classList.add('readonly');
  const st = document.createElement('style');
  st.textContent = `.readonly #write,.readonly .acts,.readonly .toolbar,.readonly .hint{display:none!important}
.readonly .blk input[type=checkbox]{pointer-events:none}`;
  document.head.appendChild(st);
  new MutationObserver(() => document.querySelectorAll('.blk textarea:not([readonly])').forEach(t => t.readOnly = true))
    .observe(document.documentElement, { childList: true, subtree: true });
})();
