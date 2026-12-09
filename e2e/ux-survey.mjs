// 답사 탭: 권한 없는 계정(직원·비행팀)은 탭 띠도 list_survey 호출도 없고 화면이 그대로, 권한 있는 계정은 탭 두 개,
// 답사 탭의 읍면별·답사순서 목록, 엑셀 올리기(요청 본문·결과 알림·오류 파일), 결과·메모 저장(save_survey)·실패·다시 저장,
// 엑셀 내려받기(파일 이름·머리글 19열·값), 휴대폰·PC 가로 넘침·누르는 칸 44px, 홈 포인트로 돌아오면 원래 화면, 로그아웃·다른 계정.
// 값은 모두 가짜다(실명·실제 주소 없음).
import fs from 'node:fs';
import path from 'node:path';
import { RESULTS, launch, PROJECT, prepare, reporter, sleep } from './lib.mjs';

const { writeXlsx, readXlsx } = await import(PROJECT + '/public/xlsx.js');
const { SURVEY_HEADERS, SURVEY_SHEET, surveyExportRows } = await import(PROJECT + '/public/survey.js');
const { check, finish } = reporter('ux-survey');
const b = await launch('ux-survey', { viewport: [390, 844, true] });
const ev = b.ev;

const SURVEYOR = 'survey@sistech.test';
const STAFF = 'staff@sistech.test';
const CONTRACTOR = 'contractor@sistech.test';
const places = Array.from({ length: 40 }, (_, i) => ({
  name: `SW_${String(i + 1).padStart(2, '0')}`, district: '태안', address: `가짜면 하늘리 ${i + 1}`, lat: 37.2 + i * 0.001, lng: 126.7 + i * 0.001, mission: 'M_01 ~ _03',
}));
const parcel = (o) => ({
  sigun: '서산시', eupmyeon: '가나면', seq: 1, priority: 'A', address: '가짜리 1-1', pnu: '4421025021100010001', area: 12345.5, jimok: '전', uncult: '미경작',
  team1: '마늘', team2: '양파', other_crop: '보리', home: 'H01', home_km: 2.3, lat: 36.8, lng: 126.4, photo: null, ...o,
});
// 일부러 섞어 넣는다: 같은 읍면 안에서는 seq 순, 읍면은 시군(서산시 → 태안군) → 가나다 순으로 보여야 한다.
const survey = [
  parcel({ seq: 2, address: '가짜리 2-2', pnu: '4421025021100020002', priority: 'B', lat: 36.81, lng: 126.41, other_crop: null }),
  parcel({ seq: 1, address: '가짜리 1-1' }),
  parcel({ sigun: '태안군', eupmyeon: '다라면', seq: 1, address: '둘째리 3-3', pnu: '4482525021100030003', priority: 'C', area: 800, jimok: '답', lat: 36.9, lng: 126.5, other_crop: '마늘',
    result: '양파', memo: '가짜 메모', result_by_name: '김가짜', result_at: '2026-12-09T03:00:00.000Z' }),
  parcel({ eupmyeon: '마바면', seq: 1, address: '셋째리 4-4', pnu: '4421025021100040004', priority: null, area: null, jimok: null, other_crop: null, lat: 36.7, lng: 126.3 }),
  parcel({ eupmyeon: '마바면', seq: 2, address: '셋째리 5-5', pnu: '4421025021100050005', priority: 'A', lat: 36.71, lng: 126.31 }),
];

