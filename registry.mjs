#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { REDIRECTS, APT_PACKAGES, SCRIPTS, PROFILES } from "./registry.config.mjs";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8790);

// Dotfiles live in dotfiles/ next to this file. A profile entry
// "/dotfiles/<rel>" installs that file to "$HOME/<rel>".
const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Install log: every installer fetch (redirect, script, apt package,
// bootstrap, dotfile) is appended as one JSON line, so you can see what
// was installed where. Lives in data/ (gitignored, never synced), rotates
// at 10 MB. /health, /version, /ui, / and /list are not logged.
const LOG_FILE = path.join(ROOT, "data", "installs.jsonl");
const LOG_MAX_BYTES = 10 * 1024 * 1024;

function logInstall(req, pathname, status) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      fs.renameSync(LOG_FILE, LOG_FILE + ".1");
    }
    const entry = {
      ts: new Date().toISOString(),
      ip: req.socket.remoteAddress || "",
      ua: req.headers["user-agent"] || "",
      path: pathname,
      status,
    };
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
  } catch {
    // Logging must never break an install.
  }
}

// Newest-first recent entries, capped at n.
function readRecentInstalls(n) {
  try {
    if (!fs.existsSync(LOG_FILE)) return [];
    const lines = fs.readFileSync(LOG_FILE, "utf-8").trim().split("\n").filter(Boolean);
    return lines.slice(-n).reverse().map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")).version;
let COMMIT = "unknown";
try {
  COMMIT = execSync("git rev-parse HEAD", { cwd: ROOT, encoding: "utf-8", timeout: 5000 }).trim();
} catch {
  // Not a git checkout (e.g. Docker image without .git) — that's fine.
}
const DOTFILES_DIR = path.join(ROOT, "dotfiles");

// Recursive list of files under dotfiles/, as paths relative to it.
function listDotfiles(dir = DOTFILES_DIR, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listDotfiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

// Resolve a dotfile path, or null if it escapes the dotfiles directory.
function resolveDotfile(rel) {
  if (!rel || rel.includes("..") || rel.startsWith("/")) return null;
  const full = path.resolve(DOTFILES_DIR, rel);
  if (full !== DOTFILES_DIR && !full.startsWith(DOTFILES_DIR + path.sep)) return null;
  return full;
}





function aptScript(pkg) {
  return `#!/usr/bin/env bash
set -euo pipefail
SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then SUDO="sudo"; else
    echo "Root or sudo is required to install ${pkg}" >&2
    exit 1
  fi
fi
$SUDO apt-get update -qq
$SUDO apt-get install -y ${pkg}
`;
}

function installerEntries() {
  const entries = [];
  for (const [path, url] of Object.entries(REDIRECTS)) {
    entries.push({ path, detail: `-> ${url}` });
  }
  for (const path of Object.keys(SCRIPTS)) {
    entries.push({ path, detail: "install script" });
  }
  for (const pkg of [...APT_PACKAGES].sort()) {
    entries.push({ path: `/${pkg}`, detail: `apt install ${pkg}` });
  }
  entries.push({ path: "/apt/<pkg>", detail: "apt install any package" });
  return entries;
}

function interactiveScript(origin) {
  return `#!/usr/bin/env bash
set -euo pipefail

REGISTRY="\${REGISTRY:-${origin}}"
export REGISTRY

if ! command -v fzf >/dev/null 2>&1; then
  echo "fzf not found; installing from registry..." >&2
  curl -fsSL "$REGISTRY/fzf" | bash || true
fi

entries=$(curl -fsSL "$REGISTRY/list")
if [ -z "$entries" ]; then
  echo "No installers available." >&2
  exit 1
fi

if command -v fzf >/dev/null 2>&1; then
  selection=$(printf '%s\\n' "$entries" | fzf \\
    --reverse --height=~60% --prompt='install> ' \\
    --preview='curl -fsSL "$REGISTRY/{1}" | head -n 80' \\
    --preview-window='down:50%:wrap') || true
else
  echo "fzf unavailable; falling back to numbered menu" >&2
  printf '%s\\n' "$entries" | nl -w2 -s') '
  read -r -p "select a number: " n
  selection=$(printf '%s\\n' "$entries" | sed -n "\${n}p")
fi

[ -n "\${selection:-}" ] || exit 0

path=$(printf '%s' "$selection" | cut -f1)

if [ "$path" = "/apt/<pkg>" ]; then
  read -r -p "apt package name: " pkg
  [ -n "$pkg" ] || exit 1
  path="/apt/$pkg"
fi

echo "+ curl -fsSL \\"$REGISTRY$path\\" | bash"
curl -fsSL "$REGISTRY$path" | bash
`;
}

// Matchable keys for a profile entry, so ?only=bashrc finds
// /dotfiles/.bashrc and ?only=fzf finds /fzf (and /apt/fzf).
function entryKeys(entry) {
  if (entry.startsWith("/dotfiles/")) {
    const rel = entry.slice(10);
    const base = rel.split("/").pop();
    return [rel, base, base.replace(/^\./, ""), `dotfiles/${rel}`];
  }
  if (entry.startsWith("/apt/")) return [entry.slice(5), entry.slice(1)];
  const versioned = entry.match(/^\/([^/]+)\/(\d+\.\d+\.\d+)$/);
  if (versioned) return [versioned[1], `${versioned[1]}/${versioned[2]}`];
  return [entry.slice(1)];
}

// Split a comma list from the URL, keeping only safe characters — the
// values are reflected into the generated script, so newlines and
// shell metacharacters must never survive.
function parseTokenList(value) {
  if (!value) return null;
  const tokens = value
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/[^a-z0-9._/-]/g, ""))
    .filter(Boolean);
  return tokens.length ? tokens : null;
}

function filterProfile(entries, only, skip) {
  const onlyTokens = parseTokenList(only);
  const skipTokens = parseTokenList(skip);
  return entries.filter((e) => {
    const keys = entryKeys(e).map((k) => k.toLowerCase());
    if (onlyTokens && !onlyTokens.some((t) => keys.includes(t))) return false;
    if (skipTokens && skipTokens.some((t) => keys.includes(t))) return false;
    return true;
  });
}

// Pinned lazygit: same script as /lazygit, but with the version baked in
// instead of fetching "latest" from the GitHub API. The version comes
// from the URL and is strictly validated, so it can never inject shell.
function lazygitScript(version) {
  if (!version) return SCRIPTS["/lazygit"].body;
  const pinned = SCRIPTS["/lazygit"].body.replace(
    /^LAZYGIT_VERSION=\$\(curl.*$/m,
    `LAZYGIT_VERSION="${version}"  # pinned`
  );
  return pinned;
}

// Fail fast at startup if the template ever changes shape.
if (!lazygitScript("0.0.0").includes('LAZYGIT_VERSION="0.0.0"')) {
  throw new Error("lazygit pinning template mismatch — check LAZYGIT_SCRIPT");
}

// Pinned bun: same script as /bun, but with the version baked in
// instead of fetching "latest" from the GitHub API.
function bunScript(version) {
  if (!version) return SCRIPTS["/bun"].body;
  const pinned = SCRIPTS["/bun"].body.replace(
    /^BUN_VERSION=\$\(curl.*$/m,
    `BUN_VERSION="${version}"  # pinned`
  );
  return pinned;
}

// Fail fast at startup if the template ever changes shape.
if (!bunScript("0.0.0").includes('BUN_VERSION="0.0.0"')) {
  throw new Error("bun pinning template mismatch — check BUN_SCRIPT");
}

function bootstrapScript(origin, name, entries, filter = {}) {
  if (entries.length === 0) {
    return `#!/usr/bin/env bash
echo "Nothing to install: the filter matched no entries in profile ${name}." >&2
exit 1
`;
  }
  const steps = entries.map((p) => `"${p}"`).join(" ");
  const filterNote =
    filter.only || filter.skip
      ? `# partial profile${filter.only ? ` (only: ${filter.only})` : ""}${filter.skip ? ` (skipped: ${filter.skip})` : ""}\n`
      : "";
  return `#!/usr/bin/env bash
set -euo pipefail

REGISTRY="\${REGISTRY:-${origin}}"
export REGISTRY

# mo2reg profile: ${name} (${entries.length} installers)
${filterNote}# DRY_RUN=1 prints the commands instead of running them.
# INTERACTIVE=1 asks yes/no for each item before installing it.
FAILED=0
for path in ${steps}; do
  echo "==> $path"
  if [ -n "\${INTERACTIVE:-}" ]; then
    printf 'Install %s? [Y/n] ' "$path"
    reply=""
    read -r reply < /dev/tty 2>/dev/null || reply="y"
    case "$reply" in
      n|N|no|NO) echo "Skipped $path"; continue ;;
    esac
  fi
  case "$path" in
    /dotfiles/*)
      rel="\${path#/dotfiles/}"
      target="$HOME/$rel"
      if [ -n "\${DRY_RUN:-}" ]; then
        echo "+ curl -fsSL \\"$REGISTRY$path\\" -o \\"$target\\""
        continue
      fi
      mkdir -p "$(dirname "$target")"
      if [ -e "$target" ] && [ ! -e "$target.mo2reg-bak" ]; then
        cp "$target" "$target.mo2reg-bak"
        echo "Backed up existing $target"
      fi
      curl -fsSL "$REGISTRY$path" -o "$target"
      ;;
    *)
      if [ -n "\${DRY_RUN:-}" ]; then
        echo "+ curl -fsSL \\"$REGISTRY$path\\" | bash"
        continue
      fi
      if ! curl -fsSL "$REGISTRY$path" | bash; then
        echo "FAILED: $path" >&2
        FAILED=1
      fi
      ;;
  esac
done
if [ "$FAILED" -ne 0 ]; then
  echo "Profile ${name} finished with failures." >&2
  exit 1
fi
echo "Profile ${name} installed."
`;
}

function shellResponse(res, body, status = 200) {
  res.writeHead(status, {
    "content-type": "text/x-shellscript; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function htmlResponse(res, body, status = 200) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Landing page for browsers. curl (Accept: */*) still gets the plain-text
// index from `/`; a browser asking for text/html gets this page, and
// `/ui` always serves it.
function landingPage(origin) {
  const rows = installerEntries()
    .map(({ path, detail }) => {
      const cmd = `curl -fsSL ${origin}${path} | bash`;
      return `<tr data-search="${escapeHtml(path)} ${escapeHtml(detail)}">
      <td><code>${escapeHtml(path)}</code></td>
      <td>${escapeHtml(detail)}</td>
      <td><code class="cmd">${escapeHtml(cmd)}</code></td>
      <td><button class="copy" data-cmd="${escapeHtml(cmd)}">Copy</button></td>
    </tr>`;
    })
    .join("\n");
  const cards = Object.entries(PROFILES)
    .map(([name, entries]) => {
      const cmd = `curl -fsSL ${origin}/bootstrap/${name} | bash`;
      const chips = entries
        .map((p) => `<span class="chip">${escapeHtml(p.slice(1))}</span>`)
        .join("");
      return `<section class="card">
    <h3>${escapeHtml(name)} <span class="count">${entries.length} installers</span></h3>
    <div class="chips">${chips}</div>
    <div class="cmdrow"><code>${escapeHtml(cmd)}</code><button class="copy" data-cmd="${escapeHtml(cmd)}">Copy</button></div>
  </section>`;
    })
    .join("\n");
  const dotfileRows = listDotfiles()
    .map((rel) => {
      const cmd = `curl -fsSL ${origin}/dotfiles/${rel} -o ~/${rel}`;
      return `<tr data-search="dotfile ${escapeHtml(rel)}">
      <td><code>~/${escapeHtml(rel)}</code></td>
      <td>dotfile</td>
      <td><code class="cmd">${escapeHtml(cmd)}</code></td>
      <td><button class="copy" data-cmd="${escapeHtml(cmd)}">Copy</button></td>
    </tr>`;
    })
    .join("\n");
  const dotfilesSection = dotfileRows
    ? `
  <h2>Dotfiles</h2>
  <p>Installed by profiles into your home directory. An existing file is backed up to <code>*.mo2reg-bak</code> first.</p>
  <table>
    <thead><tr><th>Target</th><th>What it is</th><th>Command</th><th></th></tr></thead>
    <tbody>
${dotfileRows}
    </tbody>
  </table>`
    : "";
  const recent = readRecentInstalls(10);
  const recentSection = recent.length
    ? `
  <h2>Recent installs</h2>
  <table>
    <thead><tr><th>When</th><th>What</th><th>Status</th><th>Client</th></tr></thead>
    <tbody>
${recent
  .map(
    (e) =>
      `    <tr><td>${escapeHtml(e.ts.replace("T", " ").slice(0, 19))}</td><td><code>${escapeHtml(e.path)}</code></td><td>${e.status}</td><td>${escapeHtml((e.ip || "") + (e.ua ? " · " + e.ua.slice(0, 30) : ""))}</td></tr>`
  )
  .join("\n")}
    </tbody>
  </table>`
    : `
  <h2>Recent installs</h2>
  <p>No installs logged yet.</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>mo2reg — personal install registry</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; background: #f7f5f0; color: #1c1a17; }
  main { max-width: 920px; margin: 0 auto; padding: 32px 20px 64px; }
  header { margin-bottom: 28px; }
  h1 { font-size: 2.2rem; margin: 0; letter-spacing: -0.02em; }
  h1 span { color: #b45309; }
  header p { margin: 6px 0 0; color: #6b6560; font-size: 1.05rem; }
  h2 { font-size: 1.25rem; margin: 32px 0 12px; }
  h3 { margin: 0 0 10px; font-size: 1.05rem; }
  .card { background: #fffdf9; border: 1px solid #e5ddd0; border-radius: 12px; padding: 18px 20px; margin-bottom: 14px; }
  .count { font-size: 0.8rem; font-weight: 400; color: #6b6560; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .chip { background: #f0ebe2; border-radius: 999px; padding: 2px 10px; font-size: 0.85rem; font-family: ui-monospace, monospace; }
  .cmdrow { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .cmdrow code, td code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.85rem; }
  .cmdrow code { background: #1c1a17; color: #f7f5f0; border-radius: 6px; padding: 8px 12px; overflow-x: auto; }
  button.copy { border: 1px solid #d6cdbd; background: #fff; color: #1c1a17; border-radius: 8px; padding: 7px 14px; font-size: 0.9rem; cursor: pointer; }
  button.copy:hover { background: #f0ebe2; }
  button.copy.done { background: #166534; border-color: #166534; color: #fff; }
  input[type="search"] { width: 100%; padding: 10px 14px; font-size: 1rem; border: 1px solid #d6cdbd; border-radius: 8px; background: #fffdf9; color: inherit; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; background: #fffdf9; border: 1px solid #e5ddd0; border-radius: 12px; overflow: hidden; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #efe9dd; vertical-align: top; }
  th { font-size: 0.85rem; color: #6b6560; }
  tr:last-child td { border-bottom: none; }
  td .cmd { word-break: break-all; }
  footer { margin-top: 36px; color: #6b6560; font-size: 0.9rem; }
  footer a { color: #b45309; }
  @media (prefers-color-scheme: dark) {
    body { background: #171512; color: #e8e2d9; }
    header p, .count, th, footer { color: #a39a8d; }
    .card, table, input[type="search"] { background: #211e1a; border-color: #3a352f; }
    .chip { background: #2e2a25; }
    button.copy { background: #211e1a; color: #e8e2d9; border-color: #4a443c; }
    button.copy:hover { background: #2e2a25; }
    th, td { border-color: #2e2a25; }
  }
  @media (max-width: 640px) {
    .installers td:nth-child(2), .installers th:nth-child(2) { display: none; }
    .cmdrow code { font-size: 0.75rem; }
  }
</style>
</head>
<body>
<main>
  <header>
    <h1>mo2reg<span>.</span></h1>
    <p>Personal install registry — one command sets up a whole machine.</p>
  </header>

  <h2>One-command setup</h2>
${cards}
  <p><code>curl -fsSL ${escapeHtml(origin)}/install | bash</code> opens the interactive menu instead. Dry-run any profile: <code>curl -fsSL ${escapeHtml(origin)}/bootstrap/dev | DRY_RUN=1 bash</code> — or install only part of it: <code>?only=lazygit,fzf</code>, <code>?skip=docker</code>, or pick each item with <code>INTERACTIVE=1</code>.</p>

  <h2>Installers</h2>
  <input type="search" id="filter" placeholder="Filter installers…" aria-label="Filter installers">
  <table class="installers">
    <thead><tr><th>Path</th><th>What it does</th><th>Command</th><th></th></tr></thead>
    <tbody id="rows">
${rows}
    </tbody>
  </table>
${dotfilesSection}
${recentSection}

  <footer>
    <p>Private network only — anyone who can reach this server can run scripts on your machines. Source: <a href="https://github.com/abdelmomen1985/mo2reg">github.com/abdelmomen1985/mo2reg</a>${COMMIT === "unknown" ? "" : ` · running <a href="https://github.com/abdelmomen1985/mo2reg/commit/${COMMIT}">${escapeHtml(COMMIT.slice(0, 7))}</a>`}</p>
  </footer>
</main>
<script>
(function () {
  var filter = document.getElementById("filter");
  var rows = document.querySelectorAll("tbody tr");
  filter.addEventListener("input", function () {
    var q = filter.value.toLowerCase();
    rows.forEach(function (row) {
      row.style.display = row.getAttribute("data-search").toLowerCase().indexOf(q) === -1 ? "none" : "";
    });
  });
  document.querySelectorAll("button.copy").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var cmd = btn.getAttribute("data-cmd");
      function done() {
        btn.textContent = "Copied";
        btn.classList.add("done");
        setTimeout(function () { btn.textContent = "Copy"; btn.classList.remove("done"); }, 1500);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(cmd).then(done, function () { fallback(); });
      } else {
        fallback();
      }
      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = cmd;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); } catch (e) { /* clipboard unavailable */ }
        document.body.removeChild(ta);
      }
    });
  });
})();
</script>
</body>
</html>
`;
}

function textResponse(res, body, status = 200) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function buildIndex(origin) {
  const lines = ["Personal install registry", ""];
  for (const { path, detail } of installerEntries()) {
    lines.push(`  curl -fsSL ${origin}${path} | bash   # ${detail}`);
  }
  lines.push("");
  lines.push(`  curl -fsSL ${origin}/install | bash   # interactive (fzf) menu`);
  lines.push("");
  lines.push("Profiles — one command sets up a whole machine:");
  for (const [name, entries] of Object.entries(PROFILES)) {
    lines.push(`  curl -fsSL ${origin}/bootstrap/${name} | bash   # ${name}: ${entries.length} installers`);
  }
  const dotfiles = listDotfiles();
  if (dotfiles.length) {
    lines.push("");
    lines.push("Dotfiles — fetched by profiles into $HOME:");
    for (const rel of dotfiles) {
      lines.push(`  curl -fsSL ${origin}/dotfiles/${rel} -o ~/${rel}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

// Warn at startup about profile entries that match nothing — a typo
// in a profile should not silently skip an installer.
for (const [name, entries] of Object.entries(PROFILES)) {
  for (const p of entries) {
    const known =
      REDIRECTS[p] ||
      SCRIPTS[p] ||
      APT_PACKAGES.has(p.slice(1)) ||
      (p.startsWith("/apt/") && /^[a-z0-9][a-z0-9.+-]*$/i.test(p.slice(5))) ||
      (p.startsWith("/dotfiles/") &&
        resolveDotfile(p.slice(10)) &&
        fs.existsSync(resolveDotfile(p.slice(10)))) ||
      (() => {
        const m = p.match(/^(\/[^/]+)\/\d+\.\d+\.\d+$/);
        return m && SCRIPTS[m[1]];
      })();
    if (!known) console.error(`profile "${name}": unknown installer ${p}`);
  }
}

const server = http.createServer((req, res) => {
  const host = req.headers.host || "localhost";
  const url = new URL(req.url, `http://${host}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const proto =
    req.headers["x-forwarded-proto"]?.split(",")[0].trim() ||
    (host.endsWith(".ts.net") ? "https" : "http");
  const origin = `${proto}://${host}`;

  if (path === "/" || path === "/index") {
    const accept = req.headers.accept || "";
    if (accept.includes("text/html")) {
      return htmlResponse(res, landingPage(origin));
    }
    return textResponse(res, buildIndex(origin));
  }

  if (path === "/ui") {
    return htmlResponse(res, landingPage(origin));
  }

  if (path === "/health") {
    return textResponse(res, "ok\n");
  }

  if (path === "/version") {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    return res.end(JSON.stringify({ version: VERSION, commit: COMMIT, branch: "main" }) + "\n");
  }

  if (path === "/log") {
    const n = Math.min(Math.max(Number(url.searchParams.get("n")) || 50, 1), 500);
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    return res.end(JSON.stringify(readRecentInstalls(n)) + "\n");
  }

  if (path === "/list") {
    const body =
      installerEntries()
        .map(({ path: p, detail }) => `${p}\t${detail}`)
        .join("\n") + "\n";
    return textResponse(res, body);
  }

  if (path === "/install" || path === "/i" || path === "/menu") {
    return shellResponse(res, interactiveScript(origin));
  }

  if (path === "/bootstrap") {
    const lines = ["Profiles — one command sets up a whole machine:", ""];
    for (const [name, entries] of Object.entries(PROFILES)) {
      lines.push(`  curl -fsSL ${origin}/bootstrap/${name} | bash   # ${entries.length} installers`);
    }
    lines.push("");
    lines.push("Dry run first: curl -fsSL <url> | DRY_RUN=1 bash");
    lines.push("Partial install: <url>?only=lazygit,fzf or <url>?skip=docker");
    lines.push("Pick each item: curl -fsSL <url> | INTERACTIVE=1 bash");
    lines.push("");
    return textResponse(res, lines.join("\n"));
  }

  const boot = path.match(/^\/bootstrap\/([a-z0-9][a-z0-9_-]*)$/i);
  if (boot) {
    const name = boot[1];
    if (PROFILES[name]) {
      const only = url.searchParams.get("only");
      const skip = url.searchParams.get("skip");
      const entries = filterProfile(PROFILES[name], only, skip);
      const filter = {
        only: parseTokenList(only)?.join(","),
        skip: parseTokenList(skip)?.join(","),
      };
      logInstall(req, path, 200);
      return shellResponse(res, bootstrapScript(origin, name, entries, filter));
    }
    const names = Object.keys(PROFILES).join(", ");
    logInstall(req, path, 404);
    return textResponse(res, `Unknown profile "${name}". Available: ${names}\n`, 404);
  }

  if (path === "/dotfiles") {
    const files = listDotfiles();
    const body = files.map((rel) => `/dotfiles/${rel}\t-> ~/${rel}`).join("\n") + "\n";
    return textResponse(res, body);
  }

  if (path.startsWith("/dotfiles/")) {
    let rel;
    try {
      rel = decodeURIComponent(path.slice(10));
    } catch {
      logInstall(req, path, 404);
      return textResponse(res, "Dotfile not found.\n", 404);
    }
    const full = resolveDotfile(rel);
    if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
      logInstall(req, path, 200);
      return textResponse(res, fs.readFileSync(full, "utf-8"));
    }
    logInstall(req, path, 404);
    return textResponse(res, "Dotfile not found.\n", 404);
  }

  if (REDIRECTS[path]) {
    logInstall(req, path, 302);
    res.writeHead(302, {
      location: REDIRECTS[path],
      "cache-control": "no-store",
    });
    return res.end();
  }

  if (SCRIPTS[path]) {
    logInstall(req, path, 200);
    return shellResponse(res, SCRIPTS[path].body);
  }

  // Pinned version of a script, e.g. /lazygit/0.67.0 — same script with
  // the version baked in. Strict semver only; anything else is a 404.
  const pinned = path.match(/^\/lazygit\/(\d+\.\d+\.\d+)$/);
  if (pinned) {
    logInstall(req, path, 200);
    return shellResponse(res, lazygitScript(pinned[1]));
  }

  const bunPinned = path.match(/^\/bun\/(\d+\.\d+\.\d+)$/);
  if (bunPinned) {
    logInstall(req, path, 200);
    return shellResponse(res, bunScript(bunPinned[1]));
  }

  const pkg = path.startsWith("/apt/")
    ? path.slice(5)
    : APT_PACKAGES.has(path.slice(1))
      ? path.slice(1)
      : null;

  if (pkg && /^[a-z0-9][a-z0-9.+-]*$/i.test(pkg)) {
    logInstall(req, path, 200);
    return shellResponse(res, aptScript(pkg));
  }

  textResponse(res, `Not found. Available installers:\n\n${buildIndex(origin)}`, 404);
});

server.listen(PORT, HOST, () => {
  console.log(`registry listening on http://${HOST}:${PORT}`);
});
