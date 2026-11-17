#!/usr/bin/env node
// Usage: node scripts/agent/build-image.mjs [--ref origin/main]
// Builds care-hub-agent:v1 from COMMITTED files only (git archive), so local edits and untracked files can never enter the image.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { run, text, dockerEnv } from "./lib/exec.mjs";
import { gitSafeEnv } from "../../infra/agent/lib/gitEnv.mjs";
import { safeEnv } from "../../infra/agent/lib/safeEnv.mjs";
import { IMAGE } from "./lib/launcher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const a = process.argv.slice(2); const ref = a.includes("--ref") ? a[a.indexOf("--ref") + 1] : "origin/main";
  const ctx = fs.mkdtempSync(path.join(os.tmpdir(), "care-hub-image-"));
  const extract = (paths, dest, strip = 0) => {
    const t = run("git", ["archive", "--format=tar", ref, "--", ...paths], { cwd: repoRoot, env: gitSafeEnv() });
    if (t.code !== 0) throw new Error(`git archive failed: ${text(t.stderr)}`);
    fs.mkdirSync(dest, { recursive: true });
    const x = run("tar", ["-x", "-C", dest, `--strip-components=${strip}`, "--no-same-owner"], { input: t.stdout, env: safeEnv() });
    if (x.code !== 0) throw new Error("tar extract failed");
  };
  try {
    extract(["package.json", "package-lock.json"], path.join(ctx, "app"));
    extract(["infra/agent"], path.join(ctx, "agent"), 2);
    const lock = crypto.createHash("sha256").update(fs.readFileSync(path.join(ctx, "app/package-lock.json"))).digest("hex").slice(0, 16);
    const b = run("docker", ["build", "--pull", "-t", IMAGE, "--build-arg", `LOCKFILE_SHA=${lock}`, "-f", path.join(ctx, "agent/Dockerfile"), ctx], { maxBuffer: 1 << 30, env: dockerEnv() });
    process.stdout.write(text(b.stdout).slice(-2000)); process.stderr.write(text(b.stderr).slice(-2000));
    process.exit(b.code);
  } finally { fs.rmSync(ctx, { recursive: true, force: true }); }
}
