#!/usr/bin/env node

// ─────────────────────────────────────────────────────────────
// Unfragile MCP Server — v0.8: the verified universe, one answer.
//
// Every tool serves from the same verified corpus that powers
// unfragile.ai: crawled weekly, machine-verified with honest tiers,
// Ed25519-signed. An honest "no confident answer" instead of a guess.
//
// Tools:
//   unfragile_answer   — HEADLINE: intent → ONE verified answer with
//                        evidence + install snippet, or an honest no
//   unfragile_search   — ranked list from the verified corpus
//   unfragile_verify   — verify-before-invoke: conservative verdict +
//                        signed passport. A flagged verdict means it failed our checks.
//   unfragile_resolve  — agent-runtime resolution: answer + verdict +
//                        passport + snippet in one call
//   unfragile_passport — raw Ed25519-signed trust passport JSON
//   unfragile_stats    — live corpus census (honest tiers) in JSON
// ─────────────────────────────────────────────────────────────

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_BASE = process.env.UNFRAGILE_API_URL || "https://unfragile.ai";
const VERSION = "0.14.0";
// Monitoring and test traffic (UNFRAGILE_MONITOR=<your monitor's name>) is measured by Unfragile but never learned
// from: it is left out of the search log the ranking is trained on. UNFRAGILE_HEADERS adds any headers as JSON.
// UNFRAGILE_API_KEY goes in the header the API reads, so a caller past the free daily limit can go on with a key.
const EXTRA: Record<string, string> = {
  ...(process.env.UNFRAGILE_API_KEY ? { Authorization: `Bearer ${process.env.UNFRAGILE_API_KEY}` } : {}),
  ...(() => { try { return JSON.parse(process.env.UNFRAGILE_HEADERS || "{}"); } catch { return {}; } })(),
  ...(process.env.UNFRAGILE_MONITOR ? { "x-unfragile-monitor": process.env.UNFRAGILE_MONITOR } : {}),
};

const PUBLIC_KEY = `${API_BASE}/api/v1/trust-passport-public-key`;

function log(tool: string, query: string) {
  console.error(`[unfragile] ${tool}: ${query}`);
}

/** One API call. A refusal carries the API's own words, and its next step when it names one (how to go on past the free
 *  limit); a call that never arrived says so instead of Node's bare "fetch failed". */
async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers: { ...init.headers, "User-Agent": "@unfragile/mcp-server", ...EXTRA } });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new Error(`could not reach ${API_BASE}${cause ? ` (${cause})` : ""}: check the network connection or proxy, then try again`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error([body?.error ?? `HTTP ${res.status}`, body?.next_step].filter(Boolean).join(". "));
  return body;
}

const get = (path: string) => call(path);

const post = (path: string, payload: unknown) => call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });

function text(s: string) {
  return { content: [{ type: "text" as const, text: s }] };
}

function fmtRecord(r: any): string {
  if (!r) return "(no record)";
  const lines = [
    `**${r.name}** (${r.envelope})`,
    `  tier: ${r.verification?.status} · score ${r.verification?.score}/100 · ${r.verification?.signedPassport ? "signed passport ✓" : "unsigned"}`,
  ];
  if (r.official) lines.push(`  official record of publisher "${r.publisher}"`);
  if (r.adoption?.downloadsMonthly) lines.push(`  adoption: ${r.adoption.downloadsMonthly} monthly downloads`);
  else if (r.adoption?.stars) lines.push(`  adoption: ${r.adoption.stars} GitHub stars`);
  if (r.install) lines.push(`  install: ${r.install}`);
  if (r.url) lines.push(`  evidence page: ${r.url}`);
  if (r.repoUrl) lines.push(`  source: ${r.repoUrl}`);
  return lines.join("\n");
}

const server = new McpServer({
  name: "unfragile",
  version: VERSION,
});