const calls = (name) => ev(`__fake.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.params ?? null)`);
const groupsView = `[...document.querySelectorAll('#survey-list .survey-group')].map(g => ({ head: g.querySelector('.survey-group-head .group-name').textContent, count: g.querySelector('.group-count').textContent, addresses: [...g.querySelectorAll('.survey-address')].map(e => e.textContent), seqs: [...g.querySelectorAll('.survey-seq')].map(e => e.textContent) }))`;
const shown = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.hidden && el.getClientRects().length > 0; })()`;
const tabsState = `(() => { const t = document.querySelector('#tabs'); return { hidden: t.hidden, h: Math.round(t.getBoundingClientRect().height), tabs: [...t.querySelectorAll('[role=tab]')].map(e => ({ text: e.textContent, sel: e.getAttribute('aria-selected'), h: Math.round(e.getBoundingClientRect().height) })), role: t.getAttribute('role') }; })()`;
const geometry = `(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const rows = getComputedStyle(document.querySelector('.app')).gridTemplateRows.split(' ');
  return { rows: rows.length, topbarBottom: Math.round(r('.topbar').bottom), layoutTop: Math.round(r('.layout').top), layoutH: Math.round(r('.layout').height), mapH: Math.round(r('#map').height), overflowX: document.documentElement.scrollWidth > innerWidth }; })()`;

// ── (a) 권한 없는 계정: 직원·비행팀 ──
for (const [label, email, roles] of [['직원', STAFF, null], ['비행팀', CONTRACTOR, { [CONTRACTOR]: 'contractor' }]]) {
  await prepare(b, { places, email, roles, surveyUsers: [SURVEYOR], survey });
  const v = { tabs: await ev(tabsState), geo: await ev(geometry), names: await ev(`__fake.calls.map(c => c.name)`), view: await ev(shown('#survey-view')), cls: await ev(`document.querySelector('.app').classList.contains('survey-open')`) };
  check(`${label}(답사 권한 없음): 탭 띠가 숨어 있고 높이 0, 답사 화면 없음`, v.tabs.hidden && v.tabs.h === 0 && !v.view && !v.cls, v.tabs);
  check(`${label}: my_survey만 부르고 list_survey는 부르지 않음`, v.names.includes('my_survey') && !v.names.includes('list_survey'), v.names);
  check(`${label}: 머리글 바로 아래에 홈 포인트 화면이 붙음(탭 띠 칸은 높이 0)`, v.geo.layoutTop === v.geo.topbarBottom && v.geo.rows === 4, v.geo);
}

// ── my_survey가 실패하면 탭 띠가 없고 홈 포인트는 그대로 ──
await prepare(b, { places, signedIn: false, surveyUsers: [SURVEYOR], survey });
await ev(`__fake.failNext({ name: 'my_survey', status: 500, code: 'XX000', message: '서버 시험 오류' })`);
await ev(`document.querySelector('#login-id').value = ${JSON.stringify(SURVEYOR)}; document.querySelector('#login-password').value = 'test1234'; document.querySelector('#login-submit').click()`);
await b.waitFor(`document.querySelectorAll('#place-list .group').length > 0`, 4000);
await sleep(200);
let v = { tabs: await ev(tabsState), app: await ev(`!document.querySelector('.app').hidden`), names: await ev(`__fake.calls.map(c => c.name)`) };
check('my_survey가 실패하면 탭 띠 없음, 로그아웃되지 않고 홈 포인트 목록은 그대로', v.tabs.hidden && v.app && v.names.includes('my_survey') && !v.names.includes('list_survey'), v);

// ── (b) 권한 있는 계정: 탭 두 개 ──
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
v = await ev(tabsState);
check('답사 권한 계정: 탭 띠(role=tablist)에 "홈 포인트"(선택됨)·"답사" 두 탭, 높이 44px 이상', !v.hidden && v.role === 'tablist' && v.tabs.length === 2 && v.tabs[0].text === '홈 포인트' && v.tabs[0].sel === 'true' && v.tabs[1].text === '답사' && v.tabs[1].sel === 'false' && v.tabs.every((t) => t.h >= 44), v);
check('탭을 누르기 전에는 list_survey를 부르지 않음', (await calls('list_survey')).length === 0);

// 홈 포인트 화면을 눈에 띄게 바꿔 둔다: 시군을 펼치고 스크롤하고 장소를 고른다.
await ev(`document.querySelector('#place-list .group-head').click()`);
await sleep(100);
await ev(`__e2e.row('SW_05').click()`);
await sleep(150);
await ev(`document.querySelector('.panel').scrollTop = 120`);
await sleep(100);
const home0 = await ev(`({ scroll: document.querySelector('.panel').scrollTop, html: document.querySelector('#place-list').outerHTML, sel: document.querySelector('#detail-title')?.firstChild?.textContent ?? null, ...${geometry} })`);
check('(준비) 홈 포인트 화면: 스크롤이 내려가 있고 장소가 골라져 있음', home0.scroll > 0 && home0.sel === 'SW_05', { scroll: home0.scroll, sel: home0.sel });

// ── (b) 답사 탭 열기 ──
await ev(`document.querySelector('#tab-survey').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 5`, 4000);
v = { tabs: await ev(tabsState), view: await ev(shown('#survey-view')), layoutVis: await ev(`getComputedStyle(document.querySelector('.layout')).visibility`), groups: await ev(groupsView),
  panel: await ev(`document.querySelector('#survey-view').getAttribute('role') + '|' + document.querySelector('#survey-view').getAttribute('aria-labelledby')`) };
check('답사 탭: 선택 상태가 바뀌고, 홈 포인트의 목록·지도는 가려지고 답사 화면이 보임', v.tabs.tabs[1].sel === 'true' && v.tabs.tabs[0].sel === 'false' && v.view && v.layoutVis === 'hidden' && v.panel === 'tabpanel|tab-survey', v);
check('읍면별 머리글(시군 읍면, 필지 수, 결과 n/전체): 서산시 가나면 → 서산시 마바면 → 태안군 다라면',
  JSON.stringify(v.groups.map((g) => [g.head, g.count])) === JSON.stringify([['서산시 가나면', '필지 2 · 결과 0/2'], ['서산시 마바면', '필지 2 · 결과 0/2'], ['태안군 다라면', '필지 1 · 결과 1/1']]), v.groups.map((g) => [g.head, g.count]));
check('머리글 아래는 답사순서대로(가나면: 1번이 2번보다 위)', JSON.stringify(v.groups[0].seqs) === '["1","2"]' && v.groups[0].addresses[0] === '가나면 가짜리 1-1' && v.groups[0].addresses[1] === '가나면 가짜리 2-2', v.groups[0]);
check('list_survey는 탭을 연 뒤 한 번', (await calls('list_survey')).length === 1);
// 읍면 묶음은 홈 포인트 시군처럼 처음에 모두 접혀 있다(접기·펼치기 자세한 점검은 ux-survey-fold). 이 시험의 나머지는 줄이 보여야 하므로 모두 펼친다.
check('읍면 묶음은 처음에 모두 접힘(aria-expanded=false, 줄 숨김)', await ev(`[...document.querySelectorAll('#survey-list .survey-group')].every(g => g.querySelector('.group-head').getAttribute('aria-expanded') === 'false' && g.querySelector('.survey-items').hidden)`));
const expandAll = () => ev(`document.querySelectorAll('#survey-list .group-head[aria-expanded=false]').forEach(e => e.click())`);
await expandAll();
const row1 = await ev(`(() => { const li = document.querySelector('#survey-list .survey-row'); return { priority: li.querySelector('.survey-priority')?.textContent, meta: li.querySelector('.survey-meta').textContent, select: li.querySelector('select').value, options: [...li.querySelectorAll('select option')].map(o => o.textContent), routeApps: [...li.querySelectorAll('.survey-route .route-app')].map(x => x.dataset.app + ':' + x.getAttribute('aria-label') + ':' + x.textContent), oldBtn: !!li.querySelector('.survey-route-button') }; })()`);
check('줄: 우선 배지, 다른 팀 작물·면적(천 단위 쉼표)·지목, 결과 선택(없음 + 5개), 길찾기 아이콘 4개([길찾기] 단추 없음)',
  row1.priority === '우선 A' && row1.meta === '다른 팀 작물 보리면적 12,345.5㎡지목 전' && row1.select === '' && row1.options.join() === '결과 없음,마늘,양파,미경작,기타 작물,확인 불가'
    && row1.routeApps.join() === 'kakaomap:카카오맵:,navermap:네이버지도:,kakaonavi:카카오내비:,tmap:티맵:' && !row1.oldBtn, row1);
const saved1 = await ev(`(() => { const li = document.querySelector('#survey-list [data-id="3"]'); return { sel: li.querySelector('select').value, memo: li.querySelector('textarea').value, status: li.querySelector('.survey-status').textContent }; })()`);
check('이미 적힌 결과·메모와 적은 사람·시각(작게)이 보임', saved1.sel === '양파' && saved1.memo === '가짜 메모' && /김가짜 · 12월 9일/.test(saved1.status), saved1);
const noPri = await ev(`(() => { const li = document.querySelector('#survey-list .survey-row:nth-child(1)'); const lis = [...document.querySelectorAll('#survey-list .survey-row')]; const x = lis.find(e => e.textContent.includes('셋째리 4-4')); return { badge: !!x.querySelector('.survey-priority'), meta: x.querySelector('.survey-meta').textContent }; })()`);
check('우선·면적·지목·작물이 없는 필지는 배지·값을 만들지 않음', !noPri.badge && noPri.meta === '', noPri);

// 휴대폰: 가로 넘침·누르는 칸·잘림
v = await ev(`(() => { const view = document.querySelector('#survey-view'); const small = [...view.querySelectorAll('button:not([hidden]), select, textarea')].filter(e => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 44).map(e => e.tagName + ':' + (e.textContent || e.getAttribute('aria-label')).slice(0, 14));
  const out = [...view.querySelectorAll('*')].filter(e => e.getBoundingClientRect().width > 0 && (e.getBoundingClientRect().right > innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).length;
  return { overflowX: document.documentElement.scrollWidth > innerWidth || view.scrollWidth > view.clientWidth, small, out, fonts: [...view.querySelectorAll('select, textarea')].every(e => parseFloat(getComputedStyle(e).fontSize) >= 16) }; })()`);
check('390px: 가로 넘침 없음, 모든 단추·선택·메모 칸 높이 44px 이상, 입력 칸 글자 16px 이상(iOS 확대 방지)', !v.overflowX && v.small.length === 0 && v.out === 0 && v.fonts, v);

// ── (d) 결과·메모 저장 ──
const setSel = (id, value) => ev(`(() => { const s = document.querySelector('#survey-list [data-id="${id}"] select'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
// 실제 브라우저처럼 input을 먼저 보내고, evt가 'change'이면 칸을 떠날 때의 change를 이어서 보낸다.
const typeMemo = (id, text, evt = 'input') => ev(`(() => { const t = document.querySelector('#survey-list [data-id="${id}"] textarea'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); if (${JSON.stringify(evt)} === 'change') t.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const status = (id) => ev(`document.querySelector('#survey-list [data-id="${id}"] .survey-status').textContent`);
const surveyId = (addr) => ev(`Number([...document.querySelectorAll('#survey-list .survey-row')].find(e => e.textContent.includes(${JSON.stringify(addr)})).dataset.id)`);
const idA = await surveyId('가짜리 1-1');

await setSel(idA, '마늘');
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 3000);
let s = await calls('save_survey');
check('결과를 고르면 바로 save_survey(p_id·p_result·p_memo)로 저장', s.length === 1 && s[0].p_id === idA && s[0].p_result === '마늘' && s[0].p_memo === '', s);
v = { status: await status(idA), group: await ev(`document.querySelector('#survey-list .group-count').textContent`), summary: await ev(`document.querySelector('#survey-summary').textContent`) };
check('저장되면 "✓ 저장됨"과 적은 사람이 줄에, 읍면 머리글·맨 위 요약의 결과 수가 올라감', /✓ 저장됨/.test(v.status) && /survey ·/.test(v.status) && v.group === '필지 2 · 결과 1/2' && v.summary === '필지 5개 · 결과 입력 2/5', v);

await typeMemo(idA, '가짜 메모 하나');
check('메모를 치면 "입력 중…"이고 1초 전에는 저장하지 않음', (await status(idA)) === '입력 중…' && (await calls('save_survey')).length === 1);
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === 2`, 3000);
s = await calls('save_survey');
check('마지막 입력 1초 뒤 메모 저장(결과는 그대로 함께 보냄)', s[1].p_id === idA && s[1].p_memo === '가짜 메모 하나' && s[1].p_result === '마늘', s[1]);
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 2000);
await typeMemo(idA, '가짜 메모 둘', 'change');
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === 3`, 1500);
check('메모 칸을 떠나면(change) 1초를 기다리지 않고 바로 저장', (await calls('save_survey'))[2].p_memo === '가짜 메모 둘');
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 2000);

await setSel(idA, '');
await b.waitFor(`__fake.calls.filter(c => c.name === 'save_survey').length === 4`, 2000);
s = await calls('save_survey');
await b.waitFor(`document.querySelector('#survey-list .group-count').textContent === '필지 2 · 결과 0/2' && document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 2000);
check('결과를 비우면 p_result: null(메모는 그대로), 결과 수가 내려감', s[3].p_result === null && s[3].p_memo === '가짜 메모 둘', s[3]);
v = await ev(`(() => { const r = __fake.survey().find(x => x.id === ${idA}); return { result: r.result, memo: r.memo, by: r.result_by_name }; })()`);
check('서버에는 결과·메모·적은 사람이 들어감', v.result === null && v.memo === '가짜 메모 둘' && v.by === 'survey', v);

// 실패와 다시 저장
await ev(`__fake.failNext({ name: 'save_survey', status: 400, code: 'P0001', message: '저장 시험 오류' })`);
await setSel(idA, '미경작');
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-error')`, 3000);
v = { status: await status(idA), toast: await ev(`document.querySelector('#toast').textContent`), btn: await ev(`!!document.querySelector('#survey-list [data-id="${idA}"] .survey-retry')`), sel: await ev(`document.querySelector('#survey-list [data-id="${idA}"] select').value`) };
check('저장 실패: 줄에 "저장 안 됨: 서버 문구"와 [다시 저장], 알림도 뜸, 고른 값은 그대로', /저장 안 됨: 저장 시험 오류/.test(v.status) && v.btn && /저장하지 못했습니다/.test(v.toast) && v.sel === '미경작', v);
await ev(`document.querySelector('#survey-list [data-id="${idA}"] .survey-retry').click()`);
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 3000);
check('[다시 저장]을 누르면 저장됨', (await calls('save_survey')).at(-1).p_result === '미경작');

// 오프라인 흉내 → online 이벤트로 자동 재시도
await ev(`__fake.failNext({ name: 'save_survey', status: 0, code: '', message: 'Failed to fetch' })`);
await typeMemo(idA, '가짜 메모 셋', 'change');
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-error')`, 3000);
check('연결이 끊기면 "저장 안 됨: 서버에 연결하지 못했습니다…"', /저장 안 됨: 서버에 연결하지 못했습니다/.test(await status(idA)), await status(idA));
const before = (await calls('save_survey')).length;
await ev(`window.dispatchEvent(new Event('online'))`);
await b.waitFor(`document.querySelector('#survey-list [data-id="${idA}"] .survey-saved')`, 3000);
check('인터넷이 돌아오면(online) 실패한 저장을 저절로 다시 보냄', (await calls('save_survey')).length === before + 1 && (await calls('save_survey')).at(-1).p_memo === '가짜 메모 셋');

// ── 길찾기: 아이콘 4개가 [길찾기] 없이 늘 보이고, 줄 순서는 아이콘 → 결과 → 메모(자세한 점검은 ux-survey-fold) ──
await b.waitFor(`[...document.querySelectorAll('#survey-list .route-icon')].every((i) => i.complete)`, 5000).catch(() => {});
v = await ev(`(() => { const li = document.querySelector('#survey-list [data-id="${idA}"]'); const btns = [...li.querySelectorAll('.survey-route .route-app')]; const rs = btns.map(x => x.getBoundingClientRect());
  return { apps: btns.map(x => x.dataset.app), sameTop: new Set(rs.map(r => Math.round(r.top))).size === 1, minH: Math.min(...rs.map(r => r.height)), minW: Math.min(...rs.map(r => r.width)), inside: rs.every(r => r.right <= innerWidth && r.left >= 0),
    overflowX: document.documentElement.scrollWidth > innerWidth, order: [...li.children].map(e => e.className.split(' ')[0] || e.tagName.toLowerCase()).join() }; })()`);
check('줄 안에 앱 4개(카카오맵·네이버지도·카카오내비·티맵)가 한 줄로 바로 보이고 44px 이상·화면 안', v.apps.join() === 'kakaomap,navermap,kakaonavi,tmap' && v.sameTop && v.minH >= 44 && v.minW >= 44 && v.inside && !v.overflowX, v);
await ev(`window.__nav = []; window.__e2eGo = (u) => window.__nav.push(u); window.open = (u) => { window.__nav.push(u); return null; }`);
await ev(`document.querySelector('#survey-route-${idA} [data-app=navermap]').click()`);
await sleep(100);
const nav = await ev(`window.__nav`);
check('앱을 누르면 파일의 위도·경도로 연다(네이버지도: 앱 주소 dlat·dlng 또는 PC 웹 주소 경도,위도)', nav.length === 1 && (/^nmap:\/\/route\/car\?dlat=36\.8&dlng=126\.4&/.test(nav[0]) || /\/directions\/-\/126\.4,36\.8,/.test(nav[0])), nav);
await ev(`document.querySelector('#toast').textContent = ''`);
await b.shot('ux-survey-390');

// ── (c) 엑셀 올리기 ──
const fileParcels = [
  { ...survey[1], area: 999.5 }, // 가나면 1번: 면적이 바뀜(갱신)
  survey[0], survey[2], survey[3], // 갱신(그대로)
  parcel({ eupmyeon: '바사면', seq: 1, address: '넷째리 9-9', pnu: '4421025021100090009', lat: 36.6, lng: 126.2, result: '마늘', memo: '무시되는 메모' }), // 새 필지(파일의 결과·메모는 무시)
]; // survey[4](마바면 2번)는 파일에 없다 → 목록에서 빠짐
const writeSheet = (name, parcels, mutate) => {
  const rows = surveyExportRows(parcels);
  mutate?.(rows);
  const file = path.join(RESULTS, name);
  fs.writeFileSync(file, writeXlsx([{ name: SURVEY_SHEET, rows }]));
  return file;
};
const upload = async (file) => { await b.setFiles('#survey-file', [file]); };

// 오류 파일: PNU 18자리 + 위도 글자 → 화면에 행 번호와 함께, 서버에는 보내지 않음
const badFile = writeSheet('survey-bad.xlsx', fileParcels, (rows) => { rows[1][4] = '442102502110001000'; rows[2][13] = '위도아님'; });
await upload(badFile);
await b.waitFor(`!document.querySelector('#survey-errors').hidden`, 4000);
v = { errors: await ev(`[...document.querySelectorAll('#survey-errors li')].map(e => e.textContent)`), role: await ev(`document.querySelector('#survey-errors').getAttribute('role')`), imports: (await calls('import_survey')).length, confirms: await ev(`window.__confirms.length`) };
check('오류 파일: 행 번호와 함께 한국어 오류를 보여 주고(role=alert) 확인 창·서버 호출 없음', v.errors.length >= 2 && v.errors.some((e) => /^2행: PNU/.test(e)) && v.errors.some((e) => /^3행: 위도/.test(e)) && v.role === 'alert' && v.imports === 0 && v.confirms === 0, v);
check('오류 파일이어도 지금 목록은 그대로', (await ev(`document.querySelectorAll('#survey-list .survey-row').length`)) === 5);

const notXlsx = path.join(RESULTS, 'survey-not-xlsx.xlsx');
fs.writeFileSync(notXlsx, '이것은 엑셀 파일이 아닙니다.');
await upload(notXlsx);
await b.waitFor(`/xlsx 파일이 아닙니다/.test(document.querySelector('#survey-errors').textContent)`, 4000);
check('xlsx가 아닌 파일: "xlsx 파일이 아닙니다" 안내, 서버 호출 없음', (await calls('import_survey')).length === 0);

// 맞는 파일
const goodFile = writeSheet('survey-good.xlsx', fileParcels);
await ev(`window.__confirms.length = 0`);
await upload(goodFile);
await b.waitFor(`document.querySelector('#survey-notice') && !document.querySelector('#survey-notice').hidden`, 5000);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 5`, 3000);
const imp = await calls('import_survey');
v = { n: imp.length, rows: imp[0]?.rows, confirms: await ev(`window.__confirms.slice()`), notice: await ev(`document.querySelector('#survey-notice').textContent`), noErr: await ev(`document.querySelector('#survey-errors').hidden`) };
check('올리기 전에 지금 목록과 비교한 수("새로 1개, 기존 4개, 목록에서 빠짐 1개(그중 결과 있는 0개)")를 묻고, 빠지는 필지가 있어 한 번 더 묻는다',
  v.confirms.length === 2 && /필지 5개/.test(v.confirms[0]) && /새로 1개, 기존 4개\(파일 내용으로 갱신\), 목록에서 빠짐 1개\(그중 답사 결과가 있는 필지 0개\)/.test(v.confirms[0]) && /결과·메모는 지워지지 않고, 같은 필지를 다시 올리면 돌아옵니다/.test(v.confirms[1]), v.confirms);
check('import_survey 요청: rows 5개, 행 번호(line 2~6), 파일 칸 값(PNU·좌표·면적), 결과·메모 칸은 보내지 않음',
  v.n === 1 && v.rows.length === 5 && v.rows.map((r) => r.line).join() === '2,3,4,5,6' && v.rows.every((r) => r.pnu.length === 19 && typeof r.lat === 'number' && typeof r.lng === 'number' && !('result' in r) && !('memo' in r) && !('id' in r))
    && v.rows[0].area === 999.5 && v.rows[0].eupmyeon === '가나면' && v.rows[0].address === '가짜리 1-1' && v.rows.find((r) => r.eupmyeon === '바사면').sigun === '서산시', v.rows?.[0]);
check('결과 알림: 새로 1, 갱신 1(파일 칸이 실제로 바뀐 필지만), 목록에서 빠짐 1, 되살림 0 (알림 칸·toast), 오류 칸은 비움', /새로 1, 갱신 1, 목록에서 빠짐 1, 되살림 0/.test(v.notice) && v.noErr, v.notice);
v = await ev(groupsView);
check('올린 뒤 목록을 다시 받아 그림: 마바면 2번은 빠지고 바사면이 새로 보임, 파일의 결과는 반영 안 됨',
  JSON.stringify(v.map((g) => [g.head, g.addresses.length])) === JSON.stringify([['서산시 가나면', 2], ['서산시 마바면', 1], ['서산시 바사면', 1], ['태안군 다라면', 1]]) && v[2].count === '필지 1 · 결과 0/1', v.map((g) => [g.head, g.count]));
const kept = await ev(`(() => { const li = [...document.querySelectorAll('#survey-list .survey-row')].find(e => e.textContent.includes('둘째리 3-3')); return { sel: li.querySelector('select').value, memo: li.querySelector('textarea').value }; })()`);
check('갱신된 필지의 기존 결과·메모는 그대로', kept.sel === '양파' && kept.memo === '가짜 메모', kept);
check('올린 뒤 입력 칸이 다시 올릴 수 있게 비워짐(같은 파일 다시 고르기)', (await ev(`document.querySelector('#survey-file').value`)) === '');

// ── (e) 엑셀 내려받기 ──
await ev(`(() => {
  window.__exports = [];
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { const url = orig(blob); window.__exports.push({ blob, url }); return url; };
  HTMLAnchorElement.prototype.click = function () { const e = window.__exports.at(-1); if (e && this.href === e.url) e.download = this.download; };
})()`);
const listBefore = (await calls('list_survey')).length;
await ev(`document.querySelector('#survey-download').click()`);
await b.waitFor(`window.__exports.length === 1`, 4000);
const dl = await ev(`(async () => { const e = window.__exports[0]; const bytes = new Uint8Array(await e.blob.arrayBuffer()); let bin = ''; for (const x of bytes) bin += String.fromCharCode(x); return { name: e.download, type: e.blob.type, b64: btoa(bin) }; })()`);
const book = await readXlsx(Buffer.from(dl.b64, 'base64'));
check('내려받기: 파일 이름 답사결과-YYYYMMDD.xlsx, xlsx 형식', /^답사결과-\d{8}\.xlsx$/.test(dl.name) && /spreadsheetml\.sheet$/.test(dl.type), { name: dl.name, type: dl.type });
check('내려받기는 서버의 지금 목록(list_survey)으로 만듦', (await calls('list_survey')).length === listBefore + 1);
check(`시트 이름 "${SURVEY_SHEET}", 머리글 19열이 원본 순서 그대로`, book.length === 1 && book[0].name === SURVEY_SHEET && book[0].rows[0].length === 19 && JSON.stringify(book[0].rows[0]) === JSON.stringify(SURVEY_HEADERS), book[0]?.rows[0]);
const dataRows = book[0].rows.slice(1);
const rowOf = (addr) => dataRows.find((r) => r[3] === addr);
check('데이터 5행(서버의 지금 목록)', dataRows.length === 5, dataRows.map((r) => r[3]));
check('데이터 행 순서: 화면과 같이 시군(서산시 → 태안군) → 읍면 가나다 → 답사순서(가나면 1·2, 마바면, 바사면, 태안군 다라면)', JSON.stringify(dataRows.map((r) => [r[0], r[1]])) === JSON.stringify([['가나면', 1], ['가나면', 2], ['마바면', 1], ['바사면', 1], ['다라면', 1]]), dataRows.map((r) => [r[0], r[1]]));
const r1 = rowOf('가짜리 1-1');
check('첫 필지 행: 면적 999.5·위도 36.8·경도 126.4 숫자, PNU 문자열, 결과·메모 열(Q·R)에 앱에서 적은 값', r1[5] === 999.5 && r1[13] === 36.8 && r1[14] === 126.4 && r1[4] === '4421025021100010001' && r1[16] === '미경작' && r1[17] === '가짜 메모 셋', r1);
check('P열 "지도 열기"(링크), 이미 적힌 다른 필지의 결과 "양파"·메모도 내려감', r1[15] === '지도 열기' && rowOf('둘째리 3-3')[16] === '양파' && rowOf('둘째리 3-3')[17] === '가짜 메모', [r1[15], rowOf('둘째리 3-3')?.slice(16, 18)]);

// ── 불러오기 실패와 다시 시도, 빈 목록 ──
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey: [] });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await ev(`__fake.failNext({ name: 'list_survey', status: 500, code: 'XX000', message: '목록 시험 오류' })`);
await ev(`document.querySelector('#tab-survey').click()`);
await b.waitFor(`document.querySelector('#survey-status .list-status-text')?.textContent.includes('불러오지 못했습니다')`, 3000);
v = { text: await ev(`document.querySelector('#survey-status').textContent`), retry: await ev(shown('#survey-retry')), empty: await ev(shown('#survey-empty')) };
check('불러오기 실패: 안내와 [다시 시도], 빈 목록 안내는 아직 안 보임', /목록 시험 오류|서버 오류/.test(v.text) && v.retry && !v.empty, v);
await ev(`document.querySelector('#survey-retry').click()`);
await b.waitFor(`!document.querySelector('#survey-empty').hidden`, 3000);
v = { empty: await ev(`document.querySelector('#survey-empty').textContent`), status: await ev(shown('#survey-status')), summary: await ev(`document.querySelector('#survey-summary').textContent`) };
check('[다시 시도] 뒤 필지가 없으면 빈 목록 안내("아직 올린 필지가 없습니다")', /아직 올린 필지가 없습니다/.test(v.empty) && !v.status && v.summary === '', v);
await b.shot('ux-survey-empty-390');

// ── (g) 홈 포인트로 돌아오면 원래 화면 ──
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await ev(`document.querySelector('#place-list .group-head').click()`);
await sleep(100);
await ev(`__e2e.row('SW_05').click()`);
await sleep(150);
await ev(`document.querySelector('.panel').scrollTop = 120`);
await sleep(100);
const h0 = await ev(`({ scroll: document.querySelector('.panel').scrollTop, html: document.querySelector('#place-list').outerHTML, sel: document.querySelector('#detail-title')?.firstChild?.textContent ?? null, mapW: Math.round(document.querySelector('#map').getBoundingClientRect().width), mapH: Math.round(document.querySelector('#map').getBoundingClientRect().height), pins: document.querySelectorAll('#map .pin').length })`);
await ev(`document.querySelector('#tab-survey').click()`);
await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === 5`, 4000);
await expandAll();
await ev(`document.querySelector('#survey-panel').scrollTop = 200`);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(200);
const h1 = await ev(`({ scroll: document.querySelector('.panel').scrollTop, html: document.querySelector('#place-list').outerHTML, sel: document.querySelector('#detail-title')?.firstChild?.textContent ?? null, mapW: Math.round(document.querySelector('#map').getBoundingClientRect().width), mapH: Math.round(document.querySelector('#map').getBoundingClientRect().height), pins: document.querySelectorAll('#map .pin').length,
  layoutVis: getComputedStyle(document.querySelector('.layout')).visibility, view: !document.querySelector('#survey-view').hidden, tab: document.querySelector('#tab-home').getAttribute('aria-selected') })`);
