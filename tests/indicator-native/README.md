# Local-only native indicator fixture, v148
This is a synthetic browser entry-point probe, NOT actual owner/mobile profile verification. It deliberately does not boot the Forge account application or contact its auth, profile, market or trading endpoints. No vendor library files are packaged. A read-only local Vite middleware GETs public static Charting Library assets from the user-authorized existing Forge path only, proxies same-origin to localhost, rejects non-GET/path traversal, and holds a bounded in-memory cache. No changes on the server.

Requirements: exact v147 core checkout plus combined v148 source patch applied; repo Node >=22 and dependencies already installed (pnpm install in the isolated checkout if needed), curl executable on PATH (Windows curl.exe supported), current local browser. Optional Python Playwright may automate local-only browser verification but isn't required. Do not copy this fixture onto the production site or publish the vendor assets.

From exact patched checkout:

    pnpm exec vite --config tests/indicator-native/vite.config.ts

Vite listens on 127.0.0.1:5197 only. Open these in local test Chrome (not live Forge):

- Desktop Dev: http://127.0.0.1:5197/tests/indicator-native/harness.html?site=dev
- Mobile Product: http://127.0.0.1:5197/tests/indicator-native/harness.html?site=product&mobile=1

For mobile resize browser viewport ~390x800 or use responsive test mode. The test changes local URL history only to emulate Dev/Product gating, uses deterministic synthetic candles and in-memory storage, loads the native chart, opens the intercepted native indicator picker and favorites, then attempts all listed studies one at a time (removing only IDs created by the test). JSON report is visible below the chart; copy report when status DONE or ERROR. No real user drawings exist in fixture. For automated tests, page window.__indicatorHarnessReport exposes same synthetic result. Stop local Vite with Ctrl+C on completion.

Expected results: status DONE, vendor list from native library, 19 custom expected in Dev and 4 in Product, visible picker and favorites; actual create success/failure per vendor capability and hide/show observations. Any failure or unregistered intended custom entry is an outstanding native release gate. All built-in catalog entries checked too; proprietary vendor may not support some names in its licensed build. Fix against observed native names or show error, do not invent availability. This fixture is not a test of saved owner layouts, calculations on real feed candles, private assistant overlay, or account auth.

Local worker attempted actual runtime: public vendor charting_library.js HEAD returned HTTP 200, Vite localhost fixture started, but Chromium wrapper pointed to a missing executable, isolated Playwright headless browser download returned HTTP403, cloud Browser couldn't reach local container port (connection refused). No native result claimed. This fixture is provided for owner-approved computer with a functioning browser.
