// 답사 탭의 지도 화면: 홈 포인트와 같은 부품으로 만든 독립 화면(자기 지도 + 목록 + 높이 조절 바).
//  (a) 답사 지도에는 답사 필지 핀만, 홈 지도에는 답사 필지 핀이 없음  (b) 답사 목록엔 답사 필지만, 홈 목록엔 장소만
//  (c) 목록 줄 고르기 → 지도 panTo·선택 핀(접힌 읍면이면 펼침), 핀 클릭·Enter → 목록 줄 선택·스크롤
//  (d) 홈↔답사 전환 후 두 지도 중심·레벨, 고른 것, 목록 스크롤이 그대로  (e) 권한 없는 계정은 탭·답사 지도 없음(카카오 지도 하나뿐)
//  (f) 휴대폰 390×844: 지도 + 높이 조절 바 + 목록, 가로 넘침 없음, 누르는 칸 44px 이상 / 1280: 왼쪽 목록·오른쪽 지도
//  (g) 핀 색이 우선·결과에 따라 다르고 대비가 충분함, 범례  (h) 답사 탭에서 [CSV 가져오기]·[내보내기] 숨김(☰ 포함)·홈에선 보임, [계정 관리]는 홈으로
//  (i) 끌어다 놓기가 양방향으로 섞이지 않음  (j) Esc·안드로이드 [뒤로](back.js 그대로 실행)가 답사 탭에서 가려진 홈 포인트를 건드리지 않음
// 값은 모두 가짜다(실명·실제 주소 없음).
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT, URL_BASE, launch, prepare, reporter, sleep } from './lib.mjs';

const { check, finish } = reporter('ux-survey-map');
const b = await launch('ux-survey-map', { viewport: [390, 844, true] });
const ev = b.ev;

const SURVEYOR = 'survey@sistech.test';
const STAFF = 'staff@sistech.test';
const N = 25;
const places = Array.from({ length: 3 }, (_, i) => ({ name: `SW_0${i + 1}`, district: '태안', address: `가람면 하늘리 ${i + 1}`, lat: 37.2 + i * 0.01, lng: 126.7 + i * 0.01, mission: 'M_01 ~ _03' }));
const PRI = { 1: 'A', 2: 'B', 3: 'C', 0: null };
const hasResult = (n) => n % 5 === 0;
const survey = Array.from({ length: N }, (_, k) => {
  const n = k + 1;
  return {
    sigun: '서산시', eupmyeon: '가나면', seq: n, priority: PRI[n % 4], address: `가짜리 ${n}-${n}`, pnu: `44210250211000${String(n).padStart(2, '0')}${String(n).padStart(3, '0')}`,
    area: 100 + n, jimok: '전', uncult: null, team1: null, team2: null, other_crop: null, home: 'H01', home_km: 1, lat: 36.8 + n / 100, lng: 126.4 + n / 100, photo: null,
    result: hasResult(n) ? '마늘' : null,
  };
});
const COLOR = { A: '#d1343a', B: '#e8590c', C: '#3e63dd', none: '#1c1c1e', done: '#8b8d98' };
const expectedColor = (n) => (hasResult(n) ? COLOR.done : COLOR[PRI[n % 4] ?? 'none']);

const calls = (name) => ev(`__fake.calls.filter(c => c.name === ${JSON.stringify(name)}).map(c => c.params ?? null)`);
const smap = `window.__kakaoMaps.find((m) => m.container.id === 'survey-map')`;
const hmap = `window.__kakaoMaps.find((m) => m.container.id === 'map')`;
const mapInfo = (m) => ev(`(() => { const m = ${m}; return m ? { c: [m.center.lat, m.center.lng], level: m.level, bounds: m.__calls.filter((x) => x[0] === 'setBounds').length, pans: m.__calls.filter((x) => x[0] === 'panTo').length } : null; })()`);
const lastPan = (m) => ev(`(() => { const p = ${m}.__calls.filter((x) => x[0] === 'panTo').at(-1); return p ? [p[1], p[2]] : null; })()`);
const pins = (root) => ev(`[...document.querySelectorAll('${root} .pin')].map((p) => ({ id: p.dataset.id, label: p.getAttribute('aria-label'), sel: p.classList.contains('selected'), fill: p.querySelector('.pin-shape path')?.getAttribute('fill'), name: p.querySelector('.name-label')?.textContent }))`);
const row = (id) => `document.querySelector('#survey-list [data-id="${id}"]')`;
const rowState = (id) => ev(`(() => { const li = ${row(id)}; const panel = document.querySelector('#survey-panel'); return { sel: li.classList.contains('selected'), cur: li.querySelector('.survey-row-head').getAttribute('aria-current'), open: !li.closest('.survey-items').hidden, icons: li.querySelectorAll('.survey-route .route-app').length, top: Math.round(li.getBoundingClientRect().top - panel.getBoundingClientRect().top), focus: document.activeElement === li.querySelector('.survey-row-head') }; })()`);
// 줄 머리를 사람이 누르는 길로 누른다: 줄이 접힌 읍면 안에 있으면 먼저 읍면 머리를 눌러 펼친다.
const clickRowHead = (id) => ev(`(() => { const li = ${row(id)}; const ul = li.closest('.survey-items'); if (ul.hidden) ul.closest('.survey-group').querySelector('.group-head').click(); li.querySelector('.survey-row-head').click(); })()`);
const openSurvey = async () => {
  await ev(`document.querySelector('#tab-survey').click()`);
  await b.waitFor(`document.querySelectorAll('#survey-list .survey-row').length === ${N} && document.querySelectorAll('#survey-map .pin').length === ${N}`, 5000);
};
// 사진용: 가짜 카카오 SDK는 겹침을 모두 지도 가운데에 쌓으므로, 사진을 찍기 전에 가짜 투영으로 핀을 제 위치에 놓는다(점검 값에는 영향 없음).
const spreadPins = () => ev(`(() => { const m = ${smap}; const proj = m.getProjection(); const rows = __fake.survey();
  for (const pin of document.querySelectorAll('#survey-map .pin')) { const r = rows.find((x) => String(x.id) === pin.dataset.id); const pt = proj.containerPointFromCoords(new kakao.maps.LatLng(r.lat, r.lng)); const w = pin.closest('.fake-kakao-overlay'); w.style.left = pt.x + 'px'; w.style.top = pt.y + 'px'; w.style.transform = 'translate(-50%, -100%)'; }
  document.querySelector('#toast').textContent = ''; })()`);
