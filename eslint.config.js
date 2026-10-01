import globals from "globals";
import pluginJs from "@eslint/js";
import pluginReact from "eslint-plugin-react";
import pluginReactHooks from "eslint-plugin-react-hooks";
import pluginUnusedImports from "eslint-plugin-unused-imports";

export default [
  {
    files: [
      "src/components/**/*.{js,mjs,cjs,jsx}",
      "src/pages/**/*.{js,mjs,cjs,jsx}",
      "src/Layout.jsx",
    ],
    ignores: ["src/lib/**/*", "src/components/ui/**/*"],
    ...pluginJs.configs.recommended,
    ...pluginReact.configs.flat.recommended,
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    plugins: {
      react: pluginReact,
      "react-hooks": pluginReactHooks,
      "unused-imports": pluginUnusedImports,
    },
    rules: {
      "no-unused-vars": "off",
      "react/jsx-uses-vars": "error",
      "react/jsx-uses-react": "error",
      "unused-imports/no-unused-imports": "error",
      "unused-imports/no-unused-vars": [
        "warn",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
        },
      ],
      "react/prop-types": "off",
      "react/react-in-jsx-scope": "off",
      "react/no-unknown-property": [
        "error",
        { ignore: ["cmdk-input-wrapper", "toast-close"] },
      ],
      "react-hooks/rules-of-hooks": "error",
      // TIMEZONE RULE — see CLAUDE.md. Calendar dates must be derived in
      // Postgres ((now() at time zone 'America/Los_Angeles')::date) or, on the
      // client, via todayLA() in src/lib/dateLA.js. Slicing a UTC ISO string
      // yields the UTC date, which rolls to "tomorrow" between ~4pm PT and
      // midnight. These two selectors ban the exact deviating forms.
      "no-restricted-syntax": [
        "error",
        {
          // X.toISOString().slice(0, 10)
          selector:
            "CallExpression[callee.property.name='slice'][callee.object.callee.property.name='toISOString'][arguments.0.value=0][arguments.1.value=10]",
          message:
            "Calendar dates must come from todayLA() in src/lib/dateLA.js or from Postgres. See CLAUDE.md timezone rule.",
        },
        {
          // X.toISOString().split("T")[0]
          selector:
            "CallExpression[callee.property.name='split'][callee.object.callee.property.name='toISOString'][arguments.0.value='T']",
          message:
            "Calendar dates must come from todayLA() in src/lib/dateLA.js or from Postgres. See CLAUDE.md timezone rule.",
        },
      ],
    },
  },

  // ───────────────────────────────────────────────────────────────────────────
  // TEMPORAL-DEAD-ZONE GUARD — the two rules that catch #849.
  //
  // RecordPaymentDialog read `grossNum` on line 474 and declared it on line
  // 506. Every render of the record-payment dialog therefore threw
  // "Cannot access 'grossNum' before initialization" ('Ce' once minified),
  // the error boundary ate the Payments screen, and payments were entered by
  // hand in SQL for two weeks. The same file also called `useRef` without
  // importing it, which killed the payout-run dialog with a plain ReferenceError.
  //
  // Note this block deliberately re-states `no-undef`. The config object above
  // spreads `pluginJs.configs.recommended` and then supplies its own `rules`
  // key, which REPLACES the recommended rule set wholesale — so no-undef (and
  // the rest of eslint:recommended) is not actually in force there. That is why
  // the missing `useRef` import shipped. Re-enabling it repo-wide is a larger
  // cleanup; enabling it here costs nothing today (zero violations) and closes
  // the hole on the payments/data modules that move money.
  //
  // `no-use-before-define` is scoped to src/components/payments because those
  // files are clean as of this change. src/lib and src/hooks still hold ~22
  // pre-existing hits — all of them reads inside function bodies that run long
  // after module evaluation, so none is a live crash — and clearing them is a
  // follow-up, not something to fold into a production hotfix.
  {
    files: [
      "src/lib/**/*.{js,jsx}",
      "src/hooks/**/*.{js,jsx}",
      "src/components/payments/**/*.{js,jsx}",
    ],
    ignores: ["**/__tests__/**"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
    },
    // Registered so the `// eslint-disable-next-line react-hooks/exhaustive-deps`
    // comments already sitting in these files resolve to a known rule. Without
    // it ESLint errors on the directive itself ("Definition for rule ... was
    // not found") in every file this block newly covers.
    plugins: {
      "react-hooks": pluginReactHooks,
    },
    rules: {
      "no-undef": "error",
    },
  },
  {
    files: ["src/components/payments/**/*.{js,jsx}"],
    ignores: ["**/__tests__/**"],
    rules: {
      // `functions: false` — a hoisted function declaration referenced above
      // its definition is fine and is a normal way to order a module top-down.
      // `variables: true` is the part that matters: a const/let read before its
      // initializer runs is the crash.
      "no-use-before-define": [
        "error",
        { functions: false, classes: true, variables: true },
      ],
    },
  },
];
