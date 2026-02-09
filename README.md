# 🤝 Handoff

**Human-in-the-loop for AI browser agents.**

Your agent hit a wall — CAPTCHA, 2FA, identity verification. Handoff lets a human step into the browser session, solve the challenge, and step back out. The agent resumes automatically.

> ⚠️ **Early stage / actively developing.** Contributions welcome.

## How It Works

```
Agent browsing → hits CAPTCHA → calls handoff → human gets notification →
taps link → sees live browser → solves challenge → agent resumes
```

1. **Agent** calls `handoff.request_help()` when stuck
2. **Relay server** connects to the agent's browser via CDP and sends a notification
3. **Human** taps the notification link on their phone
4. **Solve page** shows a live view of the browser — human clicks/types to solve
5. **Agent** resumes with the same session (cookies, auth, everything intact)

Total time for the human: ~15 seconds.

## Quick Start

### 1. Start the relay server

```bash
cd server
npm install
npm start
```

### 2. Add to your agent (Python)

```bash
pip install websockets
```

```python
from handoff import Handoff
from playwright.async_api import async_playwright

h = Handoff(
    relay_url="ws://localhost:3000",
    webhook="https://discord.com/api/webhooks/YOUR_WEBHOOK",
)

async with async_playwright() as p:
    browser = await p.chromium.launch(
        headless=False,
        args=["--remote-debugging-port=9222"]
    )
    page = await browser.new_page()
    await page.goto("https://fiverr.com/login")

    # Agent detects it's stuck on a CAPTCHA
    await h.request_help(
        page=page,
        message="CAPTCHA on Fiverr login",
    )
    # ✅ Human solved it — agent continues here
    print("Logged in! Continuing...")
```

### 3. Human receives notification

Discord message: 
> 🧩 **Agent needs help!**  
> CAPTCHA on Fiverr login  
> 👉 [Tap to solve](http://localhost:3000/solve/abc123)

Human taps → sees the browser → solves → done.

## What It Handles

- ✅ CAPTCHAs (reCAPTCHA, hCaptcha, Cloudflare Turnstile)
- ✅ 2FA / MFA codes
- ✅ Identity verification
- ✅ "Press and hold" challenges
- ✅ SMS/email verification
- ✅ Login walls
- ✅ Any visual challenge a human can solve

## Architecture

```
┌─────────────┐     CDP      ┌──────────────┐    WebSocket    ┌─────────────┐
│ Agent's      │◄────────────►│ Relay Server │◄───────────────►│ Human's     │
│ Browser      │              │ (Node.js)    │                 │ Phone       │
└─────────────┘              └──────┬───────┘                 └─────────────┘
                                    │ notification
                                    ▼
                              Discord / Telegram / Webhook
```

## Supported Frameworks

- [Playwright](https://playwright.dev/) (Python + Node.js)
- [Browser Use](https://github.com/browser-use/browser-use)
- [Puppeteer](https://pptr.dev/)
- Any browser with CDP (Chrome DevTools Protocol)

## vs Alternatives

| | Handoff | 2Captcha | CUA | Browserbase |
|---|---|---|---|---|
| Open source | ✅ | ❌ | ✅ | ❌ |
| Any challenge type | ✅ | ❌ (images only) | ✅ | Partial |
| Your own humans | ✅ | ❌ (random workers) | ✅ | ❌ |
| Mobile-friendly | ✅ | ❌ | ❌ | ❌ |
| Self-hostable | ✅ | ❌ | ✅ | ❌ |
| Lightweight | ✅ | ✅ | ❌ (VMs) | ❌ (cloud) |
| Works with any framework | ✅ | Partial | ❌ | Partial |

## Project Structure

```
handoff/
├── server/          # Relay server (Node.js)
│   └── index.js
├── client/          # Solve page (HTML/JS)
│   └── solve.html
├── sdk/             # Python SDK
│   └── handoff/
│       ├── __init__.py
│       └── client.py
└── README.md
```

## License

MIT — Built by [Raccoon Labs](https://raccoonlabs.ai)
