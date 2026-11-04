// Egress allowlist proxy (CONNECT only). Runs in its OWN container, attached to the internal agent network and to an
// outbound network. The agent container has no other route out. Default allowlist: api.anthropic.com:443 only.
// Refuses hosts that resolve to private, loopback, link-local or otherwise non-public addresses (SSRF / DNS rebinding),
// and connects to the address it validated, never to a second lookup.

import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import { fileURLToPath } from "node:url";

/** "host:port,host:port" -> [{host, port}] (exact host match, no wildcards). */
export function parseAllow(spec) {
  const out = [];
  for (const part of String(spec ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(part);
    if (!m) throw new Error(`bad allowlist entry ${JSON.stringify(part)}`);
    out.push({ host: m[1].toLowerCase(), port: Number(m[2]) });
  }
  if (out.length === 0) throw new Error("empty allowlist");
  return out;
}

/** True for any address that is not a public unicast address (IPv4 and IPv6). */
export function isPrivateIp(ip) {
  const s = String(ip).toLowerCase();
  if (net.isIPv4(s)) {
    const [a, b] = s.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(s)) {
    if (s === "::" || s === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    return /^(fc|fd|fe[89ab])/.test(s) || s.startsWith("ff") || s.startsWith("2001:db8");
  }
  return true; // not an IP: refuse
}

export function parseConnectTarget(target) {
  const m = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(String(target ?? ""));
  if (!m) return null;
  return { host: m[1].toLowerCase().replace(/\.$/, ""), port: Number(m[2]) };
}

export function createProxy({ allow, lookup = (h) => dns.lookup(h, { all: true }), connect = (port, host) => net.connect(port, host), log = () => {} }) {
  const server = http.createServer((req, res) => {
    log({ event: "refused", method: req.method, why: "only CONNECT is supported" });
    res.writeHead(405, { Allow: "CONNECT" }).end("only CONNECT is supported\n");
  });
  server.on("connect", async (req, clientSocket, head) => {
    const deny = (code, why) => { log({ event: "deny", code, why, target: String(req.url).slice(0, 120) }); clientSocket.end(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`); };
    clientSocket.on("error", () => {});
    const t = parseConnectTarget(req.url);
    if (!t) return deny(400, "Bad Request");
    if (!allow.some((a) => a.host === t.host && a.port === t.port)) return deny(403, "Forbidden");
    let addrs;
    try { addrs = await lookup(t.host); } catch { return deny(502, "Bad Gateway"); }
    const list = Array.isArray(addrs) ? addrs : [addrs];
    const ok = list.filter((a) => !isPrivateIp(a.address));
    if (ok.length === 0 || ok.length !== list.length) return deny(403, "Forbidden");
    const upstream = connect(t.port, ok[0].address);
    upstream.on("error", () => { try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); } catch { /* closed */ } });
    upstream.on("connect", () => {
      log({ event: "allow", host: t.host, port: t.port });
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket); clientSocket.pipe(upstream);
    });
    clientSocket.on("close", () => upstream.destroy());
    upstream.on("close", () => clientSocket.destroy());
  });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const allow = parseAllow(process.env.PROXY_ALLOW ?? "api.anthropic.com:443");
  const port = Number(process.env.PROXY_PORT ?? 3128);
  createProxy({ allow, log: (e) => console.log(JSON.stringify(e)) }).listen(port, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port, allow })));
}
