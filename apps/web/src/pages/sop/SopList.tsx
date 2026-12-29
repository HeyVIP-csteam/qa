import { confirmDialog } from '../../components/Feedback';
import { ChevronDown, Download, PencilLine, Trash2, FileSpreadsheet, FileText, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { RULE_TYPE_LABELS, SEVERITY_LABELS } from '@icx/shared';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, formatDateTime } from '../../components/ui';
import { ApiError, api, errorMessage } from '../../lib/api';
import { fileTypeOf } from '../../lib/sop-extract';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { categoryLabel } from '../monitoring/shared';
import { Select } from '../../components/Select';
import { RuleEditor } from './RuleEditor';
import { STATUS_LABEL, STATUS_TONE, type Rule } from './types';
import { uploadSopVersion } from './upload';
import { exportSop, exportSopTemplate } from './export';

interface DocRow {
  id: string;
  code: string;
  title: string;
  category: string | null;
  updatedAt: string;
  activeVersionId: string | null;
  activeVersionNo: number | null;
  activeFileName: string | null;
  versionCount: number;
  draftVersions: number;
  approvedRules: number;
  pendingRules: number;
}

type Tab = 'rules' | 'pending' | 'files';

export function SopList() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'rules';
  const [docs, setDocs] = useState<DocRow[]>([]);
  // Number of SOP rules in use, shown on the "SOP rules" tab whichever tab is open.
  const [ruleCount, setRuleCount] = useState<number | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [addingOne, setAddingOne] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const { can } = useAuth();

  const load = useCallback(async () => {
    try {
      const [d, all] = await Promise.all([api<{ documents: DocRow[] }>('/sop/documents'), api<{ rules: Rule[] }>('/sop/rules')]);
      setDocs(d.documents);
      setRuleCount(all.rules.filter((r) => r.sopDefined && r.status !== 'retired').length);
      if (tab === 'rules') setRules(all.rules);
      else if (tab === 'pending') setRules((await api<{ rules: Rule[] }>('/sop/rules?status=pending')).rules);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [tab]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6 p-4 sm:p-6 xl:p-8">
      <PageHeader
        title="SOP Management"
        description="Upload SOP documents, turn their sentences into checkable rules, and approve them. Every rule quotes the SOP sentence it comes from."
        actions={
          <div className="flex items-center gap-2">
            <ExportMenu docs={docs} onError={setError} />
            {can('sop.manage_documents') && can('sop.manage_rules') && <AddMenu onUpload={() => setCreating(true)} onSingle={() => setAddingOne(true)} />}
          </div>
        }
      />
      {error && <Alert>{error}</Alert>}

      <div className="flex gap-1 border-b border-slate-200" role="tablist">
        {(
          [
            ['rules', ruleCount == null ? 'SOP rules' : `SOP rules (${ruleCount})`],
            ['pending', 'Rules waiting'],
            ['files', 'Uploaded files'],
          ] as [Tab, string][]
        ).map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setParams(k === 'rules' ? {} : { tab: k })}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm font-medium', tab === k ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'rules' && <RulesByTopic rules={rules.filter((r) => r.sopDefined && r.status !== 'retired')} onOpen={setEditing} onChanged={load} onError={setError} />}

      {tab === 'files' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Document</th>
                <th className="px-4 py-3 font-medium">Live version</th>
                <th className="px-4 py-3 font-medium">Rules in effect</th>
                <th className="px-4 py-3 font-medium">Waiting</th>
                <th className="px-4 py-3 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {docs.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                    No files uploaded yet.
                  </td>
                </tr>
              )}
              {docs.filter((d) => d.activeFileName !== '(added by hand)').map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <Link to={`/sop/${d.id}`} className="font-medium text-brand-700 hover:underline">
                      {d.title}
                    </Link>
                    <div className="text-xs text-slate-500">
                      <span className="font-mono">{d.code}</span>
                      {d.category ? ` · ${d.category}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {d.activeVersionNo ? `v${d.activeVersionNo} · ${d.activeFileName}` : '—'}
                    {d.draftVersions > 0 && (
                      <div>
                        <Badge tone="amber">new version not active</Badge>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{d.approvedRules}</td>
                  <td className="px-4 py-3 tabular-nums">{d.pendingRules}</td>
                  <td className="px-4 py-3 text-slate-500">{formatDateTime(d.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'pending' && (
        <div className="space-y-3">
          <RuleTable rules={rules} onOpen={setEditing} showDoc />
        </div>
      )}

      {addingOne && (
        <RuleEditor
          single={{ topics: [...new Set(rules.map((r) => r.section).filter((x): x is string => !!x))] }}
          onClose={() => setAddingOne(false)}
          onSaved={async () => {
            setAddingOne(false);
            setParams({});
            await load();
          }}
        />
      )}
      {creating && (
        <NewSopModal
          docCount={docs.length}
          onClose={() => setCreating(false)}
          onDone={async () => {
            setParams({});
            await load();
          }}
        />
      )}
      {editing && (
        <RuleEditor
          rule={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

export function RuleTable({ rules, onOpen, showDoc }: { rules: Rule[]; onOpen: (r: Rule) => void; showDoc?: boolean }) {
  if (rules.length === 0) return <p className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">No rules here.</p>;
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2.5 font-medium">Rule</th>
            {showDoc && <th className="px-4 py-2.5 font-medium">SOP</th>}
            <th className="px-4 py-2.5 font-medium">Check</th>
            <th className="px-4 py-2.5 font-medium">Severity</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rules.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpen(r)}>
              <td className="px-4 py-2.5">
                <div className="font-medium text-slate-900">{r.title}</div>
                <div className="font-mono text-[11px] text-slate-500">{r.ruleCode}</div>
              </td>
              {showDoc && (
                <td className="px-4 py-2.5 text-xs text-slate-600">
                  {r.documentCode ? `${r.documentCode} v${r.versionNo}` : '—'}
                  {r.versionStatus === 'draft' && <div className="text-amber-800">version not active yet</div>}
                </td>
              )}
              <td className="px-4 py-2.5 text-slate-600">
                {r.ruleType ? RULE_TYPE_LABELS[r.ruleType].label : <span className="text-slate-400">not set</span>}
                <div className="text-xs text-slate-500">{categoryLabel(r.category)}</div>
              </td>
              <td className="px-4 py-2.5">{SEVERITY_LABELS[r.severity]}</td>
              <td className="px-4 py-2.5">
                {r.sopDefined || r.status !== 'draft' ? <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge> : <Badge>Off</Badge>}
                {r.needsReconfirm && (
                  <div className="mt-1">
                    <Badge tone="amber">SOP sentence changed</Badge>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NewSopModal({ docCount, onClose, onDone }: { docCount: number; onClose: () => void; onDone: () => Promise<void> }) {
  const navigate = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; inEffect: number; waiting: number; skipped: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(null);
    let docId: string | null = null;
    try {
      setStep('Saving the file…');
      // Each upload is kept as a file (for history and download); its rows become separate rules.
      const title = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'SOP';
      for (let n = docCount + 1; !docId && n < docCount + 60; n++) {
        try {
          docId = (await api<{ id: string }>('/sop/documents', { json: { code: `F${n}`, title } })).id;
        } catch (err) {
          if (!(err instanceof ApiError && err.code === 'SOP_CODE_IN_USE')) throw err;
        }
      }
      if (!docId) throw new Error('Could not save the file. Try again.');
      const v = await uploadSopVersion(docId, file, '', setStep);
      if (fileTypeOf(file.name) !== 'xlsx') {
        navigate(`/sop/${docId}`); // PDF / Word: pick the rules by hand on the document page
        return;
      }
      setStep('Creating the rules…');
      const r = await api<{ created: number; inEffect: number; waiting: number; skipped: number }>(`/sop/versions/${v.id}/import`, { method: 'POST' });
      setResult(r);
      setStep(null);
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
      // The document exists but has no version: remove it.
      if (docId && !result) await api(`/sop/documents/${docId}`, { method: 'DELETE' }).catch(() => undefined);
      setStep(null);
    }
  }

  if (result)
    return (
      <Modal title="SOP uploaded" onClose={onClose}>
        <div className="space-y-3 text-sm">
          <p>
            <b>{result.created}</b> new rule(s): <b>{result.inEffect}</b> in effect now
            {result.waiting ? (
              <>
                , <b>{result.waiting}</b> waiting under “Rules waiting” (no check set yet, or approval needed)
              </>
            ) : null}
            .
          </p>
          {result.skipped > 0 && <p className="text-slate-600">{result.skipped} row(s) skipped: the same rule already exists.</p>}
          {result.created === 0 && result.skipped === 0 && (
            <Alert tone="info">No rule rows found. Use the SOP template (Export → Export template): one rule per row with the column headers in the first row.</Alert>
          )}
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      </Modal>
    );

  return (
    <Modal title="Upload file" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600">
          Excel in the SOP template layout: every row becomes its own rule, grouped by Topic. Only new rows are added; rows already in the system are skipped.
        </p>
        <div>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) setFile(f);
            }}
            className={cn(
              'flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center text-sm transition-colors',
              dragging ? 'border-brand-500 bg-brand-50' : 'border-slate-300 bg-slate-50',
            )}
          >
            {file ? <FileText className="size-6 text-brand-600" /> : <Upload className="size-6 text-slate-400" />}
            {file ? (
              <span className="font-medium text-slate-800">
                {file.name} ({(file.size / 1024).toFixed(0)} KB)
              </span>
            ) : (
              <span className="text-slate-600">Drag the file here</span>
            )}
            <label className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100">
              {file ? 'Choose another file' : 'Select file'}
              <input type="file" className="sr-only" accept=".xlsx,.pdf,.docx,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">Excel (.xlsx) from the template. PDF, Word (.docx) and .txt also work, but then you pick the rules by hand. Up to 20 MB.</p>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex items-center justify-end gap-2">
          {step && <span className="mr-auto text-xs text-slate-500">{step}</span>}
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={!!step} disabled={!file}>
            Upload
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Every SOP rule, one by one, grouped by Topic; each can be opened, changed or deleted. */
function RulesByTopic({ rules, onOpen, onChanged, onError }: { rules: Rule[]; onOpen: (r: Rule) => void; onChanged: () => Promise<void>; onError: (e: string | null) => void }) {
  const { can } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [currencies, setCurrencies] = useState<string[]>(['INR', 'PKR']);
  useEffect(() => {
    api<{ currencies?: string[] }>('/reports/options')
      .then((o) => o.currencies?.length && setCurrencies([...new Set([...o.currencies.map((x) => x.toUpperCase()), 'INR', 'PKR'])].sort()))
      .catch(() => undefined);
  }, []);
  const canEdit = can('sop.manage_rules') || can('sop.approve_rules');
  async function setCurrency(r: Rule, value: string) {
    setBusy(r.id);
    onError(null);
    try {
      await api(`/sop/rules/${r.id}/currencies`, { method: 'PUT', json: { currencies: value ? [value] : [] } });
      await onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  if (rules.length === 0)
    return <p className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">No SOP rules yet. Press “Upload SOP” and choose the Excel file.</p>;
  const groups = new Map<string, Rule[]>();
  for (const r of rules) {
    const k = r.section || 'Other';
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  // Rules are numbered 1, 2, 3 … through all topics, in the order shown.
  const number = new Map<string, number>();
  let n = 0;
  for (const list of groups.values()) for (const r of list) number.set(r.id, ++n);
  async function remove(r: Rule) {
    if (!(await confirmDialog({ title: `Delete “${r.title}”?`, message: 'It stops being checked. Past QA results are kept.', danger: true }))) return;
    setBusy(r.id);
    onError(null);
    try {
      await api(`/sop/rules/${r.id}/retire`, { method: 'POST' });
      await onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="space-y-5">
      {[...groups.entries()].map(([topic, list]) => (
        <section key={topic} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <h3 className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-800">
            {topic} <span className="font-normal text-slate-500">· {list.length}</span>
          </h3>
          <table className="w-full table-fixed border-collapse text-sm">
            <colgroup>
              <col className="w-12" />
              <col />
              <col className="w-40" />
              <col className="w-32" />
              <col className="w-28" />
              <col className="w-32" />
              <col className="w-44" />
            </colgroup>
            <thead className="bg-slate-50 text-left text-[11px] text-slate-500">
              <tr className="divide-x divide-slate-200 border-b border-slate-200">
                <th className="px-2 py-2 text-center font-medium">#</th>
                <th className="px-4 py-2 font-medium">Rule</th>
                <th className="px-4 py-2 font-medium">Check</th>
                <th className="px-4 py-2 text-center font-medium">Currency</th>
                <th className="px-4 py-2 text-center font-medium">Severity</th>
                <th className="px-4 py-2 text-center font-medium">Status</th>
                <th className="px-4 py-2 text-center font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {list.map((r) => (
                <tr key={r.id} className="divide-x divide-slate-200 align-middle hover:bg-slate-50">
                  <td className="px-2 py-3 text-center text-sm font-semibold tabular-nums text-slate-500">{number.get(r.id)}.</td>
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => onOpen(r)} className="text-left font-medium text-brand-700 hover:underline">
                      {r.title}
                    </button>
                    {r.excerpt && <p className="mt-0.5 text-xs text-slate-500">“{r.excerpt}”</p>}
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">{r.ruleType ? RULE_TYPE_LABELS[r.ruleType].label : '—'}</span>
                  </td>
                  <td className="px-3 py-3 text-center">
                    {canEdit ? (
                      <Select
                        aria-label={`Currency for ${r.title}`}
                        value={(r.currencies ?? []).length === 1 ? (r.currencies ?? [])[0] : (r.currencies ?? []).length ? (r.currencies ?? []).join(',') : ''}
                        disabled={busy === r.id}
                        onChange={(e) => void setCurrency(r, e.target.value)}
                        className="h-8 w-full text-xs"
                      >
                        <option value="">All</option>
                        {(r.currencies ?? []).length > 1 && <option value={(r.currencies ?? []).join(',')}>{(r.currencies ?? []).join(' + ')}</option>}
                        {currencies.map((c) => (
                          <option key={c} value={c}>
                            {c} only
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <span className="text-xs font-medium text-slate-700">{(r.currencies ?? []).length ? `${(r.currencies ?? []).join(' + ')} only` : 'All'}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <SeverityPill severity={r.severity} />
                  </td>
                  <td className="px-4 py-3 text-center">
                    <Badge tone={STATUS_TONE[r.status]}>{r.status === 'approved' ? 'In effect' : STATUS_LABEL[r.status]}</Badge>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpen(r)}
                        className="inline-flex items-center gap-1 rounded-md border border-brand-300 bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 hover:bg-brand-100"
                      >
                        <PencilLine className="size-3.5" aria-hidden /> Edit
                      </button>
                      {(can('sop.manage_rules') || can('sop.approve_rules')) && (
                        <button
                          type="button"
                          disabled={busy === r.id}
                          onClick={() => void remove(r)}
                          className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
                        >
                          <Trash2 className="size-3.5" aria-hidden /> {busy === r.id ? 'Deleting…' : 'Delete'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

/** "Export" dropdown: the SOP template, or every document and rule as Excel. */
function ExportMenu({ docs, onError }: { docs: DocRow[]; onError: (e: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest('[data-export-menu]')) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  async function run(kind: 'template' | 'sop') {
    setOpen(false);
    setBusy(true);
    onError(null);
    try {
      if (kind === 'template') await exportSopTemplate();
      else await exportSop(docs, (await api<{ rules: Rule[] }>('/sop/rules')).rules);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const item = 'flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100';
  return (
    <div className="relative" data-export-menu>
      <Button onClick={() => setOpen((o) => !o)} loading={busy} aria-haspopup="menu" aria-expanded={open}>
        <Download className="size-4" /> Export <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          <button type="button" role="menuitem" className={item} onClick={() => void run('template')}>
            <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-slate-500" />
            <span>
              <b className="block font-medium">Export template</b>
              <span className="text-xs text-slate-500">Blank Excel SOP in the layout the system reads best</span>
            </span>
          </button>
          <button type="button" role="menuitem" className={item} onClick={() => void run('sop')}>
            <FileText className="mt-0.5 size-4 shrink-0 text-slate-500" />
            <span>
              <b className="block font-medium">Export SOP</b>
              <span className="text-xs text-slate-500">All documents and rules (source sentence, status, severity) as Excel</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** "Add SOP" dropdown: one rule typed in the page, or a file. */
function AddMenu({ onUpload, onSingle }: { onUpload: () => void; onSingle: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest('[data-add-menu]')) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const item = 'flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100';
  return (
    <div className="relative" data-add-menu>
      <Button variant="primary" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <Plus className="size-4" /> Add SOP <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onSingle())}>
            <Plus className="mt-0.5 size-4 shrink-0 text-slate-500" />
            <span>
              <b className="block font-medium">Add single SOP</b>
              <span className="text-xs text-slate-500">Type one rule here</span>
            </span>
          </button>
          <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onUpload())}>
            <Upload className="mt-0.5 size-4 shrink-0 text-slate-500" />
            <span>
              <b className="block font-medium">Upload file</b>
              <span className="text-xs text-slate-500">Excel template: every row becomes a rule</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

const SEVERITY_PILL: Record<string, string> = {
  critical: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200',
  major: 'bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-200',
  minor: 'bg-yellow-50 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-200',
  opportunity_for_improvement: 'bg-slate-100 text-slate-600',
};
function SeverityPill({ severity }: { severity: Rule['severity'] }) {
  return <span className={cn('inline-block rounded-full px-2 py-0.5 text-xs font-medium', SEVERITY_PILL[severity])}>{SEVERITY_LABELS[severity]}</span>;
}
