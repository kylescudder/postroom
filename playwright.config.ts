import { defineConfig } from '@playwright/test'
const artifactDir = process.env.E2E_ARTIFACT_DIR || 'artifacts/e2e'
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  retries: 0,
  // A committed test.only would silently drop the rest of the suite.
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['json', { outputFile: artifactDir + '/results.json' }],
    ['html', { open: 'never', outputFolder: artifactDir + '/report' }]
  ],
  outputDir: artifactDir + '/results',
  use: {
    baseURL: process.env.APP_ORIGIN,
    storageState: artifactDir + '/auth-state.json',
    screenshot: 'on',
    video: 'on',
    trace: 'retain-on-failure'
  },
  projects: [
    {
      name: 'desktop',
      use: { browserName: 'chromium', viewport: { width: 1440, height: 1000 } }
    },
    {
      name: 'mobile',
      use: { browserName: 'chromium', viewport: { width: 390, height: 844 } }
    }
  ],
  webServer: {
    command: 'bun run start',
    url: process.env.APP_ORIGIN + '/healthz',
    reuseExistingServer: false,
    timeout: 30000
  }
})
