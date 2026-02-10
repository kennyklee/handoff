#!/usr/bin/env node
/**
 * Click Server — HTTP wrapper for cliclick (macOS)
 * 
 * Runs on the Mac in Terminal to inherit Accessibility permissions.
 * Accepts cliclick commands via HTTP GET requests.
 * 
 * Usage:
 *   node click-server.js
 *   # → Click server on 8787
 *   
 *   curl http://localhost:8787/c:500,400    # click at (500,400)
 *   curl http://localhost:8787/dd:500,400   # mouse down
 *   curl http://localhost:8787/du:500,400   # mouse up
 *   curl http://localhost:8787/p:.          # print current position
 * 
 * Auto-focuses Chrome before click/hold actions.
 */

const http = require('http');
const { execSync } = require('child_process');

const PORT = process.env.PORT || 8787;
const CLICLICK = process.env.CLICLICK || '/opt/homebrew/bin/cliclick';

http.createServer((req, res) => {
  const action = decodeURIComponent(req.url.slice(1));
  if (!action || action === 'favicon.ico') {
    res.end('ok');
    return;
  }

  try {
    // Focus Chrome before click/hold actions
    if (action.startsWith('dd:') || action.startsWith('c:')) {
      try {
        execSync('osascript -e \'tell application "Google Chrome" to activate\'', { timeout: 2000 });
      } catch (e) { /* Chrome may not be running */ }
    }

    const result = execSync(`${CLICLICK} ${action}`, { timeout: 3000 }).toString().trim();
    console.log(`[click] ${action} → ${result}`);
    res.end(result);
  } catch (e) {
    console.error(`[click] ERROR: ${action} — ${e.message}`);
    res.statusCode = 500;
    res.end(e.message);
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Click server on ${PORT}`);
});
