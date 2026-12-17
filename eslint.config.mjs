// ESLint flat config. CI step 1 (plan: "Testing in the pipeline").
// Rules: ESLint's recommended set, which catches real bugs (undefined names, unreachable code,
// duplicate keys, bad regexes). Style is Prettier's job, not ESLint's.
import js from '@eslint/js';
import globals from 'globals';
import html from 'eslint-plugin-html';

const withoutPrompt = (g) => Object.fromEntries(Object.entries(g).filter(([k]) => k !== 'prompt'));

// Spec F1-AC3: markup reaches the DOM only through DCCDom.html and script URLs only through DCCDom.scriptUrl
// (src/shared/dom.js, the 'dcc-html' Trusted Types policy). Everywhere else these sinks are refused.
const VIA_DOM = 'use DCCDom (src/shared/dom.js): the pages run under Trusted Types (spec F1-AC3)';
const SINKS = {
  'no-restricted-properties': [
    'error',
    { property: 'innerHTML', message: VIA_DOM },
    { property: 'outerHTML', message: VIA_DOM },
    { property: 'insertAdjacentHTML', message: VIA_DOM },
    { property: 'srcdoc', message: VIA_DOM },
    { object: 'document', property: 'write', message: VIA_DOM },
    { object: 'document', property: 'writeln', message: VIA_DOM },
  ],
  'no-restricted-syntax': [
    'error',
    {
      selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^(src|srcdoc)$/i]",
      message: VIA_DOM,
    },
    {
      selector: 'CallExpression[callee.property.name=/^(createContextualFragment|parseFromString)$/]',
      message: VIA_DOM,
    },
  ],
};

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
      '.claude/worktrees/**',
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
    // samples.js reads the DCCRules global in the browser (and requires rules.js under Node).
    files: ['src/rules/samples.js'],
    languageOptions: { globals: { DCCRules: 'readonly' } },
  },
  {
    // The DOM module: a plain browser script that also loads under Node, like the rules modules.
    files: ['src/shared/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, module: 'writable' },
    },
  },
  {
    // The page scripts (spec F1): classic scripts loaded after /js/dcc-rules.js and /js/dom.js.
    files: ['src/builder/*.js', 'src/tracker/*.js', 'src/board/**/*.js', 'src/clock/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      // The tracker declares its own top-level `prompt` (a pending dialog), which shadows window.prompt on purpose.
      globals: {
        ...withoutPrompt(globals.browser),
        DCCRules: 'readonly',
        DCCPlay: 'readonly',
        DCCSamples: 'readonly',
        DCCDom: 'readonly',
        html2canvas: 'readonly',
        jspdf: 'readonly',
      },
    },
  },
  {
    // Page templates: no inline script is allowed (the build refuses one), but any that appears is still linted.
    files: ['src/**/*.html'],
    plugins: { html },
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    // F1-AC3: the Trusted Types sinks, everywhere in src/ except the one module allowed to use them.
    files: ['src/**/*.js', 'src/**/*.html'],
    ignores: ['src/shared/dom.js'],
    rules: SINKS,
  },
  {
    // F1-AC3: no script URL set directly. Which element a `.src` belongs to can't be known statically, so the page
    // code may not assign `.src` at all (the rules and Worker modules have no DOM; play.js has a record field `src`).
    files: [
      'src/builder/**/*.js',
      'src/tracker/**/*.js',
      'src/board/**/*.js',
      'src/clock/**/*.js',
      'src/shared/**/*.js',
      'src/**/*.html',
    ],
    ignores: ['src/shared/dom.js'],
    rules: {
      'no-restricted-syntax': [
        ...SINKS['no-restricted-syntax'],
        { selector: "AssignmentExpression > MemberExpression.left[property.name='src']", message: VIA_DOM },
        { selector: "AssignmentExpression > MemberExpression.left[property.value='src']", message: VIA_DOM },
        {
          selector:
            "CallExpression[callee.object.name='Object'][callee.property.name='assign'] Property[key.name='src']",
          message: VIA_DOM,
        },
      ],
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
