#!/bin/bash
# EpicTeam core: one command from a fresh Linux server to a team that answers and wakes.
#
#   curl -fsSL https://raw.githubusercontent.com/AlfaBlok/epic-team-core/main/install.sh | sudo bash
#
# It asks for nothing secret on the command line. Your AI sign-in (a Claude token from `claude setup-token`, or an
# Anthropic API key) is typed into a hidden prompt, or read from a file you name in EPICTEAM_AI_KEY_FILE, and kept in
# one file only the team user can read. Without it the console still installs and answers; the first wake waits
# until you add it with `sudo epicteam ai`.
#
# What it touches, and nothing else (the same footprint as connecting your server on epicteam.app): packages from your
# distribution, /opt/epicteam (the code, Node, T3 Code, Claude Code), /etc/epicteam (settings), the `epicteam` user and
# its home (your team's repo, the AI seat), and four systemd units. It never changes your ssh, firewall or update
# settings, never opens a port (the console listens on 127.0.0.1 only) and never sends anything to us.
#
# Settings (all optional, none secret): EPICTEAM_OWNER (your name), EPICTEAM_TEAM (repo name, default "team"),
# EPICTEAM_OBJECTIVE (your first objective), EPICTEAM_PORT (default 8750), EPICTEAM_REF (core branch or tag, default
# main), EPICTEAM_AI_KEY_FILE (a file holding your AI key), EPICTEAM_NO_WAKE=1 (install only).
# Re-running it updates the code and keeps your team, repo and key.
set -euo pipefail

OWNER="${EPICTEAM_OWNER:-Owner}"
TEAM="${EPICTEAM_TEAM:-team}"
OBJECTIVE="${EPICTEAM_OBJECTIVE:-Get my team running: the first wake writes our root spine and its first key results}"
PORT="${EPICTEAM_PORT:-8750}"
REF="${EPICTEAM_REF:-main}"
CORE_URL="${EPICTEAM_CORE_URL:-https://github.com/AlfaBlok/epic-team-core.git}"
SKILL_URL="${EPICTEAM_SKILL_URL:-https://github.com/AlfaBlok/epicspine-skill.git}"
NODE_VERSION="${EPICTEAM_NODE:-22.12.0}"
U=epicteam
H=/home/$U
O=/opt/epicteam
E=/etc/epicteam
T3_PORT=3773
STEP=0

say() { printf '%s\n' "$*"; }
step() { STEP=$((STEP + 1)); printf '\n[%d/9] %s\n' "$STEP" "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
die() { printf '  ✗ %s\n' "$*" >&2; exit 1; }
as_team() { runuser -u "$U" -- env HOME="$H" PATH="$O/bin:$O/node/bin:/usr/local/bin:/usr/bin:/bin" "$@"; }

# ---------- 1. checks ----------
step "Checking this server"
[ "$(id -u)" = 0 ] || die "run it as root: curl -fsSL https://raw.githubusercontent.com/AlfaBlok/epic-team-core/main/install.sh | sudo bash"
[ "$(uname -s)" = Linux ] || die "this installer is for Linux; on macOS follow the README's five-minute steps"
command -v apt-get >/dev/null || die "this installer needs a Debian or Ubuntu server (apt-get)"
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) die "unsupported CPU $(uname -m)" ;; esac
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ "$MEM_MB" -ge 1800 ] || die "it needs at least 2 GB of memory (this server has ${MEM_MB} MB)"
ok "$(. /etc/os-release && echo "$PRETTY_NAME"), $ARCH, ${MEM_MB} MB memory"

# ---------- 2. packages ----------
step "Installing packages (git, Python, build tools)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git ca-certificates python3 jq xz-utils build-essential >/dev/null
ok "packages are in"

