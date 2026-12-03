import { lazy, Suspense } from 'react'
const AccountMenu = lazy(() =>
  import('./BetterAuthUserMenu').then((module) => ({
    default: module.BetterAuthUserMenu
  }))
)
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult
} from '@tanstack/react-query'
import { safeAppPath } from '@/lib/auth/safe-path'
import {
  ArrowDownLeft,
  ArrowRight,
  ChevronRight,
  Clock3,
  FileClock,
  Folder,
  Inbox,
  LayoutDashboard,
  Mail,
  Moon,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  X,
  Play,
  RefreshCw,
  Server,
  Trash2,
  PlugZap,
  AtSign
} from 'lucide-react'
import { ConditionEditor } from './ConditionEditor'
import {
  accountChoiceMessage,
  accountChoiceMissing,
  ruleInput,
  type Rule,
  type RuleDefinition
} from '../lib/rules'
import { accountInput, type MailAccount } from '../lib/accounts'
import type { getRun, listRuns, history } from '../server/store'

type Run = Awaited<ReturnType<typeof listRuns>>[number]
type Detail = Awaited<ReturnType<typeof getRun>>
type Revision = Awaited<ReturnType<typeof history>>[number]
type State = {
  rules: Rule[]
  runs: Run[]
  accounts: MailAccount[]
  liveEnabled: boolean
  accountsAvailable: boolean
}
type View = 'overview' | 'rules' | 'runs' | 'accounts'
class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}
async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown
): Promise<T> {
  const response = await fetch('/api/' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  const result = await response.json()
  if (!response.ok)
    throw new RequestError(
      result.error || 'The request failed.',
      response.status
    )
  return result as T
}
const date = (value: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London'
  }).format(new Date(value))
const status = (value: string) => value.replaceAll('_', ' ')
const modes: Record<RuleDefinition['kind'], string> = {
  sender: 'Exact sender',
  domain: 'Exact domain',
  subject: 'Exact subject',
  conditions: 'Custom conditions'
}

function Badge({ value, label }: { value: string; label?: string }) {
  return (
    <span className={'badge ' + value}>
      <span />
      {label ?? status(value)}
    </span>
  )
}
const accountBadge = (a: MailAccount) =>
  a.checkStatus === 'ok'
    ? { value: 'succeeded', label: 'connected' }
    : a.checkStatus === 'failed'
      ? { value: 'failed', label: 'failed' }
      : { value: 'queued', label: 'unchecked' }
const scopeLabel = (rule: Rule, accounts: MailAccount[]) =>
  rule.accountScope === 'all'
    ? 'All mail accounts'
    : rule.accountIds.length
      ? rule.accountIds
          .map((id) => accounts.find((a) => a.id === id)?.name || 'Removed')
          .join(', ')
      : 'No mail account chosen'
