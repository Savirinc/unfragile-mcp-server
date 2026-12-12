// Guard fail-closed laws. Runs the built CLI (dist/guard.js) against a local stub verify server.
// Nothing leaves localhost; the wrapped command is a harmless `node -e` that writes a marker file.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "guard.js");
let server, base, dir;
const seen = [];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "guard-test-"));
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { target } = JSON.parse(body || "{}");
      seen.push(target);
      const json = (o) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
      switch (String(target).replace(/^(npm|pypi):/, "")) {
        case "safe-pkg": return json({ verdict: "trusted" });
        case "bad-pkg": return json({ verdict: "flagged", summary: "known malicious" });
        case "err-pkg": return res.writeHead(500).end("boom");
        case "garbage-pkg": return res.writeHead(200, { "content-type": "application/json" }).end("<html>not json");
        case "noverdict-pkg": return json({ ok: true });
        case "slow-pkg": return; // never answers: the guard's own timeout must block
        default: return res.writeHead(404).end();
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections?.();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
/** Run `unfragile guard [flags] -- node -e <write marker> [extra...]`; report exit code and whether the command ran.
 *  Async spawn so the in-process stub server keeps answering while the guard runs. */
function guard({ flags = [], extra = [], api = base, env = {} } = {}) {
  const marker = join(dir, `ran-${n++}`);
  const script = `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`;
  const child = spawn(process.execPath, [GUARD, "guard", ...flags, "--", process.execPath, "-e", script, ...extra], {
    env: { ...process.env, UNFRAGILE_API_URL: api, ...env },
  });
  let err = "";
  child.stderr.on("data", (c) => (err += c));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, ran: existsSync(marker), err })));
}
const pkg = (name) => ["npx", "-y", name];

test("trusted verdict: command runs", async () => {
  const r = await guard({ extra: pkg("safe-pkg") });
  assert.equal(r.ran, true, r.err);
  assert.equal(r.code, 0);
});

test("flagged verdict: blocked, exit 1", async () => {
  const r = await guard({ extra: pkg("bad-pkg") });
  assert.equal(r.ran, false);
  assert.equal(r.code, 1);
  assert.match(r.err, /BLOCKED/);
});

test("flagged verdict: --allow-unverified does NOT override a flag", async () => {
  const r = await guard({ flags: ["--allow-unverified"], extra: pkg("bad-pkg") });
  assert.equal(r.ran, false);
  assert.equal(r.code, 1);
});

test("flagged verdict: --force still overrides (existing behaviour)", async () => {
  const r = await guard({ flags: ["--force"], extra: pkg("bad-pkg") });
  assert.equal(r.ran, true, r.err);
});

