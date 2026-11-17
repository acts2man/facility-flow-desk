// TEST-ONLY fake of the Anthropic Messages API for the credential-free end-to-end check (never used in a real run, never given a real key).
// Answers POST /v1/messages (streaming or not) with "OK" and logs one JSON line of METADATA per request (path, model, max_tokens, stream,
// tool names, beta header, whether the injected key was the expected dummy). It logs no prompt or response content.
import http from "node:http";

const expect = process.env.STUB_EXPECT_KEY ?? "";
const server = http.createServer((req, res) => {
  const chunks = []; req.on("data", (d) => chunks.push(d)); req.on("end", () => {
    let j = {}; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not json */ }
    console.log(JSON.stringify({ event: "req", method: req.method, path: String(req.url).slice(0, 80), model: j.model, max_tokens: j.max_tokens, stream: !!j.stream, tools: (j.tools ?? []).map((t) => String(t.type ?? t.name)).slice(0, 12),
      beta: req.headers["anthropic-beta"], key_ok: !!expect && req.headers["x-api-key"] === expect, has_authorization: !!req.headers.authorization, has_cookie: !!req.headers.cookie, host: req.headers.host }));
    if (!String(req.url).startsWith("/v1/messages")) { res.writeHead(404).end("{}"); return; }
    if (j.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (e, d) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
      ev("message_start", { type: "message_start", message: { id: "msg_stub", type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } });
      ev("content_block_stop", { type: "content_block_stop", index: 0 });
      ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
      ev("message_stop", { type: "message_stop" }); res.end();
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 2 } }));
    }
  });
});
server.listen(8080, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port: 8080 })));
