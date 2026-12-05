#!/usr/bin/env node
import http from "node:http";
import { REDIRECTS, APT_PACKAGES, SCRIPTS } from "./registry.config.mjs";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8790);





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

function shellResponse(res, body, status = 200) {
  res.writeHead(status, {
    "content-type": "text/x-shellscript; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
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
  return lines.join("\n");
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
    return textResponse(res, buildIndex(origin));
  }

  if (path === "/health") {
    return textResponse(res, "ok\n");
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

  if (REDIRECTS[path]) {
    res.writeHead(302, {
      location: REDIRECTS[path],
      "cache-control": "no-store",
    });
    return res.end();
  }

  if (SCRIPTS[path]) {
    return shellResponse(res, SCRIPTS[path].body);
  }

  const pkg = path.startsWith("/apt/")
    ? path.slice(5)
    : APT_PACKAGES.has(path.slice(1))
      ? path.slice(1)
      : null;

  if (pkg && /^[a-z0-9][a-z0-9.+-]*$/i.test(pkg)) {
    return shellResponse(res, aptScript(pkg));
  }

  textResponse(res, `Not found. Available installers:\n\n${buildIndex(origin)}`, 404);
});

server.listen(PORT, HOST, () => {
  console.log(`registry listening on http://${HOST}:${PORT}`);
});
