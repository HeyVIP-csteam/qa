import { REPORT_CSS, REPORT_LOGO, REPORT_PAGER, REPORT_RENDERER } from './template.generated';

/** What GET /api/reports/qa-report returns. */
export interface QaReportData {
  range: { from: string; to: string };
  prev: { from: string; to: string };
  workspace: string | null;
  generatedAt: string;
  agents: { id: string; name: string; code: string | null; agentType: 'internal' | 'outsource' | null }[];
  teams: { id: string; name: string; workspace: string | null; brand: string | null; teamType: 'internal' | 'outsource' | null }[];
  chats: { date: string; agentId: string; teamId: string | null; n: number }[];
  prevChats: { agentId: string; teamId: string | null; n: number }[];
  prevFindings: { agentId: string; teamId: string | null; confirmed: number; rejected: number; chatsWithMistake: number }[];
  /** Titles of the rules (also of rules with pending findings only). */
  ruleTitles?: Record<string, string>;
  /** Findings nobody has reviewed yet; older servers send only agentId / teamId / n. */
  pending: { agentId: string; teamId: string | null; n: number; date?: string; ruleCode?: string; brand?: string | null; severity?: string }[];
  /** Chats per agent and brand in the period (older servers: missing). */
  brandChats?: { agentId: string; brand: string; n: number }[];
  findings: {
    id: string;
    date: string;
    agentId: string;
    teamId: string | null;
    workspace: string | null;
    brand: string | null;
    ruleCode: string;
    title: string;
    severity: string;
    category: string;
    categoryLabel: string;
    reason: string;
    chatId: string;
    seq: number;
    decision: 'confirmed' | 'rejected';
    comment: string | null;
    reviewer: string | null;
  }[];
  truncated: boolean;
}

