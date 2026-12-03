import { expect, test } from '@playwright/test'
test('mail accounts can be added, checked, edited and removed without exposing passwords', async ({
  page,
  request
}, info) => {
  const name = 'Work ' + info.project.name
  const password = 'app-password-' + info.project.name + '-NEVER_SHOWN'
  await page.goto('/accounts')
  const studio = page
    .getByRole('button')
    .filter({ hasText: 'Studio mailbox' })
    .first()
  await expect(studio).toContainText('connected')
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await page.getByLabel('Account name', { exact: true }).fill(name)
  await page.getByLabel('IMAP server', { exact: true }).fill('192.168.0.8')
  await page.getByLabel('Username', { exact: true }).fill('work@example.test')
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Save account', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('IP address')
  // A name that never resolves: the check fails safely and explains why.
  await page
    .getByLabel('IMAP server', { exact: true })
    .fill('imap.postroom-fixture.invalid')
  await page.getByRole('button', { name: 'Save account', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('status')).toContainText('could not be found', {
    timeout: 20000
  })
  await expect(page.getByLabel('Password')).toHaveValue('')
  await page.screenshot({ path: info.outputPath('account-check.png') })
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  const row = page.getByRole('button').filter({ hasText: name }).first()
  await expect(row).toContainText('failed')
  const state = await (await request.get('/api/state')).text()
  expect(state).not.toContain('NEVER_SHOWN')
  expect(state).not.toContain('"secret"')

  // Rules must name their accounts once there is more than one.
  await page.goto('/rules')
  await page.getByRole('button', { name: 'New rule', exact: true }).click()
  await page.getByLabel('Rule name', { exact: true }).fill('Scoped ' + name)
  await page.getByLabel('Sender or match value').fill('scoped@example.test')
  await page.getByLabel('Destination folder').fill('INBOX/Scoped')
  await page.getByLabel('Enable this rule').check()
  await page.getByRole('button', { name: 'Save rule', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Choose which mail accounts'
  )
  await expect(page.getByLabel('Studio mailbox')).toBeVisible()
  await expect(page.getByLabel(name)).toBeVisible()
  await page.screenshot({ path: info.outputPath('rule-accounts.png') })
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.goto('/accounts')
  await row.click()
  await page.getByLabel('Account name', { exact: true }).fill(name + ' renamed')
  await page.getByRole('button', { name: 'Save account', exact: true }).click()
  await expect(page.getByLabel('Account name', { exact: true })).toHaveValue(
    name + ' renamed'
  )
  await page
    .getByRole('button', { name: 'Delete account', exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Yes, delete account', exact: true })
    .click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByRole('button').filter({ hasText: name })).toHaveCount(
    0
  )
  await expect(studio).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  await page.screenshot({
    path: info.outputPath('accounts.png'),
    fullPage: true
  })
})
