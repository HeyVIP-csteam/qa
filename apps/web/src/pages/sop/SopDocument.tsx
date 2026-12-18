import { confirmDialog } from '../../components/Feedback';
import { ArrowLeft, Download, FileUp, Search, Upload, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { parseRuleDefinition, ruleFromHint, toClauses, type SopClause, type SopText } from '@icx/shared';
import { Alert, Badge, Button, Field, Input, Modal, formatDateTime } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/cn';
import { RuleEditor } from './RuleEditor';
import { STATUS_LABEL, STATUS_TONE, type Rule, type Version } from './types';
import { MAX_SOP_BYTES, uploadSopVersion } from './upload';

interface DocDetail {
  document: { id: string; code: string; title: string; category: string | null };
  versions: Version[];
  rules: Rule[];
}

export function SopDocument() {
  const { docId } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const [data, setData] = useState<DocDetail | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [text, setText] = useState<SopText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyCandidates, setOnlyCandidates] = useState(true);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<{ rule?: Rule; clause?: SopClause } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<DocDetail>(`/sop/documents/${docId}`);
      setData(d);
      setVersionId((cur) => cur && d.versions.some((v) => v.id === cur) ? cur : (d.versions.find((v) => v.status === 'draft') ?? d.versions.find((v) => v.status === 'active') ?? d.versions[0])?.id ?? null);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [docId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!versionId) return setText(null);
    setText(null);
    api<SopText>(`/sop/versions/${versionId}/text`).then(setText, (e) => setError(errorMessage(e)));
  }, [versionId]);

  const version = data?.versions.find((v) => v.id === versionId) ?? null;
  const rules = useMemo(() => data?.rules.filter((r) => r.versionId === versionId) ?? [], [data, versionId]);
  const clauses = useMemo(() => (text ? toClauses(text) : []), [text]);
  const ruleByClause = useMemo(() => {
    const m = new Map<string, Rule[]>();
    for (const r of rules) {
      const key = r.clauseId ?? clauses.find((c) => r.excerpt && c.text.includes(r.excerpt))?.id;
      if (key) (m.get(key) ?? m.set(key, []).get(key)!).push(r);
    }
    return m;
  }, [rules, clauses]);
  /** Template rows (with a Check column) that have no rule yet. */
  const fromFile = useMemo(() => clauses.filter((c) => c.hint?.check && !ruleByClause.has(c.id)), [clauses, ruleByClause]);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  async function createFromFile() {
    if (!versionId) return;
    setBulk({ done: 0, total: fromFile.length });
    setError(null);
    let ok = 0;
    const failed: string[] = [];
    for (const c of fromFile) {
      const r = ruleFromHint(c.hint!);
      const valid = r.ruleType ? parseRuleDefinition(r.ruleType, r.definition).ok : false;
      try {
        await api(`/sop/versions/${versionId}/rules`, {
          json: {
            title: r.title || c.text.slice(0, 80),
            category: r.category ?? 'sop_violation',
            severity: r.severity ?? 'major',
            ruleType: valid ? r.ruleType : null,
            definition: valid ? r.definition : undefined,
            recommendedReply: r.recommendedReply ?? null,
            excerpt: c.text,
            clauseId: c.id,
            page: c.page,
            section: c.section,
          },
        });
        ok++;
      } catch (e) {
        failed.push(`${c.text.slice(0, 50)}… (${errorMessage(e)})`);
      }
      setBulk((b) => (b ? { ...b, done: b.done + 1 } : b));
    }
    setBulk(null);
    setNotice(`${ok} rule(s) created and waiting for approval.`);
    if (failed.length) setError(`Not created: ${failed.join(' · ')}`);
    await load();
  }
  const shown = clauses.filter((c) => (!onlyCandidates || c.signals.length > 0 || ruleByClause.has(c.id)) && (!q || c.text.toLowerCase().includes(q.toLowerCase())));

  if (!data) return <div className="p-8 text-sm text-slate-500">{error ?? 'Loading…'}</div>;
  const label = `${data.document.code} v${version?.versionNo ?? ''}`;

  async function activate() {
    if (!version || !(await confirmDialog({ title: `Make v${version.versionNo} the live version?`, message: 'Rules whose SOP sentence is unchanged carry over; changed ones must be approved again.', confirmLabel: 'Make live' }))) return;
    try {
      const r = await api<{ carried: number; reconfirm: number }>(`/sop/versions/${version.id}/activate`, { method: 'POST' });
      setNotice(`v${version.versionNo} is now live. ${r.carried} rule(s) carried over${r.reconfirm ? `; ${r.reconfirm} need(s) re-approval because their SOP sentence changed` : ''}.`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="space-y-3 border-b border-slate-200 bg-white px-6 py-4">
        <Link to="/sop" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
          <ArrowLeft className="size-3.5" /> SOP Management
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">{data.document.title}</h1>
            <p className="text-xs text-slate-500">
              <span className="font-mono">{data.document.code}</span>
              {data.document.category ? ` · ${data.document.category}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {can('sop.manage_documents') && (
              <Button onClick={() => setUploading(true)}>
                <Upload className="size-4" /> Upload new version
              </Button>
            )}
            {can('sop.manage_documents') && (
              <Button
                variant="danger"
                onClick={async () => {
                  if (!(await confirmDialog({ title: 'Delete this SOP?', message: 'Its rules stop being checked. Past QA results are kept.', danger: true }))) return;
                  await api(`/sop/documents/${data.document.id}`, { method: 'DELETE' });
                  navigate('/sop');
                }}
              >
                Delete
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="text-xs text-slate-500" htmlFor="ver">
            Version
          </label>
          <select id="ver" value={versionId ?? ''} onChange={(e) => setVersionId(e.target.value)} className="h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm">
            {data.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNo} · {v.status === 'active' ? 'live' : v.status === 'draft' ? 'not active yet' : 'old'} · {v.fileName}
              </option>
            ))}
          </select>
          {version && (
            <>
              {version.status === 'active' ? <Badge tone="green">live</Badge> : version.status === 'draft' ? <Badge tone="amber">not active yet</Badge> : <Badge>old version</Badge>}
              <span className="text-xs text-slate-500">
                uploaded {formatDateTime(version.createdAt)}
                {version.createdBy ? ` by ${version.createdBy}` : ''} · {version.clauseCount ?? 0} sentences, {version.candidateCount ?? 0} look like rules
                {version.pageCount ? ` · ${version.pageCount} ${version.fileType === 'xlsx' ? 'sheets' : 'pages'}` : ''}
              </span>
              {version.hasFile ? (
                <a href={`/api/sop/versions/${version.id}/file`} className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline">
                  <Download className="size-3.5" /> Original file
                </a>
              ) : (
                can('sop.manage_documents') && <ReuploadFile version={version} onDone={load} />
              )}
              {version.status === 'draft' && can('sop.approve_rules') && (
                <Button variant="primary" onClick={activate}>
                  <Zap className="size-4" /> Make this version live
                </Button>
              )}
            </>
          )}
        </div>
        {fromFile.length > 0 && version && version.status !== 'inactive' && can('sop.manage_rules') && (
          <Alert tone="info">
            <span className="flex flex-wrap items-center gap-3">
              <span>
                {fromFile.length} sentence(s) in this file come with rule settings (Check, Words … columns).
                {' '}Create them all as rules waiting for approval, then open each one to check and approve.
              </span>
              <Button variant="primary" loading={bulk != null} onClick={createFromFile}>
                {bulk ? `Creating ${bulk.done} / ${bulk.total}…` : `Create ${fromFile.length} rule(s)`}
              </Button>
            </span>
          </Alert>
        )}
        {notice && <Alert tone="success">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}
      </header>

      <div className="flex min-h-0 flex-1">
        {/* SOP text */}
        <section className="flex min-w-0 flex-1 flex-col bg-slate-50" aria-label="SOP text">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-6 py-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-brand-600" checked={onlyCandidates} onChange={(e) => setOnlyCandidates(e.target.checked)} />
              Only sentences that look like rules
            </label>
            <div className="relative ml-auto">
              <Search className="pointer-events-none absolute left-2 top-2 size-4 text-slate-400" aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the SOP" aria-label="Search the SOP" className="h-9 w-60 rounded-lg border border-slate-300 bg-white pl-7 pr-2 text-sm" />
            </div>
          </div>
          <div className="relative flex-1 overflow-y-auto px-6 py-4">
            {!text && <p className="text-sm text-slate-500">Loading the text…</p>}
            {text && shown.length === 0 && <p className="text-sm text-slate-500">Nothing to show. Untick “Only sentences that look like rules” to see the whole document.</p>}
            <ol className="space-y-1.5">
              {shown.map((c, i) => {
                const prev = shown[i - 1];
                const linked = ruleByClause.get(c.id) ?? [];
                const heading = c.signals.length === 0 && text?.blocks.find((b) => b.id === c.blockId)?.kind === 'heading';
                return (
                  <li key={c.id}>
                    {(c.section ?? '') !== (prev?.section ?? '') && c.section && !heading && (
                      <div className="mb-1 mt-4 text-xs font-semibold text-slate-500">{c.section}</div>
                    )}
                    {heading ? (
                      <h3 className="mt-5 text-sm font-semibold text-slate-900">{c.text}</h3>
                    ) : (
                      <button
                        onClick={() => (linked[0] ? setEditing({ rule: linked[0] }) : can('sop.manage_rules') && setEditing({ clause: c }))}
                        className={cn(
                          'group block w-full rounded-md border px-3 py-2 text-left text-sm',
                          linked.length ? 'border-brand-300 bg-white' : c.signals.length ? 'border-amber-200 bg-amber-50/60 hover:border-amber-400' : 'border-transparent hover:border-slate-200 hover:bg-white',
                        )}
                      >
                        <span className="text-slate-800">{c.text}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          {c.page && <span className="text-[11px] text-slate-400">{text?.format === 'xlsx' ? `sheet ${c.page}` : `p. ${c.page}`}</span>}
                          {c.signals.map((s) => (
                            <span key={s} className="rounded bg-amber-100 px-1.5 text-[10px] text-amber-900">
                              {s}
                            </span>
                          ))}
                          {linked.map((r) => (
                            <span key={r.id} className="rounded bg-brand-50 px-1.5 font-mono text-[10px] text-brand-700">
                              {r.ruleCode} · {STATUS_LABEL[r.status]}
                            </span>
                          ))}
                          {!linked.length && can('sop.manage_rules') && <span className="ml-auto text-[11px] font-medium text-brand-700 opacity-0 group-hover:opacity-100">+ Make a rule</span>}
                        </span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {/* Rules of this version */}
        <aside className="relative w-96 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-4" aria-label="Rules">
          <h2 className="text-base font-semibold text-slate-900">Rules in {label}</h2>
          <p className="mb-3 text-xs text-slate-500">
            {rules.filter((r) => r.status === 'approved').length} in effect{version?.status !== 'active' ? ' once this version is live' : ''} ·{' '}
            {rules.filter((r) => r.status === 'draft').length} waiting for approval · {rules.filter((r) => r.status === 'candidate').length} candidates
          </p>
          {rules.length === 0 && <p className="text-sm text-slate-500">No rules yet. Click a highlighted sentence on the left to make one.</p>}
          <ul className="space-y-2">
            {rules.map((r) => (
              <li key={r.id}>
                <button onClick={() => setEditing({ rule: r })} className="block w-full rounded-md border border-slate-200 p-2.5 text-left hover:border-slate-300 hover:bg-slate-50">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900">{r.title}</span>
                    <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">{r.ruleCode}</div>
                  {(r.definition as { notMistakeWhen?: string } | null)?.notMistakeWhen && (
                    <div className="mt-1.5 rounded bg-emerald-50 px-2 py-1 text-[11px] text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
                      <span className="font-semibold">Not a mistake when: </span>
                      {(r.definition as { notMistakeWhen?: string }).notMistakeWhen}
                    </div>
                  )}
                  {r.needsReconfirm && <div className="mt-1 text-[11px] font-medium text-amber-800">SOP sentence changed: check and approve again</div>}
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>

      {editing && (
        <RuleEditor
          rule={editing.rule}
          newFrom={editing.clause && versionId ? { versionId, documentLabel: label, clause: editing.clause } : undefined}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
      {uploading && (
        <NewVersionModal
          docId={data.document.id}
          onClose={() => setUploading(false)}
          onDone={async (id) => {
            setUploading(false);
            await load();
            setVersionId(id);
            setNotice('New version uploaded. It is not live yet: review it, then use “Make this version live”.');
          }}
        />
      )}
    </div>
  );
}

function NewVersionModal({ docId, onClose, onDone }: { docId: string; onClose: () => void; onDone: (id: string) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(null);
    try {
      const v = await uploadSopVersion(docId, file, note, setStep);
      await onDone(v.id);
    } catch (err) {
      setError(errorMessage(err));
      setStep(null);
    }
  }
  return (
    <Modal title="Upload a new version" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600">The current live version stays in effect until you make the new one live. Rules whose sentence is unchanged are carried over.</p>
        <Field label="File" hint="PDF, Word (.docx), Excel (.xlsx) or .txt, up to 20 MB.">
          <input type="file" accept=".pdf,.docx,.xlsx,.txt" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
        </Field>
        <Field label="What changed (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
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

function ReuploadFile({ version, onDone }: { version: Version; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-amber-800 hover:underline">
      <FileUp className="size-3.5" /> {busy ? 'Uploading…' : 'Original file missing: upload it'}
      <input
        type="file"
        className="sr-only"
        accept={`.${version.fileType}`}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          if (f.size > MAX_SOP_BYTES) return alert('The file is larger than 20 MB.');
          setBusy(true);
          await fetch(`/api/sop/versions/${version.id}/file`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-icx-upload': '1' }, body: f });
          setBusy(false);
          await onDone();
        }}
      />
    </label>
  );
}
