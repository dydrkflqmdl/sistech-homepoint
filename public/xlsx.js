// 의존성 없는 최소 xlsx 읽기·쓰기. 브라우저와 Node(22+)에서 같이 돈다.
// 읽기: zip(stored·deflate) → workbook.xml/rels로 시트 찾기 → sharedStrings·inlineStr·숫자 셀을 값 배열로.
//   XML은 DOMParser(Node에 없음) 대신 작은 정규식으로 읽는다. 수식 결과(<v>)만 보고 서식·병합·하이퍼링크는 버린다.
// 쓰기: 압축 없는(stored) zip. 문자열은 inlineStr, 머리글 행은 굵게, {text, link}는 시트 rels의 외부 하이퍼링크.

export class XlsxError extends Error {}

const MAX_ENTRY_BYTES = 200 * 1024 * 1024; // 압축 폭탄 방지: 파일 하나를 푼 크기의 상한
const MAX_ROWS = 200000;
const MAX_COLS = 2000;

// ---------- 공통 ----------

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (u8) => {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const toBytes = (data) => (data instanceof Uint8Array ? data : new Uint8Array(data));

// ---------- 읽기: zip ----------

function readZipDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 끝에서 EOCD(PK\5\6)를 찾는다. 주석이 최대 65535바이트라 그만큼만 되짚는다.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    if (bytes.length >= 4 && view.getUint32(0, false) === 0xd0cf11e0) {
      throw new XlsxError('암호가 걸렸거나 옛 형식(.xls)인 파일입니다. 암호를 풀고 .xlsx로 저장해 주세요.');
    }
    throw new XlsxError('xlsx 파일이 아닙니다(zip 구조를 찾을 수 없습니다).');
  }
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new XlsxError('너무 큰 파일(zip64)은 읽을 수 없습니다.');
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw new XlsxError('xlsx 파일이 손상되었습니다(중앙 디렉터리).');
    const flags = view.getUint16(p + 8, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, {
      flags,
      method: view.getUint16(p + 10, true),
      crc: view.getUint32(p + 16, true),
      csize: view.getUint32(p + 20, true),
      usize: view.getUint32(p + 24, true),
      offset: view.getUint32(p + 42, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, view };
}

async function inflateRaw(data, limit) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw new XlsxError('xlsx 파일이 손상되었거나 너무 큽니다(압축 해제 크기).');
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function readEntry(zip, bytes, name) {
  const e = zip.entries.get(name);
  if (!e) return null;
  if (e.flags & 1) throw new XlsxError('암호가 걸린 xlsx 파일은 읽을 수 없습니다.');
  const { view } = zip;
  if (e.offset + 30 > bytes.length || view.getUint32(e.offset, true) !== 0x04034b50) throw new XlsxError('xlsx 파일이 손상되었습니다(파일 헤더).');
  const start = e.offset + 30 + view.getUint16(e.offset + 26, true) + view.getUint16(e.offset + 28, true);
  if (start + e.csize > bytes.length || e.usize > MAX_ENTRY_BYTES) throw new XlsxError('xlsx 파일이 손상되었습니다(파일 크기).');
  const raw = bytes.subarray(start, start + e.csize);
  let out;
  if (e.method === 0) out = raw;
  else if (e.method === 8) {
    try {
      out = await inflateRaw(raw, e.usize + 1);
    } catch (err) {
      throw err instanceof XlsxError ? err : new XlsxError('xlsx 파일이 손상되었습니다(압축 해제 실패).');
    }
  } else throw new XlsxError(`지원하지 않는 압축 방식입니다(${e.method}).`);
  if (out.length !== e.usize || crc32(out) !== e.crc) throw new XlsxError(`xlsx 파일이 손상되었습니다(${name} 검증 실패).`);
  return new TextDecoder().decode(out);
}

// ---------- 읽기: XML ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (m, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? m;
    const cp = hex ? parseInt(hex, 16) : Number(dec);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
// 엑셀이 제어 문자를 _x000D_ 꼴로 적는다.
const unescapeControl = (s) => s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

// "<t>" 조각들을 이어 붙인다(리치 텍스트 <r><t>도 포함, 후리가나 <rPh>는 제외).
function textOf(xml) {
  let out = '';
  for (const m of xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)) out += m[1] ?? '';
  return unescapeControl(decode(out));
}

// 속성 이름은 접두사를 뗀 로컬 이름(r:id → id)으로 모은다.
function attrsOf(s) {
  const o = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[m[1].slice(m[1].lastIndexOf(':') + 1)] = decode(m[2] ?? m[3]);
  return o;
}

const relationships = (xml) => [...xml.matchAll(/<(?:\w+:)?Relationship\b([^>]*?)\/?>/g)].map((m) => attrsOf(m[1]));

