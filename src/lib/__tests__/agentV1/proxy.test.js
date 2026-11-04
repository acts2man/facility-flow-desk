import { describe, it, expect } from "vitest";
import http from "node:http";
import net from "node:net";
import { parseAllow, isPrivateIp, parseConnectTarget, createProxy } from "../../../../infra/agent/proxy/allowlist-proxy.mjs";

describe("allowlist proxy", () => {
  it("parses the allowlist strictly", () => {
    expect(parseAllow("api.anthropic.com:443")).toEqual([{ host: "api.anthropic.com", port: 443 }]);
    expect(() => parseAllow("")).toThrow(); expect(() => parseAllow("*.com:443")).toThrow(); expect(() => parseAllow("a.com")).toThrow();
  });
  it.each(["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.5", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "224.0.0.1", "nonsense"])("treats %s as private", (ip) => { expect(isPrivateIp(ip)).toBe(true); });
  it.each(["160.79.104.10", "8.8.8.8", "2606:4700::1"])("treats %s as public", (ip) => { expect(isPrivateIp(ip)).toBe(false); });
  it("parses connect targets", () => { expect(parseConnectTarget("A.com:443")).toEqual({ host: "a.com", port: 443 }); expect(parseConnectTarget("a.com")).toBeNull(); expect(parseConnectTarget("a b:1")).toBeNull(); });

  async function withProxy(opts, fn) {
    const proxy = createProxy({ allow: parseAllow("api.anthropic.com:443"), ...opts });
    await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
    try { return await fn(proxy.address().port); } finally { proxy.close(); }
  }
  const connect = (port, target) => new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: target });
    req.on("connect", (res, sock) => { sock.destroy(); resolve(res.statusCode); }); req.on("error", () => resolve(0)); req.end();
  });

  it("allows only the listed host:port, and connects to the validated address", async () => {
    const dialed = [];
    const mk = (addr) => ({ lookup: async () => [{ address: addr, family: 4 }], connect: (port, host) => { dialed.push([host, port]); const s = new net.Socket(); setImmediate(() => s.emit("connect")); s.write = () => true; s.destroy = () => s; return s; } });
    await withProxy(mk("160.79.104.10"), async (port) => {
      expect(await connect(port, "api.anthropic.com:443")).toBe(200);
      expect(dialed).toEqual([["160.79.104.10", 443]]);
      for (const t of ["github.com:443", "api.anthropic.com:80", "x.supabase.co:443", "169.254.169.254:80", "api.github.com:443"]) expect(await connect(port, t)).toBe(403);
    });
  });
  it("refuses an allowed name that resolves to a private address (rebinding) or partly private", async () => {
    await withProxy({ lookup: async () => [{ address: "169.254.169.254", family: 4 }] }, async (port) => { expect(await connect(port, "api.anthropic.com:443")).toBe(403); });
    await withProxy({ lookup: async () => [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }] }, async (port) => { expect(await connect(port, "api.anthropic.com:443")).toBe(403); });
  });
  it("answers 405 to plain proxying", async () => {
    await withProxy({}, async (port) => {
      const code = await new Promise((r) => http.get({ host: "127.0.0.1", port, path: "http://api.anthropic.com/" }, (res) => { res.resume(); r(res.statusCode); }));
      expect(code).toBe(405);
    });
  });
});
