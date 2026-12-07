# mo2reg

A tiny personal install registry. One file, zero dependencies, plain Node.js.

It serves short installer URLs you can pipe into bash from any machine on
your private network:

```sh
curl -fsSL https://registry.example.com/lazygit | bash
curl -fsSL https://registry.example.com/fzf | bash
curl -fsSL https://registry.example.com/install | bash   # interactive menu
```

## What it serves

| Path | What you get |
| --- | --- |
| `/` | Plain-text index of every installer |
| `/health` | `ok` |
| `/list` | Tab-separated installer list (feeds the fzf menu) |
| `/install`, `/i`, `/menu` | Interactive installer script (fzf menu, numbered fallback) |
| `/opencode`, `/micro`, `/bat`, `/rg`, `/jq`, `/tailscale`, `/docker`, `/uv`, `/starship`, `/zoxide` | 302 redirect to the upstream installer |
| `/lazygit` | Full lazygit install script (latest release from GitHub) |
| `/bun` | Full bun install script (latest release from GitHub) |
| `/fzf`, `/tmux`, `/neovim`, `/unzip`, … | `apt-get install` script for that package |
| `/apt/<pkg>` | `apt-get install` script for any package name |

## Run it

Requires Node.js 18+.

```sh
node registry.mjs
# listening on http://127.0.0.1:8790
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to bind |
| `PORT` | `8790` | Port to listen on |

```sh
npm start        # same as above
npm test         # smoke test: boots the server and checks every endpoint
```

### As a service

A ready systemd unit is in [`systemd/mo2reg.service`](systemd/mo2reg.service).
It binds localhost only and runs hardened (`NoNewPrivileges`,
`ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp`).

```sh
sudo cp systemd/mo2reg.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mo2reg
```

Expose it to your other machines through your private network only — for
example a Tailscale Serve HTTPS endpoint in front of `127.0.0.1:8790`.

### With Docker

```sh
docker build -t mo2reg .
docker run --rm -p 8790:8790 mo2reg
```

The image is `node:24-alpine` plus the three app files; it listens on
`0.0.0.0:8790` inside the container. To use your own installers, mount a
config file over the default one:

```sh
docker run --rm -p 8790:8790 -v ./registry.config.mjs:/app/registry.config.mjs mo2reg
```

## Web UI

Open the registry URL in a browser — for example
https://contabo-louai.tail1640e7.ts.net:8090/ — and you get a landing page:
profile cards with one-click copy, a filterable installer table with the
exact command for each one, and copy buttons everywhere. `curl` still gets
the plain-text index (`/ui` always serves the page). No JavaScript
frameworks, no external assets — one self-contained page.

## Dotfiles in profiles

Profiles install tools **and** configs. Files in the repo's
[`dotfiles/`](dotfiles/) directory are served at `/dotfiles/<path>` and map
to the same path under the machine's home directory:

| Registry path | Installed to |
| --- | --- |
| `/dotfiles/.bashrc` | `~/.bashrc` |
| `/dotfiles/.config/starship.toml` | `~/.config/starship.toml` |

Add a dotfile to a profile with one line in
[`registry.config.mjs`](registry.config.mjs):

```js
dev: ["/opencode", "/fzf", "/dotfiles/.bashrc", "/dotfiles/.vimrc"]
```

An existing target file is backed up to `<file>.mo2reg-bak` first (only if
no backup exists yet), and parent directories are created as needed. Dry
run shows the exact fetch commands:

```sh
curl -fsSL <registry>/bootstrap/dev | DRY_RUN=1 bash
```

Or fetch a single file without a profile:

```sh
curl -fsSL <registry>/dotfiles/.bashrc -o ~/.bashrc
```

## Pinned versions

Install a specific version instead of latest — reproducible setups, and
a way back when a new release breaks something:

```sh
curl -fsSL <registry>/lazygit/0.67.0 | bash
curl -fsSL <registry>/bun/1.4.5 | bash
```

The pinned script is the same script with the version baked in, and the
checksum check still applies. Profiles can pin too:

```js
dev: ["/lazygit/0.67.0", "/fzf"]
```

`?only=lazygit` still matches a pinned entry. Only lazygit and bun support
versions today — they're the only installers that download a versioned
release.

## Install log

Every installer fetch is logged — path, time, status, client IP and
user-agent — to `data/installs.jsonl` (one JSON object per line, local to
the server, never synced to git). The landing page shows the last 10, and
`/log` returns the last 50 as JSON (`?n=` up to 500):

```sh
curl <registry>/log
```

The log rotates at 10 MB (the old file becomes `installs.jsonl.1`).
`/health`, `/version`, `/ui`, `/` and `/list` are not logged — only
actual installs.

## Self-update

The server can update itself from GitHub — no manual sync:

```sh
sudo cp systemd/mo2reg-update.service systemd/mo2reg-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mo2reg-update.timer
```

Once an hour the timer runs [`scripts/self-update.sh`](scripts/self-update.sh):
it fetches `origin/main`, and only if the server is behind, pulls
(fast-forward only), runs the smoke test, and restarts the service. If the
test fails it rolls back to the previous commit and leaves the running
service untouched. It refuses to run with a dirty working tree.

Check what the running server is on:

```sh
curl <registry>/version
# {"version":"0.1.0","commit":"7455310...","branch":"main"}
```

The landing page footer shows the same commit. To update by hand:
`npm run update` (or `systemctl start mo2reg-update`).

## Profiles — one-command machine setup

A profile is a list of installers, installed in order by one command:

```sh
curl -fsSL https://contabo-louai.tail1640e7.ts.net:8090/bootstrap/dev | bash
```

| Profile | What's in it |
| --- | --- |
| `dev` | Everything: tailscale, docker, opencode, micro, bat, rg, jq, uv, starship, zoxide, lazygit, plus the apt tools |
| `server` | The server set: tailscale, docker, lazygit and the apt tools |
| `minimal` | Just curl, git, fzf, tmux, htop |

Dry-run first — prints every command instead of running it:

```sh
curl -fsSL <registry>/bootstrap/dev | DRY_RUN=1 bash
```

A step that fails is reported and the rest still run; the script exits
non-zero at the end if anything failed.

### Partial profiles

Install only part of a profile — keep the good items, skip the unwanted
ones:

```sh
# Only these items:
curl -fsSL <registry>/bootstrap/dev?only=lazygit,fzf | bash

