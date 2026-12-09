// 답사 탭: 답사 권한이 있는 계정(my_survey)에게만 머리글 아래에 탭 띠("홈 포인트" | "답사")를 보이고,
// 답사 탭에서 필지 목록(읍면별 접고 펼치기·답사순서), 엑셀 올리기·내려받기, 답사 결과·메모 저장, 길찾기 아이콘을 다룬다.
// 홈 포인트 화면(.layout)은 지우지 않고 가려 두기만 해서(.app.survey-open) 돌아오면 목록·스크롤·지도가 그대로다.
// 답사 탭도 홈 포인트처럼 자기 지도와 목록을 가진 독립 화면이다(휴대폰: 위 지도·아래 목록·가운데 높이 조절 바, 넓은 화면: 왼쪽 목록·오른쪽 지도).
// 지도·높이 조절 바는 홈 포인트와 같은 부품(map-ui.js createMapView, sheet-ui.js attachSheet)이고, 지도에는 답사 필지만 나온다.
// 목록 줄을 고르면 지도가 그 필지로 옮겨 가고, 핀을 누르면 목록이 그 줄로 스크롤된다.
// 필지는 화면에서 따로 고르지 않고 줄마다 결과·메모를 바로 고친다. 저장은 필지 한 개씩 save_survey(결과·메모와, 내가 마지막으로 본 서버 값 base를 함께 보낸다).
// 서버는 칸마다 "내가 안 고친 칸은 건드리지 않고, 고친 칸은 서버 값이 base일 때만 쓴다". 다른 사람이 먼저 고쳤으면 충돌이라, 내가 친 글은 칸에 남기고 서버 값을 보여 준다.
import { $, fill, h, toast } from './dom.js';
import { authEpoch, authFailed, signedIn } from './session.js';
import * as api from './api.js';
import { routeActions } from './directions-ui.js';
import { ROUTE_APPS, needsPhone, platformOf } from './directions.js';
import { createMapView, pinHtml } from './map-ui.js';
import { attachSheet } from './sheet-ui.js';
import { hooks } from './state.js';
import { XlsxError, readXlsx, writeXlsx } from './xlsx.js';
import { SURVEY_RESULTS, SURVEY_SHEET, groupByEupmyeon, isSurveySheetName, readSurveySheets, surveyExportRows, surveyKey } from './survey.js';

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
  openGroups: new Set(), // 펼친 읍면 묶음 키(처음·로그아웃·계정 바뀜에는 모두 접힘). 홈 포인트의 state.openGroups와는 따로다
  selectedId: null, // 지도·목록에서 고른 필지 id
  fitted: false, // 목록을 처음 받은 뒤 지도를 모든 필지에 맞췄는지
  needFit: false, // 탭이 닫혀 있어 맞추지 못한 것 — 다시 열 때 맞춘다
});
let S = fresh();

// 필지마다 고치는 중인 값: { result, memo, base: { result, memo }(마지막으로 본 서버 값), status('saved'|'dirty'|'saving'|'error'|'conflict'),
//   error, gone(필지가 목록에서 빠져 저장할 수 없음), latest(충돌 때 서버의 현재 행), conflictFields(충돌 난 칸), row·savedAt(마지막 저장 응답의 행과 시각), timer, promise }
// 목록을 다시 받아도 저장되지 않은 draft는 버리지 않고 새 목록 위에 다시 얹는다(mergeDrafts).
const drafts = new Map();
const FIELDS = ['result', 'memo'];
const normField = (f, v) => (f === 'result' ? v || null : v ?? '');
const rows = new Map(); // id → { p, status, select, memo, routeBox, head, li }
let groups = []; // [{ key, head(단추), ul, count(요소), parcels }]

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

// 핀 색: 결과를 아직 안 적은 필지는 우선 A·B·C 색(A가 가장 눈에 띄게), 결과를 적은 필지는 회색(남은 필지가 눈에 띄게).
// A는 줄의 우선 배지와 같은 진한 빨강(--danger), B는 palette.js의 진행 중 주황 계열(핀의 흰 테두리와 3:1 대비가 나오게 조금 진하게), C는 구별용 파랑,
// 우선이 없는 필지는 글자색(검정)이다. 회색 외의 네 색과 흰 테두리의 대비는 모두 3:1 이상이다(e2e/ux-survey-map.mjs).
const PIN_COLORS = { A: '#d1343a', B: '#e8590c', C: '#3e63dd', none: '#1c1c1e', done: '#8b8d98' };
const LEGEND = [['A', '우선 A', PIN_COLORS.A], ['B', '우선 B', PIN_COLORS.B], ['C', '우선 C', PIN_COLORS.C], ['none', '우선 없음', PIN_COLORS.none], ['done', '결과 입력됨', PIN_COLORS.done]];
const legend = h(
  'p',
  { class: 'survey-legend', id: 'survey-legend' },
  LEGEND.map(([key, text, color]) => h('span', { class: 'survey-legend-item', 'data-key': key }, h('i', { class: 'survey-swatch', 'aria-hidden': 'true', style: `background:${color}` }), text)),
);

