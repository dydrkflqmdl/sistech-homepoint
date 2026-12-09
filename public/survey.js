// 답사 탭: "1차 답사" 시트(엑셀) ↔ 필지 목록 변환. 화면·DB를 모르는 순수 함수라 test/survey.test.js가 확인한다.
import { roundCoord } from './coord.js';
import { clip } from './csv.js';
import { kakaoMapRouteUrl } from './directions.js';

export const SURVEY_SHEET = '1차 답사';

// 원본 19열. 순서가 곧 내려받기 열 순서다.
export const SURVEY_HEADERS = [
  '읍면', '답사순서', '우선', '주소(리 지번)', 'PNU', '면적㎡', '지목', '미경작 판정', '1팀 판독', '2팀 판독',
  '다른 팀 작물', '가까운 비행 홈(담당)', '홈 거리km', '위도', '경도', '카카오 길찾기', '답사 결과', '메모', '사진 위치',
];
export const SURVEY_RESULTS = ['마늘', '양파', '미경작', '기타 작물', '확인 불가'];

// 머리글 열 → 필드. 이름은 공백을 모두 지운 뒤 비교하고, 짧은 별칭도 받는다. Q·R열(결과·메모)은 읽지 않는다(결과는 앱에서만 적는다).
const COLUMNS = [
  { at: 0, field: 'eupmyeon', names: ['읍면'], required: true },
  { at: 1, field: 'seq', names: ['답사순서'], required: true },
  { at: 2, field: 'priority', names: ['우선'] },
  { at: 3, field: 'address', names: ['주소(리지번)', '주소'], required: true },
  { at: 4, field: 'pnu', names: ['pnu'], required: true },
  { at: 5, field: 'area', names: ['면적㎡', '면적'] },
  { at: 6, field: 'jimok', names: ['지목'] },
  { at: 7, field: 'uncult', names: ['미경작판정'] },
  { at: 8, field: 'team1', names: ['1팀판독'] },
  { at: 9, field: 'team2', names: ['2팀판독'] },
  { at: 10, field: 'other_crop', names: ['다른팀작물'] },
  { at: 11, field: 'home', names: ['가까운비행홈(담당)', '가까운비행홈'] },
  { at: 12, field: 'home_km', names: ['홈거리km', '홈거리'] },
  { at: 13, field: 'lat', names: ['위도'], required: true },
  { at: 14, field: 'lng', names: ['경도'], required: true },
  { at: 18, field: 'photo', names: ['사진위치'] },
];
const LABELS = { eupmyeon: '읍면', seq: '답사순서', address: '주소(리 지번)', pnu: 'PNU', lat: '위도', lng: '경도' };

const squash = (s) => String(s ?? '').normalize('NFC').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
const MAX_ERRORS = 20;

const SIGUN = { 44210: '서산시', 44825: '태안군' };
export const sigunOf = (pnu) => SIGUN[String(pnu ?? '').slice(0, 5)] ?? '';

// 같은 PNU라도 좌표가 다르면 다른 필지다.
export const surveyKey = (p) => `${p.pnu}|${roundCoord(p.lat)}|${roundCoord(p.lng)}`;

const isBlank = (v) => v === null || v === undefined || String(v).trim() === '';
const text = (v) => (isBlank(v) ? null : String(v).trim());

