import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const nodeGlobals = { process: 'readonly', console: 'readonly' };

export default tseslint.config(
  {
    ignores: ['**/node_modules/', '**/dist/', '**/dist-*/', '**/.test-build/', '**/release/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { globals: nodeGlobals },
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { project: './tsconfig.test.json', tsconfigRootDir: import.meta.dirname } },
  },
  {
    // The desktop app has its own dependencies, which may not be installed, so no type information here.
    files: ['desktop/**/*.{ts,cts,tsx}'],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['desktop/src/**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...nodeGlobals, require: 'readonly', __dirname: 'readonly' } },
  },
  {
    files: ['**/*.test.ts'],
    // node:test's test() returns a promise that the runner awaits itself.
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  }
);
