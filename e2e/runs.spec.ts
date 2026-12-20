import postgres from 'postgres'
import { expect, test } from '@playwright/test'
import { clientIp, colleague, signedInContext } from './sign-in'

// Runs as the colleague, who has their own mailbox on the fixture server, so
// the failing rule here never affects the operator's previews.
test('a failed preview explains the folder problem, and the corrected rule succeeds', async ({
  browser,
  baseURL
}, info) => {
  const name = 'Colleague receipts ' + info.project.name
  const { context, page } = await signedInContext(
    browser,
    baseURL!,
    info,
    colleague(),
    clientIp(info, 50)
  )
  try {
    // Nothing is enabled yet, so there is nothing to preview.
    await expect(
      page.getByRole('button', { name: 'Preview inbox', exact: true })
    ).toBeDisabled()

    await page.goto('/rules')
    await page.getByRole('button', { name: 'New rule', exact: true }).click()
    await page.getByLabel('Rule name', { exact: true }).fill(name)
    await page.getByLabel('Sender or match value').fill('receipts@example.test')
    // Wrong separator: the server names this folder INBOX/Receipts/Studio.
    await page.getByLabel('Destination folder').fill('INBOX.Receipts.Studio')
    await page.getByLabel('Enable this rule').check()
    await page.getByRole('button', { name: 'Save rule', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()

    await page.getByRole('link', { name: 'Overview', exact: true }).click()
    await page
      .getByRole('button', { name: 'Preview inbox', exact: true })
      .click()
    let dialog = page.getByRole('dialog')
    await expect(dialog.getByText('failed', { exact: true })).toBeVisible({
      timeout: 15000
    })
    await expect(dialog.getByRole('alert')).toContainText(
      'Destination folder "INBOX.Receipts.Studio" was not found. This mailbox names it "INBOX/Receipts/Studio"'
    )
    await expect(dialog.getByText('would move', { exact: true })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('failed-preview.png') })
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    // Retry with the spelling the failure suggested.
    await page.getByRole('link', { name: 'Rules', exact: true }).click()
    const row = page.getByRole('button').filter({ hasText: name }).first()
    await row.click()
    await page.getByLabel('Destination folder').fill('INBOX/Receipts/Studio')
    await page.getByRole('button', { name: 'Save rule', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await page.getByRole('link', { name: 'Overview', exact: true }).click()
    await page
      .getByRole('button', { name: 'Preview inbox', exact: true })
      .click()
    dialog = page.getByRole('dialog')
    await expect(dialog.getByText('succeeded', { exact: true })).toBeVisible({
      timeout: 15000
    })
    await expect(
      dialog
        .locator('article')
        .filter({ hasText: 'Your December studio receipt' })
    ).toContainText('would move')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('retried-preview.png') })
    await page.getByRole('button', { name: 'Close', exact: true }).click()

    // Both outcomes are durable history.
    await page.getByRole('link', { name: 'Run history', exact: true }).click()
    await page.reload()
    const filter = page.getByLabel('Filter runs')
    await filter.selectOption('failed')
    await expect(
      page.getByRole('button').filter({ hasText: 'Inbox preview' }).first()
    ).toContainText('failed')
    await filter.selectOption('succeeded')
    await expect(
      page.getByRole('button').filter({ hasText: 'Inbox preview' }).first()
    ).toContainText('succeeded')
    await page.screenshot({
      path: info.outputPath('colleague-history.png'),
      fullPage: true
    })

    // Leave the colleague with nothing enabled for the next project's run.
    await page.getByRole('link', { name: 'Rules', exact: true }).click()
    await row.click()
    await page.getByLabel('Enable this rule').uncheck()
    await page.getByRole('button', { name: 'Save rule', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect(row).toContainText('paused')
  } finally {
    await context.close()
  }
})

test('older runs can be paged, opened and filtered by London date and mailbox', async ({
  page
}, info) => {
  const database = postgres(process.env.DATABASE_URL!, { max: 1 })
  const revision = 'history-' + info.project.name
  try {
    await database`
      insert into runs (user_id, mode, trigger, status, account_name, created_at, source_revision)
      select id, 'live', 'schedule', 'succeeded', 'Archive mailbox',
        timestamptz '2025-06-01 23:00:00Z' + n * interval '1 day', ${revision}
      from auth_user cross join generate_series(0, 102) n
      where email = ${process.env.E2E_USERNAME!}`

    await page.goto('/')
    const recorded = page
      .getByText('Recorded runs', { exact: true })
      .locator('+ strong')
    await expect(recorded).toHaveText(/^\d+$/)
    expect(Number(await recorded.innerText())).toBeGreaterThan(103)
    await page.getByRole('link', { name: 'View run history' }).click()
    const older = page.getByRole('button', { name: 'Older runs' }).first()
    const oldest = page.getByRole('button', {
      name: /Archive mailbox.* 2 Jun 2025,/
    })
    await expect(older).toBeEnabled()
    await expect(oldest).toHaveCount(0)
    await older.click()
    await expect(
      page.getByText('Page 2', { exact: true }).first()
    ).toBeVisible()
    await older.click()
    await expect(oldest).toBeVisible()
    await expect(older).toBeDisabled()
    await page.screenshot({
      path: info.outputPath('third-page.png'),
      fullPage: true
    })
    await oldest.click()
    await expect(page.getByRole('dialog')).toContainText(revision)
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Newer runs' }).first().click()
    await expect(
      page.getByText('Page 2', { exact: true }).first()
    ).toBeVisible()

    await page.getByLabel('From date').fill('2025-06-02')
    await page.getByLabel('To date').fill('2025-06-02')
    await page.getByLabel('Run mode').selectOption('live')
    await page.getByLabel('Run trigger').selectOption('schedule')
    await page.getByLabel('Search runs').fill('archive')
    await expect(oldest).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Archive mailbox/ })
    ).toHaveCount(1)
    await expect(older).not.toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true)
    await page.screenshot({
      path: info.outputPath('filtered.png'),
      fullPage: true
    })

    await page.getByLabel('Filter runs').selectOption('failed')
    await expect(page.getByText('No matching runs')).toBeVisible()
    await page.getByLabel('To date').fill('2025-06-01')
    await expect(page.getByRole('alert')).toContainText('end date')
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(older).toBeEnabled()
    await expect(page.getByLabel('From date')).toHaveValue('')
    await expect(page.getByLabel('Search runs')).toHaveValue('')
    await expect(
      page.getByRole('button', { name: /Inbox preview/ }).first()
    ).toBeVisible()
    for (const params of [
      'from=2025-02-29',
      'from=2025-06-02&to=2025-06-01',
      'before=invalid'
    ]) {
      expect((await page.request.get('/api/runs?' + params)).status()).toBe(400)
    }
  } finally {
    await database`delete from runs where source_revision = ${revision}`
    await database.end()
  }
})
