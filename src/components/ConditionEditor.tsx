import type { Condition, Predicate } from '../lib/conditions'
const fields: Record<Predicate['field'], string> = {
  from: 'Sender address',
  fromDomain: 'Sender domain',
  replyTo: 'Reply-to address',
  replyToDomain: 'Reply-to domain',
  subject: 'Subject',
  header: 'Email header',
  snippet: 'Plain-text snippet'
}
const operators: Record<Predicate['op'], string> = {
  equals: 'Equals',
  contains: 'Contains',
  starts_with: 'Starts with',
  ends_with: 'Ends with',
  matches: 'Matches pattern',
  exists: 'Is present',
  domain: 'Domain or subdomain',
  same_as_sender_domain: 'Same as sender domain'
}
const empty = (): Condition => ({ field: 'from', op: 'equals', value: '' })
export function ConditionEditor({
  value,
  onChange,
  label,
  depth = 0
}: {
  value: Condition | undefined
  onChange: (v: Condition) => void
  label: string
  depth?: number
}) {
  const current = value || empty()
  const mode =
    'all' in current
      ? 'all'
      : 'any' in current
        ? 'any'
        : 'not' in current
          ? 'not'
          : 'condition'
  const changeMode = (v: string) =>
    onChange(
      v === 'all'
        ? { all: [empty()] }
        : v === 'any'
          ? { any: [empty()] }
          : v === 'not'
            ? { not: empty() }
            : empty()
    )
  const children =
    'all' in current ? current.all : 'any' in current ? current.any : []
  return (
    <fieldset className='condition-editor'>
      <legend>{label}</legend>
      <label className='condition-mode'>
        Combine conditions
        <select
          aria-label={label + ' combination'}
          value={mode}
          onChange={(e) => changeMode(e.target.value)}
        >
          <option value='condition'>One condition</option>
          {depth < 7 && (
            <>
              <option value='all'>All of these (AND)</option>
              <option value='any'>Any of these (OR)</option>
              <option value='not'>Not this (NOT)</option>
            </>
          )}
        </select>
      </label>
      {mode === 'all' || mode === 'any' ? (
        <>
          <div className='condition-children'>
            {children.map((child, index) => (
              <div key={index}>
                <ConditionEditor
                  label={`${label} ${index + 1}`}
                  depth={depth + 1}
                  value={child}
                  onChange={(next) => {
                    const items = children.map((c, i) =>
                      i === index ? next : c
                    )
                    onChange(mode === 'all' ? { all: items } : { any: items })
                  }}
                />
                {children.length > 1 && (
                  <button
                    type='button'
                    className='text-button'
                    onClick={() => {
                      const items = children.filter((_, i) => i !== index)
                      onChange(mode === 'all' ? { all: items } : { any: items })
                    }}
                  >
                    Remove condition {index + 1}
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            type='button'
            className='text-button'
            disabled={children.length >= 32}
            onClick={() =>
              onChange(
                mode === 'all'
                  ? { all: [...children, empty()] }
                  : { any: [...children, empty()] }
              )
            }
          >
            Add condition
          </button>
        </>
      ) : 'not' in current ? (
        <ConditionEditor
          value={current.not}
          onChange={(next) => onChange({ not: next })}
          label={label + ' negated'}
          depth={depth + 1}
        />
      ) : 'field' in current ? (
        <>
          <div className='form-grid'>
            <label>
              Field
              <select
                aria-label={label + ' field'}
                value={current.field}
                onChange={(e) =>
                  onChange({
                    ...current,
                    field: e.target.value as Predicate['field']
                  })
                }
              >
                {Object.entries(fields).map(([v, text]) => (
                  <option key={v} value={v}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Comparison
              <select
                aria-label={label + ' comparison'}
                value={current.op}
                onChange={(e) =>
                  onChange({
                    ...current,
                    op: e.target.value as Predicate['op']
                  })
                }
              >
                {Object.entries(operators)
                  .filter(
                    ([v]) =>
                      !['domain', 'same_as_sender_domain'].includes(v) ||
                      ['fromDomain', 'replyToDomain'].includes(current.field)
                  )
                  .map(([v, text]) => (
                    <option key={v} value={v}>
                      {text}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {current.field === 'header' && (
            <label>
              Header name
              <input
                aria-label={label + ' header name'}
                value={current.header || ''}
                onChange={(e) =>
                  onChange({ ...current, header: e.target.value })
                }
                placeholder='e.g. X-Event-Type'
              />
            </label>
          )}
          {!['exists', 'same_as_sender_domain'].includes(current.op) && (
            <label>
              {current.op === 'matches' ? 'Pattern' : 'Value'}
              <input
                aria-label={label + ' value'}
                value={current.value || ''}
                onChange={(e) =>
                  onChange({ ...current, value: e.target.value })
                }
                placeholder={
                  current.op === 'matches'
                    ? 'e.g. ^Build [0-9]+ completed$'
                    : 'e.g. alerts@example.test'
                }
              />
              {current.op === 'matches' && (
                <small>
                  RE2 syntax. Lookarounds and backreferences are unsupported.
                </small>
              )}
            </label>
          )}
          {current.field === 'snippet' && (
            <p className='muted condition-help'>
              Inspects at most 1,500 bytes of a plain-text body. Missing or
              encoded content stays uncertain.
            </p>
          )}
          <label className='check-row'>
            <input
              type='checkbox'
              checked={current.caseSensitive === true}
              onChange={(e) =>
                onChange({ ...current, caseSensitive: e.target.checked })
              }
            />
            Case-sensitive comparison
          </label>
        </>
      ) : null}
    </fieldset>
  )
}
