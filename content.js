(() => {
  const MEDIA_SELECTOR = 'img, video';
  const BTN_CLASS = 'ips-btn';
  const MIN_SIZE = 150; // 이보다 작은 그림(프로필 사진, 댓글 속 그림 등)에는 버튼을 붙이지 않는다.
  // 게시물 주소: /p/코드/, /reel/코드/, /reels/코드/, /계정/p/코드/ ...
  const POST_RE = /\/(?:p|reel|reels|tv)\/(?!audio\/)([A-Za-z0-9_-]{5,})/;
  // 계정 이름이 아닌 첫 경로들
  const RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'direct', 'accounts', 'stories', 'about', 'legal']);

  const ICON_DOWNLOAD =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0l-4.5-4.5M12 14l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_DONE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_FAIL =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

  // ---- 게시물 데이터 ----
  // hook.js가 인스타그램의 게시물 데이터에서 읽어 보내 준 정보.
  const MAX_POSTS = 3000;
  const posts = new Map(); // 게시물 코드 -> { code, user, items: [{ kind, url, keys }] } (items는 게시물 안의 순서대로)
  const byKey = new Map(); // 사진 파일 이름 -> { code, index }

  const str = (v) => (typeof v === 'string' ? v : '');

  function addPost(raw) {
    if (!raw || typeof raw.code !== 'string' || !POST_RE.test(`/p/${raw.code}`) || !Array.isArray(raw.items)) return;
    const items = raw.items.map((it) => {
      if (!it || !IPS.isMediaUrl(it.url)) return null;
      return {
        kind: it.kind === 'video' ? 'video' : 'photo',
        url: it.url,
        hd: it.kind === 'video' ? IPS.cleanHd(it.hd) : null, // 고화질 동영상 (영상·소리가 따로 온다)
        keys: Array.isArray(it.keys) ? it.keys.filter((k) => typeof k === 'string' && k) : [],
      };
    });
    if (!items.some(Boolean)) return;
    posts.delete(raw.code);
    posts.set(raw.code, { code: raw.code, user: str(raw.user), items });
    items.forEach((it, index) => {
      if (it) for (const key of it.keys) byKey.set(key, { code: raw.code, index });
    });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ips-hook' || !Array.isArray(e.data.posts)) return;
    for (const raw of e.data.posts) addPost(raw);
    while (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
    while (byKey.size > MAX_POSTS * 20) byKey.delete(byKey.keys().next().value);
    schedule(); // 데이터가 늦게 도착한 사진·동영상에 버튼을 붙인다.
  });
  window.postMessage({ source: 'ips-content', type: 'ready' }, location.origin);

  // 사진 파일 이름으로 게시물과 순번을 찾는다.
  function lookupKey(key) {
    const hit = key && byKey.get(key);
    const post = hit && posts.get(hit.code);
    const item = post && post.items[hit.index];
    return item ? { post, index: hit.index, item } : null;
  }

  // ---- 화면에서 게시물 정보 찾기 (데이터와 짝짓지 못했을 때 쓴다) ----
  function codeFromPath(path) {
    const m = POST_RE.exec(path || '');
    return m ? m[1] : '';
  }

  // 사진·동영상이 속한 게시물의 코드
  function findCode(el) {
    // 게시물을 겹쳐 띄운 창에서는 주소창이 그 게시물 주소다.
    if (el.closest('[role="dialog"]')) {
      const code = codeFromPath(location.pathname);
      if (code) return code;
    }
    // 피드: 게시물 안의 게시물 링크 (작성 시각 링크 등)
    const article = el.closest('article');
    if (article) {
      for (const a of article.querySelectorAll('a[href]')) {
        const code = codeFromPath(a.getAttribute('href'));
        if (code) return code;
      }
    }
    // 게시물 페이지, 릴스 페이지
    if (el.closest('main, [role="dialog"]')) return codeFromPath(location.pathname);
    return '';
  }

  // 게시물을 올린 계정 (데이터에 없을 때 화면에서 찾는다)
  function findHandle(el) {
    const scope = el.closest('article') || el.closest('[role="dialog"]') || el.closest('main');
    if (scope) {
      for (const a of scope.querySelectorAll('a[href^="/"]')) {
        const m = /^\/([A-Za-z0-9._]+)\/(?:$|p\/|reel\/)/.exec(a.getAttribute('href') || '');
        if (m && !RESERVED.has(m[1])) return m[1];
      }
    }
    const m = /^\/([A-Za-z0-9._]+)\/(?:p|reel)\//.exec(location.pathname);
    return m && !RESERVED.has(m[1]) ? m[1] : '';
  }

  // 여러 장짜리 게시물에서 몇 번째 장인지 (0부터). 각 장은 translateX(폭 × 순번)으로 놓여 있다.
  function slideIndex(el) {
    const li = el.closest('li');
    const m = li && /translateX\((-?[\d.]+)px\)/.exec(li.getAttribute('style') || '');
    if (!m) return 0;
    const width = li.getBoundingClientRect().width;
    return width > 1 ? Math.max(0, Math.round(parseFloat(m[1]) / width)) : 0;
  }

  // 화면의 그림에서 얻을 수 있는 가장 큰 주소
  function bestSrc(img) {
    let best = img.currentSrc || img.src || '';
    let bestWidth = 0;
    for (const part of (img.getAttribute('srcset') || '').split(',')) {
      const [url, size] = part.trim().split(/\s+/);
      const width = parseInt(size, 10) || 0;
      if (url && width > bestWidth) {
        best = url;
        bestWidth = width;
      }
    }
    return best;
  }

  // 동영상과 같은 자리에 놓인 썸네일 그림으로 게시물을 찾는다.
  function posterLookup(video) {
    for (let up = video.parentElement, depth = 0; up && depth < 12; up = up.parentElement, depth++) {
      if (up.querySelectorAll('video').length > 1) break;
      for (const img of up.querySelectorAll('img')) {
        const found = lookupKey(IPS.mediaKey(img.currentSrc || img.src));
        if (found) return found;
      }
    }
    return null;
  }

  // 사진·동영상이 무엇이고, 무엇을 받아야 하는지 정리한다. 게시물과 관계없는 그림이면 null.
  function describe(el) {
    const isVideo = el.tagName === 'VIDEO';
    let found = isVideo
      ? lookupKey(IPS.mediaKey(el.poster)) || posterLookup(el)
      : lookupKey(IPS.mediaKey(el.currentSrc || el.src));

    let code = '';
    if (!found) {
      code = findCode(el);
      if (!code) return null;
      const post = posts.get(code);
      if (post) {
        // 화면에서 센 순번의 항목이 같은 종류일 때만 믿는다.
        const index = slideIndex(el);
        const item = post.items[index];
        if (item && item.kind === (isVideo ? 'video' : 'photo')) found = { post, index, item };
      }
    }

    if (found) {
      return {
        kind: found.item.kind,
        url: found.item.url,
        hd: found.item.hd || null,
        meta: { handle: found.post.user || findHandle(el), code: found.post.code, index: String(found.index + 1) },
      };
    }
    // 데이터가 없는 경우: 사진은 화면의 주소로 받고, 동영상은 주소를 알 수 없다.
    return {
      kind: isVideo ? 'video' : 'photo',
      url: isVideo ? '' : bestSrc(el),
      meta: { handle: findHandle(el), code, index: String(slideIndex(el) + 1) },
    };
  }

  // 프로필·탐색 화면의 격자 썸네일인지. 게시물을 열어야 원본을 알 수 있으므로 버튼을 붙이지 않는다.
  function isGridTile(el) {
    const link = el.closest('a[href]');
    return !!link && POST_RE.test(link.getAttribute('href') || '') && !el.closest('article');
  }

  // 버튼을 붙일 사진·동영상인지
  function eligible(el) {
    if (el.clientWidth < MIN_SIZE || el.clientHeight < MIN_SIZE) return false;
    if (isGridTile(el)) return false;
    if (el.tagName === 'IMG') {
      const src = el.currentSrc || el.src || '';
      if (!IPS.isMediaUrl(src) || IPS.isProfilePic(src)) return false;
      if (!lookupKey(IPS.mediaKey(src))) {
        // 데이터에 없는 그림은 게시물 본문일 때만 받는다 (댓글 속 그림, 움직이는 스티커 제외).
        if (/\.gif$/i.test(IPS.mediaKey(src))) return false;
        const li = el.closest('li');
        if (li && !/translateX/.test(li.getAttribute('style') || '')) return false;
      }
    }
    return !!describe(el);
  }

  function flash(btn, state, icon) {
    btn.dataset.state = state;
    btn.innerHTML = icon;
    clearTimeout(btn._ipsTimer);
    btn._ipsTimer = setTimeout(() => {
      delete btn.dataset.state;
      btn.innerHTML = ICON_DOWNLOAD;
    }, 1600);
  }

  // 버튼이 붙은 사진·동영상에서 저장할 내용을 뽑는다. 인스타그램이 화면을 다시 그리면 요소가 사라질 수
  // 있으므로 입력창을 열 때 미리 뽑아 둔다.
  function payloadOf(btn) {
    const el = btn._ipsEl;
    return el && el.isConnected ? describe(el) : null;
  }

  // ---- 버튼 옆 알림 ----
  // 동영상을 어떤 화질로 받는지·받았는지 버튼 왼쪽에 잠깐 보여 준다.
  const notes = new Map(); // 작업 번호 -> 알림 요소 (고화질을 받는 동안)

  function showNote(btn, text, ms) {
    const el = document.createElement('div');
    el.className = 'ips-note';
    el.setAttribute('role', 'status');
    el.textContent = text;
    document.body.appendChild(el);
    const r = btn.getBoundingClientRect();
    el.style.top = `${Math.max(4, r.top + r.height / 2 - el.offsetHeight / 2)}px`;
    el.style.left = `${Math.max(4, r.left - el.offsetWidth - 8)}px`;
    if (ms) setTimeout(() => el.remove(), ms);
    return el;
  }

  // 저장 결과를 알림 글로
  function videoNote(video) {
    if (!video) return '';
    if (video.hd) return `고화질로 저장 (${video.w}×${video.h})`;
    if (video.reason) return '기본 화질로 저장 (고화질을 받지 못함)';
    return '기본 화질로 저장';
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'ips-progress') return;
    const el = notes.get(msg.job);
    if (el && msg.total > 0) el.textContent = `고화질 받는 중… ${Math.min(99, Math.floor((msg.loaded / msg.total) * 100))}%`;
  });

  async function save(btn, payload, note) {
    if (!payload) return;
    btn.dataset.state = 'busy';
    // 고화질 동영상은 받아서 합치느라 몇 초 걸리므로 진행 상황을 보여 준다.
    const job = payload.hd ? `${Date.now()}-${Math.random().toString(36).slice(2)}` : '';
    if (job) notes.set(job, showNote(btn, '고화질 받는 중…', 0));
    const clearNote = () => {
      if (!job) return;
      notes.get(job).remove();
      notes.delete(job);
    };
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'ips-download',
        kind: payload.kind,
        url: payload.url || '',
        hd: payload.hd || null,
        job,
        meta: payload.meta,
        note: note || '',
      });
      clearNote();
      if (res && res.ok) {
        btn.title = BTN_TITLE;
        flash(btn, 'done', ICON_DONE);
        const text = videoNote(res.video);
        if (text) showNote(btn, text, 3500);
        // 고화질을 받지 못한 까닭은 버튼에 마우스를 올리면 보인다.
        if (res.video && res.video.reason) btn.title = `${BTN_TITLE}\n고화질을 받지 못한 까닭: ${res.video.reason}`;
      } else {
        btn.title = (res && res.error) || '저장에 실패했습니다.';
        flash(btn, 'fail', ICON_FAIL);
      }
    } catch (err) {
      clearNote();
      // 확장 프로그램을 새로고침한 뒤에는 페이지도 새로고침해야 한다.
      btn.title = '페이지를 새로고침한 뒤 다시 시도하세요.';
      flash(btn, 'fail', ICON_FAIL);
    }
  }

  // ---- 코멘트 입력창 ----
  const POP_WIDTH = 300;
  let pop = null;

  function closePop() {
    if (pop) pop.remove();
    pop = null;
  }

  function openPop(btn) {
    closePop();
    const payload = payloadOf(btn);
    if (!payload) return;

    const el = document.createElement('div');
    el.className = 'ips-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '저장 코멘트');
    el.innerHTML =
      '<textarea class="ips-pop-text" rows="3" placeholder="왜 저장하나요? (비워 두면 코멘트 없이 저장)"></textarea>' +
      '<div class="ips-pop-row">' +
      '<span class="ips-pop-hint">Enter 저장 · Esc 취소</span>' +
      '<button type="button" class="ips-pop-cancel">취소</button>' +
      '<button type="button" class="ips-pop-save">저장</button>' +
      '</div>';
    const text = el.querySelector('.ips-pop-text');

    const submit = () => {
      const note = text.value.trim();
      closePop();
      save(btn, payload, note);
    };

    // 키 입력은 아래의 window 단계 처리에서 넘겨받는다.
    el._ipsKeydown = (e) => {
      // 한글 조합 중의 Enter는 글자 확정이므로 저장하지 않는다.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey && e.target === text) {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePop();
      }
    };
    el.querySelector('.ips-pop-save').addEventListener('click', submit);
    el.querySelector('.ips-pop-cancel').addEventListener('click', closePop);

    // 입력창 안의 키 입력·클릭이 인스타그램의 단축키나 게시물 창 동작으로 넘어가지 않게 한다.
    const stop = (e) => e.stopPropagation();
    for (const type of [
      'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'wheel',
    ]) {
      el.addEventListener(type, stop);
    }

    // 문서 맨 위에 붙인다. 게시물을 겹쳐 띄운 창 안쪽에 붙이면 창 밖으로 나간 부분이 배경층에 가려진다.
    document.body.appendChild(el);

    // 버튼 아래(공간이 없으면 위)에 띄운다.
    const r = btn.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - POP_WIDTH), window.innerWidth - POP_WIDTH - 8);
    let top = r.bottom + 8;
    if (top + el.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - el.offsetHeight - 8);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    // 상위 요소에 transform이 걸려 있으면 fixed 기준이 달라지므로 어긋난 만큼 바로잡는다.
    const placed = el.getBoundingClientRect();
    if (Math.abs(placed.left - left) > 1 || Math.abs(placed.top - top) > 1) {
      el.style.left = `${left - (placed.left - left)}px`;
      el.style.top = `${top - (placed.top - top)}px`;
    }

    pop = el;
    text.focus();
  }

  // 입력창 바깥을 누르면 닫는다.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (pop && e.target instanceof Node && !pop.contains(e.target)) closePop();
    },
    true,
  );

  // 입력창의 키 입력은 가장 먼저(window 단계에서) 받아 처리하고 전파를 멈춘다.
  // 그래야 Esc나 방향키가 인스타그램으로 넘어가 게시물 창이 닫히거나 다음 게시물로 넘어가지 않는다.
  for (const type of ['keydown', 'keyup', 'keypress']) {
    window.addEventListener(
      type,
      (e) => {
        if (!pop || !(e.target instanceof Node) || !pop.contains(e.target)) return;
        e.stopImmediatePropagation();
        if (type === 'keydown' && pop._ipsKeydown) pop._ipsKeydown(e);
      },
      true,
    );
  }

  const BTN_TITLE = '저장 (Shift+클릭: 코멘트 없이 바로 저장)';

  function makeButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.title = BTN_TITLE;
    btn.setAttribute('aria-label', '저장');
    btn.innerHTML = ICON_DOWNLOAD;

    // 버튼을 눌러도 게시물이 열리거나 동영상이 재생·정지되지 않도록 이벤트를 여기서 멈춘다.
    const stop = (e) => e.stopPropagation();
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick']) {
      btn.addEventListener(type, stop);
    }
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // 클릭: 코멘트 입력창을 연다. Shift+클릭: 코멘트 없이 바로 저장한다.
      if (e.shiftKey) save(btn, payloadOf(btn), '');
      else openPop(btn);
    });
    return btn;
  }

  // 사진·동영상과 크기가 같은 가장 바깥 상위 요소. 버튼은 여기에 붙인다.
  // 인스타그램은 사진 위에 투명한 층을, 동영상 위에 재생 조작 층을 덮어 두기 때문에
  // 바로 옆에 붙이면 버튼이 그 밑에 깔린다.
  function findZone(el) {
    const r = el.getBoundingClientRect();
    // 여러 장짜리 게시물에서는 그 장(li) 밖으로 나가지 않는다. 밖은 모든 장이 같이 쓰는 틀이라서
    // 거기에 붙이면 장마다 버튼이 따로 생기지 않는다.
    const slide = el.closest('li[style*="translateX"]');
    let zone = el.parentElement;
    for (let up = zone.parentElement, depth = 0; up && depth < 30; up = up.parentElement, depth++) {
      if (slide && !slide.contains(up)) break;
      const q = up.getBoundingClientRect();
      if (q.width === 0 && q.height === 0) continue; // 자리만 차지하지 않는 묶음 요소(display: contents)는 건너뛴다.
      if (Math.abs(q.width - r.width) > 4 || Math.abs(q.height - r.height) > 4) break;
      if (Math.abs(q.left - r.left) > 4 || Math.abs(q.top - r.top) > 4) break;
      zone = up;
    }
    return zone;
  }

  // 같은 자리에 이미 붙어 있는 버튼을 찾는다 (동영상과 그 썸네일 그림은 자리가 겹친다).
  // slide: 여러 장짜리 게시물의 한 장(li). 다른 장이나 장 밖의 틀에 붙은 버튼은 같이 쓰지 않는다.
  function overlappingButton(r, slide) {
    for (const btn of document.querySelectorAll(`.${BTN_CLASS}`)) {
      const zone = btn.parentElement;
      if (!zone) continue;
      if (slide ? !slide.contains(btn) : !!zone.querySelector('li[style*="translateX"]')) continue;
      const q = zone.getBoundingClientRect();
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left);
      const h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (w <= 0 || h <= 0) continue;
      const smaller = Math.min(r.width * r.height, q.width * q.height);
      if (smaller > 0 && (w * h) / smaller > 0.7) return btn;
    }
    return null;
  }

  // 인스타그램(React)이 이 요소를 넘겨받았는지 hook.js에 물어본다 (hook.js의 'ips-is-live' 설명 참고).
  function isLive(node) {
    return !node.dispatchEvent(new CustomEvent('ips-is-live', { bubbles: true, cancelable: true }));
  }

  const attached = new WeakMap(); // 사진·동영상 요소 -> 버튼
  const waiting = new WeakMap(); // 아직 넘겨받지 않은 요소 -> 처음 본 시각
  const MAX_WAIT = 8000; // 이만큼 기다려도 답이 없으면(hook.js가 없는 경우 등) 그냥 붙인다.
  let retry = false; // 이번 훑기에서 미룬 요소가 있는지

  function attach(el) {
    const known = attached.get(el);
    if (known && known.isConnected) return;
    if (!el.parentElement || !eligible(el)) return;

    const zone = findZone(el);
    // 서버에서 그려 온 화면을 React가 넘겨받기 전에 버튼을 끼워 넣으면 인스타그램이 화면을 통째로 다시 그린다.
    // 상위 요소(zone)는 그 안쪽이 모두 끝난 뒤에 넘겨받으므로, zone까지 넘겨받았으면 안전하다.
    if (!isLive(el) || !isLive(zone)) {
      const since = waiting.get(el) || Date.now();
      waiting.set(el, since);
      if (Date.now() - since < MAX_WAIT) {
        retry = true;
        return;
      }
    }
    const isVideo = el.tagName === 'VIDEO';
    const slide = el.closest('li[style*="translateX"]');
    let btn = zone.querySelector(`:scope > .${BTN_CLASS}`) || overlappingButton(zone.getBoundingClientRect(), slide);
    // 썸네일 그림에 먼저 붙은 버튼은 나중에 나타난 동영상 층 밑에 깔릴 수 있으므로 동영상 쪽으로 옮긴다.
    if (btn && isVideo && btn.parentElement && !zone.contains(btn) && !btn.parentElement.contains(zone)) {
      btn.remove();
      btn = null;
    }
    if (!btn) {
      zone.classList.add('ips-zone');
      // 버튼의 배치 기준이 되도록 한다.
      if (getComputedStyle(zone).position === 'static') zone.classList.add('ips-zone-static');
      btn = makeButton();
      zone.appendChild(btn);
    }
    // 인스타그램이 요소를 새로 그리면 새 요소로 바꿔 기억한다. 같은 자리에 동영상과 썸네일이 함께 있으면 동영상을 우선한다.
    const current = btn._ipsEl;
    const home = btn.parentElement;
    const keep =
      current &&
      current.isConnected &&
      home.contains(current) &&
      ((current.tagName === 'VIDEO' && !isVideo) || !home.contains(el));
    if (!keep) btn._ipsEl = el;
    attached.set(el, btn);
  }

  function scan() {
    scheduled = false;
    // 인스타그램이 화면을 다시 그려서 가리키던 사진·동영상이 사라진 버튼은 지운다.
    // (남겨 두면 엉뚱한 자리에 남아 다른 사진을 가리게 된다. 필요한 버튼은 아래에서 다시 붙는다.)
    for (const btn of document.querySelectorAll(`.${BTN_CLASS}`)) {
      if (!btn._ipsEl || !btn._ipsEl.isConnected || !btn.parentElement.contains(btn._ipsEl)) btn.remove();
    }
    retry = false;
    for (const el of document.querySelectorAll(MEDIA_SELECTOR)) attach(el);
    // 넘겨받기를 기다리는 요소가 있으면 조금 뒤에 다시 본다 (넘겨받을 때는 화면이 바뀌지 않아 감시에 걸리지 않는다).
    if (retry) setTimeout(schedule, 300);
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(scan, 100);
  }

  // ---- 우클릭 메뉴 ----
  // 인스타그램은 사진 위에 투명한 층을 덮어 두어서 우클릭이 사진에 닿지 않는다.
  // 우클릭한 자리 밑에 있는 사진·동영상을 찾아 기억해 둔다.
  let lastContext = null;
  document.addEventListener(
    'contextmenu',
    (e) => {
      lastContext = null;
      for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
        if ((el.tagName === 'IMG' || el.tagName === 'VIDEO') && eligible(el)) {
          lastContext = describe(el);
          break;
        }
      }
    },
    true,
  );

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'ips-last-context') return;
    sendResponse({ payload: lastContext });
  });

  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset'],
  });
  window.addEventListener('load', schedule);
  schedule();
})();
