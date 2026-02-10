# 🤝 Handoff

Agent-to-human browser session handoff. When an AI agent hits a CAPTCHA or verification wall, Handoff streams the browser to a human's phone so they can solve it.

## How it works

```
Chrome (CDP) ←→ Relay Server ←→ Phone (WebSocket)
                      ↕
           Click Server → cliclick (OS-level mouse)
```

1. **Relay server** captures screenshots from Chrome via CDP and streams them to the phone
2. **Phone client** shows the page and captures taps/gestures
3. **Click server** translates taps into OS-level mouse events via cliclick (macOS)
4. OS-level events pass behavioral fingerprinting that CDP synthetic events cannot

## Quick start

```bash
# One command to start everything:
./handoff.sh start "https://example.com/captcha-page"

# Check status:
./handoff.sh status

# Get tunnel URL:
./handoff.sh url

# Stop everything:
./handoff.sh stop
```

## Files

| File | What it does |
|------|-------------|
| `server.js` | Relay server — CDP screenshots → WebSocket → phone, phone taps → click server |
| `click-server.js` | HTTP wrapper for cliclick on macOS (must run in Terminal for Accessibility) |
| `public/index.html` | Mobile web client with tap, pan, pinch-to-zoom |
| `public/calibrate.html` | Coordinate calibration tool (10-round tap test) |
| `handoff.sh` | One-command start/stop/status script |

## Architecture

- **Relay server** runs on VPS (or any machine with SSH access to Mac)
- **Click server** runs on Mac in Terminal.app (required for Accessibility permissions)
- **Chrome** runs on Mac with `--remote-debugging-port=9222`
- **SSH tunnels** forward CDP (9222) and click server (8787) from Mac to VPS
- **Cloudflare tunnel** gives the phone a public URL

## CAPTCHAs tested

- ✅ Cloudflare Turnstile
- ✅ reCAPTCHA v2
- ✅ hCaptcha
- ✅ PerimeterX press-and-hold

## Calibration

Run `./handoff.sh start` then navigate to `/calibrate.html`. Tap 10 crosshairs on your phone. The page calculates X/Y offsets to compensate for coordinate mapping drift. Apply via `OFFSET_X` and `OFFSET_Y` env vars.

## Requirements

- macOS with [cliclick](https://github.com/BlueM/cliclick) (`brew install cliclick`)
- Node.js 18+
- Chrome with `--remote-debugging-port=9222`
- SSH access from relay server to Mac

## License

MIT
