#!/usr/bin/env bash
set -euo pipefail

# One-time server setup for the user-level beatpin service. Run as the deploy user.
repo="git@github.com:vkarach/beatpin.git"
dir="$HOME/projects/beatpin"
export PATH="$HOME/.local/bin:$PATH"

mkdir -p "$HOME/projects"
[ -d "$dir/.git" ] || git clone "$repo" "$dir"
cd "$dir"
[ -d .venv ] || python3 -m venv .venv
.venv/bin/pip install -q .

mkdir -p "$HOME/.config/systemd/user"
cp deploy/beatpin.service "$HOME/.config/systemd/user/"
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now beatpin

echo "bootstrap done."
echo "public access (needs sudo once): sudo cp deploy/beatpin.vkarach.com.conf /etc/nginx/conf.d/ && sudo nginx -t && sudo systemctl reload nginx"
echo "DNS: proxied A record beatpin -> server IP in Cloudflare"
