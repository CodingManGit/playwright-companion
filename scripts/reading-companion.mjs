#!/usr/bin/env node
/**
 * reading-companion.mjs — Dynamic mount/hot-reload/eject/reset, wait/wake, reply & folder export CLI
 * for reading_companion.js (part of playwright-companion).
 *
 * Zero external dependencies (Node >= 20). Talks to Playwright MCP Streamable HTTP.
 *
 * Usage:
 *   node reading-companion.mjs inject [--expanded] [--tab N | --url substr]
 *   node reading-companion.mjs eject [--wipe-db] [--tab N | --url substr]
 *   node reading-companion.mjs reset [--clear-session | --clear-db] [--tab N | --url substr]
 *   node reading-companion.mjs summary [--tab N | --url substr]
 *   node reading-companion.mjs wait [--since-seq N] [--timeout SEC] [--events send,ask|all] [--tab N | --url substr]
 *   node reading-companion.mjs reply --note-id ID --text "..." [--author agent] [--out DIR]
 *   node reading-companion.mjs resolve --note-id ID [--reason "..."]
 *   node reading-companion.mjs export --out DIR
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, 'reading_companion.js');
const ENV_MCP_URL = (process.env.PLAYWRIGHT_MCP_URL || '').trim();
const FIND_RC = 'window.__playwright_companion__?.modules?.reading_companion';

function parseArgs(argv) {
  const opts = { cmd: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!opts.cmd && !a.startsWith('-')) { opts.cmd = a; continue; }
    if (a === '--mcp-url') opts.mcpUrl = argv[++i];
    else if (a === '--tab') opts.tab = Number(argv[++i]);
    else if (a === '--url') opts.url = argv[++i];
    else if (a === '--expanded') opts.expanded = true;
    else if (a === '--wipe-db') opts.wipeDb = true;
    else if (a === '--clear-session') opts.clearSession = true;
    else if (a === '--clear-db') opts.clearDb = true;
    else if (a === '--since-seq') opts.sinceSeq = Number(argv[++i]);
    else if (a === '--timeout') opts.timeoutSec = Number(argv[++i]);
    else if (a === '--chunk-ms') opts.chunkMs = Number(argv[++i]);
    else if (a === '--events') opts.eventsRaw = argv[++i];
    else if (a === '--note-id') opts.noteId = argv[++i];
    else if (a === '--text') opts.text = argv[++i];
    else if (a === '--author') opts.author = argv[++i];
    else if (a === '--reason') opts.reason = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

function usage() {
  console.log(`reading-companion.mjs — Hot-reloadable CLI for collaborative reading_companion.js

Commands:
  inject [--expanded]                Mount or hot-reload reading_companion.js (keeps IndexedDB)
  eject [--wipe-db]                  Cleanly unmount UI, listeners, highlights & waiters
  reset [--clear-session|--clear-db] Rehydrate from IndexedDB (or clear session / full DB)
  summary                            Print reading companion summary & counts
  wait [options]                     Block until send/ask event arrives (exit 0)
    --since-seq <N>                  Wait for eventSeq > N (defaults to current)
    --timeout <SEC>                  Total timeout in seconds (default: 1800)
    --chunk-ms <MS>                  Per-RPC chunk ms (default: 25000)
    --events <list|all>              Comma-separated events (default: send,ask)
  reply --note-id <id> --text <msg>  Append reply into live page thread + IndexedDB
    --author <agent|human>           Author label (default: agent)
    --out <DIR>                      Optional session folder to export after replying
  resolve --note-id <id>             Mark note resolved (soft-hide, preserves full audit data)
    --reason <text>                  Optional resolution reason
  export --out <DIR>                 Write notes.jsonl + session.md into session folder

Common options:
  --mcp-url <URL>                    Required Playwright MCP URL (or env PLAYWRIGHT_MCP_URL)
  --tab <index>                      Select browser tab by index before running
  --url <substr>                     Select browser tab whose URL contains substring
`);
}

async function makeClient(mcpUrl) {
  let sid = null;
  let nextId = 1;

  async function rpc(method, params, timeoutMs = 40000) {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (sid) headers['mcp-session-id'] = sid;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
        signal: ctrl.signal,
      });
      sid = r.headers.get('mcp-session-id') || sid;
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 300)}`);
      let data = null;
      for (const line of text.split('\n')) {
        if (line.startsWith('data: ')) data = JSON.parse(line.slice(6));
      }
      if (!data) data = JSON.parse(text);
      if (data.error) throw new Error(JSON.stringify(data.error));
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'reading-companion-cli', version: '1.0' },
  }, 10000);

  await fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sid,
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });

  async function callTool(name, args, timeoutMs = 40000) {
    const res = await rpc('tools/call', { name, arguments: args }, timeoutMs);
    const text = res?.content?.[0]?.text || '';
    if (res?.isError) throw new Error(`${name}: ${text}`);
    return text;
  }

  return {
    callTool,
    async evaluate(fnSource, timeoutMs = 40000) {
      const text = await callTool('browser_evaluate', { function: fnSource }, timeoutMs);
      const marker = '### Result\n';
      const idx = text.indexOf(marker);
      if (idx === -1) return null;
      let body = text.slice(idx + marker.length);
      const endIdx = body.indexOf('\n### Ran Playwright code');
      if (endIdx !== -1) body = body.slice(0, endIdx);
      const trimmed = body.trim();
      if (trimmed === 'undefined' || trimmed === '') return null;
      return JSON.parse(trimmed);
    },
    async selectTab(opts) {
      if (Number.isFinite(opts.tab)) {
        await callTool('browser_tabs', { action: 'select', index: opts.tab }, 10000);
      } else if (opts.url) {
        const list = await callTool('browser_tabs', { action: 'list' }, 10000);
        const lines = list.split('\n').filter((l) => /^- \d+:/.test(l));
        const match = lines.find((l) => l.includes(opts.url));
        if (!match) throw new Error(`No tab matching URL substring: ${opts.url}`);
        const idx = Number(match.match(/^- (\d+):/)[1]);
        await callTool('browser_tabs', { action: 'select', index: idx }, 10000);
      }
    },
  };
}

function writeSessionFolder(outDir, data) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonlPath = path.join(outDir, 'notes.jsonl');
  const mdPath = path.join(outDir, 'session.md');

  const lines = (data.notes || []).map((n) => JSON.stringify(n));
  fs.writeFileSync(jsonlPath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf-8');

  const md = [
    `# Collaborative Reading Session: \`${data.session?.id || 'unknown'}\``,
    '',
    `- **Exported**: \`${data.exportedAt}\``,
    `- **Notes**: ${data.notes?.length || 0}`,
    `- **Version**: \`${data.version}\``,
    '',
    '---',
    '',
  ];

  for (const n of data.notes || []) {
    const status = n.lifecycle === 'resolved' ? ' [RESOLVED]' : (n.asked ? ' [ASKED]' : '');
    md.push(`## #${n.number} (${n.kind === 'box' ? 'Region Box' : 'Quote'})${status}`);
    md.push(`- **ID**: \`${n.id}\``);
    md.push(`- **URL**: ${n.url}`);
    if (n.quote?.exact) {
      md.push('');
      md.push(`> ${n.quote.exact.replace(/\n+/g, '\n> ')}`);
    } else if (n.box) {
      md.push(`- **Box**: \`${n.box.width}×${n.box.height}\` at \`(${n.box.x}, ${n.box.y})\``);
    }
    md.push('');
    for (const m of n.messages || []) {
      const who = m.author === 'agent' ? '**Agent**' : '**Human**';
      md.push(`- ${who} (\`${new Date(m.at).toISOString()}\`): ${m.text}`);
    }
    md.push('');
  }

  fs.writeFileSync(mdPath, md.join('\n'), 'utf-8');
  return { jsonlPath, mdPath, count: (data.notes || []).length };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.cmd) { usage(); return opts.help ? 0 : 1; }

  const mcpUrl = (opts.mcpUrl || ENV_MCP_URL || '').trim();
  if (!mcpUrl) {
    throw new Error('PLAYWRIGHT_MCP_URL or --mcp-url is required (no default :8931 fallback).');
  }

  const client = await makeClient(mcpUrl);
  await client.selectTab(opts);

  if (opts.cmd === 'inject') {
    const code = fs.readFileSync(SCRIPT_PATH, 'utf-8');
    const fn = `() => {
      window.__playwright_companion_reading_autostart__ = ${JSON.stringify(opts.expanded ? 'expanded' : 'collapsed')};
      const prevId = ${FIND_RC}?.instanceId || null;
      (0, eval)(${JSON.stringify(code)});
      return { hotReloadedFrom: prevId, mounted: !!${FIND_RC}, instanceId: ${FIND_RC}?.instanceId || null, version: ${FIND_RC}?.version || null };
    }`;
    const info = await client.evaluate(fn, 20000);
    // Small settle for IndexedDB hydration
    await new Promise((r) => setTimeout(r, 250));
    const summary = await client.evaluate(`() => ${FIND_RC}?.getSummary() || null`, 10000);
    console.log(JSON.stringify({ inject: info, summary }, null, 2));
    return 0;
  }

  if (opts.cmd === 'eject') {
    const res = await client.evaluate(`() => {
      const m = ${FIND_RC};
      if (!m) return { ejected: false, reason: 'not_loaded' };
      return m.teardown({ keepDb: ${JSON.stringify(!opts.wipeDb)}, reason: 'cli_eject' });
    }`, 10000);
    console.log(JSON.stringify(res, null, 2));
    return 0;
  }

  if (opts.cmd === 'reset') {
    const res = await client.evaluate(`async () => {
      const m = ${FIND_RC};
      if (!m) return null;
      return await m.reset({ clearDb: ${JSON.stringify(!!opts.clearDb)}, clearSession: ${JSON.stringify(!!opts.clearSession)} });
    }`, 10000);
    if (!res) { console.error('reading_companion not loaded.'); return 1; }
    console.log(JSON.stringify(res, null, 2));
    return 0;
  }

  if (opts.cmd === 'summary') {
    const summary = await client.evaluate(`() => ${FIND_RC}?.getSummary() || null`, 10000);
    if (!summary) { console.error('reading_companion not loaded.'); return 1; }
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  if (opts.cmd === 'export') {
    if (!opts.out) throw new Error('--out <DIR> is required for export');
    const data = await client.evaluate(`() => ${FIND_RC}?.exportSession() || null`, 15000);
    if (!data) { console.error('reading_companion not loaded.'); return 1; }
    const saved = writeSessionFolder(opts.out, data);
    console.log(JSON.stringify(saved, null, 2));
    return 0;
  }

  if (opts.cmd === 'reply') {
    if (!opts.noteId || !opts.text) throw new Error('--note-id and --text are required');
    const author = opts.author || 'agent';
    const res = await client.evaluate(`async () => {
      const m = ${FIND_RC};
      if (!m) return null;
      return await m.replyToNote(${JSON.stringify(opts.noteId)}, { author: ${JSON.stringify(author)}, text: ${JSON.stringify(opts.text)} });
    }`, 15000);
    if (!res) { console.error('reading_companion not loaded.'); return 1; }
    let exported = null;
    if (opts.out) {
      const data = await client.evaluate(`() => ${FIND_RC}?.exportSession() || null`, 15000);
      if (data) exported = writeSessionFolder(opts.out, data);
    }
    console.log(JSON.stringify({ replied: true, noteId: opts.noteId, messageId: res.message?.id, exported }, null, 2));
    return 0;
  }

  if (opts.cmd === 'resolve') {
    if (!opts.noteId) throw new Error('--note-id is required');
    const res = await client.evaluate(`async () => {
      const m = ${FIND_RC};
      if (!m) return null;
      return await m.resolveNote(${JSON.stringify(opts.noteId)}, { by: 'agent', reason: ${JSON.stringify(opts.reason || 'resolved')} });
    }`, 15000);
    if (!res) { console.error('reading_companion not loaded.'); return 1; }
    console.log(JSON.stringify({ resolved: true, noteId: opts.noteId, lifecycle: res.lifecycle }, null, 2));
    return 0;
  }

  if (opts.cmd === 'wait') {
    const timeoutSec = Number.isFinite(opts.timeoutSec) ? Math.max(1, opts.timeoutSec) : 1800;
    const chunkMs = Number.isFinite(opts.chunkMs) ? Math.max(1000, Math.min(opts.chunkMs, 110000)) : 25000;
    const events = opts.eventsRaw
      ? (opts.eventsRaw.trim().toLowerCase() === 'all' ? [] : opts.eventsRaw.split(',').map((s) => s.trim()).filter(Boolean))
      : ['send', 'ask'];

    let sinceEventSeq;
    if (Number.isFinite(opts.sinceSeq)) {
      sinceEventSeq = opts.sinceSeq;
    } else {
      const summary = await client.evaluate(`() => ${FIND_RC}?.getSummary() || null`, 10000);
      if (!summary) { console.error('reading_companion not loaded.'); return 1; }
      sinceEventSeq = summary.eventSeq;
    }

    const deadline = Date.now() + timeoutSec * 1000;
    while (Date.now() < deadline) {
      const thisChunk = Math.max(500, Math.min(chunkMs, deadline - Date.now()));
      const res = await client.evaluate(`async () => {
        const m = ${FIND_RC};
        if (!m || !m.ready) return { error: 'rc_missing' };
        return await m.waitForUpdate(${JSON.stringify(sinceEventSeq)}, ${JSON.stringify(thisChunk)}, { events: ${JSON.stringify(events)} });
      }`, thisChunk + 10000);

      if (!res || res.error) { console.error(JSON.stringify(res || { error: 'empty' })); return 1; }
      if (res.tornDown) { console.log(JSON.stringify(res, null, 2)); return 2; }
      if (!res.timeout) {
        const payload = await client.evaluate(`() => ({ summary: ${FIND_RC}?.getSummary(), notes: ${FIND_RC}?.getNotes({ order: 'newest' }) })`, 10000);
        console.log(JSON.stringify({ ...res, ...payload }, null, 2));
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
    console.error(`[reading-companion] ${err.message || err}`);
    process.exit(1);
  });
