import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { offlinePlugin } from './vite-plugin-offline'
import { licensesPlugin } from './vite-plugin-licenses'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  base: process.env.BASE_PATH || '/',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react(), licensesPlugin(), offlinePlugin()],
  test: {
    globals: true,
    // Files that need a page say so at the top (`@vitest-environment jsdom`): starting one takes longer than most tests.
    environment: 'node',
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: { reporter: ['text', 'html'] },
  },
  worker: { format: 'es' },
})
