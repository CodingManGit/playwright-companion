---
name: playwright-companion
description: "Operational companion for Playwright browser automation and testing. Curates Playwright runtime experience (remote containers, extension relay, CDP, init-script impression protocol) and provides an ephemeral Real-Time in-page overlay annotator (v3.0.0) with stealth expanded-toolbar Alt-peek, orthogonal lifecycle x presence state tracking across dynamic SPA tab switches, three-tier Recycle Bin, latest-first Agent Mailbox API, and DPR-aware viewport cropping. Use instead of Playwright's built-in browser_annotate for in-page annotation, and whenever browser_annotate fails or hangs in extension, remote, container, or headless setups. Not for zero-MCP or SSH-forwarded local/cloud dev servers without Playwright where background CLI wait wakeups are needed (use browser-feedback instead)."
---

# Playwright Companion Skill (`v3.0.0`)

A dedicated operational companion for Playwright browser automation, testing, and live human-in-the-loop debugging. Follows the **Injected × Real-Time / Live** co-working surface pattern: ephemeral in-session triage without heavyweight offline database or synthesis baggage.

---

## Why This Skill Exists

Under standard `@playwright/mcp --extension` and containerized developer setups:
1. **The Native Tool Limitation**: Playwright's built-in `browser_annotate` attempts to spawn an external desktop GUI app window (`playwright-core/lib/entry/dashboardApp.js`) on the backend host machine.
2. **Failure in Remote/Container Environments**: On remote servers, containers, or WSL without a local Chromium GUI or display server, `browser_annotate` crashes (`No chromium-based browser found`) or hangs indefinitely.
3. **The Solution**:
   - **Zero-Token Impression Protocol (`window.__playwright_companion__`)**: Preload via `--init-script` and detect active tools with zero prompt-token injection overhead.
   - **Stealth Real-Time Overlay Annotator (`v3.0.0`)**: Live element-anchored boxes that survive dynamic SPA tab switches (`lifecycle × presence`), stay invisible unless peeking with `Alt` while the toolbar is expanded, and expose a latest-first Agent Mailbox + Recycle Bin.
   - **Deterministic Viewport Cropping**: `scripts/crop_box.py` crops annotated regions cleanly with DPR scaling when visual inspection is needed.

---

## Tool Routing: `overlay_annotator` vs native `browser_annotate`

| | Native `browser_annotate` | Companion `overlay_annotator` (`v3.0.0`) |
|---|---|---|
| Where the user draws | Separate desktop Dashboard window | Directly in the live web page |
| Target | Static screenshot | Live DOM (3-tier Anchor Fingerprint + SPA lazy re-bind) |
| Dynamic SPAs & Scroll | Static snapshot only | Auto-hides off-viewport; survives tab unmount/remount (`detached -> visible`) |
| Output | Annotated image + ARIA snapshot + rects | Latest-first `seq` mailbox, DOM selectors, metadata, page/viewport coords |
| Works in `--extension` / remote / container / headless | No (crashes or hangs) | Yes |

**Routing rules:**
1. In `--extension`, remote, container, WSL-without-display, or headless setups: **never call `browser_annotate`** — use the workflow below.
2. Local headed desktop: prefer `overlay_annotator` whenever element selectors, live SPA state, or incremental triage matter.
3. **Coexistence**: call `hide()` before a native dashboard capture and `show()` afterwards so overlay UI is not baked into the screenshot.
4. **No Playwright / zero-MCP dev server (e.g. remote cloud host over SSH port forwarding)**: use the `browser-feedback` skill (Node HTTP+WS reverse proxy + background CLI `wait` wakeup + reload-persistent `s1` sessions) instead of trying to attach Playwright MCP.

---

## Core Real-Time (`v3.0.0`) Architecture

- **Online Session Boundary (Ephemeral In-Memory)**: Annotations live for the current online debugging session in memory (surviving scrolls, resizes, modal toggles, and internal SPA tab switches/soft routes; clearing cleanly on hard reload or tab close).
- **Orthogonal State Model (`lifecycle × presence`)**:
  - `lifecycle`: `'active' | 'archived' | 'purged'` — controlled **only** by explicit human or agent actions (`archive`, `restore`, `purge`). DOM mutations never auto-archive live notes.
  - `presence`: `'visible' | 'offscreen' | 'detached'` — maintained automatically by `IntersectionObserver`, `ResizeObserver`, `MutationObserver`, and SPA route hooks:
    - Element scrolls out of viewport or parent becomes `display:none`/`0×0` → `offscreen` (box vanishes immediately; restores seamlessly).
    - Element unmounts on internal tab switch or route change → `detached` (stays `active`, zero visual clutter; lazy re-bind via 3-tier Anchor Fingerprints restores `visible` when the user switches back).
