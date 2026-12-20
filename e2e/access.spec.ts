import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import postgres from 'postgres'
import { clientIp, colleague, signedInContext } from './sign-in'

type State = {
  rules: { id: string; name: string; revision: number }[]
  runs: { id: string }[]
  accounts: { id: string; name: string; revision: number }[]
}

test('another user cannot see or change the operator’s rules, runs or accounts', async ({
  browser,
  request,
  baseURL
}, info) => {
  // The operator's own records, read with the operator's session.
  const operator = (await (await request.get('/api/state')).json()) as State
  const rule = operator.rules.find((r) => r.name === 'Studio receipts')!
  const account = operator.accounts.find((a) => a.name === 'Studio mailbox')!
  const run = operator.runs[0]
  expect(rule && account && run).toBeTruthy()

  const { context, page } = await signedInContext(
    browser,
    baseURL!,
    info,
    colleague(),
    clientIp(info, 40)
  )
  try {
    await page.goto('/rules')
    await expect(
      page.getByRole('button', { name: 'New rule', exact: true })
    ).toBeVisible()
    await expect(page.getByText('Studio receipts')).toHaveCount(0)
    await page.goto('/accounts')
    await expect(
      page.getByRole('button').filter({ hasText: 'Colleague mailbox' })
    ).toBeVisible()
    await expect(page.getByText('Studio mailbox')).toHaveCount(0)
    await page.screenshot({
      path: info.outputPath('colleague-accounts.png'),
      fullPage: true
    })

    const mutate = { headers: { Origin: baseURL! } }
    const api = page.request
    const state = (await (await api.get('/api/state')).json()) as State
    expect(state.rules.map((r) => r.id)).not.toContain(rule.id)
    expect(state.runs.map((r) => r.id)).not.toContain(run.id)
    expect(state.accounts.map((a) => a.id)).not.toContain(account.id)
    const history = await api.get('/api/runs?q=' + run.id)
    expect(history.status()).toBe(200)
    expect((await history.json()).runs).toEqual([])
    expect((await api.get('/api/runs/' + run.id)).status()).toBe(404)
    expect((await api.get(`/api/rules/${rule.id}/revisions`)).status()).toBe(
      404
    )
    const hijackRule = await api.patch('/api/rules/' + rule.id, {
      ...mutate,
      data: {
        name: 'Hijacked',
        kind: 'sender',
        value: 'attacker@example.test',
        destination: 'INBOX/Receipts',
        accountScope: 'all',
        enabled: false,
        revision: rule.revision
      }
    })
    expect(hijackRule.ok()).toBe(false)
    expect(
      (
        await api.patch('/api/accounts/' + account.id, {
          ...mutate,
          data: {
            name: 'Hijacked',
            host: 'imap.example.test',
            port: 993,
            username: 'attacker@example.test',
            revision: account.revision
          }
        })
      ).status()
    ).toBe(404)
    expect(
      (await api.post(`/api/accounts/${account.id}/test`, mutate)).status()
    ).toBe(404)
    expect(
      (
        await api.post('/api/runs', {
          ...mutate,
          data: { mode: 'dry_run', accountId: account.id }
        })
      ).status()
    ).toBe(404)
    expect(
      (await api.delete('/api/accounts/' + account.id, mutate)).status()
    ).toBe(404)
  } finally {
    await context.close()
  }

  // Nothing the colleague attempted reached the operator's data.
  const after = (await (await request.get('/api/state')).json()) as State
  expect(after.rules.find((r) => r.id === rule.id)).toMatchObject({
    name: 'Studio receipts',
    revision: rule.revision
  })
  expect(after.accounts.find((a) => a.id === account.id)).toMatchObject({
    name: 'Studio mailbox',
    revision: account.revision
  })
  expect(after.runs.map((r) => r.id)).toContain(run.id)
})