check('홈 포인트로 돌아오면 목록·스크롤·고른 장소·지도 크기·핀이 그대로', h1.layoutVis === 'visible' && !h1.view && h1.tab === 'true' && h1.scroll === h0.scroll && h1.html === h0.html && h1.sel === h0.sel && h1.mapW === h0.mapW && h1.mapH === h0.mapH && h1.pins === h0.pins, { h0: { ...h0, html: h0.html.length }, h1: { ...h1, html: h1.html.length } });
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(100);
check('답사 탭으로 다시 오면 목록을 또 받지 않고 스크롤도 그대로', (await calls('list_survey')).length === 1 && (await ev(`document.querySelector('#survey-panel').scrollTop`)) === 200);
// 키보드: ← → Home End
await ev(`document.querySelector('#tab-survey').focus()`);
await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
await sleep(100);
check('탭에서 ←를 누르면 홈 포인트 탭으로(초점도 함께)', await ev(`document.querySelector('#tab-home').getAttribute('aria-selected') === 'true' && document.activeElement.id === 'tab-home' && document.querySelector('#survey-view').hidden`));
await ev(`document.querySelector('#home-link').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))`);
await ev(`document.querySelector('#tab-survey').click()`);
await ev(`document.querySelector('#home-link').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))`);
await sleep(100);
check('답사 탭에서 제목(HOME POINT NAVI)을 누르면 홈 포인트로 돌아감', await ev(`document.querySelector('#tab-home').getAttribute('aria-selected') === 'true' && document.querySelector('#survey-view').hidden`));

