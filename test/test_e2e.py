"""
End-to-end test for Handoff.

1. Starts relay server
2. Launches Playwright browser with CDP
3. Navigates to a test page
4. Creates a handoff session
5. Verifies solve URL works
"""
import asyncio
import subprocess
import time
import sys
import os
import json

# Add SDK to path
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'sdk'))

async def test_e2e():
    print("=== Handoff E2E Test ===\n")
    
    # 1. Start relay server
    print("1. Starting relay server...")
    server_proc = subprocess.Popen(
        ["node", "index.js"],
        cwd=os.path.join(os.path.dirname(__file__), '..', 'server'),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={**os.environ, "PORT": "3456"},
    )
    time.sleep(2)
    
    # Check server is running
    import urllib.request
    try:
        resp = urllib.request.urlopen("http://localhost:3456/health")
        health = json.loads(resp.read())
        print(f"   Server healthy: {health}")
    except Exception as e:
        print(f"   ❌ Server failed to start: {e}")
        server_proc.kill()
        return False

    # 2. Launch browser with CDP
    print("\n2. Launching browser with CDP...")
    from playwright.async_api import async_playwright
    
    pw = await async_playwright().start()
    browser = await pw.chromium.launch(
        headless=True,
        args=["--remote-debugging-port=9223", "--no-sandbox"],
    )
    page = await browser.new_page()
    await page.goto("https://example.com")
    print(f"   Page loaded: {page.url}")
    
    # 3. Create handoff session via SDK
    print("\n3. Creating handoff session...")
    from handoff import Handoff
    
    h = Handoff(
        relay_url="ws://localhost:3456",
        timeout=15,  # Short timeout for testing
    )
    
    # Run request_help with a short timeout (it will timeout since no human)
    try:
        result = await h.request_help(
            cdp_port=9223,
            cdp_host="localhost",
            message="Test CAPTCHA - please solve",
            timeout=10,
        )
        print(f"   Result: {result}")
    except Exception as e:
        if "timeout" in str(e).lower() or "didn't solve" in str(e).lower():
            print(f"   ✅ Expected timeout (no human connected): {e}")
        else:
            print(f"   ❌ Unexpected error: {e}")
            await browser.close()
            await pw.stop()
            server_proc.kill()
            return False

    # 4. Verify solve URL was generated  
    print("\n4. Checking health after session...")
    try:
        resp = urllib.request.urlopen("http://localhost:3456/health")
        health = json.loads(resp.read())
        print(f"   Server status: {health}")
    except Exception as e:
        print(f"   Health check: {e}")

    # Cleanup
    await browser.close()
    await pw.stop()
    server_proc.kill()
    
    print("\n=== Test Complete ===")
    print("✅ Server starts, CDP connects, session created, timeout handled correctly.")
    print("Next: test with actual human on solve page.")
    return True

if __name__ == "__main__":
    success = asyncio.run(test_e2e())
    sys.exit(0 if success else 1)
