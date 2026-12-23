import { defineConfig, devices } from '@playwright/test';

const PORT = 5184;

export default defineConfig({
  testDir: 'test/browser',
  timeout: 60_000,
  fullyParallel: true,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 800, height: 600 } },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/test/browser/fixture.html`,
    reuseExistingServer: true,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 800, height: 600 },
        // Headless Chromium only exposes WebGPU when asked to.
        launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal'] },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 800, height: 600 } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 800, height: 600 } } },
  ],
});
