// 답사 탭: 답사 권한이 있는 계정(my_survey)에게만 머리글 아래에 탭 띠("홈 포인트" | "답사")를 보이고,
// 답사 탭에서 필지 목록(읍면별·답사순서), 엑셀 올리기·내려받기, 답사 결과·메모 저장, 길찾기를 다룬다.
// 홈 포인트 화면(.layout)은 지우지 않고 가려 두기만 해서(.app.survey-open) 돌아오면 목록·스크롤·지도가 그대로다.
// 필지는 화면에서 따로 고르지 않고 줄마다 결과·메모를 바로 고친다. 저장은 필지 한 개씩 save_survey(결과·메모를 함께 보낸다).
import { $, fill, h, toast } from './dom.js';
import { authEpoch, authFailed, signedIn } from './session.js';
import * as api from './api.js';
import { routeActions } from './directions-ui.js';
import { XlsxError, readXlsx, writeXlsx } from './xlsx.js';
import { SURVEY_RESULTS, SURVEY_SHEET, groupByEupmyeon, readSurveySheets, surveyExportRows } from './survey.js';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// 메모는 마지막 글자를 친 1초 뒤에 저장한다(memo-ui.js와 같다). 결과를 고르면 바로 저장한다.
const SAVE_DELAY_MS = 1000;

const fresh = () => ({
  enabled: false, // my_survey()가 true일 때만 탭 띠를 보인다
  tab: 'home', // 'home' | 'survey'
  parcels: [], // list_survey 원소들(저장하면 같은 객체를 고친다)
  loaded: false,
  loading: false,
  error: null,
  busy: null, // 'import' | 'export'
  notice: null, // 올리기 결과 한 줄
  errors: [], // 올리지 못한 까닭(파일 오류·서버 거절)
  routes: new Set(), // 길찾기 단추를 펼쳐 둔 필지 id
});
let S = fresh();

// 필지마다 고치는 중인 값: { result, memo, status('saved'|'dirty'|'saving'|'error'), error, timer, promise, again }
const drafts = new Map();
const rows = new Map(); // id → { p, status, select, memo, routeBtn, routeBox }
let groups = []; // [{ count(요소), parcels }]

const view = $('#survey-view');
const tabsBar = $('#tabs');
const tabButtons = { home: $('#tab-home'), survey: $('#tab-survey') };

// ── 화면 뼈대(한 번만 만든다) ─────────────────────────────

const fileInput = h('input', { type: 'file', id: 'survey-file', accept: `.xlsx,${XLSX_TYPE}`, hidden: true, 'aria-label': '답사 엑셀 파일 고르기', onchange: onFile });
const uploadBtn = h('button', { type: 'button', class: 'btn primary', id: 'survey-upload', onclick: () => fileInput.click() }, '엑셀 올리기');
const downloadBtn = h('button', { type: 'button', class: 'btn', id: 'survey-download', onclick: exportXlsx }, '엑셀 내려받기');
const reloadBtn = h('button', { type: 'button', class: 'btn', id: 'survey-reload', onclick: () => reload() }, '새로고침');
const summary = h('p', { class: 'summary survey-summary', id: 'survey-summary' });
const noticeBox = h('p', { class: 'survey-notice', id: 'survey-notice', role: 'status', hidden: true });
const errorBox = h('div', { class: 'survey-errors', id: 'survey-errors', role: 'alert', hidden: true });
const statusBox = h('div', { class: 'list-status', id: 'survey-status', hidden: true });
const emptyBox = h(
  'div',
  { class: 'card empty', id: 'survey-empty', hidden: true },
  h('h2', {}, '아직 올린 필지가 없습니다'),
  h('p', {}, `[엑셀 올리기]로 "${SURVEY_SHEET}" 시트가 든 .xlsx 파일을 올려 주세요. 올린 필지가 읍면별로 여기에 보입니다.`),
);
const listBox = h('div', { class: 'survey-groups', id: 'survey-list' });
view.append(
  h('div', { class: 'card survey-toolbar' }, h('div', { class: 'button-row survey-buttons' }, uploadBtn, downloadBtn, reloadBtn), fileInput, summary, noticeBox, errorBox),
  statusBox,
  emptyBox,
  listBox,
);

// ── 탭 ────────────────────────────────────────────────

export function showTab(tab) {
  if (tab === 'survey' && !S.enabled) tab = 'home';
  S.tab = tab;
  $('.app').classList.toggle('survey-open', tab === 'survey');
  view.hidden = tab !== 'survey';
  for (const [name, button] of Object.entries(tabButtons)) {
    button.setAttribute('aria-selected', String(name === tab));
    button.tabIndex = name === tab ? 0 : -1;
  }
  if (tab === 'survey' && !S.loaded && !S.loading) loadSurvey();
}

