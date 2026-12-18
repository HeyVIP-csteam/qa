import { confirmDialog } from '../../components/Feedback';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  CATEGORY_LABELS,
  MISTAKE_CATEGORIES,
  RULE_TYPES,
  RULE_TYPE_LABELS,
  SEVERITIES,
  SEVERITY_LABELS,
  evaluateRule,
  parseRuleDefinition,
  ruleFromHint,
  type ChatMessage,
  type RuleType,
  type SopClause,
  type Severity,
} from '@icx/shared';
import { Alert, Badge, Button, Field, Input, Modal, Select } from '../../components/ui';
import { ApiError, api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { STATUS_LABEL, STATUS_TONE, type Rule } from './types';

type Def = Record<string, unknown>;

const DEFAULTS: Record<RuleType, Def> = {
  required_phrase: { phrases: [], scope: 'any' },
  forbidden_phrase: { phrases: [], scope: 'any', ignoreNegated: true },
  trigger_response: { triggers: [], responses: [], withinAgentMessages: 3 },
  sequence: { steps: [{ label: '', phrases: [] }, { label: '', phrases: [] }] },
  fact_value: { topics: [], correctValues: [], wrongValues: [] },
  response_time: { measure: 'first_response', maxSeconds: 120 },
  template_similarity: { triggers: [], template: '', minSimilarity: 0.6 },
  message_hygiene: { checks: ['all_caps', 'empty', 'duplicate'], maxLength: 1000, duplicateTimes: 3 },
};

/** Recent chats are fetched once per page load for rule tests. */
let testChatsCache: Promise<TestChat[]> | null = null;
interface TestChat {
  id: string;
  externalChatId: string;
  endedAt: string;
  agentName: string;
  messages: ChatMessage[];
}

export function RuleEditor({
  rule,
  newFrom,
  single,
  onClose,
  onSaved,
}: {
  rule?: Rule;
  newFrom?: { versionId: string; documentLabel: string; clause: SopClause };
  /** "Add single SOP": the topic and the SOP sentence are typed here. */
  single?: { topics: string[] };
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { can } = useAuth();
  const general = rule ? !rule.sopDefined : false;
  // A new rule from an Excel template row starts with the settings written in the file.
  const fromFile = useMemo(() => (!rule && newFrom?.clause.hint ? ruleFromHint(newFrom.clause.hint) : null), [rule, newFrom]);
  const [title, setTitle] = useState(rule?.title ?? fromFile?.title ?? '');
  const [category, setCategory] = useState(rule?.category ?? fromFile?.category ?? 'sop_violation');
  const [severity, setSeverity] = useState<Severity>(rule?.severity ?? fromFile?.severity ?? 'major');
  const [ruleType, setRuleType] = useState<RuleType | ''>(rule?.ruleType ?? fromFile?.ruleType ?? '');
  const [def, setDef] = useState<Def>(rule?.definition ?? (fromFile?.ruleType ? { ...DEFAULTS[fromFile.ruleType], ...fromFile.definition } : {}));
  const [reply, setReply] = useState(rule?.recommendedReply ?? fromFile?.recommendedReply ?? '');
  const [topic, setTopic] = useState('');
  const [sentence, setSentence] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [test, setTest] = useState<{ chats: number; hits: { chat: TestChat; seq: number; reason: string; text: string }[] } | null>(null);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
    setTest(null);
  };
  const parsed = useMemo(() => (ruleType ? parseRuleDefinition(ruleType, def) : null), [ruleType, def]);
  const editable = can('sop.manage_rules');
  const status = rule?.status ?? 'candidate';
  const severities = general ? (['minor', 'opportunity_for_improvement'] as Severity[]) : [...SEVERITIES];
  /** SOP rules (not general checks) saved by an approver go straight into effect. */
  const direct = !general && can('sop.approve_rules');

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const payload = { title, category, severity, ruleType: ruleType || null, definition: ruleType ? def : undefined, recommendedReply: reply || null };
      if (single) {
        await api('/sop/single', { json: { ...payload, topic: topic || undefined, sentence } });
        await onSaved();
        return;
      }
      let id = rule?.id;
      if (rule) await api(`/sop/rules/${rule.id}`, { method: 'PUT', json: payload });
      else
        id = (
          await api<{ id: string }>(`/sop/versions/${newFrom!.versionId}/rules`, {
            json: { ...payload, excerpt: newFrom!.clause.text, clauseId: newFrom!.clause.id, page: newFrom!.clause.page, section: newFrom!.clause.section },
          })
        ).id;
      // SOP rules saved by someone who may approve take effect at once.
      if (id && direct && ruleType && parsed?.ok) await api(`/sop/rules/${id}/approve`, { method: 'POST' });
      await onSaved();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'RULE_DEFINITION_INVALID' ? `Check the rule settings: ${(e.detail as { reason?: string })?.reason ?? ''}` : errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function act(path: string, key: string) {
    setBusy(key);
    setError(null);
    try {
      await api(`/sop/rules/${rule!.id}/${path}`, { method: 'POST' });
      await onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    if (!parsed?.ok || !ruleType) return;
    setBusy('test');
    try {
      testChatsCache ??= api<{ chats: TestChat[] }>('/sop/test-chats?limit=200').then((r) => r.chats);
      const chats = await testChatsCache;
      const hits: NonNullable<typeof test>['hits'] = [];
      for (const chat of chats) {
        for (const h of evaluateRule({ ruleType, definition: parsed.value }, chat.messages)) {
          const m = chat.messages.find((x) => x.seq === h.messageSeq);
          hits.push({ chat, seq: h.messageSeq, reason: h.reason, text: m?.content.slice(0, 140) ?? '' });
        }
      }
      setTest({ chats: chats.length, hits });
    } catch (e) {
      testChatsCache = null;
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const source = newFrom
    ? { text: newFrom.clause.text, where: [newFrom.documentLabel, newFrom.clause.page ? `page ${newFrom.clause.page}` : null, newFrom.clause.section].filter(Boolean).join(' · ') }
    : rule?.excerpt
      ? { text: rule.excerpt, where: [rule.documentCode ? `${rule.documentCode} v${rule.versionNo}` : null, rule.page ? `page ${rule.page}` : null, rule.section].filter(Boolean).join(' · ') }
      : null;

  return (
    <Modal title={rule ? `${rule.ruleCode} · ${rule.title}` : single ? 'Add single SOP' : 'New rule from the SOP'} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {rule && <Badge tone={STATUS_TONE[status]}>{general && status === 'draft' ? 'Off' : STATUS_LABEL[status]}</Badge>}
          {general && <Badge tone="amber">Not Defined in SOP</Badge>}
          {rule?.needsReconfirm && <Badge tone="amber">The SOP sentence changed in the new version: check and approve again</Badge>}
          {rule?.approvedBy && <span className="text-xs text-slate-500">Approved by {rule.approvedBy}</span>}
        </div>

        {fromFile && <Alert tone="info">Settings filled in from the SOP file's columns. Check them, then save.</Alert>}
        {single && (
          <div className="grid grid-cols-[14rem_1fr] gap-3">
            <Field label="Topic" hint="e.g. Deposit, Withdrawal">
              <Input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={100} list="sop-topics" />
              <datalist id="sop-topics">
                {single.topics.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </Field>
            <Field label="Rule (SOP sentence)" hint="The sentence quoted in every finding.">
              <textarea
                value={sentence}
                onChange={(e) => setSentence(e.target.value)}
                rows={2}
                maxLength={3000}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
              />
            </Field>
          </div>
        )}
        {source ? (
          <figure className="rounded-md border-l-4 border-brand-500 bg-brand-50/60 px-3 py-2">
            <blockquote className="text-sm text-slate-800">“{source.text}”</blockquote>
            <figcaption className="mt-1 text-xs text-slate-500">Source: {source.where}</figcaption>
          </figure>
        ) : (
          general && <p className="text-xs text-slate-500">A general check, not written in any SOP. It can be at most Minor.</p>
        )}

        <fieldset disabled={!editable} className="space-y-4">
          <Field label="Rule title">
            <Input value={title} onChange={(e) => touch(setTitle)(e.target.value)} maxLength={200} placeholder="e.g. Ask for the UTR number" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Mistake category">
              <Select value={category} onChange={(e) => touch(setCategory)(e.target.value)}>
                {MISTAKE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Severity">
              <Select value={severity} onChange={(e) => touch(setSeverity)(e.target.value as Severity)}>
                {severities.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_LABELS[s]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="How to check" hint={ruleType ? RULE_TYPE_LABELS[ruleType].help : 'Leave empty to keep it as a candidate; it cannot be approved until a check is chosen.'}>
            <Select
              value={ruleType}
              onChange={(e) => {
                const t = e.target.value as RuleType | '';
                touch(setRuleType)(t);
                setDef(t ? { ...DEFAULTS[t], ...(t === ruleType ? def : {}) } : {});
              }}
            >
              <option value="">— not set (candidate) —</option>
              {RULE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {RULE_TYPE_LABELS[t].label}
                </option>
              ))}
            </Select>
          </Field>
          {ruleType && <DefinitionForm type={ruleType} def={def} onChange={touch(setDef)} />}
          {ruleType && parsed && !parsed.ok && <p className="text-xs text-amber-800">Not complete yet: {parsed.error}</p>}
          <Field label="Recommended reply (optional)" hint="Shown to reviewers and agents next to a finding.">
            <textarea value={reply} onChange={(e) => touch(setReply)(e.target.value)} rows={2} maxLength={2000} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
          </Field>
          {ruleType && (
            <Field
              label="Not a mistake when (exceptions)"
              hint="Write clearly when this rule does NOT apply, e.g. “the player already gave the deposit form”. Shown to reviewers next to each finding and used by the AI review."
            >
              <textarea
                value={(def as { notMistakeWhen?: string }).notMistakeWhen ?? ''}
                onChange={(e) => touch(setDef)({ ...def, notMistakeWhen: e.target.value || undefined })}
                rows={3}
                maxLength={1500}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
              />
            </Field>
          )}
        </fieldset>

        {ruleType && parsed?.ok && (
          <div className="rounded-md border border-slate-200 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Test on recent chats</span>
              <Button onClick={runTest} loading={busy === 'test'}>
                <FlaskConical className="size-4" /> Run test
              </Button>
            </div>
            {test && (
              <div className="mt-2 space-y-2 text-sm">
                <p className="text-slate-700">
                  {new Set(test.hits.map((h) => h.chat.id)).size} of {test.chats} recent chats would get a finding ({test.hits.length} in total).
                  {test.chats === 0 && ' No chats have been read yet.'}
                </p>
                <ul className="relative max-h-60 divide-y divide-slate-100 overflow-y-auto">
                  {test.hits.slice(0, 30).map((h, i) => (
                    <li key={i} className="py-1.5 text-xs">
                      <Link to={`/monitoring/${h.chat.id}?seq=${h.seq}`} target="_blank" className="font-medium text-brand-700 hover:underline">
                        {h.chat.agentName} · message #{h.seq}
                      </Link>
                      <p className="text-slate-600">“{h.text}”</p>
                      <p className="text-slate-500">{h.reason}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {rule && status !== 'retired' && (status === 'approved' || rule.sopDefined) && (can('sop.manage_rules') || can('sop.approve_rules')) && (
            <Button variant="danger" className="mr-auto" loading={busy === 'retire'} onClick={async () => (await confirmDialog({ title: general ? 'Turn this check off?' : 'Retire this rule?', message: 'It stops being checked. Past QA results are kept.', confirmLabel: general ? 'Turn off' : 'Retire', danger: true })) && void act('retire', 'retire')}>
              {general ? 'Turn off' : 'Retire'}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {editable && (
            <Button onClick={save} loading={busy === 'save'} disabled={!title.trim() || (!!rule && !dirty) || (!!single && sentence.trim().length < 6)}>
              {direct && ruleType && parsed?.ok ? 'Save (in effect)' : rule ? (status === 'approved' ? 'Save (needs approval again)' : 'Save changes') : 'Save rule'}
            </Button>
          )}
          {rule && status === 'draft' && can('sop.approve_rules') && (
            <Button variant="primary" loading={busy === 'approve'} disabled={dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => void act('approve', 'approve')}>
              {general ? 'Approve and turn on' : 'Approve'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ type-specific settings

const lines = (v: unknown) => (Array.isArray(v) ? (v as string[]).join('\n') : '');
const toList = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function ListField({ label, hint, value, onChange }: { label: string; hint?: string; value: unknown; onChange: (v: string[]) => void }) {
  // Keep the raw text while typing so empty lines are not removed under the cursor.
  const [raw, setRaw] = useState(lines(value));
  return (
    <Field label={label} hint={hint ?? 'One per line. Any language; capital letters and spacing do not matter.'}>
      <textarea
        value={raw}
        rows={3}
        onChange={(e) => {
          setRaw(e.target.value);
          onChange(toList(e.target.value));
        }}
        className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs focus:border-brand-500 focus:outline-none"
      />
    </Field>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3">{children}</div>;
}

function DefinitionForm({ type, def, onChange }: { type: RuleType; def: Def; onChange: (d: Def) => void }) {
  const set = (k: string) => (v: unknown) => onChange({ ...def, [k]: v });
  switch (type) {
    case 'required_phrase':
      return (
        <Row>
          <ListField label="The agent must say one of" value={def.phrases} onChange={set('phrases')} />
          <Field label="In which reply">
            <Select value={String(def.scope ?? 'any')} onChange={(e) => set('scope')(e.target.value)}>
              <option value="any">Any agent reply</option>
              <option value="first">The first agent reply</option>
              <option value="last">The last agent replies (last 2)</option>
              <option value="if_customer_silent">Before closing, when the customer did not reply after the welcome (after a workflow)</option>
            </Select>
          </Field>
        </Row>
      );
    case 'forbidden_phrase':
      return (
        <Row>
          <ListField label="The agent must never say" value={def.phrases} onChange={set('phrases')} />
          <Field label="Where" hint="After workflow: only the agent's first 2 replies, and only when the customer went through an ICX workflow menu first.">
            <Select value={String(def.scope ?? 'any')} onChange={(e) => set('scope')(e.target.value)}>
              <option value="any">Any agent reply</option>
              <option value="after_workflow">First replies after a workflow</option>
            </Select>
          </Field>
          <label className="col-span-2 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={def.ignoreNegated !== false} onChange={(e) => set('ignoreNegated')(e.target.checked)} />
            <span>
              Read the meaning: not a finding in a negative sentence
              <span className="block text-xs text-slate-500">E.g. “it is not possible to process it immediately” is not a promise. Untick for words that must never appear at all (other platforms, rude words).</span>
            </span>
          </label>
        </Row>
      );
    case 'trigger_response':
      return (
        <>
          <Row>
            <ListField label="When the customer says" value={def.triggers} onChange={set('triggers')} />
            <ListField label="The agent must reply with one of" value={def.responses} onChange={set('responses')} />
          </Row>
          <Field label="Within the next … agent replies">
            <Input type="number" min={1} max={10} value={Number(def.withinAgentMessages ?? 3)} onChange={(e) => set('withinAgentMessages')(Number(e.target.value))} />
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={def.skipIfDetailsGiven === true} onChange={(e) => set('skipIfDetailsGiven')(e.target.checked)} />
            <span>
              Skip when the player already gave their details
              <span className="block text-xs text-slate-500">Username, an ID on its own, or a screenshot in the chat: the agent does not need to ask again.</span>
            </span>
          </label>
        </>
      );
    case 'sequence': {
      const steps = (def.steps as { label: string; phrases: string[] }[]) ?? [];
      const setStep = (i: number, s: { label: string; phrases: string[] }) => set('steps')(steps.map((x, j) => (j === i ? s : x)));
      return (
        <div className="space-y-2">
          {steps.map((s, i) => (
            <div key={i} className="grid grid-cols-[1fr_1.4fr_auto] items-start gap-2 rounded-md bg-slate-50 p-2">
              <Field label={`Step ${i + 1}`}>
                <Input value={s.label} placeholder="e.g. Verify identity" onChange={(e) => setStep(i, { ...s, label: e.target.value })} />
              </Field>
              <ListField label="Recognised by" hint="One per line." value={s.phrases} onChange={(p) => setStep(i, { ...s, phrases: p })} />
              <button type="button" aria-label={`Remove step ${i + 1}`} disabled={steps.length <= 2} onClick={() => set('steps')(steps.filter((_, j) => j !== i))} className="mt-7 rounded p-1 text-slate-400 hover:text-red-600 disabled:opacity-30">
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
          {steps.length < 8 && (
            <Button type="button" variant="ghost" onClick={() => set('steps')([...steps, { label: '', phrases: [] }])}>
              <Plus className="size-4" /> Add step
            </Button>
          )}
        </div>
      );
    }
    case 'fact_value':
      return (
        <>
          <ListField label="When the agent talks about" value={def.topics} onChange={set('topics')} />
          <Row>
            <ListField label="The correct value is" hint="e.g. 7 working days. One per line." value={def.correctValues} onChange={set('correctValues')} />
            <ListField label="Known wrong values (optional)" hint="e.g. 3 days. One per line." value={def.wrongValues} onChange={set('wrongValues')} />
          </Row>
        </>
      );
    case 'response_time':
      return (
        <Row>
          <Field label="Which reply">
            <Select value={String(def.measure)} onChange={(e) => set('measure')(e.target.value)}>
              <option value="first_response">First reply (from the hand-over after workflow / bot)</option>
              <option value="every_response">Every later reply</option>
            </Select>
          </Field>
          <Field label="Limit (seconds)" hint="e.g. 120 = 2 minutes">
            <Input type="number" min={10} max={86400} value={Number(def.maxSeconds ?? 120)} onChange={(e) => set('maxSeconds')(Number(e.target.value))} />
          </Field>
        </Row>
      );
    case 'template_similarity':
      return (
        <>
          <ListField label="Agent replies that contain" value={def.triggers} onChange={set('triggers')} />
          <Field label="must be close to this standard wording">
            <textarea value={String(def.template ?? '')} rows={3} onChange={(e) => set('template')(e.target.value)} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none" />
          </Field>
          <Field label="Minimum similarity (%)">
            <Input type="number" min={20} max={100} value={Math.round(Number(def.minSimilarity ?? 0.6) * 100)} onChange={(e) => set('minSimilarity')(Number(e.target.value) / 100)} />
          </Field>
        </>
      );
    case 'message_hygiene': {
      const checks = (def.checks as string[]) ?? [];
      const toggle = (c: string) => set('checks')(checks.includes(c) ? checks.filter((x) => x !== c) : [...checks, c]);
      return (
        <div className="space-y-2">
          {(
            [
              ['all_caps', 'All capitals'],
              ['empty', 'Empty message'],
              ['duplicate', 'Spam: the same message repeated'],
              ['too_long', 'Too long'],
              ['same_language', 'Reply in the customer\'s language (English / Hindi / Urdu)'],
              ['early_close', 'Premature closing: closed soon after "anything else?" / "are you still connected?" with no reply'],
              ['wrong_brand', 'Wrong brand: another brand\'s name or link shared'],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-brand-600" checked={checks.includes(k)} onChange={() => toggle(k)} /> {l}
            </label>
          ))}
          {checks.includes('early_close') && (
            <Field label="Wait at least … minutes for the player's reply">
              <Input type="number" min={0.5} max={30} step={0.5} value={Number(def.minCloseMinutes ?? 2)} onChange={(e) => set('minCloseMinutes')(Number(e.target.value))} />
            </Field>
          )}
          {checks.includes('duplicate') && (
            <Field label="Spam when the same message is sent … times">
              <Input type="number" min={2} max={10} value={Number(def.duplicateTimes ?? 3)} onChange={(e) => set('duplicateTimes')(Number(e.target.value))} />
            </Field>
          )}
          {checks.includes('too_long') && (
            <Field label="Maximum characters">
              <Input type="number" min={50} max={5000} value={Number(def.maxLength ?? 1000)} onChange={(e) => set('maxLength')(Number(e.target.value))} />
            </Field>
          )}
        </div>
      );
    }
  }
}
