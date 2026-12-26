#!/usr/bin/env node
// Runs on the HOST (Environment 3 side), never inside the agent container. Mints a short-lived GitHub App
// installation token narrowed to ONE repository and the minimum permissions, writes it to a file the
// container reads (tmpfs, mode 0400), and prints nothing secret. The App private key never enters a container.
//
//   APP_ID=123 INSTALLATION_ID=456 APP_KEY_FILE=/etc/agent/app.pem \
//     node mint-installation-token.mjs --out /run/agent-token/token [--dry-run]
//
// --dry-run prints the JWT claims and the exact request body, and sends nothing.
import { createSign } from "node:crypto";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";

export const REPO = "facility-flow-desk";
/** Requested permissions are a request-time NARROWING of the App's installed permissions. */
export const REQUESTED_PERMISSIONS = { contents: "write", pull_requests: "write", checks: "read", actions: "read", metadata: "read" };
const b64u = (b) => Buffer.from(b).toString("base64url");

export function makeJwt({ appId, privateKeyPem, now = Math.floor(Date.now() / 1000) }) {
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = { iat: now - 60, exp: now + 9 * 60, iss: String(appId) }; // GitHub allows at most 10 minutes
  const payload = b64u(JSON.stringify(claims));
  const sig = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKeyPem);
  return { jwt: `${header}.${payload}.${b64u(sig)}`, claims };
}

export function requestBody() {
  return { repositories: [REPO], permissions: REQUESTED_PERMISSIONS };
}

async function main() {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  const outIdx = args.indexOf("--out");
  const { APP_ID, INSTALLATION_ID, APP_KEY_FILE } = process.env;
  if (!APP_ID || !INSTALLATION_ID || !APP_KEY_FILE) { console.error("APP_ID, INSTALLATION_ID and APP_KEY_FILE are required"); process.exit(2); }
  const { jwt, claims } = makeJwt({ appId: APP_ID, privateKeyPem: readFileSync(APP_KEY_FILE, "utf8") });
  if (dry) { console.log(JSON.stringify({ claims, url: `https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`, body: requestBody() }, null, 2)); return; }
  if (outIdx < 0) { console.error("--out <file> is required"); process.exit(2); }
  const res = await fetch(`https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
    body: JSON.stringify(requestBody()),
  });
  if (res.status !== 201) { console.error(`token request failed: HTTP ${res.status}`); process.exit(1); }
  const data = await res.json();
  writeFileSync(args[outIdx + 1], data.token, { mode: 0o400 });
  chmodSync(args[outIdx + 1], 0o400);
  console.log(`token written to ${args[outIdx + 1]}; expires ${data.expires_at}; repositories: ${(data.repositories || []).map((r) => r.name).join(",")}`);
}
if (process.argv[1] && process.argv[1].endsWith("mint-installation-token.mjs")) main().catch((e) => { console.error(e.message); process.exit(1); });
