#!/usr/bin/env node
/**
 * Handoff — Agent-to-Human Browser Session Handoff
 * 
 * Streams screenshots from a Chrome browser (via CDP) to a mobile web client,
 * and relays user input back as OS-level mouse events (via cliclick on macOS)
 * or CDP keyboard events.
 * 
 * This enables humans to solve CAPTCHAs and other verification challenges
 * that synthetic CDP events cannot pass.
 * 
 * Architecture:
 *   Chrome (CDP:9222) ←→ Relay Server (:7777) ←→ Human's Phone (WebSocket)
 *                                ↕
 *                    Click Server (:8787) → cliclick (OS-level mouse)
 * 
 * Environment variables:
 *   CDP_HOST          - Chrome DevTools host (default: localhost)
 *   CDP_PORT          - Chrome DevTools port (default: 9222)
 *   PORT              - Server port (default: 7777)
 *   FRAME_INTERVAL    - Screenshot interval in ms (default: 500)
 *   CLICK_URL         - cliclick HTTP server URL (default: http://127.0.0.1:8787)
 *   MAC_HOST          - macOS hostname for AppleScript (default: kennys-macbook-air)
 *   SSH_KEY           - SSH key path for Mac commands (default: ~/.ssh/id_ed25519)
 */

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { exec } = require('child_process');

// --- Config ---
const CDP_HOST = process.env.CDP_HOST || 'localhost';
const CDP_PORT = process.env.CDP_PORT || 9222;
const PORT = process.env.PORT || 7777;
const FRAME_INTERVAL = parseInt(process.env.FRAME_INTERVAL) || 500;
const CLICK_URL = process.env.CLICK_URL || 'http://127.0.0.1:8787';
const OFFSET_X = parseInt(process.env.OFFSET_X) || 0;
const OFFSET_Y = parseInt(process.env.OFFSET_Y) || 0;
const MAC_HOST = process.env.MAC_HOST || 'kennys-macbook-air';
const SSH_KEY = process.env.SSH_KEY || '/home/jimmy/.ssh/id_ed25519';

// --- State ---
let cdpClient = null;
let screenWidth = 0;
let screenHeight = 0;
let chromeWindowX = parseInt(process.env.CHROME_X) || 0;
let chromeWindowY = parseInt(process.env.CHROME_Y) || 0;
let chromeWindowW = parseInt(process.env.CHROME_W) || 1200;
let chromeWindowH = parseInt(process.env.CHROME_H) || 900;
let toolbarHeight = parseInt(process.env.TOOLBAR_H) || 87;

// --- Express + WebSocket setup ---
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
app.use(express.static(path.join(__dirname, 'public')));

// --- OS-level click via cliclick HTTP server ---
function macClick(action) {
  return new Promise((resolve, reject) => {
    http.get(`${CLICK_URL}/${encodeURIComponent(action)}`, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve(d));
    }).on('error', reject);
  });
}

// --- Coordinate mapping: screenshot space → Mac screen space ---
function pageToScreen(x, y) {
  const contentH = chromeWindowH - toolbarHeight;
  const propX = x / screenWidth;
  const propY = y / screenHeight;
  const screenX = Math.round(chromeWindowX + propX * chromeWindowW + OFFSET_X);
  const screenY = Math.round(chromeWindowY + toolbarHeight + propY * contentH + OFFSET_Y);
  return { screenX, screenY };
}

// --- Get Chrome window bounds via AppleScript ---
function getChromeBounds() {
  return new Promise((resolve) => {
    const script = `osascript -e '
      tell application "Google Chrome"
        set b to bounds of front window
        return (item 1 of b as text) & "," & (item 2 of b as text) & "," & (item 3 of b as text) & "," & (item 4 of b as text)
      end tell'`;
    const cmd = `ssh -i ${SSH_KEY} jimmy@${MAC_HOST} '${script}'`;
    exec(cmd, { timeout: 5000 }, (err, stdout) => {
      if (!err && stdout.trim()) {
        const [x1, y1, x2, y2] = stdout.trim().split(',').map(Number);
        chromeWindowX = x1;
        chromeWindowY = y1;
        chromeWindowW = x2 - x1;
        chromeWindowH = y2 - y1;
        console.log(`[MAC] Chrome bounds: ${x1},${y1} → ${x2},${y2} (${chromeWindowW}x${chromeWindowH})`);
      }
      resolve();
    });
  });
}

