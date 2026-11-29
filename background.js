importScripts('common.js');

const MENU_ID = 'ips-save';
const RECORDS_KEY = 'ipsRecords';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: '인스타그램 사진·동영상 저장',
      contexts: ['page', 'image', 'video', 'link'],
      documentUrlPatterns: ['https://www.instagram.com/*'],
    });
  });
});

const errorText = (err) => String(err && err.message ? err.message : err);

// 코멘트 기록은 확장 프로그램 저장소에 쌓아 두고, 저장할 때마다 기록 파일 전체를 다시 쓴다.
// (확장 프로그램은 다운로드 폴더의 파일에 이어 쓸 수 없기 때문)
let queue = Promise.resolve();
function addRecord(record) {
  const task = queue.then(async () => {
    const stored = await chrome.storage.local.get(RECORDS_KEY);
    const old = Array.isArray(stored[RECORDS_KEY]) ? stored[RECORDS_KEY] : [];
    // 같은 파일을 다시 저장하면 코멘트를 새것으로 바꾼다.
    const records = [record, ...old.filter((r) => r.file !== record.file)];
    await chrome.storage.local.set({ [RECORDS_KEY]: records });
    await chrome.downloads.download({
      url: 'data:text/markdown;charset=utf-8;base64,' + IPS.toBase64(IPS.buildNotesMarkdown(records)),
      filename: IPS.inFolder(IPS.NOTES_FILE),
      conflictAction: 'overwrite',
      saveAs: false,
    });
  });
  queue = task.catch(() => {});
  return task;
}

// 게시물 정보에서 파일 이름에 쓸 값만 골라낸다.
function cleanMeta(meta) {
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  if (!meta || typeof meta !== 'object') return null;
  const code = text(meta.code);
  return code ? { handle: text(meta.handle), code, index: text(meta.index) } : null;
}

// 무엇을 어떤 이름으로 받을지 정한다.
function resolveTarget(req) {
  const kind = req.kind === 'video' ? 'video' : 'photo';
  if (!IPS.isMediaUrl(req.url)) {
    return {
      error:
        kind === 'video'
          ? '동영상 주소를 찾지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.'
          : '인스타그램 사진 주소가 아닙니다.',
    };
  }
  const target = { id: IPS.mediaId(req.url), ext: IPS.extOf(req.url, kind) };
  return { kind, url: req.url, file: IPS.fileName(target, req.meta) };
}

async function download(req) {
  req = { ...req, meta: cleanMeta(req.meta) };
  const target = resolveTarget(req);
  if (target.error) return { ok: false, error: target.error };

  let id;
  try {
    id = await chrome.downloads.download({
      url: target.url,
      filename: IPS.inFolder(target.file),
      // 같은 파일은 같은 이름으로 덮어쓴다. 기록 파일의 링크가 어긋나지 않게 하기 위함.
      conflictAction: 'overwrite',
      saveAs: false,
    });
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }

  const text = typeof req.note === 'string' ? req.note.trim() : '';
  if (text) {
    try {
      await addRecord({
        file: target.file,
        kind: target.kind,
        note: text,
        handle: (req.meta && req.meta.handle) || '',
        code: (req.meta && req.meta.code) || '',
        savedAt: Date.now(),
      });
    } catch (err) {
      return { ok: false, error: '파일은 저장했지만 코멘트를 기록하지 못했습니다: ' + errorText(err) };
    }
  }
  return { ok: true, id, file: target.file };
}

// 사진·동영상 위의 저장 버튼
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'ips-download') return;
  download({ kind: msg.kind, url: msg.url, meta: msg.meta, note: msg.note }).then(sendResponse);
  return true; // 비동기 응답
});

// 우클릭 메뉴 (코멘트 없이 바로 저장). 우클릭한 자리의 사진·동영상은 content script가 기억하고 있다.
async function onMenuClicked(info, tab) {
  if (info.menuItemId !== MENU_ID || !tab || tab.id === undefined) return null;
  let payload = null;
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'ips-last-context' });
    payload = res && res.payload ? res.payload : null;
  } catch {
    // content script가 없는 탭 (확장 프로그램을 새로고침한 뒤 페이지를 새로고침하지 않은 경우 등)
  }
  if (!payload) return null;
  return download({ kind: payload.kind, url: payload.url, meta: payload.meta, note: '' });
}
chrome.contextMenus.onClicked.addListener(onMenuClicked);
