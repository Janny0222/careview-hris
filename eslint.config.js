import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@careview/payroll-engine',
              message: 'Payroll computation must never run in the browser.',
            },
          ],
          patterns: [
            {
              group: ['@careview/payroll-engine/*'],
              message: 'Payroll computation must never run in the browser.',
            },
          ],
        },
      ],
    },
  },
);
