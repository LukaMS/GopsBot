import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { offlinePlugin } from './vite-plugin-offline'

export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react(), offlinePlugin()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    coverage: { reporter: ['text', 'html'] },
  },
  worker: { format: 'es' },
})
