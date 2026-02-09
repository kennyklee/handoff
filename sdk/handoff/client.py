"""
Handoff SDK — Python client for the Handoff relay server.

Connects to the relay server via WebSocket, creates a solve session,
and waits for a human to resolve the challenge.
"""

import asyncio
import json
import logging
from typing import Optional

logger = logging.getLogger("handoff")


class HandoffTimeout(Exception):
    """Raised when the human doesn't solve the challenge in time."""
    pass


class HandoffError(Exception):
    """General Handoff error."""
    pass


class Handoff:
    """
    Human-in-the-loop handoff for browser agents.

    Args:
        relay_url: WebSocket URL of the Handoff relay server (e.g. "ws://localhost:3000")
        webhook: Discord/Slack webhook URL for notifications
        timeout: Seconds to wait for human (default: 300)
    """

    def __init__(
        self,
        relay_url: str = "ws://localhost:3000",
        webhook: Optional[str] = None,
        timeout: int = 300,
    ):
        self.relay_url = relay_url
        self.webhook = webhook
        self.timeout = timeout

    async def request_help(
        self,
        page=None,
        cdp_url: Optional[str] = None,
        cdp_port: int = 9222,
        cdp_host: str = "localhost",
        message: str = "Agent needs help",
        timeout: Optional[int] = None,
    ) -> dict:
        """
        Request human help. Blocks until the human solves the challenge.

        Args:
            page: Playwright Page object. If provided, extracts CDP connection info automatically.
            cdp_url: Direct CDP WebSocket URL (alternative to page)
            cdp_port: CDP port (default: 9222)
            cdp_host: CDP host (default: localhost)
            message: Description shown to human
            timeout: Override timeout for this request

        Returns:
            dict with status ("solved" or "timeout")

        Raises:
            HandoffTimeout: If human doesn't respond in time
            HandoffError: If connection fails
        """
        timeout = timeout or self.timeout

        # Extract CDP info from Playwright page if provided
        if page is not None:
            cdp_info = await self._extract_cdp_info(page)
            cdp_host = cdp_info.get("host", cdp_host)
            cdp_port = cdp_info.get("port", cdp_port)
            target_id = cdp_info.get("targetId")
        else:
            target_id = None

        try:
            import websockets
        except ImportError:
            raise HandoffError(
                "websockets package required. Install with: pip install websockets"
            )

        result = {"status": "pending", "solve_url": None}

        try:
            async with websockets.connect(self.relay_url) as ws:
                # Create session
                create_msg = {
                    "type": "create_session",
                    "cdpHost": cdp_host,
                    "cdpPort": cdp_port,
                    "message": message,
                    "webhook": self.webhook,
                    "timeout": timeout * 1000,  # ms
                }
                if target_id:
                    create_msg["cdpTargetId"] = target_id

                await ws.send(json.dumps(create_msg))

                # Wait for response
                async def listen():
                    async for raw in ws:
                        msg = json.loads(raw)

                        if msg["type"] == "session_created":
                            result["solve_url"] = msg["solveUrl"]
                            result["session_id"] = msg["sessionId"]
                            logger.info(
                                f"🧩 Handoff session created: {msg['solveUrl']}"
                            )

                        elif msg["type"] == "human_connected":
                            logger.info("👤 Human connected — solving...")

                        elif msg["type"] == "solved":
                            result["status"] = "solved"
                            logger.info("✅ Solved! Agent resuming.")
                            return

                        elif msg["type"] == "timeout":
                            result["status"] = "timeout"
                            logger.warning("⏰ Timeout — human didn't respond.")
                            return

                        elif msg["type"] == "error":
                            raise HandoffError(msg.get("error", "Unknown error"))

                try:
                    await asyncio.wait_for(listen(), timeout=timeout + 5)
                except asyncio.TimeoutError:
                    result["status"] = "timeout"

        except Exception as e:
            if isinstance(e, (HandoffTimeout, HandoffError)):
                raise
            raise HandoffError(f"Connection failed: {e}")

        if result["status"] == "timeout":
            raise HandoffTimeout(
                f"Human didn't solve in {timeout}s. Solve URL was: {result.get('solve_url')}"
            )

        return result

    async def _extract_cdp_info(self, page) -> dict:
        """Extract CDP connection info from a Playwright page object."""
        info = {"host": "localhost", "port": 9222}

        try:
            # Playwright browser has a connection
            browser = page.context.browser
            if hasattr(browser, '_connection'):
                # Try to get the CDP endpoint
                ws_endpoint = getattr(browser, 'ws_endpoint', None)
                if ws_endpoint:
                    # Parse ws://host:port/devtools/browser/...
                    from urllib.parse import urlparse
                    parsed = urlparse(ws_endpoint)
                    info["host"] = parsed.hostname or "localhost"
                    info["port"] = parsed.port or 9222

            # Get target ID for this specific page
            cdp_session = await page.context.new_cdp_session(page)
            target_info = await cdp_session.send("Target.getTargetInfo")
            info["targetId"] = target_info.get("targetInfo", {}).get("targetId")
            await cdp_session.detach()
        except Exception as e:
            logger.warning(f"Could not extract CDP info: {e}")

        return info
