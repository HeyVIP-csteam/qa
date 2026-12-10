/**
 * Text extraction for uploaded SOPs, done in the browser (the free Workers plan allows 10 ms of CPU
 * per request, far too little to read a PDF on the server). The parsers are loaded only when needed.
 * Output: blocks with page / sheet and the nearest heading, so every rule can cite where it came from.
 */
import { RULE_HINT_KEYS, type RuleHint, type SopBlock, type SopText } from '@icx/shared';

export type SopFileType = SopText['format'];

export function fileTypeOf(name: string): SopFileType | null {
  const ext = name.toLowerCase().split('.').pop();
  return ext === 'pdf' || ext === 'docx' || ext === 'xlsx' || ext === 'txt' ? ext : null;
}

export async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const clean = (s: string) => s.replace(/ /g, ' ').replace(/[ \t]+/g, ' ').trim();

export async function extractSopText(file: File): Promise<SopText> {
  const type = fileTypeOf(file.name);
  if (!type) throw new Error('Only PDF, Word (.docx), Excel (.xlsx) and .txt files are supported.');
  const buf = await file.arrayBuffer();
  if (type === 'txt') return fromTxt(new TextDecoder().decode(buf));
  if (type === 'docx') return fromDocx(buf);
  if (type === 'xlsx') return fromXlsx(file);
  return fromPdf(buf);
}

function fromTxt(raw: string): SopText {
  const blocks: SopBlock[] = [];
  let section: string | null = null;
  for (const para of raw.split(/\r?\n\s*\r?\n/)) {
    const text = clean(para.replace(/\r?\n/g, ' '));
    if (!text) continue;
    const heading = text.length <= 80 && !/[.。:：;；,，!?！？]$/.test(text) && !para.includes('\n');
    if (heading) section = text;
    blocks.push({ id: `b${blocks.length + 1}`, page: null, section: heading ? null : section, kind: heading ? 'heading' : 'paragraph', text });
  }
  return { format: 'txt', pageCount: null, blocks };
}

async function fromDocx(buf: ArrayBuffer): Promise<SopText> {
  const mammoth = (await import('mammoth')).default;
  const { value: html } = await mammoth.convertToHtml({ arrayBuffer: buf });
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const blocks: SopBlock[] = [];
  let section: string | null = null;
  const push = (kind: SopBlock['kind'], text: string) => {
    const t = clean(text);
    if (t) blocks.push({ id: `b${blocks.length + 1}`, page: null, section: kind === 'heading' ? null : section, kind, text: t });
  };
  dom.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr').forEach((el) => {
    // Paragraphs inside list items / table cells are handled by their li / tr.
    if (el.tagName === 'P' && el.closest('li,td,th')) return;
    if (el.tagName === 'LI' && el.querySelector('li')) {
      // nested list: take only this item's own text
      const own = [...el.childNodes].filter((n) => !(n instanceof HTMLElement && (n.tagName === 'UL' || n.tagName === 'OL'))).map((n) => n.textContent ?? '').join(' ');
      return push('paragraph', own);
    }
    if (/^H\d$/.test(el.tagName)) {
      section = clean(el.textContent ?? '') || section;
      return push('heading', el.textContent ?? '');
    }
    if (el.tagName === 'TR') {
      return push('row', [...el.querySelectorAll('td,th')].map((td) => clean(td.textContent ?? '')).filter(Boolean).join(' | '));
    }
    push('paragraph', el.textContent ?? '');
  });
  return { format: 'docx', pageCount: null, blocks };
}

async function fromXlsx(file: File): Promise<SopText> {
  const { default: readXlsxFile } = await import('read-excel-file/browser');
  return fromSheets(await readXlsxFile(file));
}

