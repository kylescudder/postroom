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
