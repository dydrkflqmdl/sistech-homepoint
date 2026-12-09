import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { readXlsx, writeXlsx, XlsxError } from '../public/xlsx.js';

// 시험용 zip 만들기. writeXlsx와 따로 만들어야 읽기 쪽을 독립적으로 확인할 수 있다. method 8이면 진짜 파일처럼 deflate로 압축한다.
function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, text, method = 8 } of files) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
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

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RNS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const sheetXml = (rows) => `<?xml version="1.0"?><worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`;
const rootRels = `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

// openpyxl 모양: 문자열은 inlineStr, 숫자는 t="n", 시트 파일은 xl/worksheets/sheetN.xml, 관계 Target은 "/xl/..." 절대 경로.
const openpyxlLike = () =>
  makeZip([
    { name: '[Content_Types].xml', text: '<Types/>' },
    { name: '_rels/.rels', text: rootRels },
    {
      name: 'xl/workbook.xml',
      text: `<workbook ${NS} ${RNS}><sheets><sheet name="요약" sheetId="1" state="visible" r:id="rId1"/><sheet name="1차 답사" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: `<Relationships xmlns="${REL_NS}"><Relationship Type="x/worksheet" Target="/xl/worksheets/sheet1.xml" Id="rId1"/><Relationship Type="x/worksheet" Target="/xl/worksheets/sheet2.xml" Id="rId2"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', text: sheetXml('<row r="1"><c r="A1" t="inlineStr"><is><t>합계</t></is></c><c r="B1" t="n"><v>88</v></c></row>') },
    {
      name: 'xl/worksheets/sheet2.xml',
      text: sheetXml(
        '<row r="1"><c r="A1" t="inlineStr"><is><t>읍면</t></is></c><c r="B1" t="inlineStr"><is><t>PNU</t></is></c><c r="C1" t="inlineStr"><is><t>위도</t></is></c></row>' +
          // 3행은 비었고(2행만 있고 4행으로 건너뜀), B4는 빠진 칸
          '<row r="2"><c r="A2" t="inlineStr"><is><t xml:space="preserve"> 가나면 </t></is></c><c r="B2" t="inlineStr"><is><t>4421025000100010000</t></is></c><c r="C2" t="n"><v>36.5123456</v></c></row>' +
          '<row r="4"><c r="A4" t="inlineStr"><is><t>다라읍</t></is></c><c r="C4"><v>-1.5e-3</v></c></row>',
      ),
    },
  ]);

test('openpyxl 모양(inlineStr, 절대 경로 관계)을 시트 순서대로 읽고 빈 칸·빈 행은 null로 채운다', async () => {
  const sheets = await readXlsx(openpyxlLike());
  assert.deepEqual(sheets, [
    { name: '요약', rows: [['합계', 88]] },
    {
      name: '1차 답사',
      rows: [
        ['읍면', 'PNU', '위도'],
        [' 가나면 ', '4421025000100010000', 36.5123456],
        [null, null, null],
        ['다라읍', null, -0.0015],
      ],
    },
  ]);
});

test('ArrayBuffer로 줘도 읽는다', async () => {
  const u8 = openpyxlLike();
  const sheets = await readXlsx(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
  assert.equal(sheets.length, 2);
});

// 엑셀에서 저장한 모양: sharedStrings, 상대 경로, 리치 텍스트, 후리가나, t="str"·"b"·"e", 접두사가 붙은 XML, 압축 안 한(stored) 항목
const excelLike = () =>
  makeZip([
    { name: '[Content_Types].xml', text: '<Types/>', method: 0 },
    { name: '_rels/.rels', text: rootRels },
    {
      name: 'xl/workbook.xml',
      text: `<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="R&amp;D &quot;일&quot;" sheetId="3" r:id="rId7"/></x:sheets></x:workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId7" Type="x/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId8" Type="x/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      method: 0,
      text:
        `<sst ${NS} count="5" uniqueCount="5">` +
        '<si><t>읍면</t></si>' +
        '<si><r><rPr><b/></rPr><t>가가</t></r><r><t xml:space="preserve"> 리 1-1</t></r><rPh sb="0" eb="1"><t>무시</t></rPh></si>' +
        '<si><t>&#49436;&#xC0B0; &amp; &lt;태안&gt;</t></si>' +
        '<si><t/></si>' +
        '<si><t>줄_x000D_바꿈 _x005F_x0041_</t></si>' +
        '</sst>',
    },
    {
      name: 'xl/worksheets/sheet3.xml',
      text: sheetXml(
        '<row r="1" spans="1:6"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>' +
          '<row r="2"><c r="A2" s="2"/><c r="B2" t="str"><f>A1&amp;"x"</f><v>읍면x</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="e"><v>#DIV/0!</v></c><c r="F2"><v>1E+3</v></c></row>',
      ),
    },
  ]);