// PC에서 카카오내비·티맵을 못 연다는 안내는 줄마다 되풀이하지 않고 목록 위에 한 번만 보인다(줄마다의 글은 화면 읽기용으로만 남는다). 휴대폰에서는 없다.
const phoneNote = h('p', { class: 'route-note survey-phone-note', id: 'survey-phone-note', hidden: !ROUTE_APPS.some((a) => needsPhone(a.id, platformOf())) }, '카카오내비·티맵은 휴대폰에서만 열 수 있습니다.');

// 휴대폰은 위 지도·아래 목록·가운데 높이 조절 바, 넓은 화면은 왼쪽 목록·오른쪽 지도(styles.css .survey-view). 홈 포인트의 .layout과 같은 구조다.
const panel = h(
  'div',
  { class: 'survey-panel', id: 'survey-panel' },
  h('div', { class: 'card survey-toolbar' }, h('div', { class: 'button-row survey-buttons' }, uploadBtn, downloadBtn, reloadBtn), fileInput, summary, noticeBox, errorBox),
  legend,
  phoneNote,
  statusBox,
  emptyBox,
  listBox,
);
const mapEl = h('div', { id: 'survey-map', class: 'map', 'aria-label': '답사 지도' });
const mapArea = h('div', { class: 'survey-map-area', id: 'survey-map-area' }, mapEl);
const handle = h(
  'div',
  {
    class: 'sheet-handle',
    id: 'survey-sheet-handle',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'horizontal',
    'aria-controls': 'survey-map-area',
    'aria-label': '목록 창 높이 조절(위아래로 끌기, 두 번 누르면 기본)',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '42',
  },
  h('span', { class: 'sheet-grip', 'aria-hidden': 'true' }),
);
view.append(handle, panel, mapArea);

// ── 지도(홈 포인트와 같은 부품) ──────────────────────────

const resultOf = (p) => (drafts.has(p.id) ? drafts.get(p.id).result : p.result);
const addressOf = (p) => `${p.eupmyeon} ${p.address}`;
const pinColor = (p) => (resultOf(p) ? PIN_COLORS.done : (PIN_COLORS[p.priority] ?? PIN_COLORS.none));

// 이름표는 답사순서 + 리 지번(줌이 멀면 지도 칸이 .hide-names를 붙여 CSS가 숨긴다).
function surveyPin(p, selected) {
  const result = resultOf(p);
  return {
    html: pinHtml(pinColor(p), selected, '', '', `${p.seq ?? '-'} ${p.address}`),
    label: `${addressOf(p)}, 우선 ${p.priority ?? '없음'}, 결과 ${result ?? '없음'}`,
    title: addressOf(p),
  };
}

const mapView = createMapView({
  el: mapEl,
  area: mapArea,
  pin: surveyPin,
  idPrefix: 'survey-',
  // 핀을 누르면 목록이 그 줄로 스크롤된다. 키보드(Enter·Space)로 고르면 지도도 그 핀으로 옮기고 초점을 목록 줄로 보낸다.
  onSelect: (id, opts) => selectParcel(id, { pan: !!opts?.pan, focus: true }),
  // 닫혀 있는 동안 준비된 지도는 크기 0으로 맞춰졌을 수 있어, 다시 열 때 한 번 더 맞춘다.
  onState: (st) => {
    if (st === 'ready' && S.tab !== 'survey') S.needFit = true;
  },
});
attachSheet({ handle, layout: view, mapArea, dragClassTarget: view, resize: mapView.resizeKeepingTop, storageKey: 'surveySheetMapRatio' });

const renderMap = () => mapView.render(S.parcels, S.selectedId);
// 줄마다 결과를 고르면 핀 색이 바뀐다. 한 번에 여러 줄이 바뀌어도(목록 다시 그리기) 한 번만 그린다.
let mapQueued = false;
function queueMap() {
  if (mapQueued) return;
  mapQueued = true;
  queueMicrotask(() => {
    mapQueued = false;
    renderMap();
  });
}
// 탭이 닫혀 있으면(display: none, 크기 0) 맞추지 않고 다시 열 때 맞춘다.
function fitMap() {
  if (S.tab === 'survey') mapView.fit(S.parcels);
  else S.needFit = true;
}
window.addEventListener('online', () => {
  if (S.tab === 'survey' && mapView.state === 'failed') mapView.start();
});

// ── 탭 ────────────────────────────────────────────────

