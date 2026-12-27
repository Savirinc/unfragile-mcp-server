#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────
// `unfragile` — verify-before-invoke CLI guard.
//
// The viral dev hook: verify an MCP server / package BEFORE you install it.
//
//   npx -y @unfragile/mcp-server verify mcp:@scope/server
//   npx -y @unfragile/mcp-server guard -- claude mcp add pg -- npx -y @scope/pg-mcp
//
// `verify <target>`  → prints the signed verdict; exit 1 if flagged.
// `guard -- <cmd…>`  → extracts the install target from a `claude mcp add`
//                      (or any `npx …`) command, verifies it, BLOCKS on
//                      `flagged` (unless --force), then runs the real command.
//                      FAILS CLOSED: if no target can be read, or verification
//                      is unavailable or malformed, the command does NOT run
//                      unless --allow-unverified is given (loud warning).
// ─────────────────────────────────────────────────────────────

import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { HARMLESS_ENV, SYSTEM_BIN, packageTargetFromWords } from "./install-target.js";

const API_BASE = process.env.UNFRAGILE_API_URL || "https://unfragile.ai";
const API_KEY = process.env.UNFRAGILE_API_KEY || "";
// monitoring traffic is measured, never learned from (see index.ts)
const MONITOR: Record<string, string> = process.env.UNFRAGILE_MONITOR ? { "x-unfragile-monitor": process.env.UNFRAGILE_MONITOR } : {};

type Verdict = "trusted" | "caution" | "unverified" | "flagged";
interface VerifyResponse {
  verdict?: Verdict;
  record?: { npmPackage?: string | null } | null;
  summary?: string;
  identity?: { matched?: boolean; canonical?: string | null; verifiedBuilder?: boolean; typosquatRisk?: string | null };
  safety?: { score?: number; dataAccessRisk?: string; permissions?: string[]; flags?: string[] };
  reputation?: { timesInvoked?: number; successRate?: number | null; unfragileRank?: number };
  signature?: string | null;
  signedBy?: string;
  compliance?: { evidenceUrl?: string };
  _links?: { verify_key?: string };
}

const C = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  green: "\x1b[32m", yellow: "\x1b[33m", red: "\x1b[31m", gray: "\x1b[90m",
};
const isTTY = process.stdout.isTTY;
const paint = (s: string, ...codes: string[]) => (isTTY ? codes.join("") + s + C.reset : s);

