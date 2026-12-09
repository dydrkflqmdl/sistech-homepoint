import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { readXlsx, writeXlsx } from '../public/xlsx.js';
import { roundCoord } from '../public/coord.js';
import {
  SURVEY_HEADERS,
  SURVEY_RESULTS,
  SURVEY_SHEET,
  groupByEupmyeon,
  isSurveySheetName,
  readSurveySheets,
  sigunOf,
  surveyExportRows,
  surveyKey,
} from '../public/survey.js';

// ---------- 시험용 xlsx 만들기(진짜 파일처럼 deflate 압축) ----------

function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, text } of files) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(raw), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    parts.push(local, nameBytes, data);
    offset += 30 + nameBytes.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const col = (i) => String.fromCharCode(65 + i); // 시험 표는 26열 미만
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// shared=false: openpyxl 모양(inlineStr, t="n"). shared=true: 엑셀 저장 모양(sharedStrings). 하이퍼링크 칸은 시트 rels에 외부 링크로 둔다.
function buildXlsx(sheets, { shared = false } = {}) {
  const strings = [];
  const sst = (s) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const files = [];
  sheets.forEach((sheet, n) => {
    const links = [];
    const rows = sheet.rows.map((row, r) => {
      const cells = row.map((v, c) => {
        const ref = `${col(c)}${r + 1}`;
        if (v === null || v === undefined) return '';
        if (typeof v === 'number') return `<c r="${ref}"${shared ? '' : ' t="n"'}><v>${v}</v></c>`;
        const isLink = typeof v === 'object';
        const text = isLink ? v.text : v;
        if (isLink) links.push({ ref, url: v.link });
        return shared
          ? `<c r="${ref}" t="s"><v>${sst(text)}</v></c>`
          : `<c r="${ref}" t="inlineStr"><is><t>${esc(text)}</t></is></c>`;
      });
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    });
    const hyper = links.length ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : '';
    files.push({ name: `xl/worksheets/sheet${n + 1}.xml`, text: `<worksheet ${NS} xmlns:r="${REL}"><sheetData>${rows.join('')}</sheetData>${hyper}</worksheet>` });
    if (links.length) {
      files.push({
        name: `xl/worksheets/_rels/sheet${n + 1}.xml.rels`,
        text: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${links
          .map((l, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/hyperlink" Target="${esc(l.url)}" TargetMode="External"/>`)
          .join('')}</Relationships>`,
      });
    }
  });
  const rels = sheets.map((_, n) => `<Relationship Id="rId${n + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`);
  if (shared) rels.push(`<Relationship Id="rId99" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`);
  return makeZip([
    { name: '[Content_Types].xml', text: '<Types/>' },
    { name: '_rels/.rels', text: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', text: `<workbook ${NS} xmlns:r="${REL}"><sheets>${sheets.map((s, n) => `<sheet name="${esc(s.name)}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', text: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>` },
    ...(shared ? [{ name: 'xl/sharedStrings.xml', text: `<sst ${NS}>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>` }] : []),
    ...files,
  ]);
}

// ---------- 가짜 자료 ----------

// 원본 머리글 19개(시험에 따로 적어 두어, 모듈의 SURVEY_HEADERS가 바뀌면 알아차리게 한다)
const ORIGINAL_HEADERS = [
  '읍면', '답사순서', '우선', '주소(리 지번)', 'PNU', '면적㎡', '지목', '미경작 판정', '1팀 판독', '2팀 판독',
  '다른 팀 작물', '가까운 비행 홈(담당)', '홈 거리km', '위도', '경도', '카카오 길찾기', '답사 결과', '메모', '사진 위치',
];

const addressOf = (i) => `가가리 ${i + 1}-1`;
// 88행: 앞 50행은 서산(44210)의 가나면, 나머지는 태안(44825)의 다라읍. 10행째와 11행째는 PNU가 같고 면적·좌표가 다르다.
function parcelRow(i) {
  const pnu = i === 11 ? `44210${String(10_000_000_000_000 + 10 * 7).padStart(14, '0')}` : `${i < 50 ? '44210' : '44825'}${String(10_000_000_000_000 + i * 7).padStart(14, '0')}`;
  const lat = Number((36.5 + i * 0.001).toFixed(7));
  const lng = Number((126.4 + i * 0.0013).toFixed(7));
  const eup = i < 50 ? '가나면' : '다라읍';
  return [
    eup, (i % 50) + 1, i % 5 === 0 ? '우선' : null, addressOf(i), pnu, 1000 + i * 3.5, i % 2 ? '전' : '답', '미경작', '미경작', i % 3 ? '마늘' : null,
    i % 7 === 0 ? '양파' : null, `XX_${String((i % 9) + 1).padStart(2, '0')} (홍길동)`, 1.25 + i / 10, lat, lng,
    { text: '지도 열기', link: `https://map.kakao.com/link/to/${encodeURIComponent(addressOf(i).replace(/\s/g, ''))},${lat},${lng}` },
    null, null, i % 11 === 0 ? `IMG_${i}` : null,
  ];
}
const dataRows = Array.from({ length: 88 }, (_, i) => parcelRow(i));
// 11번째 행(인덱스 10)과 같은 PNU, 좌표·면적만 다르게
dataRows[11] = [...parcelRow(11)];
dataRows[11][4] = dataRows[10][4];

const summarySheet = { name: '요약', rows: [['구분', '필지 수'], ['가나면', 50], ['다라읍', 38], ['합계', 88]] };
const otherSheet = {
  name: '가나면 전체',
  rows: [ORIGINAL_HEADERS.slice(0, 16), ['가나면', 1, null, '다른시트 1-1', '4421099999999999999', 1, '답', '미경작', null, null, null, null, 1, 36.9, 126.9]],
};
const surveySheet = { name: '1차 답사', rows: [ORIGINAL_HEADERS, ...dataRows] };

const openpyxlFile = () => buildXlsx([summarySheet, surveySheet, otherSheet]);
const excelFile = () => buildXlsx([summarySheet, surveySheet, otherSheet], { shared: true });

const read = async (bytes) => readSurveySheets(await readXlsx(bytes));
// 한 칸만 바꾼 1차 답사 시트
const withSheet = (rows) => [{ name: '1차 답사', rows }];
const rowWith = (patch, i = 0) => {
  const r = [...parcelRow(i)];
  for (const [k, v] of Object.entries(patch)) r[ORIGINAL_HEADERS.indexOf(k)] = v;
  return r;
};

// ---------- 기본 상수·함수 ----------

test('상수: 시트 이름·머리글 19개(원본 순서)·결과 5개', () => {
  assert.equal(SURVEY_SHEET, '1차 답사');
  assert.deepEqual(SURVEY_HEADERS, ORIGINAL_HEADERS);
  assert.equal(SURVEY_HEADERS.length, 19);
  assert.deepEqual(SURVEY_RESULTS, ['마늘', '양파', '미경작', '기타 작물', '확인 불가']);
});

test('sigunOf: 앞 5자리로 시·군을 가린다', () => {
  assert.equal(sigunOf('4421025000100010000'), '서산시');
  assert.equal(sigunOf('4482525000100010000'), '태안군');
  assert.equal(sigunOf('4100010000000000000'), '');
  assert.equal(sigunOf(''), '');
  assert.equal(sigunOf(null), '');
  assert.equal(sigunOf(undefined), '');
});

test('surveyKey: PNU와 반올림한 좌표, 같은 PNU라도 좌표가 다르면 다른 키', () => {
  const a = { pnu: '4421025000100010000', lat: 36.123456789, lng: 126.5 };
  assert.equal(surveyKey(a), `4421025000100010000|${roundCoord(36.123456789)}|126.5`);
  assert.equal(surveyKey(a), surveyKey({ ...a, lat: 36.12345679 })); // 소수 7자리에서 같아짐
  assert.notEqual(surveyKey(a), surveyKey({ ...a, lng: 126.6 }));
});

// ---------- 읽기 ----------

test('openpyxl 모양 파일: 88행이 모두 읽히고 다른 시트는 섞이지 않는다', async () => {
  const { parcels, errors } = await read(openpyxlFile());
  assert.deepEqual(errors, []);
  assert.equal(parcels.length, 88);
  assert.deepEqual(parcels.map((p) => p.line), Array.from({ length: 88 }, (_, i) => i + 2));
  assert.ok(parcels.every((p) => !p.address.includes('다른시트')));
  assert.ok(!parcels.some((p) => p.pnu === '4421099999999999999'));
  assert.equal(new Set(parcels.map(surveyKey)).size, 88);
});

test('한 행의 19열이 계약의 키로 정확히 매핑된다(모든 칸이 다른 값인 행)', async () => {
  const full = ['가나면', 7, '우선', '가가리 9-9', '4421010000000000099', 1234.5, '전', '미경작', '마늘', '양파', '고추', 'XX_09 (홍길동)', 3.25, 36.1234567, 126.7654321, { text: '지도 열기', link: 'https://map.kakao.com/link/to/x,1,2' }, null, null, 'IMG_9'];
  const { parcels, errors } = await read(buildXlsx([{ name: '요약', rows: [['x']] }, { name: '1차 답사', rows: [ORIGINAL_HEADERS, full] }]));
  assert.deepEqual(errors, []);
  assert.deepEqual(parcels, [
    {
      line: 2, sigun: '서산시', eupmyeon: '가나면', seq: 7, priority: '우선', address: '가가리 9-9', pnu: '4421010000000000099', area: 1234.5, jimok: '전',
      uncult: '미경작', team1: '마늘', team2: '양파', other_crop: '고추', home: 'XX_09 (홍길동)', home_km: 3.25, lat: 36.1234567, lng: 126.7654321, photo: 'IMG_9',
    },
  ]);
  // 88행 파일의 한 행도 입력 칸과 같은 값
  const all = await read(openpyxlFile());
  const src = dataRows[3];
  const q = all.parcels[3];
  assert.deepEqual([q.eupmyeon, q.seq, q.priority, q.address, q.pnu, q.area, q.jimok, q.uncult, q.team1, q.team2, q.other_crop, q.home, q.home_km, q.lat, q.lng, q.photo], [...src.slice(0, 15), src[18]]);
});

test('PNU가 같고 좌표가 다른 두 필지는 따로 나온다', async () => {
  const { parcels, errors } = await read(openpyxlFile());
  assert.deepEqual(errors, []);
  const [a, b] = [parcels[10], parcels[11]];
  assert.equal(a.pnu, b.pnu);
  assert.notEqual(a.lat, b.lat);
  assert.notEqual(surveyKey(a), surveyKey(b));
  assert.notEqual(a.area, b.area);
});

test('엑셀 저장 모양(sharedStrings)도 같은 결과', async () => {
  const fromOpenpyxl = await read(openpyxlFile());
  const fromExcel = await read(excelFile());
  assert.deepEqual(fromExcel.errors, []);
  assert.deepEqual(fromExcel.parcels, fromOpenpyxl.parcels);
});

test('머리글은 이름으로 찾는다: 열 순서가 달라도, 공백이 달라도, 모르는 열이 있어도', async () => {
  const header = ['메모', ' 경도', '위 도', 'pnu', '주소', '답사 순서', '읍 면', '모르는열'];
  const rows = [header, ['적어 둔 메모', 126.5, 36.5, '4482525000100010000', '나나리 5', '3', '다라읍', 'x']];
  const { parcels, errors } = readSurveySheets(withSheet(rows));
  assert.deepEqual(errors, []);
  assert.deepEqual(parcels, [
    {
      line: 2, sigun: '태안군', eupmyeon: '다라읍', seq: 3, priority: null, address: '나나리 5', pnu: '4482525000100010000', area: null, jimok: null,
      uncult: null, team1: null, team2: null, other_crop: null, home: null, home_km: null, lat: 36.5, lng: 126.5, photo: null,
    },
  ]);
});

test('시트 이름의 공백 차이는 무시하고, 파일에 적힌 답사 결과·메모는 읽지 않는다', async () => {
  const row = rowWith({ '답사 결과': '마늘', 메모: '파일에 적힌 메모' });
  const { parcels, errors } = readSurveySheets([{ name: ' 1차답사 ', rows: [ORIGINAL_HEADERS, row] }]);
  assert.deepEqual(errors, []);
  assert.equal(parcels.length, 1);
  assert.ok(!('result' in parcels[0]) && !('memo' in parcels[0]));
});

test('문자열로 온 숫자·쉼표 숫자를 받고, 빈 숫자 칸은 null', () => {
  const row = rowWith({ 답사순서: '12', '면적㎡': '1,234.5', '홈 거리km': '', 위도: '36.5', 경도: ' 126.5 ' });
  const { parcels, errors } = readSurveySheets(withSheet([ORIGINAL_HEADERS, row]));
  assert.deepEqual(errors, []);
  assert.deepEqual([parcels[0].seq, parcels[0].area, parcels[0].home_km, parcels[0].lat, parcels[0].lng], [12, 1234.5, null, 36.5, 126.5]);
});

test('완전히 빈 행은 건너뛰고 그 뒤 행 번호는 그대로 유지한다', () => {
  const rows = [ORIGINAL_HEADERS, parcelRow(0), new Array(19).fill(null), parcelRow(1), [' ', null]];
  const { parcels, errors } = readSurveySheets(withSheet(rows));
  assert.deepEqual(errors, []);
  assert.deepEqual(parcels.map((p) => p.line), [2, 4]);
});

// ---------- 오류 ----------

test('"1차 답사" 시트가 없으면 시트 이름들을 알려 준다', () => {
  const { parcels, errors } = readSurveySheets([{ name: '요약', rows: [] }, { name: '가나면 전체', rows: [] }]);
  assert.deepEqual(parcels, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /'1차 답사' 시트를 찾을 수 없습니다/);
  assert.match(errors[0], /요약, 가나면 전체/);
});

test('필수 열이 없으면 없는 열 이름을 모두 알려 준다', () => {
  const headers = ORIGINAL_HEADERS.filter((h) => h !== 'PNU' && h !== '위도');
  const { parcels, errors } = readSurveySheets(withSheet([headers, []]));
  assert.deepEqual(parcels, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /필수 열이 없습니다: PNU, 위도/);
});

test('머리글만 있고 데이터가 없으면 안내한다', () => {
  const { parcels, errors } = readSurveySheets(withSheet([ORIGINAL_HEADERS]));
  assert.deepEqual(parcels, []);
  assert.match(errors[0], /데이터 행이 없습니다/);
});

test('좌표 오류(숫자 아님·빈 값·범위 밖)는 행 번호와 함께 알리고, 오류가 있으면 parcels는 비운다', () => {
  const rows = [
    ORIGINAL_HEADERS,
    parcelRow(0),
    rowWith({ 위도: '북위 36' }, 1),
    rowWith({ 경도: null }, 2),
    rowWith({ 위도: 126.5 }, 3), // 위도·경도 자리가 바뀜(위도 126.5는 가능하지만 아래는 범위 밖)
    rowWith({ 위도: 91 }, 4),
    rowWith({ 경도: -181 }, 5),
  ];
  const { parcels, errors } = readSurveySheets(withSheet(rows));
  assert.deepEqual(parcels, []);
  const byLine = (n) => errors.find((e) => e.startsWith(`${n}행:`));
  assert.match(byLine(3), /위도.*숫자가 아닙니다|위도.*숫자/);
  assert.match(byLine(4), /경도/);
  assert.match(byLine(6), /위도 범위/);
  assert.match(byLine(7), /경도 범위/);
  assert.equal(byLine(2), undefined);
});

test('파일 안 키 중복(같은 PNU·같은 좌표)은 두 행 번호와 함께 알린다', () => {
  const dup = rowWith({}, 1);
  dup[ORIGINAL_HEADERS.indexOf('PNU')] = parcelRow(0)[4];
  dup[ORIGINAL_HEADERS.indexOf('위도')] = parcelRow(0)[13] + 1e-9; // 소수 7자리에서 같아짐
  dup[ORIGINAL_HEADERS.indexOf('경도')] = parcelRow(0)[14];
  const { parcels, errors } = readSurveySheets(withSheet([ORIGINAL_HEADERS, parcelRow(0), parcelRow(2), dup]));
  assert.deepEqual(parcels, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^4행: 2행과 같은 필지입니다/);
});

test('PNU: 19자리가 아니면 오류, 숫자 칸으로 온 PNU는 값이 깨졌을 수 있어 오류', () => {
  const rows = [
    ORIGINAL_HEADERS,
    rowWith({ PNU: '44210250001' }, 0),
    rowWith({ PNU: 4421025000100010000 }, 1), // 엑셀이 숫자로 바꾼 경우: 이미 double이라 뒤 자리가 믿을 수 없다
    rowWith({ PNU: '4.4210E+18' }, 2),
    rowWith({ PNU: null }, 3),
  ];
  const { parcels, errors } = readSurveySheets(withSheet(rows));
  assert.deepEqual(parcels, []);
  assert.equal(errors.length, 4);
  assert.match(errors[0], /^2행: PNU는 숫자 19자리/);
  assert.match(errors[1], /^3행: PNU가 숫자 칸으로 저장/);
  assert.match(errors[2], /^4행: PNU는 숫자 19자리/);
  assert.match(errors[3], /^5행: PNU는 숫자 19자리.*빈 값/);
});

test('읍면·주소가 비면 오류, 답사순서가 정수가 아니어도 오류, 여러 오류는 한 행에서 모두 나온다', () => {
  const { errors } = readSurveySheets(withSheet([ORIGINAL_HEADERS, rowWith({ 읍면: ' ', '주소(리 지번)': null, 답사순서: 1.5 })]));
  assert.equal(errors.length, 3);
  assert.ok(errors.every((e) => e.startsWith('2행:')));
});

test('오류가 아주 많으면 앞의 20건만 적고 개수를 알린다', () => {
  const rows = [ORIGINAL_HEADERS, ...Array.from({ length: 30 }, (_, i) => rowWith({ 위도: 'x' }, i))];
  const { errors } = readSurveySheets(withSheet(rows));
  assert.equal(errors.length, 21);
  assert.match(errors[20], /10건/);
});

// ---------- 내려받기 ----------

const fromDb = (p, extra = {}) => ({ id: p.line, ...p, result: null, memo: null, result_by_name: null, result_at: null, ...extra });

test('내려받기 머리글은 원본 19열 순서와 정확히 같다', () => {
  const rows = surveyExportRows([]);
  assert.deepEqual(rows, [ORIGINAL_HEADERS]);
});

test('내려받기: 읍면 → 답사순서 순, P열 링크, Q·R열 결과·메모, 나머지 열은 원본 위치', async () => {
  const { parcels } = await read(openpyxlFile());
  const list = [
    fromDb(parcels[60], { result: '마늘', memo: '밭 가장자리' }),
    fromDb(parcels[2]),
    fromDb(parcels[55], { result: '확인 불가' }),
    fromDb(parcels[1]),
  ];
  const rows = surveyExportRows(list);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.slice(1).map((r) => [r[0], r[1]]), [['가나면', 2], ['가나면', 3], ['다라읍', 6], ['다라읍', 11]]);

  const p = parcels[60]; // 열 하나하나를 원본 위치와 비교
  const row = rows[4];
  assert.equal(row.length, 19);
  assert.deepEqual(row.slice(0, 15), [
    p.eupmyeon, p.seq, p.priority, p.address, p.pnu, p.area, p.jimok, p.uncult, p.team1, p.team2, p.other_crop, p.home, p.home_km, p.lat, p.lng,
  ]);
  assert.deepEqual(row[15], {
    text: '지도 열기',
    link: `https://map.kakao.com/link/to/${encodeURIComponent('가가리61-1')},${p.lat},${p.lng}`,
  });
  assert.deepEqual(row.slice(16), ['마늘', '밭 가장자리', p.photo]);
  assert.deepEqual(rows[1].slice(16, 18), ['', '']); // 결과·메모가 없으면 빈 문자열
});

test('내려받기 순서는 화면(groupByEupmyeon)과 같다: 시군 → 읍면 → 답사순서, 순서 없는 필지는 뒤', () => {
  // 읍면 이름만 보면 '가나면'(태안군)이 '라마면'(서산시)보다 앞이지만, 시군이 먼저다.
  const mk = (sigun, eupmyeon, seq, n) => ({ sigun, eupmyeon, seq, address: `가가리 ${n}`, pnu: `4421000000000000${String(n).padStart(3, '0')}`, lat: 36 + n / 100, lng: 126 });
  const list = [mk('태안군', '가나면', 1, 1), mk('', '다라읍', 1, 2), mk('서산시', '라마면', null, 3), mk('서산시', '라마면', 2, 4), mk('서산시', '라마면', 1, 5)];
  const rows = surveyExportRows(list).slice(1);
  assert.deepEqual(rows.map((r) => r[3]), ['가가리 5', '가가리 4', '가가리 3', '가가리 1', '가가리 2']);
  assert.deepEqual(groupByEupmyeon(list).flatMap((g) => g.parcels.map((p) => p.address)), rows.map((r) => r[3]));
});

test('내려받은 파일: 실제 xlsx로 쓰고 다시 읽으면 같은 값이고, 다시 올려도 같은 필지(결과·메모는 무시)', async () => {
  const { parcels } = await read(openpyxlFile());
  const list = parcels.map((p, i) => fromDb(p, i % 2 ? { result: '양파', memo: `메모 ${i}` } : {}));
  const rows = surveyExportRows(list);
  const back = await readXlsx(writeXlsx([{ name: SURVEY_SHEET, rows }]));
  assert.equal(back[0].name, SURVEY_SHEET);
  assert.equal(back[0].rows.length, 89);
  assert.deepEqual(back[0].rows[0], ORIGINAL_HEADERS);
  // Q·R열 값이 파일에 들어갔다
  const byKey = new Map(list.map((p) => [surveyKey(p), p]));
  const header = back[0].rows[0];
  for (const r of back[0].rows.slice(1)) {
    const src = byKey.get(surveyKey({ pnu: r[4], lat: r[13], lng: r[14] }));
    assert.ok(src);
    assert.equal(r[header.indexOf('답사 결과')], src.result ? src.result : null);
    assert.equal(r[header.indexOf('메모')], src.memo ? src.memo : null);
    assert.equal(r[15], '지도 열기');
  }
  // 올려도 같은 필지 88개(file 칸만 비교; 결과·메모는 읽지 않는다)
  const again = readSurveySheets(back);
  assert.deepEqual(again.errors, []);
  const norm = (ps) => ps.map(({ line: _line, ...rest }) => rest).sort((a, b) => (surveyKey(a) < surveyKey(b) ? -1 : 1));
  assert.deepEqual(norm(again.parcels), norm(parcels));
});

// ---------- 묶기 ----------

test('groupByEupmyeon: 시군(서산→태안) → 읍면 순, 묶음 안은 답사순서 순', async () => {
  const { parcels } = await read(openpyxlFile());
  const shuffled = [...parcels].reverse().map((p) => fromDb(p));
  const groups = groupByEupmyeon(shuffled);
  assert.deepEqual(groups.map((g) => [g.sigun, g.eupmyeon, g.parcels.length]), [['서산시', '가나면', 50], ['태안군', '다라읍', 38]]);
  for (const g of groups) assert.deepEqual(g.parcels.map((p) => p.seq), [...g.parcels.map((p) => p.seq)].sort((a, b) => a - b));
  assert.deepEqual(groupByEupmyeon([]), []);
});

test('groupByEupmyeon: sigun이 없으면 PNU로 가리고, 시군을 모르는 읍면은 맨 뒤', () => {
  const mk = (eupmyeon, pnu, seq) => ({ eupmyeon, pnu, seq });
  const groups = groupByEupmyeon([mk('마바면', '9999900000000000000', 1), mk('다라읍', '4482500000000000000', 2), mk('가나면', '4421000000000000000', null), mk('가나면', '4421000000000000001', 1)]);
  assert.deepEqual(groups.map((g) => [g.sigun, g.eupmyeon]), [['서산시', '가나면'], ['태안군', '다라읍'], ['', '마바면']]);
  assert.deepEqual(groups[0].parcels.map((p) => p.seq), [1, null]); // 순서 없는 필지는 뒤
});

// ---------- 시트 이름·못 찾은 선택 열 ----------

test('isSurveySheetName: readSurveySheets가 시트를 찾는 비교와 같다(공백·대소문자 차이 무시)', () => {
  assert.equal(isSurveySheetName('1차 답사'), true);
  assert.equal(isSurveySheetName(' 1차답사 '), true);
  assert.equal(isSurveySheetName('1차\u00A0답사'), true);
  assert.equal(isSurveySheetName('2차 답사'), false);
  assert.equal(isSurveySheetName('가나면 전체'), false);
  assert.equal(isSurveySheetName(undefined), false);
});

test('sheetFilter로 "1차 답사"만 읽어도 readSurveySheets 결과가 같다', async () => {
  const bytes = openpyxlFile();
  const filtered = await readXlsx(bytes, { sheetFilter: isSurveySheetName });
  assert.deepEqual(filtered.map((s) => s.name), ['1차 답사']);
  assert.deepEqual(readSurveySheets(filtered), await read(bytes));
});

test('missing: 머리글이 있는 파일은 빈 배열', async () => {
  const { missing, errors } = await read(openpyxlFile());
  assert.deepEqual(errors, []);
  assert.deepEqual(missing, []);
});

test('missing: 못 찾은 선택 열의 원본 머리글을 SURVEY_HEADERS 순서로 알린다(길찾기·결과·메모는 넣지 않는다)', () => {
  const drop = new Set(['사진 위치', '우선', '홈 거리km', '카카오 길찾기', '답사 결과', '메모']);
  const keep = ORIGINAL_HEADERS.map((h, i) => [h, i]).filter(([h]) => !drop.has(h));
  const row = parcelRow(0);
  const { parcels, errors, missing } = readSurveySheets(withSheet([keep.map(([h]) => h), keep.map(([, i]) => row[i])]));
  assert.deepEqual(errors, []);
  assert.deepEqual(missing, ['우선', '홈 거리km', '사진 위치']);
  assert.deepEqual([parcels[0].priority, parcels[0].home_km, parcels[0].photo], [null, null, null]); // 못 찾은 열은 null로 올라간다
});

test('missing: 필수 열이 없으면 지금처럼 errors로 거절하고, 시트가 없어도 missing은 빈 배열', () => {
  const noPnu = readSurveySheets(withSheet([ORIGINAL_HEADERS.filter((h) => h !== 'PNU' && h !== '지목'), []]));
  assert.deepEqual(noPnu.parcels, []);
  assert.match(noPnu.errors[0], /필수 열이 없습니다: PNU/);
  assert.deepEqual(noPnu.missing, []);
  assert.deepEqual(readSurveySheets([]).missing, []);
});

test('missing: 별칭 머리글(주소·면적·홈 거리)은 찾은 것으로 본다', () => {
  const rows = [['읍면', '답사순서', '주소', 'PNU', '면적', '홈거리', '위도', '경도'], ['가나면', 1, '가가리 1', '4421000000000000001', 10, 2, 36.5, 126.5]];
  const { errors, missing } = readSurveySheets(withSheet(rows));
  assert.deepEqual(errors, []);
  assert.deepEqual(missing, ['우선', '지목', '미경작 판정', '1팀 판독', '2팀 판독', '다른 팀 작물', '가까운 비행 홈(담당)', '사진 위치']);
});