test('a signed-in user who loses access is refused on their next request', async ({
  browser,
  baseURL
}, info) => {
  const user = colleague()
  const { context, page } = await signedInContext(
    browser,
    baseURL!,
    info,
    user,
    clientIp(info, 60)
  )
  const database = postgres(process.env.DATABASE_URL!, { max: 1 })
  try {
    expect((await page.request.get('/api/state')).status()).toBe(200)
    // The session stays valid, but the account no longer qualifies: the same
    // per-request check that enforces a removed allowlist address.
    await database`update auth_user set email_verified = false where email = ${user.email}`
    expect((await page.request.get('/api/state')).status()).toBe(403)
    expect(
      (
        await page.request.post('/api/runs', {
          headers: { Origin: baseURL! },
          data: { mode: 'dry_run' }
        })
      ).status()
    ).toBe(403)
    // Pages run the same check on the server, so the workspace never renders.
    const refused = await page.request.get('/rules', { maxRedirects: 0 })
    expect(refused.status()).toBe(302)
    expect(refused.headers().location).toBe('/auth/sign-in?redirectTo=%2Frules')
    await page.goto('/rules')
    await expect(page).toHaveURL(/\/auth\/sign-in\?redirectTo=%2Frules$/)
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' })
    ).toHaveCount(0)
    await expect(page.getByText('Colleague mailbox')).toHaveCount(0)
    await page.screenshot({
      path: info.outputPath('access-revoked.png'),
      fullPage: true
    })
  } finally {
    await database`update auth_user set email_verified = true where email = ${user.email}`
    await database.end()
    await context.close()
  }
})

test('signed-out requests to every workspace API are refused', async ({
  playwright,
  baseURL
}) => {
  const anonymous = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: baseURL! }
  })
  const id = randomUUID()
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/state'],
    ['GET', '/api/runs'],
    ['GET', `/api/runs/${id}`],
    ['GET', `/api/rules/${id}/revisions`],
    ['POST', '/api/rules', { name: 'Anonymous' }],
    ['PATCH', `/api/rules/${id}`, { name: 'Anonymous', revision: 1 }],
    ['POST', '/api/accounts', { name: 'Anonymous' }],
    ['PATCH', `/api/accounts/${id}`, { name: 'Anonymous', revision: 1 }],
    ['DELETE', `/api/accounts/${id}`],
    ['POST', `/api/accounts/${id}/test`],
    ['POST', '/api/runs', { mode: 'dry_run' }],
    ['GET', '/api/profile'],
    ['GET', '/api/profile/avatar']
  ]
  try {
    for (const [method, url, data] of routes) {
      const response = await anonymous.fetch(url, { method, data })
      expect(response.status(), `${method} ${url}`).toBe(401)
    }
  } finally {
    await anonymous.dispose()
  }
})

test('signed-out page requests are sent to sign-in before any workspace HTML renders', async ({
  playwright,
  baseURL
}) => {
  const anonymous = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] }
  })
  try {
    // The overview, a workspace page with a query, and an unknown address.
    for (const path of ['/', '/rules?source=bookmark', '/no-such-page']) {
      const response = await anonymous.get(path, { maxRedirects: 0 })
      expect(response.status(), path).toBe(302)
      expect(response.headers().location, path).toBe(
        '/auth/sign-in?redirectTo=' + encodeURIComponent(path)
      )
      const html = await response.text()
      for (const text of [
        'Main navigation',
        'Your inbox, in order.',
        'Run history',
        'This page doesn’t exist',
        'Studio receipts'
      ])
        expect(html, path).not.toContain(text)
    }
    // Sign-in, its emailed-link landings and the health check stay public.
    for (const path of [
      '/auth/sign-in',
      '/auth/email-otp',
      '/auth/magic-link',
      '/auth/forgot-password',
      '/auth/reset-password',
      '/auth/callback',
      '/auth/redirect',
      '/healthz'
    ])
      expect(
        (await anonymous.get(path, { maxRedirects: 0 })).status(),
        path
      ).toBe(200)
    // The old sign-in address forwards to the real one, not back to itself.
    const legacy = await anonymous.get('/sign-in', { maxRedirects: 0 })
    expect(legacy.headers().location).toBe('/auth/sign-in')
  } finally {
    await anonymous.dispose()
  }
})