let panelScroll = 0; // 답사 탭을 닫기 직전의 목록 스크롤(다시 열 때 되돌린다)
export function showTab(tab) {
  if (tab === 'survey' && !S.enabled) tab = 'home';
  if (!view.hidden) panelScroll = panel.scrollTop;
  S.tab = tab;
  $('.app').classList.toggle('survey-open', tab === 'survey');
  view.hidden = tab !== 'survey';
  // 답사 탭이 열려 있는 동안은 머리글의 장소 단추([CSV 가져오기]·[내보내기])가 숨는다(styles.css). 열려 있던 [내보내기] 메뉴는 닫는다.
  if (tab === 'survey') hooks.closeExportMenu?.();
  for (const [name, button] of Object.entries(tabButtons)) {
    button.setAttribute('aria-selected', String(name === tab));
    button.tabIndex = name === tab ? 0 : -1;
  }
  if (tab === 'survey') {
    panel.scrollTop = panelScroll;
    // 보인 뒤에 지도를 부른다(칸이 display: none일 때 불러 크기 0으로 맞춰지지 않게). 실패했던 지도는 여기서 다시 시도한다.
    mapView.start();
    mapView.relayout();
    if (S.needFit) {
      S.needFit = false;
      mapView.fit(S.parcels);
    }
    if (!S.loaded && !S.loading) loadSurvey();
  }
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
    mapView.reset();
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
  panelScroll = 0; // showTab이 닫기 직전의 스크롤을 다시 기억하므로 그 뒤에 비운다
  mapView.reset(); // 앞 사람이 보던 위치·현위치 점을 지운다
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

// silent: 이미 보이는 목록을 조용히 새로 받는다(오래 떠났다 돌아왔을 때). 같으면 다시 그리지 않고, 실패해도 안내하지 않는다.
// announce: silent여도 실패하면 안내한다(올린 뒤 목록을 새로 받지 못하면 화면이 옛 것이라 알려야 한다).
async function loadSurvey({ silent = false, announce = false, refit = false } = {}) {
  const epoch = authEpoch;
  const started = Date.now();
  if (!silent) {
    S.loading = true;
    S.error = null;
    renderStatus();
  }
  try {
    const parcels = await api.listSurvey();
    if (epoch !== authEpoch) return;
    S.loading = false;
    if (silent && S.loaded && !S.error && JSON.stringify(parcels) === JSON.stringify(S.parcels)) return;
    S.parcels = parcels;
    S.loaded = true;
    S.error = null;
    const dropped = mergeDrafts(parcels, started);
    renderAll();
    // 처음 받았거나(또는 올린 뒤) 모든 필지가 보이게 지도를 맞춘다. 그 뒤 새로고침은 지도를 움직이지 않는다.
    if (!S.fitted || refit) {
      S.fitted = true;
      fitMap();
    }
    if (dropped > 0) toast(`목록에서 빠진 필지에 적던 글 ${dropped}건은 저장할 수 없어 버렸습니다.`);
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch) return;
    S.loading = false;
    if (silent && !announce) return;
    S.error = err.message;
    renderAll();
    // 권한이 빠져서 거절됐을 수 있다.
    refreshSurveyAccess();
  }
}

// 새로 받은 목록 위에 저장되지 않은 draft를 다시 얹는다. 저장된 draft는 지우고(서버 값을 그대로 보임), 저장 중인 것은 응답이 오면 맞춘다.
// 내가 안 고친 칸은 새 서버 값을 따르고(base도 새 값), 고친 칸은 내 값을 두고 base를 그대로 둔다(그 사이 다른 사람이 고쳤으면 저장할 때 충돌로 알린다).
// 목록을 요청한 뒤(started) 저장이 끝난 draft는 그 목록이 저장 전 값일 수 있어, 저장 응답의 행을 목록 위에 덮고 draft도 남긴다.
// 목록에서 빠진 필지의 draft는 저장할 곳이 없어 버린다. 버린 건수를 돌려준다.
function mergeDrafts(parcels, started) {
  const byId = new Map(parcels.map((p) => [p.id, p]));
  let dropped = 0;
  for (const [id, d] of drafts) {
    const row = byId.get(id);
    if (row && d.status === 'saved' && d.savedAt >= started) {
      parcels[parcels.indexOf(row)] = d.row;
      continue;
    }
    if (!row || d.status === 'saved') {
      if (!row && d.status !== 'saved') dropped++;
      clearTimeout(d.timer);
      drafts.delete(id);
      continue;
    }
    if (d.status === 'saving') continue;
    for (const f of FIELDS) {
      if (d[f] === d.base[f]) d[f] = d.base[f] = normField(f, row[f]);
    }
    if (d.latest) d.latest = row;
  }
  return dropped;
}

// 다시 그리기 전후로 초점(칸·커서)과 스크롤을 지켜 준다: 한글을 치던 칸, 읍면 머리·줄 머리가 사라지지 않게.
// kind: 'memo' | 'select' | 'head'(줄 머리, id) | 'group'(읍면 머리, key)
function captureView() {
  const active = document.activeElement;
  const view = { scroll: panel.scrollTop, id: null, key: null, kind: null, start: active?.selectionStart ?? null, end: active?.selectionEnd ?? null };
  const g = groups.find((x) => x.head === active);
  if (g) return { ...view, kind: 'group', key: g.key };
  const hit = [...rows].find(([, r]) => r.memo === active || r.select === active || r.head === active);
  if (hit) return { ...view, id: hit[0], kind: hit[1].memo === active ? 'memo' : hit[1].select === active ? 'select' : 'head' };
  return view;
}
function restoreView({ scroll, id, key, kind, start, end }) {
  panel.scrollTop = scroll;
  const el = kind === 'group' ? groups.find((g) => g.key === key)?.head : kind ? rows.get(id)?.[kind] : null;
  if (!el) return;
  el.focus({ preventScroll: true });
  if (kind === 'memo' && start !== null) el.setSelectionRange(start, end ?? start);
}

// 다른 사람이 적은 결과를 받는다. 적던 글은 새 목록 위에 그대로 남는다.
function reload() {
  if (S.busy || S.loading) return;
  loadSurvey();
}

