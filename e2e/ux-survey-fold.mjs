// 답사 탭 읍면 묶음 접기(홈 포인트 시군 묶음과 같은 단추·.chevron)와 필지 칸 순서(길찾기 아이콘 4개 → 결과 → 메모).
//  (a) 처음에는 모두 접힘, 머리 누르면 펼침·접힘(aria-expanded·aria-controls), 홈 시군 머리와 같은 마크업·모양
//  (b) 접힌 읍면의 필지를 핀으로 고르면 그 읍면이 펼쳐지고 그 줄로 스크롤, Esc로 고르기를 풀어도 펼침 유지
//  (c) 새로고침·탭 전환·엑셀 올리기 뒤에도 펼침 유지(없어진 읍면만 정리), 로그아웃·다시 로그인 뒤에는 모두 접힘
//  (d) 적던 글이 있는 줄이 든 묶음을 접어도 저장이 끝까지 감(줄을 지우지 않고 숨김)
//  (e) 길찾기 아이콘 4개가 [길찾기] 단추 없이 한 줄(이름 글자 없음, aria-label, 48px, 아이콘 32px), 순서는 아이콘 → 결과 → 메모, PC 안내는 아이콘 줄 아래
//  (f) 안드로이드·iOS 휴대폰: 아이콘마다 맞는 앱 주소가 열림, 안내 문구 없음  (g) 결과·메모 저장 요청 본문은 전과 같음
//  (h) 접힌 묶음 안에서 저장 실패·충돌이 나면 묶음이 펼쳐지고 머리에 "저장 안 됨 n"  (i) 다시 그려도 읍면 머리·줄 머리 초점 유지  (j) 키보드 Enter·Space로 묶음 접기·펼치기
//  (k) 88필지(가짜 값)로 처음 그리는 시간·아이콘 요청 수
// 값은 모두 가짜다(실명·실제 주소 없음).
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT, RESULTS, launch, prepare, reporter, sleep } from './lib.mjs';

const { writeXlsx } = await import(PROJECT + '/public/xlsx.js');
const { SURVEY_SHEET, surveyExportRows } = await import(PROJECT + '/public/survey.js');
const { check, finish } = reporter('ux-survey-fold');
process.on('uncaughtException', (err) => { check('스크립트가 예외 없이 끝까지 돌아감', false, String(err?.stack ?? err).split('\n').slice(0, 4).join(' | ')); finish(); });

const SURVEYOR = 'survey@sistech.test';
const places = [{ name: 'SW_01', district: '태안', address: '가람면 하늘리 1', lat: 37.2, lng: 126.7, mission: 'M_01 ~ _03' }];
const PRI = ['A', 'B', 'C', null];
// 서산시 가나면 10(id 1~10)·서산시 마바면 8(11~18)·태안군 다라면 6(19~24). 이 순서대로 id가 1부터 붙는다.
const mk = (sigun, eupmyeon, n, start, code) => Array.from({ length: n }, (_, k) => ({
  sigun, eupmyeon, seq: k + 1, priority: PRI[(start + k) % 4], address: `가짜리 ${start + k}-${start + k}`, pnu: `${code}250211${String(start + k).padStart(8, '0')}`,
  area: 100 + start + k, jimok: '전', uncult: null, team1: null, team2: null, other_crop: k % 3 === 0 ? '보리' : null, home: 'H01', home_km: 1, lat: 36.7 + (start + k) / 100, lng: 126.3 + (start + k) / 100, photo: null,
  result: (start + k) % 7 === 0 ? '마늘' : null, memo: '',
}));
const A = mk('서산시', '가나면', 10, 1, '44210');
const B = mk('서산시', '마바면', 8, 11, '44210');
const C = mk('태안군', '다라면', 6, 19, '44825');
const survey = [...A, ...B, ...C];
const NAMES = ['kakaomap', 'navermap', 'kakaonavi', 'tmap'];
const LABELS = ['카카오맵', '네이버지도', '카카오내비', '티맵'];