- **Stealth-by-Default & `Alt+H` Box Visibility Toggle**:
  - Saved boxes are **hidden by default** so the underlying web app stays clean (only the box currently being drawn or edited renders immediately).
  - **Press `Alt+H`** or click the **eye button** on the expanded toolbar (`!folded && !hidden`) to toggle all boxes matching `lifecycle === 'active' && !hidden && presence === 'visible'` on/off.
  - **Zero Bare-`Alt` Hijack**: Bare `Alt` is never intercepted, and `Alt+H` is only active while the toolbar is expanded, leaving host web app shortcuts untouched when folded or closed.
  - `Alt+A` toggles folded ↔ expanded (or re-summons if closed via `✕`).
- **Three-Tier Recycle Bin (`active -> archived -> purged`)**:
  - Both humans (toolbar/box/drawer UI) and agents (`archiveAnnotation` / `archiveUpToSeq`) can archive completed items with `archivedBy` and `archiveReason`.
  - **Default Retrieval Excludes Archived Items**: `getAnnotations()` and `getViewportAnnotations()` **never return `archived` items** unless callers explicitly pass `includeArchived: true` or `lifecycle: 'archived'`.
  - Toolbar `📋` drawer exposes `Active (N)` (Hide/Unhide, Edit/scroll-into-view, Archive, Archive detached) and `Bin (M)` (Restore, two-step Purge, Empty Bin).

---

## Operational Workflow for Agents

### Step 0: Request User Permission Before Connecting (No Waiting or Polling)
Whenever you want to connect or attach to Playwright (before the first `playwright` MCP call in a session, or after any timeout/disconnection), **do NOT connect blindly, wait, or poll the connection**.

1. **Pend for user confirmation first** using `ask_question` (for example, asking `"Ready for me to connect to the Playwright browser?"` with options like `"(Recommended) Yes, Playwright is ready — connect now"`, `"Hold on, let me start/attach it first"`, and `"Skip browser verification"`).
2. **Proceed only after the user permits**: Only once the user confirms may you call `browser_tabs`, `browser_navigate`, or other `playwright` MCP tools.
3. **Never poll on failure**: If a Playwright tool call fails or times out, stop immediately — do not retry or poll in a loop; ask the user again before re-attempting.

### Step 1: Ensure Browser Tab is Active
```json
{
  "ServerName": "playwright",
  "ToolName": "browser_tabs",
  "Arguments": { "action": "list" }
}
```

### Step 2: Acquire Impression & Check Summary (Zero-Token Detection)
Check whether the companion is already loaded via `--init-script`, and inspect cursor counts before fetching payloads:
```json
{
  "ServerName": "playwright",
  "ToolName": "browser_evaluate",
  "Arguments": {
    "function": "() => window.__playwright_companion__?.modules?.overlay_annotator ? { ready: window.__playwright_companion__.modules.overlay_annotator.ready, version: window.__playwright_companion__.modules.overlay_annotator.version, summary: window.__playwright_companion__.modules.overlay_annotator.ready ? window.__playwright_companion__.modules.overlay_annotator.getSummary() : null } : null"
  }
}
```

- If `modules.overlay_annotator.ready === true`: proceed directly to **Step 4** (or call `setFolded(false)` if the user is about to draw).
- If `null`: run **Step 3**.

### Step 3: Fallback Injection (Only If Not Loaded)
```json
{
  "ServerName": "playwright",
  "ToolName": "browser_evaluate",
  "Arguments": {
    "function": "() => { window.__playwright_companion_autostart__ = 'expanded'; const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/gh/CodingManGit/playwright-companion@main/scripts/overlay_annotator.js'; document.head.appendChild(s); }"
  }
}
```

