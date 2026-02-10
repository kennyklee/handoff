#!/usr/bin/env node
/**
 * Handoff Relay Server
 * 
 * Streams screenshots from Chrome (CDP) to a phone (WebSocket),
 * relays taps back as OS-level clicks via cliclick on macOS.
 * 
 * Architecture:
 *   Chrome (CDP) ←→ This Server (:7777) ←→ Phone (WebSocket)
 *                         ↕
 *              Click Server (:8787) → cliclick
 * 
 * Env vars:
 *   CDP_HOST/CDP_PORT  — Chrome DevTools (default: localhost:9222)
 *   PORT               — Server port (default: 7777)
 *   FRAME_INTERVAL     — Screenshot interval ms (default: 500)
 *   CLICK_URL          — Click server URL (default: http://127.0.0.1:8787)
 *   CHROME_X/Y/W/H     — Chrome window bounds on screen
 *   OFFSET_X/Y         — Calibration offsets
 */

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const CDP_HOST = process.env.CDP_HOST || 'localhost';
const CDP_PORT = process.env.CDP_PORT || 9222;
const PORT = process.env.PORT || 7777;
const FRAME_INTERVAL = parseInt(process.env.FRAME_INTERVAL) || 500;
const CLICK_URL = process.env.CLICK_URL || 'http://127.0.0.1:8787';
const OFFSET_X = parseInt(process.env.OFFSET_X) || 0;
const OFFSET_Y = parseInt(process.env.OFFSET_Y) || 0;

let chromeX = parseInt(process.env.CHROME_X) || 0;
let chromeY = parseInt(process.env.CHROME_Y) || 0;
let chromeW = parseInt(process.env.CHROME_W) || 1200;
let chromeH = parseInt(process.env.CHROME_H) || 900;
let toolbarH = parseInt(process.env.TOOLBAR_H) || 87;
let pageW = 0, pageH = 0;

// --- Express + WebSocket ---
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
app.use(express.static(path.join(__dirname, 'public')));

// --- Click via cliclick HTTP server ---
function macClick(action) {
  return new Promise((resolve, reject) => {
    http.get(`${CLICK_URL}/${encodeURIComponent(action)}`, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve(d));
    }).on('error', e => { console.error('[MAC]', e.message); reject(e); });
  });
}

// --- Map page coords → Mac screen coords ---
function toScreen(x, y) {
  const contentH = chromeH - toolbarH;
  return {
    sx: Math.round(chromeX + (x / pageW) * chromeW + OFFSET_X),
    sy: Math.round(chromeY + toolbarH + (y / pageH) * contentH + OFFSET_Y),
  };
}

// --- CDP connection ---
async function connectCDP() {
  try {
    const fetch = (await import('node-fetch')).default;
    const targets = await fetch(`http://${CDP_HOST}:${CDP_PORT}/json`).then(r => r.json());
    const page = targets.find(t => t.type === 'page' && !/^(chrome|devtools):/.test(t.url)) 
              || targets.find(t => t.type === 'page');
    if (!page) throw new Error('No page targets');

    console.log(`[CDP] Target: ${(page.title || '(loading)').substring(0, 60)} — ${page.url.substring(0, 60)}`);

    const cdp = new WebSocket(page.webSocketDebuggerUrl);
    let msgId = 1;
    const pending = new Map();

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = msgId++;
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}`)); }, 10000);
      pending.set(id, { resolve: r => { clearTimeout(timeout); resolve(r); }, reject });
      cdp.send(JSON.stringify({ id, method, params }));
    });

    cdp.on('message', raw => {
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id).resolve(msg.result || {});
        pending.delete(msg.id);
      }
    });

    await new Promise((resolve, reject) => { cdp.on('open', resolve); cdp.on('error', reject); });

    // Get page dimensions
    const layout = await send('Page.getLayoutMetrics');
    pageW = layout.cssVisualViewport?.clientWidth || 1280;
    pageH = layout.cssVisualViewport?.clientHeight || 720;
    console.log(`[CDP] Page: ${pageW}x${pageH}`);

    // Auto-calculate toolbar from page height vs chrome window
    const calc = chromeH - pageH;
    if (calc > 40 && calc < 150) toolbarH = calc;
    console.log(`[MAC] Toolbar: ${toolbarH}px (win=${chromeW}x${chromeH}, page=${pageW}x${pageH})`);

    // --- Screenshot loop ---
    (async function stream() {
      while (cdp.readyState === WebSocket.OPEN) {
        try {
          const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
          try {
            const l = await send('Page.getLayoutMetrics');
            pageW = l.cssVisualViewport?.clientWidth || pageW;
            pageH = l.cssVisualViewport?.clientHeight || pageH;
          } catch (e) {}
          
          const frame = JSON.stringify({ type: 'frame', data, width: pageW, height: pageH });
          for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(frame);
        } catch (e) {
          if (cdp.readyState === WebSocket.OPEN) console.error('[CDP]', e.message);
        }
        await new Promise(r => setTimeout(r, FRAME_INTERVAL));
      }
    })();

    // --- Input handler ---
    wss.on('connection', ws => {
      console.log('[WS] Human connected');
      ws.on('message', async raw => {
        try {
          const evt = JSON.parse(raw);
          if (evt.type === 'click' || evt.type === 'mousedown' || evt.type === 'mouseup') {
            const { sx, sy } = toScreen(evt.x, evt.y);
            const action = evt.type === 'click' ? 'c' : evt.type === 'mousedown' ? 'dd' : 'du';
            console.log(`[INPUT] ${evt.type} (${evt.x},${evt.y}) → (${sx},${sy})`);
            macClick(`${action}:${sx},${sy}`).catch(() => {});
          } else if (evt.type === 'type') {
            for (const ch of evt.text) await send('Input.dispatchKeyEvent', { type: 'char', text: ch });
          } else if (evt.type === 'key') {
            const keys = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27 };
            const k = { key: evt.key, code: evt.key, windowsVirtualKeyCode: keys[evt.key] || 0 };
            await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
          } else if (evt.type === 'navigate') {
            await send('Page.navigate', { url: evt.url });
          }
        } catch (e) { console.error('[INPUT]', e.message); }
      });
      ws.on('close', () => console.log('[WS] Human disconnected'));
    });

    cdp.on('close', () => {
      console.log('[CDP] Disconnected — retrying in 5s');
      setTimeout(connectCDP, 5000);
    });

    console.log(`[HANDOFF] Ready — http://localhost:${PORT}`);
  } catch (e) {
    console.error('[CDP] Failed:', e.message);
    console.log('[CDP] Retrying in 5s...');
    setTimeout(connectCDP, 5000);
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[HANDOFF] Listening on port ${PORT}`);
  connectCDP();
});
