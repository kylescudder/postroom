import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark']) {
  test(`focused fields have one highlight around the complete control in ${theme} mode`, async ({
    page
  }, info) => {
    await page.goto('/rules')
    if (theme === 'dark') {
      await page
        .getByRole('button', { name: 'Use dark theme', exact: true })
        .click()
    }
    const search = page.getByLabel('Search rules')
    await search.click()
    await expect(search).toBeFocused()
    await page.screenshot({ path: info.outputPath('search-focus.png') })
    // The search icon and textbox form a single visual control.
    await expect(search.locator('..')).toHaveCSS('outline-style', 'solid')
    await expect(search.locator('..')).toHaveCSS('outline-width', '2px')
    await expect(search).toHaveCSS('outline-style', 'none')
    await search.press('Tab')
    await expect(search.locator('..')).toHaveCSS('outline-style', 'none')
    const filter = page.getByLabel('Filter rules')
    await expect(filter).toBeFocused()
    await expect(filter).toHaveCSS('outline-style', 'solid')
    await page.getByRole('button', { name: 'New rule', exact: true }).click()
    const name = page.getByLabel('Rule name', { exact: true })
    await name.click()
    await expect(name).toHaveCSS('outline-style', 'solid')
    await name.press('Tab')
    await expect(name).not.toBeFocused()
    await expect(name).toHaveCSS('outline-style', 'none')
    await page
      .getByText('Conditions & keep exceptions', { exact: true })
      .click()
    const exceptions = page.getByLabel('Keep subjects containing')
    await exceptions.click()
    await expect(exceptions).toHaveCSS('outline-style', 'solid')
    await page.screenshot({ path: info.outputPath('textarea-focus.png') })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true)
  })
}

test.describe('sign-in field focus', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('email and password show a single ring around their complete control', async ({
    page
  }, info) => {
    await page.goto('/auth/sign-in')
    const email = page.getByLabel('Email', { exact: true })
    await email.click()
    await expect(email).toHaveCSS('outline-style', 'none')
    await expect(email).not.toHaveCSS('box-shadow', 'none')
    await page.screenshot({ path: info.outputPath('email-focus.png') })
    const password = page.getByLabel('Password', { exact: true })
    await password.click()
    const group = page
      .locator('[data-slot="input-group"]')
      .filter({ has: password })
    await expect(password).toHaveCSS('outline-style', 'none')
    await expect(group).not.toHaveCSS('box-shadow', 'none')
    const inputBounds = await password.boundingBox()
    const groupBounds = await group.boundingBox()
    expect(inputBounds!.y).toBeGreaterThanOrEqual(groupBounds!.y)
    expect(inputBounds!.y + inputBounds!.height).toBeLessThanOrEqual(
      groupBounds!.y + groupBounds!.height
    )
    await page.screenshot({ path: info.outputPath('password-focus.png') })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true)
  })
})
