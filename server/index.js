/**
 * Handoff Relay Server
 * 
 * Bridges an agent's browser (via CDP) to a human solver (via WebSocket).
 * 
 * Flow:
 * 1. Agent SDK connects via WebSocket, sends CDP endpoint + metadata
 * 2. Server creates a solve session with a short-lived URL
 * 3. Server sends notification (Discord webhook) to human
 * 4. Human opens solve URL → web client connects via WebSocket
 * 5. Server streams screenshots from agent's browser to human
 * 6. Human's clicks/keystrokes relay back to agent's browser
 * 7. Human clicks "Done" or challenge auto-detected as solved
 * 8. Server signals agent SDK to resume
 */

const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const http = require('http');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const CDP = require('chrome-remote-interface');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Active sessions: sessionId → session data
const sessions = new Map();

// Serve the solve page (web client)
app.use('/static', express.static(path.join(__dirname, '..', 'client')));

app.get('/solve/:sessionId', (req, res) => {
  const session = sessions.get(req.params.sessionId);
  if (!session) {
    return res.status(404).send('Session expired or not found.');
  }
  res.sendFile(path.join(__dirname, '..', 'client', 'solve.html'));
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', sessions: sessions.size });
});

// API: Get session info
app.get('/api/session/:sessionId', (req, res) => {
  const session = sessions.get(req.params.sessionId);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }
  res.json({
    id: session.id,
    message: session.message,
    status: session.status,
    createdAt: session.createdAt,
  });
});

/**
 * WebSocket protocol:
 * 
 * Agent SDK sends:
 *   { type: "create_session", cdpHost, cdpPort, message, webhook }
 *   
 * Human client sends:
 *   { type: "join_session", sessionId }
 *   { type: "mouse_event", x, y, type: "click"|"move", button }
 *   { type: "key_event", key, type: "keyDown"|"keyUp"|"char" }
 *   { type: "scroll_event", deltaX, deltaY }
 *   { type: "done" }
 * 
 * Server sends to human:
 *   { type: "screenshot", data: base64, width, height }
 *   { type: "session_info", message, status }
 * 
 * Server sends to agent:
 *   { type: "session_created", sessionId, solveUrl }
 *   { type: "human_connected" }
 *   { type: "solved" }
 *   { type: "timeout" }
 */

