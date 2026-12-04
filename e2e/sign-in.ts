import { expect, type Browser, type TestInfo } from '@playwright/test'

// Signs a fixture user in through the real sign-in page in a fresh context.
// Each caller passes its own client address so Better Auth's per-IP sign-in
// limit never couples one test to another.
export async function signedInContext(
  browser: Browser,
  baseURL: string,
  info: TestInfo,
  user: { email: string; password: string },
  clientIp: string
) {
  const context = await browser.newContext({
    baseURL,
    viewport: info.project.use.viewport,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { 'cf-connecting-ip': clientIp }
  })
  const page = await context.newPage()
  await page.goto('/auth/sign-in')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await page.waitForURL(baseURL + '/')
  await expect(
    page.getByRole('heading', { name: 'Your inbox, in order.' })
  ).toBeVisible()
  return { context, page }
}

export const colleague = () => ({
  email: process.env.E2E_COLLEAGUE_USERNAME!,
  password: process.env.E2E_COLLEAGUE_PASSWORD!
})

export const clientIp = (info: TestInfo, base: number) =>
  `192.0.2.${base + (info.project.name === 'desktop' ? 0 : 1)}`