export type ReportKind = 'daily' | 'weekly' | 'monthly' | 'custom';
export type TeamKey = 'all' | 'Internal' | 'Outsource';
export type Lang = 'en' | 'zh';
export const SECTION_IDS = ['trend', 'types', 'rules', 'brands', 'agents', 'log', 'glossary'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export interface ReportOptions {
  kind: ReportKind;
  sections: SectionId[];
  /** Which agents the file holds: all (with the All / Internal / Outsource switch), or only Internal / Outsource. */
  team: TeamKey;
  /** Language the file opens in (it has an EN / 中文 switch). */
  lang: Lang;
  /** Site address for the "Open" links (window.location.origin). */
  origin: string;
}

type Tone = 'g' | 'b' | 'n';
interface Delta {
  text: string;
  tone: Tone;
  dir: 'up' | 'down' | 'flat';
  label: string;
}
interface Cell {
  t: string;
  v: string | number;
  c?: string;
  href?: string;
}
interface Table {
  id: string;
  title: string;
  search?: string;
  /** A Status drop-down beside the search: rows whose st matches (empty value = all). */
  status?: { label: string; options: { v: string; t: string }[] };
  empty?: string;
  cols: { label: string; right?: boolean }[];
  rows: { agent?: string; st?: string; cells: Cell[] }[];
}

// ------------------------------------------------------------------ words
/** Chinese for every English text the report shows (UI of the template and our own words). */
const ZH: Record<string, string> = {
  // template
  Summary: '摘要',
  'The headline numbers for this period.': '本期的主要数字。',
  'Click a card to open its section.': '点击卡片可跳到对应章节。',
  'Arrows compare with the previous period: green is better, red is worse.': '箭头与上一期比较：绿色表示变好，红色表示变差。',
  Team: '团队',
  'Print / PDF': '打印 / PDF',
  Reset: '重置',
  'No data in this period.': '本期没有数据。',
  Definitions: '名词解释',
  'How each figure in this report is calculated.': '报告中各项数字的计算方式。',
  Contents: '目录',
  'Key findings': '重点',
  'Hover for daily values': '鼠标移到日期上可看当天数字',
  'All teams': '全部团队',
  All: '全部',
  Internal: '内部',
  Outsource: '外包',
  'Switch to see only Internal or Outsource teams.': '切换可只看内部或外包团队。',
  Findings: '错误记录',
  'No findings in this period.': '本期没有错误记录。',
  Close: '关闭',
  'N/A': '无',
  // pager
  ' / page': ' 条/页',
  of: '共',
  'Rows per page': '每页条数',
};

function t(lang: Lang, en: string): string {
  return lang === 'zh' ? (ZH[en] ?? en) : en;
}

const L = {
  en: {
    kindLabel: 'QA Mistake Report',
    kinds: { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom' } as Record<ReportKind, string>,
    vsPrev: { daily: 'vs previous day', weekly: 'vs previous week', monthly: 'vs previous month', custom: 'vs previous period' } as Record<ReportKind, string>,
    noPrior: 'no prior data',
    chatsChecked: 'Chats checked',
    chatsExplain: 'Agent chats read from ICX and checked by the QA rules (bot-only chats are not counted).',
    mistakes: 'Mistakes',
    mistakesExplain: 'Findings a reviewer confirmed. Rejected and not yet reviewed findings are not counted.',
    per100: (v: string) => `${v} per 100 chats`,
    per100Short: 'Per 100',
    rejected: 'Rejected',
    rejectedExplain: 'Findings a reviewer rejected (not a mistake), with the reason in the findings log.',
    rejectedNote: 'Not mistakes: not counted',
    pending: 'Pending review',
    pendingExplain: 'Findings of this period that nobody has confirmed or rejected yet. They count once confirmed.',
    pendingNote: 'Waiting for a reviewer',
    totalFound: 'Total found',
    accuracyCol: 'Accuracy',
    foundExplain: 'Everything found in the period: confirmed + rejected + pending review (found by the system or added by hand).',
    inChats: (n: string) => `in ${n} chats checked`,
    reviewedLabel: 'Reviewed',
    reviewedExplain: 'Confirmed + rejected.',
    progress: (v: string) => `Review progress ${v}`,
    confirmedLabel: 'Confirmed mistakes',
    sevLine: (c: string, m: string, n: string) => `Critical ${c} · Major ${m} · Minor ${n}`,
    accuracy: (v: string) => `Accuracy ${v} (confirmed ÷ reviewed)`,
    ofFound: (v: string) => `${v} of found`,
    per100Card: 'Mistakes / 100 chats',
    per100Note: (m: string, c: string) => `${m} in ${c} chats`,
    passRate: 'Pass rate',
    passExplain: 'Chats with no confirmed mistake ÷ chats checked.',
    affected: (n: string) => `${n} chats with a mistake`,
    f1: (c: string, m: string, p: string, r: string, w: string, t: string) => `${t} found in ${c} chats checked: ${m} confirmed mistakes (${p} per 100 chats), ${r} rejected, ${w} pending review.`,
    fPass: (v: string) => `Pass rate ${v}.`,
    fRule: (r: string, n: number) => `Most common mistake: ${r} (${n}).`,
    fAgent: (a: string, n: number) => `Most mistakes: ${a} (${n}).`,
    fTypes: (o: string, i: string) => `Outsource: ${o} mistakes per 100 chats; Internal: ${i}.`,
    fNoMistake: 'No confirmed mistakes in this period.',
    fUnset: (n: number) => `${n} agent${n === 1 ? ' has' : 's have'} no Internal / Outsource type yet (Agents & Teams → Edit): ${n === 1 ? 'it shows' : 'they show'} under All only.`,
    fTrunc: 'Only the latest 5,000 reviewed findings are listed; choose a shorter period for the full log.',
    trend: 'Mistakes per day',
    trendIntro: 'Findings of each day (by chat date). Total found = pending + confirmed + rejected; Accuracy = confirmed ÷ reviewed; Critical / Major / Minor count confirmed mistakes.',
    trendBusiest: (d: string, n: number) => `Most mistakes on ${d} (${n}).`,
    seriesMistakes: 'Mistakes',
    seriesRejected: 'Rejected',
    types: 'Internal vs Outsource',
    typesIntro: 'Mistakes per 100 chats makes teams of different sizes comparable.',
    byCurrency: 'By currency and team type',
    currency: 'Currency',
    teamType: 'Internal / Outsource',
    notSet: 'Not set',
    chats: 'Chats',
    rules: 'Mistakes by rule',
    rulesIntro: 'Which SOP rules were broken most. Confirmed = mistakes; Rejected = findings a reviewer said were not mistakes (low accuracy means the rule may need fixing). Share counts confirmed mistakes only.',
    rejectRate: 'Rejected rate',
    rulesTop: (r: string, p: string) => `${r} is ${p} of all mistakes.`,
    brands: 'Mistakes by brand',
    brandsIntro: 'The findings of each brand, and the confirmed mistakes of each brand day by day.',
    byBrand: 'By brand',
    brandPerDay: 'Mistakes per day by brand (confirmed)',
    brand_: 'Brand',
    total: 'Total',
    noBrand: 'No brand',
    brandsTop: (b: string, n: string, p: string) => `${b} has the most mistakes: ${n} (${p} of all).`,
    byRule: 'By rule',
    rule: 'Rule',
    code: 'Code',
    severity: 'Severity',
    share: 'Share',
    bySeverity: 'By severity',
    agents: 'Agents',
    agentsIntro: "Each agent's findings: total found, still to review, confirmed and rejected.",
    agentsHint: 'Click an agent to see all of their findings.',
    agentSearch: 'Search agent or team',
    agent: 'Agent',
    team: 'Team',
    noAgents: 'No agents with chats in this period.',
    log: 'Findings log',
    logIntro: 'Every confirmed mistake and rejected finding of the period, with the reviewer and the reason for a rejection. "Open" opens the chat in the QA system (sign-in needed).',
    logSearch: 'Search agent, rule or reason',
    allStatuses: 'All statuses',
    statusLabel: 'Status',
    date: 'Date',
    review: 'Review',
    reason: 'Reason',
    reviewedBy: 'Reviewed by',
    chat: 'Chat',
    open: 'Open',
    brand: 'Brand',
    confirmed: 'Confirmed',
    rejectedPill: 'Rejected',
    rejectedBecause: (c: string) => `Rejected: ${c}`,
    noFindings: 'No findings.',
    sev: { critical: 'Critical', major: 'Major', minor: 'Minor', opportunity_for_improvement: 'Opportunity' } as Record<string, string>,
    glossary: [
      ['Chats checked', 'Agent chats read from ICX and checked by the QA rules, by chat date. Bot-only chats are not counted.'],
      ['Mistakes', 'Findings whose latest review is "Confirmed". A finding confirmed and later rejected is not counted.'],
      ['Rejected', 'Findings a reviewer rejected; listed in the findings log with the reason, never counted.'],
      ['Pending review', 'Findings nobody has confirmed or rejected yet; not counted until confirmed.'],
      ['Per 100 chats', 'Mistakes ÷ chats checked × 100. Compares busy and quiet agents or teams fairly.'],
      ['Pass rate', 'Chats with no confirmed mistake ÷ chats checked.'],
      ['Internal / Outsource', 'Set per agent in Agents & Teams (Edit). An agent without a type shows under All only.'],
      ['Previous period', 'The same number of days just before this period; ▲▼ compare with it.'],
    ],
    footer: (g: string) => `Source: HeyVIP QA system (ICX Genie chats and QA reviews). Generated ${g}.`,
    sub: (from: string, to: string, cur: string) => `${cur} · ${from} – ${to} · GMT+8`,
    allCurrencies: 'All currencies',
  },
  zh: {
    kindLabel: 'QA 错误报告',
    kinds: { daily: '日报', weekly: '周报', monthly: '月报', custom: '自订' } as Record<ReportKind, string>,
    vsPrev: { daily: '比前一天', weekly: '比上周', monthly: '比上月', custom: '比上一期' } as Record<ReportKind, string>,
    noPrior: 'no prior data',
    chatsChecked: '检查的 chat',
    chatsExplain: '从 ICX 读到并经 QA 规则检查的客服 chat（只有机器人的 chat 不算）。',
    mistakes: '错误',
    mistakesExplain: '审核人员确认的错误。驳回的和还没审核的都不算。',
    per100: (v: string) => `每 100 个 chat ${v} 个`,
    per100Short: '每 100',
    rejected: '驳回',
    rejectedExplain: '审核人员驳回（不是错误）的记录，原因见错误记录。',
    rejectedNote: '不是错误：不计算',
    pending: '待审核',
    pendingExplain: '本期还没人确认或驳回的记录，确认后才计算。',
    pendingNote: '等待审核',
    totalFound: '找到的总数',
    accuracyCol: '准确率',
    foundExplain: '本期找到的全部：已确认 + 已驳回 + 待审核（系统找到的或人手加的）。',
    inChats: (n: string) => `检查了 ${n} 个 chat`,
    reviewedLabel: '已审核',
    reviewedExplain: '已确认 + 已驳回。',
    progress: (v: string) => `审核进度 ${v}`,
    confirmedLabel: '确认的错误',
    sevLine: (c: string, m: string, n: string) => `Critical ${c} · Major ${m} · Minor ${n}`,
    accuracy: (v: string) => `准确率 ${v}（确认 ÷ 已审核）`,
    ofFound: (v: string) => `占找到的 ${v}`,
    per100Card: '每 100 个 chat 的错误',
    per100Note: (m: string, c: string) => `${c} 个 chat 中 ${m} 个`,
    passRate: '通过率',
    passExplain: '没有确认错误的 chat ÷ 检查的 chat。',
    affected: (n: string) => `${n} 个 chat 有错误`,
    f1: (c: string, m: string, p: string, r: string, w: string, t: string) => `检查 ${c} 个 chat，找到 ${t} 个：确认错误 ${m} 个（每 100 个 chat ${p} 个），驳回 ${r} 个，待审核 ${w} 个。`,
    fPass: (v: string) => `通过率 ${v}。`,
    fRule: (r: string, n: number) => `最常见的错误：${r}（${n} 个）。`,
    fAgent: (a: string, n: number) => `错误最多：${a}（${n} 个）。`,
    fTypes: (o: string, i: string) => `外包每 100 个 chat ${o} 个错误；内部 ${i} 个。`,
    fNoMistake: '本期没有确认的错误。',
    fUnset: (n: number) => `有 ${n} 位客服还没设定内部 / 外包（Agents & Teams → Edit），只会出现在「全部」。`,
    fTrunc: '只列出最近 5,000 条已审核记录；要看完整记录请选较短的期间。',
    trend: '每日错误',
    trendIntro: '每天的发现数（按 chat 日期）。找到的总数 = 待审核 + 已确认 + 已驳回；准确率 = 已确认 ÷ 已审核；Critical / Major / Minor 只算已确认的错误。',
    trendBusiest: (d: string, n: number) => `错误最多的一天：${d}（${n} 个）。`,
    seriesMistakes: '错误',
    seriesRejected: '驳回',
    types: '内部 vs 外包',
    typesIntro: '用「每 100 个 chat 的错误数」比较，人数不同的团队也能公平比较。',
    byCurrency: '按币种和团队类型',
    currency: '币种',
    teamType: '内部 / 外包',
    notSet: '未设定',
    chats: 'Chat 数',
    rules: '按规则',
    rulesIntro: '哪些 SOP 规则最常被违反。已确认 = 错误；已驳回 = 审核人员判定不是错误（准确率低表示这条规则可能需要调整）。占比只算已确认的错误。',
    rejectRate: '驳回率',
    rulesTop: (r: string, p: string) => `${r} 占全部错误的 ${p}。`,
    brands: '按品牌',
    brandsIntro: '每个品牌的发现数，以及每个品牌每天的确认错误。',
    byBrand: '按品牌',
    brandPerDay: '每天各品牌的错误（已确认）',
    brand_: '品牌',
    total: '合计',
    noBrand: '无品牌',
    brandsTop: (b: string, n: string, p: string) => `${b} 的错误最多：${n} 个（占全部 ${p}）。`,
    byRule: '按规则',
    rule: '规则',
    code: '编号',
    severity: '严重程度',
    share: '占比',
    bySeverity: '按严重程度',
    agents: '客服',
    agentsIntro: '每位客服的发现数：找到的总数、待审核、已确认和已驳回。',
    agentsHint: '点击客服可看他的所有记录。',
    agentSearch: '搜索客服或团队',
    agent: '客服',
    team: '团队',
    noAgents: '本期没有客服有 chat。',
    log: '错误记录',
    logIntro: '本期所有确认的错误和驳回的记录，含审核人员和驳回原因。点「打开」会在 QA 系统打开该 chat（需要登录）。',
    logSearch: '搜索客服、规则或原因',
    allStatuses: '全部状态',
    statusLabel: '状态',
    date: '日期',
    review: '审核',
    reason: '原因',
    reviewedBy: '审核人员',
    chat: 'Chat',
    open: '打开',
    brand: '品牌',
    confirmed: '已确认',
    rejectedPill: '已驳回',
    rejectedBecause: (c: string) => `驳回原因：${c}`,
    noFindings: '没有记录。',
    sev: { critical: 'Critical', major: 'Major', minor: 'Minor', opportunity_for_improvement: 'Opportunity' } as Record<string, string>,
    glossary: [
      ['检查的 chat', '从 ICX 读到并经 QA 规则检查的客服 chat，按 chat 日期。只有机器人的 chat 不算。'],
      ['错误', '最新审核结果是「确认」的记录。先确认后驳回的不算。'],
      ['驳回', '审核人员驳回的记录；在错误记录里显示原因，不计算。'],
      ['待审核', '还没人确认或驳回的记录；确认后才计算。'],
      ['每 100 个 chat', '错误 ÷ 检查的 chat × 100，用来公平比较忙和不忙的客服或团队。'],
      ['通过率', '没有确认错误的 chat ÷ 检查的 chat。'],
      ['内部 / 外包', '在 Agents & Teams 按客服设定（Edit）。没设定的客服只出现在「全部」。'],
      ['上一期', '这一期之前相同天数的期间；▲▼ 就是和它比较。'],
    ],
    footer: (g: string) => `资料来源：HeyVIP QA 系统（ICX Genie chat 与 QA 审核）。生成时间 ${g}。`,
    sub: (from: string, to: string, cur: string) => `${cur} · ${from} – ${to} · GMT+8`,
    allCurrencies: '全部币种',
  },
};

// ------------------------------------------------------------------ helpers
const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function dayShort(d: string, lang: Lang) {
  const [, m, day] = d.split('-').map(Number);
  return lang === 'zh' ? `${m}/${day}` : `${day} ${MONTHS[m! - 1]}`;
}
function dayLong(d: string, lang: Lang) {
  const [y, m, day] = d.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, day!)).getUTCDay();
  return lang === 'zh' ? `${y}年${m}月${day}日 ${DOW_ZH[dow]}` : `${DOW_EN[dow]}, ${day} ${MONTHS[m! - 1]} ${y}`;
}
function daysOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86_400_000) out.push(new Date(ms).toISOString().slice(0, 10));
  return out;
}
export function periodLabel(kind: ReportKind, from: string, to: string, lang: Lang): string {
  const [y, m] = from.split('-').map(Number);
  if (kind === 'monthly') return lang === 'zh' ? `${y}年${m}月` : `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m! - 1]} ${y}`;
  if (kind === 'daily') return dayLong(from, lang);
  return from === to ? dayLong(from, lang) : `${dayShort(from, lang)} – ${dayShort(to, lang)} ${to.slice(0, 4)}`;
}
function delta(cur: number, prev: number, lowerIsBetter: boolean, label: string, noPrior: string, points = false): Delta {
  if (!prev && !points) return { text: noPrior, tone: 'n', dir: 'flat', label };
  const ch = points ? (cur - prev) * 100 : ((cur - prev) / prev) * 100;
  if (Math.abs(ch) < 0.05) return { text: points ? '0.0 pts' : '0.0%', tone: 'n', dir: 'flat', label };
  const up = ch > 0;
  return { text: points ? `${Math.abs(ch).toFixed(1)} pts` : `${Math.abs(ch).toFixed(1)}%`, tone: up === !lowerIsBetter ? 'g' : 'b', dir: up ? 'up' : 'down', label };
}
const SEV_PILL: Record<string, string> = { critical: 'pill-bad', major: 'pill-warn', minor: 'pill-minor', opportunity_for_improvement: 'pill-ofi' };
const SEV_ORDER = ['critical', 'major', 'minor', 'opportunity_for_improvement'];

