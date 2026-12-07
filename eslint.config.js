// @ts-check
const js = require("@eslint/js");
const tsPlugin = require("@typescript-eslint/eslint-plugin");

/** @type {import("eslint").Linter.Config[]} */
module.exports = [
  {
    ignores: ["dist/**", ".wrangler/**", "**/node_modules/**", "**/*.config.js", "**/*.config.ts"],
  },
  js.configs.recommended,
  ...tsPlugin.configs["flat/recommended-type-checked"],
  {
    languageOptions: {
      parserOptions: {
        project: true,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      // All application code must log through @open-data-works/logger, never raw
      // console — structured fields get indexed by Workers Observability, bare
      // strings do not. See docs/adr/0005-structured-logging.md.
      "no-console": "error",
    },
  },
  {
    // The logger is the single place raw console is allowed — it IS the wrapper.
    files: ["packages/logger/**"],
    rules: { "no-console": "off" },
  },
  {
    // Tests may use console for diagnostics, and mock objects legitimately
    // declare async methods (to match real D1/KV/R2/Queue interfaces) without
    // awaiting — see the documented mock pattern in .claude/rules/testing.md.
    files: ["**/__tests__/**", "**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-console": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
];
