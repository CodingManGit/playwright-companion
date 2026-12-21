# Playwright Companion (`playwright-companion`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![jsDelivr](https://data.jsdelivr.com/v1/package/gh/CodingManGit/playwright-companion/badge)](https://www.jsdelivr.com/package/gh/CodingManGit/playwright-companion)

A dedicated Real-Time operational companion and browser utility suite for **Playwright**, **Playwright MCP**, and AI coding agents (Antigravity, Cursor, VS Code Copilot, Claude Desktop).

---

## Highlights (`v3.0.0`)

- **⚡ Zero-Token Impression Protocol (`window.__playwright_companion__`)**: Preload utilities via `--init-script`. AI agents inspect compact state summaries and pull only the newest unread items without prompt-token script dumps.
- **🫥 Stealth-by-Default + `Alt+H` Visibility Toggle**: Saved boxes stay hidden during normal browsing so the target page remains visually unobstructed. Expand the toolbar (`Alt+A` or click `✎`), then **press `Alt+H`** or click the **eye button** on the toolbar to switch active visible boxes on/off. Bare `Alt` is never intercepted — host web app shortcuts remain 100% intact.
- **🧬 Dynamic SPA Survival (`lifecycle × presence`)**: Orthogonal state separates user/agent intent (`active | archived | purged`) from DOM availability (`visible | offscreen | detached`). Scrolling off-screen or hiding a panel immediately hides its box (`offscreen`); switching tabs/modals marks it `detached` (never auto-deleted) and lazily re-binds back to `visible` via a 3-tier Anchor Fingerprint when you switch back.
- **🗑️ Three-Tier Recycle Bin + Agent Mailbox**: Both humans (`📋` Inbox/Bin drawer) and agents (`archiveAnnotation`, `archiveUpToSeq`) can archive resolved boxes into the Recycle Bin. Default agent retrieval (`getAnnotations()`, `getLatestAnnotation()`) returns **newest-first (`seq` desc)** active items and **excludes `archived`** unless explicitly requested (`includeArchived: true` or `lifecycle: 'archived'`).
- **✂️ Deterministic Viewport Cropping**: Fast Pillow-based region cropper (`scripts/crop_box.py`) with HiDPI scaling and order-independent `seq` selection.

> **Not Playwright's `browser_annotate`**: the built-in tool draws on a static screenshot inside a separate desktop Dashboard window and fails in `--extension`/remote/container/headless setups. `overlay_annotator` runs directly inside live dynamic web apps.

---

## Quick Start: One-Liner Server Launch

### Windows (PowerShell):
```powershell
curl.exe -sSL https://raw.githubusercontent.com/CodingManGit/playwright-companion/main/scripts/overlay_annotator.js -o "$env:TEMP\overlay_annotator.js"; npx @playwright/mcp@latest --extension --port 8931 --host 127.0.0.1 --caps=devtools --allowed-hosts "localhost:8931,127.0.0.1:8931,host.docker.internal:8931" --init-script "$env:TEMP\overlay_annotator.js"
```

### Linux / macOS / WSL (Bash):
```bash
curl -sSL https://raw.githubusercontent.com/CodingManGit/playwright-companion/main/scripts/overlay_annotator.js -o /tmp/overlay_annotator.js && npx @playwright/mcp@latest --extension --port 8931 --host 127.0.0.1 --caps=devtools --allowed-hosts "localhost:8931,127.0.0.1:8931,host.docker.internal:8931" --init-script /tmp/overlay_annotator.js
```

---

## Agent Mailbox & Impression API (`v3.0.0`)

```javascript
const oa = window.__playwright_companion__.modules.overlay_annotator;
// version: "3.0.0", ready: true, toolbarExpanded, boxesVisible, altPeeking (alias), paused, folded, hidden

oa.getSummary();                              // { latestSeq, currentRoute, toolbarExpanded, counts: { active, visible, offscreen, detached, hidden, archived } }
oa.getAnnotations({ sinceSeq: 0 });           // active only, newest-first (never returns archived by default)
oa.getAnnotations({ presence: 'visible' });   // only boxes currently attached & visible in viewport
oa.getAnnotations({ includeArchived: true }); // explicitly include Recycle Bin
oa.getAnnotations({ lifecycle: 'archived' }); // inspect Recycle Bin only
oa.getLatestAnnotation();                     // highest-seq active annotation (or null)
oa.getViewportAnnotations();                  // viewport-relative coords + live DPR for cropping

oa.archiveAnnotation(id, { by: 'agent', reason: 'fixed' });
oa.archiveUpToSeq(seq, { by: 'agent', reason: 'batch resolved' });
oa.restoreAnnotation(id);
oa.purgeAnnotation(id);                       // permanent delete (requires archived unless { force: true })
oa.purgeArchived();                           // empty Recycle Bin
oa.setBoxesVisible(true);                      // toggle saved box overlay on/off (Alt+H)
oa.toggleBoxesVisible();
oa.setBoxHidden(id, true);                    // hide individual box while keeping active
oa.rebindNow();                               // force immediate presence/re-bind sync
```

---

## Repository Structure

```text
playwright-companion/
├── SKILL.md                  # Agent operational skill instructions (v3.0.0)
├── README.md                 # Quick start & API overview
├── LICENSE                   # MIT License
└── scripts/
    ├── overlay_annotator.js  # Real-Time interactive overlay annotator (modules.overlay_annotator)
    ├── loader.js             # Bootstrap loader for --init-script
    ├── crop_box.py           # Pillow-based DPR-aware screenshot cropper
    └── __smoke_test__.html   # Interactive test page (stealth Alt-peek + SPA tab switch)
```

---

## License

MIT © CodingManGit
