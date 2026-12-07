// Smoke test: boots the real server on a scratch port and checks every
// endpoint. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18790;
const BASE = `http://127.0.0.1:${PORT}`;

function get(pathname, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      `${BASE}${pathname}`,
      { headers: headers || {} },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body })
        );
      }
    );
    req.on("error", reject);
  });
}

async function waitForHealth(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await get("/health");
      if (r.status === 200 && r.body === "ok\n") return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not come up");
}

test("registry endpoints", async (t) => {
  const child = spawn(process.execPath, ["registry.mjs"], {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(PORT) },
    stdio: "ignore",
  });
  t.after(() => child.kill());
  await waitForHealth();

  const index = await get("/");
  assert.equal(index.status, 200);
  assert.match(index.body, /Personal install registry/);
  assert.match(index.body, /\/opencode/);
  assert.match(index.body, /\/lazygit/);
  assert.match(index.body, /\/bun/);
  assert.match(index.body, /\/install/);

  const list = await get("/list");
  assert.equal(list.status, 200);
  assert.match(list.body, /^\/opencode\t/m);
  assert.match(list.body, /^\/lazygit\tinstall script$/m);
  assert.match(list.body, /^\/bun\tinstall script$/m);

  const menu = await get("/install");
  assert.equal(menu.status, 200);
  assert.equal(menu.headers["content-type"].split(";")[0], "text/x-shellscript");
  assert.match(menu.body, /fzf/);

  const redirect = await get("/opencode");
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.location, "https://opencode.ai/install");

  const tailscale = await get("/tailscale");
  assert.equal(tailscale.status, 302);
  assert.equal(tailscale.headers.location, "https://tailscale.com/install.sh");

  const lazygit = await get("/lazygit");
  assert.equal(lazygit.status, 200);
  assert.match(lazygit.body, /lazygit_/);
  assert.match(lazygit.body, /Checksum verified/);
  assert.match(lazygit.body, /sha256sum/);

  const bun = await get("/bun");
  assert.equal(bun.status, 200);
  assert.match(bun.body, /bun-/);
  assert.match(bun.body, /Checksum verified/);
  assert.match(bun.body, /sha256sum/);
  assert.match(bun.body, /SHASUMS256/);

  const apt = await get("/fzf");
  assert.equal(apt.status, 200);
  assert.match(apt.body, /apt-get install -y fzf/);

  const aptAny = await get("/apt/htop");
  assert.equal(aptAny.status, 200);
  assert.match(aptAny.body, /apt-get install -y htop/);

  const aptNew = await get("/neovim");
  assert.equal(aptNew.status, 200);
  assert.match(aptNew.body, /apt-get install -y neovim/);

  const profiles = await get("/bootstrap");
  assert.equal(profiles.status, 200);
  assert.match(profiles.body, /bootstrap\/dev/);
  assert.match(profiles.body, /bootstrap\/server/);
  assert.match(profiles.body, /bootstrap\/minimal/);

  const dev = await get("/bootstrap/dev");
  assert.equal(dev.status, 200);
  assert.equal(dev.headers["content-type"].split(";")[0], "text/x-shellscript");
  assert.match(dev.body, /\/tailscale/);
  assert.match(dev.body, /\/lazygit/);
  assert.match(dev.body, /\/bun/);
  assert.match(dev.body, /DRY_RUN/);

  const unknownProfile = await get("/bootstrap/nope");
  assert.equal(unknownProfile.status, 404);
  assert.match(unknownProfile.body, /Unknown profile/);

  // Web UI: browsers (Accept: text/html) get the landing page,
  // curl (no Accept header) gets plain text.
  const page = await get("/", { accept: "text/html" });
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
  assert.match(page.body, /<title>mo2reg/);
  assert.match(page.body, /bootstrap\/dev/);
  assert.match(page.body, /id="filter"/);
  assert.match(page.body, /data-cmd="curl -fsSL/);

  const ui = await get("/ui");
  assert.equal(ui.status, 200);
  assert.match(ui.headers["content-type"], /text\/html/);
  assert.match(ui.body, /<title>mo2reg/);

  const plain = await get("/", { accept: "*/*" });
  assert.equal(plain.status, 200);
  assert.match(plain.headers["content-type"], /text\/plain/);
  assert.match(plain.body, /Personal install registry/);

  // Dotfiles: listing, single file, traversal blocked, profile wiring.
  const dotList = await get("/dotfiles");
  assert.equal(dotList.status, 200);
  assert.match(dotList.body, /\/dotfiles\/\.bashrc\t-> ~\/\.bashrc/);
  assert.match(dotList.body, /\/dotfiles\/\.config\/starship\.toml/);

  const bashrc = await get("/dotfiles/.bashrc");
  assert.equal(bashrc.status, 200);
  assert.match(bashrc.body, /Managed by mo2reg/);
  assert.match(bashrc.body, /starship init bash/);

  const traversal = await get("/dotfiles/%2e%2e%2fregistry.mjs");
  assert.equal(traversal.status, 404);

  const missingDot = await get("/dotfiles/.nope");
  assert.equal(missingDot.status, 404);

  assert.match(dev.body, /\/dotfiles\/\.bashrc/);
  assert.match(dev.body, /case "\$path" in/);

  // Partial profiles: ?only / ?skip filter the served script.
  const only = await get("/bootstrap/dev?only=lazygit,fzf");
  assert.equal(only.status, 200);
  assert.match(only.body, /"\/lazygit"/);
  assert.match(only.body, /"\/fzf"/);
  assert.doesNotMatch(only.body, /"\/docker"/);
  assert.doesNotMatch(only.body, /"\/tailscale"/);
  assert.match(only.body, /partial profile \(only: lazygit,fzf\)/);

  const skip = await get("/bootstrap/dev?skip=docker,tailscale");
  assert.equal(skip.status, 200);
  assert.match(skip.body, /"\/lazygit"/);
  assert.doesNotMatch(skip.body, /"\/docker"/);
  assert.doesNotMatch(skip.body, /"\/tailscale"/);
  assert.match(skip.body, /partial profile \(skipped: docker,tailscale\)/);

  const onlyDot = await get("/bootstrap/dev?only=bashrc");
  assert.equal(onlyDot.status, 200);
  assert.match(onlyDot.body, /"\/dotfiles\/\.bashrc"/);
  assert.doesNotMatch(onlyDot.body, /"\/lazygit"/);

  const none = await get("/bootstrap/dev?only=nonexistent");
  assert.equal(none.status, 200);
  assert.match(none.body, /Nothing to install/);

  // The served script supports INTERACTIVE=1 prompts.
  assert.match(dev.body, /INTERACTIVE/);
  assert.match(dev.body, /read -r reply < \/dev\/tty/);

  // /version reports the running commit.
  const version = await get("/version");
  assert.equal(version.status, 200);
  assert.match(version.headers["content-type"], /application\/json/);
  const info = JSON.parse(version.body);
  assert.equal(info.version, "0.1.0");
  assert.match(info.commit, /^[0-9a-f]{40}$/);
  assert.equal(info.branch, "main");

  // The landing page footer shows the running commit.
  assert.match(page.body, new RegExp(info.commit.slice(0, 7)));

  // Pinned versions: /lazygit/<semver> serves the same script with the
  // version baked in; anything else is a 404.
  const pinned = await get("/lazygit/0.67.0");
  assert.equal(pinned.status, 200);
  assert.match(pinned.body, /LAZYGIT_VERSION="0.67.0"/);
  assert.match(pinned.body, /Checksum verified/);
  assert.doesNotMatch(pinned.body, /releases\/latest/);

  const badVersion = await get("/lazygit/abc");
  assert.equal(badVersion.status, 404);
  const shortVersion = await get("/lazygit/0.67");
  assert.equal(shortVersion.status, 404);

  // Pinned bun: /bun/<semver> serves the same script with the
  // version baked in; anything else is a 404.
  const bunPinned = await get("/bun/1.4.5");
  assert.equal(bunPinned.status, 200);
  assert.match(bunPinned.body, /BUN_VERSION="1.4.5"/);
  assert.match(bunPinned.body, /Checksum verified/);
  assert.doesNotMatch(bunPinned.body, /releases\/latest/);

  const bunBadVersion = await get("/bun/abc");
  assert.equal(bunBadVersion.status, 404);
  const bunShortVersion = await get("/bun/1.4");
  assert.equal(bunShortVersion.status, 404);

  // Install log: installer fetches are logged, /health is not.
  await get("/opencode");
  await get("/lazygit/0.67.0");
  await get("/bun/1.4.5");
  await get("/health");
  const log = await get("/log");
  assert.equal(log.status, 200);
  const entries = JSON.parse(log.body);
  assert.ok(Array.isArray(entries));
  const paths = entries.map((e) => e.path);
  assert.ok(paths.includes("/opencode"));
  assert.ok(paths.includes("/lazygit/0.67.0"));
  assert.ok(paths.includes("/bun/1.4.5"));
  assert.ok(!paths.includes("/health"));
  const last = entries[entries.length - 1];
  assert.match(last.ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(typeof last.status, "number");

  const missing = await get("/no-such-installer");
  assert.equal(missing.status, 404);
  assert.match(missing.body, /Not found/);
});