function Dialog({
  title,
  children,
  onClose,
  wide = false
}: {
  title: string
  children: React.ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'dialog wide' : 'dialog'}
      onCancel={onClose}
    >
      <div className='dialog-heading'>
        <h2>{title}</h2>
        <button className='icon-button' onClick={onClose} aria-label='Close'>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function RuleEditor({
  rule,
  accounts,
  onClose,
  onSaved
}: {
  rule: Rule | null
  accounts: MailAccount[]
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<RuleDefinition>(
    rule || {
      name: '',
      schemaVersion: 2,
      kind: 'sender',
      value: '',
      destination: '',
      enabled: false,
      subjectContains: '',
      keepSubjects: [],
      replyDomain: '',
      accountScope: 'selected',
      // A single account is the obvious default; with several, choose explicitly.
      accountIds: accounts.length === 1 ? [accounts[0].id] : []
    }
  )
  const [error, setError] = useState('')
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) {
      errorRef.current?.focus()
      errorRef.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [error])
  const [showHistory, setShowHistory] = useState(false)
  const historyQuery = useQuery({
    queryKey: ['revisions', rule?.id],
    queryFn: () => request<Revision[]>('rules/' + rule!.id + '/revisions'),
    enabled: !!rule && showHistory
  })
  const save = useMutation({
    mutationFn: () =>
      request('rules' + (rule ? '/' + rule.id : ''), rule ? 'PATCH' : 'POST', {
        ...form,
        keepSubjects: form.keepSubjects.map((v) => v.trim()).filter(Boolean),
        revision: rule?.revision
      }),
    onSuccess: onSaved,
    onError: (e) => setError(e.message)
  })
  const field = (key: keyof RuleDefinition, value: unknown) =>
    setForm((f) => ({ ...f, [key]: value }))
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const parsed = ruleInput.safeParse({
      ...form,
      keepSubjects: form.keepSubjects.map((v) => v.trim()).filter(Boolean)
    })
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.message).join('. '))
      return
    }
    if (accountChoiceMissing(parsed.data)) {
      setError(accountChoiceMessage)
      return
    }
    setError('')
    save.mutate()
  }
  return (
    <Dialog title={rule ? 'Edit rule' : 'New rule'} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <p className='muted form-intro'>
          Choose what belongs in a folder. Uncertain messages stay in your
          inbox.
        </p>
        {error && (
          <div
            role='alert'
            ref={errorRef}
            tabIndex={-1}
            className='notice danger'
          >
            {error}
          </div>
        )}
        <label>
          Rule name
          <input
            value={form.name}
            onChange={(e) => field('name', e.target.value)}
            placeholder='e.g. Monthly receipts'
            maxLength={100}
          />
        </label>
        {rule?.migrationRequired && (
          <div role='status' className='notice'>
            This older policy is paused and requires migration. Its saved
            revisions are preserved. Rebuild its conditions or import its
            private definition before enabling it.
          </div>
        )}
        <label>
          Match type
          <select
            aria-label='Match type'
            value={form.kind}
            onChange={(e) => field('kind', e.target.value)}
          >
            {Object.entries(modes).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {form.kind === 'conditions' ? (
          <ConditionEditor
            label='Match conditions'
            value={form.match}
            onChange={(v) => field('match', v)}
          />
        ) : (
          <label>
            {form.kind === 'domain'
              ? 'Domain'
              : form.kind === 'subject'
                ? 'Exact subject'
                : 'Sender or match value'}
            <input
              value={form.value}
              onChange={(e) => field('value', e.target.value)}
              placeholder={
                form.kind === 'sender'
                  ? 'receipts@example.test'
                  : 'example.test'
              }
            />
          </label>
        )}
        <label>
          Destination folder
          <div className='input-icon'>
            <Folder size={17} />
            <input
              value={form.destination}
              onChange={(e) => field('destination', e.target.value)}
              placeholder='INBOX/Receipts/Example'
            />
          </div>
          <small>The folder must already exist in each chosen mailbox.</small>
        </label>
        <fieldset className='account-scope'>
          <legend>Applies to</legend>
          {accounts.length ? (
            <>
              <label className='check-row'>
                <input
                  type='radio'
                  name='account-scope'
                  checked={form.accountScope === 'all'}
                  onChange={() => field('accountScope', 'all')}
                />
                <span>
                  All my mail accounts
                  <small>Includes accounts you add later.</small>
                </span>
              </label>
              <label className='check-row'>
                <input
                  type='radio'
                  name='account-scope'
                  checked={form.accountScope === 'selected'}
                  onChange={() => field('accountScope', 'selected')}
                />
                Selected accounts
              </label>
              {form.accountScope === 'selected' && (
                <div className='account-choices'>
                  {accounts.map((a) => (
                    <label key={a.id} className='check-row'>
                      <input
                        type='checkbox'
                        checked={form.accountIds.includes(a.id)}
                        onChange={(e) =>
                          field(
                            'accountIds',
                            e.target.checked
                              ? [...form.accountIds, a.id]
                              : form.accountIds.filter((id) => id !== a.id)
                          )
                        }
                      />
                      <span>
                        {a.name}
                        <small>{a.username}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className='muted'>
              Add a mail account before enabling rules.{' '}
              <Link to='/accounts' className='text-button'>
                Mail accounts <ArrowRight size={14} />
              </Link>
            </p>
          )}
        </fieldset>
        <details className='exceptions'>
          <summary>Conditions & keep exceptions</summary>
          <label>
            Subject must contain
            <input
              value={form.subjectContains}
              onChange={(e) => field('subjectContains', e.target.value)}
              placeholder='Optional'
            />
          </label>
          <label>
            Keep subjects containing
            <textarea
              value={form.keepSubjects.join('\n')}
              onChange={(e) =>
                field('keepSubjects', e.target.value.split('\n'))
              }
              placeholder={
                'One phrase per line\nPassword reset\nSecurity alert'
              }
            />
          </label>
          <label>
            Allowed reply-to domain
            <input
              value={form.replyDomain}
              onChange={(e) => field('replyDomain', e.target.value)}
              placeholder='Optional, e.g. example.com'
            />
          </label>
          <label className='check-row'>
            <input
              type='checkbox'
              checked={!!form.keepWhen}
              onChange={(e) =>
                field(
                  'keepWhen',
                  e.target.checked
                    ? { field: 'subject', op: 'contains', value: '' }
                    : undefined
                )
              }
            />
            Use condition-based keep exceptions
          </label>
          {form.keepWhen && (
            <ConditionEditor
              label='Keep conditions'
              value={form.keepWhen}
              onChange={(v) => field('keepWhen', v)}
            />
          )}
        </details>
        <label className='check-row'>
          <input
            type='checkbox'
            checked={form.enabled}
            onChange={(e) => field('enabled', e.target.checked)}
          />
          <span>
            Enable this rule
            <small>Enabled rules are included in previews and live runs.</small>
          </span>
        </label>
        {rule && (
          <div className='revision-section'>
            <button
              type='button'
              className='text-button'
              onClick={() => setShowHistory((v) => !v)}
            >
              <FileClock size={16} />
              Revision {rule.revision} · {showHistory ? 'Hide' : 'View'} history
            </button>
            {showHistory && (
              <div className='revision-list'>
                {historyQuery.isLoading ? (
                  'Loading history…'
                ) : historyQuery.error ? (
                  <p role='alert'>{historyQuery.error.message}</p>
                ) : (
                  historyQuery.data?.map((r) => (
                    <div key={r.id}>
                      <strong>Revision {r.revision}</strong>
                      <span>{date(r.createdAt)}</span>
                      <small>
                        {r.definition.name} · {r.definition.destination} ·{' '}
                        {r.definition.enabled ? 'Enabled' : 'Paused'}
                      </small>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
        <footer className='dialog-footer'>
          <button type='button' className='button secondary' onClick={onClose}>
            Cancel
          </button>
          <button className='button primary' disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save rule'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
function RunDetails({ run, onClose }: { run: Run; onClose: () => void }) {
  const query = useQuery({
    queryKey: ['run', run.id],
    queryFn: () => request<Detail>('runs/' + run.id),
    refetchInterval:
      run.status === 'queued' || run.status === 'running' ? 2000 : false
  })
  const detail = query.data
  return (
    <Dialog
      title={run.mode === 'dry_run' ? 'Preview details' : 'Run details'}
      onClose={onClose}
      wide
    >
      {query.error ? (
        <p role='alert' className='notice danger'>
          {query.error.message}
        </p>
      ) : !detail ? (
        <p>Loading run…</p>
      ) : (
        <>
          <div className='run-metadata'>
            <Badge value={detail.status} />
            <span>{date(detail.createdAt)} · Europe/London</span>
            <span>{detail.accountName || 'No mail account'}</span>
            <span>
              {detail.snapshot.filter((r) => r.enabled).length} active rules
            </span>
          </div>
          {detail.error && (
            <div role='alert' className='notice danger'>
              {detail.error}
            </div>
          )}
          {detail.status === 'queued' && (
            <div className='notice'>
              Waiting for the mailbox worker. This page updates when processing
              starts.
            </div>
          )}
          <div className='run-totals'>
            {Object.entries(detail.counts).map(([key, n]) => (
              <div key={key}>
                <strong>{n}</strong>
                <span>{status(key)}</span>
              </div>
            ))}
            {!Object.keys(detail.counts).length && (
              <p className='muted'>No results recorded yet.</p>
            )}
          </div>
          <h3>Message decisions</h3>
          {detail.messages.length ? (
            <div className='decision-list'>
              {detail.messages.map((m) => (
                <article key={m.id}>
                  <div className='decision-icon'>
                    <Mail size={18} />
                  </div>
                  <div>
                    <strong>{m.subject || 'Subject not retained'}</strong>
                    <p>{m.decision.reason}</p>
                    {m.decision.destination && (
                      <small>
                        <Folder size={13} />
                        {m.decision.destination}
                      </small>
                    )}
                    {m.error && <p className='error-text'>{m.error}</p>}
                  </div>
                  <Badge value={m.outcome} />
                </article>
              ))}
            </div>
          ) : (
            <div className='empty compact'>
              <Inbox size={26} />
              <p>
                {detail.status === 'succeeded'
                  ? 'No matching messages in the inbox.'
                  : 'Message decisions will appear here.'}
              </p>
            </div>
          )}
          <details className='snapshot'>
            <summary>Rules used for this run</summary>
            {detail.snapshot.map((r) => (
              <div key={r.id}>
                <strong>{r.name}</strong>
                <span>
                  Revision {r.revision} · {r.enabled ? 'Enabled' : 'Paused'}
                </span>
                <small>{r.destination}</small>
              </div>
            ))}
          </details>
          <p className='footnote'>
            Run {detail.id}
            <br />
            Build {detail.sourceRevision}
          </p>
        </>
      )}
    </Dialog>
  )
}
function RunList({
  runs,
  onOpen
}: {
  runs: Run[]
  onOpen: (run: Run) => void
}) {
  return runs.length ? (
    <div className='run-list'>
      {runs.map((run) => (
        <button key={run.id} onClick={() => onOpen(run)} className='run-row'>
          <span className={'run-icon ' + run.mode}>
            {run.mode === 'dry_run' ? (
              <Search size={19} />
            ) : (
              <ArrowDownLeft size={19} />
            )}
          </span>
          <span className='run-label'>
            <strong>
              {run.mode === 'dry_run' ? 'Inbox preview' : 'Inbox sweep'}
              {run.accountName ? ' · ' + run.accountName : ''}
            </strong>
            <small>
              {date(run.createdAt)}
              {run.trigger === 'imap'
                ? ' · new mail'
                : run.trigger === 'schedule'
                  ? ' · scheduled'
                  : ''}
            </small>
          </span>
          <span className='run-count'>
            {run.counts.moved || run.counts.would_move || 0}
            <small>{run.mode === 'dry_run' ? 'proposed' : 'moved'}</small>
          </span>
          <Badge value={run.status} />
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  ) : (
    <div className='empty'>
      <FileClock size={30} />
      <h3>No runs yet</h3>
      <p>
        Enable a rule and preview your inbox.
        <br />
        Every run will leave a record here.
      </p>
    </div>
  )
}
const listenerText = (a: MailAccount) => {
  if (!a.listenerStatus || !a.listenerAt) return ''
  if (Date.now() - new Date(a.listenerAt).getTime() > 600_000) return ''
  return a.listenerStatus === 'listening'
    ? 'Watching for new mail'
    : 'Reconnecting to watch for new mail'
}
function AccountList({
  state,
  onOpen,
  onAdd
}: {
  state: State
  onOpen: (account: MailAccount) => void
  onAdd: () => void
}) {
  return (
    <>
      {!state.accountsAvailable && (
        <div role='status' className='notice'>
          Mail accounts are not available yet. The server needs its mailbox
          encryption key before passwords can be stored.
        </div>
      )}
      <section className='panel rule-panel'>
        <div className='rule-table-head'>
          <span>Account</span>
          <span>Server</span>
          <span>Status</span>
          <span />
        </div>
        {state.accounts.length ? (
          state.accounts.map((account) => {
            const badge = accountBadge(account)
            const listening = listenerText(account)
            return (
              <button
                key={account.id}
                className='rule-row'
                onClick={() => onOpen(account)}
              >
                <span className='rule-identity'>
                  <span className='rule-symbol'>
                    <AtSign size={19} />
                  </span>
                  <span>
                    <strong>{account.name}</strong>
                    <small>{account.username}</small>
                  </span>
                </span>
                <span className='rule-folder'>
                  <Server size={15} />
                  <span>
                    {account.host}
                    {account.port !== 993 ? ':' + account.port : ''}
                    {listening && <small>{listening}</small>}
                  </span>
                </span>
                <Badge value={badge.value} label={badge.label} />
                <ChevronRight size={17} />
              </button>
            )
          })
        ) : (
          <div className='empty'>
            <AtSign size={28} />
            <h3>No mail accounts yet</h3>
            <p>
              Connect a mailbox with its IMAP server details.
              <br />
              Your rules can then sort one account or several.
            </p>
            {state.accountsAvailable && (
              <button className='button secondary' onClick={onAdd}>
                <Plus size={16} /> Add account
              </button>
            )}
          </div>
        )}
      </section>
      <div className='rules-footer'>
        <ShieldCheck size={16} />
        <p>
          Passwords are encrypted on the server and never shown again. Use an
          app password where your provider offers one. Postroom only reads your
          inbox and never deletes mail.
        </p>
      </div>
    </>
  )
}
function AccountEditor({
  account,
  onClose,
  onChanged
}: {
  account: MailAccount | null
  onClose: () => void
  onChanged: () => void
}) {
  const [current, setCurrent] = useState(account)
  const [form, setForm] = useState({
    name: account?.name || '',
    host: account?.host || '',
    port: String(account?.port || 993),
    username: account?.username || '',
    password: ''
  })
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  const after = (saved: MailAccount) => {
    setCurrent(saved)
    setForm((f) => ({ ...f, password: '' }))
    setError('')
    onChanged()
  }
  const save = useMutation({
    mutationFn: () =>
      request<MailAccount>(
        current ? 'accounts/' + current.id : 'accounts',
        current ? 'PATCH' : 'POST',
        { ...form, port: Number(form.port), revision: current?.revision }
      ),
    onSuccess: (saved) => {
      after(saved)
      if (saved.checkStatus === 'ok') onClose()
    },
    onError: (e) => setError(e.message)
  })
  const test = useMutation({
    mutationFn: () =>
      request<MailAccount>('accounts/' + current!.id + '/test', 'POST', {}),
    onSuccess: after,
    onError: (e) => setError(e.message)
  })
  const remove = useMutation({
    mutationFn: () => request('accounts/' + current!.id, 'DELETE'),
    onSuccess: () => {
      onChanged()
      onClose()
    },
    onError: (e) => {
      setConfirmDelete(false)
      setError(e.message)
    }
  })
  const busy = save.isPending || test.isPending || remove.isPending
  const field = (key: keyof typeof form, value: string) =>
    setForm((f) => ({ ...f, [key]: value }))
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const parsed = accountInput.safeParse(form)
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => i.message).join('. '))
      return
    }
    if (!current && !form.password) {
      setError('Enter the mailbox password.')
      return
    }
    setError('')
    save.mutate()
  }
  return (
    <Dialog
      title={current ? 'Edit mail account' : 'Add mail account'}
      onClose={onClose}
    >
      <form onSubmit={submit} noValidate autoComplete='off'>
        <p className='muted form-intro'>
          Use your provider&apos;s IMAP settings. Postroom checks the connection
          when you save.
        </p>
        {error && (
          <div
            role='alert'
            ref={errorRef}
            tabIndex={-1}
            className='notice danger'
          >
            {error}
          </div>
        )}
        {current &&
          !error &&
          (current.checkStatus === 'ok' ? (
            <div role='status' className='notice'>
              Connected. Postroom can read this inbox.
            </div>
          ) : current.checkStatus === 'failed' ? (
            <div role='status' className='notice danger'>
              {current.checkMessage || 'The last connection check failed.'}
            </div>
          ) : (
            <div role='status' className='notice'>
              This account has not been checked yet.
            </div>
          ))}
        <label>
          Account name
          <input
            value={form.name}
            onChange={(e) => field('name', e.target.value)}
            placeholder='e.g. Personal'
            maxLength={60}
          />
        </label>
        <div className='form-grid server-grid'>
          <label>
            IMAP server
            <input
              value={form.host}
              onChange={(e) => field('host', e.target.value)}
              placeholder='imap.example.com'
              autoCapitalize='none'
              spellCheck={false}
            />
          </label>
          <label>
            Port
            <input
              value={form.port}
              onChange={(e) => field('port', e.target.value)}
              inputMode='numeric'
              maxLength={5}
            />
          </label>
        </div>
        <label>
          Username
          <input
            value={form.username}
            onChange={(e) => field('username', e.target.value)}
            placeholder='you@example.com'
            autoCapitalize='none'
            spellCheck={false}
            autoComplete='off'
          />
        </label>
        <label>
          Password
          <input
            type='password'
            value={form.password}
            onChange={(e) => field('password', e.target.value)}
            placeholder={
              current ? 'Leave blank to keep the current password' : ''
            }
            autoComplete='new-password'
          />
          <small>
            Encrypted on the server and never shown again. An app password is
            recommended.
          </small>
        </label>
        {current && confirmDelete && (
          <div role='alert' className='notice danger'>
            Delete {current.name}? Rules that use only this account must be
            changed first. Run history is kept.
            <div className='inline-actions'>
              <button
                type='button'
                className='button secondary'
                onClick={() => setConfirmDelete(false)}
              >
                Keep account
              </button>
              <button
                type='button'
                className='button danger'
                disabled={busy}
                onClick={() => remove.mutate()}
              >
                {remove.isPending ? 'Deleting…' : 'Yes, delete account'}
              </button>
            </div>
          </div>
        )}
        <footer className='dialog-footer'>
          {current && (
            <>
              <button
                type='button'
                className='icon-button footer-start'
                aria-label='Delete account'
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={17} />
              </button>
              <button
                type='button'
                className='button secondary'
                disabled={busy}
                onClick={() => test.mutate()}
              >
                <PlugZap size={16} />
                {test.isPending ? 'Testing…' : 'Test connection'}
              </button>
            </>
          )}
          <button type='button' className='button secondary' onClick={onClose}>
            {current ? 'Done' : 'Cancel'}
          </button>
          <button className='button primary' disabled={busy}>
            {save.isPending ? 'Checking…' : 'Save account'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
export function Postroom({ view = 'overview' }: { view?: View }) {
  const state = useQuery({
    queryKey: ['state'],
    queryFn: () => request<State>('state'),
    refetchInterval: 5000
  })
  const navigate = useNavigate()
  const { href, pathname } = useLocation()
  // A server-confirmed 401 also handles expiry without relying on a stale
  // client session store immediately after sign-in.
  const signedOut =
    state.error instanceof RequestError && state.error.status === 401
  useEffect(() => {
    if (
      signedOut &&
      !state.isFetching &&
      ['/', '/rules', '/runs', '/accounts'].includes(pathname)
    )
      void navigate({
        href:
          '/auth/sign-in?redirectTo=' + encodeURIComponent(safeAppPath(href)),
        replace: true
      })
  }, [href, pathname, navigate, signedOut, state.isFetching])
  if (state.isPending || signedOut)
    return (
      <p role='status' className='empty'>
        Checking sign-in…
      </p>
    )
  return <Workspace view={view} state={state} />
}

function Workspace({
  view,
  state
}: {
  view: View
  state: UseQueryResult<State, Error>
}) {
  const client = useQueryClient()
  const [editor, setEditor] = useState<Rule | null | undefined>()
  const [accountEditor, setAccountEditor] = useState<
    MailAccount | null | undefined
  >()
  const [info, setInfo] = useState('')
  const [selected, setSelected] = useState<Run | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [message, setMessage] = useState('')
  const [dark, setDark] = useState(false)
  useEffect(() => {
    const preferred = localStorage.getItem('postroom-theme') === 'dark'
    setDark(preferred)
    document.documentElement.dataset.theme = preferred ? 'dark' : 'light'
  }, [])
  const toggleTheme = () => {
    const value = !dark
    setDark(value)
    document.documentElement.dataset.theme = value ? 'dark' : 'light'
    localStorage.setItem('postroom-theme', value ? 'dark' : 'light')
  }
  const queue = useMutation({
    mutationFn: (mode: 'dry_run' | 'live') =>
      request<Run[]>('runs', 'POST', { mode }),
    onSuccess: (runs) => {
      setMessage('')
      if (runs.length === 1) {
        setInfo('')
        setSelected(runs[0])
      } else
        setInfo(
          `Queued ${runs.length} runs, one for each mail account with enabled rules.`
        )
      void client.invalidateQueries({ queryKey: ['state'] })
    },
    onError: (e) => {
      setInfo('')
      setMessage(e.message)
    }
  })
  const data = state.data
  const active = data?.rules.filter((r) => r.enabled).length || 0
  const connected =
    data?.accounts.filter((a) => a.checkStatus === 'ok').length || 0
  const canRun = !!active && !!data?.accounts.length
  const filteredRules =
    data?.rules.filter(
      (r) =>
        (
          r.name +
          ' ' +
          r.value +
          ' ' +
          JSON.stringify(r.match || '') +
          ' ' +
          r.destination
        )
          .toLowerCase()
          .includes(search.toLowerCase()) &&
        (filter === 'all' || (filter === 'enabled' ? r.enabled : !r.enabled))
    ) || []
  const filteredRuns =
    data?.runs.filter(
      (r) =>
        (r.id + ' ' + r.status + ' ' + r.mode)
          .toLowerCase()
          .includes(search.toLowerCase()) &&
        (filter === 'all' || r.status === filter)
    ) || []
  return (
    <div className='app-shell'>
      <aside className='sidebar'>
        <Link to='/' className='brand'>
          <span className='brand-mark'>
            <Mail size={24} />
          </span>
          <span>
            Postroom<small>Mail, in order.</small>
          </span>
        </Link>
        <div className='workspace-label'>Workspace</div>
        <nav aria-label='Main navigation'>
          <Link to='/' className={view === 'overview' ? 'active' : ''}>
            <LayoutDashboard size={19} />
            Overview
          </Link>
          <Link
            to='/rules'
            aria-label='Rules'
            className={view === 'rules' ? 'active' : ''}
          >
            <SlidersHorizontal size={19} />
            Rules<span className='nav-count'>{data?.rules.length || 0}</span>
          </Link>
          <Link
            to='/accounts'
            aria-label='Mail accounts'
            className={view === 'accounts' ? 'active' : ''}
          >
            <AtSign size={19} />
            Accounts
            <span className='nav-count'>{data?.accounts.length || 0}</span>
          </Link>
          <Link to='/runs' className={view === 'runs' ? 'active' : ''}>
            <FileClock size={19} />
            Run history
          </Link>
        </nav>
        <div className='sidebar-bottom'>
          <div className='mailbox-note'>
            <span
              className={'connection-dot ' + (connected ? 'connected' : '')}
            />
            <div>
              Mail accounts
              <small>
                {data?.accounts.length
                  ? `${connected} of ${data.accounts.length} connected`
                  : 'None connected yet'}
              </small>
            </div>
          </div>
          <p>
            Every inbox.
            <br />
            Everything in its place.
          </p>
        </div>
      </aside>
      <div className='workspace'>
        <header className='topbar'>
          <span>
            Workspace <ChevronRight size={14} />
            <strong>
              {view === 'overview'
                ? 'Overview'
                : view === 'rules'
                  ? 'Rules'
                  : view === 'accounts'
                    ? 'Mail accounts'
                    : 'Run history'}
            </strong>
          </span>
          <div>
            <button
              onClick={toggleTheme}
              className='icon-button'
              aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            {data ? (
              <Suspense fallback={<Link to='/profile'>Profile</Link>}>
                <AccountMenu />
              </Suspense>
            ) : (
              <Link
                to='/auth/$path'
                params={{ path: 'sign-in' }}
                className='account-link'
              >
                Sign in <ShieldCheck size={16} />
              </Link>
            )}
          </div>
        </header>
        <main className='main-content'>
          <div className='page-heading'>
            <div>
              <h1>
                {view === 'overview'
                  ? 'Your inbox, in order.'
                  : view === 'rules'
                    ? 'Rules'
                    : view === 'accounts'
                      ? 'Mail accounts'
                      : 'Run history'}
              </h1>
              <p>
                {view === 'overview'
                  ? 'A home for your mail rules, and a record of every decision.'
                  : view === 'rules'
                    ? 'Decide what moves. Keep everything else in your inbox.'
                    : view === 'accounts'
                      ? 'Connect the mailboxes your rules sort. Only you can see them.'
                      : 'See what happened, which rules ran, and what stayed.'}
              </p>
            </div>
            {data &&
              (view === 'accounts' ? (
                <button
                  className='button primary'
                  onClick={() => setAccountEditor(null)}
                  disabled={!data.accountsAvailable}
                >
                  <Plus size={17} /> Add account
                </button>
              ) : (
                <button
                  className='button primary'
                  onClick={() =>
                    view === 'rules' ? setEditor(null) : queue.mutate('dry_run')
                  }
                  disabled={view !== 'rules' && (!canRun || queue.isPending)}
                >
                  {view === 'rules' ? <Plus size={17} /> : <Search size={17} />}{' '}
                  {view === 'rules' ? 'New rule' : 'Preview inbox'}
                </button>
              ))}
          </div>
          {message && (
            <div role='alert' className='notice danger'>
              {message}
            </div>
          )}
          {info && (
            <div role='status' className='notice'>
              {info}
            </div>
          )}
          {state.isLoading ? (
            <div className='empty'>
              <RefreshCw size={24} className='loading' />
              <p>Loading your workspace…</p>
            </div>
          ) : state.error ? (
            <div className='welcome-panel'>
              <span className='large-mail'>
                <Mail size={34} />
              </span>
              <h2>Unable to load your workspace</h2>
              <p role='alert'>{state.error.message}</p>
              <button
                className='button primary'
                onClick={() => void state.refetch()}
              >
                Try again <RefreshCw size={17} />
              </button>
            </div>
          ) : (
            data && (
              <>
                {view === 'overview' && (
                  <>
                    <div className='overview-strip'>
                      <div>
                        <span className='stat-icon'>
                          <SlidersHorizontal size={20} />
                        </span>
                        <div>
                          <span>Active rules</span>
                          <strong>
                            {active}
                            <small> / {data.rules.length}</small>
                          </strong>
                        </div>
                        <Link to='/rules' aria-label='Manage rules'>
                          <ArrowRight size={18} />
                        </Link>
                      </div>
                      <div>
                        <span className='stat-icon'>
                          <FileClock size={20} />
                        </span>
                        <div>
                          <span>Recorded runs</span>
                          <strong>
                            {data.runs.length}
                            <small>
                              {data.runs.length === 100 ? ' latest' : ''}
                            </small>
                          </strong>
                        </div>
                        <Link to='/runs' aria-label='View run history'>
                          <ArrowRight size={18} />
                        </Link>
                      </div>
                      <div>
                        <span className='stat-icon'>
                          <ShieldCheck size={20} />
                        </span>
                        <div>
                          <span>Live sorting</span>
                          <strong className='text-stat'>
                            {data.liveEnabled ? 'Available' : 'Paused'}
                          </strong>
                        </div>
                        <span
                          className={
                            'connection-dot ' +
                            (data.liveEnabled ? 'connected' : '')
                          }
                        />
                      </div>
                    </div>
                    <section className='inbox-panel'>
                      <pre className='inbox-illustration' aria-hidden='true'>
                        {
                          '  +----------+\n  |  INBOX   |\n  |  >_      |\n[============]'
                        }
                      </pre>
                      <div>
                        <h2>A little structure. A lot less sorting.</h2>
                        <p>
                          Match a sender, choose a folder, then preview.
                          <br />
                          Your mail only moves when live sorting is enabled.
                        </p>
                        <Link to='/rules' className='text-button'>
                          Manage your rules <ArrowRight size={16} />
                        </Link>
                      </div>
                      <div className='safety-note'>
                        <ShieldCheck size={22} />
                        <strong>Careful by default</strong>
                        <span>
                          Uncertain messages
                          <br />
                          stay in your inbox.
                        </span>
                      </div>
                    </section>
                    <div className='section-heading'>
                      <div>
                        <h2>Recent activity</h2>
                        <p>Previews and inbox sweeps, with the details kept.</p>
                      </div>
                      <Link to='/runs' className='text-button'>
                        All runs <ArrowRight size={15} />
                      </Link>
                    </div>
                    <section className='panel'>
                      <RunList
                        runs={data.runs.slice(0, 5)}
                        onOpen={setSelected}
                      />
                    </section>
                    <div className='bottom-grid'>
                      <section className='panel getting-started'>
                        <span className='stat-icon'>
                          <Folder size={21} />
                        </span>
                        <h3>Your rules, all together</h3>
                        <p>
                          {data.rules.length} rules configured.{' '}
                          {active
                            ? `${active} ready for the next run.`
                            : 'Review and enable a rule to start previewing.'}
                        </p>
                        <Link to='/rules' className='text-button'>
                          Open rules <ArrowRight size={15} />
                        </Link>
                      </section>
                      <section className='panel getting-started'>
                        <span className='stat-icon'>
                          <Clock3 size={21} />
                        </span>
                        <h3>Ready for a regular sweep</h3>
                        <p>
                          Run previews here. Scheduled sorting starts after the
                          mailbox is connected and verified.
                        </p>
                        <button
                          className='text-button'
                          disabled={
                            !canRun || !data.liveEnabled || queue.isPending
                          }
                          onClick={() => queue.mutate('live')}
                        >
                          <Play size={15} />
                          Run inbox sweep
                        </button>
                      </section>
                    </div>
                  </>
                )}
                {view === 'rules' && (
                  <>
                    <div className='toolbar'>
                      <div className='search-field'>
                        <Search size={17} />
                        <input
                          aria-label='Search rules'
                          placeholder='Search rules, senders or folders'
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      </div>
                      <select
                        aria-label='Filter rules'
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                      >
                        <option value='all'>All rules</option>
                        <option value='enabled'>Enabled</option>
                        <option value='paused'>Paused</option>
                      </select>
                    </div>
                    <section className='panel rule-panel'>
                      <div className='rule-table-head'>
                        <span>Rule</span>
                        <span>Destination</span>
                        <span>Status</span>
                        <span />
                      </div>
                      {filteredRules.length ? (
                        filteredRules.map((rule) => (
                          <button
                            key={rule.id}
                            className='rule-row'
                            onClick={() => setEditor(rule)}
                          >
                            <span className='rule-identity'>
                              <span className={'rule-symbol ' + rule.kind}>
                                <Mail size={19} />
                              </span>
                              <span>
                                <strong>{rule.name}</strong>
                                <small>
                                  {rule.migrationRequired
                                    ? 'Private definition needs migration'
                                    : rule.kind === 'conditions'
                                      ? 'Custom conditions'
                                      : rule.value}
                                </small>
                              </span>
                            </span>
                            <span className='rule-folder'>
                              <Folder size={15} />
                              <span>
                                {rule.destination.replace('INBOX/', '')}
                                <small>{scopeLabel(rule, data.accounts)}</small>
                              </span>
                            </span>
                            <Badge
                              value={rule.enabled ? 'enabled' : 'paused'}
                            />
                            <ChevronRight size={17} />
                          </button>
                        ))
                      ) : (
                        <div className='empty'>
                          <Search size={28} />
                          <h3>
                            {search ? 'No matching rules' : 'No rules here yet'}
                          </h3>
                          <p>
                            {search
                              ? 'Try a different sender, name or folder.'
                              : 'Add your first rule to start organising mail.'}
                          </p>
                        </div>
                      )}
                    </section>
                    <div className='rules-footer'>
                      <ShieldCheck size={16} />
                      <p>
                        Rules never delete mail or change its read status.
                        Conflicting matches stay in your inbox.
                      </p>
                    </div>
                  </>
                )}
                {view === 'accounts' && (
                  <AccountList
                    state={data}
                    onOpen={(a) => setAccountEditor(a)}
                    onAdd={() => setAccountEditor(null)}
                  />
                )}
                {view === 'runs' && (
                  <>
                    <div className='toolbar'>
                      <div className='search-field'>
                        <Search size={17} />
                        <input
                          aria-label='Search runs'
                          placeholder='Search by status, mode or run ID'
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      </div>
                      <select
                        aria-label='Filter runs'
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                      >
                        <option value='all'>All statuses</option>
                        {[
                          'queued',
                          'running',
                          'succeeded',
                          'partial',
                          'failed',
                          'interrupted'
                        ].map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <button
                        className='button secondary'
                        disabled={
                          !canRun || !data.liveEnabled || queue.isPending
                        }
                        onClick={() => queue.mutate('live')}
                      >
                        <Play size={15} />
                        Run sweep
                      </button>
                    </div>
                    <section className='panel'>
                      <RunList runs={filteredRuns} onOpen={setSelected} />
                    </section>
                    <p className='footnote'>
                      Showing up to 100 recent runs. Times shown in
                      Europe/London.
                    </p>
                  </>
                )}
              </>
            )
          )}
          <footer className='page-footer'>
            <span>Postroom</span>
            <span>Simple rules. A clear paper trail.</span>
          </footer>
        </main>
      </div>
      {editor !== undefined && (
        <RuleEditor
          rule={editor}
          accounts={data?.accounts || []}
          onClose={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined)
            void client.invalidateQueries({ queryKey: ['state'] })
          }}
        />
      )}
      {selected && (
        <RunDetails run={selected} onClose={() => setSelected(null)} />
      )}
      {accountEditor !== undefined && (
        <AccountEditor
          account={accountEditor}
          onClose={() => setAccountEditor(undefined)}
          onChanged={() =>
            void client.invalidateQueries({ queryKey: ['state'] })
          }
        />
      )}
    </div>
  )
}
