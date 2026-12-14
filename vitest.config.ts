import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // e2e/ holds Playwright specs, which Vitest must not try to run.
    exclude: ['node_modules', 'dist', 'e2e', '.playwright'],
  },
});
