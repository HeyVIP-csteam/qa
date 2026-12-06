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

/** Column headers of the Excel SOP template (the reader finds them by name, the order may change). */
export const TEMPLATE_COLUMNS = ['# Rule (SOP sentence)', 'Title', 'Check', 'Words 1', 'Words 2', 'Setting', 'Severity', 'Category', 'Recommended reply'];
type Row = [rule: string, title: string, check: string, words1: string, words2: string, setting: string, severity: string, category: string, reply?: string];

const TEMPLATE_TOPICS: { sheet: string; rows: Row[] }[] = [
  {
    sheet: 'Greeting',
    rows: [
      ['Agents must greet the customer in their first reply.', 'Greet in the first reply', 'Must say (first reply)', 'hello; hi; good morning; good afternoon; good evening; namaste; assalam', '', '', 'Minor', 'Missing Greeting'],
      ['After the workflow hands the chat over, the agent must reply within 2 minutes.', 'First reply within 2 minutes', 'Response time (first reply)', '', '', '2 min', 'Major', 'Poor Customer Handling'],
    ],
  },
  {
    sheet: 'Deposit',
    rows: [
      ['When the customer says the deposit is not received, the agent must ask for the UTR number and the payment screenshot.', 'Ask for UTR and screenshot', 'Trigger → response', 'deposit not received; not credited; deposit pending', 'utr; screenshot; transaction id', '3', 'Major', 'Incorrect Process'],
    ],
  },
];

export async function exportSopTemplate(): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const help: Cell[][] = [
    [txt('ICX QA System – SOP template', true)],
    [],
    [txt('1. Each sheet is one topic (Greeting, Deposit …). Rename, add or delete sheets as you need.')],
    [txt('2. One rule per row. Column "Rule" is the SOP sentence: it is quoted as the source of every finding.')],
    [txt('3. The other columns are optional. When "Check" is filled in, the rule is created with these settings (you still check and approve it).')],
    [txt('4. Words: separate them with ;  Any language, capital letters do not matter. Whole words only ("bro" does not match "brown").')],
    [txt('5. Rows starting with # are notes and are not read. This sheet is never read as rules.')],
    [txt('6. Upload the file in SOP Management → Upload SOP, open it, and press "Create … rules".')],
    [],
    head(['Check', 'Words 1', 'Words 2', 'Setting']),
    [txt('Must say (any reply) / (first reply) / (last reply)'), txt('the agent must say one of these'), null, null],
    [txt('Must not say'), txt('the agent must never say these'), null, null],
    [txt('Must not say (first replies after workflow)'), txt('e.g. how can I help; what is your issue'), null, null],
    [txt('Trigger → response'), txt('when the customer says one of these'), txt('the agent must reply with one of these'), txt('within N agent replies (default 3)')],
    [txt('Response time (first reply)'), null, null, txt('limit, e.g. 2 min. Timed from the hand-over after the workflow / bot.')],
    [txt('Response time (later replies)'), null, null, txt('limit, e.g. 3 min')],
    [txt('Correct value'), txt('topic words'), txt('correct values, e.g. 30 minutes'), null],
    [txt('Close to template'), txt('agent replies containing these'), txt('the standard wording'), txt('minimum similarity, e.g. 60%')],
    [txt('Spam'), null, null, txt('same message sent N times (default 3)')],
    [txt('Reply language'), null, null, txt('the agent must reply in the customer\'s language (English / Hindi / Urdu)')],
    [],
    head(['Severity', 'Category']),
    [txt('Critical · Major · Minor · Opportunity'), txt(Object.values(CATEGORY_LABELS).join(' · '))],
  ];
  const widths = [60, 28, 34, 40, 34, 12, 11, 26, 40].map((width) => ({ width }));
  const sheets = [
    { sheet: TEMPLATE_HELP_SHEET, data: help, columns: [60, 40, 40, 50].map((width) => ({ width })) },
    ...TEMPLATE_TOPICS.map((t) => ({
      sheet: t.sheet,
      data: [head(TEMPLATE_COLUMNS), ...t.rows.map((r) => TEMPLATE_COLUMNS.map((_, k) => txt(r[k] ?? '')))],
      columns: widths,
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