// 오래 떠났다 돌아왔을 때 app.js가 부른다.
export function refreshSurvey() {
  if (S.enabled && S.loaded && !S.busy && !S.loading) loadSurvey({ silent: true });
}

// ── 그리기 ────────────────────────────────────────────

const countDone = (list) => list.filter((p) => resultOf(p)).length;
const number = (n) => Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
const two = (n) => String(n).padStart(2, '0');
const timeText = (iso) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : `${t.getMonth() + 1}월 ${t.getDate()}일 ${two(t.getHours())}:${two(t.getMinutes())}`;
};

function renderAll() {
  const keep = captureView();
  renderToolbar();
  renderStatus();
  renderList();
  renderMap();
  restoreView(keep);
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
      h('p', { class: 'list-status-text', role: 'alert' }, S.loaded ? '목록을 새로 받지 못했습니다. 지금 보이는 목록은 이전 것입니다. ' : '답사 목록을 불러오지 못했습니다. ', S.error),
      h('button', { type: 'button', class: 'btn', id: 'survey-retry', onclick: () => loadSurvey() }, S.loaded ? '새로고침' : '다시 시도'),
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
  // 목록에서 빠진 필지를 고른 채로 두지 않는다.
  if (S.selectedId !== null && !S.parcels.some((p) => p.id === S.selectedId)) S.selectedId = null;
  const byGroup = groupByEupmyeon(S.parcels);
  // 없어진 읍면은 펼침 기억에서 뺀다.
  const keys = new Set(byGroup.map(groupKey));
  for (const k of S.openGroups) if (!keys.has(k)) S.openGroups.delete(k);
  fill(
    listBox,
    byGroup.map((g, i) => {
      const key = groupKey(g);
      const count = h('span', { class: 'group-count' });
      const unsaved = h('span', { class: 'group-unsaved' });
      // 홈 포인트 시군 묶음과 같은 마크업(button.group-head·aria-expanded·aria-controls·.chevron)이다.
      // 접어도 줄(DOM)은 지우지 않고 숨기기만 한다: 적던 글(draft)·초점·저장 흐름이 줄 요소를 쓰기 때문이다.
      const head = h(
        'button',
        { type: 'button', class: 'group-head', 'aria-expanded': 'false', 'aria-controls': `survey-items-${i}`, title: '펼치기/접기', onclick: () => toggleGroup(key) },
        h('span', { class: 'group-name' }, [g.sigun, g.eupmyeon].filter(Boolean).join(' ')),
        count,
        unsaved,
        h('span', { class: 'chevron', 'aria-hidden': 'true' }, '▸'),
      );
      const ul = h('ul', { class: 'survey-items', id: `survey-items-${i}` }, g.parcels.map(rowNode));
      const entry = { key, head, ul, count, unsaved, parcels: g.parcels };
      groups.push(entry);
      // 저장에 실패했거나 충돌한 줄이 든 묶음은 접혀 있으면 안내가 안 보이므로 펼친다.
      if (g.parcels.some((p) => needsLook(p.id))) S.openGroups.add(key);
      applyOpen(entry);
      return h('section', { class: 'survey-group', 'aria-labelledby': `survey-group-${i}` }, h('h2', { class: 'survey-group-head', id: `survey-group-${i}` }, head), ul);
    }),
  );
  syncCounts();
}

const groupKey = (g) => `${g.sigun}|${g.eupmyeon}`;
function applyOpen(g) {
  const open = S.openGroups.has(g.key);
  g.head.setAttribute('aria-expanded', String(open));
  g.ul.hidden = !open;
}
function toggleGroup(key) {
  if (!S.openGroups.delete(key)) S.openGroups.add(key);
  applyOpen(groups.find((g) => g.key === key));
}
// 필지가 든 읍면 묶음을 펼친다(핀으로 고를 때). 이미 펼쳐 있으면 그대로.
function openGroupOf(id) {
  const g = groups.find((x) => x.parcels.some((p) => p.id === id));
  if (g && !S.openGroups.has(g.key)) {
    S.openGroups.add(g.key);
    applyOpen(g);
  }
}

// 읍면 머리글의 "필지 12 · 결과 3/12"와 맨 위 요약.
// 저장하지 못한 글(입력 중·저장 중·실패·충돌)이 있는 묶음은 머리에 "저장 안 됨 n"을 보인다(접혀 있어도 알 수 있게. 머리 글자라 화면 읽기에도 읽힌다).
function syncCounts() {
  for (const g of groups) {
    g.count.textContent = `필지 ${g.parcels.length} · 결과 ${countDone(g.parcels)}/${g.parcels.length}`;
    const n = g.parcels.filter((p) => { const st = drafts.get(p.id)?.status; return st && st !== 'saved'; }).length;
    g.unsaved.textContent = n > 0 ? `저장 안 됨 ${n}` : '';
  }
  renderToolbar();
}
// 사람이 봐야 하는 줄: 저장 실패·충돌.
const needsLook = (id) => ['error', 'conflict'].includes(drafts.get(id)?.status);