for (const [name, opts] of [
  ["HTTP 500", { extra: pkg("err-pkg") }],
  ["non-JSON reply", { extra: pkg("garbage-pkg") }],
  ["JSON without a verdict", { extra: pkg("noverdict-pkg") }],
  ["timeout", { extra: pkg("slow-pkg"), env: { UNFRAGILE_VERIFY_TIMEOUT_MS: "500" } }],
  ["connection refused", { extra: pkg("safe-pkg"), api: "http://127.0.0.1:1" }],
  ["no install target", { extra: [] }],
  // fail closed (security audit 2026-11-16): a command that installs more than the package it shows has no target
  ["two packages (npm install trusted other)", { extra: ["npm", "install", "safe-pkg", "bad-pkg"] }],
  ["another registry (npx --registry)", { extra: ["npx", "--registry", "https://example.invalid", "-y", "safe-pkg"] }],
  ["an extra package (uvx --with)", { extra: ["uvx", "--with", "bad-pkg", "safe-pkg"] }],
  ["an alias, with no fallback to the npm:-looking word", { extra: ["npm", "install", "npm:safe-pkg", "bad-pkg"] }],
  // argv is spawned without a shell: `;` and `&&` arrive as literal words, so they are extra package words and block
  ["`;` as a literal word", { extra: ["npm", "install", "safe-pkg", ";", "bad-pkg"] }],
  ["`&&` as a literal word", { extra: ["npm", "install", "safe-pkg", "&&", "npm", "install", "bad-pkg"] }],
  ["a registry set by an environment word", { extra: ["npm_config_registry=https://example.invalid", "npm", "install", "safe-pkg"] }],
  ["a registry inherited from the guard's own environment", { extra: pkg("safe-pkg"), env: { npm_config_registry: "https://example.invalid" } }],
  ["npx -c runs a shell string", { extra: ["npx", "-p", "safe-pkg", "-c", "echo hi"] }],
  // fail closed on flag spellings (security audit 2026-12-07): an attached short value or an abbreviated long flag
  // names another index or registry; only flags on an explicit harmless list are skipped
  ["pip -iURL attached index", { extra: ["pip", "install", "-ihttps://example.invalid/simple", "safe-pkg"] }],
  ["pip --extra-index=URL abbreviated", { extra: ["pip", "install", "--extra-index=https://example.invalid/simple", "safe-pkg"] }],
  ["pip -fURL attached links page", { extra: ["pip", "install", "-fhttps://example.invalid/links", "safe-pkg"] }],
  ["pip -rFILE attached requirements", { extra: ["pip", "install", "-rreqs.txt", "safe-pkg"] }],
  ["pip -eURL attached editable", { extra: ["pip", "install", "-egit+https://example.invalid/x", "safe-pkg"] }],
  ["uvx -wPKG attached extra package", { extra: ["uvx", "-wbad-pkg", "safe-pkg"] }],
  ["uvx -iURL attached index", { extra: ["uvx", "-ihttps://example.invalid/simple", "safe-pkg"] }],
  ["pipx -iURL attached index", { extra: ["pipx", "install", "-ihttps://example.invalid/simple", "safe-pkg"] }],
  ["pipx --index=URL abbreviated", { extra: ["pipx", "install", "--index=https://example.invalid/simple", "safe-pkg"] }],
  ["npx --reg=URL abbreviated", { extra: ["npx", "--reg=https://example.invalid", "safe-pkg"] }],
  ["npm install --userconfig FILE", { extra: ["npm", "install", "--userconfig", "./x.npmrc", "safe-pkg"] }],
  ["an unknown flag", { extra: ["npm", "install", "--some-new-flag", "safe-pkg"] }],
  // per-tool lists (CTO review): a value flag of npm is not one in pnpm/bun, so it must not swallow a package word
  ["pnpm add -w (no value in pnpm)", { extra: ["pnpm", "add", "-w", "bad-pkg", "safe-pkg"] }],
  ["pnpm add --workspace (no value in pnpm add)", { extra: ["pnpm", "add", "--workspace", "bad-pkg", "safe-pkg"] }],
  ["bun add -p (--production in bun)", { extra: ["bun", "add", "-p", "safe-pkg", "bad-pkg"] }],
  ["yarn exec runs a shell command", { extra: ["yarn", "exec", "safe-pkg"] }],
  // npm exec reads its own flags after the package too, up to `--` (CTO review of #917)
  ["npm exec PKG --registry=URL after the package", { extra: ["npm", "exec", "safe-pkg", "--registry=https://example.invalid"] }],
  ["npm x PKG --registry URL after the package", { extra: ["npm", "x", "safe-pkg", "--registry", "https://example.invalid"] }],
  ["npm exec --package=PKG tool --package=OTHER", { extra: ["npm", "exec", "--package=safe-pkg", "tool", "--package=bad-pkg"] }],
]) {
  test(`${name}: blocked by default, exit 3`, async () => {
    const r = await guard(opts);
    assert.equal(r.ran, false, r.err);
    assert.equal(r.code, 3);
    assert.match(r.err, /BLOCKED/);
    assert.match(r.err, /--allow-unverified/);
  });
  test(`${name}: runs with --allow-unverified, with a loud warning`, async () => {
    const r = await guard({ ...opts, flags: ["--allow-unverified"] });
    assert.equal(r.ran, true, r.err);
    assert.equal(r.code, 0);
    assert.match(r.err, /WARNING/);
    assert.match(r.err, /UNVERIFIED/);
  });
}

test("harmless flags still pass: pip install --upgrade --user safe-pkg runs", async () => {
  const r = await guard({ extra: ["pip", "install", "--upgrade", "--user", "safe-pkg"] });
  assert.equal(r.ran, true, r.err);
  assert.equal(r.code, 0);
});

test("guard flags after `--` belong to the wrapped command, not the guard", async () => {
  const r = await guard({ extra: [...pkg("err-pkg"), "--allow-unverified"] });
  assert.equal(r.ran, false);
  assert.equal(r.code, 3);
});

test("npm exec: words after `--` belong to the tool", async () => {
  seen.length = 0;
  await guard({ extra: ["npm", "exec", "safe-pkg", "--", "--registry", "https://the-tool-s-own-flag.example"] });
  assert.deepEqual(seen, ["npm:safe-pkg"]);
});

test("package argument is read like the server parser: flag values are not the package", async () => {
  seen.length = 0;
  await guard({ extra: ["npx", "-y", "safe-pkg@1.2.3", "--port", "9", "--registry", "https://the-tool-s-own-flag.example"] });
  assert.deepEqual(seen, ["npm:safe-pkg"]);
});
