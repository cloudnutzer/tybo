import tseslint from "typescript-eslint";
import { readFileSync } from "node:fs";

const browser = JSON.parse(readFileSync(new URL("./tsconfig.browser.json", import.meta.url), "utf8"));

// Drei Fehlermuster, keine Formatierung. Ein void ersetzt keinen Fehlerhandler.
export const qualityRules = {
  "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false, ignoreIIFE: false }],
  "@typescript-eslint/no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
  "no-empty": "error",
};

export default [
  { ignores: ["**/node_modules/**", "**/vendor/**", "dist/**"] },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts", "setup/**/*.ts", "deploy/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: qualityRules,
  },
  {
    files: ["src/web/public/**/*.js", "src/setup/public/**/*.js"],
    ignores: browser.exclude,
    languageOptions: {
      parser: tseslint.parser, sourceType: "script",
      parserOptions: { project: "./tsconfig.browser.json", tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      ...qualityRules,
      // Globale Funktionen klassischer Skripte können von anderen Seiten-Skripten kommen.
      "@typescript-eslint/no-unused-vars": ["error", { vars: "local", args: "none", caughtErrors: "none" }],
    },
  },
];
