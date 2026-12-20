import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Play, Search } from 'lucide-react'
import { request, type Run } from '../lib/api'
import { runFilters, runStatuses } from '../lib/run-filters'

const empty = { q: '', from: '', to: '', status: '', mode: '', trigger: '' }
type RunPage = { runs: Run[]; hasMore: boolean }

export function RunHistory({
  canSweep,
  onSweep,
  children
}: {
  canSweep: boolean
  onSweep: () => void
  children: (runs: Run[]) => ReactNode
}) {
  const [filters, setFilters] = useState(empty)
  const [search, setSearch] = useState('')
  const [cursors, setCursors] = useState<string[]>([])
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.q), 250)
    return () => clearTimeout(timer)
  }, [filters.q])

  function update(changes: Partial<typeof empty>) {
    setFilters({ ...filters, ...changes })
    setCursors([])
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value.trim()) params.set(key, value.trim())
  }
  const before = cursors.at(-1)
  if (before) params.set('before', before)
  const validation = runFilters.safeParse(Object.fromEntries(params))
  const ready = validation.success && filters.q === search
  const query = useQuery({
    queryKey: ['runs', params.toString()],
    queryFn: () => request<RunPage>('runs?' + params),
    enabled: ready,
    refetchInterval: 5000
  })
  const filtered = Object.values(filters).some(Boolean)
  const page = ready ? query.data : undefined
  function navigate(next: string[]) {
    setCursors(next)
    top.current?.scrollIntoView({ block: 'start' })
  }
  const pagination = page && (before || page.hasMore) && (
    <div className='run-pagination'>
      <button
        className='text-button'
        aria-label='Newer runs'
        disabled={!before}
        onClick={() => navigate(cursors.slice(0, -1))}
      >
        <ArrowLeft size={15} /> Newer
      </button>
      <span>Page {cursors.length + 1}</span>
      <button
        className='text-button'
        aria-label='Older runs'
        disabled={!page.hasMore}
        onClick={() => navigate([...cursors, page.runs.at(-1)!.id])}
      >
        Older <ArrowRight size={15} />
      </button>
    </div>
  )
  return (
    <div className='run-history' ref={top}>
      <div className='toolbar'>
        <div className='search-field'>
          <Search size={17} />
          <input
            type='search'
            aria-label='Search runs'
            placeholder='Mailbox, status, mode or run ID'
            maxLength={200}
            value={filters.q}
            onChange={(e) => update({ q: e.target.value })}
          />
        </div>
        <select
          aria-label='Filter runs'
          value={filters.status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value=''>All statuses</option>
          {runStatuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          className='button secondary'
          disabled={!canSweep}
          onClick={onSweep}
        >
          <Play size={15} /> Run sweep
        </button>
      </div>
      <div className='run-filters'>
        <label>
          From date
          <input
            type='date'
            value={filters.from}
            onChange={(e) => update({ from: e.target.value })}
          />
        </label>
        <label>
          To date
          <input
            type='date'
            value={filters.to}
            onChange={(e) => update({ to: e.target.value })}
          />
        </label>
        <label>
          Run mode
          <select
            value={filters.mode}
            onChange={(e) => update({ mode: e.target.value })}
          >
            <option value=''>All modes</option>
            <option value='dry_run'>Preview</option>
            <option value='live'>Live sweep</option>
          </select>
        </label>
        <label>
          Run trigger
          <select
            value={filters.trigger}
            onChange={(e) => update({ trigger: e.target.value })}
          >
            <option value=''>All triggers</option>
            <option value='manual'>Manual</option>
            <option value='schedule'>Scheduled</option>
            <option value='imap'>New mail</option>
          </select>
        </label>
      </div>
      <div className='run-summary'>
        <span>Dates and times in Europe/London</span>
        {filtered && (
          <button className='text-button' onClick={() => update(empty)}>
            Clear filters
          </button>
        )}
        {pagination}
      </div>
      <section className='panel' aria-label='Run results' aria-live='polite'>
        {!validation.success ? (
          <p className='notice danger' role='alert'>
            {validation.error.issues[0].message}
          </p>
        ) : ready && query.error ? (
          <p className='notice danger' role='alert'>
            {query.error.message}
          </p>
        ) : !page ? (
          <p className='empty'>Loading runs…</p>
        ) : !page.runs.length && filtered ? (
          <div className='empty'>
            <h3>No matching runs</h3>
            <p>Try a different date range or clear the filters.</p>
          </div>
        ) : (
          children(page.runs)
        )}
      </section>
      {pagination}
    </div>
  )
}
