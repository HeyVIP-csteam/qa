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
export const TEMPLATE_COLUMNS = ['# Topic', 'Rule (SOP sentence)', 'Title', 'Check', 'Words 1', 'Words 2', 'Setting', 'Severity', 'Mistake category', 'Recommended reply'];
type Row = [topic: string, rule: string, title: string, check: string, words1: string, words2: string, setting: string, severity: string, category: string, reply?: string];

const TEMPLATE_ROWS: Row[] = [
  ['Greeting', 'Agents must greet the customer in their first reply.', 'Greet in the first reply', 'Must say (first reply)', 'hello; hi; namaste; assalam', '', '', 'Minor', 'Missing Greeting'],
  ['Response time', 'After the workflow hands the chat over, the agent must reply within 2 minutes.', 'First reply within 2 minutes', 'Response time (first reply)', '', '', '2 min', 'Major', 'Poor Customer Handling'],
  ['Deposit', 'When the customer says the deposit is not received, the agent must ask for the UTR number and the payment screenshot.', 'Ask for UTR and screenshot', 'Trigger → response', 'deposit not received; deposit not credited', 'utr; screenshot', '3', 'Major', 'Incorrect Process'],
];

export async function exportSopTemplate(): Promise<void> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const help: Cell[][] = [
    [txt('ICX QA System – SOP template', true)],
    [],
    [txt('1. All rules are on the "SOP" sheet, one rule per row. The Topic column groups them (Greeting, Deposit, Withdrawal …).')],
    [txt('2. Column "Rule" is the SOP sentence: it is quoted as the source of every finding.')],
    [txt('3. The other columns are optional rule settings. Leave "Check" empty to set the rule up yourself after upload.')],
    [txt('4. Words: separate them with ;  Any language, capital letters do not matter. Whole words only ("bro" does not match "brown").')],
    [txt('5. Rows starting with # are notes and are not read. This sheet is never read as rules.')],
    [],
    head(['Check', 'Words 1', 'Words 2', 'Setting']),
    [txt('Must say (any reply) / (first reply) / (last reply)'), txt('the agent must say one of these'), null, null],
    [txt('Must say (if customer does not reply)'), txt('e.g. are we still connected — required before closing when, after a workflow, the customer did not reply to the agent\'s welcome'), null, null],
    [txt('Must not say'), txt('the agent must never say these'), null, null],
    [txt('Must not say (first replies after workflow)'), txt('e.g. how can i help; what is your problem'), null, null],
    [txt('Trigger → response'), txt('when the customer says one of these'), txt('the agent must reply with one of these'), txt('within N agent replies (default 3)')],
    [txt('Steps in order'), txt('what the agent must say first (or all steps: step 1 > step 2 > step 3)'), txt('what may only come after it'), null],
    [txt('Response time (first reply)'), null, null, txt('limit, e.g. 2 min. Timed from the hand-over after the workflow / bot.')],
    [txt('Response time (later replies)'), null, null, txt('limit, e.g. 3 min')],
    [txt('Correct value'), txt('topic words'), txt('correct values, e.g. 30 minutes'), null],
    [txt('Close to template'), txt('agent replies containing these'), txt('the standard wording'), txt('minimum similarity, e.g. 60%')],
    [txt('Spam'), null, null, txt('same message sent N times (default 3)')],
    [txt('Reply language'), null, null, txt('the agent must reply in the customer\'s language (English / Hindi / Urdu)')],
    [],
    head(['Severity', 'Mistake category']),
    [txt('Critical · Major · Minor · Opportunity'), txt(Object.values(CATEGORY_LABELS).join(' · '))],
  ];
  // No frozen header row: the pane write-excel-file makes for it is rejected by Excel ("We found a problem …").
  await writeXlsxFile(
    [
      { sheet: 'SOP', data: [head(TEMPLATE_COLUMNS), ...TEMPLATE_ROWS.map((r) => TEMPLATE_COLUMNS.map((_, k) => txt(r[k] ?? '')))], columns: [16, 60, 30, 30, 45, 35, 10, 10, 26, 40].map((width) => ({ width })) },
      { sheet: TEMPLATE_HELP_SHEET, data: help, columns: [60, 40, 40, 50].map((width) => ({ width })) },
    ] as never,
    { fontFamily: 'Calibri', fontSize: 11 } as never,
  ).toFile('SOP template.xlsx');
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
    head(['Rule code', 'Title', 'Status', 'Severity', 'Category', 'Check type', 'Document', 'Version', 'Page / sheet', 'Section', 'SOP sentence (source)', 'Recommended reply', 'Not a mistake when', 'Approved by', 'Approved at']),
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
      txt(((r as { definition?: Record<string, unknown> | null }).definition?.notMistakeWhen as string | undefined) ?? null),
      txt(r.approvedBy),
      txt(fmt(r.approvedAt)),
    ]),
  ];
  await writeXlsxFile(
    [
      { sheet: 'Rules', data: ruleRows, columns: [12, 34, 14, 10, 18, 18, 28, 8, 8, 20, 70, 50, 50, 16, 18].map((width) => ({ width })) },
      { sheet: 'Documents', data: docRows, columns: [12, 36, 16, 10, 30, 9, 12, 12, 18].map((width) => ({ width })) },
    ] as never,
    { fontFamily: 'Calibri', fontSize: 11 } as never,
  ).toFile(`SOP export ${today()}.xlsx`);
}
