// What the MCP server sends and says (0.13.3 never sent the key, and dropped the API's next step). Runs the built server
// over stdio against a local stub API; nothing leaves localhost.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
let api, base, refuse = false;
const seen = [];

before(async () => {
  api = http.createServer((req, res) => {
    seen.push(req.headers);
    const json = (code, o) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (refuse) return json(429, { error: "daily limit reached for this caller; it resets at 00:00 UTC", next_step: "Past the free limit, use a key" });
    json(200, { results: [{ product: "Stripe", vendor: "stripe.com", label: "official" }] });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${api.address().port}`;
});
after(() => { api.closeAllConnections?.(); api.close(); });

/** Start the server, call unfragile_find once, return the tool's result. */
function find(env = {}) {
  const { UNFRAGILE_API_KEY: _k, UNFRAGILE_HEADERS: _h, UNFRAGILE_MONITOR: _m, ...clean } = process.env;
  const child = spawn(process.execPath, [SERVER], { env: { ...clean, UNFRAGILE_API_URL: base, ...env } });
  const send = (o) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("no reply in 10 s")); }, 10_000);
    let buf = "";
    child.stdout.on("data", (c) => {
      buf += c;
      for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
        const msg = JSON.parse(buf.slice(0, i));
        if (msg.id === 1) { send({ method: "notifications/initialized" }); send({ id: 2, method: "tools/call", params: { name: "unfragile_find", arguments: { task: "refund a payment" } } }); }
        if (msg.id === 2) { clearTimeout(timer); child.kill(); resolve(msg.result); }
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  });
}

test("a key is sent in the header the API reads", async () => {
  await find({ UNFRAGILE_API_KEY: "uf_test" });
  assert.equal(seen.at(-1).authorization, "Bearer uf_test");
});
test("without a key no Authorization header is sent", async () => {
  const r = await find();
  assert.equal(seen.at(-1).authorization, undefined);
  assert.match(r.content[0].text, /Stripe/);
});
test("a refusal says how to go on", async () => {
  refuse = true;
  try {
    const r = await find();
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /daily limit reached.*Past the free limit, use a key/);
  } finally { refuse = false; }
});
test("an unreachable API is named, not 'fetch failed'", async () => {
  const r = await find({ UNFRAGILE_API_URL: "http://127.0.0.1:1" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /could not reach http:\/\/127\.0\.0\.1:1/);
});