function rowNode(p) {
  const r = { p, done: !!resultOf(p) };
  const label = addressOf(p);
  r.status = h('p', { class: 'survey-status' });
  r.routeBox = h('div', { class: 'survey-route', id: `survey-route-${p.id}` });
  r.select = h(
    'select',
    { class: 'survey-result', 'aria-label': `${label} 답사 결과`, onchange: (e) => edit(p.id, { result: e.target.value || null }, { now: true }) },
    h('option', { value: '' }, '결과 없음'),
    SURVEY_RESULTS.map((v) => h('option', { value: v }, v)),
  );
  const d0 = drafts.get(p.id); // 목록을 다시 받은 뒤에도 적던 값이 남아 있으면 그것을 보인다
  r.select.value = (d0 ? d0.result : p.result) ?? '';
  r.memo = h('textarea', {
    class: 'survey-memo',
    rows: 2,
    maxlength: 2000,
    placeholder: '메모',
    'aria-label': `${label} 메모`,
    oninput: (e) => edit(p.id, { memo: e.target.value }),
    onchange: () => drafts.get(p.id)?.status === 'dirty' && saveNow(p.id),
  });
  r.memo.value = (d0 ? d0.memo : p.memo) ?? '';
  rows.set(p.id, r);
  syncRow(p.id);
  renderRoute(p.id);
  const selected = p.id === S.selectedId;
  // 줄 머리(순서·주소·우선)가 고르기 단추다: 누르면 지도가 이 필지로 옮겨 가고 줄이 강조된다. 결과·메모 칸은 단추 밖에 있어 눌러도 다시 고르지 않는다.
  r.head = h(
    'button',
    { type: 'button', class: 'survey-row-head', 'aria-current': String(selected), onclick: () => selectParcel(p.id, { pan: true }) },
    h('span', { class: 'survey-seq', 'aria-label': `답사순서 ${p.seq ?? '없음'}` }, p.seq ?? '-'),
    h('span', { class: 'survey-address' }, label),
    p.priority && h('span', { class: 'badge survey-priority', 'data-priority': p.priority }, `우선 ${p.priority}`),
  );
  r.li = h(
    'li',
    { class: selected ? 'survey-row selected' : 'survey-row', 'data-id': p.id },
    r.head,
    h(
      'div',
      { class: 'survey-meta' },
      p.other_crop && h('span', {}, `다른 팀 작물 ${p.other_crop}`),
      p.area != null && h('span', {}, `면적 ${number(p.area)}㎡`),
      p.jimok && h('span', {}, `지목 ${p.jimok}`),
    ),
    r.routeBox,
    r.select,
    r.memo,
    r.status,
  );
  return r.li;
}

// ── 고르기: 목록 줄 ↔ 지도 핀 ─────────────────────────────

// 고르기를 푼다: 줄 강조·핀 선택이 사라진다. 고르면서 펼친 읍면 묶음은 그대로 둔다.
function clearSelection() {
  const id = S.selectedId;
  if (id === null) return;
  S.selectedId = null;
  const r = rows.get(id);
  r?.li.classList.remove('selected');
  r?.head.setAttribute('aria-current', 'false');
  renderMap();
}

// Esc(안드로이드 앱의 [뒤로]도 이 키를 보낸다): 답사 탭에서는 고른 필지를 풀고, 고른 것이 없으면 홈 포인트 탭으로 돌아간다.
// 가려진 홈 포인트 화면은 건드리지 않는다(detail-ui.js도 답사 탭이 열려 있으면 Esc를 무시한다).
// 입력 칸(메모·결과·검색) 안의 Esc, 이미 다른 곳이 처리한 Esc, 펼쳐진 ☰ 메뉴가 있을 때는 아무것도 하지 않는다.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || S.tab !== 'survey') return;
  if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
  if (document.querySelector('.topbar.menu-open')) return;
  // 이 Esc는 여기서 끝낸다(홈 탭으로 바꾼 직후 detail-ui.js의 Esc 처리가 같은 키로 홈 상세를 닫지 않게).
  e.stopImmediatePropagation();
  if (S.selectedId !== null) clearSelection();
  else {
    showTab('home');
    tabButtons.home.focus();
  }
});

const REVEAL_GAP = 8;

// 고른 줄을 목록 맨 위에 둔다(홈 포인트 detail-ui.js revealSelected와 같은 규칙). 애니메이션 없이 바로 옮긴다.
function revealRow(id) {
  const li = rows.get(id)?.li;
  if (!li || view.hidden) return;
  panel.scrollTop += li.getBoundingClientRect().top - panel.getBoundingClientRect().top - REVEAL_GAP;
}

