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
];
