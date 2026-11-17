// TEST-ONLY: the REAL gateway code pointed at the fake upstream (stub-upstream.mjs) over plain HTTP, so the whole model path (Claude CLI ->
// gateway -> upstream) can be exercised without internet access or a real key. Refuses to start with anything that looks like a real key.
// It is not reachable from the production launcher (its argv parser forbids entrypoint overrides and unknown variables).
import dns from "node:dns/promises";
import http from "node:http";
import { createGateway } from "./model-gateway.mjs";

const key = process.env.ANTHROPIC_API_KEY ?? "";
if (!key.startsWith("sk-ant-runtime-test")) { console.error("test gateway only accepts the dummy runtime-test key"); process.exit(2); }
const m = /^([a-z0-9-]+):(\d{2,5})$/.exec(process.env.GATEWAY_TEST_UPSTREAM ?? "");
if (!m) { console.error("GATEWAY_TEST_UPSTREAM=host:port required"); process.exit(2); }
const gw = createGateway({
  apiKey: key, transport: http, upstreamPort: Number(m[2]),
  lookup: async () => [{ address: "160.79.104.10", family: 4 }],                       // pretend api.anthropic.com resolved to a public address
  dialAddress: () => dns.lookup(m[1]).then((r) => r.address),                           // ...but dial the stub (sync callers get a promise-resolved host below)
  maxOutputTokens: Number(process.env.GATEWAY_MAX_OUTPUT_TOKENS ?? 32000), log: (e) => console.log(JSON.stringify(e)),
});
gw.listen(3128, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port: 3128 })));