const near = (a, c) => a && c && Math.abs(a[0] - c[0]) < 1e-6 && Math.abs(a[1] - c[1]) < 1e-6;
const lum = (hex) => {
  const f = (i) => { const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(0) + 0.7152 * f(1) + 0.0722 * f(2);
};
const contrast = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };

// ── (e) 권한 없는 계정 ──
await prepare(b, { places, email: STAFF, surveyUsers: [SURVEYOR], survey });
await sleep(300);
let v = { maps: await ev(`window.__kakaoMaps.length`), tabs: await ev(`document.querySelector('#tabs').hidden`), view: await ev(`document.querySelector('#survey-view').hidden`), pins: await ev(`document.querySelectorAll('#survey-map .pin').length`), home: await ev(`document.querySelectorAll('#map .pin').length`) };
check('(e) 권한 없는 계정: 탭 띠가 없고 답사 화면은 숨고 답사 핀이 없으며 카카오 지도 인스턴스는 홈 포인트 하나뿐', v.maps === 1 && v.tabs && v.view && v.pins === 0 && v.home === 3, v);
check('(e) 권한 없는 계정: 답사 지도 칸(#survey-map)이 한 번도 지도로 만들어지지 않음', (await ev(`document.querySelector('#survey-map').children.length`)) === 0 && !(await ev(`!!document.querySelector('#survey-locate-btn')`)));

// ── 답사 권한 계정 ──
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
check('(준비) 답사 탭을 열기 전에는 카카오 지도가 홈 포인트 하나뿐이고 list_survey도 부르지 않음', (await ev(`window.__kakaoMaps.length`)) === 1 && (await calls('list_survey')).length === 0);
await openSurvey();
check('답사 탭을 열면 카카오 지도가 하나 더 만들어짐(홈 지도는 그대로)', (await ev(`window.__kakaoMaps.length`)) === 2 && !!(await mapInfo(smap)) && !!(await mapInfo(hmap)));

// ── (a) 핀 ──
const sp = await pins('#survey-map');
const hp = await pins('#map');
check(`(a) 답사 지도에는 답사 필지 핀 ${N}개만(data-id가 답사 id 1~${N}, aria-label에 주소)`, sp.length === N && sp.every((p) => /^가나면 가짜리 \d+-\d+, 우선 /.test(p.label)) && [...sp.map((p) => Number(p.id))].sort((x, y) => x - y).join() === Array.from({ length: N }, (_, i) => i + 1).join(), sp.slice(0, 2));
check('(a) 홈 지도에는 장소 핀 3개만(SW_…)이고 답사 필지 핀이 없음', hp.length === 3 && hp.every((p) => /^SW_0\d, /.test(p.label)) && !hp.some((p) => /가짜리/.test(p.label)), hp);
check('(a) 두 지도는 서로 다른 지도 칸에 있음(홈 #map 안에 답사 핀 없음, 답사 #survey-map 안에 홈 핀 없음)', (await ev(`document.querySelectorAll('#map [aria-label*="가짜리"]').length === 0 && document.querySelectorAll('#survey-map [aria-label*="SW_0"]').length === 0`)));

// ── (b) 목록 ──
v = { survey: await ev(`document.querySelector('#survey-list').textContent`), home: await ev(`document.querySelector('#place-list').textContent`) };
check('(b) 답사 목록에는 답사 필지만(장소 이름 없음), 홈 목록에는 장소만(가짜리 없음)', /가짜리 1-1/.test(v.survey) && !/SW_0/.test(v.survey) && /태안/.test(v.home) && !/가짜리/.test(v.home), { survey: v.survey.slice(0, 60), home: v.home.slice(0, 60) });
check(`(b) 답사 목록은 ${N}줄, 홈 포인트의 장소 줄(단추)은 답사 줄을 하나도 안 가짐`, (await ev(`document.querySelectorAll('#survey-list .survey-row').length`)) === N && (await ev(`document.querySelectorAll('#place-list .survey-row').length`)) === 0);
const fit = await mapInfo(smap);
check('답사 지도는 처음 목록을 받은 뒤 모든 필지에 맞춰짐(setBounds 1번)', fit.bounds === 1, fit);