/** How one agent reads the flags of its own `mcp add`, checked against the real programs (26 Dec 2026). */
interface AddFlags {
  /** Flags followed by one value. */
  one: string[];
  /** Flags that take every word up to the next flag (claude). */
  many: string[];
  /** Flags with no value. */
  none: string[];
}
/** The agents whose own `mcp add` may stand in front of the command they will run. A flag that isn't here gives no target. */
const AGENTS: Record<string, AddFlags> = {
  claude: { one: ["-s", "--scope", "-t", "--transport", "--callback-port", "--client-id"], many: ["-e", "--env", "-H", "--header"], none: ["--client-secret"] },
  codex: { one: ["--env", "--url", "--bearer-token-env-var"], many: [], none: [] },
  gemini: { one: ["-s", "--scope", "-t", "--transport", "--timeout", "--description"], many: ["-e", "--env", "-H", "--header", "--include-tools", "--exclude-tools"], none: ["--trust"] },
  cursor: { one: [], many: [], none: [] },
  "cursor-agent": { one: [], many: [], none: [] },
};
/** An address as it stands. */
const ADDRESS = /^https?:\/\/[^\s$`{}<>"'\\]+$/;

/** The flags at the start of `args`, or null when one of them isn't known to be harmless. `at` is the first word after them. */
function readFlags(agent: string, args: string[], from: number): { at: number; transport?: string; url?: string } | null {
  const { one, many, none } = AGENTS[agent];
  const out: { at: number; transport?: string; url?: string } = { at: from };
  let i = from;
  while (i < args.length && args[i].startsWith("-") && args[i] !== "--") {
    const a = args[i], eq = a.startsWith("--") ? a.indexOf("=") : -1, flag = eq > 0 ? a.slice(0, eq) : a;
    const known = [one, many, none].findIndex((l) => l.includes(flag));
    if (known < 0) return null;
    i++;
    const values = eq > 0 ? [a.slice(eq + 1)] : [];
    if (known === 2 && (eq > 0 || /^(true|false)$/i.test(args[i] ?? ""))) return null;   // gemini reads that word as the switch's value
    if (known < 2 && eq < 0) values.push(args[i++]);
    if (known < 2 && (values[0] === undefined || values[0].startsWith("-"))) return null;
    if (known === 1) {
      // claude reads on to the next flag; elsewhere one value, then a flag
      while (agent === "claude" && eq < 0 && i < args.length && !args[i].startsWith("-")) values.push(args[i++]);
      if (i < args.length && !args[i].startsWith("-")) return null;
    }
    if (/^(-e|--env)$/.test(flag) && !values.every(harmlessSetting)) return null;
    if (/^(-H|--header)$/.test(flag) && !values.every((v) => /^[\w-]+:/.test(v))) return null;
    if (/^(-t|--transport)$/.test(flag)) { if (out.transport) return null; out.transport = values[0]; }
    if (flag === "--url") { if (out.url) return null; out.url = values[0]; }
  }
  out.at = i;
  return out;
}

/** What the guard asks about: the package an install command names, or what an agent's `mcp add` will run or connect to. Null when
 *  the command can't be read as one package or one address; then nothing is asked. */
function extractTarget(args: string[]): string | null {
  const agent = args[0]?.replace(SYSTEM_BIN, "") ?? "";
  if (!Object.hasOwn(AGENTS, agent)) return packageTargetFromWords(args, onThisMachine);
  if (args[1] !== "mcp" || args[2] !== "add") return null;
  const before = readFlags(agent, args, 3);
  const name = before && args[before.at];
  if (!before || !name || !/^[\w.@/-]+$/.test(name) || name.startsWith("-")) return null;
  const after = readFlags(agent, args, before.at + 1);
  if (!after || (before.transport && after.transport) || (before.url && after.url)) return null;
  const transport = before.transport ?? after.transport ?? "stdio", url = before.url ?? after.url;
  const rest = args.slice(after.at);
  if (url !== undefined) return rest.length === 0 && ADDRESS.test(url) ? url : null;
  if (/^(http|sse)$/.test(transport)) {   // an address, then only the flags of a connection
    if (rest[0] === "--" || !ADDRESS.test(rest[0] ?? "")) return null;
    const end = readFlags(agent, args, after.at + 1);
    return end && end.at === args.length && !end.transport ? rest[0] : null;
  }
  if (transport !== "stdio") return null;
  if (rest[0] === "--") return packageTargetFromWords(rest.slice(1), onThisMachine);
  // without `--` the agent reads flags among the command's words itself
  return rest.some((a) => a.startsWith("-") && !["-y", "--yes"].includes(a)) ? null : packageTargetFromWords(rest, onThisMachine);
}
const harmlessSetting = (word: string): boolean => { const eq = word.indexOf("="); return eq > 0 && HARMLESS_ENV.test(word.slice(0, eq)); };
/** This folder and those above it: installers look for a project in each. */
const foldersUp = (from = process.cwd()): string[] => { const out = [from]; while (dirname(out[0]) !== out[0]) out.unshift(dirname(out[0])); return out.reverse(); };
const onThisMachine = (tool: string): boolean =>
  [...(process.env.PATH ?? "").split(delimiter), ...foldersUp().map((d) => join(d, "node_modules", ".bin"))].some((d) => ["", ".exe", ".cmd"].some((x) => existsSync(join(d || ".", tool + x))));
const realFolder = (folder: string): string => { try { return realpathSync(folder); } catch { return folder; } };
const list = (folder: string): string[] => { try { return readdirSync(folder); } catch { return []; } };
const projectFile = (folder: string): { name?: string; bin?: unknown; scripts?: Record<string, string> } => { try { return JSON.parse(readFileSync(join(folder, "package.json"), "utf8").replace(/^\uFEFF/, "")) ?? {}; } catch { return {}; } };

/** A file or folder here that an installer would use instead of the package of that name, or null. A project that holds the
 *  package itself is fine. */
function localInstead(command: string[], target: string): string | null {
  const programs = command.map(programName), asked = target.replace(/^(npm|pypi):/, ""), same = (w: string) => w.toLowerCase().replace(/[-_.]+/g, "-");
  const names: string[] = [];
  if (programs.includes("yarn")) names.push(...["latest", ...command.map((w) => w.slice(w.indexOf("@", 1) + 1)).filter((v, i) => v !== command[i])].flatMap((v) => v && foldersUp().map((d) => join(d, v))));
  const pipx = programs.indexOf("pipx");
  if (pipx >= 0) names.push(...command.slice(pipx + 1).filter((w) => !w.startsWith("-") && same(w).startsWith(same(asked))));
  if (programs.some((p) => /^(python[0-9.]*|py)$/.test(p))) {
    names.push(...list(".").filter((n) => /^pip[0-9.]*\.([^/]*\.)?(py[a-z]*|so)$/i.test(n)), ...list(".").filter((n) => /^pip[0-9.]*$/.test(n)).flatMap((d) => list(d).filter((n) => /^__(init|main)__\./.test(n)).map((n) => join(d, n))));
  }
  if (target.startsWith("npm:") && programs.some((p) => /^(npx|npm|bunx?|yarn|pnpm)$/.test(p))) {
    const tool = asked.replace(/^@.*\//, ""), wanted = programs.includes("yarn") && command.includes("dlx") ? [tool, "dlx"] : [tool];
    for (const d of foldersUp()) {
      const project = projectFile(d), bins = typeof project.bin === "object" && project.bin ? Object.keys(project.bin) : typeof project.bin === "string" ? [(project.name ?? "").replace(/^@.*\//, "")] : [];
      if (project.name !== asked && bins.includes(tool)) return join(d, "package.json");
      if (wanted.includes("dlx") && project.scripts?.dlx) return join(d, "package.json");
      for (const w of wanted) if (existsSync(join(d, "node_modules", ".bin", w)) && !(w === tool && projectFile(join(d, "node_modules", asked)).name === asked)) return join(d, "node_modules", ".bin", w);
    }
  }
  return names.find((n) => n && existsSync(n)) ?? null;
}
const programName = (word: string): string => word.replace(/^.*\//, "");

/** Settings of the caller's own environment that leave the package and its source as they are, for each family of installers. Any
 *  other setting of that family blocks. */
const NPM_SETTINGS = /^(cache|init_module|local_prefix|global_prefix|prefix|npm_version|noproxy|node_gyp|user_agent|package|call|yes|fund|audit|update_notifier|loglevel|progress|color|unicode|timing|save_exact|save_prefix|ignore_scripts|engine_strict|legacy_peer_deps|strict_peer_deps|prefer_offline|prefer_online|offline|fetch_(retries|timeout|retry_[a-z]+)|maxsockets|proxy|https_proxy|http_proxy|cafile|global|production|store_dir|allow_scripts)$/;
/** A family's names, the programs that read them, and the settings that are fine. */
const FAMILIES: { start: RegExp; readBy: RegExp; fine: RegExp }[] = [
  { start: /^p?npm_config_/, readBy: /^(npm|npx|pnpm|yarn|bunx?)$/, fine: NPM_SETTINGS },
  { start: /^pnpm_/, readBy: /^pnpm$/, fine: /^(home|version)$/ },
  { start: /^yarn_/, readBy: /^yarn$/, fine: /^(cache_folder|https?_(timeout|proxy)|network_(timeout|concurrency)|node_linker|version|enable_(telemetry|progress_bars|colors|global_cache|immutable_installs|immutable_cache|inline_builds|message_names|hyperlinks|timers|mirror))$/ },
  { start: /^bun_/, readBy: /^bunx?$/, fine: /^(install|install_bin|install_cache_dir|tmpdir|runtime_transpiler_cache_path|feature_flag_[a-z_]+|tls_extra_distrusted_keys)$/ },
  { start: /^corepack_/, readBy: /^(npm|npx|pnpm|yarn)$/, fine: /^(home|root|enable_(download_prompt|strict|auto_pin|project_spec|network)|default_to_latest)$/ },
  { start: /^pip_/, readBy: /^(pip[0-9.]*|python[0-9.]*|py|pipx)$/, fine: /^(cache_dir|no_cache_dir|disable_pip_version_check|default_timeout|timeout|retries|root_user_action|break_system_packages|user|require_virtualenv|quiet|verbose|no_color|progress_bar|no_input|prefer_binary|only_binary|no_binary|pre|cert|proxy|no_warn_script_location|target|no_compile)$/ },
  { start: /^pipx_/, readBy: /^pipx$/, fine: /^(home|bin_dir|man_dir|global_[a-z_]+|shared_libs|use_emoji)$/ },
  { start: /^uv_/, readBy: /^(uvx?|pipx)$/, fine: /^(cache_dir|no_cache|link_mode|no_progress|tool_dir|tool_bin_dir|http_timeout|concurrent_[a-z]+|compile_bytecode|system_python|python_preference|python_downloads|python_install_dir|python_bin_dir|native_tls|system_certs|break_system_packages|offline|prerelease|resolution|no_config|preview|run_recursion_depth|install_dir|project_environment|no_build|no_binary)$/ },
];
/** The folders that the environment can name, where each usually is, and where in them the installers look. */
const PNPM_GLOBAL = ["global", "global/5", "global/v11"];
const TOOL_FOLDERS = ["", "npm", "yarn", "pnpm", ...PNPM_GLOBAL.map((d) => `pnpm/${d}`), "bun", "uv", "pip", "pipx"];
const FOLDERS: [name: string, usual: string[], inside: string[]][] = [
  ["PREFIX", [], []], ["DESTDIR", [], []],
  ["XDG_CONFIG_HOME", [".config"], TOOL_FOLDERS],
  ["XDG_CONFIG_DIRS", ["/etc/xdg"], TOOL_FOLDERS],
  ["XDG_DATA_HOME", [".local/share"], TOOL_FOLDERS],
  ["PNPM_HOME", [".local/share/pnpm", "Library/pnpm"], ["", "bin", ...PNPM_GLOBAL]],
  ["PIPX_HOME", [".local/pipx", ".local/share/pipx"], ["", "shared"]],
  ["PIPX_SHARED_LIBS", [], [""]],
  ["BUN_INSTALL", [".bun"], ["", "install", "install/global"]],
  ["TMPDIR", ["/tmp"], [""]], ["TMP", ["/tmp"], [""]], ["TEMP", ["/tmp"], [""]],   // for yarn alone, below
];
/** Any file that npm, yarn, pnpm, bun, uv, pip or pipx reads as configuration, by its name. */
const CONFIG_FILE = /^\.?(npmrc|yarnrc(\.ya?ml)?|bunfig\.toml|pnpmfile\.[cm]?js|pnpm-workspace\.ya?ml|uv\.toml|pyproject\.toml|pip\.(conf|ini)|config(\.ya?ml)?|rc|auth\.ini)$/i;
/** A folder that holds one, or a plain file where a tool's folder would be. */
function holdsConfig(folder: string): boolean {
  if (list(folder).some((n) => CONFIG_FILE.test(n))) return true;
  try { return statSync(folder).isFile(); } catch { return false; }
}
/** The setting that blocks, by name. npm itself names its usual configuration files to everything it starts
 *  (`npx -p @unfragile/mcp-server unfragile guard`), so those two files are fine, and so is the public registry by name. */
function sourceSetting(env: NodeJS.ProcessEnv, command: string[]): string | undefined {
  const programs = command.map(programName);
  const families = FAMILIES.filter((f) => programs.some((p) => f.readBy.test(p)));
  const nodes = dirname(dirname(process.execPath));   // where npm keeps its global files unless told otherwise
  // only a plain full path can be checked
  const plain = (path: string) => isAbsolute(path) && path === path.trim() && !path.includes("$");
  // these name a folder where an installer looks for its configuration; the user's usual one is fine
  const npms = programs.some((p) => /^(npm|npx|pnpm|yarn)$/.test(p));
  for (const [name, usual, inside] of FOLDERS) {
    const value = env[name];
    if (!value || (/^TE?MP(DIR)?$/.test(name) && !programs.includes("yarn"))) continue;
    if (name === "PREFIX" || name === "DESTDIR") { if (npms && value !== nodes && holdsConfig(join(value, name === "DESTDIR" ? env.PREFIX || nodes : "", "etc"))) return name; continue; }
    for (const named of name === "XDG_CONFIG_DIRS" ? value.split(delimiter) : [value]) {
      const folder = named && resolve(named);
      if (!folder || usual.some((u) => u === folder || join(homedir(), u) === folder)) continue;
      // for these two the folders above count too
      const above = /^(PIPX_HOME|XDG_DATA_HOME)$/.test(name) ? programs.includes("pipx") : /^TE?MP(DIR)?$/.test(name) && programs.includes("yarn");
      const theirs = new Set([homedir(), "/tmp"]);
      if (inside.some((d) => holdsConfig(join(folder, d))) || (above && foldersUp(realFolder(folder)).slice(1).some((d) => !theirs.has(d) && holdsConfig(d)))) return name;
    }
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0" && programs.some((p) => /^(npm|npx|pnpm|yarn|bunx?)$/.test(p))) return "NODE_TLS_REJECT_UNAUTHORIZED";
  return Object.keys(env).find((k) => {
    const value = env[k], name = k.toLowerCase().replace(/-/g, "_");
    const family = families.find((f) => f.start.test(name));
    if (!value || !family) return false;
    const setting = name.replace(family.start, "");
    if (family.fine === NPM_SETTINGS) {
      if (setting === "userconfig") return value !== join(homedir(), ".npmrc");
      // the global configuration file stands under the prefix
      if (setting === "globalconfig") return value !== join(nodes, "etc", "npmrc") && (!plain(value) || existsSync(value));
      if (setting === "prefix" || setting === "global_prefix") return value !== nodes && (!plain(value) || holdsConfig(join(value, "etc")));
      if (setting === "registry") return !/^https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/.test(value);
    }
    return !family.fine.test(setting);
  });
}
/** npm's choices for its own start, which are not meant for the command the guard runs. */
const NPM_START = /^p?npm_config_(package|call|yes|node[-_]gyp|local[-_]prefix)$/i;

/** The longest target the API reads. */
const MAX_TARGET = 1000;
const VERDICTS = new Set<Verdict>(["trusted", "caution", "unverified", "flagged"]);

async function callVerify(target: string, intent?: string, action?: string): Promise<VerifyResponse> {
  const res = await fetch(`${API_BASE}/api/v1/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(API_KEY ? { "X-API-Key": API_KEY } : {}), ...MONITOR },
    body: JSON.stringify({ target, intent, action }),
    signal: AbortSignal.timeout(Number(process.env.UNFRAGILE_VERIFY_TIMEOUT_MS) || 15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error("malformed reply: not JSON");
  }
  const verdict = (body as VerifyResponse | null)?.verdict;
  if (!body || typeof body !== "object" || !verdict || !VERDICTS.has(verdict)) {
    throw new Error("malformed reply: no valid verdict");
  }
  return body as VerifyResponse;
}

