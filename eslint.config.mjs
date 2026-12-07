import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import promise from 'eslint-plugin-promise';
import n from 'eslint-plugin-n';
import newWithError from 'eslint-plugin-new-with-error';
import legacyNoUnsafeRegex from 'eslint-plugin-no-unsafe-regex';
import prettierRecommended from 'eslint-plugin-prettier/recommended';

// eslint-plugin-no-unsafe-regex is unmaintained and ships a legacy function-style rule
// with the old context.report(node, message) signature, which ESLint 10 no longer accepts
const noUnsafeRegex = {
  rules: {
    'no-unsafe-regex': {
      create(context) {
        const legacyContext = new Proxy(context, {
          get(target, prop) {
            if (prop === 'report') {
              return (node, ...rest) =>
                rest.length ? target.report({ node, message: rest[0] }) : target.report(node);
            }
            if (prop === 'getTokens') {
              return (node) => target.sourceCode.getTokens(node);
            }
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return legacyNoUnsafeRegex.rules['no-unsafe-regex'](legacyContext);
      },
    },
  },
};

export default defineConfig(
  { ignores: ['mysql/', 'mysql2/', 'prisma/', 'coverage/', 'dist/', 'temp/', 'test/prisma/generated/'] },
  {
    files: ['**/*.ts'],
    extends: [
      js.configs.recommended,
      ...tsPlugin.configs['flat/recommended'],
      promise.configs['flat/recommended'],
      prettierRecommended,
    ],
    plugins: {
      n,
      'new-with-error': newWithError,
      'no-unsafe-regex': noUnsafeRegex,
    },
    languageOptions: {
      parserOptions: { ecmaVersion: 'latest' },
    },
    rules: {
      'max-len': [
        2,
        {
          code: 200,
          tabWidth: 2,
          ignoreComments: true,
          ignoreUrls: true,
        },
      ],
      'indent': ['error', 2, { SwitchCase: 1, ignoredNodes: ['TemplateLiteral *', 'PropertyDefinition'] }],
      'linebreak-style': ['error', 'unix'],
      'quotes': ['error', 'single'],
      'semi': ['error', 'always'],
      'require-atomic-updates': 'off',
      'no-use-before-define': ['error', { functions: false, classes: false }],
      'no-multi-spaces': ['error'],
      'array-callback-return': ['error'],
      'block-scoped-var': ['error'],
      'curly': ['error'],
      'no-throw-literal': ['error'],
      'guard-for-in': ['error'],
      'no-extend-native': ['error'],

      'eqeqeq': ['error', 'always'],
      'no-extra-boolean-cast': ['off'],
      'no-console': ['off'],
      'no-useless-escape': ['off'],

      // === node js (rules moved out of eslint core, no-buffer-constructor has no equivalent in eslint-plugin-n)
      'n/handle-callback-err': ['error'],
      'n/global-require': ['error'],
      'n/callback-return': ['error'],
      'n/no-new-require': ['error'],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Buffer']", message: 'Use Buffer.alloc()/Buffer.from() instead of new Buffer()' },
      ],
      // ===

      // === promise
      'promise/no-promise-in-callback': 'off',

      // === no-unsafe-regex
      'no-unsafe-regex/no-unsafe-regex': 2,

      // always 'new' for throw
      'new-with-error/new-with-error': 2,

      // typescript
      '@typescript-eslint/no-explicit-any': ['off'],
      '@typescript-eslint/explicit-module-boundary-types': ['off'],
      '@typescript-eslint/no-this-alias': ['off'],
      // house style uses `err ? reject(err) : resolve()` statements
      '@typescript-eslint/no-unused-expressions': ['off'],
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          varsIgnorePattern: '_',
          argsIgnorePattern: '_',
          caughtErrors: 'none',
        },
      ],
    },
  },
);
