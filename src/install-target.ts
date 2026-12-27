// Which package an install command names. The same reader as the verify API's own (packageTargetFromCommand), on words that are
// already split; a test in the site's repository holds the two together.

const NPM_NAME = /^(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$/;
const isValidNpmName = (n: string) => n.length > 0 && n.length <= 214 && NPM_NAME.test(n);
const normPypi = (n: string) => n.toLowerCase().replace(/[-_.]+/g, "-");

// Flags each tool is known to take, from its own docs. A flag is read only when it is spelled exactly as on these lists; with any
// other the answer is null.
const NPM_BOOL_FLAGS = new Set(["-y", "--yes", "-g", "--global", "-D", "--save-dev", "-S", "--save", "-P", "--save-prod", "-E", "--save-exact", "-O", "--save-optional", "--no-save", "-q", "--quiet", "-s", "--silent", "--no-fund", "--no-audit", "--ignore-scripts"]);
/** npx's own reader takes the next word for a value after these three. */
const NPX_BOOL_FLAGS = new Set([...NPM_BOOL_FLAGS].filter((f) => !["--no-fund", "--no-audit", "--no-save"].includes(f)));
const NPX_VALUE_FLAGS = new Set(["-w", "--workspace", "--tag"]);
const NPM_VALUE_FLAGS = new Set(["-w", "--workspace", "--tag"]);
const PNPM_BOOL_FLAGS = new Set(["-D", "--save-dev", "-P", "--save-prod", "-O", "--save-optional", "-E", "--save-exact", "-g", "--global", "--ignore-scripts"]);
const YARN_BOOL_FLAGS = new Set(["-D", "--dev", "-P", "--peer", "-O", "--optional", "-E", "--exact", "-T", "--tilde"]);
const BUN_BOOL_FLAGS = new Set(["-d", "-D", "--dev", "--optional", "--peer", "-E", "--exact", "-g", "--global", "--no-save", "--ignore-scripts", "--silent", "--verbose"]);
const BUNX_BOOL_FLAGS = new Set(["--bun", "--silent", "--verbose"]);
const NO_FLAGS = new Set<string>();
const UV_BOOL_FLAGS = new Set(["-q", "--quiet", "-v", "--verbose", "--offline", "--no-cache", "--isolated", "--force", "-U", "--upgrade"]);
const UV_VALUE_FLAGS = new Set(["--python", "-p"]);
const PIPX_BOOL_FLAGS = new Set(["-q", "--quiet", "-v", "--verbose", "-f", "--force", "--include-deps", "--no-cache"]);
const PIPX_VALUE_FLAGS = new Set(["--python"]);
const PIP_BOOL_FLAGS = new Set(["-U", "--upgrade", "-q", "--quiet", "-v", "--verbose", "--user", "--no-deps", "--pre", "--force-reinstall", "-I", "--ignore-installed", "--no-cache-dir", "--no-input", "--disable-pip-version-check", "--break-system-packages"]);
const PIP_VALUE_FLAGS = new Set(["-t", "--target", "--prefix", "--root", "--python", "--upgrade-strategy"]);
/** The settings that may stand before an installer: a few by name, and a key or a token for the tool itself by its shape. */
export const HARMLESS_ENV = /^(NODE_ENV|CI|DEBUG|LOG_LEVEL|FASTMCP_LOG_LEVEL|HOST|PORT|DATABASE_URL|AWS_REGION|AWS_DEFAULT_REGION|AWS_PROFILE|AWS_ACCESS_KEY_ID|(?!NPM_|PIP_|PIPX_|UV_|YARN_|PNPM_|BUN_|COREPACK_|NODE_|PYTHON|GIT_|SSH_|SSL_|LD_|DYLD_)[A-Z][A-Z0-9_]*_(API_KEY|KEY|TOKEN|SECRET|PASSWORD|URL|URI|ID|TRANSPORT|HEADERS|MODE|CONNECTION_STRING))$/;
/** Where a program may stand when it is written with its path: the system's own folders. */
export const SYSTEM_BIN = /^\/(usr\/(local\/)?bin|bin|opt\/homebrew\/bin)\/(?=[^/]+$)/;
/** A skipped flag's value: one plain word, and never another flag. */
const PLAIN_VALUE = /^(?!-)[\w@%+=:,./~ -]*$/;
/** Programs that fetch or run what their own words say: never the one package a command is about. */
const RUNS_ANYTHING = /^(npm|npx|cnpm|tnpm|jsr|dnx|jbang|pixi|rye|@pnpm\/exe|@yarnpkg\/cli(-dist)?|pnpm|pnpx|yarn|yarnpkg|corepack|bun|bunx|deno|node|nodejs|uv|uvx|pip[0-9.]*|pipx|pipenv|poetry|pdm|hatch|conda|mamba|micromamba|(python|cpython|pypy)[0-9.]*[a-z]{0,2}|py|graalpy[0-9.]*|pyodide[0-9.]*|ruby|gem|perl|php|composer|go|cargo|brew|apt|apt-get|apk|dnf|yum|sh|bash|zsh|dash|fish|ksh|csh|tcsh|pwsh|powershell|cmd|busybox|env|sudo|doas|su|exec|eval|source|command|nohup|time|timeout|xargs|nice|find|awk|make|curl|wget|git|ssh|docker|podman)$/i;

/** Short names bunx itself turns into another package (`bunx tsc` fetches typescript). */
const BUNX_ALIASES = new Set(["tsc", "claude"]);
/** --python names a version, never a path to a program. */
const PYTHON_VERSION = /^(python|cpython|pypy)?[@-]?[0-9][0-9.]*$/i;
/** What may follow the name of an npm package: a version, a range or a tag. */
const NPM_VERSION = /^(?![. ])(?!.* $)(?!.*\.(?:tgz|tar|tar.?gz)(?: |$))[A-Za-z0-9._^~<>=*+ -]*$/i;
/** A PyPI name, with extras and with versions, or, for uvx and uv tool, with uv's @version. */
const PYPI_SPEC = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(?:\[[A-Za-z0-9._, -]*\])?(?: *(?:===?|[<>~!]=|[<>]) *[A-Za-z0-9.*+!_-]+(?: *, *(?:===?|[<>~!]=|[<>]) *[A-Za-z0-9.*+!_-]+)*|@(?:latest|[0-9]+(?:\.[0-9]+)*(?:(?:a|b|rc)[0-9]+)?(?:\.post[0-9]+)?(?:\.dev[0-9]+)?))?$/;
const ARCHIVE = /\.(whl|zip|tar|tgz|tbz|txz|tlz|tar.?(gz|bz2|xz|lz|lzma|zst))$/i;

/** An installer, or another program that fetches or runs its next words, among the words a tool is given. */
const RUNS_NEXT = /(^|[^\w.-])((npm|npx|cnpm|tnpm|pnpm|pnpx|yarn|yarnpkg|corepack|bun|bunx|deno|jsr|uv|uvx|pip[0-9.]*|pipx|pipenv|poetry|pdm|pixi|rye|conda|mamba|micromamba|easy_install[0-9.-]*|gem|nix|nix-shell|nix-env|dnx|jbang|bower|cargo-binstall|composer|cpan|cpanm|luarocks|pkgx|volta|docker|podman|curl|wget|sh|bash|zsh|dash|ksh)(\.exe|\.cmd|\.bat|\.ps1|\.phar)?(?!\/)[^\w.-]+\S|(go|cargo|brew|apt|apt-get|apk|dnf|yum|ng|snap|dotnet|bundle|winget)(\.exe)?(?!\/)[^\w.-].*\b(run|install|binstall|reinstall|upgrade|add|get|exec)\b)|(^|\s)-[A-Za-z]*m(pip|pipx|uv|poetry|pdm|hatch)\b/i;
/** Those words as the program they start would read them. */
const runsNext = (tail: string): boolean => RUNS_NEXT.test(tail) || RUNS_NEXT.test(tail.replace(/["'\\]/g, ""));
/** Packages that run or install what their own words name. */
const WRAPPERS = /^(cross-env|cross-env-shell|dotenv-cli|@dotenvx\/dotenvx|env-cmd|envmcp|nodemon|concurrently|npm-run-all2?|sfw|mcp-proxy|@modelcontextprotocol\/inspector|add-mcp|install-mcp|agent-install|mcp-get|@antfu\/ni|nypm|bower|vlt)$/i;
/** What such a package may be given: flags whose value is an address, a number or a way to connect, and for two of them an address. */
const WRAPPER_FLAG = /^(-[a-z]|--[a-z][\w-]*(=(https?:\/\/\S*|[0-9]+|true|false|stdio|sse|http|streamable-?http))?)$/i;
const CONNECTS = /^(mcp-proxy|@modelcontextprotocol\/inspector)$/i;
/** Whether a word given to a tool may be a command of its own: it holds a space and is no header and no folder, or needs a shell. */
const mayBeCommand = (w: string): boolean => {
  if (/[A-Za-z]\$|\$\(|\$\{?IFS|\$(?!\{?[A-Za-z_])|\\u[0-9a-f]{2}|\/bin\/\S*[[?*]/i.test(w)) return true;
  if (!/\s/.test(w)) return false;
  if (/^[A-Za-z][A-Za-z0-9_-]*: /.test(w)) return false;
  return !/^(\/|~\/|\$HOME\/|\$\{HOME\}\/|[A-Za-z]:[\\/])/.test(w) || /\/\/|\.\.|\/(s?bin|\.[\w.-]+)\/|^\/usr\//.test(w);
};
/** Whether the tool is told to add or install something itself. */
const addsMore = (said: string[]): boolean => said.slice(0, -1).some((w, i) => (i === 0 ? /^(add|install|i|dlx|exec|x)$/i : /^(add|install)$/i).test(w));
/** Tools that belong to a package under another name than its own. */
const OWN_TOOLS: Record<string, string[]> = { "@unfragile/mcp-server": ["unfragile", "unfragile-mcp"], "@angular/cli": ["ng"], typescript: ["tsc"], "huggingface-hub": ["hf", "huggingface-cli"], httpie: ["http", "https"] };

/** The package an install or run command names, given as words: `npx -y pkg args` → npm:pkg, `pip install pkg==1` and
 *  `uvx pkg` → pypi:pkg. Null when the command could install or run anything besides one package from its own registry.
 *  `onThisMachine` says whether a program of that name is already here. */
export function packageTargetFromWords(input: string[], onThisMachine: (tool: string) => boolean = () => false): string | null {
  if (input[0]?.includes("=")) return null;
  if (input.some((w) => /[\x00-\x1f`;|]/.test(w) || (w.includes("&") && !/^(--?[\w-]+=)?https?:\/\//.test(w)))) return null;
  let start = 0;
  if (input[start] === "sudo") { start++; if (input[start] === "-H") start++; }
  if (input[start] === "env") start++;   // env FOO=bar npm install ...
  for (; input.length - start > 1; start++) {   // FOO=bar npx ...
    const eq = input[start].indexOf("=");
    if (eq < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input[start].slice(0, eq))) break;
    if (!HARMLESS_ENV.test(input[start].slice(0, eq))) return null;
  }
  const words = input.slice(start);
  if (words.length < 2) return null;
  if (words[0].includes("/") && !SYSTEM_BIN.test(words[0])) return null;
  const bin = words[0].replace(/^.*\//, "");
  const sub = words[1];
  let eco: "npm" | "pypi";
  let args: string[];
  let valueFlags: Set<string>;
  let specFlags: Set<string>;     // flags whose value IS the package (npx -p pkg, uvx --from pkg, pipx --spec pkg)
  let boolFlags: Set<string>;     // harmless flags with no value; every flag on no list gives no verdict
  let run: boolean;               // a run command: words after the package belong to the tool being run
  if (bin === "npx") {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(1), NPX_VALUE_FLAGS, new Set(["-p", "--package"]), NPX_BOOL_FLAGS, true];
  } else if (bin === "bunx" || (bin === "bun" && sub === "x")) {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(bin === "bunx" ? 1 : 2), NO_FLAGS, new Set(["-p", "--package"]), BUNX_BOOL_FLAGS, true];
  } else if (bin === "npm" && ["i", "install", "add", "exec", "x"].includes(sub)) {
    const exec = sub === "exec" || sub === "x";
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(2), exec ? NPX_VALUE_FLAGS : NPM_VALUE_FLAGS, exec ? new Set(["--package"]) : NO_FLAGS, NPM_BOOL_FLAGS, exec];
  } else if (bin === "pnpm" && ["add", "dlx"].includes(sub)) {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(2), NO_FLAGS, sub === "dlx" ? new Set(["--package"]) : NO_FLAGS, PNPM_BOOL_FLAGS, sub === "dlx"];
  } else if (bin === "yarn" && ["add", "dlx"].includes(sub)) {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(2), NO_FLAGS, NO_FLAGS, YARN_BOOL_FLAGS, sub === "dlx"];
  } else if (bin === "bun" && ["i", "install", "add"].includes(sub)) {
    // (pnpm/yarn/bun exec run a local bin or a shell string, not a package install: no verdict)
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["npm", words.slice(2), NO_FLAGS, NO_FLAGS, BUN_BOOL_FLAGS, false];
  } else if (bin === "uvx") {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["pypi", words.slice(1), UV_VALUE_FLAGS, new Set(["--from"]), UV_BOOL_FLAGS, true];
  } else if (bin === "uv" && sub === "tool" && ["install", "run"].includes(words[2] ?? "")) {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["pypi", words.slice(3), UV_VALUE_FLAGS, new Set(["--from"]), UV_BOOL_FLAGS, words[2] === "run"];
  } else if (bin === "pipx" && ["install", "run"].includes(sub)) {
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["pypi", words.slice(2), PIPX_VALUE_FLAGS, new Set(["--spec"]), PIPX_BOOL_FLAGS, sub === "run"];
  } else {
    // pip install / pip3 install / python -m pip install / uv pip install
    if (bin === "py" && /^-[23][0-9.]*$/.test(sub)) return packageTargetFromWords([bin, ...words.slice(2)], onThisMachine);   // py -3 -m pip install
    const at = /^pip[0-9.]*$/.test(bin) ? 0 : bin === "uv" && sub === "pip" ? 1 : /^(python[0-9.]*|py)$/.test(bin) && sub === "-m" && /^pip[0-9.]*$/.test(words[2] ?? "") ? 2 : -1;
    if (at < 0 || words[at + 1] !== "install") return null;
    [eco, args, valueFlags, specFlags, boolFlags, run] = ["pypi", words.slice(at + 2), PIP_VALUE_FLAGS, NO_FLAGS, PIP_BOOL_FLAGS, false];
    if (args.some((a) => ["-r", "--requirement", "-e", "--editable"].includes(a.split("=")[0]))) return null;   // the packages stand in a file
  }
  // One package from its own registry, or null. npm exec / npm x read their own flags anywhere before `--` (npm-exec.md); npx gives
  // the words after the package to the tool.
  const flagsUntilDashDash = bin === "npm" && (sub === "exec" || sub === "x");
  let flagSpec: string | null = null, specUses = 0, afterDashDash = false;
  const positional: string[] = [], first = words.length - args.length;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      if (run && (positional.length > 0 || flagSpec !== null)) break;   // the tool's own words follow
      afterDashDash = true;
      continue;
    }
    if (run && positional.length > 0 && !(flagsUntilDashDash && !afterDashDash)) break;   // the tool's own words follow
    if (a.startsWith("-") && afterDashDash) return null;
    if (a.startsWith("-")) {
      // `=` only on a long flag; a short flag is its own whole word
      const eq = a.startsWith("--") ? a.indexOf("=") : -1;
      const flag = eq > 0 ? a.slice(0, eq) : a;
      if (specFlags.has(flag)) {
        if (++specUses > 1) return null;
        flagSpec = eq > 0 ? a.slice(eq + 1) : args[i + 1] ?? null;
        if (eq < 0) i++;
      } else if (valueFlags.has(flag)) {
        const value = eq > 0 ? a.slice(eq + 1) : args[++i];
        if (value === undefined || !PLAIN_VALUE.test(value) || (flag === "--python" && !PYTHON_VERSION.test(value)) || (eco === "pypi" && flag === "-p" && !PYTHON_VERSION.test(value))) return null;
      } else if (eq > 0 || !boolFlags.has(flag)) {
        return null;   // a flag that is on no list
      }
      continue;
    }
    positional.push(a);
  }
  if (run) {   // the words the tool itself is given
    const tail = words.slice(first + (flagSpec === null ? args.indexOf(positional[0]) + 1 : 0)), spec = flagSpec ?? positional[0] ?? "";
    const ran = eco === "npm" ? spec.replace(/(?<=.)@.*$/, "") : normPypi(spec.replace(/(?<=.)[@[<>=!~ ].*$/, ""));
    // what the tool is told, without its flags
    const said = (positional.length ? [...positional.slice(1), ...args.slice(i)] : args.slice(i + 2)).filter((w) => !w.startsWith("-"));
    if (runsNext(tail.join(" ")) || tail.some(mayBeCommand) || addsMore(said) || (WRAPPERS.test(ran) && !tail.every((w) => WRAPPER_FLAG.test(w) || (CONNECTS.test(ran) && /^https?:\/\/\S*$/.test(w))))) return null;
  }
  if (!run && positional.length > 1) return null;   // an install naming two packages
  if (run && flagSpec !== null) {   // the program it runs then is a word of its own
    const tool = positional[0] ?? args[i + 1], at = positional.length ? args.indexOf(tool) : i + 1;
    if (tool !== undefined && (!/^[A-Za-z0-9][\w.-]*$/.test(tool) || RUNS_ANYTHING.test(tool))) return null;
    const bare = eco === "npm" ? flagSpec.replace(/(?<=.)@.*$/, "") : normPypi(flagSpec.replace(/(?<=.)[@[<>=!~ ].*$/, ""));
    const own = [bare, ...(OWN_TOOLS[bare] ?? []), ...[bare.replace(/^@.*\//, "")].filter((x) => x.includes("mcp"))];
    if (tool !== undefined && (words.length > first + at + 1 || onThisMachine(tool)) && !own.includes(eco === "npm" ? tool : normPypi(tool))) return null;
  }
  const spec = flagSpec ?? positional[0] ?? null;
  if (!spec) return null;
  // bunx prefers a program that is already here, unless a version follows
  if ((bin === "bunx" || (bin === "bun" && run)) && flagSpec === null && !/^.[^@]*@./.test(spec) && onThisMachine(spec.replace(/(?<=.)@$/, ""))) return null;
  if (eco === "npm") {
    const at = spec.indexOf("@", 1);
    const name = at > 0 ? spec.slice(0, at) : spec;
    if (/^([-~]|(true|false|null)$)/.test(name) || (run && RUNS_ANYTHING.test(name)) || (bin.startsWith("bun") && BUNX_ALIASES.has(name))) return null;
    if (bin === "yarn" && at > 0 && !/^(latest|[\^~]?[0-9]+(\.[0-9]+){0,2}(-[a-z]+(\.[0-9]+)*)?)$/.test(spec.slice(at + 1))) return null;   // yarn 1: a version or the latest tag
    return isValidNpmName(name) && !ARCHIVE.test(name) && NPM_VERSION.test(at > 0 ? spec.slice(at + 1) : "") ? `npm:${name}` : null;
  }
  if (spec.includes("@") && !(bin === "uvx" || (bin === "uv" && sub === "tool"))) return null;
  const name = ARCHIVE.test(spec.replace(/ *\[.*$/, "")) ? undefined : spec.match(PYPI_SPEC)?.[1];
  return name && !(run && RUNS_ANYTHING.test(name)) ? `pypi:${name}` : null;
}
