import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
test('rules can be created, revised, paused and found after reload', async ({
  page
}, info) => {
  await page.goto('/rules')
  await page.getByRole('button', { name: 'New rule', exact: true }).click()
  await page
    .getByLabel('Rule name', { exact: true })
    .fill('Invoices ' + info.project.name)
  await page.getByLabel('Sender or match value').fill('invoices@example.test')
  await page.getByLabel('Destination folder').fill('INBOX/Receipts/Invoices')
  await page.getByText('Conditions & keep exceptions', { exact: true }).click()
  await page
    .getByLabel('Keep subjects containing')
    .fill('Security alert\nPassword reset\n')
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.reload()
  const row = page
    .getByRole('button')
    .filter({ hasText: 'Invoices ' + info.project.name })
    .first()
  await expect(row).toContainText('paused')
  await row.click()
  await page.getByText('Conditions & keep exceptions', { exact: true }).click()
  await expect(page.getByLabel('Keep subjects containing')).toHaveValue(
    'Security alert\nPassword reset'
  )
  await page
    .getByLabel('Rule name', { exact: true })
    .fill('Paid invoices ' + info.project.name)
  await page.getByLabel('Enable this rule').check()
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.reload()
  await page
    .getByLabel('Search rules')
    .fill('Paid invoices ' + info.project.name)
  await expect(
    page
      .getByRole('button')
      .filter({ hasText: 'Paid invoices ' + info.project.name })
      .first()
  ).toContainText('enabled')
  await page
    .getByRole('button')
    .filter({ hasText: 'Paid invoices ' + info.project.name })
    .first()
    .click()
  await page.getByRole('button', { name: /View history/ }).click()
  await expect(page.getByText('Revision 1', { exact: true })).toBeVisible()
  await page.getByLabel('Enable this rule').uncheck()
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(
    page
      .getByRole('button')
      .filter({ hasText: 'Paid invoices ' + info.project.name })
      .first()
  ).toContainText('paused')
  await page.getByLabel('Search rules').fill('')
  await page.screenshot({ path: info.outputPath('rules.png'), fullPage: true })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
})
test('invalid rule input is explained without saving', async ({
  page
}, info) => {
  await page.goto('/rules')
  await page.getByRole('button', { name: 'New rule', exact: true }).click()
  await page.getByLabel('Rule name', { exact: true }).fill('Invalid sender')
  await page.getByLabel('Sender or match value').fill('not-an-email')
  await page.getByLabel('Destination folder').fill('INBOX/Receipts')
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'complete sender email address'
  )
  const bounds = await page.getByRole('dialog').boundingBox()
  expect(bounds).not.toBeNull()
  expect(
    Math.abs(bounds!.x + bounds!.width / 2 - page.viewportSize()!.width / 2)
  ).toBeLessThan(3)
  await page.screenshot({ path: info.outputPath('validation.png') })
})
test('a preview records proposed moves and keep reasons without moving mail', async ({
  page
}, info) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Preview inbox', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('succeeded', { exact: true })).toBeVisible({
    timeout: 15000
  })
  await expect(
    dialog.getByText('Your December studio receipt', { exact: true })
  ).toBeVisible()
  await expect(
    dialog.getByText('Matches a keep exception', { exact: true })
  ).toBeVisible()
  await expect(dialog.getByText('would move', { exact: true })).toHaveCount(3)
  await expect(dialog.getByText('moved', { exact: true })).toHaveCount(0)
  // The mail server itself saw only read-only commands.
  const commands = (await readFile(process.env.E2E_IMAP_LOG!, 'utf8')).split(
    '\n'
  )
  expect(commands).toContain('EXAMINE INBOX')
  expect(commands.some((c) => c.includes('BODY.PEEK[HEADER.FIELDS'))).toBe(true)
  expect(
    commands.filter((c) =>
      /^(?:UID )?(?:MOVE|COPY|STORE|EXPUNGE)\b|^SELECT\b/i.test(c)
    )
  ).toEqual([])
  await page.screenshot({
    path: info.outputPath('preview-decisions.png'),
    fullPage: false
  })
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('link', { name: 'Run history', exact: true }).click()
  await page.reload()
  await expect(
    page.getByRole('button').filter({ hasText: 'Inbox preview' }).first()
  ).toContainText('succeeded')
  await expect(
    page.getByRole('button', { name: 'Run sweep', exact: true })
  ).toBeDisabled()
  await page.screenshot({
    path: info.outputPath('run-history.png'),
    fullPage: true
  })
})
test('overview supports light and dark layouts without horizontal overflow', async ({
  page
}, info) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Your inbox, in order.' })
  ).toBeVisible()
  await expect(page.getByText('Recorded runs', { exact: true })).toBeVisible()
  await page.screenshot({
    path: info.outputPath('overview-light.png'),
    fullPage: true
  })
  await page
    .getByRole('button', { name: 'Use dark theme', exact: true })
    .click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  await page.screenshot({
    path: info.outputPath('overview-dark.png'),
    fullPage: true
  })
})
test('API refuses signed-out, invalid and cross-origin requests', async ({
  playwright,
  request,
  baseURL
}) => {
  const anonymous = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] }
  })
  expect((await anonymous.get('/api/state')).status()).toBe(401)
  expect(
    (
      await anonymous.get('/api/state', {
        headers: { Cookie: 'postroom-auth.session_token=invalid' }
      })
    ).status()
  ).toBe(401)
  expect(
    (
      await request.post('/api/runs', {
        headers: { Origin: 'https://untrusted.example' },
        data: { mode: 'dry_run' }
      })
    ).status()
  ).toBe(403)
  expect(
    (
      await request.post('/api/rules', {
        headers: { Origin: baseURL! },
        data: { name: 'Invalid' }
      })
    ).status()
  ).toBe(400)
  expect(
    (
      await anonymous.post('/api/auth/sign-up/email', {
        headers: { Origin: baseURL! },
        data: {
          name: 'Visitor',
          email: 'visitor@example.test',
          password: 'NotAnActualPassword123!'
        }
      })
    ).status()
  ).toBe(404)
  await anonymous.dispose()
})

