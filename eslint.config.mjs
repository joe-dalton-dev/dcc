// ESLint flat config. CI step 1 (plan: "Testing in the pipeline").
// Rules: ESLint's recommended set, which catches real bugs (undefined names, unreachable code,
// duplicate keys, bad regexes). Style is Prettier's job, not ESLint's.
import js from '@eslint/js';
import globals from 'globals';
import html from 'eslint-plugin-html';

const withoutPrompt = (g) => Object.fromEntries(Object.entries(g).filter(([k]) => k !== 'prompt'));

export default [
  {
    ignores: [
      'node_modules/**',
      '**/.wrangler/**',
      'vendor/**',
      'dist/**',
      'reports/**',
      'coverage/**',
      'prior-art/**',
      'design/**',
    ],
  },
  js.configs.recommended,
  {
    rules: {
      // Catch-and-replace is deliberate: errors are mapped to generic 'bad' / 'old' so internals never reach the screen.
      // Unused parameters are allowed: event handlers and callbacks keep the full signature they are called with.
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'preserve-caught-error': 'off',
      // Flags "let x = '' then always assigned" initialisers, which the accepted code uses as a style. No bug class behind it here.
      'no-useless-assignment': 'off',
    },
  },
  {
    // The shared rules modules: plain browser scripts that also load under Node (require / module.exports).
    files: ['src/rules/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, module: 'writable', require: 'readonly', Buffer: 'readonly' },
    },
  },
  {
    // play.js reads the DCCRules global in the browser (and requires rules.js under Node).
    files: ['src/rules/play.js'],
    languageOptions: { globals: { DCCRules: 'readonly' } },
  },
  {
    // Inline <script> in the page templates. The build inlines the rules modules at a marker.
    files: ['src/**/*.html'],
    plugins: { html },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      // The tracker declares its own top-level `prompt` (a pending dialog), which shadows window.prompt on purpose.
      globals: {
        ...withoutPrompt(globals.browser),
        DCCRules: 'readonly',
        DCCPlay: 'readonly',
        html2canvas: 'readonly',
        jspdf: 'readonly',
      },
    },
  },
  {
    // The Worker: ES modules on Web APIs only (Request, Response, fetch, crypto, atob, TextDecoder), which the
    // service-worker globals cover without Node or DOM names.
    files: ['src/worker/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.serviceworker } },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: { ...globals.node } },
  },
  {
    files: ['**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: { ...globals.node } },
  },
];
