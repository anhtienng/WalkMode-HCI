// End-to-end walkthrough of the WalkMode app in real browsers (Playwright).
//   npm run e2e           all four projects (WebKit + Chromium × iPhone 14 + small 375×548 screen)
//   npm run screenshots   WebKit iPhone 14 only; also writes the report figures to report/screenshots/
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PORT = Number(process.env.E2E_PORT || 8000);

const iphone14 = devices['iPhone 14']; // 390×664 CSS px viewport, DPR 3, touch, mobile Safari UA
const small = { ...iphone14, viewport: { width: 375, height: 548 }, screen: { width: 375, height: 548 }, deviceScaleFactor: 2 };

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  outputDir: `${ROOT}test-results`,
  timeout: 15 * 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 4,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  webServer: {
    command: `python3 -m http.server ${PORT}`,
    cwd: ROOT,
    url: `http://localhost:${PORT}/index.html`,
    reuseExistingServer: true,
  },
  projects: [
    { name: 'webkit-iphone14', use: { ...iphone14, browserName: 'webkit' } },
    { name: 'chromium-iphone14', use: { ...iphone14, browserName: 'chromium' } },
    { name: 'webkit-small', use: { ...small, browserName: 'webkit' } },
    { name: 'chromium-small', use: { ...small, browserName: 'chromium' } },
  ],
});
