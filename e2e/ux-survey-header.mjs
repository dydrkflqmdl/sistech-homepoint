// 답사 탭에서 머리글·올리기 경로(1차 재작업):
//  (A) 답사 탭이 열려 있는 동안 머리글의 [CSV 가져오기]·[내보내기]는 보이지 않고(휴대폰 ☰ 안도), 홈 포인트로 돌아오면 다시 보임.
//      [계정 관리]는 남아 홈 포인트로 바꿔 열고 창이 실제로 보임. 열려 있던 [내보내기] 메뉴는 답사 탭으로 가면 닫힘.
//  (B) 올리기는 "1차 답사" 시트만 읽음(다른 시트가 열 상한을 넘어도 올라감), 파일에 없는 선택 열이 있으면 확인 창에 그 열 이름과 "기존 값은 비워집니다".
//  (C) 올리기 전 저장을 기다리는 사이 로그아웃·재로그인해도 [올리는 중…]이 잠긴 채 남거나 앞 사람의 오류·확인 창이 뜨지 않음.
//  (D) 목록을 받는 중·올리는 중이라 바로 다시 받지 못해도 [버리고 목록 새로 받기]는 그 줄을 서버 값으로 되돌림.
// 값은 모두 가짜다.
import fs from 'node:fs';
import path from 'node:path';
import { Q1_CSV, RESULTS, launch, PROJECT, prepare, reporter, sleep } from './lib.mjs';

const { writeXlsx } = await import(PROJECT + '/public/xlsx.js');
const { SURVEY_SHEET, surveyExportRows } = await import(PROJECT + '/public/survey.js');
const { check, finish } = reporter('ux-survey-header');
const b = await launch('ux-survey-header', { viewport: [390, 844, true] });
const ev = b.ev;
const ADMIN = 'admin@sistech.test';

const parcel = (o) => ({
  sigun: '서산시', eupmyeon: '가나면', seq: 1, priority: 'A', address: '가짜리 1-1', pnu: '4421025021100010001', area: 100, jimok: '전', uncult: null,
  team1: null, team2: null, other_crop: '마늘', home: 'H01', home_km: 1, lat: 36.8, lng: 126.4, photo: null, ...o,
});
const mk = (n, o = {}) => parcel({ seq: n, address: `가짜리 ${n}-${n}`, pnu: `44210250211000${String(n).padStart(2, '0')}${String(n).padStart(3, '0')}`, lat: 36.8 + n / 100, lng: 126.4 + n / 100, ...o });
const A = mk(1);
const B = mk(2);
const accounts = [{ id: 'user-' + ADMIN, login_id: null, email: ADMIN, created_at: '2026-10-01T00:00:00Z', last_sign_in_at: null, is_admin: true }];

