import { chromium } from '@playwright/test'
import { chmod } from 'node:fs/promises'
export default async function setup() {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(process.env.APP_ORIGIN + '/auth/sign-in')
    await page
      .getByLabel('Email', { exact: true })
      .fill(process.env.E2E_USERNAME!)
    await page
      .getByLabel('Password', { exact: true })
      .fill(process.env.E2E_PASSWORD!)
    await page.getByRole('button', { name: /^sign in$/i }).click()
    await page.waitForURL(process.env.APP_ORIGIN + '/')
    await page.getByRole('heading', { name: 'Your inbox, in order.' }).waitFor()
    await page
      .getByRole('button', { name: 'Preview inbox', exact: true })
      .waitFor()
    const state =
      (process.env.E2E_ARTIFACT_DIR || 'artifacts/e2e') + '/auth-state.json'
    await page.context().storageState({ path: state })
    await chmod(state, 0o600)
  } finally {
    await browser.close()
  }
}
