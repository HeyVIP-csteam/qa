/**
 * Text extraction for uploaded SOPs, done in the browser (the free Workers plan allows 10 ms of CPU
 * per request, far too little to read a PDF on the server). The parsers are loaded only when needed.
 * Output: blocks with page / sheet and the nearest heading, so every rule can cite where it came from.
 */
import type { SopBlock, SopText } from '@icx/shared';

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
  const sheets = await readXlsxFile(file);
  const blocks: SopBlock[] = [];
  sheets.forEach((s, i) => {
    // The template's help sheet is not SOP text.
    if (s.sheet.trim().toLowerCase() === 'how to use') return;
    blocks.push({ id: `b${blocks.length + 1}`, page: i + 1, section: null, kind: 'heading', text: s.sheet });
    for (const row of s.data) {
      const text = row
        .map((c) => (c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c)))
        .map(clean)
        .filter(Boolean)
        .join(' | ');
      // Rows starting with "#" are notes (template header / comments), not rules.
      if (text && !text.startsWith('#')) blocks.push({ id: `b${blocks.length + 1}`, page: i + 1, section: s.sheet, kind: 'row', text });
    }
  });
  return { format: 'xlsx', pageCount: sheets.length, blocks };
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