// ── (g) 핀 색·범례 ──
const byId = Object.fromEntries(sp.map((p) => [Number(p.id), p]));
const colorOk = Array.from({ length: N }, (_, i) => i + 1).every((n) => byId[n].fill === expectedColor(n));
check('(g) 핀 색: 결과가 없으면 우선 A·B·C·없음 색, 결과가 있으면 모두 회색', colorOk, sp.map((p) => [p.id, p.fill]));
const unfilled = ['A', 'B', 'C', 'none'].map((k) => COLOR[k]);
check('(g) 결과 없는 핀 4색과 회색은 서로 모두 다름', new Set([...unfilled, COLOR.done]).size === 5);
const lows = Object.entries(COLOR).filter(([, c]) => contrast(c, '#ffffff') < 3);
check('(g) 모든 핀 색이 핀의 흰 테두리와 3:1 이상 대비(비텍스트 대비)', lows.length === 0, Object.fromEntries(Object.entries(COLOR).map(([k, c]) => [k, contrast(c, '#ffffff').toFixed(2)])));
check('(g) 회색(결과 입력)은 남은 필지 색보다 채도가 낮음(남은 필지가 눈에 띔)', (() => { const sat = (h) => { const r = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return Math.max(...r) - Math.min(...r); }; return sat(COLOR.done) < 40 && [COLOR.A, COLOR.B, COLOR.C].every((c) => sat(c) > 120); })());
const legend = await ev(`(() => { const l = document.querySelector('#survey-legend'); return { text: l.textContent, swatches: [...l.querySelectorAll('.survey-swatch')].map((s) => s.style.background), h: Math.round(l.getBoundingClientRect().height), fs: parseFloat(getComputedStyle(l).fontSize) }; })()`);
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
check('(g) 범례(작게): 우선 A·B·C·없음·결과 입력됨, 색 표시가 핀 색과 같음', /우선 A.*우선 B.*우선 C.*우선 없음.*결과 입력됨/.test(legend.text) && legend.swatches.join('|') === [COLOR.A, COLOR.B, COLOR.C, COLOR.none, COLOR.done].map(rgb).join('|') && legend.fs <= 12, legend);
const p1 = byId[1];
check('핀 이름표는 답사순서 + 리 지번, aria-label은 주소·우선·결과(결과 없음)', p1.name === '1 가짜리 1-1' && p1.label === '가나면 가짜리 1-1, 우선 A, 결과 없음' && byId[5].label === '가나면 가짜리 5-5, 우선 A, 결과 마늘' && byId[4].label === '가나면 가짜리 4-4, 우선 없음, 결과 없음', [p1.name, p1.label, byId[5].label, byId[4].label]);

