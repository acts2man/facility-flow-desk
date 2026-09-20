# The Payments screen crash — `Cannot access 'Ce' before initialization`

**Status:** fixed. **Impact:** ~2 weeks, no payment could be recorded from the
UI; payments were written by hand in SQL instead.

---

## Symptom

Opening the record-payment dialog from Payments rendered the app's error
boundary — "Something went wrong. An unexpected error interrupted the page." —
with one line of technical detail:

```
Cannot access 'Ce' before initialization
```

Reloading did not help, because nothing about it was transient.

## What it was NOT

The obvious reading of that message is a **circular import**: two modules
importing each other, one reading the other's binding at top level while it is
still mid-evaluation. That is the textbook cause, and it is wrong here.

There are **no circular imports anywhere in `src/`**. This was checked two ways
and both agree:

- `node scripts/lint-import-cycles.mjs --all` — resolves the `@/` alias and the
  full extension set, walks 1,238 files, reports zero cycles. (Verified against
  a deliberately planted cycle, which it catches.)
- `madge --circular src` — also reports zero, though on its own madge's answer
  is not worth much here: without the Vite `@` alias it silently **skips 882 of
  1,238 files**. It agreeing is a coincidence, not a confirmation.

Nor was it a module-scope constant built from an imported value, the other
classic trigger. `payoutQueries.js` (the new key module) imports nothing at all,
and `paymentDefaults.js` is deliberately import-free.

## What it actually was

A plain **use-before-declare inside one component body** — no imports involved.

In `src/components/payments/RecordPaymentDialog.jsx`, `ContractorPaymentForm`
read `grossNum` while building the check-verification key:

```js
// line 473 — reads grossNum
const verifyKey = checkVerifyKey({
  checkNumber: reference, payeeId: effectiveStaffId, amount: grossNum,
});
...
// line 495 — reads it again, in the memo body AND its dependency array
const differentAccountDupe = useMemo(() => {
  if (!isCheckMethod || ... || !(grossNum > 0)) return null;
  ...
}, [isCheckMethod, bankAccountId, reference, grossNum, checkRowsQ.data]);
...
// line 506 — declared HERE, 32 lines below its first reader
const grossNum = Number(gross) || 0;
```

`const` bindings are hoisted but not initialized, so lines 473–500 sit in
`grossNum`'s **temporal dead zone**. The read is unconditional and happens on
every render, before any JSX is returned — so the component could never render,
once.

`Ce` was simply the minified name for `grossNum`. The mapped frame:

```
dist/assets/AuthenticatedRoutes-*.js  →  src/components/payments/RecordPaymentDialog.jsx
                                          line 474, column 63, name: "grossNum"
```

The minified name is **chunk-dependent** — the same defect built into a smaller
bundle minified to `kr`, not `Ce`. Chasing the letters is a dead end; map the
frame.

### The second defect, in the same file

`useRef` was called at lines 476 and 1216 but **never imported** — only React's
default export was:

```js
import React, { useEffect, useMemo, useState } from "react";   // no useRef
```

So `PayoutRunEntryPayment` (the Payout Runs payment dialog) died on
`ReferenceError: useRef is not defined`, independently of the TDZ. It was
invisible because ESLint's `no-undef` is not actually in force (see below).

## The fix

1. Moved `const grossNum` / `const loanNum` above their first reader. They are
   pure derivations of `gross` / `loanAmount` (both declared ~240 lines up), so
   nothing else moved and `net` still computes where it did.
2. Added `useRef` to the React import.

Not done: reordering anything to suit the bundler. The declaration order is now
correct as source, which is what makes it stay fixed across builds.

## Why nothing caught it

`eslint.config.js` spread `pluginJs.configs.recommended` and then supplied its
own `rules:` key **in the same object literal**, which replaces the recommended
rule set wholesale. So `no-undef` — and the rest of `eslint:recommended` — was
silently inert repo-wide. `no-use-before-define` was never enabled at all.

The unit suite was green throughout and stayed green: every helper the dialog
calls is individually correct. Nothing rendered the component.

## The guards added

| Guard | Catches | Scope |
|---|---|---|
| `npm run lint:tdz` | `no-use-before-define` (the TDZ) and `no-undef` (the missing import) | `no-undef` on `src/lib`, `src/hooks`, `src/components/payments`; `no-use-before-define` on `src/components/payments` |
| `npm run lint:cycles` | any circular import | `src/lib`, `src/hooks`, `src/components/payments` |
| `RecordPaymentDialog.render.test.jsx` | the dialog failing to render at all, in all three modes | vitest |

Both lint guards run in `.github/workflows/lint-import-cycles.yml` on every PR.
Confirmed against the original defect: `lint:tdz` reports all six offending
sites, and the render test fails with the exact production error.

`no-use-before-define` is scoped to `src/components/payments` because those
files are clean today. `src/lib` and `src/hooks` still carry ~22 pre-existing
hits (`AuthContext.jsx`, `permissions.js`, `payRateVisibility.js`,
`schedulingData.js`, `deliveryCapability.js`, `useLeadStageMove.js`). **None is
a live crash** — every one is a read inside a function body that runs long after
module evaluation. Clearing them, and restoring `eslint:recommended` repo-wide,
is worth doing and is deliberately not folded into a production hotfix.

## Diagnosing the next one

The error boundary (`src/components/ui/ErrorBoundary.jsx`) now logs the full
stack to the console and shows the stack **and the React component stack** in
the Technical detail panel, with a copy button. A screenshot of that panel names
the screen and the frame, so the next one of these does not need a rebuild to
locate.

`dist/` is built with sourcemaps (`npx vite build --sourcemap`), so a minified
frame maps back to the original file, line and identifier.
