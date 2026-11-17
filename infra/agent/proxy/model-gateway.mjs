// Model gateway. The ONLY way out of the sandbox, and the only place the real model API key exists.
//
// The agent container is given a placeholder key and ANTHROPIC_BASE_URL pointing here. This process (its own hardened container,
// not reachable for reading by the agent) accepts exactly POST /v1/messages and /v1/messages/count_tokens, drops every client header
// except a short allowlist, injects the real x-api-key, and forwards to api.anthropic.com over TLS to an address it validated as
// public. Everything else is a 404/405. It never logs headers or bodies. A request cap bounds runaway loops independently of the
// account's own spend limit.

import http from "node:http";
import https from "node:https";
import net from "node:net";
import dns from "node:dns/promises";
import { fileURLToPath } from "node:url";

export const PLACEHOLDER_KEY = "gateway-placeholder-not-a-real-key";
const ALLOWED_PATHS = new Set(["/v1/messages", "/v1/messages/count_tokens"]);
const PASS_REQ = ["content-type", "accept", "anthropic-version", "anthropic-beta", "user-agent", "x-app"];
const PASS_RES = ["content-type", "request-id", "anthropic-ratelimit-requests-remaining", "retry-after", "cache-control"];

/** True for any address that is not a public unicast address (IPv4 and IPv6, including mapped and NAT64 forms). */
export function isPrivateIp(ip) {
  const s = String(ip).toLowerCase();
  if (net.isIPv4(s)) {
    const [a, b] = s.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(s)) {
    if (s === "::" || s === "::1") return true;
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (dotted) return isPrivateIp(dotted[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
    if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return isPrivateIp([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")); }
    return /^(fc|fd|fe[89ab])/.test(s) || s.startsWith("ff") || s.startsWith("2001:db8") || s.startsWith("64:ff9b") || s.startsWith("2002:") || s.startsWith("::ffff");
  }
  return true;
}

const BAD_BETA = /(mcp|web|code-execution|computer|files|skills|search)/i;
const MODEL_RE = /^claude-[a-z0-9.\-]{3,60}$/;
/** Server-side tools and MCP servers would let Anthropic's servers make outbound calls carrying the snapshot: refuse them. */
export function inspectBody(buf, headers = {}, { path = "/v1/messages", maxOutputTokens = 32000 } = {}) {
  let j; try { j = JSON.parse(buf.toString("utf8")); } catch { return "body is not JSON"; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return "body is not an object";
  if (j.mcp_servers !== undefined) return "mcp_servers refused";
  if (j.container !== undefined) return "container refused";
  if (path === "/v1/messages" && !(Number.isInteger(j.max_tokens) && j.max_tokens >= 1 && j.max_tokens <= maxOutputTokens)) return `max_tokens must be an integer 1-${maxOutputTokens}`;
  if (j.model !== undefined && !MODEL_RE.test(String(j.model))) return "model not allowed";
  for (const t of Array.isArray(j.tools) ? j.tools : []) if (t && typeof t === "object" && t.type !== undefined && t.type !== "custom") return `server tool ${String(t.type).slice(0, 40)} refused`;
  const beta = String(headers["anthropic-beta"] ?? "");
  if (beta.split(",").some((b) => BAD_BETA.test(b.trim()))) return "anthropic-beta feature refused";
  return null;
}

export function createGateway({ apiKey, upstreamHost = "api.anthropic.com", upstreamPort = 443, transport = https, dialAddress = (a) => a, lookup = (h) => dns.lookup(h, { all: true }), maxBody = 4 * 1024 * 1024, maxRequests = 2000, maxConcurrent = 8, maxOutputTokens = 32000, maxTotalBytes = 64 * 1024 * 1024, log = () => {} }) {
  if (!apiKey) throw new Error("gateway needs the real model key");
  let served = 0, active = 0, totalBytes = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://gw");
    const reply = (code, msg) => { if (!res.headersSent) res.writeHead(code, { "content-type": "text/plain" }); res.end(msg + "\n"); };
    if (req.method === "GET" && url.pathname === "/healthz") return reply(200, "ok");
    if (!ALLOWED_PATHS.has(url.pathname)) { log({ event: "refused", code: 404, path: url.pathname.replace(/[^A-Za-z0-9/_.-]/g, "?").slice(0, 80), why: "not found" }); return reply(404, "not found"); }
    if (req.method !== "POST") { log({ event: "refused", code: 405, path: url.pathname.replace(/[^A-Za-z0-9/_.-]/g, "?").slice(0, 80), why: "POST only" }); return reply(405, "POST only"); }
    if (served >= maxRequests) { log({ event: "refused", code: 429, why: "request cap reached" }); return reply(429, "request cap reached for this run"); }
    if (active >= maxConcurrent) return reply(429, "too many concurrent requests");
    served++; active++;
    const done = () => { active--; };
    res.on("close", done);

    let bytes = 0; const chunks = [];
    for await (const c of req) { bytes += c.length; if (bytes > maxBody) { reply(413, "body too large"); req.destroy(); return; } chunks.push(c); }
    const bodyBuf = Buffer.concat(chunks);
    totalBytes += bytes;
    if (totalBytes > maxTotalBytes) { log({ event: "refused", code: 429, why: "total request volume cap" }); return reply(429, "total request volume cap reached for this run"); }
    const refusal = inspectBody(bodyBuf, req.headers, { path: url.pathname, maxOutputTokens });
    if (refusal) { log({ event: "refused", code: 400, why: refusal }); return reply(400, refusal); }
    let addrs;
    try { addrs = await lookup(upstreamHost); } catch { return reply(502, "upstream lookup failed"); }
    const list = Array.isArray(addrs) ? addrs : [addrs];
    if (!list.length || list.some((a) => isPrivateIp(a.address))) { log({ event: "refused", code: 403, why: "upstream address refused" }); return reply(403, "upstream address refused"); }

    const headers = {};
    for (const h of PASS_REQ) if (req.headers[h]) headers[h] = req.headers[h];
    headers["x-api-key"] = apiKey; headers.host = upstreamHost; headers["content-length"] = String(bytes);
    const dialHost = await dialAddress((list.find((a) => a.family === 4) ?? list[0]).address);
    const up = transport.request({ host: dialHost, port: upstreamPort, servername: upstreamHost, method: "POST", path: url.pathname + url.search, headers, timeout: 15 * 60_000 }, (ur) => {
      const out = {}; for (const h of PASS_RES) if (ur.headers[h]) out[h] = ur.headers[h];
      log({ event: "upstream", path: url.pathname, status: ur.statusCode ?? 0 });
      res.writeHead(ur.statusCode ?? 502, out); ur.pipe(res);
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => { log({ event: "refused", code: 502, why: "upstream error" }); reply(502, "upstream error"); });
    res.on("close", () => up.destroy());
    up.end(bodyBuf);
    log({ event: "forwarded", path: url.pathname, bytes });
  });
  server.on("connect", (req, socket) => { socket.end("HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n"); });
  server.on("clientError", (_e, socket) => { try { socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); } catch { /* closed */ } });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) { console.error("ANTHROPIC_API_KEY missing"); process.exit(2); }
  const port = Number(process.env.GATEWAY_PORT ?? 3128);
  setTimeout(() => process.exit(0), Math.min(1800, Number(process.env.GATEWAY_LIFETIME_S ?? 1800)) * 1000);   // never outlives a run, even if the launcher is killed
  createGateway({ apiKey, maxRequests: Number(process.env.GATEWAY_MAX_REQUESTS ?? 2000), maxOutputTokens: Number(process.env.GATEWAY_MAX_OUTPUT_TOKENS ?? 32000), maxTotalBytes: Number(process.env.GATEWAY_MAX_TOTAL_MB ?? 64) * 1024 * 1024, log: (e) => console.log(JSON.stringify(e)) }).listen(port, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port })));
}
