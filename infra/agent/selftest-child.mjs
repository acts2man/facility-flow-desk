// Run as the unprivileged test user by the root runner (mode selftest-offline): the usual boundary checks, from the test user's side.
import { runSelftest } from "./selftest.mjs";
import fs from "node:fs";
const r = await runSelftest({ offline: true });
// vite wants <node_modules>/.vite-temp to be creatable; in the image those names point at tmpfs so the dependency tree can stay read-only
const cacheOk = (() => { try { fs.mkdirSync("/tmp/nm-cache", { recursive: true });   // main.mjs creates this when it stages a tree
    if (!fs.existsSync("/opt/deps/node_modules")) return true; fs.mkdirSync("/opt/deps/node_modules/.vite-temp/probe", { recursive: true }); fs.mkdirSync("/opt/deps/node_modules/.vite/probe", { recursive: true }); return true; } catch { return false; } })();
r.checks.push({ name: "vite cache directories are creatable through the read-only dependency tree", ok: cacheOk }); r.ok = r.ok && cacheOk;
console.log(JSON.stringify(r));
process.exit(r.ok ? 0 : 1);
