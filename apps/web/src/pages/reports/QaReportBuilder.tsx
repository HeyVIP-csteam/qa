import { Download, Printer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert, Button } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { cn } from "../../lib/cn";
import {
  SECTION_IDS,
  buildHtml,
  reportFileName,
  type Lang,
  type QaReportData,
  type ReportKind,
  type ReportOptions,
  type SectionId,
  type TeamKey,
} from "./qa-report/model";

/**
 * QA mistake report builder: choose the period, currency, the team the report opens with, language and
 * sections; the preview on the right is exactly the file "Download HTML" saves (a self-contained page
 * with team and language switches, sortable / searchable tables and Print / PDF).
 */

const KINDS: { id: ReportKind; label: string }[] = [
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "custom", label: "Custom" },
];
const SECTION_LABELS: Record<SectionId, string> = {
  trend: "Mistakes per day",
  types: "Internal vs Outsource",
  rules: "Mistakes by rule",
  agents: "Agents",
  log: "Findings log",
  glossary: "Definitions",
};

const DAY = 86_400_000;
/** Today in GMT+8 (the business day). */
const today = () =>
  new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(Date.parse(d) + n * DAY);
const minDay = (a: string, b: string) => (a < b ? a : b);
function monthEnd(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return iso(Date.UTC(y!, m!, 0));
}

/** Period and the period it is compared with. */
function periods(
  kind: ReportKind,
  day: string,
  month: string,
  from: string,
  to: string,
) {
  const now = today();
  if (kind === "daily")
    return {
      from: day,
      to: day,
      prevFrom: addDays(day, -1),
      prevTo: addDays(day, -1),
    };
  if (kind === "weekly") {
    const dow = (new Date(Date.parse(day)).getUTCDay() + 6) % 7; // Monday = 0
    const start = addDays(day, -dow);
    const end = minDay(addDays(start, 6), now);
    const len = Math.round((Date.parse(end) - Date.parse(start)) / DAY);
    return {
      from: start,
      to: end,
      prevFrom: addDays(start, -7),
      prevTo: addDays(start, -7 + len),
    };
  }
  if (kind === "monthly") {
    const start = `${month}-01`;
    const end = minDay(monthEnd(month), now);
    const [y, m] = month.split("-").map(Number);
    const prevMonth = iso(Date.UTC(y!, m! - 2, 1)).slice(0, 7);
    const prevStart = `${prevMonth}-01`;
    // The same days of the previous month (1–17 Dec vs 1–17 Nov), at most the whole month.
    const prevEnd = minDay(
      addDays(prevStart, Number(end.slice(8)) - 1),
      monthEnd(prevMonth),
    );
    return { from: start, to: end, prevFrom: prevStart, prevTo: prevEnd };
  }
  const f = from <= to ? from : to;
  const t = from <= to ? to : from;
  return { from: f, to: t, prevFrom: undefined, prevTo: undefined };
}

function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex gap-0.5 rounded-lg bg-slate-100 p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "flex-1 rounded-md px-2 py-1.5 text-sm",
            value === o.id
              ? "bg-brand-600 font-medium text-white shadow-sm"
              : "text-slate-700 hover:bg-white",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      {children}
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

const inputCls =
  "h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm";

