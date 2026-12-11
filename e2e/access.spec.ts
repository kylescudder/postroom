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
    await page.goto('/rules')
    await expect(
      page.getByRole('heading', { name: 'Unable to load your workspace' })
    ).toBeVisible()
    await expect(page.getByRole('alert')).toContainText('does not have access')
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