### Step 4: Read Latest Active Annotations (Inbox Pattern)
Always prefer `getAnnotations()` or incremental `sinceSeq` instead of reading raw globals unconditionally. Default call returns **active items only, newest `seq` first**, automatically excluding the Recycle Bin:

```json
{
  "ServerName": "playwright",
  "ToolName": "browser_evaluate",
  "Arguments": {
    "function": "() => window.__playwright_companion__.modules.overlay_annotator.getAnnotations({ order: 'newest' })"
  }
}
```

Common Agent Mailbox queries:
- **Latest single issue**: `oa.getLatestAnnotation()` (or `{ presence: 'visible' }`)
- **Incremental since last handled `seq`**: `oa.getAnnotations({ sinceSeq: lastSeq })`
- **Only what is on screen right now**: `oa.getAnnotations({ presence: 'visible' })`
- **Inspect Recycle Bin explicitly**: `oa.getAnnotations({ lifecycle: 'archived' })` (or `{ includeArchived: true }`)
- **Mark resolved after fixing**: `oa.archiveAnnotation(id, { by: 'agent', reason: 'fixed alignment' })` or `oa.archiveUpToSeq(lastSeq, { by: 'agent', reason: 'resolved batch' })`

#### Returned Annotation Structure:
```json
[
  {
    "id": "ovl_1793409029419_1",
    "number": 1,
    "seq": 1,
    "createdAt": 1793409029419,
    "updatedAt": 1793409032100,
    "lifecycle": "active",
    "hidden": false,
    "presence": "visible",
    "inViewport": true,
    "routeMatches": true,
    "detachedAt": null,
    "originRoute": "/dashboard?tab=a",
    "box": { "x": 834, "y": 233, "width": 263, "height": 112 },
    "viewportBox": { "x": 834, "y": 233, "width": 263, "height": 112 },
    "viewport": { "width": 1280, "height": 648, "dpr": 2.0 },
    "comment": "Fix misalignment here",
    "elements": [
      {
        "tagName": "button",
        "selector": "[data-testid=\"submit-btn\"]",
        "fingerprint": { "l1Selector": "[data-testid=\"submit-btn\"]", "tagName": "BUTTON", "textPrefix": "Submit" },
        "ariaLabel": "Submit Form",
        "text": "Submit",
        "rect": { "x": 832, "y": 258, "width": 272, "height": 40 }
      }
    ]
  }
]
```

### Step 5: Act Symbolically & Crop Only When Visuals Are Needed
1. Use extracted `selector` directly in Playwright MCP (`browser_click`, code edit, etc.) whenever metadata is clear.
2. For canvas/charts/visual CSS bugs (`presence === 'visible'`), capture `browser_take_screenshot` (`scale: "css"`) and pass `getViewportAnnotations()` JSON (order-independent — picks highest `seq`) to `crop_box.py`:
   ```bash
   uv run --with pillow python <path-to-skill>/scripts/crop_box.py \
     --image /path/to/screenshot.png \
     --json '<annotation_json>' \
     --output /tmp/cropped_box_1.png
   ```
3. **Close the loop**: once the fix is verified, archive processed boxes (`archiveAnnotation(id, { by: 'agent', reason: '...' })`) so they leave the active queue without disappearing from the Bin. Use `hide()` to dismiss UI non-destructively, or `cleanup()` for full teardown.

### Step 6: Event-Driven Async Wait/Wake (`pw-companion.mjs`)
Instead of polling `getSummary()` from the agent loop, run the zero-dependency CLI in a **background terminal** (pairs with `async-wait-wake`). It blocks on `overlay_annotator.waitForUpdate(sinceEventSeq, chunkMs, { events })` via Playwright MCP Streamable HTTP (`--mcp-url` or `PLAYWRIGHT_MCP_URL` **required — no `:8931` default**; read `mcpServers.playwright.url` from your harness MCP config, e.g. `/root/.gemini/config/mcp_config.json`) and exits `0` the instant the user clicks **Send** or presses **`Alt+Q`** (default `--events send`):

```bash
# Inspect current cursors (latestSeq & eventSeq)
node <path-to-skill>/scripts/pw-companion.mjs summary

# Block in background until the user clicks Save (or archives/restores/purges)
node <path-to-skill>/scripts/pw-companion.mjs wait --timeout 1800

# Optional filters
node <path-to-skill>/scripts/pw-companion.mjs wait --since-seq 4 --events saved --chunk-ms 25000

# Archive processed boxes up to seq
node <path-to-skill>/scripts/pw-companion.mjs ack --up-to-seq 4 --reason "fixed"
```

