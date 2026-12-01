#!/bin/zsh
# Fait tourner claude-ui en arrière-plan via launchd (LaunchAgent utilisateur) :
# lancé à l'ouverture de session, relancé s'il plante, logs dans ~/Library/Logs/claude-ui/.
#
#   scripts/service.sh install    installe et démarre
#   scripts/service.sh uninstall  arrête et retire
#   scripts/service.sh restart    redémarre (après une mise à jour du code)
#   scripts/service.sh status     état du service
#   scripts/service.sh logs       suit les logs
set -euo pipefail

LABEL=com.claude-ui.server
ROOT=${0:A:h:h}
PLIST=~/Library/LaunchAgents/$LABEL.plist
LOGS=~/Library/Logs/claude-ui
DOMAIN=gui/$(id -u)

install() {
  local node=$(command -v node) || { echo "node introuvable dans le PATH" >&2; exit 1; }
  # launchd démarre avec un PATH minimal : on fige celui qui contient node, claude, uv, espeak-ng.
  local path_dirs="${node:h}:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  mkdir -p "$LOGS" "${PLIST:h}"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$node</string><string>$ROOT/server.js</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$path_dirs</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$LOGS/server.log</string>
  <key>StandardErrorPath</key><string>$LOGS/server.log</string>
</dict>
</plist>
EOF
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "installé : $PLIST (node $node) → http://127.0.0.1:$("$node" --input-type=module -e "import { loadConfig } from '$ROOT/lib/config.js'; console.log(loadConfig('$ROOT').port)")"
}

case ${1:-} in
  install) install ;;
  uninstall) launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true; rm -f "$PLIST"; echo "désinstallé" ;;
  restart) launchctl kickstart -k "$DOMAIN/$LABEL" ;;
  status) launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|pid|last exit code)' ;;
  logs) tail -f "$LOGS/server.log" ;;
  *) echo "usage: $0 install|uninstall|restart|status|logs" >&2; exit 1 ;;
esac