test('엑셀 모양(sharedStrings·리치 텍스트·엔티티·t=str/b/e)을 읽는다', async () => {
  const [sheet] = await readXlsx(excelLike());
  assert.equal(sheet.name, 'R&D "일"');
  assert.deepEqual(sheet.rows, [
    ['읍면', '가가 리 1-1', '서산 & <태안>', null, '줄\r바꿈 _x0041_', null],
    [null, '읍면x', 1, null, null, 1000],
  ]);
});

test('writeXlsx → readXlsx 왕복에서 값이 그대로 돌아온다', async () => {
  const rows = [
    ['읍면', '위도', '메모'],
    ['가나면', 36.5, '줄1\n줄2 & <b> "따옴표" _x0041_'],
    [null, 0, ''],
    ['4421025000100010000', -12.000001, '😀 이모지'],
    ['\u0001제어', 1e21, null],
  ];
  const [a, b] = await readXlsx(writeXlsx([{ name: '표', rows }, { name: '둘째', rows: [['x']] }]));
  assert.equal(a.name, '표');
  assert.deepEqual(a.rows, [
    ['읍면', '위도', '메모'],
    ['가나면', 36.5, '줄1\n줄2 & <b> "따옴표" _x0041_'],
    [null, 0, null],
    ['4421025000100010000', -12.000001, '😀 이모지'],
    ['\u0001제어', 1e21, null],
  ]);
  assert.deepEqual(b, { name: '둘째', rows: [['x']] });
});

test('하이퍼링크 칸은 글자는 읽히고 링크는 시트 rels에 외부 하이퍼링크로 들어간다', async () => {
  const url = 'https://map.kakao.com/link/to/가가리1-1,36.5,126.5?a=1&b=2';
  const bytes = writeXlsx([{ name: '표', rows: [['링크'], [{ text: '지도 열기', link: url }]] }]);
  const [sheet] = await readXlsx(bytes);
  assert.deepEqual(sheet.rows, [['링크'], ['지도 열기']]);
  const dump = Buffer.from(bytes).toString('latin1');
  assert.match(dump, /xl\/worksheets\/_rels\/sheet1\.xml\.rels/);
  // stored라 XML 원문이 그대로 들어 있다
  const text = Buffer.from(bytes).toString('utf8');
  assert.match(text, /<hyperlink ref="A2" r:id="rId1"\/>/);
  assert.match(text, /Target="https:\/\/map\.kakao\.com\/link\/to\/가가리1-1,36\.5,126\.5\?a=1&amp;b=2" TargetMode="External"/);
});

test('하이퍼링크 주소·시트 이름 속성에는 _xHHHH_ 이스케이프를 쓰지 않는다(셀 글자만 쓴다)', () => {
  const url = 'https://example.com/a_x0041_b?p=1&q="2"<3>\u0001';
  const text = Buffer.from(writeXlsx([{ name: 'a_x0041_', rows: [[{ text: 'g_x0041_', link: url }]] }])).toString('utf8');
  assert.ok(text.includes('Target="https://example.com/a_x0041_b?p=1&amp;q=&quot;2&quot;&lt;3&gt;" TargetMode="External"'));
  assert.ok(text.includes('<sheet name="a_x0041_"'));
  assert.ok(text.includes('<t xml:space="preserve">g_x005F_x0041_</t>')); // 셀 글자는 그대로 이스케이프
});

test('머리글 행은 굵게, 파일 구성이 엑셀이 요구하는 항목을 갖춘다', () => {
  const text = Buffer.from(writeXlsx([{ name: '표', rows: [['머리'], ['값']] }])).toString('utf8');
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) {
    assert.ok(text.includes(part), part);
  }
  assert.match(text, /<c r="A1" s="1" t="inlineStr">/); // 머리글
  assert.match(text, /<c r="A2" t="inlineStr">/); // 본문은 서식 없음
  assert.match(text, /<cellXfs count="3">/);
});

test('시트 이름: 31자 이하, 금지 문자 제거, 빈 이름·대소문자만 다른 중복 처리', async () => {
  const sheets = await readXlsx(
    writeXlsx([
      { name: 'a/b\\c:d*e?f[g]h', rows: [] },
      { name: '가'.repeat(40), rows: [] },
      { name: '', rows: [] },
      { name: 'Data', rows: [] },
      { name: 'DATA', rows: [] },
      { name: "'따옴표'", rows: [] },
    ]),
  );
  assert.deepEqual(
    sheets.map((s) => s.name),
    ['a b c d e f g h', '가'.repeat(31), 'Sheet3', 'Data', 'DATA (2)', '따옴표'],
  );
});