// ------------------------------------------------------------------ model
function teamModel(d: QaReportData, o: ReportOptions, lang: Lang, key: TeamKey) {
  const w = L[lang];
  const teamById = new Map(d.teams.map((x) => [x.id, x]));
  const agentById = new Map(d.agents.map((x) => [x.id, x]));
  // Internal / Outsource is set per agent (Agents & Teams → Edit).
  const typeOf = (agentId: string) => agentById.get(agentId)?.agentType ?? null;
  const inTeam = (agentId: string) => key === 'all' || typeOf(agentId) === (key === 'Internal' ? 'internal' : 'outsource');
  const akey = (agentId: string, teamId: string | null) => `${agentId}|${teamId ?? ''}`;
  const label = w.vsPrev[o.kind];

  const chats = d.chats.filter((c) => inTeam(c.agentId));
  const fs = d.findings.filter((f) => inTeam(f.agentId));
  const conf = fs.filter((f) => f.decision === 'confirmed');
  const rej = fs.filter((f) => f.decision === 'rejected');
  const pend = d.pending.filter((p) => inTeam(p.agentId)).reduce((a, p) => a + p.n, 0);
  const nChats = chats.reduce((a, c) => a + c.n, 0);
  const affected = new Set(conf.map((f) => f.chatId)).size;
  const pass = nChats ? 1 - affected / nChats : 0;
  const per100 = nChats ? (conf.length / nChats) * 100 : 0;
  const pChats = d.prevChats.filter((c) => inTeam(c.agentId)).reduce((a, c) => a + c.n, 0);
  const pf = d.prevFindings.filter((p) => inTeam(p.agentId));
  const pConf = pf.reduce((a, p) => a + p.confirmed, 0);
  const pAff = pf.reduce((a, p) => a + p.chatsWithMistake, 0);
  const pPass = pChats ? 1 - pAff / pChats : 0;
  const pPer100 = pChats ? (pConf / pChats) * 100 : 0;

  const found = conf.length + rej.length + pend;
  // The same review numbers for every table: found = pending + confirmed + rejected;
  // Critical / Major / Minor count confirmed mistakes.
  const pendRows = d.pending.filter((p) => inTeam(p.agentId));
  type Tally = { found: number; pending: number; confirmed: number; rejected: number; critical: number; major: number; minor: number };
  const tally = (keyF: (x: { date: string; agentId: string; teamId: string | null; ruleCode: string; brand: string | null; severity: string }) => string | undefined) => {
    const m = new Map<string, Tally>();
    const at = (k: string) => {
      let v = m.get(k);
      if (!v) m.set(k, (v = { found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 }));
      return v;
    };
    for (const f of [...conf, ...rej]) {
      const k = keyF({ date: f.date, agentId: f.agentId, teamId: f.teamId, ruleCode: f.ruleCode, brand: f.brand, severity: f.severity });
      if (k === undefined) continue;
      const v = at(k);
      v.found++;
      if (f.decision === 'confirmed') {
        v.confirmed++;
        if (f.severity === 'critical' || f.severity === 'major' || f.severity === 'minor') v[f.severity]++;
      } else v.rejected++;
    }
    for (const p of pendRows) {
      const k = keyF({ date: p.date ?? '', agentId: p.agentId, teamId: p.teamId, ruleCode: p.ruleCode ?? '', brand: p.brand ?? null, severity: p.severity ?? '' });
      if (k === undefined) continue;
      const v = at(k);
      v.found += p.n;
      v.pending += p.n;
    }
    return m;
  };
  const accOf = (v: Tally) => (v.confirmed + v.rejected ? v.confirmed / (v.confirmed + v.rejected) : null);
  /** Columns and cells of the review numbers, in one order everywhere. */
  const reviewCols = (sev: boolean) => [
    { label: w.totalFound, right: true },
    { label: w.pending, right: true },
    { label: w.confirmed, right: true },
    { label: w.rejectedPill, right: true },
    { label: w.accuracyCol, right: true },
    ...(sev ? [{ label: w.sev.critical ?? 'Critical', right: true }, { label: w.sev.major ?? 'Major', right: true }, { label: w.sev.minor ?? 'Minor', right: true }] : []),
  ];
  const reviewCells = (v: Tally, sev: boolean): Cell[] => {
    const a = accOf(v);
    const n = (x: number) => ({ t: x ? fmt(x) : '0', v: x, c: x ? '' : 'muted' });
    return [
      { t: fmt(v.found), v: v.found, c: 'strong' },
      n(v.pending),
      n(v.confirmed),
      n(v.rejected),
      { t: a == null ? '–' : `${Math.round(a * 100)}%`, v: a ?? -1 },
      ...(sev ? [n(v.critical), n(v.major), n(v.minor)] : []),
    ];
  };
  const rev = conf.length + rej.length;
  const sevN = (x: string) => fmt(conf.filter((f) => f.severity === x).length);
  const pctOf = (a: number, b: number) => (b ? pct(a / b) : '—');
  // The same six numbers, names and order as "QA overview" in the system.
  const summary = [
    { label: w.totalFound, value: fmt(found), deltas: [], note: w.inChats(fmt(nChats)), jump: o.sections.includes('trend') ? 'trend' : undefined, explain: w.foundExplain },
    { label: w.pending, value: fmt(pend), deltas: [], note: w.ofFound(pctOf(pend, found)), explain: w.pendingExplain },
    { label: w.reviewedLabel, value: fmt(rev), deltas: [], note: w.progress(pctOf(rev, found)), jump: o.sections.includes('log') ? 'log' : undefined, explain: w.reviewedExplain },
    {
      label: w.confirmedLabel,
      value: fmt(conf.length),
      deltas: [delta(conf.length, pConf, true, label, w.noPrior)],
      note: w.sevLine(sevN('critical'), sevN('major'), sevN('minor')),
      jump: o.sections.includes('rules') ? 'rules' : undefined,
      explain: w.mistakesExplain,
    },
    { label: w.rejected, value: fmt(rej.length), deltas: [], note: w.accuracy(pctOf(conf.length, rev)), jump: o.sections.includes('log') ? 'log' : undefined, explain: w.rejectedExplain },
    {
      label: w.per100Card,
      value: nChats ? per100.toFixed(2) : '—',
      deltas: pChats ? [delta(per100, pPer100, true, label, w.noPrior)] : [delta(0, 0, true, label, w.noPrior)],
      note: w.per100Note(fmt(conf.length), fmt(nChats)),
      explain: lang === 'zh' ? '确认错误 ÷ 检查的 chat × 100。' : 'Confirmed mistakes ÷ chats checked × 100.',
    },
  ];
  // Per rule / per agent counts.
  const byRule = new Map<string, { title: string; code: string; sev: string; n: number }>();
  for (const f of conf) {
    const r = byRule.get(f.ruleCode) ?? { title: f.title, code: f.ruleCode, sev: f.severity, n: 0 };
    r.n++;
    byRule.set(f.ruleCode, r);
  }
  const rules = [...byRule.values()].sort((a, b) => b.n - a.n || a.title.localeCompare(b.title));
  // The same, with rejected findings too (a rule rejected often may need fixing).
  const byRuleAll = new Map<string, { title: string; code: string; sev: string; n: number; rj: number }>();
  for (const f of [...conf, ...rej]) {
    const r = byRuleAll.get(f.ruleCode) ?? { title: f.title, code: f.ruleCode, sev: f.severity, n: 0, rj: 0 };
    if (f.decision === 'confirmed') r.n++;
    else r.rj++;
    byRuleAll.set(f.ruleCode, r);
  }
  const rulesAll = [...byRuleAll.values()].sort((a, b) => b.n - a.n || b.rj - a.rj || a.title.localeCompare(b.title));
  const agentName = (id: string) => agentById.get(id)?.name ?? id;
  const perAgent = new Map<string, { agentId: string; teamId: string | null; chats: number; conf: number; rej: number; pend: number }>();
  const ag = (agentId: string, teamId: string | null) => {
    const k = akey(agentId, teamId);
    let a = perAgent.get(k);
    if (!a) perAgent.set(k, (a = { agentId, teamId, chats: 0, conf: 0, rej: 0, pend: 0 }));
    return a;
  };
  for (const c of chats) ag(c.agentId, c.teamId).chats += c.n;
  for (const f of fs) f.decision === 'confirmed' ? ag(f.agentId, f.teamId).conf++ : ag(f.agentId, f.teamId).rej++;
  for (const p of d.pending) if (inTeam(p.agentId)) ag(p.agentId, p.teamId).pend += p.n;
  const top = [...perAgent.values()].sort((a, b) => b.conf - a.conf)[0];

  const findings: string[] = [w.f1(fmt(nChats), fmt(conf.length), per100.toFixed(1), fmt(rej.length), fmt(pend), fmt(conf.length + rej.length + pend))];
  if (nChats) findings.push(w.fPass(pct(pass)));
  if (rules[0]) findings.push(w.fRule(rules[0].title, rules[0].n));
  else findings.push(w.fNoMistake);
  if (top && top.conf) findings.push(w.fAgent(agentName(top.agentId), top.conf));
  if (key === 'all') {
    const rate = (type: 'internal' | 'outsource') => {
      const c = d.chats.filter((x) => typeOf(x.agentId) === type).reduce((a, x) => a + x.n, 0);
      const m = d.findings.filter((x) => x.decision === 'confirmed' && typeOf(x.agentId) === type).length;
      return c ? ((m / c) * 100).toFixed(1) : null;
    };
    const oi = rate('outsource');
    const ii = rate('internal');
    if (oi !== null && ii !== null) findings.push(w.fTypes(oi, ii));
    const unset = new Set(d.chats.filter((x) => !typeOf(x.agentId)).map((x) => x.agentId)).size;
    if (unset) findings.push(w.fUnset(unset));
  }
  if (d.truncated) findings.push(w.fTrunc);

  const sections: unknown[] = [];
  const days = daysOf(d.range.from, d.range.to);
  if (o.sections.includes('trend') && days.length > 1) {
    const perDay = (dec: string) => days.map((day) => fs.filter((f) => f.date === day && f.decision === dec).length);
    const m = perDay('confirmed');
    const best = m.indexOf(Math.max(...m));
    sections.push({
      id: 'trend',
      title: w.trend,
      intro: w.trendIntro,
      findings: m[best] ? [w.trendBusiest(dayLong(days[best]!, lang), m[best]!)] : [],
      tiles: [],
      chart: {
        title: w.trend,
        labels: days.map((x) => dayShort(x, lang)),
        long: days.map((x) => dayLong(x, lang)),
        series: [
          { name: w.seriesMistakes, color: '#2563eb', values: m },
          { name: w.seriesRejected, color: '#9ca3af', values: perDay('rejected') },
          { name: w.pending, color: '#f5b041', values: days.map((day) => pendRows.filter((p) => p.date === day).reduce((a, p) => a + p.n, 0)) },
        ],
      },
      tables: [
        {
          id: 'perday',
          title: w.trend,
          cols: [{ label: w.date }, ...reviewCols(true)],
          rows: (() => {
            const t = tally((x) => x.date);
            return days.map((day) => ({ cells: [{ t: dayShort(day, lang), v: day }, ...reviewCells(t.get(day) ?? { found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 }, true)] }));
          })(),
        },
      ],
    });
  }
  if (o.sections.includes('types') && o.team === 'all') {
    const rows: Table['rows'] = [];
    const curs = [...new Set(d.teams.map((x) => x.workspace ?? '—'))].sort();
    const types: ('internal' | 'outsource' | null)[] = key === 'all' ? ['internal', 'outsource', null] : [key === 'Internal' ? 'internal' : 'outsource'];
    for (const cur of curs)
      for (const ty of types) {
        const inIt = (teamId: string | null, agentId: string) => (teamById.get(teamId ?? '')?.workspace ?? '—') === cur && typeOf(agentId) === ty;
        const c = d.chats.filter((x) => inIt(x.teamId, x.agentId)).reduce((a, x) => a + x.n, 0);
        if (!c) continue;
        const ms = d.findings.filter((x) => x.decision === 'confirmed' && inIt(x.teamId, x.agentId));
        const aff = new Set(ms.map((x) => x.chatId)).size;
        const tyText = ty === 'internal' ? t(lang, 'Internal') : ty === 'outsource' ? t(lang, 'Outsource') : w.notSet;
        rows.push({
          cells: [
            { t: cur, v: cur, c: 'strong' },
            { t: tyText, v: tyText },
            { t: fmt(c), v: c },
            { t: fmt(ms.length), v: ms.length },
            { t: ((ms.length / c) * 100).toFixed(2), v: (ms.length / c) * 100 },
            { t: pct(1 - aff / c), v: 1 - aff / c },
          ],
        });
      }
    sections.push({
      id: 'types',
      title: w.types,
      intro: w.typesIntro,
      findings: [],
      tiles: [],
      tables: [
        {
          id: 'io',
          title: w.byCurrency,
          cols: [{ label: w.currency }, { label: w.teamType }, { label: w.chats, right: true }, { label: w.mistakes, right: true }, { label: w.per100Short, right: true }, { label: w.passRate, right: true }],
          rows,
        },
      ],
    });
  }
  if (o.sections.includes('rules')) {
    const total = conf.length || 1;
    sections.push({
      id: 'rules',
      title: w.rules,
      intro: w.rulesIntro,
      findings: rules[0] ? [w.rulesTop(rules[0].title, `${Math.round((rules[0].n / total) * 100)}%`)] : [],
      tiles: [],
      tables: [
        {
          id: 'byrule',
          title: w.byRule,
          search: undefined,
          // One rule has one severity: no Critical / Major / Minor split here.
          cols: [{ label: w.rule }, { label: w.code }, { label: w.severity }, ...reviewCols(false), { label: w.share, right: true }],
          rows: (() => {
            const t = tally((x) => x.ruleCode);
            const info = new Map(rulesAll.map((r) => [r.code, r]));
            for (const p of pendRows) if (p.ruleCode && !info.has(p.ruleCode)) info.set(p.ruleCode, { title: d.ruleTitles?.[p.ruleCode] ?? p.ruleCode, code: p.ruleCode, sev: p.severity ?? 'minor', n: 0, rj: 0 });
            return [...t.entries()]
              .sort((a, b) => b[1].confirmed - a[1].confirmed || b[1].found - a[1].found)
              .map(([code, v]) => {
                const r = info.get(code) ?? { title: code, code, sev: 'minor', n: 0, rj: 0 };
                return {
                  cells: [
                    { t: r.title, v: r.title, c: 'strong' },
                    { t: r.code, v: r.code, c: 'mono' },
                    { t: w.sev[r.sev] ?? r.sev, v: SEV_ORDER.indexOf(r.sev), c: SEV_PILL[r.sev] },
                    ...reviewCells(v, false),
                    { t: `${Math.round((v.confirmed / total) * 100)}%`, v: v.confirmed / total },
                  ],
                };
              });
          })(),
        },
        {
          id: 'bysev',
          title: w.bySeverity,
          cols: [{ label: w.severity }, ...reviewCols(false)],
          rows: (() => {
            const t = tally((x) => x.severity);
            const zero = { found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 };
            return SEV_ORDER.filter((x) => t.get(x)?.found || x !== 'opportunity_for_improvement').map((x) => ({ cells: [{ t: w.sev[x] ?? x, v: SEV_ORDER.indexOf(x), c: SEV_PILL[x] }, ...reviewCells(t.get(x) ?? zero, false)] }));
          })(),
        },
      ],
    });
  }

  const link = (f: QaReportData['findings'][number]) => `${o.origin}/monitoring/${encodeURIComponent(f.chatId)}?seq=${f.seq}`;
  const reviewCell = (f: QaReportData['findings'][number]): Cell =>
    f.decision === 'confirmed' ? { t: w.confirmed, v: w.confirmed, c: 'pill-good' } : { t: w.rejectedPill, v: w.rejectedPill, c: 'pill-bad' };
  const reasonText = (f: QaReportData['findings'][number]) => (f.decision === 'rejected' && f.comment ? `${f.reason} (${w.rejectedBecause(f.comment)})` : f.reason);
  const teamName = (teamId: string | null) => {
    const tm = teamById.get(teamId ?? '');
    return tm ? `${tm.name}${tm.workspace ? ` · ${tm.workspace}` : ''}` : '—';
  };
  const typeText = (agentId: string) => {
    const ty = typeOf(agentId);
    return ty === 'internal' ? t(lang, 'Internal') : ty === 'outsource' ? t(lang, 'Outsource') : w.notSet;
  };

  const agents: Record<string, unknown> = {};
  if (o.sections.includes('brands')) {
    const total = conf.length || 1;
    const name = (b: string | null) => (b && b.trim()) || w.noBrand;
    const byBrand = new Map<string, { chats: number; n: number; rj: number; perDay: Map<string, number> }>();
    const entry = (k: string) => {
      const r = byBrand.get(k) ?? { chats: 0, n: 0, rj: 0, perDay: new Map<string, number>() };
      byBrand.set(k, r);
      return r;
    };
    // Every brand the team's agents had chats with, also those without mistakes.
    for (const b of d.brandChats ?? []) if (inTeam(b.agentId)) entry(name(b.brand)).chats += Number(b.n) || 0;
    for (const f of [...conf, ...rej]) {
      const k = name(f.brand);
      const r = entry(k);
      if (f.decision === 'confirmed') {
        r.n++;
        r.perDay.set(f.date, (r.perDay.get(f.date) ?? 0) + 1);
      } else r.rj++;
      byBrand.set(k, r);
    }
    for (const p of pendRows) if (p.brand !== undefined) entry(name(p.brand));
    const bt = tally((x) => name(x.brand));
    const zeroT = { found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 };
    const brands = [...byBrand.entries()].sort((a, b) => b[1].n - a[1].n || b[1].rj - a[1].rj || b[1].chats - a[1].chats || a[0].localeCompare(b[0]));
    const shown = brands;
    const top = shown[0];
    sections.push({
      id: 'brands',
      title: w.brands,
      intro: w.brandsIntro,
      findings: top ? [w.brandsTop(top[0], fmt(top[1].n), `${Math.round((top[1].n / total) * 100)}%`)] : [],
      tiles: [],
      tables: [
        {
          id: 'bybrand',
          title: w.byBrand,
          cols: [{ label: w.brand_ }, ...(d.brandChats ? [{ label: w.chats, right: true }] : []), ...reviewCols(true), { label: w.share, right: true }],
          rows: brands.map(([b, r]) => ({
            cells: [
              { t: b, v: b, c: 'strong' },
              ...(d.brandChats ? [{ t: fmt(r.chats), v: r.chats }] : []),
              ...reviewCells(bt.get(b) ?? zeroT, true),
              { t: `${Math.round((r.n / total) * 100)}%`, v: r.n / total },
            ],
          })),
        },
        ...(shown.length && days.length > 1
          ? [
              {
                id: 'brandday',
                title: w.brandPerDay,
                cols: [{ label: w.date }, ...shown.map(([b]) => ({ label: b, right: true })), { label: w.total, right: true }],
                rows: days.map((day) => {
                  const ns = shown.map(([, r]) => r.perDay.get(day) ?? 0);
                  const sum = ns.reduce((a, b) => a + b, 0);
                  return {
                    cells: [
                      { t: dayShort(day, lang), v: day },
                      ...ns.map((n) => ({ t: n ? fmt(n) : '–', v: n, c: n ? '' : 'muted' })),
                      { t: fmt(sum), v: sum, c: 'strong' },
                    ],
                  };
                }),
              },
            ]
          : []),
      ],
    });
  }
  if (o.sections.includes('agents')) {
    const list = [...perAgent.values()].filter((a) => a.chats || a.conf || a.rej || a.pend);
    const at = tally((x) => akey(x.agentId, x.teamId));
    const zeroA = { found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 };
    const rows = list
      .map((a) => {
        const p = a.chats ? (a.conf / a.chats) * 100 : 0;
        const k = akey(a.agentId, a.teamId);
        const mine = fs.filter((f) => f.agentId === a.agentId && (f.teamId ?? '') === (a.teamId ?? ''));
        const mineRules = new Map<string, number>();
        for (const f of mine) if (f.decision === 'confirmed') mineRules.set(f.title, (mineRules.get(f.title) ?? 0) + 1);
        agents[k] = {
          key: k,
          id: teamName(a.teamId),
          name: agentName(a.agentId),
          team: typeText(a.agentId),
          status: { t: '', c: '' },
          tiles: [
            { label: w.chatsChecked, value: fmt(a.chats), deltas: [] },
            { label: w.mistakes, value: fmt(a.conf), deltas: [], note: w.per100(p.toFixed(1)) },
            { label: w.rejected, value: fmt(a.rej), deltas: [] },
            { label: w.pending, value: fmt(a.pend), deltas: [] },
          ],
          weeks: {
            id: `w-${k}`,
            title: w.byRule,
            cols: [{ label: w.rule }, { label: w.mistakes, right: true }],
            rows: [...mineRules.entries()].sort((x, y) => y[1] - x[1]).map(([r, n]) => ({ cells: [{ t: r, v: r }, { t: fmt(n), v: n }] })),
          },
          mistakes: {
            id: `m-${k}`,
            title: t(lang, 'Findings'),
            empty: w.noFindings,
            cols: [{ label: w.date }, { label: w.rule }, { label: w.severity }, { label: w.review }, { label: w.reason }, { label: w.chat }],
            rows: mine.map((f) => ({
              cells: [
                { t: dayShort(f.date, lang), v: f.date },
                { t: f.title, v: f.title },
                { t: w.sev[f.severity] ?? f.severity, v: SEV_ORDER.indexOf(f.severity), c: SEV_PILL[f.severity] },
                reviewCell(f),
                { t: reasonText(f), v: reasonText(f), c: 'wrap' },
                { t: w.open, v: '', href: link(f) },
              ],
            })),
          },
        };
        return {
          agent: k,
          p,
          cells: [
            { t: agentName(a.agentId), v: agentName(a.agentId), c: 'strong' },
            { t: teamName(a.teamId), v: teamName(a.teamId) },
            { t: typeText(a.agentId), v: typeText(a.agentId) },
            { t: fmt(a.chats), v: a.chats },
            ...reviewCells(at.get(k) ?? zeroA, true),
          ] as Cell[],
          conf: (at.get(k) ?? zeroA).confirmed,
          found: (at.get(k) ?? zeroA).found,
        };
      })
      .sort((x, y) => y.conf - x.conf || y.found - x.found || y.p - x.p);
    sections.push({
      id: 'agents',
      title: w.agents,
      intro: w.agentsIntro,
      hint: w.agentsHint,
      findings: [],
      tiles: [],
      tables: [
        {
          id: 'ag',
          title: w.agents,
          search: w.agentSearch,
          empty: w.noAgents,
          cols: [
            { label: w.agent },
            { label: w.team },
            { label: w.teamType },
            { label: w.chats, right: true },
            ...reviewCols(true),
          ],
          rows: rows.map(({ agent, cells }) => ({ agent, cells })),
        },
      ],
    });
  }
  if (o.sections.includes('log')) {
    sections.push({
      id: 'log',
      title: w.log,
      intro: w.logIntro,
      findings: [],
      tiles: [],
      tables: [
        {
          id: 'loglist',
          title: t(lang, 'Findings'),
          search: w.logSearch,
          status: { label: w.statusLabel, options: [{ v: '', t: w.allStatuses }, { v: 'confirmed', t: w.confirmed }, { v: 'rejected', t: w.rejectedPill }] },
          empty: w.noFindings,
          cols: [
            { label: w.date },
            { label: w.agent },
            { label: w.brand },
            { label: w.rule },
            { label: w.severity },
            { label: w.review },
            { label: w.reason },
            { label: w.reviewedBy },
            { label: w.chat },
          ],
          rows: fs.map((f) => ({
            st: f.decision,
            cells: [
              { t: dayShort(f.date, lang), v: f.date },
              { t: agentName(f.agentId), v: agentName(f.agentId), c: 'strong' },
              { t: f.brand ?? '—', v: f.brand ?? '' },
              { t: f.title, v: f.title },
              { t: w.sev[f.severity] ?? f.severity, v: SEV_ORDER.indexOf(f.severity), c: SEV_PILL[f.severity] },
              reviewCell(f),
              { t: reasonText(f), v: reasonText(f), c: 'wrap' },
              { t: f.reviewer ?? '—', v: f.reviewer ?? '' },
              { t: w.open, v: '', href: link(f) },
            ],
          })),
        },
      ],
    });
  }
  return { summary, findings, sections, agents };
}