export function QaReportBuilder() {
  const now = today();
  const [kind, setKind] = useState<ReportKind>("monthly");
  const [day, setDay] = useState(addDays(now, -1));
  const [month, setMonth] = useState(now.slice(0, 7));
  const [from, setFrom] = useState(addDays(now, -6));
  const [to, setTo] = useState(now);
  const [workspace, setWorkspace] = useState("");
  const [team, setTeam] = useState<TeamKey>("all");
  const [lang, setLang] = useState<Lang>("en");
  const [sections, setSections] = useState<SectionId[]>([...SECTION_IDS]);
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [data, setData] = useState<QaReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    void api<{ currencies: string[] }>("/reports/options").then(
      (r) => setCurrencies(r.currencies),
      () => undefined,
    );
  }, []);

  const p = periods(kind, day, month, from, to);
  const qs = new URLSearchParams(
    Object.entries({
      from: p.from,
      to: p.to,
      prevFrom: p.prevFrom,
      prevTo: p.prevTo,
      workspace: workspace || undefined,
    }).filter((e): e is [string, string] => !!e[1]),
  ).toString();
  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api<QaReportData>(`/reports/qa-report?${qs}`).then(
        (r) => {
          if (!live) return;
          setData(r);
          setError(null);
          setLoading(false);
        },
        (e) => {
          if (!live) return;
          setError(errorMessage(e));
          setLoading(false);
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [qs]);

  const opts: ReportOptions = {
    kind,
    sections,
    initialTeam: team,
    lang,
    origin: window.location.origin,
  };
  const html = useMemo(
    () => (data ? buildHtml(data, opts) : ""),
    [data, kind, sections.join(), team, lang],
  ); // eslint-disable-line react-hooks/exhaustive-deps

  function download() {
    if (!data) return;
    const url = URL.createObjectURL(
      new Blob([html], { type: "text/html;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = reportFileName(opts, data);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  const print = () =>
    frame.current?.contentWindow?.postMessage("heyvip-report:print", "*");
  const toggle = (s: SectionId) =>
    setSections((all) =>
      all.includes(s)
        ? all.filter((x) => x !== s)
        : SECTION_IDS.filter((x) => x === s || all.includes(x)),
    );

  return (
    <div className="flex h-full min-h-0">
      <aside
        className="w-72 shrink-0 space-y-5 overflow-y-auto border-r border-slate-200 bg-white p-5"
        aria-label="Report settings"
      >
        <div>
          <Link
            to="/reports"
            className="text-xs text-brand-700 hover:underline"
          >
            ‹ QA Reports
          </Link>
          <h1 className="mt-1 text-lg font-semibold text-slate-900">
            QA mistake report
          </h1>
          <p className="text-xs text-slate-500">
            Choose the period and what goes in; the preview is the file you
            download.
          </p>
        </div>

        <Field label="Type">
          <Seg
            label="Report type"
            value={kind}
            options={KINDS}
            onChange={setKind}
          />
        </Field>

        {kind === "monthly" && (
          <Field label="Month">
            <input
              type="month"
              className={inputCls}
              value={month}
              max={now.slice(0, 7)}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
            />
          </Field>
        )}
        {(kind === "daily" || kind === "weekly") && (
          <Field
            label={kind === "daily" ? "Day" : "Any day of the week"}
            hint={
              kind === "weekly"
                ? `Monday to Sunday: ${p.from} – ${p.to}`
                : undefined
            }
          >
            <input
              type="date"
              className={inputCls}
              value={day}
              max={now}
              onChange={(e) => e.target.value && setDay(e.target.value)}
            />
          </Field>
        )}
        {kind === "custom" && (
          <Field
            label="From – to"
            hint="Compared with the same number of days just before."
          >
            <div className="flex gap-2">
              <input
                type="date"
                aria-label="From"
                className={inputCls}
                value={from}
                max={now}
                onChange={(e) => e.target.value && setFrom(e.target.value)}
              />
              <input
                type="date"
                aria-label="To"
                className={inputCls}
                value={to}
                max={now}
                onChange={(e) => e.target.value && setTo(e.target.value)}
              />
            </div>
          </Field>
        )}

        {currencies.length > 1 && (
          <Field label="Currency">
            <Seg
              label="Currency"
              value={workspace}
              options={[
                { id: "", label: "All" },
                ...currencies.map((c) => ({ id: c, label: c })),
              ]}
              onChange={setWorkspace}
            />
          </Field>
        )}

        <Field
          label="Team the report opens with"
          hint="The file still has the All / Internal / Outsource switch."
        >
          <Seg
            label="Team the report opens with"
            value={team}
            options={[
              { id: "all", label: "All" },
              { id: "Internal", label: "Internal" },
              { id: "Outsource", label: "Outsource" },
            ]}
            onChange={setTeam}
          />
        </Field>

        <Field
          label="Language the report opens in"
          hint="The file can switch between English and 中文."
        >
          <Seg
            label="Language"
            value={lang}
            options={[
              { id: "en", label: "English" },
              { id: "zh", label: "中文" },
            ]}
            onChange={setLang}
          />
        </Field>

        <Field label="Sections">
          <div className="space-y-1">
            <label className="flex items-center gap-2 text-sm text-slate-500">
              <input type="checkbox" checked disabled /> Summary and key
              findings
            </label>
            {SECTION_IDS.map((s) => (
              <label
                key={s}
                className="flex items-center gap-2 text-sm text-slate-700"
              >
                <input
                  type="checkbox"
                  checked={sections.includes(s)}
                  onChange={() => toggle(s)}
                />{" "}
                {SECTION_LABELS[s]}
              </label>
            ))}
          </div>
        </Field>

        <div className="space-y-2">
          <Button
            variant="primary"
            className="w-full justify-center"
            onClick={download}
            disabled={!data || loading}
          >
            <Download className="size-4" /> Download HTML
          </Button>
          <Button
            className="w-full justify-center"
            onClick={print}
            disabled={!data || loading}
          >
            <Printer className="size-4" /> Print / Save as PDF
          </Button>
          <p className="text-xs text-slate-500">
            Mistakes count only findings a reviewer confirmed. "Open" links in
            the file need a sign-in to the QA system.
          </p>
        </div>
      </aside>

      <div className="relative min-w-0 flex-1 bg-slate-100 p-4">
        {error && (
          <div className="mb-3">
            <Alert>{error}</Alert>
          </div>
        )}
        {loading && (
          <div className="absolute right-7 top-7 z-10 rounded-md bg-white/90 px-3 py-1.5 text-xs text-slate-600 shadow">
            Working out the report…
          </div>
        )}
        {html ? (
          <iframe
            ref={frame}
            title="Report preview"
            srcDoc={html}
            className="h-full w-full rounded-xl border border-slate-200 bg-white"
            sandbox="allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox"
          />
        ) : (
          !error && (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              Working out the report…
            </div>
          )
        )}
      </div>
    </div>
  );
}
