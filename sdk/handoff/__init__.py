"""
Handoff — Human-in-the-loop for AI browser agents.

Usage:
    from handoff import Handoff

    h = Handoff(relay_url="ws://localhost:3000", webhook="https://discord.com/api/webhooks/...")
    
    # When your agent gets stuck:
    await h.request_help(
        page=page,  # Playwright page object
        message="CAPTCHA on Fiverr",
    )
    # Blocks until human solves it, then your agent continues.
"""

from .client import Handoff

__version__ = "0.1.0"
__all__ = ["Handoff"]