const TEAM_KEYS: TeamKey[] = ['all', 'Internal', 'Outsource'];

function fmtGenerated(iso: string) {
  const d = new Date(Date.parse(iso) + 8 * 3_600_000);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} GMT+8`;
}

export function buildModel(d: QaReportData, o: ReportOptions, lang: Lang) {
  const w = L[lang];
  const period = periodLabel(o.kind, d.range.from, d.range.to, lang);
  const teams: Record<string, unknown> = {};
  // Only Internal (or Outsource): the other agents' data is not in the file at all.
  const keys: TeamKey[] = o.team === 'all' ? TEAM_KEYS : [o.team];
  for (const k of keys) teams[k] = teamModel(d, o, lang, k);
  const ui: Record<string, string> = {};
  if (lang === 'zh') Object.assign(ui, ZH);
  return {
    kind: o.kind,
    lang,
    title: `HeyVIP ${w.kindLabel} · ${period}`,
    kindLabel: `${w.kindLabel} · ${w.kinds[o.kind]}`,
    period,
    subtitle: w.sub(d.range.from, d.range.to, d.workspace ?? w.allCurrencies),
    generated: fmtGenerated(d.generatedAt),
    footer: w.footer(fmtGenerated(d.generatedAt)),
    teams,
    teamOrder: keys,
    initialTeam: keys[0],
    glossary: o.sections.includes('glossary') ? w.glossary.map(([term, text]) => ({ term, text })) : [],
    ui,
  };
}

/** Switches EN / 中文 inside the downloaded file (both models are in it), keeping the chosen team. */
const LANG_SWITCH = `(function(){
var M=JSON.parse(document.getElementById('models').textContent),cur=M.initial;
function team(){var b=document.querySelector('.seg button.on');return b&&b.getAttribute('data-team')}
function render(lang,keepTeam){var m=M[lang];if(keepTeam)m.initialTeam=keepTeam;var old=document.getElementById('app'),n=document.createElement('div');n.id='app';old.parentNode.replaceChild(n,old);
document.documentElement.lang=lang==='zh'?'zh-Hans':'en';document.title=m.title;cur=lang;window.__qaRender(m);addSwitch()}
function addSwitch(){var side=document.querySelector('.side');if(!side||side.querySelector('.lang'))return;var d=document.createElement('div');d.className='lang';
d.innerHTML='<div class="nl">'+(cur==='zh'?'语言':'Language')+'</div><div class="seg"><button type="button" data-lang="en" class="'+(cur==='en'?'on':'')+'">EN</button><button type="button" data-lang="zh" class="'+(cur==='zh'?'on':'')+'">中文</button></div>';
var a=side.querySelector('.actions');side.insertBefore(d,a||null)}
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-lang]');if(!b)return;var l=b.getAttribute('data-lang');if(l!==cur)render(l,team())});
new MutationObserver(function(){addSwitch()}).observe(document.body,{childList:true,subtree:true});
render(cur)})();`;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const jsonInHtml = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** The whole downloadable report: one self-contained HTML file. */
/**
 * Adds the Status drop-down (All / Confirmed / Rejected) to tables that have \`status\`: drawn beside the
 * search, kept in the table's state, applied with the search. Each change is checked: if the template
 * ever changes, the report still works, only without the drop-down.
 */
function withStatusFilter(src: string): string {
  const parts: [string, string][] = [
    // Filter: after the search, keep rows of the chosen status.
    [
      "t&&(r=r.filter(function(e){return e.cells.map(function(e){return e.t}).join(` `).toLowerCase().indexOf(t)>=0}));",
      "t&&(r=r.filter(function(e){return e.cells.map(function(e){return e.t}).join(` `).toLowerCase().indexOf(t)>=0}));var qs=n.q[`st:`+e.id];qs&&(r=r.filter(function(x){return x.st===qs}));",
    ],
    // The drop-down, before the search box.
    [
      "+(e.search?`<input type=\"search\"",
      "+(e.status?`<select class=\"q qs\" data-st=\"`+i(e.id)+`\" aria-label=\"`+i(e.status.label)+`\">`+e.status.options.map(function(o){return`<option value=\"`+i(o.v)+`\"`+((n.q[`st:`+e.id]||``)===o.v?` selected`:``)+`>`+i(o.t)+`</option>`}).join(``)+`</select>`:``)+(e.search?`<input type=\"search\"",
    ],
    // Choosing a status redraws the table.
    [
      "t&&(n.q[t]=e.target.value,v(t))}",
      "t&&(n.q[t]=e.target.value,v(t));var st=e.target.getAttribute&&e.target.getAttribute(`data-st`);st&&(n.q[`st:`+st]=e.target.value,v(st))}",
    ],
  ];
  if (!parts.every(([a]) => src.includes(a))) return src;
  return parts.reduce((acc, [a, b]) => acc.replace(a, b), src);
}