const calls = (b, name) => b.ev(`__fake.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.params ?? null)`);
const row = (id) => `document.querySelector('#survey-list [data-id="${id}"]')`;
const heads = (b) => b.ev(`[...document.querySelectorAll('#survey-list .group-head')].map((e) => e.getAttribute('aria-expanded') === 'true')`);
const headTexts = (b) => b.ev(`[...document.querySelectorAll('#survey-list .group-head')].map((e) => e.textContent)`);
const openSurvey = async (b, n = survey.length) => {
  await b.ev(`document.querySelector('#tab-survey').click()`);
  await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === ${n} && document.querySelectorAll('#survey-map .pin').length === ${n}`, 5000);
};
const pressEsc = async (b) => {
  await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
};
const login = async (b, email) => {
  await b.ev(`document.querySelector('#login-id').value = ${JSON.stringify(email)}; document.querySelector('#login-password').value = 'test1234'; document.querySelector('#login-submit').click()`);
  await b.waitFor(`!document.querySelector('.app').hidden && !document.querySelector('#tabs').hidden`, 5000);
};
// 사진용: 가짜 카카오 SDK는 핀을 모두 지도 가운데에 쌓으므로 찍기 전에 가짜 투영으로 제 위치에 놓는다(점검 값에는 영향 없음).
const spreadPins = (b) => b.ev(`(() => { const m = window.__kakaoMaps.find((x) => x.container.id === 'survey-map'); const proj = m.getProjection(); const rows = __fake.survey();
  for (const pin of document.querySelectorAll('#survey-map .pin')) { const r = rows.find((x) => String(x.id) === pin.dataset.id); const pt = proj.containerPointFromCoords(new kakao.maps.LatLng(r.lat, r.lng)); const w = pin.closest('.fake-kakao-overlay'); w.style.left = pt.x + 'px'; w.style.top = pt.y + 'px'; w.style.transform = 'translate(-50%, -100%)'; }
  document.querySelector('#toast').textContent = ''; })()`);

// ═══ PC(기본 UA)·390×844 ═══
const b = await launch('ux-survey-fold', { viewport: [390, 844, true] });
const ev = b.ev;
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
// 홈 포인트 시군 머리(기준): 같은 마크업·모양인지 비교한다.
await ev(`document.querySelector('#place-list .group-head') && 0`);
const home = await ev(`(() => { const e = document.querySelector('#place-list .group-head'); const c = getComputedStyle(e); return { cls: e.className, title: e.title, type: e.type, chev: e.querySelector('.chevron')?.textContent, pad: c.padding, fs: c.fontSize, fw: c.fontWeight, bg: c.backgroundColor, gap: c.gap, ai: c.alignItems }; })()`);
await openSurvey(b);

// ── (a) 처음에는 모두 접힘 ──
let v = await ev(`(() => [...document.querySelectorAll('#survey-list .survey-group')].map((g) => { const hd = g.querySelector('button.group-head'); const ul = g.querySelector('ul.survey-items'); const c = getComputedStyle(hd); return { exp: hd.getAttribute('aria-expanded'), ctl: hd.getAttribute('aria-controls'), ctlOk: document.getElementById(hd.getAttribute('aria-controls')) === ul, hidden: ul.hidden, ulH: Math.round(ul.getBoundingClientRect().height),
  h: Math.round(hd.getBoundingClientRect().height), w: Math.round(hd.getBoundingClientRect().width), gw: Math.round(g.getBoundingClientRect().width), cls: hd.className, title: hd.title, type: hd.type, chev: hd.querySelector('.chevron')?.textContent, chevHidden: hd.querySelector('.chevron')?.getAttribute('aria-hidden'), inHeading: hd.parentElement.tagName,
  pad: c.padding, fs: c.fontSize, fw: c.fontWeight, bg: c.backgroundColor, gap: c.gap, ai: c.alignItems, text: hd.textContent }; }))()`);
check('(a) 처음에는 읍면 묶음 3개가 모두 접힘(aria-expanded=false, 줄 목록 hidden·높이 0, aria-controls가 그 목록)', v.length === 3 && v.every((g) => g.exp === 'false' && g.hidden && g.ulH === 0 && g.ctlOk), v);
check('(a) 머리는 홈 시군 머리와 같은 마크업: button.group-head(type=button, title "펼치기/접기", .chevron ▸ aria-hidden), 제목(h2) 안에 있음',
  v.every((g) => g.cls === home.cls && g.type === 'button' && g.title === home.title && g.title === '펼치기/접기' && g.chev === home.chev && g.chev === '▸' && g.chevHidden === 'true' && g.inHeading === 'H2'), { home, v: v[0] });
check('(a) 머리 모양도 홈 시군 머리와 같음(안쪽 여백·글자 크기·굵기·배경·간격·세로 정렬), 높이 44px 이상·묶음 폭 전체', v.every((g) => g.pad === home.pad && g.fs === home.fs && g.fw === home.fw && g.bg === home.bg && g.gap === home.gap && g.ai === home.ai && g.h >= 44 && g.w === g.gw - 2), { home, v: v[0] });
check('(a) 머리 내용은 그대로: "시군 읍면 필지 n · 결과 m/n"(+ 접힘 표시)', JSON.stringify(v.map((g) => g.text)) === JSON.stringify(['서산시 가나면필지 10 · 결과 1/10▸', '서산시 마바면필지 8 · 결과 1/8▸', '태안군 다라면필지 6 · 결과 1/6▸']), v.map((g) => g.text));
await b.shot('ux-survey-fold-a-390');

// ── 머리 누르기: 펼침·접힘, 초점 유지 ──
await ev(`document.querySelectorAll('#survey-list .group-head')[0].focus(); document.querySelectorAll('#survey-list .group-head')[0].click()`);
v = await ev(`(() => { const hd = document.querySelectorAll('#survey-list .group-head')[0]; const ul = hd.closest('.survey-group').querySelector('.survey-items'); const r = ul.querySelector('.survey-row').getBoundingClientRect(); return { exp: hd.getAttribute('aria-expanded'), hidden: ul.hidden, rows: [...ul.querySelectorAll('.survey-row')].filter((e) => e.getBoundingClientRect().height > 0).length, rowW: Math.round(r.width), focus: document.activeElement === hd, chev: getComputedStyle(hd.querySelector('.chevron')).transform, bb: getComputedStyle(hd).borderBottomWidth }; })()`);
check('(a) 머리를 누르면 펼쳐져 줄 10개가 보이고(aria-expanded=true), 쉐브론이 돌고, 초점은 머리에 그대로', v.exp === 'true' && !v.hidden && v.rows === 10 && v.focus && v.chev !== 'none' && v.bb === '1px', v);
check('(a) 다른 읍면은 접힌 채', JSON.stringify(await heads(b)) === '[true,false,false]');
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`);
v = await ev(`(() => { const hd = document.querySelectorAll('#survey-list .group-head')[0]; return { exp: hd.getAttribute('aria-expanded'), hidden: hd.closest('.survey-group').querySelector('.survey-items').hidden, focus: document.activeElement === hd, chev: getComputedStyle(hd.querySelector('.chevron')).transform }; })()`);
check('(a) 다시 누르면 접힘(줄 숨김·초점 그대로)', v.exp === 'false' && v.hidden && v.focus && v.chev === 'none', v);
check('(a) 접어도 줄(DOM)은 지우지 않고 숨기기만 함(24줄 그대로)', (await ev(`document.querySelectorAll('#survey-list .survey-row').length`)) === 24);

