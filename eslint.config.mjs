import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // This rule is new (React Compiler-era) and has known false positives
      // on ordinary "fetch on mount" effects that call an async helper —
      // see facebook/react#34743, #35276. Our mount-time fetches here are
      // the standard pattern, not the stale-render bug the rule targets.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // bin/ is a CommonJS CLI launcher.
    "bin/**",
  ]),
]);

export default eslintConfig;
