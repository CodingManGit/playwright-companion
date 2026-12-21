#!/usr/bin/env node
/**
 * pw-companion.mjs — Minimal event-driven wait/wake CLI for playwright-companion overlay.
 *
 * Zero external dependencies (Node >= 20). Talks to Playwright MCP Streamable HTTP
 * and blocks on `overlay_annotator.waitForUpdate(sinceEventSeq, chunkMs, { events })`
 * in renew-safe chunks so the process exits immediately when the user saves, archives,
 * restores, or purges an annotation (compatible with async-wait-wake background terminals).
 *
 * Usage:
 *   node pw-companion.mjs summary [--mcp-url URL]
 *   node pw-companion.mjs wait [--since-seq N] [--timeout SEC] [--chunk-ms MS] [--events saved,archived,restored,purged|all] [--mcp-url URL]
 *   node pw-companion.mjs ack --up-to-seq N [--by agent] [--reason "..."] [--mcp-url URL]
 */

const ENV_MCP_URL = (process.env.PLAYWRIGHT_MCP_URL || '').trim();
const DEFAULT_EVENTS = ['send'];

function usage() {
  console.log(`pw-companion.mjs — Async wait/wake CLI for playwright-companion overlay

Commands:
  summary                      Print current overlay summary (incl. latestSeq & eventSeq)
  wait [options]               Block until an overlay event arrives, then print JSON and exit 0
    --since-seq <N>            Wait for eventSeq > N (defaults to current eventSeq)
    --from-zero                Start waiting from eventSeq 0
    --timeout <SEC>            Total wait timeout in seconds (default: 1800)
    --chunk-ms <MS>            Per-RPC waitForUpdate chunk duration (default: 25000)
    --events <list|all>        Comma-separated events (default: send)
  ack --up-to-seq <N>          Archive active annotations with seq <= N
    --by <name>                Actor label (default: agent)
    --reason <text>            Archive reason (default: addressed)

Common options:
  --mcp-url <URL>              Required Playwright MCP HTTP endpoint (or env PLAYWRIGHT_MCP_URL; no default)
  --tab <index>                Select tab by index in this MCP session before running command
  --url <substr>               Select tab whose URL contains substring before running command
  -h, --help                   Show this help

Exit codes:
  0  Success / event received
  1  Error / MCP unreachable / overlay missing
  2  Overlay torn down
  3  Total wait timeout reached`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] || 'help';
  const opts = { cmd, mcpUrl: ENV_MCP_URL };
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') { opts.cmd = 'help'; return opts; }
    if (a === '--from-zero') { opts.fromZero = true; continue; }
    const next = () => {
      if (i + 1 >= args.length) throw new Error(`Missing value for ${a}`);
      return args[++i];
    };
    switch (a) {
      case '--mcp-url': opts.mcpUrl = next(); break;
      case '--tab': opts.tabIndex = Number(next()); break;
      case '--url': opts.urlSubstr = next(); break;
      case '--since-seq': opts.sinceSeq = Number(next()); break;
      case '--timeout': opts.timeoutSec = Number(next()); break;
      case '--chunk-ms': opts.chunkMs = Number(next()); break;
      case '--events': opts.eventsRaw = next(); break;
      case '--up-to-seq': opts.upToSeq = Number(next()); break;
      case '--by': opts.by = next(); break;
      case '--reason': opts.reason = next(); break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function parseMcpBody(text, contentType) {
  if (contentType && contentType.includes('text/event-stream')) {
    const lines = text.split(/\r?\n/);
    let lastJson = null;
    for (const line of lines) {
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try { lastJson = JSON.parse(payload); } catch { /* ignore non-json */ }
      }
    }
    if (lastJson) return lastJson;
    throw new Error(`Failed to parse SSE response from MCP: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

class McpClient {
  constructor(url) {
    this.url = url;
    this.sessionId = null;
    this.nextId = 1;
  }

  async rpc(method, params = {}, timeoutMs = 5000) {
    const id = this.nextId++;
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;

    const res = await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;

    const bodyText = await res.text();
    if (!res.ok) {
      throw new Error(`MCP HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
    }
    const msg = parseMcpBody(bodyText, res.headers.get('content-type') || '');
    if (msg.error) {
      throw new Error(`MCP error (${msg.error.code}): ${msg.error.message}`);
    }
    return msg.result;
  }

  async init() {
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'pw-companion-cli', version: '1.0.0' },
    }, 5000);
    // Best-effort initialized notification
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    await fetch(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  }

  async evaluate(fnSource, timeoutMs = 15000) {
    const wrappedFn = `async () => {
      const __pw_val = await (${fnSource})();
      return __pw_val === undefined ? null : JSON.stringify(__pw_val);
    }`;
    const result = await this.rpc('tools/call', {
      name: 'browser_evaluate',
      arguments: { function: wrappedFn },
    }, timeoutMs);

    const textItem = result?.content?.find((c) => c.type === 'text');
    const raw = textItem ? textItem.text : '';
    if (result?.isError) {
      throw new Error(`browser_evaluate failed: ${raw.slice(0, 400)}`);
    }
    // Playwright MCP wraps result as markdown: "### Result\n<json>\n### Ran Playwright code..."
    const match = raw.match(/### Result\s*\n([\s\S]*?)(?:\n### |$)/);
    const jsonStr = (match ? match[1] : raw).trim();
    if (!jsonStr || jsonStr === 'undefined' || jsonStr === 'null') return null;
    let parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (err) {
      throw new Error(`browser_evaluate returned non-JSON result (${err.message}): ${jsonStr.slice(0, 200)}`);
    }
    if (typeof parsed === 'string') {
      try {
        return JSON.parse(parsed);
      } catch (err) {
        throw new Error(`browser_evaluate returned invalid JSON payload (${err.message}): ${parsed.slice(0, 200)}`);
      }
    }
    return parsed;
  }

  async listTabs(timeoutMs = 10000) {
    const result = await this.rpc('tools/call', {
      name: 'browser_tabs',
      arguments: { action: 'list' },
    }, timeoutMs);
    const textItem = result?.content?.find((c) => c.type === 'text');
    const raw = textItem ? textItem.text : '';
    if (result?.isError) {
      throw new Error(`browser_tabs list failed: ${raw.slice(0, 400)}`);
    }
    const tabs = [];
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*-\s*(\d+):\s*(\(current\)\s*)?\[.*?\]\((.*?)\)\s*$/);
      if (m) {
        tabs.push({ index: Number(m[1]), current: Boolean(m[2]), url: m[3] });
      }
    }
    return tabs;
  }

  async selectTab(index, timeoutMs = 10000) {
    const result = await this.rpc('tools/call', {
      name: 'browser_tabs',
      arguments: { action: 'select', index },
    }, timeoutMs);
    const textItem = result?.content?.find((c) => c.type === 'text');
    const raw = textItem ? textItem.text : '';
    if (result?.isError) {
      throw new Error(`browser_tabs select(${index}) failed: ${raw.slice(0, 400)}`);
    }
    return raw;
  }
}

