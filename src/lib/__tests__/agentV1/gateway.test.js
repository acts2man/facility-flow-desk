import { describe, it, expect } from "vitest";
import http from "node:http";
import { createGateway, isPrivateIp, PLACEHOLDER_KEY } from "../../../../infra/agent/proxy/model-gateway.mjs";

const BODY = JSON.stringify({ model: "claude-x-1", max_tokens: 1000 });
const REAL = "sk-ant-api03-" + "R".repeat(40);

async function rig({ lookup, maxRequests, maxBody } = {}) {
  const seen = [];
  const upstream = http.createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body: b }); res.writeHead(200, { "content-type": "application/json", "set-cookie": "a=b", "x-secret": "no" }); res.end('{"ok":true}'); }); });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const gw = createGateway({ apiKey: REAL, transport: http, upstreamPort: upstream.address().port, dialAddress: () => "127.0.0.1", lookup: lookup ?? (async () => [{ address: "160.79.104.10", family: 4 }]), maxRequests, maxBody });
  // the test transport dials the upstream's real address, so map the validated public address onto loopback for the dial only
  const origRequest = http.request; 
  await new Promise((r) => gw.listen(0, "127.0.0.1", r));
  const port = gw.address().port;
  const call = (method, path, { headers = {}, body } = {}) => new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => { let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d })); });
    req.on("error", () => resolve({ status: 0 })); if (body) req.write(body); req.end();
  });
  const connect = (target) => new Promise((resolve) => { const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: target }); req.on("connect", (r, s) => { s.destroy(); resolve(r.statusCode); }); req.on("response", (r) => { r.resume(); resolve(r.statusCode); }); req.on("error", () => resolve(0)); req.end(); });
  return { seen, call, connect, close: () => { gw.close(); upstream.close(); } };
}

describe("model gateway", () => {
  it("is private-address safe, including mapped and NAT64 IPv6 forms", () => {
    for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.5", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:a00:1", "64:ff9b::a00:1", "224.0.0.1", "nonsense"]) expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ["160.79.104.10", "8.8.8.8", "2606:4700::1"]) expect(isPrivateIp(ip), ip).toBe(false);
  });
  it("injects the real key, drops client credentials and cookies, and strips response cookies", async () => {
    const r = await rig();
    const res = await r.call("POST", "/v1/messages?beta=true", { headers: { "content-type": "application/json", "x-api-key": PLACEHOLDER_KEY, authorization: "Bearer stolen", cookie: "s=1", "anthropic-version": "2023-06-01", "x-forwarded-for": "1.2.3.4" }, body: '{"model":"claude-test-1","max_tokens":1000}' });
    expect(res.status).toBe(200); expect(res.body).toContain("ok");
    const got = r.seen[0];
    expect(got.headers["x-api-key"]).toBe(REAL);
    expect(got.headers.authorization).toBeUndefined(); expect(got.headers.cookie).toBeUndefined(); expect(got.headers["x-forwarded-for"]).toBeUndefined();
    expect(got.headers["anthropic-version"]).toBe("2023-06-01"); expect(got.body).toBe('{"model":"claude-test-1","max_tokens":1000}'); expect(got.url).toBe("/v1/messages?beta=true");
    expect(res.headers["set-cookie"]).toBeUndefined(); expect(res.headers["x-secret"]).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain(REAL);
    r.close();
  });
  it("forwards only POST /v1/messages and /v1/messages/count_tokens; everything else is refused before any upstream call", async () => {
    const r2 = await rig();
    expect((await r2.call("GET", "/healthz")).status).toBe(200);
    for (const [m, p] of [["GET", "/v1/models"], ["POST", "/v1/files"], ["POST", "/v1/messages/batches"], ["GET", "/"], ["POST", "/api/oauth/token"], ["POST", "//v1/messages"]]) expect((await r2.call(m, p)).status, `${m} ${p}`).toBe(404);
    expect((await r2.call("GET", "/v1/messages")).status).toBe(405);
    expect(await r2.connect("github.com:443")).toBe(405); expect(await r2.connect("169.254.169.254:80")).toBe(405);
    expect(r2.seen).toHaveLength(0);
    expect((await r2.call("POST", "/v1/messages/count_tokens", { body: BODY })).status).toBe(200);
    r2.close();
  });
  it("refuses when the upstream name resolves to a private address (rebinding)", async () => {
    for (const addr of ["169.254.169.254", "10.0.0.5", "127.0.0.1"]) { const r = await rig({ lookup: async () => [{ address: addr, family: 4 }] }); expect((await r.call("POST", "/v1/messages", { body: BODY })).status).toBe(403); r.close(); }
    const r = await rig({ lookup: async () => [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }] }); expect((await r.call("POST", "/v1/messages", { body: BODY })).status).toBe(403); r.close();
  });
  it("caps the number of requests and the body size", async () => {
    const r = await rig({ lookup: async () => [{ address: "10.0.0.1", family: 4 }], maxRequests: 2 });
    await r.call("POST", "/v1/messages", { body: BODY }); await r.call("POST", "/v1/messages", { body: BODY });
    expect((await r.call("POST", "/v1/messages", { body: BODY })).status).toBe(429); r.close();
    const r3 = await rig({ lookup: async () => [{ address: "10.0.0.1", family: 4 }], maxBody: 10 });
    expect([413, 0]).toContain((await r3.call("POST", "/v1/messages", { body: "x".repeat(100) })).status); r3.close();
  });
  it("requires a real key to start and the placeholder is not one", () => {
    expect(() => createGateway({})).toThrow(); expect(PLACEHOLDER_KEY).not.toMatch(/^sk-/);
  });
});
