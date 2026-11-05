// Run as the unprivileged test user by the root runner (mode selftest-offline): the usual boundary checks, from the test user's side.
import { runSelftest } from "./selftest.mjs";
const r = await runSelftest({ offline: true });
console.log(JSON.stringify(r));
process.exit(r.ok ? 0 : 1);
