import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In dev, the browser calls /api on the Vite server, which forwards to the API.
    proxy: { '/api': { target: process.env.API_URL ?? 'http://localhost:3000', changeOrigin: true } },
  },
  // Unit tests only; browser tests in e2e/ run with Playwright (pnpm e2e).
  test: { include: ['src/**/*.test.ts'] },
});