// ── (b) 접힌 읍면의 필지를 핀으로 고르면 펼침 ──
await ev(`document.querySelector('#survey-panel').scrollTop = 0`);
await ev(`document.querySelector('#survey-map .pin[data-id="20"]').click()`);
await sleep(150);
v = await ev(`(() => { const li = ${row(20)}; const panel = document.querySelector('#survey-panel'); return { opened: [...document.querySelectorAll('#survey-list .group-head')].map((e) => e.getAttribute('aria-expanded') === 'true'), sel: li.classList.contains('selected'), cur: li.querySelector('.survey-row-head').getAttribute('aria-current'), top: Math.round(li.getBoundingClientRect().top - panel.getBoundingClientRect().top), visible: li.getBoundingClientRect().height > 0, pins: [...document.querySelectorAll('#survey-map .pin.selected')].map((p) => p.dataset.id).join() }; })()`);
check('(b) 접힌 읍면(다라면)의 필지 20을 핀으로 고르면 그 읍면만 펼쳐지고 줄이 선택됨', JSON.stringify(v.opened) === '[false,false,true]' && v.sel && v.cur === 'true' && v.visible && v.pins === '20', v);
check('(b) 그 줄이 목록 맨 위(8px 안팎)로 스크롤됨', Math.abs(v.top - 8) <= 2, v);
await pressEsc(b);
v = await ev(`({ sel: document.querySelectorAll('#survey-list .survey-row.selected').length, pins: document.querySelectorAll('#survey-map .pin.selected').length, tab: document.querySelector('#tab-survey').getAttribute('aria-selected') })`);
check('(b) Esc로 고르기를 풀어도 펼친 묶음은 그대로, 답사 탭도 그대로', v.sel === 0 && v.pins === 0 && v.tab === 'true' && JSON.stringify(await heads(b)) === '[false,false,true]', { v, heads: await heads(b) });
// 목록 줄 머리로 고르기(펼친 묶음 안)는 그대로 동작
await ev(`${row(21)}.querySelector('.survey-row-head').click()`);
await sleep(100);
check('(b) 펼친 묶음 안에서 줄 머리를 누르면 그 줄이 선택됨(지도 이동·강조 기존 동작)', await ev(`${row(21)}.classList.contains('selected') && document.querySelector('#survey-map .pin[data-id="21"]').classList.contains('selected')`));
await pressEsc(b);
// 접힌 묶음에 가려진 줄을 고른 채로 묶음을 접으면: 선택은 그대로, 줄은 숨김
await ev(`document.querySelector('#survey-map .pin[data-id="3"]').click()`);
await sleep(100);
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`);
check('(b) 선택한 줄이 든 묶음을 사람이 접으면 접힌 채(선택 표시는 유지)', JSON.stringify(await heads(b)) === '[false,false,true]' && (await ev(`${row(3)}.classList.contains('selected')`)));
await pressEsc(b);

// ── (d) 적던 글이 있는 줄이 든 묶음을 접어도 저장이 끝까지 간다 ──
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`); // 가나면 펼침
const saveCount = async () => (await calls(b, 'save_survey')).length;
const n0 = await saveCount();
await ev(`(() => { const t = ${row(2)}.querySelector('textarea'); t.value = '접어도 저장되는 메모'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`); // 입력 중에 접음
check('(d) 메모를 치다가 묶음을 접어도 입력 중 표시·글은 그대로(줄이 지워지지 않음)', (await ev(`${row(2)}.querySelector('.survey-status').textContent`)) === '입력 중…' && (await ev(`${row(2)}.querySelector('textarea').value`)) === '접어도 저장되는 메모');
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === ${n0 + 1}`, 3000).catch(() => {});
let s = await calls(b, 'save_survey');
check('(d) 접힌 채로 1초 뒤 save_survey가 감(메모·결과 그대로)', s.length === n0 + 1 && s[n0].p_id === 2 && s[n0].p_memo === '접어도 저장되는 메모' && s[n0].p_result === null, s.at(-1));
await b.waitFor(`${row(2)}.querySelector('.survey-saved')`, 3000).catch(() => {});
check('(d) 저장 뒤 상태는 "✓ 저장됨", 서버 값도 바뀜', (await ev(`!!${row(2)}.querySelector('.survey-saved')`)) && (await ev(`__fake.survey().find((r) => r.id === 2).memo`)) === '접어도 저장되는 메모');
// 결과 고르기(바로 저장)도 접힌 줄에서 문제없고, 접었다 펼쳐도 입력한 글이 남음
await ev(`(() => { const t = ${row(4)}.querySelector('textarea'); t.value = '펼쳐도 남는 글'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`); // 펼침(입력 중)
check('(d) 접힌 줄에 쓰던 글은 다시 펼쳐도 그대로(입력 중)', (await ev(`${row(4)}.querySelector('textarea').value`)) === '펼쳐도 남는 글' && (await ev(`${row(4)}.querySelector('.survey-status').textContent`)) === '입력 중…');
await b.waitFor(`${row(4)}.querySelector('.survey-saved')`, 3000);
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`); // 다시 접음

// ── (c) 새로고침·탭 전환·올리기 뒤에도 펼침 유지 ──
await ev(`document.querySelectorAll('#survey-list .group-head')[1].click()`); // 마바면 펼침 → [false,true,true]
const lists0 = (await calls(b, 'list_survey')).length;
await ev(`document.querySelector('#survey-reload').click()`);
await b.waitFor(`__fake.calls.filter(c => c.name === 'list_survey').length === ${lists0 + 1} && !document.querySelector('#survey-reload').disabled`, 3000);
check('(c) [새로고침] 뒤에도 펼침 유지(마바면·다라면 펼침, 가나면 접힘)', JSON.stringify(await heads(b)) === '[false,true,true]', await heads(b));
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(150);
check('(c) 홈 포인트 탭에 다녀와도 펼침 유지, 목록을 또 받지 않음', JSON.stringify(await heads(b)) === '[false,true,true]' && (await calls(b, 'list_survey')).length === lists0 + 1);
check('(c) 홈 포인트의 시군 펼침(state.openGroups)과 섞이지 않음: 홈 시군 머리는 모두 접힌 채', await ev(`[...document.querySelectorAll('#place-list .group-head')].every((e) => e.getAttribute('aria-expanded') === 'false')`));

// 엑셀 올리기: 마바면 필지를 빼고 올리면 마바면 묶음이 사라지고 나머지 펼침은 유지, 다시 올리면 마바면은 접힌 채(없어진 읍면은 기억에서 정리)
await ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`); // 가나면도 펼침 → 모두 펼침
const writeSheet = (name, parcels) => {
  const file = path.join(RESULTS, name);
  fs.writeFileSync(file, writeXlsx([{ name: SURVEY_SHEET, rows: surveyExportRows(parcels) }]));
  return file;
};
const withoutB = writeSheet('survey-fold-no-b.xlsx', [...A, ...C]);
const withB = writeSheet('survey-fold-with-b.xlsx', survey);
const uploaded = async (file, n, rowsN) => {
  const before = (await calls(b, 'import_survey')).length;
  await b.setFiles('#survey-file', [file]);
  await b.waitFor(`__fake.calls.filter(c => c.name === 'import_survey').length === ${before + 1} && document.querySelectorAll('#survey-list .survey-row').length === ${rowsN} && !document.querySelector('#survey-upload').disabled`, 6000);
};
check('(c) (준비) 세 읍면이 모두 펼쳐져 있음', JSON.stringify(await heads(b)) === '[true,true,true]', await heads(b));
await uploaded(withoutB, 1, 16);
check('(c) 마바면을 뺀 파일을 올린 뒤: 가나면·다라면은 펼친 채(2개 묶음)', JSON.stringify(await heads(b)) === '[true,true]' && JSON.stringify((await headTexts(b)).map((t) => t.slice(0, 7))) === JSON.stringify(['서산시 가나면', '태안군 다라면']), { heads: await heads(b), texts: await headTexts(b) });
await uploaded(withB, 1, 24);
check('(c) 마바면이 다시 생기면 접힌 채, 가나면·다라면은 펼침 유지', JSON.stringify(await heads(b)) === '[true,false,true]', await heads(b));

// ── 로그아웃 → 다시 로그인하면 모두 접힘 ──
await ev(`document.querySelector('#logout-button').click()`);
await b.waitFor(`!document.querySelector('#login').hidden`, 4000);
check('(c) 로그아웃하면 답사 목록이 비워짐', (await ev(`document.querySelectorAll('#survey-list .survey-group').length`)) === 0);
await login(b, SURVEYOR);
await openSurvey(b);
check('(c) 같은 계정으로 다시 로그인해 답사 탭을 열면 모두 접힘', JSON.stringify(await heads(b)) === '[false,false,false]', await heads(b));

// ── (e) 필지 칸: 길찾기 아이콘 4개 한 줄 → 결과 → 메모 ──
await ev(`document.querySelectorAll('#survey-list .group-head').forEach((e) => e.click())`);
await b.waitFor(`[...document.querySelectorAll('#survey-list .route-icon')].filter((i) => i.getBoundingClientRect().height > 0).every((i) => i.complete)`, 5000).catch(() => {});
const rowGeo = (id) => ev(`(() => { const li = ${row(id)}; const lr = li.getBoundingClientRect(); const box = li.querySelector('.survey-route'); const btns = [...box.querySelectorAll('.route-app')]; const rs = btns.map((x) => x.getBoundingClientRect());
  const sel = li.querySelector('select').getBoundingClientRect(); const memo = li.querySelector('textarea').getBoundingClientRect(); const meta = li.querySelector('.survey-meta').getBoundingClientRect(); const head = li.querySelector('.survey-row-head').getBoundingClientRect(); const note = box.querySelector('.route-note');
  const grp = box.querySelector('.route-actions');
  return { kids: [...li.children].map((e) => e.className.split(' ')[0]), n: btns.length, apps: btns.map((x) => x.dataset.app), labels: btns.map((x) => x.getAttribute('aria-label')), titles: btns.map((x) => x.title), texts: btns.map((x) => x.textContent), disabled: btns.map((x) => x.disabled), desc: btns.map((x) => x.getAttribute('aria-describedby')),
    tops: [...new Set(rs.map((r) => Math.round(r.top)))], minH: Math.round(Math.min(...rs.map((r) => r.height))), minW: Math.round(Math.min(...rs.map((r) => r.width))), inside: rs.every((r) => r.left >= lr.left - 1 && r.right <= lr.right + 1 && r.right <= innerWidth),
    icons: btns.map((x) => { const i = x.querySelector('img'); const q = i.getBoundingClientRect(); return { src: i.getAttribute('src'), alt: i.getAttribute('alt'), lazy: i.getAttribute('loading'), w: Math.round(q.width), h: Math.round(q.height), loaded: i.complete && i.naturalWidth === 96 }; }),
    group: { role: grp.getAttribute('role'), label: grp.getAttribute('aria-label'), text: grp.textContent }, oldBtn: li.querySelectorAll('.survey-route-button').length, hasRouteWord: [...li.querySelectorAll('button')].some((x) => x.textContent === '길찾기'),
    order: [head.top, meta.top, rs[0].top, sel.top, memo.top], selW: Math.round(sel.width), rowInner: Math.round(lr.width - 28), memoW: Math.round(memo.width), selH: Math.round(sel.height), selOpt: li.querySelector('select option').textContent,
    note: note ? { text: note.textContent, id: note.id, cls: note.className, w: Math.round(note.getBoundingClientRect().width), h: Math.round(note.getBoundingClientRect().height) } : null, overflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
v = await rowGeo(1);
check('(e) 줄 칸 순서(DOM): 머리 → 메타 → 길찾기 → 결과 선택 → 메모 → 저장 상태', v.kids.join() === 'survey-row-head,survey-meta,survey-route,survey-result,survey-memo,survey-status', v.kids);
check('(e) 위에서 아래로: 머리 < 메타 < 아이콘 줄 < 결과 선택 < 메모', v.order.every((t, i, a) => i === 0 || t > a[i - 1]), v.order);
check('(e) [길찾기] 단추·펼침 단추 없음, 앱 단추 4개: 카카오맵·네이버지도·카카오내비·티맵, 한 줄(top 하나)', v.oldBtn === 0 && !v.hasRouteWord && v.n === 4 && v.apps.join() === NAMES.join() && v.tops.length === 1, v);
check('(e) 이름 글자 없음, aria-label=앱 이름, title로도 이름(PC에서 못 여는 앱은 안내 덧붙임)', v.texts.every((t) => t === '') && v.group.text === '' && v.labels.join() === LABELS.join() && v.titles.join() === `${LABELS[0]},${LABELS[1]},${LABELS[2]}: 휴대폰에서만 열 수 있습니다,${LABELS[3]}: 휴대폰에서만 열 수 있습니다`, { texts: v.texts, labels: v.labels, titles: v.titles });
check('(e) 묶음은 role=group·aria-label="주소 길찾기"(줄마다 달라 화면 읽기에서 구분됨), 단추 높이 48px·폭 44px 이상·줄 안·가로 넘침 없음(390)', v.group.role === 'group' && v.group.label === '가나면 가짜리 1-1 길찾기' && v.minH >= 48 && v.minW >= 44 && v.inside && !v.overflowX, { minH: v.minH, minW: v.minW, inside: v.inside });
check('(e) 아이콘은 단추 안에서 32px(꾸밈 alt="", loading=lazy), 앱마다 맞는 그림이고 실제로 불러와짐', v.icons.every((i, n) => i.src === `./icons/${NAMES[n]}.png` && i.alt === '' && i.lazy === 'lazy' && i.w === 32 && i.h === 32 && i.loaded), v.icons);
check('(e) 결과 선택은 한 줄 전체 폭(줄 안쪽 폭)·높이 44px 이상·첫 항목 "결과 없음", 메모도 전체 폭', Math.abs(v.selW - v.rowInner) <= 2 && v.selH >= 44 && v.selOpt === '결과 없음' && Math.abs(v.memoW - v.rowInner) <= 2, v);
check('(e) PC: 카카오내비·티맵만 꺼짐, 꺼진 단추는 안내 글을 가리킴(aria-describedby)', v.disabled.join() === 'false,false,true,true' && v.desc[0] === null && v.desc[2] === v.note?.id && v.desc[3] === v.note?.id, v);
check('(e) PC: 줄마다의 안내 글은 화면 읽기용(sr-only, 1px)으로만 남음', v.note?.text === '카카오내비·티맵은 휴대폰에서만 열 수 있습니다.' && /sr-only/.test(v.note.cls) && v.note.w <= 1 && v.note.h <= 1, v.note);
v = await ev(`(() => { const shown = [...document.querySelectorAll('#survey-view .route-note')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; }); const n = shown[0]; const lg = document.querySelector('#survey-legend').getBoundingClientRect(); const g0 = document.querySelector('#survey-list .group-head').getBoundingClientRect();
  return { count: shown.length, id: n?.id, text: n?.textContent, belowLegend: n && n.getBoundingClientRect().top >= lg.bottom, aboveList: n && n.getBoundingClientRect().bottom <= g0.top, fs: n && getComputedStyle(n).fontSize }; })()`);
check('(e) PC: 눈에 보이는 안내는 목록 위(범례 아래)에 한 번만, 작게(13px 이하)', v.count === 1 && v.id === 'survey-phone-note' && v.text === '카카오내비·티맵은 휴대폰에서만 열 수 있습니다.' && v.belowLegend && v.aboveList && parseFloat(v.fs) <= 13, v);
// 전체 줄: 24줄 모두 같은 구조
v = await ev(`(() => [...document.querySelectorAll('#survey-list .survey-row')].map((li) => li.querySelectorAll('.survey-route .route-app').length + ':' + li.querySelectorAll('.survey-route-button').length + ':' + li.querySelectorAll('.route-note').length).join('|'))()`);
check('(e) 24줄 모두 앱 단추 4개·옛 [길찾기] 0개·안내 1개', v === Array(24).fill('4:0:1').join('|'), v);
// 누르기: PC 카카오맵·네이버지도 웹 길찾기, 꺼진 단추는 무반응
await ev(`window.__go = []; window.__opens = []; window.__e2eGo = (u) => window.__go.push(u); window.open = (...a) => { window.__opens.push(a); return null; }; 0`);
await ev(`${row(1)}.querySelector('[data-app=kakaomap]').click(); ${row(1)}.querySelector('[data-app=navermap]').click(); ${row(1)}.querySelector('[data-app=tmap]').click(); ${row(1)}.querySelector('[data-app=kakaonavi]').click()`);
await sleep(200);
v = await ev(`({ opens: window.__opens.map((a) => a[0]), go: window.__go })`);
const t1 = A[0];
check('(e) PC: 카카오맵·네이버지도 아이콘은 그 필지의 위도·경도(이름은 주소)로 웹 길찾기를 열고, 꺼진 아이콘은 아무 일 없음',
  v.go.length === 0 && v.opens.length === 2 && v.opens[0] === `https://map.kakao.com/link/to/${encodeURIComponent('가나면 가짜리 1-1')},${t1.lat},${t1.lng}` && v.opens[1] === `https://map.naver.com/p/directions/-/${t1.lng},${t1.lat},${encodeURIComponent('가나면 가짜리 1-1')},,/-/car`, v);

// ── (g) 결과·메모 저장 본문은 전과 같음 ──
const n1 = await saveCount();
await ev(`(() => { const s = ${row(5)}.querySelector('select'); s.value = '양파'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === ${n1 + 1}`, 3000);
s = await calls(b, 'save_survey');
check('(g) 결과를 고르면 바로 save_survey(p_id·p_result·p_memo·p_base_result·p_base_memo)', JSON.stringify(s[n1]) === JSON.stringify({ p_id: 5, p_result: '양파', p_memo: '', p_base_result: null, p_base_memo: '' }), s[n1]);
await b.waitFor(`${row(5)}.querySelector('.survey-saved')`, 3000);
await ev(`(() => { const t = ${row(5)}.querySelector('textarea'); t.value = '메모 가짜'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === ${n1 + 2}`, 3000);
s = await calls(b, 'save_survey');
check('(g) 메모는 1초 뒤 저장(결과도 함께, base는 마지막으로 본 서버 값)', JSON.stringify(s[n1 + 1]) === JSON.stringify({ p_id: 5, p_result: '양파', p_memo: '메모 가짜', p_base_result: '양파', p_base_memo: '' }), s[n1 + 1]);
await b.waitFor(`${row(5)}.querySelector('.survey-saved')`, 3000);

// ── (h) 접힌 묶음 안에서 저장 실패·충돌 ──
const serverEdit = (id, patch) => ev(`(() => { const s = JSON.parse(localStorage.getItem('__fake_survey')); Object.assign(s.rows.find(r => r.id === ${id}), ${JSON.stringify(patch)}); localStorage.setItem('__fake_survey', JSON.stringify(s)); })()`);
const typeMemo = (id, text, leave = false) => ev(`(() => { const t = ${row(id)}.querySelector('textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); ${leave ? `t.dispatchEvent(new Event('change', { bubbles: true }));` : ''} })()`);
const headClick = (i) => ev(`document.querySelectorAll('#survey-list .group-head')[${i}].click()`);
const unsavedTexts = () => ev(`[...document.querySelectorAll('#survey-list .group-unsaved')].map((e) => e.textContent)`);
const seen = (id, sel) => ev(`(() => { const e = ${row(id)}.querySelector(${JSON.stringify(sel)}); return !!e && e.getBoundingClientRect().height > 0; })()`);
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await openSurvey(b);
check('(h) (준비) 모두 접힌 상태에서 시작, 머리에 "저장 안 됨" 표시 없음', JSON.stringify(await heads(b)) === '[false,false,false]' && (await unsavedTexts()).every((t) => t === ''));
await headClick(0);
await ev(`__fake.failNext({ name: 'save_survey', status: 400, code: 'P0001', message: '저장 시험 오류' })`);
await typeMemo(2, '실패할 메모');
await headClick(0); // 입력 중에 접음
const scroll0 = await ev(`document.querySelector('#survey-panel').scrollTop`);
v = { heads: await heads(b), unsaved: await unsavedTexts(), btn: await ev(`document.querySelector('#survey-list .group-head').textContent`) };
check('(h) 입력 중에 접으면 머리에 "저장 안 됨 1"(접힌 채), 다른 읍면 머리에는 없음', v.heads.join() === 'false,false,false' && v.unsaved.join('|') === '저장 안 됨 1||' && /저장 안 됨 1/.test(v.btn), v);
await b.waitFor(`${row(2)}.querySelector('.survey-error')`, 3000);
v = { heads: await heads(b), err: await seen(2, '.survey-error'), retry: await seen(2, '.survey-retry'), unsaved: await unsavedTexts(), scroll: await ev(`document.querySelector('#survey-panel').scrollTop`), focus: await ev(`document.activeElement?.tagName`), toast: await ev(`document.querySelector('#toast').textContent`) };
check('(h) 저장 실패가 나면 접혀 있던 묶음이 저절로 펼쳐지고 줄의 "저장 안 됨: …"·[다시 저장]이 보임, 알림도 뜸', v.heads.join() === 'true,false,false' && v.err && v.retry && /저장하지 못했습니다/.test(v.toast), v);
check('(h) 머리 표시는 실패 줄 1개(저장 안 됨 1), 스크롤·초점은 옮기지 않음', v.unsaved.join('|') === '저장 안 됨 1||' && v.scroll === scroll0 && v.focus === 'BODY', v);
await ev(`${row(2)}.querySelector('.survey-retry').click()`);
await b.waitFor(`${row(2)}.querySelector('.survey-saved')`, 3000);
v = { heads: await heads(b), unsaved: await unsavedTexts() };
check('(h) [다시 저장]으로 저장되면 머리 표시가 사라지고 묶음은 펼친 채', v.unsaved.every((t) => t === '') && v.heads.join() === 'true,false,false', v);
// 충돌
await serverEdit(3, { memo: '서버가 먼저 바뀜', result_by_name: '다른이', result_at: new Date().toISOString() });
await headClick(0); // 접음
await typeMemo(3, '내가 친 메모', true);
await b.waitFor(`${row(3)}.querySelector('.survey-conflict')`, 3000);
v = { heads: await heads(b), box: await seen(3, '.survey-conflict'), btns: await seen(3, '.survey-keep-mine'), unsaved: await unsavedTexts() };
check('(h) 접힌 묶음에서 충돌이 나면 묶음이 펼쳐지고 충돌 안내·단추가 보이며 머리에 "저장 안 됨 1"', v.heads.join() === 'true,false,false' && v.box && v.btns && v.unsaved.join('|') === '저장 안 됨 1||', v);
await ev(`${row(3)}.querySelector('.survey-take-latest').click()`);
await sleep(100);
check('(h) [서버 값 쓰기] 뒤 머리 표시가 사라짐', (await unsavedTexts()).every((t) => t === ''));
// 올리기·내려받기가 막힐 때 해당 줄의 묶음을 펼친다
await ev(`__fake.failNext({ name: 'save_survey', status: 400, code: 'P0001', message: '저장 시험 오류' })`);
await typeMemo(4, '막히는 메모', true);
await b.waitFor(`${row(4)}.querySelector('.survey-error')`, 3000);
await headClick(0); // 사람이 접음
check('(h) (준비) 실패 줄이 든 묶음을 접어 둠, 머리에 "저장 안 됨 1"', (await heads(b)).join() === 'false,false,false' && (await unsavedTexts()).join('|') === '저장 안 됨 1||');
const dl0 = (await calls(b, 'list_survey')).length;
await ev(`document.querySelector('#survey-download').click()`);
await b.waitFor(`!document.querySelector('#survey-download').disabled && ${row(4)}.getBoundingClientRect().height > 0`, 4000);
v = { heads: await heads(b), toast: await ev(`document.querySelector('#toast').textContent`), err: await seen(4, '.survey-error'), lists: (await calls(b, 'list_survey')).length - dl0 };
check('(h) [엑셀 내려받기]가 저장 못 한 글 때문에 막히면 그 줄의 묶음이 펼쳐져 안내가 보이고 목록·파일 요청은 없음', v.heads.join() === 'true,false,false' && /저장하지 못한 답사 결과/.test(v.toast) && v.err && v.lists === 0, v);
await ev(`${row(4)}.querySelector('.survey-retry').click()`);
await b.waitFor(`${row(4)}.querySelector('.survey-saved')`, 3000);

// ── (i) 다시 그려도 읍면 머리·줄 머리에 초점이 남는다 ──
const reloadAndWait = async () => {
  const n = (await calls(b, 'list_survey')).length;
  await ev(`document.querySelector('#survey-reload').click()`);
  await b.waitFor(`__fake.calls.filter(c => c.name === 'list_survey').length === ${n + 1} && !document.querySelector('#survey-reload').disabled`, 3000);
};
await ev(`document.querySelectorAll('#survey-list .group-head')[1].focus()`);
await reloadAndWait();
v = await ev(`({ active: document.activeElement?.className, text: document.activeElement?.textContent, idx: [...document.querySelectorAll('#survey-list .group-head')].indexOf(document.activeElement) })`);
check('(i) 목록을 다시 받아 그려도 초점이 있던 읍면 머리(마바면)에 그대로', v.active === 'group-head' && v.idx === 1 && /마바면/.test(v.text), v);
await ev(`${row(5)}.querySelector('.survey-row-head').focus()`);
await reloadAndWait();
check('(i) 줄 머리(5번)에 있던 초점도 그대로', await ev(`document.activeElement === ${row(5)}.querySelector('.survey-row-head')`));

// ── (j) 키보드: Enter·Space로 묶음 머리 펼치기·접기 ──
const press = async (k, code, vk, text) => {
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  await sleep(120);
};
await ev(`document.querySelectorAll('#survey-list .group-head')[2].focus()`);
await press('Enter', 'Enter', 13, '\r');
check('(j) 머리에서 Enter: 펼침(다라면), 초점 그대로', (await heads(b))[2] === true && (await ev(`document.activeElement === document.querySelectorAll('#survey-list .group-head')[2]`)));
await press('Enter', 'Enter', 13, '\r');
check('(j) Enter 한 번 더: 접힘', (await heads(b))[2] === false);
await press(' ', 'Space', 32, ' ');
check('(j) Space: 펼침', (await heads(b))[2] === true);
await press(' ', 'Space', 32, ' ');
check('(j) Space 한 번 더: 접힘, 초점 그대로', (await heads(b))[2] === false && (await ev(`document.activeElement === document.querySelectorAll('#survey-list .group-head')[2]`)));

// ── (k) 88필지(가짜 값): 처음 그리는 시간과 아이콘 요청 ──
const big = [];
for (const [sigun, eup, code] of [['서산시', '가나면', '44210'], ['서산시', '마바면', '44210'], ['태안군', '다라면', '44825'], ['태안군', '바사면', '44825']]) {
  for (let k = 0; k < 22; k++) {
    const n = big.length + 1;
    big.push({ sigun, eupmyeon: eup, seq: k + 1, priority: PRI[n % 4], address: `가짜리 ${n}-${n}`, pnu: `${code}250211${String(n).padStart(8, '0')}`, area: 100 + n, jimok: '전', uncult: null, team1: null, team2: null, other_crop: null, home: 'H01', home_km: 1, lat: 36.5 + n / 200, lng: 126.2 + n / 200, photo: null, result: null, memo: '' });
  }
}
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey: big });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
const ms = await ev(`new Promise((res) => { const t0 = performance.now(); document.querySelector('#tab-survey').click(); const iv = setInterval(() => { if (document.querySelectorAll('#survey-list .survey-row').length === 88) { clearInterval(iv); res(Math.round(performance.now() - t0)); } }, 5); })`);
console.log(`[기록] 88필지 처음 그리기(탭 열기 → 목록 88줄 생김, 가짜 서버): ${ms}ms`);
const iconReq = () => ev(`performance.getEntriesByType('resource').filter((e) => /icons\\/(kakaomap|navermap|kakaonavi|tmap)\\.png/.test(e.name)).length`);
await sleep(300);
v = { imgs: await ev(`document.querySelectorAll('#survey-list .route-icon').length`), req: await iconReq(), heads: await heads(b) };
check(`(k) 88필지: 처음 그리기 ${ms}ms(3초 안), 아이콘 이미지 352개가 있어도 묶음이 모두 접혀 있는 동안 아이콘 요청은 앱 수 안팎(8 이하)`, ms < 3000 && v.imgs === 352 && v.req <= 8 && v.heads.every((x) => !x), { ms, ...v });
await ev(`document.querySelectorAll('#survey-list .group-head').forEach((e) => e.click())`);
await b.waitFor(`[...document.querySelectorAll('#survey-list .route-icon')].every((i) => i.complete)`, 6000).catch(() => {});
v = { req: await iconReq(), loaded: await ev(`[...document.querySelectorAll('#survey-list .route-icon')].filter((i) => i.naturalWidth === 96).length`) };
check('(k) 88필지를 모두 펼친 뒤에도 아이콘 요청은 8 이하(같은 그림 4개를 모든 줄이 함께 씀), 352개 모두 그려짐', v.req <= 8 && v.loaded === 352, v);

// ── 사진: (b) 한 읍면만 펼친 상태, (c) 필지를 고른 상태 ──
await b.setViewport(390, 844, true);
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await openSurvey(b);
await ev(`document.querySelectorAll('#survey-list .group-head')[1].click()`); // 마바면만
await b.waitFor(`[...document.querySelectorAll('#survey-list .survey-items:not([hidden]) .route-icon')].every((i) => i.complete)`, 5000).catch(() => {});
await spreadPins(b);
await sleep(100);
await b.shot('ux-survey-fold-b-390');
await ev(`document.querySelector('#survey-map .pin[data-id="13"]').click()`);
await sleep(200);
await ev(`${row(13)}.querySelector('select').value = '미경작'; ${row(13)}.querySelector('select').dispatchEvent(new Event('change', { bubbles: true }))`);
await b.waitFor(`${row(13)}.querySelector('.survey-saved')`, 3000);
await ev(`document.querySelector('#toast').textContent = ''`);
await spreadPins(b);
await b.shot('ux-survey-fold-c-390');

// ── 1280: 한 줄·넘침 없음 ──
await b.setViewport(1280, 800, false);
await sleep(300);
v = await rowGeo(13);
check('1280px: 아이콘 4개 한 줄·가로 넘침 없음·순서 그대로', v.tops.length === 1 && v.inside && !v.overflowX && v.order.every((t, i, a) => i === 0 || t > a[i - 1]), { tops: v.tops, inside: v.inside, overflowX: v.overflowX, order: v.order });
await b.setViewport(390, 844, true);
await sleep(200);
check('콘솔 오류·예외 0건(PC 쪽)', b.errors.length === 0, b.errors);
await b.close();

// ═══ 안드로이드 휴대폰 UA: 안내 없음, 아이콘마다 맞는 앱 주소 ═══
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S911N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const FAKE_KAKAO = `(() => {
  window.__navi = [];
  let ready = false;
  window.Kakao = { isInitialized: () => ready, init: (k) => { ready = true; window.__navi.push({ init: k }); window.Kakao.Navi = { start: (o) => window.__navi.push({ start: o }) }; } };
})();`;
const m = await launch('ux-survey-fold-android', { viewport: [390, 844, true] });
await m.send('Emulation.setUserAgentOverride', { userAgent: ANDROID_UA });
await m.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_KAKAO });
await prepare(m, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await m.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
const key = await m.ev(`window.APP_CONFIG.kakaoJsKey`);
await openSurvey(m);
check('(f) 안드로이드: 처음에는 모두 접힘', JSON.stringify(await heads(m)) === '[false,false,false]');
await m.ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`);
await m.waitFor(`[...document.querySelectorAll('#survey-list .survey-items:not([hidden]) .route-icon')].every((i) => i.complete)`, 5000).catch(() => {});
const mv = await m.ev(`(() => { const li = ${row(1)}; const btns = [...li.querySelectorAll('.route-app')]; return { disabled: btns.map((x) => x.disabled), note: li.querySelector('.route-note')?.textContent ?? null, phoneNoteHidden: document.querySelector('#survey-phone-note').hidden, visibleNotes: [...document.querySelectorAll('#survey-view .route-note')].filter((e) => e.getBoundingClientRect().width > 2).length, tops: new Set(btns.map((x) => Math.round(x.getBoundingClientRect().top))).size, minH: Math.round(Math.min(...btns.map((x) => x.getBoundingClientRect().height))), titles: btns.map((x) => x.title) }; })()`);
check('(f) 안드로이드: 앱 4개 모두 켜짐·안내 문구 없음·한 줄·48px 이상·title은 앱 이름만', mv.disabled.join() === 'false,false,false,false' && mv.note === null && mv.phoneNoteHidden && mv.visibleNotes === 0 && mv.tops === 1 && mv.minH >= 48 && mv.titles.join() === LABELS.join(), mv);
const CATCH = `window.__go = []; window.__opens = []; window.__e2eGo = (u) => window.__go.push(u); window.open = (...a) => { window.__opens.push(a); return null; }; window.__navi = window.__navi ? [] : undefined; 0`;
const parseIntent = (u) => {
  const mm = u.match(/^intent:\/\/(.*)#Intent;(.*);end$/);
  const fields = Object.fromEntries(mm[2].split(';').map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
  return { rest: mm[1], ...fields };
};
const tap = async (app) => { await m.ev(`${CATCH}; ${row(1)}.querySelector('[data-app=${app}]').click(); 0`); await sleep(250); return m.ev(`({ go: window.__go, opens: window.__opens, navi: window.__navi ?? null })`); };
let c = await tap('kakaomap');
let it = parseIntent(c.go[0] ?? 'intent://x#Intent;;end');
check('(f) 카카오맵 아이콘: 이 필지의 위도·경도로 kakaomap intent(package=net.daum.android.map)', c.go.length === 1 && it.rest === `route?ep=${t1.lat},${t1.lng}&by=car` && it.scheme === 'kakaomap' && it.package === 'net.daum.android.map', c.go);
c = await tap('navermap');
it = parseIntent(c.go[0] ?? 'intent://x#Intent;;end');
check('(f) 네이버지도 아이콘: nmap intent(dlat·dlng·dname=주소, package=com.nhn.android.nmap)', c.go.length === 1 && it.rest === `route/car?dlat=${t1.lat}&dlng=${t1.lng}&dname=${encodeURIComponent('가나면 가짜리 1-1')}&appname=${encodeURIComponent(await m.ev('location.origin'))}` && it.scheme === 'nmap' && it.package === 'com.nhn.android.nmap', c.go);
c = await tap('tmap');
it = parseIntent(c.go[0] ?? 'intent://x#Intent;;end');
check('(f) 티맵 아이콘: tmap intent(goalname·goalx=경도·goaly=위도, package=com.skt.tmap.ku)', c.go.length === 1 && it.rest === `route?goalname=${encodeURIComponent('가나면 가짜리 1-1')}&goalx=${t1.lng}&goaly=${t1.lat}` && it.scheme === 'tmap' && it.package === 'com.skt.tmap.ku', c.go);
c = await tap('kakaonavi');
await m.waitFor(`window.__navi?.some((x) => 'start' in x)`, 3000).catch(() => {});
c = await m.ev(`({ go: window.__go, opens: window.__opens, navi: window.__navi ?? null })`);
check('(f) 카카오내비 아이콘: Kakao.init(지도 키) + Navi.start({name=주소, x=경도, y=위도, coordType:"wgs84"}), 주소 이동 없음',
  JSON.stringify(c.navi) === JSON.stringify([{ init: key }, { start: { name: '가나면 가짜리 1-1', x: t1.lng, y: t1.lat, coordType: 'wgs84' } }]) && c.go.length === 0 && c.opens.length === 0, c);
// 앞서 누른 앱들의 1.5초 타이머가 끝난 뒤에 확인한다(남은 타이머가 안내를 덮지 않게).
await sleep(2000);
// 앱이 안 열렸을 때 안내(1.5초 뒤)는 아이콘 줄 아래에 뜨고, 결과 선택 위에 있음
await m.ev(`${CATCH}; ${row(1)}.querySelector('[data-app=tmap]').click(); 0`);
await m.waitFor(`!!${row(1)}.querySelector('.route-help')`, 4000).catch(() => {});
const help = await m.ev(`(() => { const li = ${row(1)}; const h = li.querySelector('.route-help'); if (!h) return null; const g = li.querySelector('.route-actions').getBoundingClientRect(); const s = li.querySelector('select').getBoundingClientRect(); const a = h.querySelector('a').getBoundingClientRect(); return { text: h.textContent, below: h.getBoundingClientRect().top >= g.bottom, aboveSelect: h.getBoundingClientRect().bottom <= s.top, a44: a.height >= 44 && a.top >= g.bottom }; })()`);
check('(f) 앱이 안 열리면 안내 한 줄이 아이콘 줄 아래·결과 선택 위에 뜸(티맵: 플레이스토어에서 티맵 받기, 링크 44px 이상)', help?.below && help.aboveSelect && help.a44 && /플레이스토어에서 티맵 받기/.test(help.text), help);
await m.shot('ux-survey-fold-android-390');
check('콘솔 오류·예외 0건(안드로이드 쪽)', m.errors.length === 0, m.errors);
await m.close();

// ═══ iOS 휴대폰 UA: 안내 없음, 아이콘 4개, 앱 주소 ═══
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const io = await launch('ux-survey-fold-ios', { viewport: [390, 844, true] });
await io.send('Emulation.setUserAgentOverride', { userAgent: IOS_UA });
await prepare(io, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await io.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await openSurvey(io);
await io.ev(`document.querySelectorAll('#survey-list .group-head')[0].click()`);
await io.waitFor(`[...document.querySelectorAll('#survey-list .survey-items:not([hidden]) .route-icon')].every((i) => i.complete)`, 5000).catch(() => {});
const iv = await io.ev(`(() => { const li = ${row(1)}; const btns = [...li.querySelectorAll('.route-app')]; const rs = btns.map((x) => x.getBoundingClientRect()); return { n: btns.length, disabled: btns.map((x) => x.disabled), titles: btns.map((x) => x.title), labels: btns.map((x) => x.getAttribute('aria-label')), note: li.querySelector('.route-note')?.textContent ?? null, phoneNoteHidden: document.querySelector('#survey-phone-note').hidden, visibleNotes: [...document.querySelectorAll('#survey-view .route-note')].filter((e) => e.getBoundingClientRect().width > 2).length, tops: new Set(rs.map((r) => Math.round(r.top))).size, minH: Math.round(Math.min(...rs.map((r) => r.height))), inside: rs.every((r) => r.right <= innerWidth && r.left >= 0), grp: li.querySelector('.route-actions').getAttribute('aria-label'), overflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
check('(f) iOS: 아이콘 4개 모두 켜짐·한 줄·48px 이상·화면 안, 안내(목록 위·줄마다) 없음, title은 앱 이름만, 묶음 aria-label은 "주소 길찾기"',
  iv.n === 4 && iv.disabled.join() === 'false,false,false,false' && iv.tops === 1 && iv.minH >= 48 && iv.inside && !iv.overflowX && iv.note === null && iv.phoneNoteHidden && iv.visibleNotes === 0 && iv.titles.join() === LABELS.join() && iv.labels.join() === LABELS.join() && iv.grp === '가나면 가짜리 1-1 길찾기', iv);
await io.ev(`window.__go = []; window.__opens = []; window.__e2eGo = (u) => window.__go.push(u); window.open = (...a) => { window.__opens.push(a); return null; }; 0`);
await io.ev(`${row(1)}.querySelector('[data-app=kakaomap]').click()`);
await sleep(300);
const gi = await io.ev(`({ go: window.__go, opens: window.__opens })`);
check('(f) iOS 카카오맵 아이콘: 이 필지의 위도·경도로 kakaomap 앱 주소를 한 번 엶', gi.go.length === 1 && gi.go[0] === `kakaomap://route?ep=${t1.lat},${t1.lng}&by=car` && gi.opens.length === 0, gi);
check('콘솔 오류·예외 0건(iOS 쪽)', io.errors.length === 0, io.errors);
await finish(io);