server.tool(
  "unfragile_answer",
  "Returns one checked product for a need, with its Ed25519-signed passport, a paste-ready install line and the alternatives, or says that nothing qualifies. The index is rebuilt weekly; the same question gives the same answer for 24 hours.",
  { query: z.string().describe("What you need, e.g. 'query postgres' or 'stripe payments'") },
  async ({ query }) => {
    log("answer", query);
    const d = await get(`/api/answer?q=${encodeURIComponent(query)}`);
    if (!d.answer) {
      return text(
        `No confident answer for "${query}" — the verified corpus (${d.corpus?.size ?? "?"} records) has nothing that covers this well enough to recommend. ${d.noConfidentAnswer?.reason ?? ""}\nDo NOT treat this as an endorsement of anything; consider rephrasing with the task or vendor name.`,
      );
    }
    const a = d.answer;
    const alts = (d.alternatives ?? [])
      .map(
        (x: any) =>
          `  - ${x.name} (${x.score}/100${x.status && !String(x.status).includes("verified") ? ", not yet verified" : ""})${x.url ? ` ${x.url}` : ""}`,
      )
      .join("\n");
    return text(
      [
        `THE ANSWER for "${query}":`,
        ``,
        `**${a.name}**`,
        `${a.why}`,
        `  evidence: ${a.evidence.tested} · score ${a.evidence.score}/100 · ${a.evidence.signed ? "signed passport ✓" : "unsigned"}${a.evidence.fresh ? ` · ${a.evidence.fresh}` : ""}${a.evidence.adoption ? ` · ${a.evidence.adoption}` : ""}`,
        a.install ? `  install: ${a.install}` : "",
        a.url ? `  evidence page: ${a.url}` : "",
        alts ? `\nAlso close:\n${alts}` : "",
        ``,
        `Chosen by Unfragile search from ${d.corpus?.size ?? "?"} records: language models read the question and help order the matches; the label comes from our checks. https://unfragile.ai/how#ranking`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  },
);

server.tool(
  "unfragile_search",
  "Returns ranked records from our index, each with its evidence: tier, score, signed passport, adoption and install line.",
  {
    query: z.string().describe("Search query"),
    limit: z.number().min(1).max(20).optional().describe("Max results (default 5)"),
  },
  async ({ query, limit }) => {
    log("search", query);
    const d = await get(`/api/v1/search?q=${encodeURIComponent(query)}&limit=${limit ?? 5}`);
    if (!d.results?.length) return text(`No results for "${query}" in the verified corpus.`);
    return text(
      `Results for "${query}" (${d.corpus?.size ?? "?"}-record verified corpus):\n\n` +
        d.results.map((r: any, i: number) => `${i + 1}. ${fmtRecord(r)}`).join("\n\n"),
    );
  },
);

server.tool(
  "unfragile_find",
  "Finds the product, and the specific tool action, that does a task, across the MCP servers, APIs, CLIs, SDKs, models, robots and devices in our index. Each result carries the label from our checks (verified and signed · official · checked: not enough evidence yet · found in code, not yet checked · demo or tutorial · failed its last check). answer: true adds a written, cited answer.",
  {
    task: z.string().describe("What you need done, in plain words"),
    limit: z.number().min(1).max(20).optional().describe("Max results (default 5)"),
    answer: z.boolean().optional().describe("Also return a written answer: the products that do it, each cited to its maker's own pages (default false)"),
    search: z.string().max(160).optional().describe("Optional: your own 3–10 word search phrase. Skips our understanding step, so it is faster"),
    kind: z.enum(["product", "action", "model"]).optional().describe("With search: 'product' (which product does X), 'action' (the one operation to call) or 'model' (which AI model)"),
    intent: z.enum(["product", "action", "model"]).optional().describe("Deprecated: the old name of `kind` (kept so 0.10 callers work)"),
    named: z.array(z.string()).max(5).optional().describe("With search: products the task names (e.g. ['stripe']), so they lead"),
  },
  async ({ task, limit, answer, search, kind, intent, named }) => {
    log("find", task);
    const k = kind ?? intent;
    const extra = search ? `&search=${encodeURIComponent(search)}${k ? `&intent=${k}` : ""}${named?.length ? `&named=${encodeURIComponent(named.join(","))}` : ""}` : "";
    const d = await get(`/api/v1/find?q=${encodeURIComponent(task)}&k=${limit ?? 5}${answer ? "&answer=1" : ""}${extra}`);
    if (!d.results?.length) return text(`Nothing found for "${task}".`);
    // one line per PRODUCT (the answer unit): its official doors first, then the best action and its label
    // body shape 2 (24 Nov 2026): a carded row's doors, actions, links and install live on its card (same result_id)
    const cards = new Map(((d.answer?.products ?? []) as any[]).filter((c) => c.result_id).map((c) => [c.result_id, c]));
    const lines = d.results.map((row: any, i: number) => {
      const c: any = cards.get(row.id);
      const r = c ? { ...row, doors: row.doors ?? c.doors, actions: row.actions ?? c.actions, links: row.links ?? c.links, source: row.source ?? (c.install?.command ? { install: c.install.command } : undefined), description: row.description ?? c.what } : row;
      const doors = (r.doors ?? []).filter((x: any) => x.official).slice(0, 3).map((x: any) => `${x.kind}: ${x.name}${x.link ? ` (${x.link})` : ""}`);
      const act = r.actions?.[0];
      return `${i + 1}. ${r.product ?? r.name}${r.vendor ? ` — ${r.vendor}` : ""}${r.named ? " (named)" : ""}` +
        (act ? `\n   action: ${act.action} [${r.label}]${act.description ? ` — ${act.description}` : ""}` : `\n   [${r.label}] ${r.description ?? ""}`) +
        (doors.length ? `\n   official doors: ${doors.join(" · ")}` : "") +
        (r.links?.docs ? `\n   docs: ${r.links.docs}` : r.website ? `\n   website: ${r.website}` : "") +
        (r.source?.install ? `\n   install: ${r.source.install}` : "") +
        `\n   passport: ${r.url ?? "none yet (not verified)"}`;
    });
    const a = d.answer;
    const head = a
      ? a.error
        ? `ANSWER: unavailable (${a.error})\n\n`
        : `ANSWER${d.searched_as ? ` (read as: ${d.searched_as})` : ""}: ${a.summary}\n` +
          (a.products ?? []).map((p: any, i: number) => `  ${i + 1}. ${p.name}${p.vendor ? ` — ${p.vendor}` : ""}: ${p.what}${p.retired ? " (retired)" : ""}`).join("\n") +
          (!(a.products ?? []).length ? `ABSTAINED: no confident answer — none of our checked products does this. Do not invoke a guess.\n` : "") +
          ((a.suggested ?? []).length ? (a.suggested as any[]).map((s: any) => `  · ${s.name} — ${s.maker} <${s.url}> (found, not yet checked by us)`).join("\n") + "\n" : "") +
          (a.question ? `\nQuestion back: ${a.question}` : "") +
          ((a.sources ?? []).length ? `\nSources: ${(a.sources as any[]).map((s: any) => `[${s.n}] ${s.url}`).join(" ")}` : "") + "\n\n"
      : "";
    return text(`${head}Products for "${task}" (${d.method ?? "ranked"}):\n\n${lines.join("\n\n")}\n\nLabels are the instruments' verdict and are never changed by ranking.`);
  },
);

server.tool(
  "unfragile_verify",
  "Returns our verdict on a tool, MCP server or package (trusted · caution · unverified · flagged) and the reason, with its Ed25519-signed passport, checkable offline against https://unfragile.ai/api/v1/trust-passport-public-key. A flagged verdict means it failed our checks.",
  { target: z.string().describe("Target identity, e.g. 'npm:@stripe/mcp', a package name, or a record id") },
  async ({ target }) => {
    log("verify", target);
    const d = await post(`/api/v1/verify`, { target });
    return text(
      [
        `VERDICT for ${target}: **${String(d.verdict).toUpperCase()}**`,
        `  ${d.reason}`,
        d.record ? `\n${fmtRecord(d.record)}` : `\n(not found in the verified corpus — unknown ≠ safe)`,
        // 0.10.3: the signed passport itself, so an agent can check the signature from this response (OpenAI's eval, 1 Nov)
        d.passport ? `\nSigned passport: attached (verify offline against ${PUBLIC_KEY}):\n${JSON.stringify(d.passport)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  },
);

server.tool(
  "unfragile_resolve",
  "Returns one checked record for a task, with its verdict, its Ed25519-signed passport and a paste-ready install line, or says that nothing qualifies.",
  { intent: z.string().describe("The task, e.g. 'send a slack message from an agent'") },
  async ({ intent }) => {
    log("resolve", intent);
    const d = await post(`/api/v1/resolve`, { intent });
    if (!d.resolved) {
      const n = d.noConfidentAnswer ?? {};
      return text(
        [
          `ABSTAINED: no confident resolution for "${intent}" — ${n.reason ?? "nothing qualifies"}. Do not invoke a guess.`,
          n.summary ? `  ${n.summary}` : "",
          n.question ? `  Question back: ${n.question}` : "",
          (d.suggested ?? []).length ? `  Not yet checked by us (never invoke unattended): ${(d.suggested as any[]).map((s) => `${s.name} <${s.url}>`).join(" · ")}` : "",
        ].filter(Boolean).join("\n"),
      );
    }
    const r = d.resolved;
    return text(
      [
        // the first line's shape is a contract parsers rely on: RESOLVED "<intent>" → **<record>** (verdict: <v>)
        `RESOLVED "${intent}" → **${r.name}** (verdict: ${r.verdict})`,
        r.product ? `  product: ${r.product}${r.vendor ? ` (${r.vendor})` : ""} · door: ${r.door ?? (r.official ? "the maker's own" : "community")}` : "",
        r.why ? `  ${r.why}` : "",
        r.documented?.operation ? `  operation (from the maker's docs, not yet checked by us): ${r.documented.operation}` : "",
        fmtRecord(r),
        r.passport ? `  signed passport: attached (verify offline against ${PUBLIC_KEY}):\n${JSON.stringify(r.passport)}` : `  signed passport: none`,
        (d.alternatives ?? []).length
          ? `\nAlternatives: ${(d.alternatives as any[]).map((x) => x.name).join(" · ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  },
);

server.tool(
  "unfragile_passport",
  "Fetch the raw Ed25519-signed trust passport JSON for a record (by record page slug, record id, or npm package). For programmatic policy checks; verify offline against the published public key.",
  { slug: z.string().describe("Record page slug, record id (npm:…), or package name") },
  async ({ slug }) => {
    log("passport", slug);
    try {
      const d = await get(`/api/v1/passport/${encodeURIComponent(slug)}`);
      return text(JSON.stringify(d.passport ?? d, null, 2));
    } catch (e) {
      // always JSON, so programmatic callers can parse a miss too (0.10.3)
      return text(JSON.stringify({ error: "passport not found", slug, detail: (e as Error).message, verified: false }, null, 2));
    }
  },
);

server.tool(
  "unfragile_stats",
  "Live census of the verified corpus with honest tiers: listed, machine-verified, signed passports, official records, by envelope.",
  {},
  async () => {
    log("stats", "-");
    const d = await get(`/api/v1/stats`);
    // 0.11: the server says which version answered (the 0.10.3 audit could not tell from any output)
    return text(JSON.stringify({ ...(d.corpus ?? d), server: { name: "@unfragile/mcp-server", version: VERSION, api: API_BASE } }, null, 2));
  },
);

// ─── Start ───────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[unfragile] MCP server v${VERSION} — search for humans, agents and robots`);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
