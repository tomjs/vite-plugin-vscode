import { defineConfig } from '@tomjs/eslint-config';

export default defineConfig({
  rules: {
    'no-console': 'off',
    'n/prefer-global/process': 'off',
  },
}, {
  files: ['test/**/*.ts'],
  rules: {
    // Tests use the built-in `node:test` runner (via tsx) instead of vitest.
    'vitest/no-import-node-test': 'off',
  },
});