- **Subscriptable API on the page**: `sendToAgent(opts)` emits a `send` event (`trigger: 'button' | 'hotkey' | 'api'`); `waitForUpdate(sinceEventSeq, timeoutMs, { events })` resolves immediately on matching mutation (`send`, `created`, `saved`, `archived`, `restored`, `purged`) or returns `{ timeout: true }` on chunk expiry; `teardown()` resolves pending waiters with `{ timeout: true, tornDown: true }`. If a host binding `window.__pw_companion_emit__` is present, it is also invoked on every mutation.
- **Exit codes**: `0` = event received / success, `1` = error / MCP unreachable / overlay missing, `2` = overlay torn down, `3` = total `--timeout` reached.

---

## Server Setup & Troubleshooting

### Recommended `@playwright/mcp` Multi-Client Sharing Flags
Pass these flags on the host `@playwright/mcp` server so the harness, `pw-companion.mjs`, and `wakit`/`HubDaemon` can share context cleanly without spawning duplicate empty tab groups:
- `--shared-browser-context`: reuse the same browser context across all connected HTTP clients.
- `--session-name "<name>" --session-color <color>`: pin the tab group title and color.
- `--no-tab-group`: disable tab grouping entirely.
- `--resume-session`: reconnect into the existing tab group (with `--extension` and token).
- `--background`: avoid stealing window focus or switching the user's active tab.

> Live-verified `2026-12-20` on `@playwright/mcp` (`:8933/mcp`): with `--shared-browser-context`, the harness MCP client, `pw-companion.mjs`, and `wakit`/`HubDaemon` share the same browser context and tabs. When changing `--port`, **always update `--allowed-hosts` to match** (otherwise requests fail with `HTTP 403`).

### One-Liner `--init-script` Preloading
- **PowerShell**:
  ```powershell
  curl.exe -sSL https://raw.githubusercontent.com/CodingManGit/playwright-companion/main/scripts/overlay_annotator.js -o "$env:TEMP\overlay_annotator.js"; npx @playwright/mcp@latest --extension --port 8933 --host 127.0.0.1 --caps=devtools --shared-browser-context --allowed-hosts "localhost:8933,127.0.0.1:8933,host.docker.internal:8933" --init-script "$env:TEMP\overlay_annotator.js"
  ```
- **Bash**:
  ```bash
  curl -sSL https://raw.githubusercontent.com/CodingManGit/playwright-companion/main/scripts/overlay_annotator.js -o /tmp/overlay_annotator.js && npx @playwright/mcp@latest --extension --port 8933 --host 127.0.0.1 --caps=devtools --shared-browser-context --allowed-hosts "localhost:8933,127.0.0.1:8933,host.docker.internal:8933" --init-script /tmp/overlay_annotator.js
  ```

### Runtime Invariants
1. **Navigation Invariant**: `--init-script` runs on new navigation/reload; pre-existing extension tabs need a reload or Step 3 fallback injection.
2. **Trusted Types CSP**: Never use raw `.innerHTML = '...'` — route HTML templates through `setHTML` (`trustedTypes.createPolicy`) and clear elements with `replaceChildren()` / `textContent`.
3. **`document-start` Deferral**: Defer DOM mounting until `document.body` is available.
4. **MCP Script Caching**: `@playwright/mcp` reads `--init-script` once at daemon startup; restart the MCP server after modifying `overlay_annotator.js` locally (`node --check` first).

