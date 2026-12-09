// 답사 탭의 여러 사람·목록 다시 받기 경로(검수 반영):
//  (A) 두 사람이 같은 필지를 저장: 결과만 바꾸면 다른 사람의 메모를 덮지 않고(칸마다 3방향 병합, base를 함께 보냄),
//      같은 칸이 충돌하면 내 글을 칸에 남기고 서버 값을 알리며 [내 값으로 저장]·[서버 값 쓰기]로 푼다.
//  (B) 목록을 다시 받는 사이 친 메모·고른 결과가 사라지지 않고 초점도 유지.
//  (C) 필지가 목록에서 빠져 저장할 수 없는 실패는 줄에 [버리고 목록 새로 받기], 새로고침·내려받기를 막지 않음.
//  (D) 올리기 확인에 새로·기존·빠짐(결과 있는 수)을 보여 주고 빠지면 한 번 더 확인, 다시 올리면 결과가 돌아옴(되살림).
//  (E) 관리자가 본인 답사 권한을 켜고 끄면 탭이 바로 나타나고 사라짐(보던 답사 탭은 홈 포인트로).
//  (F) 답사 탭에서 파일을 끌어다 놓으면 홈 포인트 가져오기가 아니라 답사 올리기.
//  (G) 올린 뒤 목록을 새로 받지 못하면 안내와 [새로고침].
// 값은 모두 가짜다.
import fs from 'node:fs';
import path from 'node:path';
import { RESULTS, launch, PROJECT, prepare, reporter, sleep } from './lib.mjs';

const { writeXlsx } = await import(PROJECT + '/public/xlsx.js');
const { SURVEY_SHEET, surveyExportRows } = await import(PROJECT + '/public/survey.js');
const { check, finish } = reporter('ux-survey-sync');
const b = await launch('ux-survey-sync', { viewport: [390, 844, true] });
const ev = b.ev;
const SURVEYOR = 'survey@sistech.test';
const ADMIN = 'admin@sistech.test';

const parcel = (o) => ({
  sigun: '서산시', eupmyeon: '가나면', seq: 1, priority: 'A', address: '가짜리 1-1', pnu: '4421025021100010001', area: 100, jimok: '전', uncult: null,
  team1: null, team2: null, other_crop: null, home: 'H01', home_km: 1, lat: 36.8, lng: 126.4, photo: null, ...o,
});
const mk = (n, o = {}) => parcel({ seq: n, address: `가짜리 ${n}-${n}`, pnu: `44210250211000${String(n).padStart(2, '0')}${String(n).padStart(3, '0')}`, lat: 36.8 + n / 100, lng: 126.4 + n / 100, ...o });
const five = [1, 2, 3, 4, 5].map((n) => mk(n));

