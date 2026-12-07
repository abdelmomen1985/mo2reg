// mo2reg configuration — edit this file to add your own installers.
//
// - REDIRECTS: short path -> upstream installer URL (served as a 302).
// - APT_PACKAGES: packages available as `/name`, plus any `/apt/<pkg>`.
// - SCRIPTS: path -> full install script served as text/x-shellscript.
//   Add a script here and it shows up in `/`, `/list` and `/install`.
//   Keep scripts self-contained: they are piped straight into bash.

const REDIRECTS = {
  "/opencode": "https://opencode.ai/install",
  "/micro": "https://getmic.ro",
  "/bat": "https://webi.sh/bat",
  "/rg": "https://webi.sh/rg",
  "/jq": "https://webi.sh/jq",
  "/tailscale": "https://tailscale.com/install.sh",
  "/docker": "https://get.docker.com",
  "/uv": "https://astral.sh/uv/install.sh",
  "/starship": "https://starship.rs/install.sh",
  "/zoxide": "https://webi.sh/zoxide",
};

const APT_PACKAGES = new Set(["fzf", "tmux", "htop", "curl", "git", "ripgrep", "neovim", "unzip", "wget"]);

const LAZYGIT_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

LAZYGIT_VERSION=$(curl -s "https://api.github.com/repos/jesseduffield/lazygit/releases/latest" | grep -Po '"tag_name": *"v\\K[^"]*')
OS=$(uname -s)
ARCH=$(uname -m)

case "$OS" in
  Linux)  OS_NAME="linux" ;;
  Darwin) OS_NAME="darwin" ;;
  *) echo "Unsupported OS: $OS"; exit 1 ;;
esac

case "$ARCH" in
  x86_64)  ARCH_NAME="x86_64" ;;
  aarch64|arm64) ARCH_NAME="arm64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

FILE="lazygit_\${LAZYGIT_VERSION}_\${OS_NAME}_\${ARCH_NAME}.tar.gz"
URL="https://github.com/jesseduffield/lazygit/releases/download/v\${LAZYGIT_VERSION}/$FILE"
echo "Installing lazygit v\${LAZYGIT_VERSION}..."

CHECKSUMS_URL="https://github.com/jesseduffield/lazygit/releases/download/v\${LAZYGIT_VERSION}/checksums.txt"
curl -fsSL "$URL" -o "$TMP_DIR/$FILE"
curl -fsSL "$CHECKSUMS_URL" -o "$TMP_DIR/checksums.txt"

if command -v sha256sum >/dev/null 2>&1; then
  CHECK_CMD="sha256sum -c -"
elif command -v shasum >/dev/null 2>&1; then
  CHECK_CMD="shasum -a 256 -c -"
else
  echo "No SHA-256 checker found (need sha256sum or shasum); refusing to install unverified." >&2
  exit 1
fi
(cd "$TMP_DIR" && grep -F "$FILE" checksums.txt | $CHECK_CMD) || { echo "Checksum verification failed for $FILE" >&2; exit 1; }
echo "Checksum verified."
tar -xzf "$TMP_DIR/$FILE" -C "$TMP_DIR" lazygit

INSTALL_DIR="\${INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$INSTALL_DIR"
install -m 755 "$TMP_DIR/lazygit" "$INSTALL_DIR/lazygit"