// 결과를 고르면 핀이 회색이 되고, 비우면 우선 색으로 돌아온다.
await ev(`(() => { const s = ${row(1)}.querySelector('select'); s.value = '양파'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await b.waitFor(`document.querySelector('#survey-map .pin[data-id="1"]').getAttribute('aria-label').includes('결과 양파')`, 2000);
let pin1 = (await pins('#survey-map')).find((p) => p.id === '1');
check('(g) 결과를 고르면 그 핀이 바로 회색이 되고 aria-label에 결과가 들어감', pin1.fill === COLOR.done && /결과 양파/.test(pin1.label), pin1);
await ev(`(() => { const s = ${row(1)}.querySelector('select'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await b.waitFor(`document.querySelector('#survey-map .pin[data-id="1"]').getAttribute('aria-label').includes('결과 없음')`, 2000);
pin1 = (await pins('#survey-map')).find((p) => p.id === '1');
check('(g) 결과를 비우면 우선 A 색으로 돌아옴', pin1.fill === COLOR.A, pin1);
await b.waitFor(`document.querySelector('#survey-list [data-id="1"] .survey-saved')`, 2000);

// 줌: 멀면 이름표가 숨고(답사 지도 칸만), 가까우면 보임
await ev(`${smap}.setLevel(9)`);
v = { survey: await ev(`document.querySelector('#survey-map').classList.contains('hide-names')`), home: await ev(`document.querySelector('#map').classList.contains('hide-names')`) };
check('멀리 보면 답사 지도의 이름표가 숨고(.hide-names) 홈 지도에는 영향이 없음', v.survey && !v.home, v);
await ev(`${smap}.setLevel(4)`);
check('가까이 오면 이름표가 다시 보임', !(await ev(`document.querySelector('#survey-map').classList.contains('hide-names')`)));

// ── (c) 목록 ↔ 지도 ──
const target = (n) => survey[n - 1];
await clickRowHead(7);
await sleep(100);
let st = await rowState(7);
let sel = (await pins('#survey-map')).filter((p) => p.sel).map((p) => p.id);
const pan7 = await lastPan(smap);
const level = await ev(`${smap}.level`);
check('(c) 읍면 머리를 눌러 펼친 뒤 목록 줄(7번)을 누르면 줄이 강조(.selected·aria-current)됨(길찾기 아이콘 4개는 늘 있음)', st.sel && st.cur === 'true' && st.open && st.icons === 4, st);
check('(c) 지도가 그 필지로 옮겨 가고(panTo) 4단계까지 다가가며, 그 핀만 선택 모양', near(pan7, [target(7).lat, target(7).lng]) && level === 4 && sel.join() === '7', { pan7, level, sel });
check('(c) 홈 지도는 움직이지 않음(홈 panTo 없음)', (await mapInfo(hmap)).pans === 0);
check('(c) 고른 줄이 목록 맨 위(패널 위 끝에서 8px 안팎)로 스크롤됨', Math.abs(st.top - 8) <= 2, st);

// 핀 클릭 → 목록
await ev(`document.querySelector('#survey-map .pin[data-id="15"]').click()`);
await sleep(100);
st = await rowState(15);
const st7 = await rowState(7);
sel = (await pins('#survey-map')).filter((p) => p.sel).map((p) => p.id);
check('(c) 핀(15번)을 누르면 그 줄이 선택·강조되고 목록이 그 줄로 스크롤됨(맨 위 8px 안팎), 주소·결과·메모가 보임', st.sel && st.open && Math.abs(st.top - 8) <= 2 && sel.join() === '15', { st, sel });
check('(c) 앞서 고른 7번 줄은 강조가 풀리고 펼친 읍면은 그대로', !st7.sel && st7.cur === 'false' && st7.open, st7);
v = await ev(`(() => { const li = ${row(15)}; const panel = document.querySelector('#survey-panel'); const pr = panel.getBoundingClientRect(); return [...li.querySelectorAll('.survey-address, .survey-priority, select, textarea, .survey-route .route-app')].map((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= pr.top && r.bottom <= pr.bottom + 1; }); })()`);
check('(c) 핀으로 고른 줄의 주소·우선·결과·메모·길찾기 단추가 모두 목록 창 안에 보임', v.length >= 7 && v.every(Boolean), v);
const pan15 = await lastPan(smap);
check('(c) 핀을 눌러 고를 때는 지도를 다시 옮기지 않음(마지막 panTo는 그대로 7번)', near(pan15, [target(7).lat, target(7).lng]), pan15);

// 키보드: 핀에서 Enter → 지도도 옮기고 초점을 목록 줄로
await ev(`document.querySelector('#survey-map .pin[data-id="3"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
await sleep(100);
st = await rowState(3);
check('(c) 핀에 초점을 두고 Enter: 그 줄 선택·지도 이동(panTo)·초점이 목록 줄 머리로', st.sel && st.focus && near(await lastPan(smap), [target(3).lat, target(3).lng]), { st, pan: await lastPan(smap) });
// 줄의 결과·메모 칸을 눌러도 다시 고르지 않음
const panBefore = (await mapInfo(smap)).pans;
await ev(`${row(9)}.querySelector('select').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
await ev(`${row(9)}.querySelector('textarea').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
check('(c) 줄의 결과·메모 칸을 눌러도 필지를 새로 고르지 않음(지도가 안 움직임)', (await mapInfo(smap)).pans === panBefore && !(await rowState(9)).sel);
// 다른 필지를 골라도 길찾기 아이콘은 모든 줄에 그대로(고르기로 펼치고 접는 길찾기는 없다)
await clickRowHead(12);
await sleep(80);
check('(c) 다른 필지(12번)를 골라도 9번 줄의 길찾기 아이콘 4개는 그대로', (await rowState(9)).icons === 4 && (await rowState(12)).icons === 4 && (await rowState(12)).sel && !(await rowState(15)).sel);

// ── (d) 홈 ↔ 답사 전환 ──
await ev(`document.querySelector('#tab-home').click()`);
await sleep(150);
await ev(`document.querySelector('#place-list .group-head').click()`);
await sleep(100);
await ev(`__e2e.row('SW_02').click()`);
await sleep(200);
await ev(`document.querySelector('.panel').scrollTop = 30`);
const snap = async () => ({
  home: await mapInfo(hmap), survey: await mapInfo(smap),
  homeSel: await ev(`document.querySelector('#detail-title')?.firstChild?.textContent ?? null`), homePins: (await pins('#map')).filter((p) => p.sel).map((p) => p.id).join(),
  homeScroll: await ev(`document.querySelector('.panel').scrollTop`), surveyScroll: await ev(`document.querySelector('#survey-panel').scrollTop`),
  surveySel: (await pins('#survey-map')).filter((p) => p.sel).map((p) => p.id).join(), surveyRows: await ev(`[...document.querySelectorAll('#survey-list .survey-row.selected')].map((e) => e.dataset.id).join()`),
  surveyRoute: await ev(`[...document.querySelectorAll('#survey-list .group-head')].map((e) => e.getAttribute('aria-expanded')).join()`),
});
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(150);
await ev(`document.querySelector('#survey-panel').scrollTop = 777`);
const s0 = await ev(`document.querySelector('#survey-panel').scrollTop`);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(150);
const before = await snap();
for (let i = 0; i < 2; i++) {
  await ev(`document.querySelector('#tab-survey').click()`);
  await sleep(150);
  await ev(`document.querySelector('#tab-home').click()`);
  await sleep(150);
}
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(150);
const mid = await snap();
await ev(`document.querySelector('#tab-home').click()`);
await sleep(150);
const after = await snap();
check('(d) 답사 목록이 충분히 길어 스크롤 위치(777)가 실제로 잡힘', s0 > 300, s0);
check('(d) 홈↔답사를 여러 번 오가도 홈 지도 중심·레벨·고른 장소(SW_02 핀·상세)·목록 스크롤이 그대로', JSON.stringify(after.home.c) === JSON.stringify(before.home.c) && after.home.level === before.home.level && after.homeSel === 'SW_02' && after.homeSel === before.homeSel && after.homePins === before.homePins && after.homeScroll === before.homeScroll && after.homeScroll > 0, { before: [before.home, before.homeSel, before.homeScroll], after: [after.home, after.homeSel, after.homeScroll] });
check('(d) 답사 지도 중심·레벨, 고른 필지(핀·줄)·읍면 펼침, 목록 스크롤도 그대로(다시 맞추거나 다시 옮기지 않음)', JSON.stringify(mid.survey.c) === JSON.stringify(before.survey.c) && mid.survey.level === before.survey.level && mid.survey.bounds === 1 && mid.survey.pans === before.survey.pans && mid.surveySel === before.surveySel && mid.surveyRows === before.surveyRows && mid.surveyRoute === before.surveyRoute && mid.surveyScroll === s0 && mid.surveySel === '12', { before: [before.survey, before.surveySel, before.surveyRoute], mid: [mid.survey, mid.surveySel, mid.surveyRoute, mid.surveyScroll] });
check('(d) 두 지도의 고르기가 서로 섞이지 않음(홈 선택 핀 1개 SW_02, 답사 선택 핀 12번)', before.homePins !== '' && mid.surveySel === '12' && !(await pins('#map')).some((p) => /가짜리/.test(p.label)));

// ── (h) 머리글 단추 ──
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(100);
const vis = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && !el.hidden && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().height > 0; })()`);
await ev(`document.querySelector('#menu-button').click()`);
v = { imp: await vis('#import-button'), exp: await vis('#export-button'), logout: await vis('#logout-button') };
check('(h) 답사 탭 ☰ 메뉴: [CSV 가져오기]·[내보내기]는 안 보이고 로그아웃은 보임', !v.imp && !v.exp && v.logout, v);
await ev(`document.querySelector('#menu-button').click()`);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await ev(`document.querySelector('#menu-button').click()`);
v = { imp: await vis('#import-button'), exp: await vis('#export-button') };
check('(h) 홈 포인트 탭 ☰ 메뉴: [CSV 가져오기]·[내보내기]가 보임', v.imp && v.exp, v);
await ev(`document.querySelector('#menu-button').click()`);

// ── (i) 끌어다 놓기 ──
const drop = (name, type = 'drop') => ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([1, 2, 3])], ${JSON.stringify(name)})); const e = new DragEvent(${JSON.stringify(type)}, { dataTransfer: dt, bubbles: true, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()`);
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(100);
await ev(`window.__confirms.length = 0`);
await drop('장소.csv');
await sleep(200);
v = { imports: (await calls('import_places')).length, panel: await ev(`document.querySelector('#import-panel').hidden`), toast: await ev(`document.querySelector('#toast').textContent`), tab: await ev(`document.querySelector('#tab-survey').getAttribute('aria-selected')`), surveyImports: (await calls('import_survey')).length };
check('(i) 답사 탭에 CSV를 놓으면 홈 포인트 가져오기로 가지 않음(import_places 0·가져오기 창 숨김·답사 탭 그대로), 안내만 뜸', v.imports === 0 && v.panel && /xlsx/.test(v.toast) && v.tab === 'true' && v.surveyImports === 0, v);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await drop('답사.xlsx');
await sleep(200);
v = { surveyImports: (await calls('import_survey')).length, panel: await ev(`document.querySelector('#import-panel').hidden`), toast: await ev(`document.querySelector('#toast').textContent`), tab: await ev(`document.querySelector('#tab-home').getAttribute('aria-selected')`), confirms: await ev(`window.__confirms.length`) };
check('(i) 홈 포인트 탭에 xlsx를 놓으면 답사 올리기로 가지 않음(import_survey 0·확인 창 없음), CSV가 아니라는 안내만 뜨고 홈 탭 그대로', v.surveyImports === 0 && v.panel && /CSV/.test(v.toast) && v.tab === 'true' && v.confirms === 0, v);

// ── (f) 휴대폰 390×844 ──
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(150);
await clickRowHead(4);
await sleep(150);
const geo = () => ev(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const V = r('#survey-view'), M = r('#survey-map-area'), H = r('#survey-sheet-handle'), P = r('#survey-panel'), HH = r('#sheet-handle');
  const view = document.querySelector('#survey-view');
  const small = [...view.querySelectorAll('button:not([hidden]), select, textarea')].filter((e) => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 44).map((e) => e.tagName + ':' + (e.textContent || e.getAttribute('aria-label')).slice(0, 14));
  const out = [...view.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().width > 0 && (e.getBoundingClientRect().right > innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5)).length;
  return { viewH: Math.round(V.height), viewTop: Math.round(V.top), mapTop: Math.round(M.top - V.top), mapH: Math.round(M.height), handleTop: Math.round(H.top - V.top), handleH: Math.round(H.height), homeHandleH: Math.round(HH.height), panelTop: Math.round(P.top - V.top), panelBottom: Math.round(P.bottom - V.top), mapW: Math.round(M.width), panelW: Math.round(P.width),
    role: document.querySelector('#survey-sheet-handle').getAttribute('role'), now: document.querySelector('#survey-sheet-handle').getAttribute('aria-valuenow'), small, out,
    overflowX: document.documentElement.scrollWidth > innerWidth || view.scrollWidth > view.clientWidth, ctlH: [...document.querySelectorAll('#survey-map-area .map-controls button')].map((e) => Math.round(e.getBoundingClientRect().height)) }; })()`);
v = await geo();
check('(f) 390×844: 지도 위·높이 조절 바(role=separator, 28px)·목록 아래, 지도 기본 42%, 목록은 바 바로 아래부터 화면 끝까지', v.role === 'separator' && v.mapTop === 0 && v.handleTop === v.mapH && v.handleH === 28 && v.homeHandleH === 28 && v.panelTop === v.mapH + 28 && v.panelBottom === v.viewH && Math.abs(v.mapH - Math.round(v.viewH * 0.42)) <= 1 && v.now === '42', v);
check('(f) 390: 가로 넘침 없음, 지도·목록은 화면 폭 전체', !v.overflowX && v.out === 0 && v.mapW === 390 && v.panelW === 390, v);
check('(f) 390: 목록·지도 버튼(배경 지도·필지·현위치·길찾기·결과·메모)은 모두 높이 44px 이상', v.small.length === 0 && v.ctlH.length >= 4 && v.ctlH.every((x) => x >= 44), { small: v.small, ctlH: v.ctlH });
check('(f) 390: 답사 지도에도 배경 지도·필지·현위치 버튼과 [지도 다시 불러오기] 안내 칸 id가 홈과 겹치지 않음(#survey-locate-btn)', (await ev(`document.querySelectorAll('#locate-btn').length === 1 && document.querySelectorAll('#survey-locate-btn').length === 1 && document.querySelectorAll('#survey-map-area [data-layer]').length === 3 && !!document.querySelector('#survey-map-area [data-overlay="cadastral"]')`)));
// 줄 머리는 보이는 높이를 내용대로 두고 누르는 영역만 44px 이상으로 넓힌다(누르는 영역을 위한 빈칸이 생기지 않게).
const headGeo = () => ev(`(() => { const li = ${row(4)}; const head = li.querySelector('.survey-row-head').getBoundingClientRect(); const addr = li.querySelector('.survey-address').getBoundingClientRect(); const meta = li.querySelector('.survey-meta').getBoundingClientRect();
  const heads = [...document.querySelectorAll('#survey-list .survey-row-head')].map((e) => e.getBoundingClientRect().height); return { head: Math.round(head.height), gap: Math.round(meta.top - addr.bottom), minHead: Math.min(...heads) }; })()`);
const hg = await headGeo();
check('(f) 390: 줄 머리의 누르는 영역은 44px 이상이고, 주소 글자 아래에서 "면적" 줄까지 간격은 12px 이하(빈칸 없음)', hg.minHead >= 44 && hg.gap <= 12 && hg.gap >= 0, hg);
await spreadPins();
await sleep(400); // 알림 칸이 투명해지는 전환(0.15초)이 끝난 뒤 찍는다
await b.shot('survey-map-390');
// 높이 조절: 키보드 ↓로 아래 창을 줄이면(지도 칸 커짐) 지도 높이가 늘고 답사 키로 기억, 홈 키는 그대로
const mapH0 = v.mapH;
const homeMapH0 = await ev(`Math.round(document.querySelector('#map-area').getBoundingClientRect().height)`);
await ev(`(() => { const h = document.querySelector('#survey-sheet-handle'); h.focus(); h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); })()`);
await sleep(100);
v = await geo();
const keys = await ev(`({ survey: localStorage.getItem('surveySheetMapRatio'), home: localStorage.getItem('sheetMapRatio') })`);
check('(f) 높이 조절 바(↓)로 지도 칸이 5%만큼 커지고(aria-valuenow 47) 답사 전용 키(surveySheetMapRatio)에 기억되며 홈 키는 그대로', v.mapH > mapH0 + 20 && v.now === '47' && v.panelTop === v.mapH + 28 && keys.survey === '0.4700' && keys.home === null, { mapH0, v: [v.mapH, v.now], keys });
check('(f) 높이를 바꿔도 홈 지도 칸 크기는 그대로(홈 .layout 규칙과 따로)', (await ev(`Math.round(document.querySelector('#map-area').getBoundingClientRect().height)`)) === homeMapH0, homeMapH0);
await ev(`(() => { const h = document.querySelector('#survey-sheet-handle'); h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);

// ── (f) 1280×820 ──
await b.setViewport(1280, 820, false);
await sleep(300);
const wide = await ev(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const V = r('#survey-view'), M = r('#survey-map-area'), P = r('#survey-panel'), H = r('#survey-sheet-handle'); const hm = r('#map-area'), hp = r('.panel');
  return { panelLeft: Math.round(P.left - V.left), panelW: Math.round(P.width), mapLeft: Math.round(M.left - V.left), mapW: Math.round(M.width), mapH: Math.round(M.height), viewH: Math.round(V.height), handleH: Math.round(H.height), homePanelW: Math.round(hp.width), homeMapLeft: Math.round(hm.left),
    overflowX: document.documentElement.scrollWidth > innerWidth, pinsVisible: [...document.querySelectorAll('#survey-map .pin')].length }; })()`);
check('(f) 1280×820: 왼쪽 목록(400px)·오른쪽 지도(홈 포인트와 같은 배치), 높이 조절 바 없음, 가로 넘침 없음', wide.panelLeft === 0 && wide.panelW === 400 && wide.mapLeft === 400 && wide.mapW === 1280 - 400 && wide.mapH === wide.viewH && wide.handleH === 0 && wide.homePanelW === 400 && wide.homeMapLeft === 400 && !wide.overflowX, wide);
v = await headGeo();
check('(f) 1280: 줄 머리 누르는 영역 44px 이상, 주소 아래 간격 12px 이하', v.minHead >= 44 && v.gap <= 12 && v.gap >= 0, v);
await clickRowHead(4);
await sleep(150);
await spreadPins();
await sleep(400); // 알림 칸이 투명해지는 전환(0.15초)이 끝난 뒤 찍는다
await b.shot('survey-map-1280');
await b.setViewport(390, 844, true);
await sleep(200);

// ── 가로 휴대폰 667×375 + 홈 [지도 접기]: 답사 손잡이는 영향을 받지 않음 ──
await b.setViewport(667, 375, true);
await sleep(300);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await ev(`document.querySelector('#map-toggle').click()`);
await sleep(200);
v = { collapsed: await ev(`document.querySelector('.app').classList.contains('map-collapsed')`), homeHandle: await ev(`getComputedStyle(document.querySelector('#sheet-handle')).display`) };
check('(준비) 667×375에서 홈 [지도 접기]를 누르면 홈 손잡이가 숨음(홈 동작 그대로)', v.collapsed && v.homeHandle === 'none', v);
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(200);
v = await ev(`(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const V = r('#survey-view'), M = r('#survey-map-area'), H = r('#survey-sheet-handle'), P = r('#survey-panel'); return { handleDisplay: getComputedStyle(document.querySelector('#survey-sheet-handle')).display, handleH: Math.round(H.height), mapH: Math.round(M.height), panelTop: Math.round(P.top - V.top), mapTop: Math.round(M.top - V.top), handleTop: Math.round(H.top - V.top), viewH: Math.round(V.height) }; })()`);
check('(f) 667×375 지도 접은 상태에서 답사 탭: 손잡이가 보이고(28px) 지도·손잡이·목록이 이어짐(빈 띠 없음)', v.handleDisplay !== 'none' && v.handleH === 28 && v.mapH > 60 && v.handleTop === v.mapH && v.panelTop === v.mapH + 28, v);
const mapHc = v.mapH;
await ev(`(() => { const h = document.querySelector('#survey-sheet-handle'); h.focus(); h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); })()`);
await sleep(100);
v = await ev(`({ mapH: Math.round(document.querySelector('#survey-map-area').getBoundingClientRect().height), now: document.querySelector('#survey-sheet-handle').getAttribute('aria-valuenow') })`);
check('(f) 667×375 지도 접은 상태에서도 답사 손잡이를 키보드(↑)로 조절할 수 있음(이 높이에서는 지도가 이미 최대라 ↑로 줄임)', v.mapH < mapHc, { mapHc, v });
await ev(`document.querySelector('#survey-sheet-handle').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
await ev(`document.querySelector('#tab-home').click()`);
await sleep(100);
await ev(`document.querySelector('#map-toggle').click()`);
await b.setViewport(390, 844, true);
await sleep(200);

// ── 로그아웃 → 다른 계정: 답사 지도의 현위치 표시와 앞 사람이 보던 위치가 남지 않음 ──
const SURVEYOR2 = 'survey2@sistech.test';
await b.send('Browser.grantPermissions', { origin: new URL(URL_BASE).origin, permissions: ['geolocation'] });
await b.send('Emulation.setGeolocationOverride', { latitude: 36.9, longitude: 126.5, accuracy: 60 });
await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR, SURVEYOR2], survey });
await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
await openSurvey();
await ev(`document.querySelector('#survey-locate-btn').click()`);
await b.waitFor(`document.querySelectorAll('#survey-map .my-location').length === 1`, 3000);
v = { dots: await ev(`document.querySelectorAll('#survey-map .my-location').length`), circles: await ev(`${smap}.__circles?.size ?? 0`), map: await mapInfo(smap) };
check('(준비) 답사 지도에서 [현위치]를 누르면 점과 정확도 원이 생기고 지도가 그 좌표로 이동', v.dots === 1 && v.circles === 1 && near(v.map.c, [36.9, 126.5]), v);
await ev(`document.querySelector('#logout-button').click()`);
await b.waitFor(`!document.querySelector('#login').hidden`, 4000);
v = { dots: await ev(`document.querySelectorAll('#survey-map .my-location').length`), circles: await ev(`${smap}.__circles?.size ?? 0`), map: await mapInfo(smap), pins: await ev(`document.querySelectorAll('#survey-map .pin').length`), homeCircles: await ev(`${hmap}.__circles?.size ?? 0`) };
check('로그아웃하면 답사 지도의 현위치 점·원이 지워지고 중심·레벨이 처음(36.4, 127.9 · 10단계)으로 돌아오며 핀도 없음', v.dots === 0 && v.circles === 0 && near(v.map.c, [36.4, 127.9]) && v.map.level === 10 && v.pins === 0, v);
await ev(`document.querySelector('#login-id').value = ${JSON.stringify(SURVEYOR2)}; document.querySelector('#login-password').value = 'test1234'; document.querySelector('#login-submit').click()`);
await b.waitFor(`!document.querySelector('.app').hidden && !document.querySelector('#tabs').hidden`, 5000);
check('(준비) 다른 답사 계정으로 로그인하면 답사 탭은 새 상태(홈 탭, 고른 필지 없음)', (await ev(`document.querySelector('#tab-home').getAttribute('aria-selected')`)) === 'true' && (await ev(`document.querySelectorAll('#survey-list .survey-row.selected').length`)) === 0);
await openSurvey();
v = { dots: await ev(`document.querySelectorAll('#survey-map .my-location').length`), circles: await ev(`${smap}.__circles?.size ?? 0`), scroll: await ev(`document.querySelector('#survey-panel').scrollTop`), fits: (await mapInfo(smap)).bounds };
check('다른 계정의 답사 탭: 현위치 점·원 없음, 목록 스크롤 0, 목록을 받은 뒤 모든 필지에 맞춰짐(앞 사람 위치가 아님)', v.dots === 0 && v.circles === 0 && v.scroll === 0 && v.fits >= 2, v);

// ── Esc / 안드로이드 [뒤로]: 답사 탭에서 가려진 홈 포인트 화면을 건드리지 않음 ──
// 홈 상세가 열린 채 답사 탭으로 가서 필지를 고른 뒤: Esc → 답사 고르기만 풀림, Esc → 홈 탭(홈 상세 그대로), 홈 탭 Esc → 홈 상세 닫힘(기존 동작).
const backJs = fs.readFileSync(path.join(PROJECT, 'android/app/src/main/assets/back.js'), 'utf-8');
const pressEsc = async () => {
  await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
};
const homeState = () => ev(`({ detail: !document.querySelector('#detail').hidden, title: document.querySelector('#detail-title')?.firstChild?.textContent ?? null, pins: [...document.querySelectorAll('#map .pin.selected')].map((p) => p.dataset.id).join(), scroll: document.querySelector('.panel').scrollTop })`);
const surveyState = () => ev(`({ tab: document.querySelector('#tab-survey').getAttribute('aria-selected'), rows: [...document.querySelectorAll('#survey-list .survey-row.selected')].map((e) => e.dataset.id).join(), pins: [...document.querySelectorAll('#survey-map .pin.selected')].map((p) => p.dataset.id).join(), opened: document.querySelectorAll('#survey-list .group-head[aria-expanded=true]').length, homeFocus: document.activeElement?.id })`);
const setup = async () => {
  await prepare(b, { places, email: SURVEYOR, surveyUsers: [SURVEYOR], survey });
  await b.waitFor(`!document.querySelector('#tabs').hidden`, 3000);
  await ev(`document.querySelector('#place-list .group-head').click()`);
  await sleep(100);
  await ev(`__e2e.row('SW_02').click()`);
  await sleep(200);
  await ev(`document.querySelector('.panel').scrollTop = 20`);
  await openSurvey();
  await clickRowHead(7);
  await sleep(150);
};
await setup();
const home0 = await homeState();
check('(준비) 홈에서 SW_02를 골라 상세가 열려 있고, 답사 탭에서 7번 필지를 골랐음', home0.detail && home0.title === 'SW_02' && home0.pins === '2' && (await surveyState()).rows === '7', [home0, await surveyState()]);
await pressEsc();
let sv = await surveyState();
let hs = await homeState();
check('답사 탭 Esc 1번: 답사 고르기만 풀림(줄·핀 선택, 고르면서 펼친 읍면은 그대로), 답사 탭 그대로, 홈 상세·고른 핀·스크롤은 그대로', sv.tab === 'true' && sv.rows === '' && sv.pins === '' && sv.opened === 1 && JSON.stringify(hs) === JSON.stringify(home0), { sv, hs, home0 });
await pressEsc();
sv = await surveyState();
hs = await homeState();
check('답사 탭 Esc 2번(고른 필지 없음): 홈 포인트 탭으로 돌아가고 초점이 홈 탭 단추로, 홈 상세는 열린 채 그대로', sv.tab === 'false' && sv.homeFocus === 'tab-home' && JSON.stringify(hs) === JSON.stringify(home0), { sv, hs });
await pressEsc();
hs = await homeState();
check('홈 탭에서 Esc: 홈 상세가 닫힘(기존 동작 그대로)', !hs.detail && hs.pins === '', hs);

// 입력 칸 안의 Esc는 무시
await setup();
await ev(`${row(7)}.querySelector('textarea').focus()`);
await pressEsc();
sv = await surveyState();
hs = await homeState();
check('답사 탭 메모 칸 안의 Esc는 무시됨(고르기·탭·홈 상세 그대로)', sv.tab === 'true' && sv.rows === '7' && hs.detail && hs.title === 'SW_02', { sv, hs });
await ev(`${row(7)}.querySelector('select').focus()`);
await pressEsc();
check('답사 탭 결과 선택 칸 안의 Esc도 무시됨', (await surveyState()).rows === '7' && (await surveyState()).tab === 'true');

// 안드로이드 [뒤로]: back.js를 페이지에서 그대로 실행
await setup();
const back = () => ev(backJs);
let r1 = await back();
await sleep(100);
sv = await surveyState();
hs = await homeState();
check('[뒤로] 1번(back.js): true, 답사 고르기만 풀리고 홈 상세는 그대로', r1 === true && sv.tab === 'true' && sv.rows === '' && JSON.stringify(hs) === JSON.stringify(home0), { r1, sv, hs });
const r2 = await back();
await sleep(100);
sv = await surveyState();
hs = await homeState();
check('[뒤로] 2번: true, 홈 포인트 탭으로 돌아가고 홈 상세는 그대로', r2 === true && sv.tab === 'false' && JSON.stringify(hs) === JSON.stringify(home0), { r2, sv, hs });
const r3 = await back();
await sleep(100);
hs = await homeState();
const r4 = await back();
check('[뒤로] 3번(홈 탭): true, 홈 상세가 닫힘 / 4번: 닫을 것이 없어 false(앱이 내려감)', r3 === true && !hs.detail && r4 === false, { r3, hs, r4 });
// 한계: 홈 상세가 닫힌 채 답사 탭에서 고른 필지가 있으면 back.js는 false를 돌려줘 앱이 내려간다(back.js가 #detail만 봄).
await ev(`document.querySelector('#tab-survey').click()`);
await sleep(100);
await clickRowHead(7);
await sleep(100);
check('(알려진 한계) 홈 상세가 닫힌 채 답사 탭의 [뒤로]: back.js는 false(APK의 back.js가 답사 탭을 모름)', (await back()) === false);

check('콘솔 오류·예외 0건', b.errors.length === 0, b.errors);
await finish(b);