// 필지를 고른다. 줄이 강조되고(접힌 읍면이면 펼치고), 지도에서 고른 핀이 커진다. pan: 지도를 그 필지로 옮김, focus: 초점을 그 줄로.
function selectParcel(id, { pan = false, focus = false } = {}) {
  const r = rows.get(id);
  if (!r) return;
  const prev = S.selectedId;
  S.selectedId = id;
  openGroupOf(id);
  if (prev !== id) {
    const old = prev === null ? null : rows.get(prev);
    old?.li.classList.remove('selected');
    old?.head.setAttribute('aria-current', 'false');
  }
  r.li.classList.add('selected');
  r.head.setAttribute('aria-current', 'true');
  renderMap();
  if (pan) mapView.panTo(r.p);
  revealRow(id);
  if (focus) r.head.focus({ preventScroll: true });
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
      // 필지가 목록에서 빠졌으면 다시 저장해도 안 되므로, 적던 글을 버리고 목록을 새로 받는 길을 준다.
      d.gone
        ? h('button', { type: 'button', class: 'btn small survey-discard', onclick: () => discardAndReload(id) }, '버리고 목록 새로 받기')
        : h('button', { type: 'button', class: 'btn small survey-retry', onclick: () => saveNow(id) }, '다시 저장'),
    );
  } else if (d?.status === 'conflict') {
    // 다른 사람이 먼저 고친 칸만 서버 값을 보여 준다. 내가 친 글은 칸에 그대로 있다.
    const lines = d.conflictFields.map((f) => (f === 'result' ? `결과 ${d.latest.result ?? '없음'}` : `메모 ${d.latest.memo || '(비어 있음)'}`));
    fill(
      r.status,
      h(
        'div',
        { class: 'survey-conflict' },
        h('p', { class: 'survey-conflict-message' }, '다른 사람이 먼저 고쳤습니다.'),
        h('p', { class: 'survey-conflict-latest' }, `서버 값: ${lines.join(' / ')}`),
        h(
          'div',
          { class: 'button-row' },
          h('button', { type: 'button', class: 'btn small survey-keep-mine', onclick: () => keepMine(id) }, '내 값으로 저장'),
          h('button', { type: 'button', class: 'btn small survey-take-latest', onclick: () => takeLatest(id) }, '서버 값 쓰기'),
        ),
      ),
    );
  } else {
    fill(r.status, d?.status === 'saved' && h('span', { class: 'survey-saved' }, '✓ 저장됨'), who && h('span', { class: 'survey-who' }, who));
  }
  if (needsLook(id)) openGroupOf(id); // 접힌 묶음 안이면 펼친다(스크롤·초점은 옮기지 않는다)
  syncCounts();
  // 결과를 적었는지가 바뀌면 핀 색이 바뀐다.
  const done = !!resultOf(p);
  if (r.done !== done) {
    r.done = done;
    queueMap();
  }
}

// ── 길찾기 ────────────────────────────────────────────

// 목적지는 파일의 위도·경도 그대로(주소 변환 없음). 앱 고르기·열기는 홈 포인트 탭과 같은 directions-ui.js가 하고, 여기서는 이름 없이 아이콘 4개만 늘 보인다.
function renderRoute(id) {
  const r = rows.get(id);
  if (!r) return;
  fill(r.routeBox, routeActions({ id: `survey-${id}`, name: addressOf(r.p), lat: r.p.lat, lng: r.p.lng }, { rerender: () => renderRoute(id), noteId: `survey-route-note-${id}`, iconOnly: true }));
}

// ── 결과·메모 저장 ──────────────────────────────────────

// change: { result } 또는 { memo }. now이면 바로(결과 고르기), 아니면 마지막 입력 1초 뒤(메모).
function edit(id, change, { now = false } = {}) {
  const r = rows.get(id);
  if (!r) return;
  let d = drafts.get(id);
  if (!d) {
    const base = { result: normField('result', r.p.result), memo: normField('memo', r.p.memo) };
    d = { result: base.result, memo: base.memo, base, status: 'saved', error: null, gone: false, latest: null, conflictFields: [], timer: null, promise: null };
    drafts.set(id, d);
  }
  Object.assign(d, change);
  clearTimeout(d.timer);
  d.timer = null;
  // 충돌 중에는 사람이 고르기 전까지 저절로 저장하지 않는다(적던 글은 계속 고칠 수 있다). 저장 중이면 끝난 뒤 이어서 저장한다.
  if (d.status === 'conflict' || d.status === 'saving') {
    syncRow(id);
    return;
  }
  if (now) saveNow(id);
  else {
    d.status = 'dirty';
    d.timer = setTimeout(() => saveNow(id), SAVE_DELAY_MS);
  }
  syncRow(id);
}

// draft의 칸 하나를 바꾸고, 입력 칸에도 보인다(내가 안 고친 칸이 서버 값으로 바뀔 때만 부른다).
function setField(id, f, value) {
  const d = drafts.get(id);
  const r = rows.get(id);
  d[f] = value;
  if (!r) return;
  if (f === 'result') r.select.value = value ?? '';
  else if (r.memo.value !== value) r.memo.value = value;
}

const isChanged = (d) => FIELDS.some((f) => d[f] !== d.base[f]);

function saveNow(id) {
  const d = drafts.get(id);
  if (!d) return Promise.resolve();
  clearTimeout(d.timer);
  d.timer = null;
  if (d.status === 'saving') return d.promise;
  d.promise = runSave(id, d).finally(() => {
    d.promise = null;
  });
  return d.promise;
}