for (const [name, button] of Object.entries(tabButtons)) button.addEventListener('click', () => showTab(name));
// 탭 목록 키보드: ← → 로 옮기면 바로 그 탭을 연다, Home·End는 처음·끝.
tabsBar.addEventListener('keydown', (e) => {
  const names = Object.keys(tabButtons);
  const at = names.indexOf(S.tab);
  const to = { ArrowRight: (at + 1) % names.length, ArrowLeft: (at + names.length - 1) % names.length, Home: 0, End: names.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  showTab(names[to]);
  tabButtons[names[to]].focus();
});

function setEnabled(enabled) {
  if (enabled === S.enabled) return;
  if (!enabled) {
    // 권한이 빠졌다: 보이던 것·적던 것을 모두 거두고 홈 포인트로 돌아간다.
    clearData();
    S = { ...fresh() };
    renderAll();
  }
  S.enabled = enabled;
  tabsBar.hidden = !enabled;
  showTab('home');
}

// 로그인 직후와 오래 떠났다 돌아왔을 때 권한을 다시 확인한다. 못 받으면(null) 지금 상태를 그대로 둔다.
export async function refreshSurveyAccess() {
  const epoch = authEpoch;
  const allowed = await api.mySurvey();
  if (epoch !== authEpoch || !signedIn() || allowed === null) return;
  setEnabled(allowed);
}

// 로그아웃·다른 계정 로그인: 탭 띠·목록·적던 글을 모두 지우고 홈 포인트로 돌아간다.
export function resetSurvey() {
  clearData();
  S = fresh();
  tabsBar.hidden = true;
  showTab('home');
  renderAll();
}

function clearData() {
  for (const d of drafts.values()) clearTimeout(d.timer);
  drafts.clear();
  rows.clear();
  groups = [];
  fileInput.value = '';
}

// ── 목록 받기 ─────────────────────────────────────────

// silent: 이미 보이는 목록을 조용히 새로 받는다(오래 떠났다 돌아왔을 때). 실패해도 안내하지 않고, 같으면 다시 그리지 않는다.
async function loadSurvey({ silent = false } = {}) {
  const epoch = authEpoch;
  if (!silent) {
    S.loading = true;
    S.error = null;
    renderStatus();
  }
  try {
    const parcels = await api.listSurvey();
    if (epoch !== authEpoch) return;
    S.loading = false;
    if (silent && S.loaded && JSON.stringify(parcels) === JSON.stringify(S.parcels)) return;
    S.parcels = parcels;
    S.loaded = true;
    S.error = null;
    drafts.clear();
    renderAll();
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch) return;
    S.loading = false;
    if (silent) return;
    S.error = err.message;
    renderAll();
    // 권한이 빠져서 거절됐을 수 있다.
    refreshSurveyAccess();
  }
}

// 다른 사람이 적은 결과를 받는다. 저장하지 못한 글이 있으면 덮어쓰지 않도록 먼저 저장한다.
async function reload() {
  if (S.busy || S.loading || !(await settle())) return;
  loadSurvey();
}

// 오래 떠났다 돌아왔을 때 app.js가 부른다.
export function refreshSurvey() {
  if (S.enabled && S.loaded && !S.busy && !S.loading && !surveyUnsaved()) loadSurvey({ silent: true });
}

// ── 그리기 ────────────────────────────────────────────

const resultOf = (p) => (drafts.has(p.id) ? drafts.get(p.id).result : p.result);
const countDone = (list) => list.filter((p) => resultOf(p)).length;
const number = (n) => Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
const two = (n) => String(n).padStart(2, '0');
const timeText = (iso) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : `${t.getMonth() + 1}월 ${t.getDate()}일 ${two(t.getHours())}:${two(t.getMinutes())}`;
};
const addressOf = (p) => `${p.eupmyeon} ${p.address}`;

function renderAll() {
  renderToolbar();
  renderStatus();
  renderList();
}