# ---------- 3. Node 22, checked against nodejs.org ----------
step "Installing Node $NODE_VERSION"
mkdir -p "$O/bin"
if [ "$("$O/node/bin/node" --version 2>/dev/null)" != "v$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  f="node-v$NODE_VERSION-linux-$ARCH.tar.xz"
  curl -fsSL -o "$tmp/$f" "https://nodejs.org/dist/v$NODE_VERSION/$f"
  (cd "$tmp" && curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" | grep " $f\$" | sha256sum -c - >/dev/null) \
    || die "the Node download did not match nodejs.org's checksum"
  rm -rf "$O/node" && mkdir -p "$O/node" && tar -xJf "$tmp/$f" -C "$O/node" --strip-components=1
  rm -rf "$tmp"
fi
ok "node $("$O/node/bin/node" --version), checksum verified"

# ---------- 4. the team user ----------
step "Making the team user ($U, no admin rights)"
id "$U" >/dev/null 2>&1 || useradd --create-home --home-dir "$H" --shell /bin/bash "$U"
id -nG "$U" | grep -qwE 'sudo|wheel|admin' && die "$U is an admin; remove it from sudo first"
install -d -o root -g "$U" -m 750 "$E"
install -d -o "$U" -g "$U" -m 700 "$H/.claude_seat1" "$H/.config" "$H/.config/epicteam"
install -d -o "$U" -g "$U" -m 755 "$H/github" "$H/.epic-team" "$H/.epic-team/broker" "$H/.epic-team/console"
ok "$U exists, home $H, not in sudo"

# ---------- 5. the core ----------
step "Fetching and building the open core ($REF)"
if [ -d "$O/core/.git" ]; then
  git -C "$O/core" fetch -q --depth 1 origin "$REF" && git -C "$O/core" reset -q --hard FETCH_HEAD
else
  rm -rf "$O/core" && git clone -q --depth 1 --branch "$REF" "$CORE_URL" "$O/core"
fi
chown -R "$U:$U" "$O/core"   # npm builds as the team user, never as root
as_team sh -c "cd '$O/core/console/server' && npm ci --no-audit --no-fund --loglevel=error >/dev/null"
as_team sh -c "cd '$O/core/console/web' && npm ci --no-audit --no-fund --loglevel=error >/dev/null && VITE_API=real npm run -s build >/tmp/epicteam-web-build.log 2>&1" \
  || die "the web build failed; see /tmp/epicteam-web-build.log"
chown -R root:root "$O/core" && chmod -R go-w "$O/core" && chmod 755 "$O/core/dispatcher/"*.py "$O/core/install-wake.sh"
SHA=$(git -C "$O/core" rev-parse --short HEAD)
ok "core $SHA built: console server and web"

# ---------- 6. T3 Code, Claude Code and the EpicSpine skill ----------
step "Installing the agent tools (T3 Code, Claude Code, EpicSpine)"
if ! as_team sh -c 'command -v t3 >/dev/null || test -x "$HOME/.local/bin/t3"'; then
  as_team sh -c 'curl -fsSL https://t3.codes/install.sh | sh >/dev/null 2>&1'
fi
if ! as_team sh -c 'test -x "$HOME/.local/bin/claude"'; then
  as_team bash -c 'curl -fsSL https://claude.ai/install.sh | bash >/dev/null 2>&1'
fi
for b in t3 claude; do
  p=$(readlink -f "$H/.local/bin/$b") || die "$b did not install"
  ln -sf "$p" "$O/bin/$b"
done
if [ -d "$O/epicspine/.git" ]; then git -C "$O/epicspine" pull -q --ff-only; else git clone -q --depth 1 "$SKILL_URL" "$O/epicspine"; fi
for d in "$H/.claude_seat1/skills" "$H/.claude/skills"; do
  install -d -o "$U" -g "$U" "$d" && ln -sfn "$O/epicspine/skill/epic-spine" "$d/epic-spine"
done
# the seat runs Claude Code with the key from one file only the team user reads; a Claude token or an API key
cat > "$O/bin/claude-seat1" <<'SEAT'
#!/bin/sh
export CLAUDE_CONFIG_DIR="$HOME/.claude_seat1"
K="$HOME/.claude_seat1/.ai-key"
if [ -s "$K" ]; then
  v=$(cat "$K")
  case "$v" in sk-ant-oat*) CLAUDE_CODE_OAUTH_TOKEN="$v"; export CLAUDE_CODE_OAUTH_TOKEN ;; *) ANTHROPIC_API_KEY="$v"; export ANTHROPIC_API_KEY ;; esac
fi
exec /opt/epicteam/bin/claude "$@"
SEAT
cat > "$O/bin/epicteam" <<'CLI'
#!/bin/bash
# epicteam status | ai | wake | logs : the few things you do on this server after the install
set -euo pipefail
K=~epicteam/.claude_seat1/.ai-key
case "${1:-status}" in
  status) systemctl --no-pager --lines=0 status epicteam-t3 epicteam-console | grep -E '●|Active' ;
          curl -fsS "http://127.0.0.1:$(sed -n 's/^PORT=//p' /etc/epicteam/console.env)/api/health" >/dev/null && echo "console answers" ;;
  ai)     [ "$(id -u)" = 0 ] || { echo "run: sudo epicteam ai" >&2; exit 1; }
          read -rsp "Paste your Claude token (claude setup-token) or Anthropic API key, then Enter: " v </dev/tty; echo
          [ -n "$v" ] || { echo "nothing saved"; exit 1; }
          umask 077; printf '%s' "$v" > "$K"; chown epicteam:epicteam "$K"; chmod 600 "$K"; unset v
          systemctl restart epicteam-t3; echo "saved; only the epicteam user can read it" ;;
  wake)   exec /opt/epicteam/core/install-wake.sh ;;
  logs)   exec journalctl -u epicteam-console -u epicteam-t3 -n 80 --no-pager ;;
  *)      echo "usage: epicteam status|ai|wake|logs" >&2; exit 2 ;;
