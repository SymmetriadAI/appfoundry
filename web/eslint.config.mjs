import javascript from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import a11y from 'eslint-plugin-jsx-a11y';
import globals from 'globals';
import typescript from 'typescript-eslint';

export default typescript.config(
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  {
    files: ['web/vite.config.ts'],
    extends: [javascript.configs.recommended, ...typescript.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    rules: { 'no-unused-vars': ['error', { ignoreRestSiblings: true }] },
    files: ['{api,bin,lib,test,test-support}/**/*.{mjs,cjs}', 'benchmarks/reuse/*.mjs', 'web/tests/**/*.mjs'],
    extends: [javascript.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['lib/{prototype-readability,stage-prototype,stage-brand-logo,stage-app-icon,motion-audit,landing-eval,web-benchmark-probe}.mjs', 'web/tests/**/*.mjs', 'test/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  { files: ['site/site.js', 'site/direct/page.js'], extends: [javascript.configs.recommended], languageOptions: { globals: globals.browser } },
  {
    files: ['web/src/**/*.{ts,tsx}'],
    extends: [javascript.configs.recommended, ...typescript.configs.recommended, hooks.configs.flat.recommended, a11y.flatConfigs.recommended],
    languageOptions: { globals: globals.browser },
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          regex: '(^|/)(site|\\.appfoundry|tests)(/|$)',
          message: 'Keep the workbench independent of the public site, specifications, and test fixtures.',
        }],
      }],
      'no-restricted-syntax': [
        'error',
        { selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]', message: 'Render artifact and API content as text nodes.' },
        { selector: 'AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/], AssignmentExpression[left.property.value=/^(innerHTML|outerHTML)$/]', message: 'Do not insert HTML into the workbench DOM.' },
        { selector: 'CallExpression[callee.property.name="insertAdjacentHTML"], CallExpression[callee.property.value="insertAdjacentHTML"]', message: 'Do not insert HTML into the workbench DOM.' },
      ],
    },
  },
);