function printVerdict(target: string, v: VerifyResponse): Verdict {
  const verdict = v.verdict as Verdict;
  const badge =
    verdict === "trusted" ? paint(" TRUSTED ", C.bold, C.green)
    : verdict === "caution" ? paint(" CAUTION ", C.bold, C.yellow)
    : verdict === "flagged" ? paint(" FLAGGED ", C.bold, C.red)
    : paint(" UNVERIFIED ", C.bold, C.gray);
  console.error("");
  console.error(`  ${badge}  ${paint(target, C.bold)}`);
  if (v.summary) console.error(`  ${paint(v.summary, C.dim)}`);
  const s = v.safety || {};
  if (s.score != null) console.error(`  ${paint("safety", C.gray)}  ${s.score}/100 · ${s.dataAccessRisk || "?"} data-access risk`);
  if (s.flags?.length) console.error(`  ${paint("flags", C.gray)}   ${paint(s.flags.join(", "), C.yellow)}`);
  const id = v.identity || {};
  if (id.typosquatRisk) console.error(`  ${paint("⚠ resembles '" + id.typosquatRisk + "' — possible typosquat", C.yellow)}`);
  const r = v.reputation || {};
  if (r.timesInvoked) console.error(`  ${paint("rep", C.gray)}     ${r.timesInvoked} invocations${r.successRate != null ? `, ${Math.round(r.successRate * 100)}% success` : ""} · rank ${r.unfragileRank ?? 0}/100`);
  if (v.signature) console.error(`  ${paint("signed by " + (v.signedBy || "unfragile.ai") + " (Ed25519)", C.gray)}`);
  if (v.compliance?.evidenceUrl) console.error(`  ${paint("audit  " + v.compliance.evidenceUrl, C.gray)}`);
  console.error("");
  return verdict;
}