const calls = (name) => ev(`__fake.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.params ?? null)`);
const row = (id) => `document.querySelector('#survey-list [data-id="${id}"]')`;
const typeMemo = (id, text) => ev(`(() => { const t = ${row(id)}.querySelector('textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); })()`);
// 창이 실제로 보이는지: hidden 속성·visibility(조상 포함)·크기.
const shown = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el || el.hidden) return null; const r = el.getBoundingClientRect(); return { visible: el.checkVisibility({ visibilityProperty: true }), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
const tabState = () => ev(`({ home: document.querySelector('#tab-home').getAttribute('aria-selected'), survey: document.querySelector('#tab-survey').getAttribute('aria-selected'), open: document.querySelector('.app').classList.contains('survey-open'), view: document.querySelector('#survey-view').hidden })`);
const okShown = (s) => !!s && s.visible && s.w > 100 && s.h > 40;
const writeFile = (name, sheets) => {
  const file = path.join(RESULTS, name);
  fs.writeFileSync(file, writeXlsx(sheets));
  return file;
};
const openSurvey = async (opts = {}) => {
  await prepare(b, { places: [], email: ADMIN, admins: [ADMIN], accounts, surveyUsers: [ADMIN], survey: [A, B], ...opts });
  await b.waitFor(`!document.querySelector('#tabs').hidden`, 4000);
  await ev(`document.querySelector('#tab-survey').click()`);
  await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === ${(opts.survey ?? [A, B]).length}`, 4000);
};

// ── (A) 머리글 동작 ──
// 장소 데이터를 다루는 [CSV 가져오기]·[내보내기]는 답사 탭이 열려 있는 동안 보이지 않고(휴대폰 ☰ 안도), 홈 포인트로 돌아오면 다시 보인다.
// [계정 관리]·로그아웃은 남고, [계정 관리]는 홈 포인트로 바꿔 열어 창이 실제로 보인다.
const shownNow = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.hidden && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().height > 0; })()`);
const placeButtons = async () => ({ imp: await shownNow('#import-button'), exp: await shownNow('#export-button'), acc: await shownNow('#accounts-button'), out: await shownNow('#logout-button') });
await openSurvey();
let v = { tab: await tabState(), layout: await ev(`getComputedStyle(document.querySelector('.layout')).visibility`) };
check('(준비) 답사 탭이 열려 있고 홈 포인트 화면(.layout)은 가려져 있음', v.tab.survey === 'true' && v.tab.open && v.layout === 'hidden', v);

// 휴대폰: ☰ 메뉴 안
await ev(`document.querySelector('#menu-button').click()`);
v = await placeButtons();
check('휴대폰 답사 탭 ☰ 메뉴: [CSV 가져오기]·[내보내기]는 없고 [계정 관리]·로그아웃은 있음', !v.imp && !v.exp && v.acc && v.out, v);
await b.shot('ux-survey-header-menu-390');
await ev(`document.querySelector('#accounts-button').click()`);
await b.waitFor(`document.querySelector('#accounts-panel input[data-survey-user]')`, 3000);
v = { tab: await tabState(), panel: await shown('#accounts-panel') };
check('휴대폰 ☰ → [계정 관리]: 홈 포인트 탭으로 돌아오고 계정 관리 창이 실제로 보임(visibility·크기)', v.tab.home === 'true' && !v.tab.open && v.tab.view && okShown(v.panel), v);
await b.shot('ux-survey-header-accounts-390');
await ev(`document.querySelector('#accounts-close').click()`);
await sleep(200);
await ev(`document.querySelector('#menu-button').click()`);
v = await placeButtons();
check('휴대폰 홈 포인트 탭 ☰ 메뉴: [CSV 가져오기]·[내보내기]가 다시 보임', v.imp && v.exp && v.acc && v.out, v);
await ev(`document.querySelector('#menu-button').click()`);

// 열려 있던 [내보내기] 메뉴는 답사 탭으로 옮겨 가면 닫힌다.
await b.setViewport(1280, 800, false);
await sleep(300);
v = await placeButtons();
check('넓은 화면 홈 포인트 탭: [CSV 가져오기]·[내보내기]·[계정 관리]·로그아웃이 모두 보임', v.imp && v.exp && v.acc && v.out, v);
await ev(`document.querySelector('#export-button').click()`);
check('(준비) [내보내기] 메뉴가 열려 있음', (await shown('#export-menu'))?.visible === true);
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(200);
v = { ...(await placeButtons()), menu: await ev(`document.querySelector('#export-menu').hidden`), tab: await tabState() };
check('넓은 화면 답사 탭: [CSV 가져오기]·[내보내기]가 사라지고(열려 있던 메뉴도 닫힘) [계정 관리]·로그아웃은 남음', !v.imp && !v.exp && v.acc && v.out && v.menu && v.tab.survey === 'true', v);
await b.shot('ux-survey-header-survey-1280');
await ev(`document.querySelector('#accounts-button').click()`);
await b.waitFor(`document.querySelector('#accounts-panel input[data-survey-user]')`, 3000);
v = { tab: await tabState(), panel: await shown('#accounts-panel') };
check('넓은 화면 [계정 관리]: 홈 포인트 탭으로 돌아오고 창이 실제로 보임', v.tab.home === 'true' && !v.tab.open && okShown(v.panel), v);
await ev(`document.querySelector('#accounts-close').click()`);
await sleep(200);
v = await placeButtons();
check('홈 포인트로 돌아오면 [CSV 가져오기]·[내보내기]가 다시 보이고 [CSV 가져오기]로 가져오기 창이 열림', v.imp && v.exp, v);
await ev(`document.querySelector('#import-button').click()`);
await b.setFiles('#csv-input', [Q1_CSV]);
await b.waitFor(`!document.querySelector('#import-panel').hidden`, 3000);
v = { tab: await tabState(), panel: await shown('#import-panel') };
check('넓은 화면 홈 포인트 탭 [CSV 가져오기]: 가져오기 창이 실제로 보임', v.tab.home === 'true' && okShown(v.panel), v);
await b.shot('ux-survey-header-import-1280');
await b.setViewport(390, 844, true);

// ── (B) 시트 고르기·빠진 열 안내 ──
await openSurvey();
const rowsFor = (parcels, dropHeader = null) => {
  const all = surveyExportRows(parcels);
  const drop = dropHeader === null ? -1 : all[0].indexOf(dropHeader);
  return all.map((r) => r.filter((_, i) => i !== drop));
};
// 다른 시트: 열 상한(2000)을 넘는 시트. 걸러지지 않으면 읽다가 "시트가 너무 큽니다"로 막힌다.
const wide = { name: '메모', rows: [Array.from({ length: 2500 }, () => 'x')] };
const fileFull = writeFile('survey-header-full.xlsx', [wide, { name: SURVEY_SHEET, rows: rowsFor([A, B]) }]);
const fileMissing = writeFile('survey-header-missing.xlsx', [{ name: SURVEY_SHEET, rows: rowsFor([A, B], '다른 팀 작물') }]);
const fileOnlyWide = writeFile('survey-header-onlywide.xlsx', [wide]);
await ev(`window.__confirms = []; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }`);
await b.setFiles('#survey-file', [fileFull]);
await b.waitFor(`window.__confirms.length >= 1`, 4000);
await b.waitFor(`!document.querySelector('#survey-notice').hidden`, 4000);
let c = await ev(`window.__confirms.slice()`);
check('다른 시트가 열 상한을 넘어도 "1차 답사" 시트만 읽어 올라감(시트가 너무 큽니다 오류 없음)', /필지 2개를 읽었습니다/.test(c[0]) && (await calls('import_survey')).length === 1 && (await ev(`document.querySelector('#survey-errors').hidden`)), c);
check('열이 다 있는 파일의 확인 창에는 "파일에 없는 열" 문구가 없음', !/파일에 없는 열/.test(c[0]), c[0]);

await b.waitFor(`!document.querySelector('#survey-upload').disabled`, 4000);
await ev(`window.__confirms.length = 0`);
await b.setFiles('#survey-file', [fileMissing]);
await b.waitFor(`window.__confirms.length >= 1`, 4000);
await b.waitFor(`(__fake.calls.filter(c => c.name === 'import_survey').length) === 2`, 4000);
c = await ev(`window.__confirms.slice()`);
check('머리글 한 열(다른 팀 작물)이 빠진 파일: 확인 창에 "파일에 없는 열: 다른 팀 작물, 이 열의 기존 값은 비워집니다."', /파일에 없는 열: 다른 팀 작물, 이 열의 기존 값은 비워집니다\./.test(c[0]), c[0]);
const sent = (await calls('import_survey'))[1];
check('그 열은 올리는 행에서 모두 비어 있음(기존 값이 비워진다는 안내와 같은 동작)', JSON.stringify(sent).includes('"other_crop":null') && !JSON.stringify(sent).includes('"other_crop":"마늘"'), JSON.stringify(sent).slice(0, 300));

// "1차 답사" 시트가 없는 파일(다른 시트만 있음)
await b.waitFor(`!document.querySelector('#survey-upload').disabled`, 4000); // 앞 올리기(목록 다시 받기까지)가 끝나야 다음 파일을 받는다
await ev(`window.__confirms.length = 0`);
await b.setFiles('#survey-file', [fileOnlyWide]);
await b.waitFor(`!document.querySelector('#survey-errors').hidden`, 3000);
v = { err: await ev(`document.querySelector('#survey-errors').textContent`), imports: (await calls('import_survey')).length, confirms: await ev(`window.__confirms.length`) };
check(`'${SURVEY_SHEET}' 시트가 없으면 그 안내만 보이고 확인 창·올리기 호출 없음`, new RegExp(`'${SURVEY_SHEET}' 시트를 찾을 수 없습니다`).test(v.err) && v.imports === 2 && v.confirms === 0, v);

// ── (C) 올리기 전 저장을 기다리는 사이 세션이 바뀜 ──
await openSurvey();
await ev(`window.__confirms = []; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }; __fake.rpcDelay.save_survey = 1500`);
await typeMemo(1, '저장 중인 글');
await b.waitFor(`${row(1)}.querySelector('.survey-status').textContent.includes('저장 중')`, 2000);
const imports0 = (await calls('import_survey')).length;
await b.setFiles('#survey-file', [fileFull]);
await b.waitFor(`document.querySelector('#survey-upload').textContent === '올리는 중…'`, 2000);
check('저장을 기다리는 동안에도 [올리는 중…]으로 잠겨 있음(두 번 시작하지 않게)', await ev(`document.querySelector('#survey-upload').disabled`));
await ev(`__fake.externalSignOut()`);
await b.waitFor(`!document.querySelector('#login').hidden`, 3000);
await ev(`__fake.rpcDelay.save_survey = 0`);
await ev(`document.querySelector('#login-id').value = ${JSON.stringify(ADMIN)}; document.querySelector('#login-password').value = 'test1234'; document.querySelector('#login-submit').click()`);
await b.waitFor(`!document.querySelector('.app').hidden && !document.querySelector('#tabs').hidden`, 5000);
await ev(`document.querySelector('#tab-survey').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 2`, 4000);
await sleep(1800); // 앞 저장이 끝나 올리기가 이어질 시간
v = {
  btn: await ev(`document.querySelector('#survey-upload').textContent`),
  disabled: await ev(`document.querySelector('#survey-upload').disabled`),
  errors: await ev(`document.querySelector('#survey-errors').hidden`),
  notice: await ev(`document.querySelector('#survey-notice').hidden`),
  confirms: await ev(`window.__confirms.length`),
  imports: (await calls('import_survey')).length - imports0,
};
check('저장을 기다리던 올리기는 로그아웃·재로그인 뒤 조용히 끝남: [엑셀 올리기]가 잠기지 않고, 오류·알림·확인 창·올리기 호출 없음', v.btn === '엑셀 올리기' && !v.disabled && v.errors && v.notice && v.confirms === 0 && v.imports === 0, v);
await b.waitFor(`!document.querySelector('#survey-upload').disabled`, 1000);
await ev(`window.__confirms.length = 0`);
await b.setFiles('#survey-file', [fileFull]);
await b.waitFor(`window.__confirms.length >= 1`, 4000);
check('새 로그인에서는 올리기가 정상으로 시작됨', /필지 2개를 읽었습니다/.test(await ev(`window.__confirms[0]`)));

// ── (D) 올리는 중에 [버리고 목록 새로 받기] ──
await openSurvey();
await ev(`(() => { const s = JSON.parse(localStorage.getItem('__fake_survey')); s.rows.find(r => r.id === 2).removed_at = new Date().toISOString(); localStorage.setItem('__fake_survey', JSON.stringify(s)); })()`);
await typeMemo(2, '버릴 글');
await b.waitFor(`${row(2)}.querySelector('.survey-discard')`, 3000);
check('(준비) 빠진 필지에 적던 글: 줄에 "저장 안 됨"과 [버리고 목록 새로 받기]', /저장 안 됨/.test(await ev(`${row(2)}.querySelector('.survey-status').textContent`)));
const lists0 = (await calls('list_survey')).length;
// 올리기 확인 창이 떠 있는 동안(올리는 중) 단추를 누른다. confirm은 동기이므로 그 안에서 누른다.
await ev(`window.__busyAtDiscard = null; window.confirm = (m) => { document.querySelector('#survey-list [data-id="2"] .survey-discard').click(); window.__busyAtDiscard = document.querySelector('#survey-upload').disabled; window.__during = { memo: document.querySelector('#survey-list [data-id="2"] textarea').value, status: document.querySelector('#survey-list [data-id="2"] .survey-status').textContent }; return false; }`);
await b.setFiles('#survey-file', [fileFull]);
await b.waitFor(`window.__busyAtDiscard !== null`, 4000);
await sleep(400);
const during = await ev(`window.__during`);
v = {
  during,
  busy: await ev(`window.__busyAtDiscard`),
  memo: await ev(`${row(2)}.querySelector('textarea').value`),
  status: await ev(`${row(2)}.querySelector('.survey-status').textContent`),
  discard: await ev(`!!${row(2)}.querySelector('.survey-discard')`),
  lists: (await calls('list_survey')).length - lists0,
  btn: await ev(`document.querySelector('#survey-upload').textContent`),
};
check('올리는 중에 [버리고 목록 새로 받기]: 바로 다시 받지는 못해도(목록 호출은 올리기 확인용 1번뿐) 그 자리에서 줄이 서버 값(빈 메모)으로 돌아가고 "저장 안 됨"·단추가 사라짐', v.busy === true && v.during.memo === '' && !/저장 안 됨/.test(v.during.status) && v.memo === '' && !/저장 안 됨/.test(v.status) && !v.discard && v.lists === 1 && v.btn === '엑셀 올리기', v);

check('콘솔 오류·예외 0건', b.errors.length === 0, b.errors);
await finish(b);