async function runSave(id, d) {
  if (!rows.has(id)) return;
  const sent = { result: d.result, memo: d.memo };
  const base = { ...d.base };
  d.status = 'saving';
  d.error = null;
  syncRow(id);
  const epoch = authEpoch;
  let res;
  try {
    res = await api.saveSurvey(id, sent.result, sent.memo, base.result, base.memo);
    if (!res?.row) throw new Error('저장 결과를 받지 못했습니다.');
  } catch (err) {
    if (authFailed(err) || epoch !== authEpoch || drafts.get(id) !== d) return;
    d.status = 'error';
    d.error = err.message;
    // 다른 사람이 그 필지를 뺀 파일을 올렸다: 다시 저장해도 안 된다.
    d.gone = /필지를 찾을 수 없습니다/.test(err.message);
    syncRow(id);
    // 줄이 화면 밖에 있을 수 있어 알림으로도 알린다(적던 글과 안내는 줄에 남아 있다).
    toast(`답사 결과를 저장하지 못했습니다: ${err.message}`);
    return;
  }
  if (epoch !== authEpoch || drafts.get(id) !== d) return;
  const r = rows.get(id);
  Object.assign(r.p, res.row);
  const server = { result: normField('result', res.row.result), memo: normField('memo', res.row.memo) };
  d.base = server;
  d.row = res.row;
  d.savedAt = Date.now();
  if (res.conflict) {
    // 내가 안 고친 칸은 서버 값을 따르고, 내가 고친 칸이 서버에서도 바뀌어 있으면 내 글을 두고 서버 값을 알린다.
    d.conflictFields = FIELDS.filter((f) => base[f] !== server[f] && d[f] !== base[f] && d[f] !== server[f]);
    for (const f of FIELDS) if (d[f] === base[f]) setField(id, f, server[f]);
    if (d.conflictFields.length > 0) {
      d.status = 'conflict';
      d.latest = res.row;
      syncRow(id);
      toast('다른 사람이 먼저 고친 답사 결과가 있습니다. 필지 줄에서 확인해 주세요.');
      return;
    }
  } else {
    // 내가 안 고친 칸은 서버의 현재 값으로 맞춘다(그 칸은 건드리지 않았으므로 다른 사람의 값이 남아 있다).
    for (const f of FIELDS) if (d[f] === sent[f]) setField(id, f, server[f]);
  }
  d.latest = null;
  d.conflictFields = [];
  // 저장하는 사이 더 고쳤으면 이어서 저장한다(promise가 끝난 다음 차례에).
  if (isChanged(d)) {
    d.status = 'dirty';
    d.timer = setTimeout(() => saveNow(id), 0);
  } else d.status = 'saved';
  syncRow(id);
}

// 충돌 안내의 [내 값으로 저장]: 서버 값을 본 것으로 치고(base가 이미 서버 값) 내 값을 다시 보낸다.
function keepMine(id) {
  const d = drafts.get(id);
  if (!d) return;
  d.status = 'dirty';
  d.latest = null;
  saveNow(id);
}

// 충돌 안내의 [서버 값 쓰기]: 내 글을 버리고 서버 값을 칸에 넣는다.
function takeLatest(id) {
  const d = drafts.get(id);
  if (!d) return;
  for (const f of FIELDS) setField(id, f, d.base[f]);
  d.status = 'saved';
  d.latest = null;
  d.conflictFields = [];
  syncRow(id);
}

// 저장할 수 없게 된 필지(목록에서 빠짐)의 적던 글을 버리고 목록을 새로 받는다.
function discardAndReload(id) {
  const d = drafts.get(id);
  if (d) clearTimeout(d.timer);
  drafts.delete(id);
  // 목록을 받는 중이거나 올리는 중이라 지금 다시 받지 못해도, 줄은 적던 글·안내를 버리고 마지막으로 받은 서버 값으로 돌린다.
  const r = rows.get(id);
  if (r) {
    r.select.value = r.p.result ?? '';
    r.memo.value = r.p.memo ?? '';
    syncRow(id);
  }
  if (S.busy || S.loading) return;
  loadSurvey();
}

// 기다리던 글을 지금 저장한다(화면을 숨길 때·페이지를 떠날 때).
function flushDrafts() {
  for (const [id, d] of drafts) if (d.status === 'dirty') saveNow(id);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushDrafts();
});
window.addEventListener('pagehide', flushDrafts);

// 저장하지 못한(입력 중·저장 중·실패·충돌) 글이 남았는지.
export const surveyUnsaved = () => [...drafts.values()].some((d) => d.status !== 'saved');
// 올리기·내려받기를 막는 글: 필지가 빠져 저장할 수 없는 글(gone)은 막지 않는다. 그 줄에서 버릴 수 있다.
const blocking = () => [...drafts.values()].some((d) => d.status !== 'saved' && !d.gone);

// 기다리던·저장 중인 글을 모두 저장하고 끝나기를 기다린다(로그아웃·올리기·내려받기 전). 저장하는 사이 더 친 글까지(최대 3번).
export async function saveAllSurvey() {
  for (let i = 0; i < 3; i++) {
    flushDrafts();
    await Promise.allSettled([...drafts.values()].map((d) => d.promise).filter(Boolean));
    if (![...drafts.values()].some((d) => d.status === 'dirty' || d.status === 'saving')) return;
  }
}

// 실패한 저장을 다시 보낸다(인터넷이 돌아왔을 때). 필지가 빠진 실패는 다시 보내도 같다.
export function retryFailedSurvey() {
  for (const [id, d] of drafts) if (d.status === 'error' && !d.gone) saveNow(id);
}