// ── 1280 화면 ──
await ev(`document.querySelector('#tab-survey').click()`);
await expandAll();
await b.setViewport(1280, 800, false);
await sleep(300);
v = await ev(`(() => { const view = document.querySelector('#survey-view'); const r = view.getBoundingClientRect(); const row = view.querySelector('.survey-row').getBoundingClientRect(); return { overflowX: document.documentElement.scrollWidth > innerWidth || view.scrollWidth > view.clientWidth, w: Math.round(row.width), left: Math.round(row.left), mapLeft: Math.round(document.querySelector('#survey-map').getBoundingClientRect().left), tabsLeft: Math.round(document.querySelector('#tab-home').getBoundingClientRect().left), viewH: Math.round(r.height), appH: Math.round(document.querySelector('.app').getBoundingClientRect().height) }; })()`);
check('1280px: 가로 넘침 없음, 줄은 왼쪽 목록 칸(400px 안)에, 지도는 그 오른쪽(홈 포인트와 같은 배치)', !v.overflowX && v.w <= 400 && v.left < 100 && v.mapLeft >= 400, v);
await b.shot('ux-survey-1280');
await b.setViewport(390, 844, true);
await sleep(200);

// ── 로그아웃 → 권한 없는 다른 계정 ──
await ev(`document.querySelector('#logout-button').click()`);
await b.waitFor(`!document.querySelector('#login').hidden`, 4000);
v = await ev(`({ tabs: document.querySelector('#tabs').hidden, view: document.querySelector('#survey-view').hidden, rows: document.querySelectorAll('#survey-list .survey-row').length, cls: document.querySelector('.app').classList.contains('survey-open') })`);
check('로그아웃하면 탭 띠·답사 화면·목록이 모두 비워짐', v.tabs && v.view && v.rows === 0 && !v.cls, v);
const listsBefore = (await calls('list_survey')).length;
await ev(`document.querySelector('#login-id').value = ${JSON.stringify(STAFF)}; document.querySelector('#login-password').value = 'test1234'; document.querySelector('#login-submit').click()`);
await b.waitFor(`!document.querySelector('.app').hidden && document.querySelectorAll('#place-list .group').length > 0`, 4000);
await sleep(300);
v = { tabs: await ev(tabsState), rows: await ev(`document.querySelectorAll('#survey-list .survey-row').length`), cls: await ev(`document.querySelector('.app').classList.contains('survey-open')`), lists: (await calls('list_survey')).length - listsBefore };
check('다른(권한 없는) 계정으로 로그인하면 앞 사람의 답사 화면이 남지 않고 탭 띠도 없음', v.tabs.hidden && v.rows === 0 && !v.cls && v.lists === 0, v);

check('콘솔 오류·예외 0건', b.errors.length === 0, b.errors);
await finish(b);