async function selectTargetTab(client, opts) {
  const hasTab = opts.tabIndex !== undefined;
  const hasUrl = opts.urlSubstr !== undefined;
  if (hasTab && hasUrl) {
    throw new Error('Specify at most one of --tab or --url.');
  }
  if (hasTab) {
    if (!Number.isInteger(opts.tabIndex) || opts.tabIndex < 0) {
      throw new Error(`Invalid --tab index: ${opts.tabIndex} (must be a non-negative integer)`);
    }
    await client.selectTab(opts.tabIndex);
    return;
  }
  if (hasUrl) {
    const needle = String(opts.urlSubstr || '').trim();
    if (!needle) throw new Error('--url substring must be non-empty.');
    const tabs = await client.listTabs();
    const matches = tabs.filter((t) => t.url.includes(needle));
    if (matches.length === 0) {
      throw new Error(`No tab URL contains "${needle}". Open tabs: ${tabs.map((t) => `[${t.index}] ${t.url}`).join(', ')}`);
    }
    if (matches.length > 1) {
      throw new Error(`Multiple tabs match "${needle}": ${matches.map((t) => `[${t.index}] ${t.url}`).join(', ')}. Use --tab <index>.`);
    }
    await client.selectTab(matches[0].index);
  }
}

const FIND_MODULE_JS = `window.__playwright_companion__?.modules?.overlay_annotator`;