wss.on('connection', (ws) => {
  let role = null; // 'agent' or 'human'
  let sessionId = null;

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON' }));
      return;
    }

    // Agent creates a session
    if (msg.type === 'create_session') {
      role = 'agent';
      sessionId = uuidv4().slice(0, 8); // Short ID for URLs

      const session = {
        id: sessionId,
        agentWs: ws,
        humanWs: null,
        cdpHost: msg.cdpHost || 'localhost',
        cdpPort: msg.cdpPort || 9222,
        cdpTargetId: msg.cdpTargetId || null,
        message: msg.message || 'Agent needs help',
        webhook: msg.webhook || null,
        status: 'waiting', // waiting → connected → solved → expired
        createdAt: Date.now(),
        cdpClient: null,
        screenshotInterval: null,
        timeout: msg.timeout || 300000, // 5 min default
      };

      sessions.set(sessionId, session);

      const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;
      const solveUrl = `${baseUrl}/solve/${sessionId}`;

      // Connect to agent's browser via CDP
      try {
        const cdpOptions = { host: session.cdpHost, port: session.cdpPort };
        if (session.cdpTargetId) {
          cdpOptions.target = session.cdpTargetId;
        }
        session.cdpClient = await CDP(cdpOptions);
        await session.cdpClient.Page.enable();
        await session.cdpClient.Input.enable();
        console.log(`[${sessionId}] CDP connected to ${session.cdpHost}:${session.cdpPort}`);
      } catch (e) {
        console.error(`[${sessionId}] CDP connection failed:`, e.message);
        ws.send(JSON.stringify({ type: 'error', error: `CDP connection failed: ${e.message}` }));
        sessions.delete(sessionId);
        return;
      }

      // Send session info back to agent
      ws.send(JSON.stringify({
        type: 'session_created',
        sessionId,
        solveUrl,
      }));

      // Send notification to human
      if (session.webhook) {
        sendWebhookNotification(session.webhook, session.message, solveUrl, sessionId);
      }

      // Set timeout
      setTimeout(() => {
        const s = sessions.get(sessionId);
        if (s && s.status !== 'solved') {
          s.status = 'expired';
          if (s.agentWs?.readyState === WebSocket.OPEN) {
            s.agentWs.send(JSON.stringify({ type: 'timeout' }));
          }
          cleanupSession(sessionId);
        }
      }, session.timeout);

      console.log(`[${sessionId}] Session created: "${session.message}" → ${solveUrl}`);
    }

    // Human joins a session
    else if (msg.type === 'join_session') {
      role = 'human';
      sessionId = msg.sessionId;
      const session = sessions.get(sessionId);

      if (!session) {
        ws.send(JSON.stringify({ type: 'error', error: 'Session not found' }));
        return;
      }

      session.humanWs = ws;
      session.status = 'connected';

      // Notify agent
      if (session.agentWs?.readyState === WebSocket.OPEN) {
        session.agentWs.send(JSON.stringify({ type: 'human_connected' }));
      }

      // Send session info to human
      ws.send(JSON.stringify({
        type: 'session_info',
        message: session.message,
        status: 'connected',
      }));

      // Start streaming screenshots
      startScreenshotStream(session);

      console.log(`[${sessionId}] Human connected`);
    }

    // Human sends mouse event
    else if (msg.type === 'mouse_event' && role === 'human') {
      const session = sessions.get(sessionId);
      if (!session?.cdpClient) return;

      try {
        if (msg.action === 'click') {
          await session.cdpClient.Input.dispatchMouseEvent({
            type: 'mousePressed',
            x: msg.x,
            y: msg.y,
            button: msg.button || 'left',
            clickCount: 1,
          });
          await session.cdpClient.Input.dispatchMouseEvent({
            type: 'mouseReleased',
            x: msg.x,
            y: msg.y,
            button: msg.button || 'left',
            clickCount: 1,
          });
        } else if (msg.action === 'move') {
          await session.cdpClient.Input.dispatchMouseEvent({
            type: 'mouseMoved',
            x: msg.x,
            y: msg.y,
          });
        }
      } catch (e) {
        console.error(`[${sessionId}] Mouse event error:`, e.message);
      }
    }

    // Human sends keyboard event
    else if (msg.type === 'key_event' && role === 'human') {
      const session = sessions.get(sessionId);
      if (!session?.cdpClient) return;

      try {
        if (msg.text) {
          // For regular text input
          await session.cdpClient.Input.dispatchKeyEvent({
            type: 'keyDown',
            key: msg.key,
            text: msg.text,
          });
          await session.cdpClient.Input.dispatchKeyEvent({
            type: 'keyUp',
            key: msg.key,
          });
        } else {
          // For special keys (Enter, Tab, etc.)
          await session.cdpClient.Input.dispatchKeyEvent({
            type: 'keyDown',
            key: msg.key,
            code: msg.code || '',
            windowsVirtualKeyCode: msg.keyCode || 0,
          });
          await session.cdpClient.Input.dispatchKeyEvent({
            type: 'keyUp',
            key: msg.key,
            code: msg.code || '',
            windowsVirtualKeyCode: msg.keyCode || 0,
          });
        }
      } catch (e) {
        console.error(`[${sessionId}] Key event error:`, e.message);
      }
    }

    // Human sends scroll event
    else if (msg.type === 'scroll_event' && role === 'human') {
      const session = sessions.get(sessionId);
      if (!session?.cdpClient) return;

      try {
        await session.cdpClient.Input.dispatchMouseEvent({
          type: 'mouseWheel',
          x: msg.x || 0,
          y: msg.y || 0,
          deltaX: msg.deltaX || 0,
          deltaY: msg.deltaY || 0,
        });
      } catch (e) {
        console.error(`[${sessionId}] Scroll error:`, e.message);
      }
    }

    // Human marks as done
    else if (msg.type === 'done' && role === 'human') {
      const session = sessions.get(sessionId);
      if (!session) return;

      session.status = 'solved';
      if (session.agentWs?.readyState === WebSocket.OPEN) {
        session.agentWs.send(JSON.stringify({ type: 'solved' }));
      }
      cleanupSession(sessionId);
      console.log(`[${sessionId}] Solved by human`);
    }
  });

  ws.on('close', () => {
    if (sessionId && role === 'human') {
      const session = sessions.get(sessionId);
      if (session) {
        session.humanWs = null;
        stopScreenshotStream(session);
        console.log(`[${sessionId}] Human disconnected`);
      }
    }
    if (sessionId && role === 'agent') {
      cleanupSession(sessionId);
      console.log(`[${sessionId}] Agent disconnected`);
    }
  });
});

/**
 * Stream screenshots from agent's browser to human's client
 */
function startScreenshotStream(session) {
  if (session.screenshotInterval) return;

  const FPS = 4; // 4 frames per second — balance of smoothness vs bandwidth
  session.screenshotInterval = setInterval(async () => {
    if (!session.cdpClient || !session.humanWs || session.humanWs.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      const { data } = await session.cdpClient.Page.captureScreenshot({
        format: 'jpeg',
        quality: 60,
      });

      session.humanWs.send(JSON.stringify({
        type: 'screenshot',
        data,
        timestamp: Date.now(),
      }));
    } catch (e) {
      // Browser might have navigated or closed
      console.error(`[${session.id}] Screenshot error:`, e.message);
    }
  }, 1000 / FPS);
}

function stopScreenshotStream(session) {
  if (session.screenshotInterval) {
    clearInterval(session.screenshotInterval);
    session.screenshotInterval = null;
  }
}

/**
 * Clean up a session
 */
function cleanupSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return;

  stopScreenshotStream(session);

  if (session.cdpClient) {
    try { session.cdpClient.close(); } catch (e) {}
  }

  if (session.humanWs?.readyState === WebSocket.OPEN) {
    session.humanWs.send(JSON.stringify({ type: 'session_ended' }));
    session.humanWs.close();
  }

  sessions.delete(sessionId);
}

/**
 * Send Discord webhook notification
 */
async function sendWebhookNotification(webhookUrl, message, solveUrl, sessionId) {
  try {
    const body = {
      content: `🧩 **Agent needs help!**\n${message}\n\n👉 **[Tap to solve](${solveUrl})**\n\n_Session: ${sessionId} • Expires in 5 minutes_`,
    };

    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      console.error(`[${sessionId}] Webhook failed: ${res.status}`);
    } else {
      console.log(`[${sessionId}] Notification sent`);
    }
  } catch (e) {
    console.error(`[${sessionId}] Webhook error:`, e.message);
  }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🤝 Handoff Relay Server running on port ${PORT}`);
  console.log(`   Solve pages: http://localhost:${PORT}/solve/:sessionId`);
  console.log(`   Health: http://localhost:${PORT}/health\n`);
});