# Everything except these:
curl -fsSL <registry>/bootstrap/dev?skip=docker,tailscale | bash

# Pick each item interactively (yes/no per item):
curl -fsSL <registry>/bootstrap/dev | INTERACTIVE=1 bash
```

Items are matched by name: `lazygit`, `fzf`, `neovim` for installers;
`bashrc` matches `/dotfiles/.bashrc`. Both `only` and `skip` can be
combined; a filter that matches nothing prints a message and exits
non-zero.

Add your own profile in [`registry.config.mjs`](registry.config.mjs):

```js
PROFILES["laptop"] = ["/tailscale", "/opencode", "/fzf", "/neovim"];
```

## Add your own installer

Edit [`registry.config.mjs`](registry.config.mjs) — no code changes needed:

```js
// A redirect to an upstream installer:
REDIRECTS["/mytool"] = "https://example.com/install-mytool";

// A full install script (served as text/x-shellscript):
SCRIPTS["/mytool"] = { body: `#!/usr/bin/env bash\n...` };

// An apt package (also reachable as /apt/<pkg>):
APT_PACKAGES.add("mytool");
```

New entries show up automatically in `/`, `/list`, and the `/install` menu.

## Security model — read this before exposing it

This serves scripts that people pipe straight into bash. There is **no
authentication by design**: the only access control is the network it
listens on.

- **Keep it on a private network** (localhost + Tailscale Serve, or a VPN).
  Do not put it on the public internet. Anyone who can reach it can make
  your machines run scripts and install any apt package via `/apt/<pkg>`.
- **You trust the server, not the scripts it points at.** Redirects go to
  upstream installers (opencode.ai, getmic.ro, webi.sh) — those run their
  code on your machine, mo2reg just hands you the link.
- **Downloads are verified where possible.** The lazygit installer checks
  the downloaded tarball against the release's `checksums.txt` (SHA-256)
  and refuses to install on mismatch or when no checker (`sha256sum` /
  `shasum`) is available. Redirects, by contrast, hand you the upstream
  installer's own script — see the next point.
- **No rate limiting.** It is a single-file server for personal use; if you
  expose it more widely, put something in front of it.

## License

MIT — see [LICENSE](LICENSE).