test('a new service can be configured with nested header conditions and processed without deployment', async ({
  page
}, info) => {
  await page.goto('/rules')
  await page.getByRole('button', { name: 'New rule', exact: true }).click()
  await page
    .getByLabel('Rule name', { exact: true })
    .fill('Dispatch routing ' + info.project.name)
  await page
    .getByLabel('Match type', { exact: true })
    .selectOption('conditions')
  await page
    .getByLabel('Match conditions combination', { exact: true })
    .selectOption('all')
  await page
    .getByLabel('Match conditions 1 value', { exact: true })
    .fill('events@new-service.example.test')
  await page.getByRole('button', { name: 'Add condition', exact: true }).click()
  await page
    .getByLabel('Match conditions 2 field', { exact: true })
    .selectOption('header')
  await page
    .getByLabel('Match conditions 2 header name', { exact: true })
    .fill('X-Routing-Class')
  await page
    .getByLabel('Match conditions 2 value', { exact: true })
    .fill('routine.delivery')
  await page.getByLabel('Destination folder').fill('INBOX/Deliveries')
  await page.getByLabel('Enable this rule').check()
  await page
    .getByLabel('Match conditions 2 comparison', { exact: true })
    .selectOption('matches')
  await page
    .getByLabel('Match conditions 2 value', { exact: true })
    .fill('(?=unsupported)')
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('valid RE2 pattern')
  await expect(page.getByRole('alert')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('invalid-condition.png') })
  await page
    .getByLabel('Match conditions 2 comparison', { exact: true })
    .selectOption('equals')
  await page
    .getByLabel('Match conditions 2 value', { exact: true })
    .fill('routine.delivery')
  await page.screenshot({ path: info.outputPath('condition-editor.png') })
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await page.reload()
  const row = page
    .getByRole('button')
    .filter({ hasText: 'Dispatch routing ' + info.project.name })
    .first()
  await row.click()
  await expect(
    page.getByLabel('Match conditions 2 header name', { exact: true })
  ).toHaveValue('X-Routing-Class')
  await expect(
    page.getByLabel('Match conditions 2 value', { exact: true })
  ).toHaveValue('routine.delivery')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  await page.getByRole('button', { name: 'Preview inbox', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('succeeded', { exact: true })).toBeVisible({
    timeout: 15000
  })
  const decision = dialog
    .locator('article')
    .filter({ hasText: 'Dispatch completed' })
  await expect(decision).toContainText('would move')
  await expect(decision).toContainText('INBOX/Deliveries')
  await page.screenshot({ path: info.outputPath('data-driven-preview.png') })
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('link', { name: 'Rules', exact: true }).click()
  await row.click()
  await page.getByLabel('Enable this rule').uncheck()
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
})