export function buildHtml(d: QaReportData, o: ReportOptions): string {
  const models = { initial: o.lang, en: buildModel(d, o, 'en'), zh: buildModel(d, o, 'zh') };
  const first = models[o.lang];
  // The pager speaks the report's language: its words come from the page language.
  const pager = REPORT_PAGER.replace("' / page</option>'", "(document.documentElement.lang==='zh-Hans'?' 条/页':' / page')+'</option>'").replace(
    "(a+1)+'–'+b+' of '+rows.length",
    "(document.documentElement.lang==='zh-Hans'?(a+1)+'–'+b+' / 共 '+rows.length:(a+1)+'–'+b+' of '+rows.length)",
  );
  const renderer = withStatusFilter(REPORT_RENDERER);
  return `<!doctype html>
<html lang="${o.lang === 'zh' ? 'zh-Hans' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(first.title)}</title>
<style>${REPORT_CSS}
.lang{margin-top:18px}
.th .qs{width:150px;margin-left:auto;background:#fff}.th .qs+.q{margin-left:0}
#s-agents td,#s-agents th button,#s-agents .thx,#s-trend td,#s-trend th button,#s-brands td,#s-brands th button{padding-left:7px;padding-right:7px}.drawer{width:min(1180px,96vw)}.drawer .wrap{min-width:320px}.drawer td{vertical-align:top}
.tw table:has(#tb-bybrand) td.r,.tw table:has(#tb-brandday) td.r,.tw table:has(#tb-bybrand) th,.tw table:has(#tb-brandday) th{text-align:center}
.pill-minor{background:#fef9c3;color:#854d0e}.pill-ofi{background:#eef2f7;color:#475569}
.tw table:has(#tb-bysev){table-layout:fixed}.tw table:has(#tb-bysev) th,#tb-bysev td,#tb-bysev td.r{text-align:center;vertical-align:middle}</style>
</head><body data-logo="${esc(REPORT_LOGO)}">
<noscript><p style="padding:24px">This report needs JavaScript. Open it in a web browser.</p></noscript>
<div id="app"></div>
<script type="application/json" id="models">${jsonInHtml(models)}</script>
<script>${renderer}</script>
<script>${LANG_SWITCH}</script>
<script>${pager}</script>
</body></html>`;
}

export function reportFileName(o: ReportOptions, d: QaReportData): string {
  const span = o.kind === 'monthly' ? d.range.from.slice(0, 7) : d.range.from === d.range.to ? d.range.from : `${d.range.from} to ${d.range.to}`;
  return `HeyVIP QA Mistake Report ${span}${d.workspace ? ` ${d.workspace}` : ''}${o.team === 'all' ? '' : ` ${o.team}`}.html`;
}