test('빈 시트 배열은 거절한다', () => {
  assert.throws(() => writeXlsx([]), XlsxError);
});

test('xlsx가 아니거나 손상된 파일은 XlsxError', async () => {
  const good = openpyxlLike();
  await assert.rejects(readXlsx(new Uint8Array(0)), XlsxError);
  await assert.rejects(readXlsx(new TextEncoder().encode('이름,위도\n집,37.5\n')), XlsxError);
  await assert.rejects(readXlsx(good.subarray(0, good.length - 30)), XlsxError); // 끝이 잘림
  // 구형 xls·암호 파일(OLE 컨테이너)
  await assert.rejects(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])), /암호|옛 형식/);
  // 압축된 데이터 한 바이트가 뒤집힘: 해제가 실패하거나 CRC가 맞지 않아야 한다
  const broken = good.slice();
  const at = Buffer.from(broken).indexOf(Buffer.from('xl/workbook.xml')) + 'xl/workbook.xml'.length + 4;
  broken[at] ^= 0xff;
  await assert.rejects(readXlsx(broken), XlsxError);
  // workbook.xml이 없는 zip
  await assert.rejects(readXlsx(makeZip([{ name: 'a.txt', text: 'hi' }])), /workbook/);
});

test('관계에 없는 시트 파일을 가리키면 XlsxError', async () => {
  const bytes = makeZip([
    { name: '_rels/.rels', text: rootRels },
    { name: 'xl/workbook.xml', text: `<workbook ${NS} ${RNS}><sheets><sheet name="빠짐" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', text: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/none.xml"/></Relationships>` },
  ]);
  await assert.rejects(readXlsx(bytes), /빠짐/);
});

test('터무니없이 큰 셀 위치는 거절한다', async () => {
  const bytes = makeZip([
    { name: '_rels/.rels', text: rootRels },
    { name: 'xl/workbook.xml', text: `<workbook ${NS} ${RNS}><sheets><sheet name="큼" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', text: `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>` },
    { name: 'xl/worksheets/s.xml', text: sheetXml('<row r="1048576"><c r="XFD1048576"><v>1</v></c></row>') },
  ]);
  await assert.rejects(readXlsx(bytes), XlsxError);
});

// 상한(20만 행)을 넘는 시트와 평범한 시트가 함께 든 파일
const bigAndSmall = () => {
  const sheetRels = [1, 2].map((n) => `<Relationship Id="rId${n}" Type="x/worksheet" Target="worksheets/s${n}.xml"/>`).join('');
  return makeZip([
    { name: '_rels/.rels', text: rootRels },
    { name: 'xl/workbook.xml', text: `<workbook ${NS} ${RNS}><sheets><sheet name="큰 시트" sheetId="1" r:id="rId1"/><sheet name="1차 답사" sheetId="2" r:id="rId2"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', text: `<Relationships xmlns="${REL_NS}">${sheetRels}</Relationships>` },
    { name: 'xl/worksheets/s1.xml', text: sheetXml('<row r="1048576"><c r="A1048576"><v>1</v></c></row>') },
    { name: 'xl/worksheets/s2.xml', text: sheetXml('<row r="1"><c r="A1" t="inlineStr"><is><t>읍면</t></is></c></row>') },
  ]);
};

test('sheetFilter: 고른 시트만 풀고 해석한다(다른 시트의 상한 검사·빈칸 채우기는 건너뛴다)', async () => {
  const bytes = bigAndSmall();
  await assert.rejects(readXlsx(bytes), XlsxError); // 옵션이 없으면 모든 시트를 해석하므로 예전처럼 거절
  const sheets = await readXlsx(bytes, { sheetFilter: (name) => name === '1차 답사' });
  assert.deepEqual(sheets, [{ name: '1차 답사', rows: [['읍면']] }]);
  assert.deepEqual(await readXlsx(bytes, { sheetFilter: () => false }), []); // 고른 시트가 없으면 빈 배열
  await assert.rejects(readXlsx(bytes, { sheetFilter: (name) => name === '큰 시트' }), XlsxError); // 고른 시트가 크면 거절
});

test('sheetFilter: 옵션이 없거나 빈 옵션이면 모든 시트, 고른 시트 순서는 파일 순서', async () => {
  const bytes = openpyxlLike();
  assert.deepEqual((await readXlsx(bytes, {})).map((s) => s.name), ['요약', '1차 답사']);
  assert.deepEqual((await readXlsx(bytes, { sheetFilter: () => true })).map((s) => s.name), ['요약', '1차 답사']);
  assert.deepEqual((await readXlsx(bytes, { sheetFilter: (n) => n === '요약' })).map((s) => s.name), ['요약']);
});