const calls = (name) => ev(`__fake.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.params ?? null)`);
// 서버(가짜 DB)의 필지 값을 다른 사람이 바꾼 것처럼 고친다.
const serverEdit = (id, patch) => ev(`(() => { const s = JSON.parse(localStorage.getItem('__fake_survey')); Object.assign(s.rows.find(r => r.id === ${id}), ${JSON.stringify(patch)}); localStorage.setItem('__fake_survey', JSON.stringify(s)); })()`);
const server = (id) => ev(`__fake.survey().find(x => x.id === ${id})`);
const row = (id) => `document.querySelector('#survey-list [data-id="${id}"]')`;
const status = (id) => ev(`${row(id)}.querySelector('.survey-status').textContent`);
const memoOf = (id) => ev(`${row(id)}.querySelector('textarea').value`);
const selOf = (id) => ev(`${row(id)}.querySelector('select').value`);
const setSel = (id, value) => ev(`(() => { const s = ${row(id)}.querySelector('select'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const typeMemo = (id, text, leave = false) => ev(`(() => { const t = ${row(id)}.querySelector('textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); ${leave ? `t.dispatchEvent(new Event('change', { bubbles: true }));` : ''} })()`);
const savedMark = (id) => `${row(id)}.querySelector('.survey-saved')`;
const openSurvey = async (opts) => {
  await prepare(b, { places: [], email: SURVEYOR, surveyUsers: [SURVEYOR], ...opts });
  await b.waitFor(`!document.querySelector('#tabs').hidden`, 4000);
  await ev(`document.querySelector('#tab-survey').click()`);
  await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === ${opts.survey.length}`, 4000);
  // 읍면 묶음은 처음에 접혀 있다. 줄의 크기·초점을 보는 점검이 많아 모두 펼쳐 둔다(접기 자체는 ux-survey-fold).
  await ev(`document.querySelectorAll('#survey-list .group-head[aria-expanded=false]').forEach((e) => e.click())`);
};
const writeSheet = (name, parcels) => {
  const file = path.join(RESULTS, name);
  fs.writeFileSync(file, writeXlsx([{ name: SURVEY_SHEET, rows: surveyExportRows(parcels) }]));
  return file;
};
const nowIso = () => new Date().toISOString();

// ── (A) 두 사람이 같은 필지를 저장 ──
await openSurvey({ survey: [...five.slice(0, 4)] });
// 다른 사람이 필지 1의 메모를 적었다. 내 화면은 옛 값을 들고 있다.
await serverEdit(1, { memo: '다른 사람 메모', result_by_name: '다른이', result_at: nowIso() });
await setSel(1, '양파');
await b.waitFor(savedMark(1), 3000);
let s = (await calls('save_survey'))[0];
check('결과만 고쳐도 base(p_base_result·p_base_memo: 내가 마지막으로 본 서버 값)를 함께 보냄', s.p_id === 1 && s.p_result === '양파' && s.p_base_result === null && s.p_base_memo === '' && s.p_memo === '', s);
let v = { server: await server(1), memo: await memoOf(1) };
check('내가 안 고친 메모 칸은 다른 사람의 값이 서버에 그대로 남고, 내 화면의 메모 칸도 그 값으로 맞춰짐', v.server.result === '양파' && v.server.memo === '다른 사람 메모' && v.memo === '다른 사람 메모', v);

// 같은 칸(메모)을 둘 다 고쳤다 → 충돌: 내 글은 칸에 남고 서버 값을 알린다
await serverEdit(2, { memo: '서버가 먼저 바뀜', result_by_name: '다른이', result_at: nowIso() });
await typeMemo(2, '내가 친 메모', true);
await b.waitFor(`${row(2)}.querySelector('.survey-conflict')`, 3000);
v = { memo: await memoOf(2), text: await status(2), server: await server(2), toast: await ev(`document.querySelector('#toast').textContent`), btns: await ev(`[...${row(2)}.querySelectorAll('.survey-conflict button')].map(x => x.textContent)`), h: await ev(`Math.min(...[...${row(2)}.querySelectorAll('.survey-conflict button')].map(x => Math.round(x.getBoundingClientRect().height)))`) };
check('메모 충돌: 내가 친 글은 칸에 그대로, "다른 사람이 먼저 고쳤습니다"와 서버 메모를 알림, 서버 값은 안 덮음', v.memo === '내가 친 메모' && /다른 사람이 먼저 고쳤습니다\./.test(v.text) && /서버 값: 메모 서버가 먼저 바뀜/.test(v.text) && v.server.memo === '서버가 먼저 바뀜' && /먼저 고친/.test(v.toast), v);
check('충돌 안내에 [내 값으로 저장]·[서버 값 쓰기] 두 단추(44px 이상)', v.btns.join() === '내 값으로 저장,서버 값 쓰기' && v.h >= 44, v);
const savesBefore = (await calls('save_survey')).length;
await typeMemo(2, '내가 친 메모 더');
await sleep(1300);
check('충돌 중에는 계속 고쳐도 저절로 저장하지 않음', (await calls('save_survey')).length === savesBefore && (await server(2)).memo === '서버가 먼저 바뀜');
await b.shot('ux-survey-conflict-390');
await ev(`${row(2)}.querySelector('.survey-keep-mine').click()`);
await b.waitFor(savedMark(2), 3000);
s = (await calls('save_survey')).at(-1);
check('[내 값으로 저장]: 서버 값을 새 base로 삼아 다시 보내고 저장됨', s.p_base_memo === '서버가 먼저 바뀜' && s.p_memo === '내가 친 메모 더' && (await server(2)).memo === '내가 친 메모 더' && !(await ev(`!!${row(2)}.querySelector('.survey-conflict')`)), s);

await serverEdit(3, { memo: '서버 메모 셋', result_by_name: '다른이', result_at: nowIso() });
await typeMemo(3, '내 메모 셋', true);
await b.waitFor(`${row(3)}.querySelector('.survey-conflict')`, 3000);
const n3 = (await calls('save_survey')).length;
await ev(`${row(3)}.querySelector('.survey-take-latest').click()`);
await sleep(200);
v = { memo: await memoOf(3), conflict: await ev(`!!${row(3)}.querySelector('.survey-conflict')`), n: (await calls('save_survey')).length, server: await server(3) };
check('[서버 값 쓰기]: 칸이 서버 메모로 바뀌고 안내가 사라지며 서버에는 아무것도 보내지 않음', v.memo === '서버 메모 셋' && !v.conflict && v.n === n3 && v.server.memo === '서버 메모 셋', v);

// 서로 다른 칸: 다른 사람은 결과, 나는 메모 → 둘 다 남음
await serverEdit(4, { result: '마늘', result_by_name: '다른이', result_at: nowIso() });
await typeMemo(4, '내 메모 넷', true);
await b.waitFor(savedMark(4), 3000);
v = { server: await server(4), sel: await selOf(4) };
check('서로 다른 칸을 고치면 충돌 없이 둘 다 남음(서버: 마늘 + 내 메모, 내 화면 결과 칸도 마늘로)', v.server.result === '마늘' && v.server.memo === '내 메모 넷' && v.sel === '마늘', v);
check('머리글 결과 수는 화면의 값으로 계산됨', (await ev(`document.querySelector('#survey-summary').textContent`)) === '필지 4개 · 결과 입력 2/4', await ev(`document.querySelector('#survey-summary').textContent`));

// ── (B) 목록을 다시 받는 사이 친 글이 사라지지 않음 ──
await openSurvey({ survey: [...five.slice(0, 3)] });
await ev(`__fake.snapshotAtCall = ['list_survey']; __fake.rpcDelay.list_survey = 1500`);
await ev(`document.querySelector('#survey-reload').click()`);
await sleep(400);
// 목록이 오기 전: 메모를 치고(초점 유지), 다른 필지의 결과를 고른다. 그 사이 다른 사람은 필지 3의 메모를 바꿨다.
await ev(`(() => { const t = ${row(1)}.querySelector('textarea'); t.focus(); t.value = '새로고침 중에 친 글'; t.setSelectionRange(3, 3); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await setSel(2, '미경작');
await serverEdit(3, { memo: '다른 사람이 적은 메모', result_by_name: '다른이', result_at: nowIso() });
await sleep(1500);
await b.waitFor(`!document.querySelector('#survey-reload').disabled`, 3000);
await ev(`__fake.rpcDelay.list_survey = 20; __fake.snapshotAtCall = []`);
v = { memo1: await memoOf(1), focus: await ev(`document.activeElement === ${row(1)}.querySelector('textarea')`), caret: await ev(`${row(1)}.querySelector('textarea').selectionStart`), sel2: await selOf(2), status1: await status(1), saves: (await calls('save_survey')).length };
check('새로고침 중에 친 메모가 목록을 받은 뒤에도 칸에 남고, 초점·커서도 그대로', v.memo1 === '새로고침 중에 친 글' && v.focus && v.caret === 3, v);
check('새로고침 중에 고른 결과(저장 중이던 것)가 옛 목록으로 되돌아가지 않음', v.sel2 === '미경작', v);
await b.waitFor(savedMark(1), 3000);
v = { s1: await server(1), s2: await server(2) };
check('적던 메모는 그 뒤 저장되고, 서버에도 들어감(두 필지 모두)', v.s1.memo === '새로고침 중에 친 글' && v.s2.result === '미경작', v);
// 한 번 더 받으면(이번엔 요청 시점 그대로) 적던 글이 없는 필지는 다른 사람의 새 값을 보이고, 저장된 값은 그대로다.
await ev(`document.querySelector('#survey-reload').click()`);
await b.waitFor(`${row(3)}.querySelector('textarea').value === '다른 사람이 적은 메모'`, 3000);
v = { memo1: await memoOf(1), sel2: await selOf(2) };
check('다시 받으면 적던 글이 없는 필지는 새 서버 값(다른 사람의 메모)을 보이고, 저장한 값은 그대로', v.memo1 === '새로고침 중에 친 글' && v.sel2 === '미경작', v);

// ── (C) 필지가 목록에서 빠져 저장할 수 없는 실패 ──
await openSurvey({ survey: [...five.slice(0, 3)] });
await ev(`(() => { const s = JSON.parse(localStorage.getItem('__fake_survey')); s.rows.find(r => r.id === 2).removed_at = new Date().toISOString(); s.rows.find(r => r.id === 3).removed_at = new Date().toISOString(); localStorage.setItem('__fake_survey', JSON.stringify(s)); })()`);
await typeMemo(2, '현장 메모 둘', true);
await b.waitFor(`${row(2)}.querySelector('.survey-error')`, 3000);
await typeMemo(3, '현장 메모 셋', true);
await b.waitFor(`${row(3)}.querySelector('.survey-error')`, 3000);
v = { s2: await status(2), discard: await ev(`${row(2)}.querySelector('.survey-discard')?.textContent`), retry: await ev(`!!${row(2)}.querySelector('.survey-retry')`), h: await ev(`Math.round(${row(2)}.querySelector('.survey-discard').getBoundingClientRect().height)`) };
check('필지가 빠진 저장 실패: 줄에 안내와 [버리고 목록 새로 받기](44px 이상), [다시 저장]은 없음', /저장 안 됨: 필지를 찾을 수 없습니다\./.test(v.s2) && v.discard === '버리고 목록 새로 받기' && !v.retry && v.h >= 44, v);
const n = (await calls('save_survey')).length;
await ev(`window.dispatchEvent(new Event('online'))`);
await sleep(300);
check('인터넷이 돌아와도 이 실패는 다시 보내지 않음', (await calls('save_survey')).length === n);
// 내려받기가 막히지 않음
await ev(`window.__exports = 0; const o = URL.createObjectURL.bind(URL); URL.createObjectURL = (x) => { window.__exports++; return o(x); }; HTMLAnchorElement.prototype.click = function () {}`);
await ev(`document.querySelector('#survey-download').click()`);
await b.waitFor(`window.__exports === 1`, 3000);
check('저장 못 하는 글이 있어도 [엑셀 내려받기]가 막히지 않음', (await ev(`window.__exports`)) === 1);
// 새로고침이 막히지 않고, 줄은 목록에서 빠지며 글은 버려진다(알림)
const l0 = (await calls('list_survey')).length;
await ev(`document.querySelector('#survey-reload').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 1`, 3000);
v = { lists: (await calls('list_survey')).length - l0, toast: await ev(`document.querySelector('#toast').textContent`), left: await ev(`[...document.querySelectorAll('#survey-list .survey-row')].map(e => e.dataset.id)`) };
check('[새로고침]이 막히지 않음: 빠진 필지 두 줄이 사라지고 "적던 글 2건은 저장할 수 없어 버렸습니다" 알림', v.lists === 1 && v.left.join() === '1' && /글 2건은 저장할 수 없어 버렸습니다/.test(v.toast), v);
// [버리고 목록 새로 받기] 단추
await openSurvey({ survey: [...five.slice(0, 2)] });
await ev(`(() => { const s = JSON.parse(localStorage.getItem('__fake_survey')); s.rows.find(r => r.id === 2).removed_at = new Date().toISOString(); localStorage.setItem('__fake_survey', JSON.stringify(s)); })()`);
await typeMemo(2, '버릴 글', true);
await b.waitFor(`${row(2)}.querySelector('.survey-discard')`, 3000);
const l1 = (await calls('list_survey')).length;
await ev(`${row(2)}.querySelector('.survey-discard').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 1`, 3000);
check('[버리고 목록 새로 받기]: 목록을 새로 받고 그 줄이 사라지며 다른 동작을 막지 않음', (await calls('list_survey')).length === l1 + 1 && !(await ev(`document.querySelector('#survey-download').disabled`)));

// ── (D) 올리기 확인: 새로·기존·빠짐(결과 있는 수)과 한 번 더 확인, 다시 올리면 되살림 ──
const A = mk(1, { eupmyeon: '가나면' });
const B = mk(2);
const C = mk(3);
const N = mk(7);
await openSurvey({ survey: [{ ...A, result: '마늘', memo: '가짜 메모 에이', result_by_name: '김가짜', result_at: nowIso() }, B, C] });
const fileBN = writeSheet('survey-sync-bn.xlsx', [B, N]);
const fileABC = writeSheet('survey-sync-abc.xlsx', [A, B, C]);
const upload = async (file) => { await b.setFiles('#survey-file', [file]); };
// 두 번째 확인에서 취소 → 아무것도 올리지 않음
await ev(`window.__confirms.length = 0; window.confirm = (m) => { window.__confirms.push(String(m)); return window.__confirms.length < 2; }`);
await upload(fileBN);
await b.waitFor(`window.__confirms.length === 2`, 4000);
await sleep(300);
let c = await ev(`window.__confirms.slice()`);
check('올리기 확인 1: 새로 1개·기존 1개·목록에서 빠짐 2개(그중 답사 결과가 있는 필지 1개)', /새로 1개, 기존 1개\(파일 내용으로 갱신\), 목록에서 빠짐 2개\(그중 답사 결과가 있는 필지 1개\)/.test(c[0]), c[0]);
check('올리기 확인 2(빠지는 필지가 있을 때만): 결과는 지워지지 않고 같은 필지를 다시 올리면 돌아온다고 설명', /2개\(그중 답사 결과가 있는 필지 1개\)가 목록과 엑셀 내려받기에서 빠집니다/.test(c[1]) && /결과·메모는 지워지지 않고, 같은 필지를 다시 올리면 돌아옵니다/.test(c[1]), c[1]);
check('두 번째 확인에서 취소하면 import_survey를 부르지 않고 목록도 그대로', (await calls('import_survey')).length === 0 && (await ev(`document.querySelectorAll('#survey-list .survey-row').length`)) === 3);
// 승인
await ev(`window.__confirms.length = 0; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }`);
await upload(fileBN);
await b.waitFor(`!document.querySelector('#survey-notice').hidden`, 4000);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 2`, 3000);
check('승인하면 올림: 새로 1, 갱신 0(그대로인 필지는 세지 않음), 빠짐 2, 되살림 0', /새로 1, 갱신 0, 목록에서 빠짐 2, 되살림 0/.test(await ev(`document.querySelector('#survey-notice').textContent`)), await ev(`document.querySelector('#survey-notice').textContent`));
// 다시 올리면(A·B·C) 결과가 돌아온다. 이번엔 N이 빠진다(결과 없음).
await ev(`window.__confirms.length = 0`);
await upload(fileABC);
await b.waitFor(`/되살림 2/.test(document.querySelector('#survey-notice').textContent)`, 4000);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 3`, 3000);
c = await ev(`window.__confirms.slice()`);
check('다시 올리기 확인: 새로 2개(빠졌던 필지도 목록에 없으므로 새것으로 셈)·기존 1개·빠짐 1개(결과 0개)', /새로 2개, 기존 1개\(파일 내용으로 갱신\), 목록에서 빠짐 1개\(그중 답사 결과가 있는 필지 0개\)/.test(c[0]), c[0]);
v = { notice: await ev(`document.querySelector('#survey-notice').textContent`), sel: await selOf(1), memo: await memoOf(1), who: await status(1) };
check('되살림 2: 빠졌던 필지의 답사 결과·메모·적은 사람이 그대로 돌아옴', /새로 0, 갱신 0, 목록에서 빠짐 1, 되살림 2/.test(v.notice) && v.sel === '마늘' && v.memo === '가짜 메모 에이' && /김가짜/.test(v.who), v);

// ── (G) 올린 뒤 목록을 새로 받지 못하면 안내와 [새로고침] ──
await ev(`window.__confirms.length = 0; window.confirm = (m) => { window.__confirms.push(String(m)); __fake.failNext({ name: 'list_survey', status: 500, code: 'XX000', message: '목록 시험 오류' }); return true; }`);
await upload(fileBN);
await b.waitFor(`!document.querySelector('#survey-status').hidden`, 4000);
v = { text: await ev(`document.querySelector('#survey-status').textContent`), btn: await ev(`document.querySelector('#survey-retry').textContent`), notice: await ev(`document.querySelector('#survey-notice').textContent`) };
check('올린 뒤 목록을 새로 받지 못하면 "목록을 새로 받지 못했습니다" 안내와 [새로고침](올리기 결과 알림은 그대로)', /목록을 새로 받지 못했습니다/.test(v.text) && v.btn === '새로고침' && /올렸습니다/.test(v.notice), v);
await ev(`document.querySelector('#survey-retry').click()`);
await b.waitFor(`document.querySelector('#survey-status').hidden && document.querySelectorAll('#survey-list .survey-row').length === 2`, 3000);
check('[새로고침]으로 안내가 사라지고 새 목록(필지 2개)이 보임', true);

// ── (F) 끌어다 놓기: 답사 탭에서는 답사 올리기 ──
await openSurvey({ survey: [A, B, C] });
const b64 = fs.readFileSync(fileABC).toString('base64');
const drop = (name, type = 'drop') => ev(`(() => { const bin = atob(${JSON.stringify(b64)}); const u8 = Uint8Array.from(bin, (ch) => ch.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([u8], ${JSON.stringify(name)}));
  const e = new DragEvent(${JSON.stringify(type)}, { dataTransfer: dt, bubbles: true, cancelable: true }); window.dispatchEvent(e); return { prevented: e.defaultPrevented, overlay: document.querySelector('.drop-overlay p').textContent, dragging: document.body.classList.contains('dragging') }; })()`);
const enter = await drop('x.xlsx', 'dragenter');
check('답사 탭에서 파일을 끌어오면 안내 문구가 "엑셀(.xlsx) 파일을 놓으면 답사 목록에 올립니다"', enter.dragging && /엑셀\(\.xlsx\) 파일을 놓으면 답사 목록에 올립니다/.test(enter.overlay), enter);
await ev(`window.__confirms.length = 0; window.confirm = (m) => { window.__confirms.push(String(m)); return true; }`);
const dropped = await drop('drop.xlsx');
await b.waitFor(`window.__confirms.length >= 1`, 4000);
await b.waitFor(`!document.querySelector('#survey-notice').hidden`, 4000);
check('.xlsx를 놓으면 답사 올리기(import_survey)가 돌고 홈 포인트 가져오기(import_places)는 안 돎', dropped.prevented && (await calls('import_survey')).length === 1 && (await calls('import_places')).length === 0 && /필지 3개/.test((await ev(`window.__confirms[0]`))), await ev(`window.__confirms.slice()`));
await drop('장소.csv');
await sleep(300);
check('.csv를 놓으면 .xlsx만 된다고 알리고 어느 쪽도 부르지 않음', /\.xlsx 파일만/.test(await ev(`document.querySelector('#toast').textContent`)) && (await calls('import_survey')).length === 1 && (await calls('import_places')).length === 0);
await ev(`document.querySelector('#tab-home').click()`);
const enterHome = await drop('x.xlsx', 'dragenter');
check('홈 포인트 탭에서는 예전처럼 "CSV 파일을 놓으면 가져옵니다"', /CSV 파일을 놓으면 가져옵니다/.test(enterHome.overlay), enterHome);
await ev(`window.dispatchEvent(new Event('dragleave'))`);

// ── (E) 관리자가 본인 답사 권한을 켜고 끔 ──
const accounts = [{ id: 'user-' + ADMIN, login_id: null, email: ADMIN, created_at: '2026-10-01T00:00:00Z', last_sign_in_at: null, is_admin: true }];
await prepare(b, { places: [], email: ADMIN, admins: [ADMIN], accounts, survey: [A, B] });
await sleep(300);
check('(준비) 답사 권한이 없는 관리자: 탭 띠 없음', await ev(`document.querySelector('#tabs').hidden`));
await ev(`document.querySelector('#accounts-button').click()`);
await b.waitFor(`document.querySelector('#accounts-panel input[data-survey-user]')`, 3000);
const box = `document.querySelector('#accounts-panel input[data-survey-user="user-${ADMIN}"]')`;
await ev(`${box}.click()`);
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
check('관리자가 본인 답사 권한을 켜면 탭 띠가 바로 나타남(다시 로그인 불필요)', true);
await ev(`document.querySelector('#tab-survey').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 2`, 3000);
check('(준비) 켠 직후 답사 탭이 열리고 목록이 보임', await ev(`document.querySelector('.app').classList.contains('survey-open')`));
await ev(`${box}.click()`);
await b.waitFor(`document.querySelector('#tabs').hidden`, 3000);
v = await ev(`({ view: document.querySelector('#survey-view').hidden, cls: document.querySelector('.app').classList.contains('survey-open'), vis: getComputedStyle(document.querySelector('.layout')).visibility, rows: document.querySelectorAll('#survey-list .survey-row').length })`);
check('끄면 탭 띠가 사라지고, 보던 답사 탭은 홈 포인트로 돌아가며 목록도 비워짐', v.view && !v.cls && v.vis === 'visible' && v.rows === 0, v);

check('콘솔 오류·예외 0건', b.errors.length === 0, b.errors);
await finish(b);