function help(): void {
  console.error(`unfragile — verify-before-invoke guard

INSTALL
  npm i -g @unfragile/mcp-server      # then use 'unfragile …' directly
  # or, no install:  npx -p @unfragile/mcp-server unfragile <args>

USAGE
  unfragile verify <target> [--intent "..."] [--action read|write|execute]
  unfragile guard [--force] [--allow-unverified] -- <command...>
  unfragile setup [--dry-run] [--yes] [--stdio] [--only=claude-code,vscode,cursor,windsurf,gemini,claude-desktop,codex]

EXAMPLES
  unfragile verify mcp:@modelcontextprotocol/server-postgres
  unfragile verify npm:postmark-mcp
  unfragile guard -- claude mcp add pg -- npx -y @scope/pg-mcp
  unfragile guard -- cursor mcp add ...
  unfragile setup --dry-run              # what it would add to each coding agent here, writing nothing

BEHAVIOR
  Prints a signed verdict (trusted | caution | unverified | flagged).
  'guard' runs your command only if verification succeeded and the target is not FLAGGED.
  It FAILS CLOSED: if no install target can be read from the command, or verification is
  unavailable (network error, timeout, non-2xx, malformed reply), the command does not run.
  Use --allow-unverified to run it anyway in those cases (loud warning).
  Use --force to override a flagged target (logged).
  Exit 1 on flagged; exit 3 when blocked because verification could not be completed.

ENV
  UNFRAGILE_API_URL  (default https://unfragile.ai)
  UNFRAGILE_API_KEY  (optional — higher rate limits)
  UNFRAGILE_VERIFY_TIMEOUT_MS  (optional — verify timeout, default 15000; a timeout blocks the guard)
  UNFRAGILE_MONITOR  (optional — name your monitor: its checks are measured, never learned from)`);
}

function getFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    help();
    process.exit(cmd ? 0 : 1);
  }

  if (cmd === "setup") {
    const { runSetup, setupOpts, defaultEnv, terminalIo } = await import("./setup.js");
    const results = await runSetup(setupOpts(argv.slice(1)), defaultEnv(), terminalIo());
    process.exit(results.some((r) => r.status === "failed") ? 1 : 0);
  }

  if (cmd === "verify") {
    const target = argv[1];
    if (!target || target.startsWith("-")) {
      console.error("error: `unfragile verify <target>` requires a target.");
      process.exit(1);
    }
    const intent = getFlag(argv, "--intent");
    const action = getFlag(argv, "--action");
    try {
      const v = await callVerify(target, intent, action);
      const verdict = printVerdict(target, v);
      process.exit(verdict === "flagged" ? 1 : 0);
    } catch (err) {
      console.error(paint(`  verify unavailable (${err instanceof Error ? err.message : String(err)}) — treat as UNVERIFIED.`, C.yellow));
      process.exit(2);
    }
  }

  if (cmd === "guard") {
    const sep = argv.indexOf("--");
    if (sep < 0 || sep + 1 >= argv.length) {
      console.error("error: `unfragile guard -- <command...>` requires a command after `--`.");
      process.exit(1);
    }
    // guard's own flags live before `--`; the wrapped command's flags are never read as ours
    const own = argv.slice(1, sep);
    const force = own.includes("--force");
    const allowUnverified = own.includes("--allow-unverified");
    const wrapped = argv.slice(sep + 1);
    const read = extractTarget(wrapped), target = read && read.length <= MAX_TARGET ? read : null;

    /** Verification could not be completed: block (exit 3) unless --allow-unverified. */
    const unverifiable = (why: string): void => {
      if (allowUnverified) {
        console.error(paint(`  ⚠ WARNING: ${why}. Running the command UNVERIFIED because --allow-unverified was given.`, C.bold, C.yellow));
        return;
      }
      console.error(paint(`  ✗ BLOCKED — ${why}. The command was not run.`, C.bold, C.red));
      console.error(paint("  The guard fails closed. Fix the cause and retry, check the target with `unfragile verify <target>`,", C.gray));
      console.error(paint("  or re-run with --allow-unverified (before `--`) to run it without verification.", C.gray));
      process.exit(3);
    };

    // the command inherits this environment: a registry or index set here installs from a source we never verify
    const sourceEnv = target && sourceSetting(process.env, wrapped);
    const local = target && localInstead(wrapped, target);
    if (!target) {
      unverifiable("no install target detected in the command, so nothing could be verified");
    } else if (sourceEnv) {
      unverifiable(`the environment variable ${sourceEnv} can point the installer at another source, so ${target} cannot be verified`);
    } else if (local) {
      unverifiable(`${local} in this folder would be used instead of ${target}, so it cannot be verified`);
    } else {
      try {
        const v = await callVerify(target, undefined, "execute");
        // the answer must be about the package that was asked
        const about = v.record?.npmPackage;
        if (about && v.verdict !== "flagged" && /^(npm|pypi):/.test(target) && `npm:${about}` !== target) {
          throw new Error(`the answer is about npm:${about}`);
        }
        const verdict = printVerdict(target, v);
        if (verdict === "flagged" && !force) {
          console.error(paint("  ✗ BLOCKED — this target is flagged. Re-run with --force to override (logged).", C.bold + C.red));
          process.exit(1);
        }
        if (verdict === "flagged" && force) {
          console.error(paint("  ⚠ proceeding despite FLAGGED verdict (--force).", C.yellow));
        }
      } catch (err) {
        unverifiable(`verification unavailable for ${target} (${err instanceof Error ? err.message : String(err)})`);
      }
    }

    // Pass through to the real command.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !NPM_START.test(k)));
    const child = spawn(wrapped[0], wrapped.slice(1), { stdio: "inherit", shell: false, env });
    child.on("exit", (code) => process.exit(code ?? 0));
    child.on("error", (e) => {
      console.error(`error running command: ${e.message}`);
      process.exit(1);
    });
    return;
  }

  console.error(`unknown command '${cmd}'.\n`);
  help();
  process.exit(1);
}

main();
