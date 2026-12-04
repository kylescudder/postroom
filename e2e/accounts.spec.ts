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

test('an account check reaches the mail server and explains a rejected password', async ({
  page,
  request,
  baseURL
}, info) => {
  const name = 'Fixture ' + info.project.name
  try {
    await page.goto('/accounts')
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    await page.getByLabel('Account name', { exact: true }).fill(name)
    await page.getByLabel('IMAP server', { exact: true }).fill('localhost')
    await page
      .getByLabel('Port', { exact: true })
      .fill(process.env.E2E_IMAP_PORT!)
    await page
      .getByLabel('Username', { exact: true })
      .fill(process.env.E2E_IMAP_USERNAME!)
    await page.getByLabel('Password').fill('not-the-mailbox-password')
    await page
      .getByRole('button', { name: 'Save account', exact: true })
      .click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('status')).toContainText(
      'rejected the username or password',
      { timeout: 20000 }
    )
    await page.screenshot({ path: info.outputPath('rejected-password.png') })
    // The corrected password is checked against the server; a successful
    // save closes the dialog.
    await page.getByLabel('Password').fill(process.env.E2E_IMAP_PASSWORD!)
    await page
      .getByRole('button', { name: 'Save account', exact: true })
      .click()
    await expect(dialog).not.toBeVisible({ timeout: 20000 })
    const row = page.getByRole('button').filter({ hasText: name }).first()
    await expect(row).toContainText('connected')
    await page.reload()
    await row.click()
    await expect(dialog.getByRole('status')).toContainText(
      'Connected. Postroom can read this inbox.'
    )
    await page.screenshot({ path: info.outputPath('connected.png') })
    await page
      .getByRole('button', { name: 'Delete account', exact: true })
      .click()
    await page
      .getByRole('button', { name: 'Yes, delete account', exact: true })
      .click()
    await expect(dialog).not.toBeVisible()
    await expect(
      page.getByRole('button').filter({ hasText: name })
    ).toHaveCount(0)
  } finally {
    // Never leave a second account behind: rules would then need an
    // explicit account choice and unrelated journeys would fail.
    const state = (await (await request.get('/api/state')).json()) as {
      accounts: { id: string; name: string }[]
    }
    for (const account of state.accounts.filter((a) => a.name === name))
      await request.delete('/api/accounts/' + account.id, {
        headers: { Origin: baseURL! }
      })
  }
})

test('an account that a rule uses cannot be deleted', async ({
  page
}, info) => {
  await page.goto('/accounts')
  const studio = page
    .getByRole('button')
    .filter({ hasText: 'Studio mailbox' })
    .first()
  await studio.click()
  await page
    .getByRole('button', { name: 'Delete account', exact: true })
    .click()
  await page
    .getByRole('button', { name: 'Yes, delete account', exact: true })
    .click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
    /Remove this account from \d+ rules? before deleting it\./
  )
  await page.screenshot({ path: info.outputPath('delete-refused.png') })
  await page.reload()
  await expect(studio).toBeVisible()
  await expect(studio).toContainText('connected')
})
