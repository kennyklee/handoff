#!/usr/bin/env node
/**
 * Click Server — async HTTP wrapper for cliclick (macOS)
 * 
 * Must run in Terminal.app for Accessibility permissions.
 * 
 * Usage: node click-server.js
 *   curl http://localhost:8787/c:500,400   — click
 *   curl http://localhost:8787/dd:500,400  — mouse down
 *   curl http://localhost:8787/du:500,400  — mouse up
 */

const http = require('http');
const { exec, execSync } = require('child_process');

const PORT = process.env.PORT || 8787;
const CLICLICK = process.env.CLICLICK || '/opt/homebrew/bin/cliclick';

// Focus Chrome once at startup
try { execSync('osascript -e \'tell application "Google Chrome" to activate\'', { timeout: 3000 }); } catch (e) {}

let lastFocus = Date.now();

http.createServer((req, res) => {
  const action = decodeURIComponent(req.url.slice(1));
  if (!action || action === 'favicon.ico') { res.end('ok'); return; }

  // Re-focus Chrome every 10s (not every click)
  if (Date.now() - lastFocus > 10000) {
    lastFocus = Date.now();
    exec('osascript -e \'tell application "Google Chrome" to activate\'', { timeout: 2000 });
  }

  exec(`${CLICLICK} ${action}`, { timeout: 3000 }, (err, stdout) => {
    if (err) {
      console.error(`[click] ERR ${action}: ${err.message}`);
      res.statusCode = 500;
      res.end(err.message);
    } else {
      console.log(`[click] ${action} → ${stdout.trim() || 'ok'}`);
      res.end(stdout.trim());
    }
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Click server on ${PORT}`));
