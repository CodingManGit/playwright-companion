# Decision Log: Remove duplicate `scripts/overlay.js` and standardize on `scripts/overlay_annotator.js`

- **Date**: 2026-12-21 08:05
- **Supersedes**: `2026-11-15_19-08_split_annotator_into_overlay_modules.md` (which split `annotator.js` into two twin modules)

## Decision

Standardize on a single overlay script: **`scripts/overlay_annotator.js`** (`window.__playwright_companion__.modules.overlay_annotator`). Remove the twin duplicate **`scripts/overlay.js`** (`modules.overlay`).

## Context & Rationale

1. After the `2026-11-15` split (`0fd2ce4`) and morphing-launcher merge (`0807041`), `scripts/overlay.js` and `scripts/overlay_annotator.js` were maintained as lockstep twins and never diverged functionally.
2. As of `v3.0.0`, both files were 2,004 lines long and differed in only 10 identity lines (header comment, `modules.overlay` vs `modules.overlay_annotator` key, toolbar label, `anno_` vs `ovl_` ID prefix, and console log strings).
3. Both scripts share the same global teardown hook (`window.__overlay_cleanup__`) and container ID (`#__overlay_container__`), so they could not even coexist in the same page — injecting one tears down the other.
4. `scripts/loader.js` and `SKILL.md` already point exclusively to `scripts/overlay_annotator.js`.

## Changes Made

| File | Change |
|------|--------|
| `scripts/overlay.js` | Deleted duplicate twin |
| `scripts/pw-companion.mjs` | Simplified `FIND_MODULE_JS` to target `modules.overlay_annotator` only |
| `SKILL.md` | Removed `scripts/overlay.js` from Bundled Resources |
| `README.md` | Removed `scripts/overlay.js` from Repository Structure |
| `docs/retrospective/sessions/2026-12-21_08-05_remove_duplicate_overlay_js.md` | Recorded this decision |

## Follow-up: Duplication Check Across `custom-agent-skills`

- `acp-skill`: `src/host-client.ts` (373 lines, standalone with inlined types + `onPairCode`/`onGrant`) and `references/acp-uplink/host-client.ts` (379 lines, reference copy importing `./frames.js`) are a parallel fork/bundle worth periodic review, not removed here.
- `browser-feedback/scripts/overlay.js`: same filename only — completely separate HTTP+WS reverse-proxy Shadow-DOM bridge, not a duplicate.
- `everything-search/bin/sdk/example/`: duplicated upstream vendor SDK example files (C#/C#x64/VB), expected.
- `mcp-builder/LICENSE.txt` and `skill-creator/LICENSE.txt`: identical upstream Anthropic license files, expected.