function renderToolbar() {
  const total = S.parcels.length;
  summary.textContent = S.loaded && total > 0 ? `필지 ${total}개 · 결과 입력 ${countDone(S.parcels)}/${total}` : '';
  uploadBtn.disabled = !!S.busy;
  uploadBtn.textContent = S.busy === 'import' ? '올리는 중…' : '엑셀 올리기';
  downloadBtn.disabled = !!S.busy;
  downloadBtn.textContent = S.busy === 'export' ? '내려받는 중…' : '엑셀 내려받기';
  reloadBtn.disabled = !!S.busy || S.loading;
  noticeBox.hidden = !S.notice;
  noticeBox.textContent = S.notice ?? '';
  errorBox.hidden = S.errors.length === 0;
  fill(
    errorBox,
    S.errors.length > 0 && [h('p', { class: 'survey-errors-title' }, '올리지 못했습니다. 아무것도 바뀌지 않았습니다.'), h('ul', {}, S.errors.map((e) => h('li', {}, e)))],
  );
}

// 목록 위 한 줄: 처음 받는 중이면 "불러오는 중…", 못 받았으면 안내와 [다시 시도].
function renderStatus() {
  if (S.error) {
    statusBox.hidden = false;
    statusBox.className = 'list-status card failed';
    fill(
      statusBox,
      h('p', { class: 'list-status-text', role: 'alert' }, '답사 목록을 불러오지 못했습니다. ', S.error),
      h('button', { type: 'button', class: 'btn', id: 'survey-retry', onclick: () => loadSurvey() }, '다시 시도'),
    );
  } else if (S.loading && !S.loaded) {
    statusBox.hidden = false;
    statusBox.className = 'list-status';
    fill(statusBox, h('p', { class: 'list-status-text', role: 'status' }, '불러오는 중…'));
  } else {
    statusBox.hidden = true;
    statusBox.replaceChildren();
  }
  emptyBox.hidden = !(S.loaded && !S.error && S.parcels.length === 0);
}

function renderList() {
  rows.clear();
  groups = [];
  fill(
    listBox,
    groupByEupmyeon(S.parcels).map((g, i) => {
      const count = h('span', { class: 'group-count' });
      groups.push({ count, parcels: g.parcels });
      return h(
        'section',
        { class: 'survey-group', 'aria-labelledby': `survey-group-${i}` },
        h('h2', { class: 'survey-group-head', id: `survey-group-${i}` }, h('span', { class: 'group-name' }, [g.sigun, g.eupmyeon].filter(Boolean).join(' ')), count),
        h('ul', { class: 'survey-items' }, g.parcels.map(rowNode)),
      );
    }),
  );
  syncCounts();
  for (const id of [...S.routes]) if (rows.has(id)) renderRoute(id);
  else S.routes.delete(id);
}

// 읍면 머리글의 "필지 12 · 결과 3/12"와 맨 위 요약.
function syncCounts() {
  for (const g of groups) g.count.textContent = `필지 ${g.parcels.length} · 결과 ${countDone(g.parcels)}/${g.parcels.length}`;
  renderToolbar();
}

function rowNode(p) {
  const r = { p };
  const label = addressOf(p);
  r.status = h('p', { class: 'survey-status' });
  r.routeBox = h('div', { class: 'survey-route', id: `survey-route-${p.id}`, hidden: true });
  r.routeBtn = h('button', { type: 'button', class: 'btn survey-route-button', 'aria-expanded': 'false', 'aria-controls': `survey-route-${p.id}`, 'aria-label': `${label} 길찾기`, onclick: () => toggleRoute(p.id) }, '길찾기');
  r.select = h(
    'select',
    { class: 'survey-result', 'aria-label': `${label} 답사 결과`, onchange: (e) => edit(p.id, { result: e.target.value || null }, { now: true }) },
    h('option', { value: '' }, '결과 없음'),
    SURVEY_RESULTS.map((v) => h('option', { value: v }, v)),
  );
  r.select.value = p.result ?? '';
  r.memo = h('textarea', {
    class: 'survey-memo',
    rows: 2,
    maxlength: 2000,
    placeholder: '메모',
    'aria-label': `${label} 메모`,
    oninput: (e) => edit(p.id, { memo: e.target.value }),
    onchange: () => drafts.get(p.id)?.status === 'dirty' && saveNow(p.id),
  });
  r.memo.value = p.memo ?? '';
  rows.set(p.id, r);
  syncRow(p.id);
  return h(
    'li',
    { class: 'survey-row', 'data-id': p.id },
    h(
      'div',
      { class: 'survey-row-head' },
      h('span', { class: 'survey-seq', 'aria-label': `답사순서 ${p.seq ?? '없음'}` }, p.seq ?? '-'),
      h('span', { class: 'survey-address' }, label),
      p.priority && h('span', { class: 'badge survey-priority', 'data-priority': p.priority }, `우선 ${p.priority}`),
    ),
    h(
      'div',
      { class: 'survey-meta' },
      p.other_crop && h('span', {}, `다른 팀 작물 ${p.other_crop}`),
      p.area != null && h('span', {}, `면적 ${number(p.area)}㎡`),
      p.jimok && h('span', {}, `지목 ${p.jimok}`),
    ),
    h('div', { class: 'survey-controls' }, r.routeBtn, r.select),
    r.routeBox,
    r.memo,
    r.status,
  );
}