/** Excel sheets (as read by read-excel-file) to SOP blocks; separate so it can be tested without a browser. */
export function fromSheets(sheets: { sheet: string; data: unknown[][] }[]): SopText {
  const blocks: SopBlock[] = [];
  const cellText = (c: unknown) => clean(c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c));
  sheets.forEach((s, i) => {
    // The template's help sheet is not SOP text.
    if (s.sheet.trim().toLowerCase() === 'how to use') return;
    blocks.push({ id: `b${blocks.length + 1}`, page: i + 1, section: null, kind: 'heading', text: s.sheet });
    // Template layout: a "#" header row naming the columns (Rule, Title, Check, Words 1 …).
    let columns: Partial<Record<keyof RuleHint | 'rule' | 'topic', number>> | null = null;
    for (const row of s.data) {
      const cells = row.map(cellText);
      if (cells[0]?.startsWith('#')) {
        const map = headerColumns(cells);
        if (map) columns = map;
        continue; // rows starting with "#" are notes, never rules
      }
      if (columns) {
        const text = cells[columns.rule ?? 0] ?? '';
        if (!text) continue;
        const hint: RuleHint = {};
        for (const k of RULE_HINT_KEYS) {
          const col = columns[k];
          const v = col == null ? '' : cells[col] ?? '';
          if (v) hint[k] = v.slice(0, 4000);
        }
        // One sheet for everything: the Topic column (Deposit, Withdrawal …) is the section.
        const topic = columns.topic == null ? '' : cells[columns.topic] ?? '';
        blocks.push({ id: `b${blocks.length + 1}`, page: i + 1, section: topic || s.sheet, kind: 'row', text, ...(Object.keys(hint).length ? { hint } : {}) });
        continue;
      }
      const text = cells.filter(Boolean).join(' | ');
      if (text) blocks.push({ id: `b${blocks.length + 1}`, page: i + 1, section: s.sheet, kind: 'row', text });
    }
  });
  return { format: 'xlsx', pageCount: sheets.length, blocks };
}

/** Column positions from a template header row; null when the row is just a note. */
function headerColumns(cells: string[]): Partial<Record<keyof RuleHint | 'rule' | 'topic', number>> | null {
  const map: Partial<Record<keyof RuleHint | 'rule' | 'topic', number>> = {};
  cells.forEach((raw, i) => {
    const h = raw.replace(/^#\s*/, '').replace(/\(.*?\)/g, '').trim().toLowerCase();
    if (/^topic/.test(h)) map.topic = i;
    else if (/^not a mistake|^exception/.test(h)) map.except = i;
    else if (/^rule/.test(h)) map.rule ??= i;
    else if (/^title/.test(h)) map.title = i;
    else if (/^check|how to check/.test(h)) map.check = i;
    else if (/^words?\s*1|^when|^phrases?$/.test(h)) map.words1 = i;
    else if (/^words?\s*2|^then|^value/.test(h)) map.words2 = i;
    else if (/^setting|^limit/.test(h)) map.setting = i;
    else if (/^severity/.test(h)) map.severity = i;
    else if (/^category|^mistake/.test(h)) map.category = i;
    else if (/^recommended|^reply/.test(h)) map.reply = i;
  });
  return map.check != null ? map : null;
}

async function fromPdf(buf: ArrayBuffer): Promise<SopText> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const blocks: SopBlock[] = [];
  let section: string | null = null;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    // Rebuild lines from text items (y position), then paragraphs from line gaps.
    const lines: { y: number; h: number; text: string }[] = [];
    for (const it of content.items) {
      if (!('str' in it)) continue;
      const y = Math.round(it.transform[5]);
      const h = Math.abs(it.transform[3]) || it.height || 10;
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - y) < h * 0.5) last.text += (it.str.startsWith(' ') || last.text.endsWith(' ') ? '' : ' ') + it.str;
      else lines.push({ y, h, text: it.str });
    }
    const heights = lines.map((l) => l.h).sort((a, b) => a - b);
    const body = heights[Math.floor(heights.length / 2)] ?? 10;
    let para: string[] = [];
    let prev: (typeof lines)[number] | null = null;
    const flush = () => {
      const t = clean(para.join(' '));
      if (t) blocks.push({ id: `b${blocks.length + 1}`, page: p, section, kind: 'paragraph', text: t });
      para = [];
    };
    for (const l of lines) {
      const text = clean(l.text);
      if (!text) continue;
      const isHeading = l.h > body * 1.15 && text.length <= 100;
      if (isHeading) {
        flush();
        section = text;
        blocks.push({ id: `b${blocks.length + 1}`, page: p, section: null, kind: 'heading', text });
        prev = l;
        continue;
      }
      if (prev && Math.abs(prev.y - l.y) > Math.max(prev.h, l.h) * 1.8) flush();
      // A bullet or numbered line starts a new paragraph.
      if (/^([•\-–▪●]|\d+[.)]|[a-z][.)])\s/.test(text)) flush();
      para.push(text);
      prev = l;
    }
    flush();
  }
  return { format: 'pdf', pageCount: doc.numPages, blocks };
}
