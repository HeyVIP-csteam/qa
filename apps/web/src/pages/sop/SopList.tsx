import { ChevronDown, Download, FileSpreadsheet, FileText, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { RULE_TYPE_LABELS, SEVERITY_LABELS } from '@icx/shared';
import { Alert, Badge, Button, Field, Input, Modal, PageHeader, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { categoryLabel } from '../monitoring/shared';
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

type Tab = 'documents' | 'pending' | 'general';

export function SopList() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'documents';
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [ruleSet, setRuleSet] = useState<{ version: number; n: number; at: string } | null>(null);
  const [engine, setEngine] = useState<{ pending: number; checkedToday: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const { can } = useAuth();

  const load = useCallback(async () => {
    try {
      const d = await api<{ documents: DocRow[]; ruleSet: { version: number; n: number; at: string } | null }>('/sop/documents');
      setDocs(d.documents);
      setRuleSet(d.ruleSet);
      setEngine(await api<{ pending: number; checkedToday: number }>('/qa/status').catch(() => null));
      if (tab !== 'documents') setRules((await api<{ rules: Rule[] }>(tab === 'general' ? '/sop/rules?general=1' : '/sop/rules?status=pending')).rules);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [tab]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="max-w-6xl space-y-6 p-8">
      <PageHeader
        title="SOP Management"
        description="Upload SOP documents, turn their sentences into checkable rules, and approve them. Every rule quotes the SOP sentence it comes from."
        actions={
          <div className="flex items-center gap-2">
            <ExportMenu docs={docs} onError={setError} />
            {can('sop.manage_documents') && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus className="size-4" /> Upload SOP
              </Button>
            )}
          </div>
        }
      />
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">
        Rules in effect: <b>{ruleSet?.n ?? 0}</b>
        {ruleSet ? ` · rule set v${ruleSet.version}, updated ${formatDateTime(ruleSet.at)}` : ' · none approved yet'}
        {engine && (
          <>
            {' '}
            · chats checked today: <b>{engine.checkedToday}</b> · waiting for the QA check: <b>{engine.pending}</b>
            {!ruleSet?.n && engine.pending > 0 && <span className="text-amber-800"> (checks start once a rule is approved)</span>}
            {can('qa.reevaluate') && engine.pending > 0 && !!ruleSet?.n && (
              <button
                className="ml-2 text-brand-700 hover:underline disabled:opacity-50"
                disabled={running}
                onClick={async () => {
                  setRunning(true);
                  await api('/qa/run-now', { method: 'POST' }).catch((e) => setError(errorMessage(e)));
                  setRunning(false);
                  await load();
                }}
              >
                {running ? 'Checking…' : 'Check a batch now'}
              </button>
            )}
          </>
        )}
      </p>

      <div className="flex gap-1 border-b border-slate-200" role="tablist">
        {(
          [
            ['documents', 'Documents'],
            ['pending', 'Rules waiting'],
            ['general', 'General checks (Not Defined in SOP)'],
          ] as [Tab, string][]
        ).map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setParams(k === 'documents' ? {} : { tab: k })}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm font-medium', tab === k ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'documents' && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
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
                    No SOP documents yet.
                  </td>
                </tr>
              )}
              {docs.map((d) => (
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

      {tab !== 'documents' && (
        <div className="space-y-3">
          {tab === 'general' && (
            <Alert tone="info">
              These checks are not written in any SOP. They are labelled “Not Defined in SOP”, can be at most Minor, and are off until approved.
            </Alert>
          )}
          <RuleTable rules={rules} onOpen={setEditing} showDoc={tab === 'pending'} />
        </div>
      )}

      {creating && <NewSopModal onClose={() => setCreating(false)} />}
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
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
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

function NewSopModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(null);
    let docId: string | null = null;
    try {
      setStep('Creating the document…');
      docId = (await api<{ id: string }>('/sop/documents', { json: { code, title, category: category || undefined } })).id;
      await uploadSopVersion(docId, file, '', setStep);
      navigate(`/sop/${docId}`);
    } catch (err) {
      setError(errorMessage(err));
      // The document exists but has no version: remove it so the code can be reused.
      if (docId) await api(`/sop/documents/${docId}`, { method: 'DELETE' }).catch(() => undefined);
      setStep(null);
    }
  }

  return (
    <Modal title="Upload a new SOP" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Code" hint="Used in rule codes, e.g. DEP → SOP-DEP-001">
            <Input required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} pattern="[A-Za-z0-9][A-Za-z0-9\-]{1,19}" maxLength={20} />
          </Field>
          <div className="col-span-2">
            <Field label="Title">
              <Input required value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            </Field>
          </div>
        </div>
        <Field label="Category (optional)">
          <Input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={100} placeholder="e.g. Payments, Account, Bonus" />
        </Field>
        <Field label="File" hint="PDF, Word (.docx), Excel (.xlsx) or .txt, up to 20 MB. The text is read in your browser.">
          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-600 hover:bg-slate-50">
            {file ? <FileText className="size-4" /> : <Upload className="size-4" />}
            {file ? `${file.name} (${(file.size / 1024).toFixed(0)} KB)` : 'Choose a file'}
            <input type="file" className="sr-only" accept=".pdf,.docx,.xlsx,.txt" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </Field>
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
        <div role="menu" className="absolute right-0 z-20 mt-1 w-72 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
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
