/**
 * Report exports, made in the browser (no server CPU, no paid service):
 *  - Excel: a real .xlsx file (numbers stay numbers, percentages formatted).
 *  - PDF: a clean print view; the browser's "Save as PDF" keeps every script (Chinese, Hindi, Urdu …),
 *    which PDF libraries cannot do without large embedded fonts.
 */
import type { ChatRef, Kind, ReportData } from "./Reports";
import { formatCell } from "./Reports";

const fileBase = (d: ReportData) =>
  `${d.title
    .replace(/[^A-Za-z0-9 ]+/g, "")
    .replace(/\s+/g, " ")
    .trim()} ${d.range.from} to ${d.range.to}`;

export async function exportExcel(
  d: ReportData,
  filterText: string,
): Promise<void> {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  type Cell = {
    value?: string | number;
    type?: StringConstructor | NumberConstructor;
    format?: string;
    fontWeight?: "bold";
    wrap?: boolean;
  } | null;
  const cell = (v: unknown, kind: Kind, bold = false): Cell => {
    if (v === null || v === undefined || v === "") return null;
    const b = bold ? { fontWeight: "bold" as const } : {};
    if (kind === "int")
      return { value: Number(v), type: Number, format: "#,##0", ...b };
    if (kind === "pct")
      return { value: Number(v), type: Number, format: "0.0%", ...b };
    if (kind === "score")
      return { value: Number(v), type: Number, format: "0.0", ...b };
    if (kind === "chat")
      return { value: `${(v as ChatRef).label}`, type: String, ...b };
    return {
      value: String(v),
      type: String,
      wrap: String(v).length > 60,
      ...b,
    };
  };
  const site = window.location.origin;
  const hasChat = d.columns.some((c) => c.kind === "chat");
  const header: Cell[] = [
    ...d.columns.map((c) => ({
      value: c.label,
      type: String,
      fontWeight: "bold" as const,
    })),
    ...(hasChat
      ? [{ value: "Link", type: String, fontWeight: "bold" as const }]
      : []),
  ];
  const rows: Cell[][] = [
    [{ value: d.title, type: String, fontWeight: "bold" }],
    [
      {
        value: `Period: ${d.range.from} to ${d.range.to} (UTC)${filterText ? ` · ${filterText}` : ""}`,
        type: String,
      },
    ],
    ...(d.note ? [[{ value: d.note, type: String }] as Cell[]] : []),
    [],
    header,
    ...d.rows.map((r) => {
      const cells = d.columns.map((c) => cell(r[c.key], c.kind));
      const chatCol = d.columns.find((c) => c.kind === "chat");
      if (chatCol) {
        const ref = r[chatCol.key] as ChatRef;
        cells.push({
          value: `${site}/monitoring/${ref.chatId}?seq=${ref.seq}`,
          type: String,
        });
      }
      return cells;
    }),
    ...(d.totals && d.rows.length > 1
      ? [
          d.columns.map((c) =>
            d.totals![c.key] === undefined
              ? null
              : cell(d.totals![c.key], c.kind, true),
          ),
        ]
      : []),
    [],
    [
      {
        value: `Generated ${new Date(d.generatedAt).toLocaleString()} · ICX QA System`,
        type: String,
      },
    ],
  ];
  const columns = [
    ...d.columns.map((c) => ({
      width:
        c.kind === "text"
          ? c.key === "reason" || c.key === "matchedText"
            ? 50
            : 22
          : c.kind === "chat"
            ? 22
            : 13,
    })),
    ...(hasChat ? [{ width: 60 }] : []),
  ];
  await writeXlsxFile(rows as never, { columns }).toFile(`${fileBase(d)}.xlsx`);
}

const esc = (s: string) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );

export function printReport(d: ReportData, filterText: string): void {
  const num = (k: Kind) => k === "int" || k === "pct" || k === "score";
  const head = d.columns
    .map((c) => `<th class="${num(c.kind) ? "n" : ""}">${esc(c.label)}</th>`)
    .join("");
  const body = d.rows
    .map(
      (r) =>
        `<tr>${d.columns.map((c) => `<td class="${num(c.kind) ? "n" : ""}">${esc(formatCell(r[c.key], c.kind))}</td>`).join("")}</tr>`,
    )
    .join("");
  const foot =
    d.totals && d.rows.length > 1
      ? `<tr class="t">${d.columns.map((c) => `<td class="${num(c.kind) ? "n" : ""}">${d.totals![c.key] === undefined ? "" : esc(formatCell(d.totals![c.key], c.kind))}</td>`).join("")}</tr>`
      : "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileBase(d))}</title>
<style>
  @page { size: A4 ${d.columns.length > 7 ? "landscape" : "portrait"}; margin: 14mm; }
  body { font: 10pt system-ui, "Segoe UI", "Noto Sans", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; color: #191919; }
  h1 { font-size: 15pt; margin: 0 0 2pt; }
  .meta { color: #555; margin: 0 0 8pt; font-size: 9pt; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 8pt; text-transform: uppercase; letter-spacing: .03em; color: #555; border-bottom: 1.5pt solid #333; padding: 4pt; }
  td { border-bottom: .5pt solid #ddd; padding: 3.5pt 4pt; vertical-align: top; }
  .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.t td { font-weight: 600; border-top: 1.2pt solid #333; border-bottom: none; }
  thead { display: table-header-group; } tr { break-inside: avoid; }
  .foot { margin-top: 10pt; color: #777; font-size: 8pt; }
</style></head><body>
<h1>${esc(d.title)}</h1>
<p class="meta">Period: ${d.range.from} to ${d.range.to} (UTC)${filterText ? ` · ${esc(filterText)}` : ""}${d.note ? `<br>${esc(d.note)}` : ""}</p>
<table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${d.columns.length}">No data for this period.</td></tr>`}${foot}</tbody></table>
<p class="foot">Generated ${esc(new Date(d.generatedAt).toLocaleString())} · ICX QA System</p>
</body></html>`;
  const w = window.open("", "_blank", "width=1100,height=800");
  if (!w) {
    alert("Allow pop-ups for this site to print or save the report as PDF.");
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