// 줄 하나의 저장 상태 줄과 읍면 머리글 숫자를 고친다. 입력 칸은 건드리지 않는다(한글 조합·커서가 끊기지 않게).
function syncRow(id) {
  const r = rows.get(id);
  if (!r) return;
  const d = drafts.get(id);
  const { p } = r;
  const who = p.result_by_name ? `${p.result_by_name}${p.result_at ? ` · ${timeText(p.result_at)}` : ''}` : '';
  if (d?.status === 'dirty') fill(r.status, '입력 중…');
  else if (d?.status === 'saving') fill(r.status, '저장 중…');
  else if (d?.status === 'error') {
    fill(
      r.status,
      h('span', { class: 'survey-error' }, `저장 안 됨: ${d.error}`),
      h('button', { type: 'button', class: 'btn small survey-retry', onclick: () => saveNow(id) }, '다시 저장'),
    );
  } else {
    fill(r.status, d?.status === 'saved' && h('span', { class: 'survey-saved' }, '✓ 저장됨'), who && h('span', { class: 'survey-who' }, who));
  }
  syncCounts();
}

// ── 길찾기 ────────────────────────────────────────────

function toggleRoute(id) {
  if (!S.routes.delete(id)) S.routes.add(id);
  renderRoute(id);
}

// 목적지는 파일의 위도·경도 그대로(주소 변환 없음). 앱 고르기·열기는 홈 포인트 탭과 같은 directions-ui.js가 한다.
function renderRoute(id) {
  const r = rows.get(id);
  if (!r) return;
  const open = S.routes.has(id);
  r.routeBtn.setAttribute('aria-expanded', String(open));
  r.routeBox.hidden = !open;
  fill(r.routeBox, open && routeActions({ id: `survey-${id}`, name: addressOf(r.p), lat: r.p.lat, lng: r.p.lng }, { rerender: () => renderRoute(id), noteId: `survey-route-note-${id}` }));
}

// ── 결과·메모 저장 ──────────────────────────────────────

// change: { result } 또는 { memo }. now이면 바로(결과 고르기), 아니면 마지막 입력 1초 뒤(메모).
function edit(id, change, { now = false } = {}) {
  const r = rows.get(id);
  if (!r) return;
  let d = drafts.get(id);
  if (!d) {
    d = { result: r.p.result ?? null, memo: r.p.memo ?? '', status: 'saved', error: null, timer: null, promise: null, again: false };
    drafts.set(id, d);
  }
  Object.assign(d, change);
  clearTimeout(d.timer);
  d.timer = null;
  if (now) saveNow(id);
  else if (d.status === 'saving') d.again = true;
  else {
    d.status = 'dirty';
    d.timer = setTimeout(() => saveNow(id), SAVE_DELAY_MS);
  }
  syncRow(id);
}

function saveNow(id) {
  const d = drafts.get(id);
  if (!d) return Promise.resolve();
  clearTimeout(d.timer);
  d.timer = null;
  if (d.status === 'saving') {
    d.again = true;
    return d.promise;
  }
  d.promise = runSave(id, d).finally(() => {
    d.promise = null;
  });
  return d.promise;
}

async function runSave(id, d) {
  const r = rows.get(id);
  if (!r) return;
  const sent = { result: d.result, memo: d.memo };
  d.status = 'saving';
  d.error = null;
  d.again = false;
  syncRow(id);
  const epoch = authEpoch;
  let saved;
  try {
    saved = await api.saveSurvey(id, sent.result, sent.memo);
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch || drafts.get(id) !== d) return;
    d.status = 'error';
    d.error = err.message;
    syncRow(id);
    // 줄이 화면 밖에 있을 수 있어 알림으로도 알린다(적던 글과 [다시 저장]은 줄에 남아 있다).
    toast(`답사 결과를 저장하지 못했습니다: ${err.message}`);
    return;
  }
  if (epoch !== authEpoch || drafts.get(id) !== d) return;
  Object.assign(r.p, saved);
  // 저장하는 사이 더 고쳤으면 이어서 저장한다(promise가 끝난 다음 차례에).
  if (d.again || d.result !== sent.result || d.memo !== sent.memo) {
    d.status = 'dirty';
    d.timer = setTimeout(() => saveNow(id), 0);
  } else d.status = 'saved';
  syncRow(id);
}

