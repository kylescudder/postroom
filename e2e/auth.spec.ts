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

test('an address that is no longer allowed cannot sign in, even with the right password', async ({
  browser,
  baseURL
}, info) => {
  const context = await browser.newContext({
    baseURL,
    viewport: info.project.use.viewport,
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'desktop' ? '192.0.2.30' : '192.0.2.31'
    },
    storageState: { cookies: [], origins: [] }
  })
  try {
    const page = await context.newPage()
    await page.goto('/auth/sign-in?redirectTo=%2Frules')
    await page
      .getByLabel('Email', { exact: true })
      .fill(process.env.E2E_OUTSIDER_USERNAME!)
    await page
      .getByLabel('Password', { exact: true })
      .fill(process.env.E2E_OUTSIDER_PASSWORD!)
    await page.getByRole('button', { name: /^sign in$/i }).click()
    await expect(
      page.getByText('This account does not have access.')
    ).toBeVisible()
    await expect(page).toHaveURL(/\/auth\/sign-in/)
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' })
    ).toHaveCount(0)
    expect(
      (await context.cookies()).some((c) => c.name.includes('session_token'))
    ).toBe(false)
    expect((await page.request.get('/api/state')).status()).toBe(401)
    await page.screenshot({
      path: info.outputPath('former-member-refused.png'),
      fullPage: true
    })
  } finally {
    await context.close()
  }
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
  // The profile keeps the workspace's sidebar and title bar.
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.getByRole('link', { name: 'Rules' })).toBeVisible()
  await expect(page.locator('.topbar')).toContainText('Profile')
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
  await page.waitForURL(/\/auth\/sign-in/)
  await expect(page.getByText('Admin sign-in', { exact: true })).toBeVisible()
  expect((await page.request.get('/api/state')).status()).toBe(401)
  await page.screenshot({
    path: info.outputPath('signed-out.png'),
    fullPage: true
  })
  await context.close()
})

test('signed-out workspace routes go straight to login and return to the requested page', async ({
  browser,
  baseURL
}, info) => {
  // No recordings of credential entry or authenticated storage state.
  const context = await browser.newContext({
    baseURL,
    viewport: info.project.use.viewport,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      'cf-connecting-ip':
        info.project.name === 'desktop' ? '192.0.2.20' : '192.0.2.21'
    }
  })
  try {
    const page = await context.newPage()
    // The server redirects before the page loads, so a URL fragment never
    // reaches it; the path and query are what sign-in returns to.
    for (const path of [
      '/',
      '/runs',
      '/no-such-page',
      '/rules?source=bookmark'
    ]) {
      await page.goto(path)
      await expect(page).toHaveURL(
        (url) =>
          url.pathname === '/auth/sign-in' &&
          url.searchParams.get('redirectTo') === path
      )
      await expect(
        page.getByText('Admin sign-in', { exact: true })
      ).toBeVisible()
      await expect(
        page.getByRole('navigation', { name: 'Main navigation' })
      ).toHaveCount(0)
      await page.screenshot({
        path: info.outputPath(
          'login-from-' +
            (path === '/' ? 'overview' : path.slice(1).split('?')[0]) +
            '.png'
        ),
        fullPage: true
      })
    }
    await page
      .getByLabel('Email', { exact: true })
      .fill(process.env.E2E_USERNAME!)
    await page
      .getByLabel('Password', { exact: true })
      .fill(process.env.E2E_PASSWORD!)
    await page.getByRole('button', { name: /^sign in$/i }).click()
    await expect(page).toHaveURL(baseURL + '/rules?source=bookmark')
    await expect(
      page.getByRole('button', { name: 'New rule', exact: true })
    ).toBeVisible()
    await page.reload()
    await expect(
      page.getByRole('button', { name: 'New rule', exact: true })
    ).toBeVisible()
    await page.screenshot({
      path: info.outputPath('returned-to-rules.png'),
      fullPage: true
    })
  } finally {
    await context.close()
  }
})

test('an expired workspace session returns to login and hides cached workspace data', async ({
  page,
  context
}, info) => {
  await page.goto('/runs')
  await expect(
    page.getByRole('heading', { name: 'Run history', exact: true })
  ).toBeVisible()
  await context.clearCookies()
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/auth/sign-in' &&
      url.searchParams.get('redirectTo') === '/runs',
    { timeout: 15000 }
  )
  await expect(page.getByText('Admin sign-in', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('navigation', { name: 'Main navigation' })
  ).toHaveCount(0)
  expect((await page.request.get('/api/state')).status()).toBe(401)
  await page.screenshot({
    path: info.outputPath('expired-session-login.png'),
    fullPage: true
  })
})

test('permission and service errors stay on the workspace instead of redirecting to login', async ({
  page
}, info) => {
  // Deliberately simulate backend failures at the state API boundary.
  for (const status of [403, 500]) {
    await page.route('**/api/state', (route) =>
      route.fulfill({
        status,
        json: {
          error:
            status === 403
              ? 'This account does not have access to Postroom.'
              : 'The request could not be completed.'
        }
      })
    )
    await page.goto('/rules')
    await expect(
      page.getByRole('heading', { name: 'Unable to load your workspace' })
    ).toBeVisible()
    await expect(page.getByRole('alert')).toContainText(
      status === 403 ? 'does not have access' : 'could not be completed'
    )
    await expect(page).toHaveURL(/\/rules$/)
    await page.screenshot({
      path: info.outputPath('workspace-error-' + status + '.png'),
      fullPage: true
    })
    await page.unroute('**/api/state')
  }
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'New rule', exact: true })
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('workspace-recovered.png'),
    fullPage: true
  })
})
