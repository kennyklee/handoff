# 🤝 Handoff

**Agent-to-human browser session handoff for AI agents.**

Your agent hit a wall — CAPTCHA, 2FA, identity verification. Handoff lets a human step into the browser session from their phone, solve the challenge, and step back out. The agent resumes automatically.

> ⚠️ **MVP / actively developing.** Works end-to-end. Contributions welcome.

## What It Does

```
Agent browsing → hits CAPTCHA → triggers handoff → human gets link →
opens on phone → sees live browser → solves challenge → agent resumes
```

**Proven:** Successfully passed a PerimeterX "Press & Hold" CAPTCHA on Fiverr via phone-to-Mac browser control.

## How It Works

1. **Screenshots** stream from Chrome (via CDP) to a mobile web client over WebSocket
2. **Taps/clicks** are sent back as **OS-level mouse events** via [cliclick](https://github.com/BlueM/cliclick) (macOS)
3. **Keyboard input** goes through CDP (for speed)
4. **Press-and-hold** uses real `mousedown`/`mouseup` via cliclick — passes behavioral fingerprinting that rejects synthetic CDP events

### Why OS-level Input?

CDP's `Input.dispatchMouseEvent` produces `isTrusted: true` events, but advanced bot detection (PerimeterX, Cloudflare) analyzes behavioral signals that synthetic events can't replicate. OS-level mouse events from cliclick are indistinguishable from real user input.

## Architecture

```
┌─────────────┐     CDP      ┌──────────────┐    WebSocket    ┌─────────────┐
│ Chrome       │◄────────────►│ Relay Server │◄───────────────►│ Human's     │
│ (on Mac)     │              │ (Node.js)    │                 │ Phone       │
└─────────────┘              └──────┬───────┘                 └─────────────┘
                                    │ HTTP
                              ┌─────▼──────┐
                              │ Click Server│ → cliclick (OS-level mouse)
                              │ (on Mac)    │
                              └────────────┘
```

## Quick Start

### Prerequisites

- **macOS host** with Chrome and [cliclick](https://github.com/BlueM/cliclick) (`brew install cliclick`)
- **Node.js** 18+
- cliclick needs **Accessibility permission** (System Settings → Privacy & Security → Accessibility)

### 1. Start Chrome with CDP

```bash
# On Mac — fresh profile with remote debugging
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/handoff-chrome \
  https://example.com
```

### 2. Start the click server (on Mac, in Terminal)

```bash
node /path/to/handoff/click-server.js
# → Click server on 8787
```

The click server must run from Terminal (not SSH) to inherit Accessibility permissions.

### 3. Start the relay server

```bash
# If running remotely, tunnel CDP and click server first:
# ssh -L 9222:localhost:9222 -L 8787:localhost:8787 user@mac-host

cd handoff
npm install
CDP_HOST=127.0.0.1 CDP_PORT=9222 node server.js
# → [HANDOFF] Ready — http://localhost:7777
```

### 4. Expose to your phone

```bash
# Option A: Cloudflare quick tunnel (no account needed)
cloudflared tunnel --url http://localhost:7777

# Option B: Tailscale serve (if on same tailnet)
tailscale serve http://localhost:7777
```

### 5. Open on phone and solve!

Open the URL on your phone. You'll see the browser. Tap to click, type in the input bar, use key buttons for Enter/Tab/etc.

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CDP_HOST` | `localhost` | Chrome DevTools Protocol host |
| `CDP_PORT` | `9222` | Chrome DevTools Protocol port |
| `PORT` | `7777` | Relay server port |
| `FRAME_INTERVAL` | `500` | Screenshot interval (ms) |
| `CLICK_URL` | `http://127.0.0.1:8787` | cliclick HTTP server URL |
| `MAC_HOST` | `kennys-macbook-air` | macOS hostname (for AppleScript) |
| `SSH_KEY` | `~/.ssh/id_ed25519` | SSH key for Mac commands |

## What It Handles

- ✅ CAPTCHAs (reCAPTCHA, hCaptcha, Cloudflare Turnstile)
- ✅ PerimeterX "Press & Hold" challenges
- ✅ 2FA / MFA codes
- ✅ Identity verification
- ✅ Login walls
- ✅ Any visual challenge a human can solve

## Limitations (MVP)

- **macOS only** (cliclick is macOS-specific; Linux support via xdotool planned)
- **Desktop view on phone** (mobile emulation causes coordinate issues — v2 fix planned)
- **Single session** (no multi-user/auth yet)
- **Click server must run from Terminal** (SSH sessions lack Accessibility permissions)
- **No auto-notification** (human needs the URL; Discord/Telegram integration planned)

## Project Structure

```
handoff/
├── server.js           # Relay server — CDP screenshots + WebSocket + cliclick
├── public/
│   └── index.html      # Mobile web client
├── click-server.js     # cliclick HTTP wrapper (runs on Mac)
├── package.json
└── README.md
```

## Roadmap

- [ ] Python SDK: `handoff.request_help()` one-liner for agents
- [ ] Discord/Telegram notifications when agent needs help
- [ ] Mobile-optimized view (responsive emulation without coordinate drift)
- [ ] Linux support (xdotool)
- [ ] Session management (auth, timeout, auto-return to agent)
- [ ] Multi-agent support

## License

MIT — Built by [Raccoon Labs](https://raccoonlabs.ai)
