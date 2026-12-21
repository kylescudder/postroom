import { expect, test } from '@playwright/test'
import postgres from 'postgres'

test('the Problems page lists held emails and failed sweeps, and a held move is confirmed once', async ({
  page,
  request,
  baseURL
}, info) => {
  const db = postgres(process.env.DATABASE_URL!, { max: 1 })
  const owner = db`select a.user_id, a.id, a.name from mail_accounts a join auth_user u on a.user_id=u.id
    where u.email=${process.env.E2E_USERNAME!} and a.name='Studio mailbox'`
  const [account] = await owner
  const created: string[] = []
  const addRun = async (status: string, minutes: number, error: string) => {
    const [run] =
      await db`insert into runs(user_id,account_id,account_name,mode,trigger,status,counts,error,created_at)
      values(${account.user_id},${account.id},${account.name},'live','imap',${status},'{}',${error},
      now() - make_interval(mins => ${minutes})) returning id`
    created.push(run.id)
    return run.id as string
  }
  const decision = db.json({
    action: 'move',
    destination: 'INBOX/Receipts/Studio',
    reason: 'Matched Studio receipts',
    rules: []
  })
  try {
    // The move Postroom couldn't confirm, a later sweep that skipped it, and
    // the account's latest sweep, which failed.
    const original = await addRun(
      'partial',
      30,
      'A move could not be confirmed, so the run stopped.'
    )
    const [mail] =
      await db`insert into run_messages(run_id,uid_validity,uid,subject,date,decision,outcome,error) values(
      ${original},'42','800','December studio invoice','Tue, 1 Dec 2026 08:00:00 +0000',
      ${decision},'uncertain','Move completion is uncertain. Do not retry blindly.') returning id`
    const [attempt] =
      await db`insert into move_attempts(message_id,status,created_at) values(${mail.id},'uncertain',now() - interval '30 minutes') returning id`
    const skipped = await addRun('partial', 20, '')
    await db`insert into run_messages(run_id,uid_validity,uid,subject,date,decision,outcome,held_by) values(
      ${skipped},'42','800','December studio invoice','Tue, 1 Dec 2026 08:00:00 +0000',
      ${decision},'held',${attempt.id})`
    await addRun('failed', 10, 'The mail server timed out.')

    await page.goto('/')
    const notice = page
      .getByRole('status')
      .filter({ hasText: 'need attention' })
    await expect(notice).toContainText('1 held email')
    await expect(notice).toContainText('failed sweep')
    await expect(
      page.getByRole('link', { name: /^Problems, \d+ open$/ })
    ).toBeVisible()
    await page.screenshot({ path: info.outputPath('notice.png') })

    await notice.getByRole('link', { name: 'View problems' }).click()
    await expect(page).toHaveURL(/\/problems$/)
    await expect(page.getByRole('heading', { name: 'Problems' })).toBeVisible()
    const held = page.getByRole('region', { name: 'Held emails' })
    const row = held.getByRole('button', { name: /December studio invoice/ })
    await expect(row).toContainText('Studio mailbox · to INBOX/Receipts/Studio')
    await expect(row).toContainText('skipped in 1 live run')
    const failures = page.getByRole('region', { name: 'Failed sweeps' })
    await expect(failures).toContainText('The mail server timed out.')
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      )
    ).toBeTruthy()
    await page.screenshot({
      path: info.outputPath('problems.png'),
      fullPage: true
    })

    // A failed sweep opens its run details.
    await failures
      .getByRole('button', { name: /Studio mailbox/ })
      .first()
      .click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('The mail server timed out.')
    await dialog.getByRole('button', { name: 'Close' }).click()

    // Cancelling keeps the hold.
    await row.click()
    await expect(dialog).toContainText('December studio invoice')
    await expect(dialog).toContainText('INBOX/Receipts/Studio')
    const save = dialog.getByRole('button', { name: 'Save decision' })
    await expect(save).toBeDisabled()
    await dialog.getByLabel('Only in the inbox').check()
    await expect(dialog).toContainText('next live run')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.reload()
    await row.click()
    await expect(save).toBeDisabled()
    await dialog.getByLabel('Only in the destination').check()
    await expect(save).toBeEnabled()
    expect(
      await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)
    ).toBeTruthy()
    await page.screenshot({ path: info.outputPath('review.png') })
    const url = '/api/moves/' + attempt.id
    expect(
      (
        await request.post(url, {
          headers: { Origin: baseURL! },
          data: { resolution: 'ignore' }
        })
      ).status()
    ).toBe(400)
    await save.click()
    await expect(
      page.getByText('Move confirmed. No email was moved.')
    ).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Problems' })).toBeVisible()
    await expect(row).toHaveCount(0)
    await expect(failures).toContainText('The mail server timed out.')
    const result = await (await request.get('/api/runs/' + original)).json()
    expect(result.status).toBe('partial')
    expect(result.counts).toEqual({ moved: 1 })
    expect(result.messages[0].resolution).toBe('owner_moved')
    expect(
      (
        await request.post(url, {
          headers: { Origin: baseURL! },
          data: { resolution: 'owner_released' }
        })
      ).status()
    ).toBe(409)
  } finally {
    if (created.length) await cleanUp()
    await db.end()
  }
  async function cleanUp() {
    await db`delete from move_attempts where message_id in (select id from run_messages where run_id in ${db(created)})`
    await db`delete from run_messages where run_id in ${db(created)}`
    await db`delete from runs where id in ${db(created)}`
  }
})