// 올리기·내려받기 전에 적던 글을 저장한다. 저장하지 못한 글이 남으면 false(알림).
async function settle() {
  await saveAllSurvey();
  if (!blocking()) return true;
  for (const [id, d] of drafts) if (d.status !== 'saved' && !d.gone) openGroupOf(id);
  toast('저장하지 못한 답사 결과가 있습니다. 먼저 [다시 저장]하거나 충돌을 해결해 주세요.');
  return false;
}

// ── 엑셀 올리기·내려받기 ───────────────────────────────

function onFile() {
  const file = fileInput.files?.[0];
  fileInput.value = ''; // 같은 파일을 다시 골라도 change가 오게
  if (file) importFile(file);
}

// 답사 탭이 열려 있을 때 화면에 끌어다 놓은 파일(import-ui.js). 홈 포인트의 CSV 가져오기로 보내지 않고, .xlsx 한 개면 여기서 올린다.
export const surveyTabOpen = () => S.tab === 'survey';
export function dropSurveyFiles(files) {
  const file = [...files].find((f) => /\.xlsx$/i.test(f.name));
  if (!file) toast('답사 탭에는 .xlsx 파일만 올릴 수 있습니다.');
  else if (files.length > 1) toast('파일을 하나만 놓아 주세요.');
  else importFile(file);
}

// 올리기 전에 지금 목록과 비교해 몇 개가 새로 생기고 갱신되고 빠지는지(그중 결과가 있는 필지는 몇 개인지) 보여 주고 묻는다.
// 빠지는 필지가 있으면 한 번 더 묻는다.
function confirmImport(file, parcels, current, missing) {
  const inFile = new Set(parcels.map(surveyKey));
  const keys = new Set(current.map(surveyKey));
  const fresh = parcels.filter((p) => !keys.has(surveyKey(p))).length;
  const gone = current.filter((p) => !inFile.has(surveyKey(p)));
  const goneWithResult = gone.filter((p) => p.result).length;
  const missingNote = missing.length > 0 ? `\n파일에 없는 열: ${missing.join(', ')}, 이 열의 기존 값은 비워집니다.` : '';
  const summary = `"${file.name}"에서 필지 ${parcels.length}개를 읽었습니다.\n새로 ${fresh}개, 기존 ${parcels.length - fresh}개(파일 내용으로 갱신), 목록에서 빠짐 ${gone.length}개(그중 답사 결과가 있는 필지 ${goneWithResult}개).${missingNote}\n올릴까요?`;
  if (!confirm(summary)) return false;
  if (gone.length === 0) return true;
  return confirm(`파일에 없는 필지 ${gone.length}개(그중 답사 결과가 있는 필지 ${goneWithResult}개)가 목록과 엑셀 내려받기에서 빠집니다.\n결과·메모는 지워지지 않고, 같은 필지를 다시 올리면 돌아옵니다.\n그래도 올릴까요?`);
}

async function importFile(file) {
  if (S.busy) return;
  const epoch = authEpoch;
  // 저장을 기다리는 동안에도 잠가 둔다(올리기를 두 번 시작하지 않게).
  S.busy = 'import';
  S.notice = null;
  S.errors = [];
  renderToolbar();
  try {
    const settled = await settle();
    // 기다리는 사이 로그아웃·다른 계정 로그인이 있었으면 그 화면(새 S)을 건드리지 않고 끝낸다.
    if (epoch !== authEpoch || !settled) return;
    let sheets;
    try {
      // 큰 시트가 섞인 파일에서도 '1차 답사' 시트만 읽는다.
      sheets = await readXlsx(await file.arrayBuffer(), { sheetFilter: isSurveySheetName });
    } catch (err) {
      if (epoch !== authEpoch) return;
      if (!(err instanceof XlsxError)) api.logCause('답사 파일 읽기 실패', err);
      S.errors = [err instanceof XlsxError ? err.message : '파일을 읽지 못했습니다. 다시 골라 주세요.'];
      return;
    }
    if (epoch !== authEpoch) return;
    const { parcels, errors, missing } = sheets.length === 0 ? { parcels: [], errors: [`'${SURVEY_SHEET}' 시트를 찾을 수 없습니다.`], missing: [] } : readSurveySheets(sheets);
    if (errors.length > 0) {
      S.errors = errors;
      return;
    }
    // 화면의 목록이 낡았을 수 있어 서버의 지금 목록과 비교한다.
    const current = await api.listSurvey();
    if (epoch !== authEpoch) return;
    if (!confirmImport(file, parcels, current, missing)) return;
    const res = await api.importSurvey(parcels);
    if (epoch !== authEpoch) return;
    S.notice = `올렸습니다. 새로 ${res.inserted}, 갱신 ${res.updated}, 목록에서 빠짐 ${res.removed}, 되살림 ${res.restored}`;
    toast(S.notice);
    await loadSurvey({ silent: true, announce: true, refit: true });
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
  if (S.busy) return;
  const epoch = authEpoch;
  S.busy = 'export';
  S.notice = null;
  S.errors = [];
  renderToolbar();
  try {
    const settled = await settle();
    if (epoch !== authEpoch || !settled) return;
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
