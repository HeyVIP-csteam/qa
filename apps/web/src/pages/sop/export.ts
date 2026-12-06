/**
 * SOP exports, made in the browser (no server CPU):
 *  - Template: an Excel file in the layout the SOP reader understands best (one rule per row,
 *    one sheet per topic). The "How to use" sheet and rows starting with "#" are not read as rules.
 *  - SOP: every document and every rule (source sentence, status, severity …) as an Excel file.
 */
import { CATEGORY_LABELS, RULE_TYPE_LABELS, SEVERITY_LABELS } from '@icx/shared';
import { STATUS_LABEL, type Rule } from './types';

type Cell = { value: string | number; type?: StringConstructor | NumberConstructor; fontWeight?: 'bold'; wrap?: boolean; color?: string } | null;
const txt = (v: unknown, bold = false): Cell => (v === null || v === undefined || v === '' ? null : { value: String(v), type: String, wrap: String(v).length > 50, ...(bold ? { fontWeight: 'bold' as const } : {}) });
const head = (labels: string[]): Cell[] => labels.map((l) => ({ value: l, type: String, fontWeight: 'bold' as const }));
const today = () => new Date().toISOString().slice(0, 10);

/** Sheets with this name are never read as SOP text (see sop-extract). */
export const TEMPLATE_HELP_SHEET = 'How to use';

const TEMPLATE_TOPICS: { sheet: string; rules: string[] }[] = [
  {
    sheet: 'Greeting',
    rules: [
      'Agents must greet the customer within 60 seconds after the chat is assigned.',
      'Agents must use the customer-facing greeting: "Hello, thank you for contacting us. How may I help you?"',
    ],
  },
  {
    sheet: 'Deposit',
    rules: [
      'Agents must ask for the UTR number and the deposit screenshot before checking a missing deposit.',
      'Agents must not ask again for information the customer has already given in the chat or in the form.',
      'Agents must not promise a deposit time; they should say the case is sent to the finance team.',
    ],
  },
  {
    sheet: 'Withdrawal',
    rules: [
      'Agents must never ask the customer for their password or OTP.',
      'Agents should reply within 3 minutes after each customer message.',
    ],
  },
  {
    sheet: 'Closing',
    rules: ['Agents must ask "Is there anything else I can help you with?" before closing the chat.', 'Agents must not close the chat while the customer is still waiting for an answer.'],
  },
];

export async function exportSopTemplate(): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const help: Cell[][] = [
    [txt('ICX QA System – SOP template', true)],
    [],
    [txt('1. Each sheet is one topic (Greeting, Deposit …). Rename, add or delete sheets as you need.')],
    [txt('2. Write one rule per row in column A, as one full sentence.')],
    [txt('3. Use clear rule words so the system finds the rule: must, must not, never, always, only, within 3 minutes, at least …')],
    [txt('   中文也可以：必须、不得、禁止、只能、至少、…分钟以内。')],
    [txt('4. Put exact customer-facing wording in quotes: "How may I help you?"')],
    [txt('5. Rows starting with # are notes and are not read as rules.')],
    [txt(`6. This "${TEMPLATE_HELP_SHEET}" sheet is never read as rules. Upload the file in SOP Management → Upload SOP.`)],
    [txt('7. After upload, every sentence that looks like a rule appears under "Rules waiting" for you to turn into a rule and approve.')],
  ];
  const sheets = [
    { sheet: TEMPLATE_HELP_SHEET, data: help, columns: [{ width: 110 }] },
    ...TEMPLATE_TOPICS.map((t) => ({
      sheet: t.sheet,
      data: [head(['# Rule – one sentence per row (example rows below: replace them with your own)']), ...t.rules.map((r) => [txt(r)])],
      columns: [{ width: 110 }],
      stickyRowsCount: 1,
    })),
  ];
  await writeXlsxFile(sheets as never).toFile('SOP template.xlsx');
}

export interface ExportDoc {
  code: string;
  title: string;
  category: string | null;
  activeVersionNo: number | null;
  activeFileName: string | null;
  versionCount: number;
  approvedRules: number;
  pendingRules: number;
  updatedAt: string;
}

export async function exportSop(docs: ExportDoc[], rules: Rule[]): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);
  const docRows: Cell[][] = [
    head(['Code', 'Document', 'Category', 'Live version', 'File', 'Versions', 'Rules in effect', 'Rules waiting', 'Updated']),
    ...docs.map((d) => [
      txt(d.code),
      txt(d.title),
      txt(d.category),
      d.activeVersionNo == null ? txt('none') : { value: d.activeVersionNo, type: Number },
      txt(d.activeFileName),
      { value: d.versionCount, type: Number },
      { value: d.approvedRules, type: Number },
      { value: d.pendingRules, type: Number },
      txt(fmt(d.updatedAt)),
    ]),
  ];
  const order: Record<string, number> = { approved: 0, draft: 1, candidate: 2, retired: 3 };
  const sorted = [...rules].sort(
    (a, b) => Number(b.sopDefined) - Number(a.sopDefined) || (a.documentCode ?? '').localeCompare(b.documentCode ?? '') || (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.ruleCode.localeCompare(b.ruleCode),
  );
  const ruleRows: Cell[][] = [
    head(['Rule code', 'Title', 'Status', 'Severity', 'Category', 'Check type', 'Document', 'Version', 'Page / sheet', 'Section', 'SOP sentence (source)', 'Recommended reply', 'Approved by', 'Approved at']),
    ...sorted.map((r) => [
      txt(r.ruleCode),
      txt(r.title),
      txt(`${STATUS_LABEL[r.status] ?? r.status}${r.needsReconfirm ? ' (re-confirm)' : ''}`),
      txt(SEVERITY_LABELS[r.severity] ?? r.severity),
      txt(CATEGORY_LABELS[r.category] ?? r.category),
      txt(r.ruleType ? RULE_TYPE_LABELS[r.ruleType]?.label ?? r.ruleType : 'not set yet'),
      txt(r.sopDefined ? `${r.documentCode ?? ''} ${r.documentTitle ?? ''}`.trim() : 'General check (not in SOP)'),
      r.versionNo == null ? null : { value: r.versionNo, type: Number },
      r.page == null ? null : { value: r.page, type: Number },
      txt(r.section),
      txt(r.excerpt),
      txt(r.recommendedReply),
      txt(r.approvedBy),
      txt(fmt(r.approvedAt)),
    ]),
  ];
  await writeXlsxFile([
    { sheet: 'Rules', data: ruleRows, columns: [12, 34, 14, 10, 18, 18, 28, 8, 8, 20, 70, 50, 16, 18].map((width) => ({ width })), stickyRowsCount: 1 },
    { sheet: 'Documents', data: docRows, columns: [12, 36, 16, 10, 30, 9, 12, 12, 18].map((width) => ({ width })), stickyRowsCount: 1 },
  ] as never).toFile(`SOP export ${today()}.xlsx`);
}
