#!/bin/bash
# Handoff — one-command start/stop for agent-to-human browser relay
# Usage: ./handoff.sh start [url]  — spin everything up, optionally navigate to url
#        ./handoff.sh stop         — tear everything down
#        ./handoff.sh status       — check what's running
#        ./handoff.sh url          — get current tunnel URL

set -e

HANDOFF_DIR="$(cd "$(dirname "$0")" && pwd)"
SSH_KEY="$HOME/.ssh/id_ed25519"
MAC_HOST="kennys-macbook-air"
PIDFILE="/tmp/handoff-pids"
TUNNEL_LOG="/tmp/handoff-tunnel.log"
SERVER_LOG="/tmp/handoff-server.log"

# Chrome bounds (from calibration)
export CHROME_X=22 CHROME_Y=55 CHROME_W=1200 CHROME_H=879
export OFFSET_X=5 OFFSET_Y=8

ssh_mac() { ssh -i "$SSH_KEY" -o ConnectTimeout=5 -o StrictHostKeyChecking=no "jimmy@$MAC_HOST" "$@"; }

save_pid() { echo "$1=$2" >> "$PIDFILE"; }

get_tunnel_url() {
  grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$TUNNEL_LOG" 2>/dev/null | tail -1
}

cmd_start() {
  local NAV_URL="${1:-}"
  echo "🤝 Starting Handoff..."

  # Clean up any previous run
  cmd_stop 2>/dev/null || true
  > "$PIDFILE"

  # 1. Check/start click-server on Mac
  echo "[1/5] Click-server on Mac..."
  local CS_PID=$(ssh_mac "pgrep -f 'node /tmp/click-server.js'" 2>/dev/null || true)
  if [ -n "$CS_PID" ]; then
    # Test if it's responsive
    local CS_OK=$(ssh_mac "curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/c:0,0" 2>/dev/null || echo "000")
    if [ "$CS_OK" = "200" ]; then
      echo "  ✅ Already running (PID $CS_PID)"
    else
      echo "  ⚠️  Running but hung — restarting..."
      ssh_mac "kill $CS_PID" 2>/dev/null || true
      sleep 1
      CS_PID=""
    fi
  fi
  if [ -z "$CS_PID" ]; then
    # Try to start in Terminal.app via osascript
    ssh_mac "osascript -e 'tell application \"Terminal\" to do script \"node /tmp/click-server.js\"' 2>/dev/null" &
    sleep 3
    CS_PID=$(ssh_mac "pgrep -f 'node /tmp/click-server.js'" 2>/dev/null || true)
    if [ -z "$CS_PID" ]; then
      echo "  ❌ Failed to start click-server. Please run manually in Terminal:"
      echo "     node /tmp/click-server.js"
      echo "  Then re-run: ./handoff.sh start"
      exit 1
    fi
    echo "  ✅ Started (PID $CS_PID)"
  fi

  # 2. Check/start Chrome on Mac
  echo "[2/5] Chrome on Mac..."
  local CHROME_PID=$(ssh_mac "pgrep -f 'remote-debugging-port=9222'" 2>/dev/null || true)
  if [ -n "$CHROME_PID" ]; then
    echo "  ✅ Already running"
  else
    ssh_mac "open -a 'Google Chrome' --args --remote-debugging-port=9222 --user-data-dir=/tmp/handoff-chrome 'about:blank'" 2>/dev/null || true
    sleep 3
    CHROME_PID=$(ssh_mac "pgrep -f 'remote-debugging-port=9222'" 2>/dev/null || true)
    if [ -z "$CHROME_PID" ]; then
      echo "  ❌ Failed to start Chrome"
      exit 1
    fi
    echo "  ✅ Started"
  fi

  # 3. SSH tunnels (with autossh-style reconnect via ServerAlive)
  echo "[3/5] SSH tunnels..."
  ssh -i "$SSH_KEY" \
    -L 9222:127.0.0.1:9222 \
    -L 8787:127.0.0.1:8787 \
    -N -f \
    -o ServerAliveInterval=10 \
    -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes \
    -o ConnectTimeout=10 \
    "jimmy@$MAC_HOST" 2>/dev/null
  local SSH_PID=$(pgrep -f "ssh.*-L 9222.*$MAC_HOST" | tail -1)
  save_pid "ssh" "$SSH_PID"
  
  # Wait for tunnels
  sleep 2
  if curl -s --max-time 3 http://127.0.0.1:9222/json > /dev/null 2>&1; then
    echo "  ✅ Tunnels up (PID $SSH_PID)"
  else
    echo "  ❌ CDP tunnel failed"
    exit 1
  fi

  # 4. Relay server
  echo "[4/5] Relay server..."
  cd "$HANDOFF_DIR"
  node server.js > "$SERVER_LOG" 2>&1 &
  local SERVER_PID=$!
  save_pid "server" "$SERVER_PID"
  sleep 2
  
  if curl -s --max-time 2 http://localhost:7777/ > /dev/null 2>&1; then
    echo "  ✅ Running on :7777 (PID $SERVER_PID)"
  else
    echo "  ❌ Server failed to start"
    cat "$SERVER_LOG"
    exit 1
  fi

  # Navigate to URL if provided
  if [ -n "$NAV_URL" ]; then
    echo "  📍 Navigating to: $NAV_URL"
    node -e "
      const WebSocket = require('ws');
      const fetch = require('node-fetch');
      fetch('http://127.0.0.1:9222/json').then(r=>r.json()).then(tabs => {
        const page = tabs.find(t=>t.type==='page');
        if (!page) { console.error('No page'); process.exit(1); }
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        ws.on('open', () => {
          ws.send(JSON.stringify({id:1, method:'Page.navigate', params:{url:'$NAV_URL'}}));
          setTimeout(() => process.exit(0), 2000);
        });
      });
    " 2>/dev/null
  fi

  # 5. Cloudflare tunnel
  echo "[5/5] Cloudflare tunnel..."
  /tmp/cloudflared tunnel --url http://localhost:7777 > "$TUNNEL_LOG" 2>&1 &
  local TUNNEL_PID=$!
  save_pid "tunnel" "$TUNNEL_PID"
  
  # Wait for tunnel URL
  local URL=""
  for i in $(seq 1 15); do
    URL=$(get_tunnel_url)
    if [ -n "$URL" ]; then break; fi
    sleep 1
  done
  
  if [ -n "$URL" ]; then
    echo "  ✅ Tunnel up (PID $TUNNEL_PID)"
    echo ""
    echo "=========================================="
    echo "🤝 Handoff is ready!"
    echo "📱 URL: $URL"
    echo "=========================================="
    echo ""
    # Save URL for quick access
    echo "$URL" > /tmp/handoff-url
  else
    echo "  ❌ Tunnel failed to get URL"
    exit 1
  fi
}

