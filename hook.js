// 페이지 본문(MAIN world)에서 실행된다.
// 인스타그램 동영상은 조각으로 나뉘어 재생되고, 화면의 사진은 줄인 크기일 수 있어서 화면만 봐서는
// 원본 파일 주소를 알 수 없다. 대신 인스타그램이 받아 오는 게시물 데이터 안에 원본 사진 주소와
// MP4 주소가 들어 있어서, 그 데이터를 읽어 content script로 넘긴다.
// 데이터는 두 곳으로 온다: (1) 문서에 들어 있는 JSON <script>  (2) XHR/fetch 응답
(() => {
  if (window.__ipsHookInstalled) return;
  window.__ipsHookInstalled = true;

  const MAX_POSTS = 3000;
  const posts = new Map(); // 게시물 코드 -> { code, user, items }

  function basename(src) {
    try {
      return new URL(src).pathname.split('/').pop() || '';
    } catch {
      return '';
    }
  }

  // 사진 후보의 크기 점수. 로그인 화면의 데이터에는 가로·세로 값이 있고, 로그아웃 화면의 데이터에는 없다.
  // 값이 없으면 주소의 stp 값으로 판단한다: s1080x1080·p1080x1080은 줄인 것, c0.180.1440.1440a는 잘라낸 것,
  // 둘 다 없으면 원본이다.
  function imageScore(c) {
    if (c.width > 0 && c.height > 0) return c.width * c.height;
    let stp = '';
    try {
      stp = new URL(c.url).searchParams.get('stp') || '';
    } catch {}
    const resized = /(?:^|_)[sp](\d+)x(\d+)(?:_|$)/.exec(stp);
    const size = resized ? Number(resized[1]) * Number(resized[2]) : 1e9;
    const cropped = /(?:^|_)c\d+\.\d+\.\d+\.\d+a?(?:_|$)/.test(stp);
    return cropped ? size / 1e6 : size;
  }

  // 가장 큰 사진
  function bestImage(node) {
    const list = node.image_versions2 && Array.isArray(node.image_versions2.candidates) ? node.image_versions2.candidates : [];
    let best = null;
    for (const c of list) {
      if (!c || typeof c.url !== 'string') continue;
      const area = imageScore(c);
      if (!best || area > best.area) best = { url: c.url, w: c.width || 0, h: c.height || 0, area };
    }
    return best;
  }

  // 가장 화질이 높은 MP4 (소리가 들어 있는 한 파일짜리)
  function bestVideo(node) {
    const list = Array.isArray(node.video_versions) ? node.video_versions : [];
    let best = null;
    for (const v of list) {
      if (!v || typeof v.url !== 'string') continue;
      const area = (v.width || 0) * (v.height || 0);
      if (!best || area > best.area) best = { url: v.url, w: v.width || 0, h: v.height || 0, area };
    }
    return best;
  }

  // 고화질 동영상. 한 파일짜리 MP4는 가로 720까지만 오고, 그보다 높은 화질(1080p)은
  // video_dash_manifest(XML)에 영상만 든 파일과 소리만 든 파일의 주소로 따로 적혀 있다.
  // 한 파일짜리보다 화질이 높을 때만 { video, audio, w, h, bytes }를 돌려준다. (합치기는 mux.js)
  const attrRe = {};
  function attr(head, name) {
    // 앞에 빈칸이 있어야 한다: width가 bandwidth에 걸리지 않도록.
    const re = attrRe[name] || (attrRe[name] = new RegExp('\\s' + name + '="([^"]*)"'));
    const m = re.exec(head);
    return m ? m[1] : '';
  }
  function bestDash(node, plain) {
    const xml = node.video_dash_manifest;
    if (typeof xml !== 'string' || xml.indexOf('<Representation') === -1) return null;
    let video = null;
    let audio = null;
    let hasAudio = node.has_audio === true; // 소리가 있는 동영상인지
    for (const set of xml.split('<AdaptationSet').slice(1)) {
      const type = attr(set.slice(0, set.indexOf('>')), 'contentType');
      if (type === 'audio') hasAudio = true;
      for (const rep of set.split('<Representation').slice(1)) {
        const head = rep.slice(0, rep.indexOf('>'));
        const mime = attr(head, 'mimeType');
        if (mime.startsWith('audio/')) hasAudio = true;
        const base = /<BaseURL>([^<]+)<\/BaseURL>/.exec(rep);
        const url = base ? base[1].trim().replace(/&amp;/g, '&') : '';
        if (!/^https:\/\//.test(url)) continue;
        const bw = Number(attr(head, 'bandwidth')) || 0;
        const bytes = Number(attr(head, 'FBContentLength')) || 0;
        if (type === 'video' && mime === 'video/mp4') {
          const w = Number(attr(head, 'width')) || 0;
          const h = Number(attr(head, 'height')) || 0;
          // 가장 큰 것, 크기가 같으면 가장 널리 재생되는 H.264(avc1), 그다음 전송량이 많은 것
          const avc = attr(head, 'codecs').startsWith('avc1') ? 1 : 0;
          const better =
            !video ||
            w * h > video.w * video.h ||
            (w * h === video.w * video.h && (avc > video.avc || (avc === video.avc && bw > video.bw)));
          if (better) video = { url, w, h, bw, bytes, avc };
        } else if (type === 'audio' && mime === 'audio/mp4') {
          if (!audio || bw > audio.bw) audio = { url, bw, bytes };
        }
      }
    }
    if (!video || !video.w || !video.h) return null;
    // 소리가 있는 동영상인데 쓸 수 있는 소리 파일 주소를 못 찾았으면 쓰지 않는다 (소리 없는 파일이 저장되면 안 된다).
    // 목록에 소리 항목이 아예 없으면 소리 없는 동영상이다 (한 파일짜리 MP4에도 소리가 없다). 그때는 영상만 받는다.
    if (!audio && hasAudio) return null;
    // 한 파일짜리보다 화질이 높은지. 로그아웃 화면의 데이터에는 한 파일짜리의 크기가 없어서,
    // 그때는 한 파일짜리의 한도(짧은 변 720)를 기준으로 삼는다.
    const short = Math.min(video.w, video.h);
    const isBetter = plain && plain.w && plain.h ? video.w * video.h > plain.w * plain.h : short > 720;
    if (!isBetter) return null;
    return {
      video: video.url,
      audio: audio ? audio.url : '',
      w: video.w,
      h: video.h,
      bytes: video.bytes + (audio ? audio.bytes : 0),
    };
  }

  // 화면의 사진·썸네일과 짝짓는 데 쓸 파일 이름들
  function keysOf(node) {
    const keys = new Set();
    const add = (src) => {
      const key = typeof src === 'string' ? basename(src) : '';
      if (key) keys.add(key);
    };
    const iv = node.image_versions2;
    if (iv && Array.isArray(iv.candidates)) for (const c of iv.candidates) add(c && c.url);
    if (iv && iv.additional_candidates && typeof iv.additional_candidates === 'object') {
      for (const k in iv.additional_candidates) add(iv.additional_candidates[k] && iv.additional_candidates[k].url);
    }
    add(node.display_uri);
    return Array.from(keys);
  }

  // 사진·동영상 한 개
  function toItem(node) {
    if (!node || typeof node !== 'object') return null;
    const img = bestImage(node);
    const vid = bestVideo(node);
    const keys = keysOf(node);
    if (vid) {
      const item = { kind: 'video', url: vid.url, w: vid.w, h: vid.h, keys };
      const hd = bestDash(node, vid);
      if (hd) item.hd = hd;
      return item;
    }
    if (img) return { kind: 'photo', url: img.url, w: img.w, h: img.h, keys };
    return null;
  }

  // 게시물 한 개 (여러 장짜리는 items가 여러 개)
  function toPost(node) {
    let items;
    if (Array.isArray(node.carousel_media) && node.carousel_media.length) items = node.carousel_media.map(toItem);
    else if (node.media_type === 8) return null; // 여러 장짜리인데 낱장 정보가 없는 요약 데이터
    else items = [toItem(node)];
    if (!items.some(Boolean)) return null;
    const user =
      (node.user && typeof node.user.username === 'string' && node.user.username) ||
      (node.owner && typeof node.owner.username === 'string' && node.owner.username) ||
      '';
    return { code: node.code, user, items };
  }

  function isPost(node) {
    return (
      typeof node.code === 'string' &&
      node.code !== '' &&
      (node.image_versions2 || node.video_versions || Array.isArray(node.carousel_media))
    );
  }

  function walk(node, found, depth) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i], found, depth + 1);
      return;
    }
    const post = isPost(node) ? toPost(node) : null;
    if (post) found.push(post);
    for (const key in node) {
      // 여러 장짜리의 낱장은 위에서 이미 읽었다 (낱장에도 code가 따로 있어서 다시 읽으면 안 된다).
      if (post && key === 'carousel_media') continue;
      walk(node[key], found, depth + 1);
    }
  }

  const count = (post) => post.items.filter(Boolean).length;

  // 같은 사진·동영상의 새 정보(a)와 전에 받은 정보(b) 중 더 자세한 쪽을 고른다.
  // 프로필 격자용 요약 데이터에는 동영상인데도 썸네일 사진만 들어 있는 경우가 있어서,
  // 나중에 온 요약이 먼저 온 자세한 정보를 덮어쓰면 동영상이 사진으로 저장된다.
  function richer(a, b) {
    if (!a || !b) return a || b;
    let pick = a; // 같은 수준이면 새로 온 쪽 (주소가 더 새것이다)
    if (a.kind !== b.kind) pick = a.kind === 'video' ? a : b;
    else if (a.kind === 'video' && !a.hd && b.hd) pick = b;
    const other = pick === a ? b : a;
    const keys = new Set(pick.keys);
    for (const k of other.keys) keys.add(k);
    pick.keys = Array.from(keys);
    return pick;
  }

  function send(list) {
    if (list.length) window.postMessage({ source: 'ips-hook', posts: list }, location.origin);
  }

  function handleData(data) {
    const found = [];
    walk(data, found, 0);
    const fresh = [];
    for (const p of found) {
      const old = posts.get(p.code);
      // 같은 게시물이 요약된 모양으로 다시 오면 더 자세한 쪽을 남긴다.
      if (old && count(old) > count(p)) continue;
      if (old && old.items.length === p.items.length) p.items = p.items.map((it, i) => richer(it, old.items[i]));
      if (!p.user && old) p.user = old.user;
      posts.delete(p.code);
      posts.set(p.code, p);
      fresh.push(p);
    }
    while (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
    send(fresh);
  }

  function handleText(text) {
    if (typeof text !== 'string') return;
    if (text.indexOf('image_versions2') === -1 && text.indexOf('video_versions') === -1) return;
    let data;
    try {
      data = JSON.parse(text.replace(/^for \(;;\);/, ''));
    } catch {
      return;
    }
    try {
      handleData(data);
    } catch {}
  }

  // (1) 문서에 들어 있는 JSON. 페이지를 처음 열 때의 게시물 데이터가 여기에 있다.
  const seen = new WeakSet();
  function scanScripts() {
    let list;
    try {
      list = document.querySelectorAll('script[type="application/json"]');
    } catch {
      return;
    }
    for (const s of list) {
      if (seen.has(s)) continue;
      const text = s.textContent || '';
      if (!text) continue;
      if (text.indexOf('image_versions2') === -1 && text.indexOf('video_versions') === -1) {
        seen.add(s);
        continue;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        continue; // 아직 다 받지 못한 script는 다음에 다시 본다.
      }
      seen.add(s);
      try {
        handleData(data);
      } catch {}
    }
  }
  document.addEventListener('DOMContentLoaded', scanScripts);
  window.addEventListener('load', scanScripts);

  // (2) 스크롤하거나 게시물을 열 때 받는 데이터
  const sameSite = (url) => {
    try {
      return new URL(String(url), location.href).hostname.endsWith('instagram.com');
    } catch {
      return false;
    }
  };

  const xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (sameSite(url)) {
        this.addEventListener('load', function () {
          try {
            if (this.responseType === '' || this.responseType === 'text') handleText(this.responseText);
            else if (this.responseType === 'json' && this.response) handleData(this.response);
          } catch {}
        });
      }
    } catch {}
    return xhrOpen.apply(this, arguments);
  };

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input) {
      const result = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : input && input.url;
        if (sameSite(url)) {
          result
            .then((res) => {
              const type = res.headers.get('content-type') || '';
              if (/json|javascript|text/.test(type)) return res.clone().text().then(handleText);
            })
            .catch(() => {});
        }
      } catch {}
      return result;
    };
  }

  // content script가 "이 요소를 인스타그램(React)이 넘겨받았는지" 물어보면 답한다.
  // 서버에서 그려 온 화면은 React가 넘겨받기(hydration) 전에 고치면, React가 화면이 어긋났다고 보고
  // 통째로 다시 그린다. 넘겨받은 요소에는 __reactFiber$... 값이 붙는데, 이 값은 페이지 본문에서만 보인다.
  // 답은 이벤트를 취소(preventDefault)하는 것으로 한다: dispatchEvent가 그 자리에서 결과를 돌려준다.
  document.addEventListener(
    'ips-is-live',
    (e) => {
      try {
        const keys = Object.keys(e.target);
        if (keys.some((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'))) e.preventDefault();
      } catch {}
    },
    true,
  );

  // content script는 이 스크립트보다 늦게 뜨므로, 준비됐다고 알려 오면 지금까지 모은 것을 다시 보낸다.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ips-content' || e.data.type !== 'ready') return;
    scanScripts();
    send(Array.from(posts.values()));
  });
})();
