// Tables: reading CSV, and saving a document's tables as CSV or Excel files.
import { zip } from './zip.js';
import { Problem } from './engine.js';

/* ── CSV ── */
// Some countries' spreadsheets write ; between cells, so this looks at the first line to find out.
export function readCsv(text, tabs) {
  const told = text.match(/^sep=(.)\r?\n/i);
  if (told) text = text.slice(told[0].length);
  const first = text.split(/\r?\n/).find((line) => line.trim())?.replace(/"[^"]*"/g, '') ?? '';
  const mark = told?.[1] ?? (tabs ? '\t' : [',', ';', '\t', '|'].map((m) => [m, first.split(m).length]).reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endRow = () => { row.push(cell); if (row.length > 1 || cell) rows.push(row); row = []; cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === mark) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cell += c;
  }
  if (cell || row.length) endRow();
  const width = rows.reduce((most, r) => Math.max(most, r.length), 0);
  return rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
}
export const writeCsv = (rows) => rows.map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',') + '\r\n').join('');

/* ── Tables in Pandoc's tree ── */
function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('');
  switch (node?.t) {
    case 'Str': return node.c;
    case 'Space': case 'SoftBreak': return ' ';
    case 'LineBreak': return '\n';
    case 'Code': case 'Math': case 'CodeBlock': return node.c[1];
    case 'Para': case 'Plain': return textOf(node.c) + '\n';
    case 'Header': return textOf(node.c[2]) + '\n';
    case 'Quoted': return node.c[0].t === 'SingleQuote' ? `‘${textOf(node.c[1])}’` : `“${textOf(node.c[1])}”`;
    case 'Span': case 'Link': case 'Image': case 'Cite': case 'Div': case 'OrderedList': return textOf(node.c[1]);
    case 'Note': case 'RawInline': case 'RawBlock': case 'Table': return '';
    default: return node?.c ? textOf(node.c) : '';
  }
}
function rowsOf({ c: [, , columns, head, bodies, foot] }) {
  const rows = [];
  for (const part of [head[1], ...bodies.flatMap((b) => [b[2], b[3]]), foot[1]]) {
    const start = rows.length;
    for (const [i, [, cells]] of part.entries()) {
      const row = (rows[start + i] ??= []);
      let at = 0;
      for (const [, , down, across, blocks] of cells) {
        while (row[at] !== undefined) at++;
        // A merged cell keeps its text in its first corner, as spreadsheets do.
        for (let y = 0; y < Math.min(down, part.length - i); y++) for (let x = 0; x < across; x++) (rows[start + i + y] ??= [])[at + x] = x || y ? '' : textOf(blocks).trim();
      }
    }
  }
  return rows.map((r) => Array.from({ length: columns.length }, (_, i) => r[i] ?? '')).filter((r, i) => i || r.some(Boolean));
}
// Every table, named after the heading above it.
export function findTables(blocks) {
  const tables = [];
  let heading = '';
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node?.t === 'Header') heading = textOf(node.c[2]).trim();
    else if (node?.t === 'Table') { const rows = rowsOf(node); if (rows.length) tables.push({ name: heading, rows }); }
    else if (node && typeof node === 'object') walk(node.c);
  };
  walk(blocks);
  return tables;
}

/* ── Excel ── */
const xml = (text) => text.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
// Phone numbers and codes such as 007 stay text, and so do numbers with more digits than Excel can hold.
const isNumber = (text) => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && text.replace(/\D/g, '').length <= 15;
// 0 is A, 26 is AA.
const column = (n) => (n > 25 ? column(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PACK = 'http://schemas.openxmlformats.org/package/2006';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function writeXlsx(tables) {
  const sheet = (rows) => `${HEAD}<worksheet xmlns="${MAIN}"><cols>${rows[0].map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(9, ...rows.slice(0, 200).map((r) => r[i].length + 2)))}" customWidth="1"/>`).join('')}</cols><sheetData>${
    rows.map((r, y) => `<row r="${y + 1}">${r.map((c, x) => (!c ? '' : isNumber(c) ? `<c r="${column(x)}${y + 1}"><v>${c}</v></c>` : `<c r="${column(x)}${y + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(c.slice(0, 32767))}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const each = (make) => tables.map((t, i) => make(i + 1, t)).join('');
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="${PACK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${each((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${PACK}/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${each((n, t) => `<sheet name="${xml(t.name)}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${PACK}/relationships">${each((n) => `<Relationship Id="rId${n}" Type="${RELS}/worksheet" Target="worksheets/sheet${n}.xml"/>`)}</Relationships>`],
    ...tables.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(t.rows)]),
  ].map(([name, text]) => [name, new Blob([text])]), true);
}

export async function saveTables(tables, to) {
  if (!tables.length) throw new Problem('This file holds no tables to put in a spreadsheet.');
  // Sheet and file names: no forbidden signs, at most 31 letters, and never the same twice.
  const used = new Set();
  tables = tables.map(({ name, rows }, i) => {
    const base = name.replace(/[\\/?*[\]:<>|"\0-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ '.]+|[ '.]+$/g, '') || `Table ${i + 1}`;
    let unique = base.slice(0, 31).trim();
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${base.slice(0, 25).trim()} (${n})`;
    used.add(unique.toLowerCase());
    return { name: unique, rows };
  });
  const many = tables.length > 1 && `${tables.length} tables`;
  if (to === 'xlsx') {
    const made = await writeXlsx(tables);
    return { blob: new Blob([made], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), ext: 'xlsx', note: many && `${many}, each on its own sheet.` };
  }
  // The mark at the start tells Excel that the letters are UTF-8.
  const csv = ({ rows }) => new Blob(['\ufeff', writeCsv(rows)], { type: 'text/csv' });
  return many ? { blob: await zip(tables.map((t) => [`${t.name}.csv`, csv(t)])), ext: 'zip', note: `${many}, each in its own file.` } : { blob: csv(tables[0]), ext: 'csv' };
}
