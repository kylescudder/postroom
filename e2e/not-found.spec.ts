import { expect, test } from '@playwright/test'
test('an unknown URL shows the operator a 404 page with a way back to the overview', async ({
  page
}, info) => {
  const response = await page.goto('/no-such-page')
  expect(response?.status()).toBe(404)
  await expect(
    page.getByRole('heading', { name: 'This page doesn’t exist', level: 1 })
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('not-found.png'),
    fullPage: true
  })
  await page.getByRole('link', { name: 'Back to the overview' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(
    page.getByRole('heading', { name: 'Your inbox, in order.' })
  ).toBeVisible()
})