// --- CDP connection and main loop ---
async function connectCDP() {
  try {
    const fetch = (await import('node-fetch')).default;
    const resp = await fetch(`http://${CDP_HOST}:${CDP_PORT}/json`);
    const targets = await resp.json();
    const page = targets.find(t =>
      t.type === 'page' &&
      !t.url.startsWith('chrome-extension://') &&
      !t.url.startsWith('devtools://') &&
      !t.url.startsWith('chrome://')
    ) || targets.find(t => t.type === 'page');

    if (!page) throw new Error('No page targets found');
    console.log(`[CDP] Target: ${page.title || '(loading)'} — ${page.url.substring(0, 60)}`);

    // Connect to CDP WebSocket
    cdpClient = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = msgId++;
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
      pending.set(id, { resolve: (r) => { clearTimeout(timeout); resolve(r); }, reject });
      cdpClient.send(JSON.stringify({ id, method, params }));
    });

    cdpClient.on('message', (data) => {
      const msg = JSON.parse(data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id).resolve(msg.result || {});
        pending.delete(msg.id);
      }
    });

    await new Promise((resolve, reject) => {
      cdpClient.on('open', resolve);
      cdpClient.on('error', reject);
    });

    // Get page dimensions
    const layout = await send('Page.getLayoutMetrics');
    screenWidth = layout.cssVisualViewport?.clientWidth || 1280;
    screenHeight = layout.cssVisualViewport?.clientHeight || 720;
    console.log(`[CDP] Page: ${screenWidth}x${screenHeight}`);

    // Get Chrome window bounds and calculate toolbar offset
    await getChromeBounds();
    const calcToolbar = chromeWindowH - screenHeight;
    // Sanity check — toolbar should be 60-120px
    if (calcToolbar > 40 && calcToolbar < 150) {
      toolbarHeight = calcToolbar;
    } else {
      toolbarHeight = 87; // safe default for macOS Chrome
    }
    console.log(`[MAC] Toolbar: ${toolbarHeight}px (calc=${calcToolbar}, win=${chromeWindowW}x${chromeWindowH}, page=${screenWidth}x${screenHeight})`);

    // --- Screenshot stream ---
    const streamLoop = async () => {
      while (cdpClient?.readyState === WebSocket.OPEN) {
        try {
          const result = await send('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 60,
            fromSurface: true,
          });

          // Update page dimensions (may change on navigation)
          try {
            const l = await send('Page.getLayoutMetrics');
            screenWidth = l.cssVisualViewport?.clientWidth || screenWidth;
            screenHeight = l.cssVisualViewport?.clientHeight || screenHeight;
          } catch (e) { /* ignore */ }

          const payload = JSON.stringify({
            type: 'frame',
            data: result.data,
            width: screenWidth,
            height: screenHeight,
          });

          for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(payload);
          }
        } catch (e) {
          if (cdpClient?.readyState === WebSocket.OPEN) {
            console.error('[CDP] Screenshot error:', e.message);
          }
        }
        await new Promise(r => setTimeout(r, FRAME_INTERVAL));
      }
    };
    streamLoop();

    // --- Input handler ---
    const handleInput = async (msg) => {
      try {
        const evt = JSON.parse(msg);

        switch (evt.type) {
          case 'click': {
            const { screenX, screenY } = pageToScreen(evt.x, evt.y);
            console.log(`[INPUT] Click (${evt.x},${evt.y}) → (${screenX},${screenY})`);
            macClick(`c:${screenX},${screenY}`).catch(e => console.error('[MAC]', e.message));
            break;
          }
          case 'mousedown': {
            const { screenX, screenY } = pageToScreen(evt.x, evt.y);
            console.log(`[INPUT] Hold DOWN (${evt.x},${evt.y}) → (${screenX},${screenY})`);
            macClick(`dd:${screenX},${screenY}`).catch(e => console.error('[MAC]', e.message));
            break;
          }
          case 'mouseup': {
            const { screenX, screenY } = pageToScreen(evt.x, evt.y);
            console.log(`[INPUT] Hold UP (${evt.x},${evt.y}) → (${screenX},${screenY})`);
            macClick(`du:${screenX},${screenY}`).catch(e => console.error('[MAC]', e.message));
            break;
          }
          case 'type': {
            console.log(`[INPUT] Type: "${evt.text}"`);
            for (const char of evt.text) {
              await send('Input.dispatchKeyEvent', { type: 'char', text: char });
            }
            break;
          }
          case 'key': {
            console.log(`[INPUT] Key: ${evt.key}`);
            const keyMap = {
              Enter:     { key: 'Enter',     code: 'Enter',     windowsVirtualKeyCode: 13 },
              Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
              Tab:       { key: 'Tab',       code: 'Tab',       windowsVirtualKeyCode: 9 },
              Escape:    { key: 'Escape',    code: 'Escape',    windowsVirtualKeyCode: 27 },
            };
            const k = keyMap[evt.key] || { key: evt.key, code: evt.key };
            await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
            break;
          }
          case 'navigate': {
            console.log(`[INPUT] Navigate: ${evt.url}`);
            await send('Page.navigate', { url: evt.url });
            break;
          }
          case 'viewport': {
            console.log(`[INPUT] Client: ${evt.width}x${evt.height}`);
            break;
          }
        }
      } catch (e) {
        console.error('[INPUT] Error:', e.message);
      }
    };

    // --- WebSocket connection handler ---
    wss.on('connection', (ws) => {
      console.log('[WS] Human connected');
      ws.on('message', handleInput);
      ws.on('close', () => console.log('[WS] Human disconnected'));
    });

    cdpClient.on('close', () => {
      console.log('[CDP] Disconnected — retrying in 5s');
      cdpClient = null;
      setTimeout(connectCDP, 5000);
    });

    console.log(`[HANDOFF] Ready — http://localhost:${PORT}`);

  } catch (e) {
    console.error('[CDP] Failed:', e.message);
    console.log('[CDP] Retrying in 5s...');
    setTimeout(connectCDP, 5000);
  }
}

// --- Start ---
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[HANDOFF] Listening on port ${PORT}`);
  connectCDP();
});
