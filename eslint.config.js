import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default defineConfig([
  globalIgnores(['dist', 'playwright-report', 'test-results', 'coverage', '.vite']),

  // Base recommended rules for all files.
  js.configs.recommended,

  // TypeScript recommended (non-type-checked) rules.
  ...tseslint.configs.recommended,

  // Browser + React app code.
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser },
    },
    plugins: {
      'react-refresh': reactRefresh,
    },
    rules: {
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // React Hooks rules (flat config object from eslint-plugin-react-hooks v7).
  {
    ...reactHooks.configs.flat.recommended,
    files: ['**/*.{ts,tsx}'],
  },

  // Node-environment files (configs, tooling, tests).
  {
    files: ['tests/**/*.{ts,tsx,mjs}', 'vite.config.ts', 'playwright.config.ts', 'eslint.config.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // Docs screenshot capture: Node runner whose waitForFunction predicates
  // reference browser globals (Playwright serializes them into the page).
  {
    files: ['tests/screenshots/**/*.mjs'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
]);