// 숫자 칸: 빈 값은 null, 숫자로 읽을 수 없으면 undefined(오류). 엑셀이 문자열로 저장한 "1,234.5"도 받는다.
function numberOf(v) {
  if (isBlank(v)) return null;
  const n = typeof v === 'number' ? v : /^[-+]?(\d[\d,]*\.?\d*|\.\d+)$/.test(String(v).trim()) ? Number(String(v).trim().replaceAll(',', '')) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

// readXlsx의 sheetFilter로도 쓰는 시트 이름 비교(공백 차이 무시).
export const isSurveySheetName = (name) => squash(name) === squash(SURVEY_SHEET);

// 시트 목록에서 "1차 답사"를 찾아 필지 행으로 바꾼다. errors가 하나라도 있으면 parcels는 비운다:
// import는 파일에 없는 필지를 목록에서 빼므로, 일부만 읽은 결과를 넘기면 나머지가 지워진 것처럼 된다.
// missing: 파일에 머리글이 없어 읽지 못한 선택 열의 원본 머리글(SURVEY_HEADERS 순서). 그 열은 모든 필지에서 null로 올라가
// 서버의 기존 값을 덮으므로 올리기 전에 사용자에게 알려야 한다. 카카오 길찾기·답사 결과·메모는 원래 읽지 않으니 넣지 않는다.
export function readSurveySheets(sheets) {
  const sheet = sheets.find((s) => isSurveySheetName(s.name));
  if (!sheet) {
    return { parcels: [], missing: [], errors: [`'${SURVEY_SHEET}' 시트를 찾을 수 없습니다. 이 파일의 시트: ${clip(sheets.map((s) => s.name).join(', '), 100) || '(없음)'}`] };
  }
  const headerAt = sheet.rows.findIndex((r) => r.some((c) => !isBlank(c)));
  const columns = {};
  if (headerAt >= 0) {
    sheet.rows[headerAt].forEach((cell, i) => {
      const n = squash(cell);
      const col = COLUMNS.find((c) => c.names.includes(n));
      if (col && columns[col.field] === undefined) columns[col.field] = i;
    });
  }
  const missingRequired = COLUMNS.filter((c) => c.required && columns[c.field] === undefined).map((c) => LABELS[c.field]);
  if (missingRequired.length) {
    return { parcels: [], missing: [], errors: [`'${SURVEY_SHEET}' 시트에 필수 열이 없습니다: ${missingRequired.join(', ')}. 1행이 머리글이어야 합니다.`] };
  }

  const parcels = [];
  const errors = [];
  const seen = new Map();
  let errorCount = 0;
  const fail = (line, msg) => {
    errorCount++;
    if (errors.length < MAX_ERRORS) errors.push(`${line}행: ${msg}`);
  };

  for (let i = headerAt + 1; i < sheet.rows.length; i++) {
    const cells = sheet.rows[i];
    if (cells.every(isBlank)) continue;
    const line = i + 1;
    const get = (field) => (columns[field] === undefined ? null : (cells[columns[field]] ?? null));
    const p = { line };
    let ok = true;
    const bad = (msg) => {
      fail(line, msg);
      ok = false;
    };

    for (const field of ['eupmyeon', 'address']) {
      p[field] = text(get(field));
      if (p[field] === null) bad(`${LABELS[field]}이(가) 비어 있습니다.`);
    }
    const rawPnu = get('pnu');
    if (typeof rawPnu === 'number') {
      // 19자리 숫자는 엑셀 숫자 칸(double, 15자리 정밀도)에 담기면 뒤 자리가 이미 깨져 있어 복구할 수 없다.
      bad('PNU가 숫자 칸으로 저장되어 뒤 자리가 깨졌을 수 있습니다. PNU 열을 텍스트 서식으로 바꿔 19자리를 다시 입력해 주세요.');
    } else if (!/^\d{19}$/.test(text(rawPnu) ?? '')) {
      bad(`PNU는 숫자 19자리여야 합니다(현재: ${clip(String(rawPnu ?? '').trim(), 30) || '빈 값'}).`);
    } else p.pnu = text(rawPnu);
    p.sigun = sigunOf(p.pnu);

    p.seq = numberOf(get('seq'));
    if (p.seq === undefined || (p.seq !== null && !Number.isInteger(p.seq))) bad(`답사순서가 정수가 아닙니다(현재: ${clip(String(get('seq')), 30)}).`);
    for (const [field, label] of [['area', '면적㎡'], ['home_km', '홈 거리km']]) {
      p[field] = numberOf(get(field));
      if (p[field] === undefined) bad(`${label}이(가) 숫자가 아닙니다(현재: ${clip(String(get(field)), 30)}).`);
    }
    for (const [field, label, limit] of [['lat', '위도', 90], ['lng', '경도', 180]]) {
      p[field] = numberOf(get(field));
      if (p[field] === null || p[field] === undefined) bad(`${label}가 비었거나 숫자가 아닙니다(현재: ${clip(String(get(field) ?? '빈 값'), 30)}).`);
      else if (Math.abs(p[field]) > limit) bad(`${label} 범위를 벗어났습니다(${p[field]}).`);
    }
    for (const field of ['priority', 'jimok', 'uncult', 'team1', 'team2', 'other_crop', 'home', 'photo']) p[field] = text(get(field));

    if (!ok) continue;
    const key = surveyKey(p);
    if (seen.has(key)) {
      fail(line, `${seen.get(key)}행과 같은 필지입니다(PNU ${p.pnu}, 위도 ${p.lat}, 경도 ${p.lng}).`);
      continue;
    }
    seen.set(key, line);
    parcels.push(p);
  }

  if (errorCount > errors.length) errors.push(`그 밖에 ${errorCount - errors.length}건의 오류가 더 있습니다.`);
  if (!errorCount && parcels.length === 0) errors.push(`'${SURVEY_SHEET}' 시트에 데이터 행이 없습니다.`);
  const missing = COLUMNS.filter((c) => !c.required && columns[c.field] === undefined).map((c) => SURVEY_HEADERS[c.at]);
  return { parcels: errors.length ? [] : parcels, errors, missing };
}

// 화면과 내려받기가 같이 쓰는 순서: 시군(서산시 → 태안군 → 그 밖) → 읍면(문자 코드순이라 환경에 따라 달라지지 않는다) → 답사순서(없으면 맨 뒤).
const sigunOfParcel = (p) => p.sigun ?? sigunOf(p.pnu);
const sigunRank = (s) => (s === '서산시' ? 0 : s === '태안군' ? 1 : 2);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compareParcels = (a, b) =>
  sigunRank(sigunOfParcel(a)) - sigunRank(sigunOfParcel(b)) || cmp(a.eupmyeon ?? '', b.eupmyeon ?? '') || cmp(a.seq ?? Infinity, b.seq ?? Infinity);

// 내려받기용 행: 원본 19열 그대로. 길찾기 링크는 칸 글자 "지도 열기", 결과·메모는 앱에서 적은 값.
export function surveyExportRows(parcels) {
  const rows = [...parcels].sort(compareParcels).map((p) => [
    p.eupmyeon, p.seq, p.priority, p.address, p.pnu, p.area, p.jimok, p.uncult, p.team1, p.team2, p.other_crop, p.home, p.home_km, p.lat, p.lng,
    { text: '지도 열기', link: kakaoMapRouteUrl({ name: String(p.address ?? '').replace(/\s+/g, ''), lat: p.lat, lng: p.lng }) },
    p.result ?? '', p.memo ?? '', p.photo ?? null,
  ]);
  return [SURVEY_HEADERS, ...rows];
}

// 시군 → 읍면 순의 묶음. 묶음 안은 답사순서 순(surveyExportRows와 같은 순서).
export function groupByEupmyeon(parcels) {
  const groups = new Map();
  for (const p of [...parcels].sort(compareParcels)) {
    const sigun = sigunOfParcel(p);
    const key = `${sigun}|${p.eupmyeon}`;
    if (!groups.has(key)) groups.set(key, { sigun, eupmyeon: p.eupmyeon, parcels: [] });
    groups.get(key).parcels.push(p);
  }
  return [...groups.values()];
}
