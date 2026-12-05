# Managed by mo2reg — served from the registry, installed by /bootstrap/<profile>.
# Edit the copy in the registry's dotfiles/ directory, re-run the profile.

alias ll='ls -alF'
alias la='ls -A'
alias l='ls -CF'
alias ..='cd ..'
alias ...='cd ../..'

# Only wire up tools that are actually installed.
command -v starship >/dev/null 2>&1 && eval "$(starship init bash)"
command -v zoxide >/dev/null 2>&1 && eval "$(zoxide init bash)"
