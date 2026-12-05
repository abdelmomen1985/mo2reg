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
};

const APT_PACKAGES = new Set(["fzf", "tmux", "htop", "curl", "git", "ripgrep"]);

const LAZYGIT_SCRIPT = `#!/usr/bin/env bash
set -euo pipefail

LAZYGIT_VERSION=$(curl -s "https://api.github.com/repos/jesseduffield/lazygit/releases/latest" | grep -Po '"tag_name": *"v\\K[^"]*')
OS=$(uname -s)
ARCH=$(uname -m)

case "$OS" in
  Linux)  OS_NAME="Linux" ;;
  Darwin) OS_NAME="Darwin" ;;
  *) echo "Unsupported OS: $OS"; exit 1 ;;
esac

case "$ARCH" in
  x86_64)  ARCH_NAME="x86_64" ;;
  aarch64|arm64) ARCH_NAME="arm64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

URL="https://github.com/jesseduffield/lazygit/releases/download/v\${LAZYGIT_VERSION}/lazygit_\${LAZYGIT_VERSION}_\${OS_NAME}_\${ARCH_NAME}.tar.gz"
echo "Installing lazygit v\${LAZYGIT_VERSION}..."

curl -fsSL "$URL" -o "$TMP_DIR/lazygit.tar.gz"
tar -xzf "$TMP_DIR/lazygit.tar.gz" -C "$TMP_DIR" lazygit

INSTALL_DIR="\${INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$INSTALL_DIR"
install -m 755 "$TMP_DIR/lazygit" "$INSTALL_DIR/lazygit"

echo "Installed to $INSTALL_DIR/lazygit"
`;

const SCRIPTS = {
  "/lazygit": {
    body: LAZYGIT_SCRIPT,
  },
};

export { REDIRECTS, APT_PACKAGES, SCRIPTS };