cmd_stop() {
  echo "🛑 Stopping Handoff..."
  
  # Kill local processes
  if [ -f "$PIDFILE" ]; then
    while IFS='=' read -r name pid; do
      if kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null
        echo "  Killed $name (PID $pid)"
      fi
    done < "$PIDFILE"
    rm -f "$PIDFILE"
  fi
  
  # Catch any stragglers
  pkill -f "node.*handoff.*server.js" 2>/dev/null || true
  pkill -f "cloudflared.*7777" 2>/dev/null || true
  pkill -f "ssh.*-L 9222.*$MAC_HOST" 2>/dev/null || true
  
  rm -f /tmp/handoff-url
  echo "  ✅ Stopped"
}

cmd_status() {
  echo "🤝 Handoff Status"
  echo "---"
  
  # SSH tunnel
  if pgrep -f "ssh.*-L 9222" > /dev/null 2>&1; then
    echo "  SSH tunnels: ✅ running"
  else
    echo "  SSH tunnels: ❌ down"
  fi
  
  # Relay server
  if curl -s --max-time 2 http://localhost:7777/ > /dev/null 2>&1; then
    echo "  Relay server: ✅ running"
  else
    echo "  Relay server: ❌ down"
  fi
  
  # Cloudflare tunnel
  local URL=$(get_tunnel_url)
  if [ -n "$URL" ] && pgrep -f cloudflared > /dev/null 2>&1; then
    echo "  Tunnel: ✅ $URL"
  else
    echo "  Tunnel: ❌ down"
  fi
  
  # Click-server on Mac
  if ssh_mac "curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/c:0,0" 2>/dev/null | grep -q 200; then
    echo "  Click-server: ✅ running"
  else
    echo "  Click-server: ❌ down or hung"
  fi
  
  # Chrome on Mac
  if ssh_mac "pgrep -f 'remote-debugging-port=9222'" > /dev/null 2>&1; then
    echo "  Chrome: ✅ running"
  else
    echo "  Chrome: ❌ down"
  fi
}

cmd_url() {
  local URL=$(get_tunnel_url)
  if [ -n "$URL" ]; then
    echo "$URL"
  else
    echo "No active tunnel"
    exit 1
  fi
}

case "${1:-}" in
  start)  cmd_start "${2:-}" ;;
  stop)   cmd_stop ;;
  status) cmd_status ;;
  url)    cmd_url ;;
  *)
    echo "Usage: handoff.sh {start [url]|stop|status|url}"
    echo ""
    echo "  start [url]  — Start all services, optionally navigate Chrome to url"
    echo "  stop         — Stop all services"  
    echo "  status       — Check what's running"
    echo "  url          — Print current tunnel URL"
    exit 1
    ;;
esac
