import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import postgres from 'postgres'

test('password sign-in is offered alongside email code, magic link and passkey without sign-up', async ({
  browser,
  baseURL
}, info) => {
  const context = await browser.newContext({
    viewport: info.project.use.viewport,
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'desktop' ? '192.0.2.10' : '192.0.2.11'
    },
    storageState: { cookies: [], origins: [] }
  })
  const page = await context.newPage()
  await page.goto(baseURL + '/auth/sign-in')
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: /sign up/i })).toHaveCount(0)
  await page.screenshot({
    path: info.outputPath('sign-in.png'),
    fullPage: true
  })
  await page
    .getByLabel('Email', { exact: true })
    .fill(process.env.E2E_USERNAME!)
  await page
    .getByLabel('Password', { exact: true })
    .fill('incorrect-fixture-password')
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await expect(page.getByText(/invalid email or password/i)).toBeVisible()
  await page.goto(baseURL + '/auth/sign-up')
  await expect(page).toHaveURL(/\/auth\/sign-in/)
  await page.goto(baseURL + '/auth/email-otp')
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
  await page.screenshot({
    path: info.outputPath('email-code.png'),
    fullPage: true
  })
  await page.goto(baseURL + '/auth/magic-link')
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
  await page.screenshot({
    path: info.outputPath('magic-link.png'),
    fullPage: true
  })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  await context.close()
})

test('profile changes and photos persist, can be removed, and sign-out revokes the session', async ({
  browser,
  baseURL
}, info) => {
  const context = await browser.newContext({
    baseURL,
    viewport: info.project.use.viewport,
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'desktop' ? '192.0.2.10' : '192.0.2.11'
    },
    storageState: { cookies: [], origins: [] }
  })
  const page = await context.newPage()
  await page.goto('/auth/sign-in')
  await page
    .getByLabel('Email', { exact: true })
    .fill(process.env.E2E_USERNAME!)
  await page
    .getByLabel('Password', { exact: true })
    .fill(process.env.E2E_PASSWORD!)
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await page.waitForURL(baseURL + '/')
  await page.goto(baseURL + '/profile')
  await expect(
    page.getByRole('heading', { name: 'Your profile' })
  ).toBeVisible()
  await page
    .getByLabel('Display name', { exact: true })
    .fill('Example Operator ' + info.project.name)
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/auth/update-user') &&
      response.request().method() === 'POST'
  )
  await page.getByRole('button', { name: /save/i }).first().click()
  expect((await saved).status()).toBe(200)
  await page.reload()
  await expect(page.getByLabel('Display name', { exact: true })).toHaveValue(
    'Example Operator ' + info.project.name
  )
  const photo = await sharp({
    create: { width: 128, height: 128, channels: 3, background: '#214f9b' }
  })
    .png()
    .toBuffer()
  const uploaded = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/profile/avatar') &&
      response.request().method() === 'PUT'
  )
  await page.locator('input[type=file]').setInputFiles({
    name: 'fixture-photo.png',
    mimeType: 'image/png',
    buffer: photo
  })
  expect((await uploaded).status()).toBe(200)
  await page.reload()
  expect((await page.request.get('/api/profile/avatar')).status()).toBe(200)
  await page.screenshot({
    path: info.outputPath('profile.png'),
    fullPage: true
  })
  await page.getByRole('button', { name: /change avatar/i }).click()
  const removed = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/profile/avatar') &&
      response.request().method() === 'DELETE'
  )
  await page.getByRole('menuitem', { name: /delete avatar/i }).click()
  expect((await removed).status()).toBe(200)
  expect((await page.request.get('/api/profile/avatar')).status()).toBe(404)
  await expect(
    page.getByText('Email codes remain available for recovery.')
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  const fixtureDb = postgres(process.env.DATABASE_URL!, { max: 1 })
  try {
    await fixtureDb`update auth_session set created_at = now() - interval '2 hours'`
  } finally {
    await fixtureDb.end()
  }
  await page.getByRole('button', { name: /^add passkey$/i }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^add passkey$/i })
    .click()
  await expect(
    page.getByRole('button', { name: /sign in again/i })
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('passkey-reauthentication.png'),
    fullPage: true
  })
  await page.getByRole('button', { name: /sign in again/i }).click()
  await page.waitForURL(/\/auth\/sign-in/)
  await page
    .getByLabel('Email', { exact: true })
    .fill(process.env.E2E_USERNAME!)
  await page
    .getByLabel('Password', { exact: true })
    .fill(process.env.E2E_PASSWORD!)
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await page.waitForURL(baseURL + '/profile')
  await expect(
    page.getByRole('heading', { name: 'Your profile' })
  ).toBeVisible()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await page.waitForURL('/')
  await expect(
    page.getByRole('heading', { name: 'Welcome to Postroom' })
  ).toBeVisible()
  expect((await page.request.get('/api/state')).status()).toBe(401)
  await page.screenshot({
    path: info.outputPath('signed-out.png'),
    fullPage: true
  })
  await context.close()
})
