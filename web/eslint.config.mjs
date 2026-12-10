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
    files: ['api/control.mjs', 'bin/server.mjs', 'lib/{control,runtime,store}.mjs'],
    extends: [javascript.configs.recommended],
    languageOptions: { globals: globals.node },
  },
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