esac
CLI
chmod 755 "$O/bin/claude-seat1" "$O/bin/epicteam"
ln -sf "$O/bin/epicteam" /usr/local/bin/epicteam
ok "t3 $("$O/bin/t3" --version 2>/dev/null | head -1 | awk '{print $2}'), claude $(as_team "$O/bin/claude" --version 2>/dev/null | awk '{print $1}'), EpicSpine skill"

# ---------- 7. your AI, never on the command line ----------
step "Your AI sign-in"
KEY="$H/.claude_seat1/.ai-key"
if [ -s "$KEY" ]; then
  ok "kept the key you saved before"
else
  v=""
  if [ -n "${EPICTEAM_AI_KEY_FILE:-}" ]; then
    [ -r "$EPICTEAM_AI_KEY_FILE" ] || die "EPICTEAM_AI_KEY_FILE is not readable"
    v=$(tr -d '\r\n' < "$EPICTEAM_AI_KEY_FILE")
  elif [ -r /dev/tty ] && [ -w /dev/tty ] && (: </dev/tty) 2>/dev/null; then
    printf '  Paste a Claude token (run `claude setup-token` on any computer) or an Anthropic API key.\n  It is hidden and kept on this server only. Enter to skip: ' >/dev/tty
    read -rs v </dev/tty || v=""
    printf '\n' >/dev/tty
  fi
  if [ -n "$v" ]; then
    (umask 077; printf '%s' "$v" > "$KEY"); chown "$U:$U" "$KEY"; chmod 600 "$KEY"
    ok "saved in one file only $U can read; it is not in any log or command line"
  else
    say "  - no key yet: the console installs and answers; add it later with: sudo epicteam ai"
  fi
  unset v
fi

# ---------- 8. your team's repo and the services ----------
step "Your team's repo and the services"
R="$H/github/$TEAM"
if [ ! -d "$R/.git" ]; then
  as_team mkdir -p "$R/docs/spines"
  as_team git -C "$R" init -q -b main
  as_team git -C "$R" config user.name "$OWNER's EpicTeam"
  as_team git -C "$R" config user.email "team@localhost"
  as_team tee "$R/README.md" >/dev/null <<MD
# $TEAM