function resolvePath(baseDir, target) {
  const parts = (target.startsWith('/') ? target.slice(1) : baseDir + target).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  return out.join('/');
}

const colIndex = (letters) => {
  let n = 0;
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

function parseSharedStrings(xml) {
  return [...xml.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => textOf(m[1] ?? ''));
}

function cellValue(attrs, inner, shared) {
  const type = attrs.t;
  if (type === 'inlineStr') return textOf(inner) || null;
  const v = /<(?:\w+:)?v\b[^>]*?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
  if (v === undefined || v === '') return null;
  if (type === 's') return shared[Number(v)] || null;
  if (type === 'str') return unescapeControl(decode(v)) || null;
  if (type === 'b') return v.trim() === '1' ? 1 : 0;
  if (type === 'e') return null;
  if (type === 'd') return decode(v);
  const n = Number(v);
  return Number.isNaN(n) ? decode(v) : n;
}

// 모든 행을 같은 칸 수로 맞춘다. rows[i]가 시트의 (i+1)번째 행이 되도록 빈 행도 남긴다.
function parseSheet(xml, shared) {
  const sparse = [];
  let width = 0;
  let rowAt = -1;
  for (const rm of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const rowAttrs = attrsOf(rm[1]);
    rowAt = rowAttrs.r ? Number(rowAttrs.r) - 1 : rowAt + 1;
    if (!(rowAt >= 0 && rowAt < MAX_ROWS)) throw new XlsxError('시트가 너무 큽니다(행 수).');
    let colAt = -1;
    for (const cm of (rm[2] ?? '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = attrsOf(cm[1]);
      const ref = /^([A-Za-z]+)\d*$/.exec(attrs.r ?? '');
      colAt = ref ? colIndex(ref[1].toUpperCase()) : colAt + 1;
      if (colAt >= MAX_COLS) throw new XlsxError('시트가 너무 큽니다(열 수).');
      const value = cellValue(attrs, cm[2] ?? '', shared);
      if (value === null) continue;
      (sparse[rowAt] ??= [])[colAt] = value;
      width = Math.max(width, colAt + 1);
    }
  }
  return Array.from({ length: sparse.length }, (_, i) => Array.from({ length: width }, (_, c) => sparse[i]?.[c] ?? null));
}

// 시트 이름과 데이터를 시트 순서대로 돌려준다. 손상·xlsx 아님이면 XlsxError.
// sheetFilter((name) => boolean)를 주면 true인 시트만 풀고 해석한다(행·열 상한도 그 시트에만 적용). 고른 시트가 없으면 빈 배열.
export async function readXlsx(data, { sheetFilter } = {}) {
  const bytes = toBytes(data);
  const zip = readZipDirectory(bytes);
  const text = (name) => readEntry(zip, bytes, name);

  const rootRels = await text('_rels/.rels');
  const officeDoc = rootRels && relationships(rootRels).find((r) => /officeDocument$/.test(r.Type ?? ''));
  const bookPath = officeDoc ? resolvePath('', officeDoc.Target) : 'xl/workbook.xml';
  const book = await text(bookPath);
  if (book === null) throw new XlsxError('xlsx 파일이 아닙니다(workbook.xml이 없습니다).');
  const bookDir = bookPath.slice(0, bookPath.lastIndexOf('/') + 1);
  const bookRels = await text(`${bookDir}_rels/${bookPath.slice(bookDir.length)}.rels`);
  const targets = new Map(relationships(bookRels ?? '').map((r) => [r.Id, r.Target]));

  const all = [...book.matchAll(/<(?:\w+:)?sheet\b([^>]*?)\/?>/g)].map((m) => attrsOf(m[1]));
  if (all.length === 0) throw new XlsxError('xlsx 파일에 시트가 없습니다.');
  const chosen = sheetFilter ? all.filter((a) => sheetFilter(a.name ?? '')) : all;
  if (chosen.length === 0) return [];

  const sst = [...targets.values(), 'sharedStrings.xml'].find((t) => /sharedStrings\.xml$/i.test(t));
  const sstXml = sst ? await text(resolvePath(bookDir, sst)) : null;
  const shared = sstXml ? parseSharedStrings(sstXml) : [];

  const sheets = [];
  for (const a of chosen) {
    const target = targets.get(a.id);
    const xml = target ? await text(resolvePath(bookDir, target)) : null;
    if (xml === null) throw new XlsxError(`xlsx 파일이 손상되었습니다(시트 '${a.name}'의 데이터가 없습니다).`);
    sheets.push({ name: a.name ?? '', rows: parseSheet(xml, shared) });
  }
  return sheets;
}

// ---------- 쓰기 ----------

// 제어 문자·짝 없는 서로게이트는 XML에 못 쓴다. 엑셀 방식(_xHHHH_)으로 적는다.
const BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const hex4 = (ch) => `_x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`;
const escText = (s) =>
  s
    .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
    .replace(BAD_CHARS, hex4)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
// 속성 값(하이퍼링크 주소·시트 이름)에는 셀 글자용 _xHHHH_ 이스케이프를 쓰지 않는다(읽는 쪽이 풀지 않아 _x0041_이 _x005F_x0041_로 바뀐다).
// XML이 못 쓰는 문자는 지우고, & < > "만 바꾼다.
const escAttr = (s) => s.replace(BAD_CHARS, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const colName = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

// 시트 이름: 31자(UTF-16), [ ] : * ? / \ 금지, 앞뒤 작은따옴표 금지, 빈 이름 금지, 대소문자 무시 중복 금지.
function sheetNames(sheets) {
  const used = new Set();
  return sheets.map((s, i) => {
    const base = String(s.name ?? '').replace(/[[\]:*?/\\]/g, ' ').trim().replace(/^'+|'+$/g, '') || `Sheet${i + 1}`;
    const fit = (text, suffix = '') => {
      let out = '';
      for (const ch of text) if ((out + ch).length + suffix.length <= 31) out += ch;
      return out + suffix;
    };
    let name = fit(base);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = fit(base, ` (${n})`);
    used.add(name.toLowerCase());
    return name;
  });
}

const STYLE_HEADER = 1;
const STYLE_LINK = 2;
const STRING_MAX = 32767; // 엑셀 칸 하나의 글자 수 상한

function sheetXml(rows) {
  const links = [];
  const body = rows.map((row, r) => {
    const cells = [];
    row.forEach((v, c) => {
      const ref = colName(c) + (r + 1);
      const style = (n) => (n ? ` s="${n}"` : '');
      if (v === null || v === undefined || v === '') return;
      if (typeof v === 'number') {
        if (Number.isFinite(v)) cells.push(`<c r="${ref}"><v>${v}</v></c>`);
        return;
      }
      const isLink = typeof v === 'object' && v !== null;
      const text = String(isLink ? v.text ?? '' : v).slice(0, STRING_MAX);
      if (isLink && v.link) links.push({ ref, url: String(v.link) });
      cells.push(`<c r="${ref}"${style(isLink && v.link ? STYLE_LINK : r === 0 ? STYLE_HEADER : 0)} t="inlineStr"><is><t xml:space="preserve">${escText(text)}</t></is></c>`);
    });
    return `<row r="${r + 1}">${cells.join('')}</row>`;
  });
  const hyperlinks = links.length
    ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>`
    : '';
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheetData>${body.join('')}</sheetData>${hyperlinks}</worksheet>`;
  const rels = links.length
    ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      links
        .map((l, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escAttr(l.url)}" TargetMode="External"/>`)
        .join('') +
      '</Relationships>'
    : null;
  return { xml, rels };
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STYLES_XML =
  `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font>' +
  '<font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function zipStored(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const push = (u8) => {
    parts.push(u8);
    offset += u8.length;
  };
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.text);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true); // 읽는 데 필요한 버전
    head.setUint16(6, 0x0800, true); // 이름이 UTF-8
    head.setUint16(10, 0, true); // 시각 0:00
    head.setUint16(12, 0x0021, true); // 날짜 1980-01-01
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(14, 0x0021, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);
    push(new Uint8Array(head.buffer));
    push(name);
    push(data);
  }
  const cdStart = offset;
  for (const c of central) push(c);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, offset - cdStart, true);
  end.setUint32(16, cdStart, true);
  push(new Uint8Array(end.buffer));
  const out = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// sheets: [{ name, rows }]. 칸은 문자열·숫자·null·{ text, link }. 첫 행은 머리글로 굵게 쓴다.
export function writeXlsx(sheets) {
  if (!Array.isArray(sheets) || sheets.length === 0) throw new XlsxError('쓸 시트가 없습니다.');
  const names = sheetNames(sheets);
  const files = [];
  const overrides = [];
  sheets.forEach((s, i) => {
    const { xml, rels } = sheetXml(s.rows ?? []);
    files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, text: xml });
    if (rels) files.push({ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`, text: rels });
    overrides.push(`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
  });
  const head = [
    {
      name: '[Content_Types].xml',
      text:
        `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        `${overrides.join('')}</Types>`,
    },
    {
      name: '_rels/.rels',
      text: `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text:
        `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC_REL}"><sheets>` +
        names.map((n, i) => `<sheet name="${escAttr(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text:
        `${XML_HEAD}<Relationships xmlns="${PKG_REL}">` +
        names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${names.length + 1}" Type="${DOC_REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', text: STYLES_XML },
  ];
  return zipStored([...head, ...files]);
}
