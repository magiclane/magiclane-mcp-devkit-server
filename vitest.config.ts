/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { defineConfig } from 'vitest/config';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/globalSetup.ts'],
    // output-schema-check.ts: every tool result built in a test must match its output schema.
    setupFiles: ['dotenv/config', './test/output-schema-check.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      // src/types/projects.ts and offline-maps.ts hold only interfaces: no runtime code, so v8 would list it at 0%.
      exclude: [
        'node_modules/**',
        'dist/**',
        'test/**',
        '**/*.d.ts',
        '**/*.config.*',
        '**/mockData/**',
        'src/types/projects.ts',
        'src/types/offline-maps.ts',
      ],
      // Every statement, branch and function is covered; `npm run test:coverage` fails if
      // new code arrives without tests. Defensive code that cannot run is removed, not ignored.
      thresholds: { lines: 100, statements: 100, functions: 100, branches: 100 },
    },
    testTimeout: 40000,
    hookTimeout: 40000,
  },
});