// 기다리던 글을 지금 저장한다(화면을 숨길 때·페이지를 떠날 때).
function flushDrafts() {
  for (const [id, d] of drafts) if (d.status === 'dirty') saveNow(id);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushDrafts();
});
window.addEventListener('pagehide', flushDrafts);

// 저장하지 못한(입력 중·저장 중·실패) 글이 남았는지.
export const surveyUnsaved = () => [...drafts.values()].some((d) => d.status !== 'saved');

// 기다리던·저장 중인 글을 모두 저장하고 끝나기를 기다린다(로그아웃·올리기·내려받기 전). 저장하는 사이 더 친 글까지(최대 3번).
export async function saveAllSurvey() {
  for (let i = 0; i < 3; i++) {
    flushDrafts();
    await Promise.allSettled([...drafts.values()].map((d) => d.promise).filter(Boolean));
    if (![...drafts.values()].some((d) => d.status === 'dirty' || d.status === 'saving')) return;
  }
}

// 실패한 저장을 다시 보낸다(인터넷이 돌아왔을 때).
export function retryFailedSurvey() {
  for (const [id, d] of drafts) if (d.status === 'error') saveNow(id);
}

// 올리기·내려받기·새로고침 전에 적던 글을 저장한다. 저장하지 못한 글이 남으면 false(알림).
async function settle() {
  await saveAllSurvey();
  if (!surveyUnsaved()) return true;
  toast('저장하지 못한 답사 결과가 있습니다. 먼저 [다시 저장]해 주세요.');
  return false;
}

// ── 엑셀 올리기·내려받기 ───────────────────────────────

async function onFile() {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // 같은 파일을 다시 골라도 change가 오게
  if (!file || S.busy) return;
  const epoch = authEpoch;
  S.notice = null;
  S.errors = [];
  if (!(await settle())) return;
  S.busy = 'import';
  renderToolbar();
  try {
    let sheets;
    try {
      sheets = await readXlsx(await file.arrayBuffer());
    } catch (err) {
      if (!(err instanceof XlsxError)) api.logCause('답사 파일 읽기 실패', err);
      S.errors = [err instanceof XlsxError ? err.message : '파일을 읽지 못했습니다. 다시 골라 주세요.'];
      return;
    }
    const { parcels, errors } = readSurveySheets(sheets);
    if (errors.length > 0) {
      S.errors = errors;
      return;
    }
    if (!confirm(`"${file.name}"에서 필지 ${parcels.length}개를 읽었습니다.\n파일에 없는 기존 필지는 목록에서 빠지고(결과·메모는 남아 있어 다시 올리면 되살아납니다), 있는 필지는 파일 내용으로 갱신됩니다. 올릴까요?`)) return;
    const res = await api.importSurvey(parcels);
    if (epoch !== authEpoch) return;
    S.notice = `올렸습니다. 새로 ${res.inserted}, 갱신 ${res.updated}, 목록에서 빠짐 ${res.removed}, 되살림 ${res.restored}`;
    toast(S.notice);
    await loadSurvey({ silent: true });
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch) return;
    S.errors = [err.message];
  } finally {
    if (epoch === authEpoch) {
      S.busy = null;
      renderAll();
    }
  }
}

// 기기 시간대 기준 오늘 날짜(YYYYMMDD).
function dateStamp(d = new Date()) {
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
}

// 내려받기는 화면의 목록이 아니라 서버의 지금 값을 받아 만든다(다른 사람이 방금 적은 결과까지).
async function exportXlsx() {
  if (S.busy || !(await settle())) return;
  const epoch = authEpoch;
  S.busy = 'export';
  S.notice = null;
  S.errors = [];
  renderToolbar();
  try {
    const parcels = await api.listSurvey();
    if (epoch !== authEpoch) return;
    if (parcels.length === 0) {
      toast('내려받을 필지가 없습니다.');
      return;
    }
    const bytes = writeXlsx([{ name: SURVEY_SHEET, rows: surveyExportRows(parcels) }]);
    const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_TYPE }));
    const link = h('a', { href: url, download: `답사결과-${dateStamp()}.xlsx`, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    // 바로 지우면 일부 브라우저에서 내려받기가 끊긴다.
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch) return;
    api.logCause('답사 엑셀 내려받기 실패', err);
    toast(`엑셀을 내려받지 못했습니다: ${err.message}`);
  } finally {
    if (epoch === authEpoch) {
      S.busy = null;
      renderToolbar();
    }
  }
}