$OWNER's team, run by EpicTeam on this server. Objectives and their key results live in epics under docs/spines/,
written the [EpicSpine](https://epicspine.dev) way. The console reads this repo; the team writes back into it.
MD
  as_team tee "$R/AGENTS.md" >/dev/null <<MD
## EpicSpine — always on, every task, every agent
Root spine: docs/spines/root.md. Read its Current State and Operating Learnings before acting.
Integration policy: main-direct.
MD
  as_team git -C "$R" add -A
  as_team git -C "$R" commit -q -m "Start $TEAM: README and the EpicSpine block"
fi
ok "repo $R"

cat > "$E/console.env" <<ENV
HOST=127.0.0.1
PORT=$PORT
NODE_ENV=production
CONSOLE_STATIC_DIR=$O/core/console/web/dist
CONSOLE_DB=$H/.epic-team/console/console.db
CONSOLE_OWNER_NAME=$OWNER
CONSOLE_HOME_REPO=$TEAM
CONSOLE_HOME_WORLD=$TEAM
CONSOLE_CYCLE_ENABLED=true
CONSOLE_MAIN_HOST=local
REPOS_ROOT=$H/github
T3_MCP_URL=http://127.0.0.1:$T3_PORT/mcp
T3_TOKEN_FILE=$H/.config/epicteam/t3token
EPICSPINE_DISPATCHER=$O/core/dispatcher/t3_seat_pool.py
BROKER_HOME=$H/.epic-team/broker
BROKER_CONSOLE_DB=$H/.epic-team/console/console.db
BROKER_HOST_NAME=$(hostname)
BROKER_MAX_SESSIONS=2
DISPATCH_MEM_FLOOR_MB=600
ENV
chmod 640 "$E/console.env"; chgrp "$U" "$E/console.env"

cat > /etc/systemd/system/epicteam-t3.service <<UNIT
[Unit]
Description=EpicTeam: T3 Code, the session host for the team's agents
After=network-online.target
Wants=network-online.target

[Service]
User=$U
Group=$U
WorkingDirectory=$H
EnvironmentFile=$E/console.env
Environment=HOME=$H
Environment=PATH=$O/bin:$O/node/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$O/bin/t3 serve --no-browser --host 127.0.0.1 --port $T3_PORT
UMask=0077
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/epicteam-console.service <<UNIT
[Unit]
Description=EpicTeam console for one team, on 127.0.0.1:$PORT
After=epicteam-t3.service
Wants=epicteam-t3.service

[Service]
User=$U
Group=$U
WorkingDirectory=$O/core/console/server
EnvironmentFile=$E/console.env
Environment=HOME=$H
Environment=PATH=$O/bin:$O/node/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$O/core/console/server/node_modules/.bin/tsx src/index.ts
UMask=0027
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q epicteam-t3.service epicteam-console.service
systemctl restart epicteam-t3.service
# T3 Code: the seat as a provider instance, the team repo as a project, a token for the console
for _ in $(seq 1 60); do curl -fsS -o /dev/null "http://127.0.0.1:$T3_PORT/" 2>/dev/null && break; sleep 1; done
as_team python3 - "$H" "$O" <<'PY'
import json, os, sys
home, opt = sys.argv[1], sys.argv[2]
p = os.path.join(home, ".t3", "userdata", "settings.json")
os.makedirs(os.path.dirname(p), exist_ok=True)
s = json.load(open(p)) if os.path.exists(p) else {}
s.setdefault("providerInstances", {})["claudeAgent_seat1"] = {
    "driver": "claudeAgent", "displayName": "Seat 1", "enabled": True,
    "config": {"binaryPath": opt + "/bin/claude-seat1", "homePath": home + "/.claude_seat1"}}
json.dump(s, open(p, "w"), indent=2)
b = os.path.join(home, ".epic-team", "broker", "seats.json")
d = json.load(open(b)) if os.path.exists(b) else {"beat": 0, "seats": {}}
d["seats"] = {"seat1": {"providerInstanceId": "claudeAgent_seat1"}}
json.dump(d, open(b, "w"), indent=2)
PY
systemctl restart epicteam-t3.service
for _ in $(seq 1 60); do curl -fsS -o /dev/null "http://127.0.0.1:$T3_PORT/" 2>/dev/null && break; sleep 1; done
TOK="$H/.config/epicteam/t3token"
# the console's T3 MCP login: a 30-day token, renewed weekly by a timer (never printed)
as_team env T3_BIN="$O/bin/t3" T3_MCP_URL="http://127.0.0.1:$T3_PORT/mcp" python3 "$O/core/dispatcher/mcp_login.py" full-access "$TOK" >/dev/null \
  || die "T3 Code did not give the console its login; see: journalctl -u epicteam-t3"
cat > /etc/systemd/system/epicteam-t3-token.service <<UNIT
[Unit]
Description=EpicTeam: renew the console's T3 Code login
[Service]
Type=oneshot
User=$U
Environment=HOME=$H
Environment=T3_BIN=$O/bin/t3
Environment=T3_MCP_URL=http://127.0.0.1:$T3_PORT/mcp
ExecStart=/usr/bin/python3 $O/core/dispatcher/mcp_login.py full-access $TOK
UNIT
cat > /etc/systemd/system/epicteam-t3-token.timer <<UNIT
[Unit]
Description=EpicTeam: renew the console's T3 Code login weekly
[Timer]
OnUnitActiveSec=7d
OnBootSec=10min
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable -q --now epicteam-t3-token.timer
as_team "$O/bin/t3" project add "$R" >/dev/null 2>&1 || as_team "$O/bin/t3" project create "$R" >/dev/null 2>&1 || true
systemctl restart epicteam-console.service
for _ in $(seq 1 90); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/health" 2>/dev/null && break; sleep 2; done
curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/health" || die "the console did not answer; see: sudo epicteam logs"
ok "T3 Code on 127.0.0.1:$T3_PORT, console answers on http://127.0.0.1:$PORT"

# ---------- 9. the first wake ----------
step "The first wake"
if [ "${EPICTEAM_NO_WAKE:-}" = 1 ]; then
  say "  - skipped (EPICTEAM_NO_WAKE=1); start it any time with: sudo epicteam wake"
elif [ ! -s "$KEY" ]; then
  say "  - waits for your AI: sudo epicteam ai, then sudo epicteam wake"
else
  EPICTEAM_OBJECTIVE="$OBJECTIVE" "$O/core/install-wake.sh"
fi

say ""
say "EpicTeam is installed (core $SHA)."
say "  Console: http://127.0.0.1:$PORT on this server. From your laptop: ssh -L $PORT:127.0.0.1:$PORT <you>@<this server>, then open http://localhost:$PORT"
say "  Your team's repo: $R"
say "  Later: sudo epicteam status | ai | wake | logs"