### Extension Profile & Token Troubleshooting
1. **Lazy Connection Lifecycle**: `@playwright/mcp --extension` only listens at startup; the extension handshake is triggered when an MCP client first calls a browser tool (e.g. `browser_tabs`).
2. **Non-`Default` Chrome Profile (`Playwright Extension not found in "...\User Data\Default"`)**:
   - `@playwright/mcp` checks `User Data\Default` by default. **Do NOT** pass a profile subfolder to `--user-data-dir` (it appends `\Default`, e.g. `Profile 2\Default`), and **do NOT** symlink/install the extension into `Default` if the user intentionally keeps `Default` isolated.
   - Prompt the user to locate which profile holds extension `mmlmfjhmonkocbjadbfplnigmagldckm` and pass **`--profile-dir-name "<Profile>"`**:
     ```powershell
     Get-ChildItem "$env:LOCALAPPDATA\Google\Chrome\User Data\*\Extensions\mmlmfjhmonkocbjadbfplnigmagldckm" -ErrorAction SilentlyContinue
     # Then launch with: --extension --profile-dir-name "Profile 2" ...
     ```
   - To map `Profile N` to an email/display name on Windows: `(Get-Content "$env:LOCALAPPDATA\Google\Chrome\User Data\Local State" | ConvertFrom-Json).profile.info_cache.PSObject.Properties | Select-Object Name, @{N='ProfileName';E={$_.Value.name}}, @{N='Email';E={$_.Value.user_name}}`.
3. **Token & Stale Session**: `$env:PLAYWRIGHT_MCP_EXTENSION_TOKEN = "..."` is a **host-side** env var for `@playwright/mcp --extension` (not a container client header). Whenever the host MCP server restarts, restart any container relay/daemon holding a stale `Mcp-Session-Id` (`HTTP 404 Not Found`).

---

## Sibling Mode: Collaborative Reading Companion (`reading_companion.js` v1.0.0)

Use **`reading_companion`** instead of `overlay_annotator` for **co-reading documentation, guides, and specs** where annotations should be **visible by default**, support **text-selection floating menus** + **region boxes**, keep **multi-turn `human ↔ agent` threads**, and persist in an **offline `IndexedDB` (`pw_reading_companion`)** + local session folder (`notes.jsonl` + `session.md`).

- **Hot-reload safe**: Re-running `inject` automatically calls the previous instance's `teardown({ keepDb: true })`, swapping UI/listeners/observers/waiters cleanly with zero leaks while preserving `IndexedDB`.
- **Non-destructive highlights**: Renders quote rects via overlay divs (never mutating host SPA text nodes).
- **CLI (`scripts/reading-companion.mjs`)** (requires `PLAYWRIGHT_MCP_URL` or `--mcp-url`):
  ```bash
  # Dynamic mount or hot-reload (keeps IndexedDB)
  node <path-to-skill>/scripts/reading-companion.mjs inject [--expanded]

  # Clean unmount / eject (add --wipe-db to clear IndexedDB)
  node <path-to-skill>/scripts/reading-companion.mjs eject

  # Rehydrate from IndexedDB (or --clear-session / --clear-db)
  node <path-to-skill>/scripts/reading-companion.mjs reset

  # Wait in background for user Ask/Send (Alt+Q)
  node <path-to-skill>/scripts/reading-companion.mjs wait --timeout 1800

  # Reply directly into the live page thread & sync session folder
  node <path-to-skill>/scripts/reading-companion.mjs reply --note-id <id> --text "..." --out <session_dir>

  # Export notes.jsonl + session.md to a session folder
  node <path-to-skill>/scripts/reading-companion.mjs export --out <session_dir>
  ```

---

## Bundled Resources
- `scripts/overlay_annotator.js`: Real-Time multi-box overlay annotator (`v3.0.0`, with `waitForUpdate` subscriptable API).
- `scripts/reading_companion.js`: Persistent collaborative reading companion (`v1.0.0`, text-selection menu, visible-by-default highlights, box mode, `IndexedDB`, multi-turn threads, hot-reload safe `teardown`/`reset`).
- `scripts/pw-companion.mjs`: Zero-dependency Node (`>= 20`) wait/wake CLI (`summary`, `wait`, `ack`) for `overlay_annotator.js`.
- `scripts/reading-companion.mjs`: Zero-dependency Node (`>= 20`) CLI (`inject`, `eject`, `reset`, `summary`, `wait`, `reply`, `resolve`, `export`) for `reading_companion.js`.
- `scripts/loader.js`: Zero-config CDN/eval bootstrap loader for `--init-script`.
- `scripts/crop_box.py`: DPR-aware Pillow cropping utility (`seq`-order independent).
- `scripts/__smoke_test__.html`: Interactive test page covering stealth `Alt`-peek, SPA tab unmount/remount, CSS hidden panels, and scroll offscreen.
