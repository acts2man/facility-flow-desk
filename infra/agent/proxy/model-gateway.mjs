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

export function createGateway({ apiKey, upstreamHost = "api.anthropic.com", upstreamPort = 443, transport = https, dialAddress = (a) => a, lookup = (h) => dns.lookup(h, { all: true }), maxBody = 8 * 1024 * 1024, maxRequests = 400, maxConcurrent = 8, log = () => {} }) {
  if (!apiKey) throw new Error("gateway needs the real model key");
  let served = 0, active = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://gw");
    const reply = (code, msg) => { if (!res.headersSent) res.writeHead(code, { "content-type": "text/plain" }); res.end(msg + "\n"); };
    if (req.method === "GET" && url.pathname === "/healthz") return reply(200, "ok");
    if (!ALLOWED_PATHS.has(url.pathname)) { log({ event: "refused", code: 404 }); return reply(404, "not found"); }
    if (req.method !== "POST") { log({ event: "refused", code: 405 }); return reply(405, "POST only"); }
    if (served >= maxRequests) { log({ event: "refused", code: 429 }); return reply(429, "request cap reached for this run"); }
    if (active >= maxConcurrent) return reply(429, "too many concurrent requests");
    served++; active++;
    const done = () => { active--; };
    res.on("close", done);

    let bytes = 0; const chunks = [];
    for await (const c of req) { bytes += c.length; if (bytes > maxBody) { reply(413, "body too large"); req.destroy(); return; } chunks.push(c); }
    let addrs;
    try { addrs = await lookup(upstreamHost); } catch { return reply(502, "upstream lookup failed"); }
    const list = Array.isArray(addrs) ? addrs : [addrs];
    if (!list.length || list.some((a) => isPrivateIp(a.address))) { log({ event: "refused", why: "upstream address not public" }); return reply(403, "upstream address refused"); }

    const headers = {};
    for (const h of PASS_REQ) if (req.headers[h]) headers[h] = req.headers[h];
    headers["x-api-key"] = apiKey; headers.host = upstreamHost; headers["content-length"] = String(bytes);
    const up = transport.request({ host: dialAddress(list[0].address), port: upstreamPort, servername: upstreamHost, method: "POST", path: url.pathname + url.search, headers, timeout: 15 * 60_000 }, (ur) => {
      const out = {}; for (const h of PASS_RES) if (ur.headers[h]) out[h] = ur.headers[h];
      res.writeHead(ur.statusCode ?? 502, out); ur.pipe(res);
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => reply(502, "upstream error"));
    res.on("close", () => up.destroy());
    up.end(Buffer.concat(chunks));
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
  createGateway({ apiKey, maxRequests: Number(process.env.GATEWAY_MAX_REQUESTS ?? 400), log: (e) => console.log(JSON.stringify(e)) }).listen(port, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port })));
}