async function getSummary(client) {
  return client.evaluate(`() => {
    const m = ${FIND_MODULE_JS};
    if (!m || !m.ready) return null;
    return m.getSummary();
  }`, 10000);
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.cmd === 'help' || opts.cmd === '-h' || opts.cmd === '--help') {
    usage();
    return 0;
  }

  if (!opts.mcpUrl) {
    throw new Error(
      'Missing Playwright MCP URL. Pass --mcp-url <URL> or set PLAYWRIGHT_MCP_URL (no default :8931 fallback). Read mcpServers.playwright.url from your harness MCP config.'
    );
  }
  const client = new McpClient(opts.mcpUrl);
  await client.init();
  await selectTargetTab(client, opts);

  if (opts.cmd === 'summary') {
    const summary = await getSummary(client);
    if (!summary) {
      console.error('Overlay not loaded or not ready on active tab.');
      return 1;
    }
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  if (opts.cmd === 'ack') {
    if (!Number.isFinite(opts.upToSeq)) {
      throw new Error('ack requires --up-to-seq <N>');
    }
    const by = opts.by || 'agent';
    const reason = opts.reason || 'addressed';
    const res = await client.evaluate(`() => {
      const m = ${FIND_MODULE_JS};
      if (!m || !m.ready) return null;
      return m.archiveUpToSeq(${JSON.stringify(opts.upToSeq)}, { by: ${JSON.stringify(by)}, reason: ${JSON.stringify(reason)} });
    }`, 10000);
    if (res === null) {
      console.error('Overlay not loaded or not ready on active tab.');
      return 1;
    }
    console.log(JSON.stringify({ archived: res.length, upToSeq: opts.upToSeq }, null, 2));
    return 0;
  }

  if (opts.cmd === 'wait') {
    const timeoutSec = Number.isFinite(opts.timeoutSec) ? Math.max(1, opts.timeoutSec) : 1800;
    const chunkMs = Number.isFinite(opts.chunkMs) ? Math.max(1000, Math.min(opts.chunkMs, 110000)) : 25000;
    const events = opts.eventsRaw
      ? (opts.eventsRaw.trim().toLowerCase() === 'all' ? [] : opts.eventsRaw.split(',').map((s) => s.trim()).filter(Boolean))
      : DEFAULT_EVENTS;

    let sinceEventSeq;
    if (Number.isFinite(opts.sinceSeq)) {
      sinceEventSeq = opts.sinceSeq;
    } else if (opts.fromZero) {
      sinceEventSeq = 0;
    } else {
      const summary = await getSummary(client);
      if (!summary) {
        console.error('Overlay not loaded or not ready on active tab.');
        return 1;
      }
      if (typeof summary.eventSeq !== 'number') {
        console.error('Overlay does not expose eventSeq; re-inject updated overlay_annotator.js.');
        return 1;
      }
      sinceEventSeq = summary.eventSeq;
    }

    const deadline = Date.now() + timeoutSec * 1000;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const thisChunk = Math.max(500, Math.min(chunkMs, remaining));
      const res = await client.evaluate(`async () => {
        const m = ${FIND_MODULE_JS};
        if (!m || !m.ready) return { error: 'overlay_missing' };
        if (typeof m.waitForUpdate !== 'function') return { error: 'waitForUpdate_missing' };
        return await m.waitForUpdate(${JSON.stringify(sinceEventSeq)}, ${JSON.stringify(thisChunk)}, { events: ${JSON.stringify(events)} });
      }`, thisChunk + 10000);

      if (!res || res.error) {
        console.error(JSON.stringify(res || { error: 'empty_response' }));
        return 1;
      }
      if (res.tornDown) {
        console.log(JSON.stringify(res, null, 2));
        return 2;
      }
      if (!res.timeout) {
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      sinceEventSeq = typeof res.eventSeq === 'number' ? res.eventSeq : sinceEventSeq;
    }

    console.log(JSON.stringify({ timeout: true, eventSeq: sinceEventSeq }, null, 2));
    return 3;
  }

  throw new Error(`Unknown command: ${opts.cmd}`);
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[pw-companion] ${err.message || err}`);
    process.exit(1);
  });