echo "Installed to $INSTALL_DIR/lazygit"
`;

const BUN_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

BUN_VERSION=$(curl -s "https://api.github.com/repos/oven-sh/bun/releases/latest" | grep -Po '"tag_name": *"bun-v\\K[^"]*')
OS=$(uname -s)
ARCH=$(uname -m)

case "$OS" in
  Linux)  OS_NAME="linux" ;;
  Darwin) OS_NAME="darwin" ;;
  *) echo "Unsupported OS: $OS"; exit 1 ;;
esac

case "$ARCH" in
  x86_64)  ARCH_NAME="x64" ;;
  aarch64|arm64) ARCH_NAME="aarch64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

# musl-based distros (Alpine etc.) need the -musl build on Linux.
SUFFIX=""
if [ "$OS_NAME" = "linux" ] && ldd --version 2>&1 | grep -qi musl; then
  SUFFIX="-musl"
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

FILE="bun-\${OS_NAME}-\${ARCH_NAME}\${SUFFIX}.zip"
URL="https://github.com/oven-sh/bun/releases/download/bun-v\${BUN_VERSION}/$FILE"
echo "Installing bun v\${BUN_VERSION}..."

CHECKSUMS_URL="https://github.com/oven-sh/bun/releases/download/bun-v\${BUN_VERSION}/SHASUMS256.txt"
curl -fsSL "$URL" -o "$TMP_DIR/$FILE"
curl -fsSL "$CHECKSUMS_URL" -o "$TMP_DIR/SHASUMS256.txt"

if command -v sha256sum >/dev/null 2>&1; then
  CHECK_CMD="sha256sum -c -"
elif command -v shasum >/dev/null 2>&1; then
  CHECK_CMD="shasum -a 256 -c -"
else
  echo "No SHA-256 checker found (need sha256sum or shasum); refusing to install unverified." >&2
  exit 1
fi
(cd "$TMP_DIR" && grep -F "$FILE" SHASUMS256.txt | $CHECK_CMD) || { echo "Checksum verification failed for $FILE" >&2; exit 1; }
echo "Checksum verified."

if command -v unzip >/dev/null 2>&1; then
  unzip -q "$TMP_DIR/$FILE" -d "$TMP_DIR"
elif command -v python3 >/dev/null 2>&1; then
  python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$TMP_DIR/$FILE" "$TMP_DIR"
else
  echo "Need unzip or python3 to extract the bun archive." >&2
  exit 1
fi

BUN_INSTALL="\${BUN_INSTALL:-$HOME/.bun}"
mkdir -p "$BUN_INSTALL/bin"
install -m 755 "$TMP_DIR/bun-\${OS_NAME}-\${ARCH_NAME}\${SUFFIX}/bun" "$BUN_INSTALL/bin/bun"

# Add the bin dir to PATH in shell startup files if not already there.
for RC in "$HOME/.bashrc" "$HOME/.zshrc"; do
  if [ -f "$RC" ] && ! grep -qF "$BUN_INSTALL/bin" "$RC"; then
    {
      echo ""
      echo 'export BUN_INSTALL="'$BUN_INSTALL'"'
      echo 'export PATH="$BUN_INSTALL/bin:$PATH"'
    } >> "$RC"
  fi
done

echo "Installed to $BUN_INSTALL/bin/bun"
"$BUN_INSTALL/bin/bun" --version
`;

const SCRIPTS = {
  "/lazygit": {
    body: LAZYGIT_SCRIPT,
  },
  "/bun": {
    body: BUN_SCRIPT,
  },
};

// PROFILES: name -> installer paths, installed in order by
// /bootstrap/<name>. Add a profile here and it shows up in `/` and
// `/bootstrap`. Entries are any registry path: a redirect, a script,
// an apt package (`/fzf`) or `/apt/<pkg>`.
const PROFILES = {
  dev: [
    "/tailscale", "/docker", "/opencode", "/micro", "/bat", "/rg", "/jq",
    "/uv", "/bun", "/starship", "/zoxide", "/lazygit",
    "/fzf", "/tmux", "/htop", "/curl", "/git", "/ripgrep", "/neovim",
    "/unzip", "/wget",
    "/dotfiles/.bashrc", "/dotfiles/.vimrc", "/dotfiles/.tmux.conf",
    "/dotfiles/.config/starship.toml",
  ],
  server: [
    "/tailscale", "/docker", "/fzf", "/tmux", "/htop", "/curl", "/git",
    "/ripgrep", "/neovim", "/unzip", "/wget", "/lazygit",
    "/dotfiles/.bashrc", "/dotfiles/.tmux.conf",
  ],
  minimal: ["/curl", "/git", "/fzf", "/tmux", "/htop"],
};

export { REDIRECTS, APT_PACKAGES, SCRIPTS, PROFILES };
