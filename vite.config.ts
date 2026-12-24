import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@core': path.resolve(__dirname, 'src/core'),
      '@generation': path.resolve(__dirname, 'src/generation'),
      '@ai': path.resolve(__dirname, 'src/ai'),
      '@editor': path.resolve(__dirname, 'src/editor'),
      '@export': path.resolve(__dirname, 'src/export'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // One worker per physical core; more starves the tests that check time budgets
    minWorkers: 1,
    maxWorkers: '50%',
  },
});
