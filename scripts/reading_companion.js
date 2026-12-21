/**
 * reading_companion.js — Injected Collaborative Reading Companion (v1.0.0)
 * Part of playwright-companion (Axis A: Injected, Axis B: Persistent / Offline Co-Reading).
 *
 * Key design properties:
 *   1. Dynamic Mount / Unmount / Reset / Hot-Reload:
 *      Re-injecting this script automatically calls previous instance's teardown({ keepDb: true })
 *      so listeners, observers, Shadow DOM, highlights, and waiters swap cleanly with zero leaks
 *      while IndexedDB notes persist intact.
 *   2. Visible-by-Default Highlights & Boxes (non-destructive):
 *      Text quotes render as positioned overlay rects (never mutating host SPA text nodes!) so
 *      Angular/React hydration stays safe. Box annotations render by default with numbered pills.
 *   3. Text-Selection Floating Menu:
 *      Selecting text pops up Highlight / Comment / Ask Agent buttons right above the selection.
 *   4. Multi-Turn Threads + Durable IndexedDB:
 *      Stores sessions & notes with human <-> agent message threads in IndexedDB (`pw_reading_companion`).
 *   5. Trusted Types Safe:
 *      Zero innerHTML usage; all DOM built via createElement / textContent / replaceChildren.
 *   6. Event-Driven Agent Mailbox:
 *      Exposes getSummary, getNotes, exportSession, replyToNote, resolveNote, sendToAgent, waitForUpdate.
 */
(function () {
  'use strict';

  const VERSION = '1.0.0';
  const DB_NAME = 'pw_reading_companion';
  const DB_VERSION = 1;
  const STORE_SESSIONS = 'sessions';
  const STORE_NOTES = 'notes';
  const LS_SESSION_KEY = 'pw_rc_active_session_v1';
  const LS_POS_KEY = 'pw_rc_pill_pos_v1';
  const HOST_ID = '__pw_reading_companion_host__';

  // Ensure shared companion namespace
  window.__playwright_companion__ = window.__playwright_companion__ || { modules: {} };
  const NS = window.__playwright_companion__;
  NS.modules = NS.modules || {};

  // HOT-RELOAD HOOK: cleanly tear down any previous live instance while preserving IndexedDB
  const prev = NS.modules.reading_companion;
  if (prev && typeof prev.teardown === 'function') {
    try {
      prev.teardown({ keepDb: true, reason: 'hot_reload' });
    } catch (err) {
      console.warn('[reading_companion] previous teardown warning:', err);
    }
  }

  const instanceId = 'rc_inst_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);

  // --- Utilities ---
  function uid(prefix = 'rc') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function currentRoute() {
    return location.pathname + location.search;
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'text') node.textContent = String(v);
      else node.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function defaultSessionId() {
    const d = new Date().toISOString().slice(0, 10);
    const slug = (location.pathname.split('/').filter(Boolean).pop() || 'page')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .slice(0, 28);
    return `${d}_${slug || 'session'}`;
  }

  // --- IndexedDB wrapper (fail-open to memory if blocked) ---
  let dbPromise = null;
  let dbAvailable = true;

  function openDb() {
    if (!window.indexedDB) {
      dbAvailable = false;
      return Promise.resolve(null);
    }
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
            db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_NOTES)) {
            const ns = db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
            ns.createIndex('sessionId', 'sessionId', { unique: false });
            ns.createIndex('route', 'route', { unique: false });
            ns.createIndex('url', 'url', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbAvailable = false;
          resolve(null);
        };
      } catch {
        dbAvailable = false;
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function idbPut(store, record) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function idbGetAll(store) {
    const db = await openDb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function idbClear(store) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  // --- Runtime State ---
  const state = {
    ready: false,
    tornDown: false,
    sessionId: null,
    sessions: new Map(), // id -> session
    notes: [], // all notes in active session (cached from IDB)
    latestSeq: 0,
    eventSeq: 0,
    events: [], // bounded ring buffer of events
    waiters: [],
    highlightsVisible: true,
    drawerOpen: false,
    boxMode: false,
    activeNoteId: null,
    filterScope: 'route', // 'route' | 'session'
    showResolved: false,
    pendingSelection: null, // { exact, prefix, suffix, rect, range }
    pendingBox: null, // { x, y, width, height, scrollX, scrollY }
    dragStart: null,
    pillPos: null,
    routeObserverUrl: currentRoute(),
  };

  function emit(type, payload = {}) {
    state.eventSeq += 1;
    const evt = {
      type,
      eventSeq: state.eventSeq,
      at: Date.now(),
      sessionId: state.sessionId,
      route: currentRoute(),
      ...payload,
    };
    state.events.push(evt);
    if (state.events.length > 200) state.events.shift();

    // Wake any matching waiters immediately
    const remaining = [];
    for (const w of state.waiters) {
      if (w.eventSet === null || w.eventSet.has(type)) {
        clearTimeout(w.timer);
        w.resolve({ timeout: false, eventSeq: state.eventSeq, latestSeq: state.latestSeq, event: evt });
      } else {
        remaining.push(w);
      }
    }
    state.waiters = remaining;

    if (typeof window.__pw_companion_emit__ === 'function') {
      try {
        window.__pw_companion_emit__({ module: 'reading_companion', ...evt });
      } catch {}
    }
    return evt;
  }

  function loadInitialSessionId() {
    try {
      const saved = localStorage.getItem(LS_SESSION_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {}
    return defaultSessionId();
  }

  function saveSessionId(id) {
    try {
      localStorage.setItem(LS_SESSION_KEY, id);
    } catch {}
  }

  function loadPillPos() {
    try {
      const raw = localStorage.getItem(LS_POS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.left === 'number' && typeof p.top === 'number') return p;
      }
    } catch {}
    return { left: 20, top: 76 };
  }

  function savePillPos(p) {
    try {
      localStorage.setItem(LS_POS_KEY, JSON.stringify(p));
    } catch {}
  }

  async function ensureSession(id, title) {
    if (state.sessions.has(id)) return state.sessions.get(id);
    const s = {
      id,
      title: title || id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.sessions.set(id, s);
    await idbPut(STORE_SESSIONS, s);
    return s;
  }

  async function hydrateFromDb() {
    const [sessions, allNotes] = await Promise.all([
      idbGetAll(STORE_SESSIONS),
      idbGetAll(STORE_NOTES),
    ]);
    state.sessions.clear();
    for (const s of sessions) state.sessions.set(s.id, s);

    if (!state.sessionId) state.sessionId = loadInitialSessionId();
    await ensureSession(state.sessionId, state.sessionId);

    const sessionNotes = allNotes
      .filter((n) => n.sessionId === state.sessionId)
      .sort((a, b) => (a.seq || 0) - (b.seq || 0));
    state.notes = sessionNotes;
    state.latestSeq = sessionNotes.reduce((m, n) => Math.max(m, n.seq || 0), 0);
  }

  // --- Text Quote Anchoring & Non-Destructive Rect Resolution ---
  function getSelectionSnapshot() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const exact = sel.toString().replace(/\s+/g, ' ').trim();
    if (!exact || exact.length < 1) return null;

    const range = sel.getRangeAt(0);
    // Ignore selections inside our own Shadow DOM host
    if (host && (host.contains(range.startContainer) || host.contains(range.endContainer))) {
      return null;
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;

    // Extract prefix/suffix from enclosing block text
    let prefix = '';
    let suffix = '';
    try {
      const container = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
      const block = container?.closest('p, li, td, th, h1, h2, h3, h4, blockquote, section, article') || container;
      const fullText = (block?.textContent || '').replace(/\s+/g, ' ');
      const idx = fullText.indexOf(exact);
      if (idx !== -1) {
        prefix = fullText.slice(Math.max(0, idx - 32), idx);
        suffix = fullText.slice(idx + exact.length, idx + exact.length + 32);
      }
    } catch {}

    // Also store a lightweight CSS selector hint for fast re-anchoring
    let cssHint = null;
    try {
      const elNode = range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer
        : range.startContainer.parentElement;
      const sec = elNode?.closest('[id]');
      if (sec?.id) cssHint = '#' + CSS.escape(sec.id);
    } catch {}

    return {
      exact,
      prefix,
      suffix,
      cssHint,
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      range: range.cloneRange(),
    };
  }

  function findQuoteClientRects(note) {
    const q = note.quote;
    if (!q || !q.exact) return [];
    const target = q.exact.replace(/\s+/g, ' ').trim();
    if (!target) return [];

    // Narrow search root via cssHint if present
    let root = null;
    if (q.cssHint) {
      try { root = document.querySelector(q.cssHint); } catch {}
    }
    const roots = root ? [root, document.body] : [document.body];

    for (const searchRoot of roots) {
      if (!searchRoot) continue;
      // Fast text-node walker building normalized mapping
      const walker = document.createTreeWalker(searchRoot, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
          if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const p = n.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          const tag = p.tagName;
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') {
            return NodeFilter.FILTER_REJECT;
          }
          if (host && host.contains(n)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const nodes = [];
      let joined = '';
      let node;
      while ((node = walker.nextNode())) {
        const raw = node.nodeValue;
        const start = joined.length;
        joined += raw;
        nodes.push({ node, start, end: joined.length });
        if (joined.length > 200000) break; // safety cap
      }

      // Build whitespace-tolerant regex from exact quote
      const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      let re;
      try { re = new RegExp(escaped, 'g'); } catch { continue; }

      let bestMatch = null;
      let bestScore = -1;
      let m;
      while ((m = re.exec(joined)) !== null) {
        let score = 1;
        if (q.prefix) {
          const before = joined.slice(Math.max(0, m.index - q.prefix.length - 8), m.index).replace(/\s+/g, ' ');
          if (before.endsWith(q.prefix.trim().slice(-12))) score += 2;
        }
        if (q.suffix) {
          const after = joined.slice(m.index + m[0].length, m.index + m[0].length + q.suffix.length + 8).replace(/\s+/g, ' ');
          if (after.startsWith(q.suffix.trim().slice(0, 12))) score += 2;
        }
        if (score > bestScore) {
          bestScore = score;
          bestMatch = { start: m.index, end: m.index + m[0].length };
        }
        if (score >= 5) break;
      }

      if (!bestMatch) continue;

      let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
      for (const entry of nodes) {
        if (!startNode && bestMatch.start >= entry.start && bestMatch.start <= entry.end) {
          startNode = entry.node;
          startOffset = bestMatch.start - entry.start;
        }
        if (bestMatch.end >= entry.start && bestMatch.end <= entry.end) {
          endNode = entry.node;
          endOffset = bestMatch.end - entry.start;
          break;
        }
      }
      if (!startNode || !endNode) continue;

      try {
        const range = document.createRange();
        range.setStart(startNode, startOffset);
        range.setEnd(endNode, endOffset);
        return Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
      } catch {
        continue;
      }
    }
    return [];
  }

  // --- Shadow DOM Mount ---
  const host = el('div', {
    id: HOST_ID,
    style: {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483640',
      pointerEvents: 'none',
    },
  });
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = el('style', {
    text: `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 13px; color: #1f2328; }
      * { box-sizing: border-box; }
      .rc-layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
      .rc-box-arm { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; background: rgba(25, 118, 210, 0.04); z-index: 2; }
      .rc-marquee { position: fixed; border: 2px dashed #1a73e8; background: rgba(26, 115, 232, 0.12); pointer-events: none; border-radius: 4px; }
      .rc-hl-rect { position: fixed; background: rgba(255, 213, 79, 0.34); border-bottom: 2px solid #f59e0b; border-radius: 2px; pointer-events: auto; cursor: pointer; transition: background 0.12s; }
      .rc-hl-rect:hover, .rc-hl-rect.active { background: rgba(255, 193, 7, 0.52); }
      .rc-hl-rect.asked { background: rgba(66, 165, 245, 0.28); border-bottom-color: #1976d2; }
      .rc-hl-rect.resolved { background: rgba(102, 187, 106, 0.20); border-bottom-color: #43a047; }
      .rc-box-rect { position: fixed; border: 2px solid #f59e0b; background: rgba(255, 213, 79, 0.10); border-radius: 4px; pointer-events: auto; cursor: pointer; }
      .rc-box-rect.asked { border-color: #1976d2; background: rgba(25, 118, 210, 0.08); }
      .rc-box-rect.resolved { border-color: #43a047; background: rgba(67, 160, 71, 0.06); }
      .rc-box-rect.active { box-shadow: 0 0 0 2px rgba(26,115,232,0.45); }
      .rc-pin { position: fixed; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #d97706; color: #fff; font-size: 11px; font-weight: 600; line-height: 18px; text-align: center; pointer-events: auto; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,0.28); z-index: 3; }
      .rc-pin.asked { background: #1976d2; }
      .rc-pin.resolved { background: #43a047; }

      .rc-pill { position: fixed; pointer-events: auto; display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: rgba(255,255,255,0.96); color: #1f2328; border: 1px solid rgba(0,0,0,0.14); box-shadow: 0 4px 16px rgba(0,0,0,0.16); cursor: pointer; user-select: none; z-index: 6; font-weight: 600; font-size: 12px; backdrop-filter: blur(8px); }
      .rc-pill:hover { background: #ffffff; }
      .rc-pill-badge { background: #1a73e8; color: #fff; border-radius: 999px; padding: 1px 6px; font-size: 11px; }

      .rc-sel-menu { position: fixed; pointer-events: auto; display: flex; align-items: center; gap: 2px; padding: 4px; border-radius: 8px; background: #1f2328; color: #fff; box-shadow: 0 6px 20px rgba(0,0,0,0.28); z-index: 8; }
      .rc-sel-btn { border: none; background: transparent; color: #fff; padding: 5px 9px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500; white-space: nowrap; }
      .rc-sel-btn:hover { background: rgba(255,255,255,0.16); }
      .rc-sel-btn.primary { background: #1a73e8; }
      .rc-sel-btn.primary:hover { background: #1557b0; }

      .rc-composer { position: fixed; pointer-events: auto; width: 320px; max-width: calc(100vw - 24px); padding: 10px; border-radius: 10px; background: #fff; border: 1px solid rgba(0,0,0,0.16); box-shadow: 0 10px 30px rgba(0,0,0,0.22); z-index: 9; display: flex; flex-direction: column; gap: 8px; }
      .rc-quote-preview { font-size: 11.5px; color: #4b5563; background: #fff8e1; border-left: 3px solid #f59e0b; padding: 5px 8px; border-radius: 3px; max-height: 60px; overflow: hidden; }
      .rc-textarea { width: 100%; min-height: 68px; padding: 7px 8px; border: 1px solid #d1d5db; border-radius: 6px; font-family: inherit; font-size: 12.5px; resize: vertical; color: #111827; background: #fff; }
      .rc-textarea:focus { outline: none; border-color: #1a73e8; box-shadow: 0 0 0 2px rgba(26,115,232,0.18); }
      .rc-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .rc-btn { border: 1px solid #d1d5db; background: #f9fafb; color: #1f2328; padding: 4px 10px; border-radius: 6px; font-size: 12px; cursor: pointer; font-weight: 500; }
      .rc-btn:hover { background: #f3f4f6; }
      .rc-btn.primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
      .rc-btn.primary:hover { background: #1557b0; }
      .rc-btn.warn { background: #fef3c7; border-color: #f59e0b; color: #92400e; }
      .rc-btn.active { background: #e8f0fe; border-color: #1a73e8; color: #1a73e8; }
      .rc-btn.sm { padding: 3px 7px; font-size: 11px; }

      .rc-drawer { position: fixed; top: 0; right: 0; width: 360px; max-width: 92vw; height: 100vh; pointer-events: auto; background: #ffffff; border-left: 1px solid rgba(0,0,0,0.12); box-shadow: -6px 0 24px rgba(0,0,0,0.12); z-index: 7; display: flex; flex-direction: column; }
      .rc-drawer-hd { padding: 10px 12px; border-bottom: 1px solid #e5e7eb; display: flex; flex-direction: column; gap: 8px; background: #f9fafb; }
      .rc-drawer-title { font-weight: 700; font-size: 13px; display: flex; align-items: center; justify-content: space-between; }
      .rc-drawer-meta { font-size: 11px; color: #6b7280; word-break: break-all; }
      .rc-drawer-body { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
      .rc-drawer-ft { padding: 8px 12px; border-top: 1px solid #e5e7eb; background: #f9fafb; display: flex; justify-content: space-between; align-items: center; gap: 6px; }

      .rc-card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 9px; display: flex; flex-direction: column; gap: 6px; background: #fff; }
      .rc-card.active { border-color: #1a73e8; box-shadow: 0 0 0 2px rgba(26,115,232,0.14); }
      .rc-card.resolved { opacity: 0.72; background: #f8fafc; }
      .rc-card-top { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #6b7280; }
      .rc-msg { padding: 6px 8px; border-radius: 6px; font-size: 12.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
      .rc-msg.human { background: #eff6ff; border-left: 3px solid #2563eb; }
      .rc-msg.agent { background: #f0fdf4; border-left: 3px solid #16a34a; }
      .rc-msg-meta { font-size: 10.5px; color: #6b7280; margin-bottom: 2px; font-weight: 600; }
      .rc-toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); background: #1f2328; color: #fff; padding: 7px 14px; border-radius: 999px; font-size: 12px; pointer-events: none; z-index: 10; box-shadow: 0 4px 16px rgba(0,0,0,0.24); }
      .rc-empty { text-align: center; color: #6b7280; padding: 24px 12px; font-size: 12px; line-height: 1.6; }
    `,
  });

  const highlightsLayer = el('div', { class: 'rc-layer' });
  const overlayLayer = el('div', { class: 'rc-layer' });
  const uiLayer = el('div', { class: 'rc-layer' });
  shadow.appendChild(styleEl);
  shadow.appendChild(highlightsLayer);
  shadow.appendChild(overlayLayer);
  shadow.appendChild(uiLayer);

  let toastTimer = null;
  function toast(msg, ms = 1800) {
    uiLayer.querySelectorAll('.rc-toast').forEach((n) => n.remove());
    const t = el('div', { class: 'rc-toast', text: msg });
    uiLayer.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), ms);
  }

  // --- Note CRUD ---
  async function createNote({ kind, quote = null, box = null, comment = '', ask = false }) {
    state.latestSeq += 1;
    const seq = state.latestSeq;
    const now = Date.now();
    const messages = [];
    if (comment && comment.trim()) {
      messages.push({ id: uid('msg'), author: 'human', text: comment.trim(), at: now });
    }
    const note = {
      id: uid('rc'),
      number: seq,
      seq,
      sessionId: state.sessionId,
      url: location.href,
      route: currentRoute(),
      kind, // 'quote' | 'box'
      quote: quote ? { exact: quote.exact, prefix: quote.prefix || '', suffix: quote.suffix || '', cssHint: quote.cssHint || null } : null,
      box: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), scrollX: Math.round(box.scrollX || 0), scrollY: Math.round(box.scrollY || 0) } : null,
      messages,
      tags: [],
      lifecycle: 'active', // 'active' | 'resolved' | 'archived'
      asked: !!ask,
      createdAt: now,
      updatedAt: now,
    };
    state.notes.push(note);
    state.activeNoteId = note.id;
    await idbPut(STORE_NOTES, note);
    emit(ask ? 'ask' : 'created', { noteId: note.id, noteSeq: note.seq });
    if (ask) emit('send', { noteId: note.id, noteSeq: note.seq, trigger: 'ask_button' });
    renderAll();
    toast(ask ? `已标注 #${note.number} 并发送给 Agent` : `已保存批注 #${note.number}`);
    return note;
  }

  async function addMessage(noteId, { author = 'human', text, triggerSend = false }) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) throw new Error(`Note not found: ${noteId}`);
    const body = String(text || '').trim();
    if (!body) throw new Error('Message text is empty');
    const msg = { id: uid('msg'), author, text: body, at: Date.now() };
    note.messages.push(msg);
    note.updatedAt = msg.at;
    if (author === 'agent') note.asked = false;
    else if (triggerSend) note.asked = true;
    await idbPut(STORE_NOTES, note);
    emit(author === 'agent' ? 'replied' : 'commented', { noteId: note.id, noteSeq: note.seq, author });
    if (triggerSend) emit('send', { noteId: note.id, noteSeq: note.seq, trigger: 'reply_send' });
    renderAll();
    return { note, message: msg };
  }

  async function setLifecycle(noteId, lifecycle, { by = 'human', reason = '' } = {}) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) throw new Error(`Note not found: ${noteId}`);
    note.lifecycle = lifecycle;
    note.updatedAt = Date.now();
    note.resolution = { by, reason, at: note.updatedAt };
    await idbPut(STORE_NOTES, note);
    emit(lifecycle === 'resolved' ? 'resolved' : 'archived', { noteId: note.id, noteSeq: note.seq });
    renderAll();
    return note;
  }

  function routeNotes() {
    const r = currentRoute();
    return state.notes.filter((n) => {
      if (state.filterScope === 'route' && n.route !== r) return false;
      if (!state.showResolved && n.lifecycle !== 'active') return false;
      return true;
    });
  }

  function activeRouteHighlightNotes() {
    const r = currentRoute();
    return state.notes.filter((n) => n.route === r && n.lifecycle !== 'archived');
  }

  // --- Rendering ---
  function renderHighlights() {
    highlightsLayer.replaceChildren();
    if (!state.highlightsVisible) return;

    const list = activeRouteHighlightNotes();
    for (const note of list) {
      if (note.lifecycle === 'resolved' && !state.showResolved) continue;
      const clsState = note.lifecycle === 'resolved' ? ' resolved' : (note.asked ? ' asked' : '');
      const clsAct = state.activeNoteId === note.id ? ' active' : '';

      if (note.kind === 'quote') {
        const rects = findQuoteClientRects(note);
        if (!rects.length) continue;
        for (const r of rects) {
          if (r.bottom < -40 || r.top > window.innerHeight + 40) continue;
          const hl = el('div', {
            class: `rc-hl-rect${clsState}${clsAct}`,
            style: {
              left: `${r.left}px`,
              top: `${r.top}px`,
              width: `${r.width}px`,
              height: `${r.height}px`,
            },
            title: `#${note.number} ${note.messages[0]?.text || note.quote?.exact || ''}`,
            onclick: (ev) => {
              ev.stopPropagation();
              state.activeNoteId = note.id;
              state.drawerOpen = true;
              renderAll();
            },
          });
          highlightsLayer.appendChild(hl);
        }
        // Small numbered pin at top-right of first visible rect
        const first = rects[0];
        if (first.bottom >= 0 && first.top <= window.innerHeight) {
          const pin = el('div', {
            class: `rc-pin${clsState}`,
            style: { left: `${Math.max(4, first.left - 14)}px`, top: `${Math.max(4, first.top - 10)}px` },
            text: String(note.number),
            onclick: (ev) => {
              ev.stopPropagation();
              state.activeNoteId = note.id;
              state.drawerOpen = true;
              renderAll();
            },
          });
          highlightsLayer.appendChild(pin);
        }
      } else if (note.kind === 'box' && note.box) {
        const left = note.box.x + note.box.scrollX - window.scrollX;
        const top = note.box.y + note.box.scrollY - window.scrollY;
        if (top + note.box.height < -40 || top > window.innerHeight + 40) continue;
        const boxEl = el('div', {
          class: `rc-box-rect${clsState}${clsAct}`,
          style: {
            left: `${left}px`,
            top: `${top}px`,
            width: `${note.box.width}px`,
            height: `${note.box.height}px`,
          },
          onclick: (ev) => {
            ev.stopPropagation();
            state.activeNoteId = note.id;
            state.drawerOpen = true;
            renderAll();
          },
        });
        const pin = el('div', {
          class: `rc-pin${clsState}`,
          style: { left: `${Math.max(4, left - 6)}px`, top: `${Math.max(4, top - 12)}px` },
          text: String(note.number),
          onclick: (ev) => {
            ev.stopPropagation();
            state.activeNoteId = note.id;
            state.drawerOpen = true;
            renderAll();
          },
        });
        highlightsLayer.appendChild(boxEl);
        highlightsLayer.appendChild(pin);
      }
    }
  }

  function renderBoxOverlay() {
    overlayLayer.replaceChildren();
    if (!state.boxMode) return;
    const arm = el('div', { class: 'rc-box-arm' });
    let marquee = null;

    arm.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      state.dragStart = { x: ev.clientX, y: ev.clientY };
      marquee = el('div', { class: 'rc-marquee' });
      overlayLayer.appendChild(marquee);
    });
    arm.addEventListener('pointermove', (ev) => {
      if (!state.dragStart || !marquee) return;
      const x = Math.min(state.dragStart.x, ev.clientX);
      const y = Math.min(state.dragStart.y, ev.clientY);
      const w = Math.abs(ev.clientX - state.dragStart.x);
      const h = Math.abs(ev.clientY - state.dragStart.y);
      Object.assign(marquee.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    });
    arm.addEventListener('pointerup', (ev) => {
      if (!state.dragStart) return;
      const x = Math.min(state.dragStart.x, ev.clientX);
      const y = Math.min(state.dragStart.y, ev.clientY);
      const w = Math.abs(ev.clientX - state.dragStart.x);
      const h = Math.abs(ev.clientY - state.dragStart.y);
      state.dragStart = null;
      state.boxMode = false;
      if (w > 12 && h > 12) {
        state.pendingBox = { x, y, width: w, height: h, scrollX: window.scrollX, scrollY: window.scrollY };
        state.pendingSelection = null;
      }
      renderAll();
    });

    overlayLayer.appendChild(arm);
  }

  function renderPill() {
    const pos = state.pillPos || loadPillPos();
    state.pillPos = pos;
    const count = state.notes.filter((n) => n.route === currentRoute() && n.lifecycle === 'active').length;
    const pill = el('div', {
      class: 'rc-pill',
      style: {
        left: `${pos.left}px`,
        top: `${pos.top}px`,
      },
      title: '协同伴读 (Alt+R 展开/收起 · Alt+Q 发送给 Agent)',
      onclick: () => {
        state.drawerOpen = !state.drawerOpen;
        renderAll();
      },
    }, [
      el('span', { text: '📖 伴读' }),
      el('span', { class: 'rc-pill-badge', text: String(count) }),
    ]);
    uiLayer.appendChild(pill);
  }

  function renderSelectionMenu() {
    const sel = state.pendingSelection;
    if (!sel || sel.composing) return;
    const top = clamp(sel.rect.y - 42, 8, window.innerHeight - 48);
    const left = clamp(sel.rect.x, 8, window.innerWidth - 260);
    const menu = el('div', {
      class: 'rc-sel-menu',
      style: { left: `${left}px`, top: `${top}px` },
      onmousedown: (ev) => ev.preventDefault(),
    }, [
      el('button', {
        class: 'rc-sel-btn',
        text: '✨ 高亮',
        onclick: async () => {
          const snap = state.pendingSelection;
          state.pendingSelection = null;
          window.getSelection()?.removeAllRanges();
          if (snap) await createNote({ kind: 'quote', quote: snap, comment: '', ask: false });
        },
      }),
      el('button', {
        class: 'rc-sel-btn',
        text: '💬 批注',
        onclick: () => {
          if (state.pendingSelection) {
            state.pendingSelection.composing = true;
            renderAll();
          }
        },
      }),
      el('button', {
        class: 'rc-sel-btn primary',
        text: '🤖 问 Agent',
        onclick: () => {
          if (state.pendingSelection) {
            state.pendingSelection.composing = true;
            state.pendingSelection.askDefault = true;
            renderAll();
          }
        },
      }),
    ]);
    uiLayer.appendChild(menu);
  }

  function renderComposer() {
    const isQuote = state.pendingSelection && state.pendingSelection.composing;
    const isBox = !!state.pendingBox;
    if (!isQuote && !isBox) return;

    const anchorRect = isQuote
      ? state.pendingSelection.rect
      : { x: state.pendingBox.x, y: state.pendingBox.y + state.pendingBox.height };
    const left = clamp(anchorRect.x, 12, window.innerWidth - 336);
    const top = clamp((anchorRect.y || 100) + 10, 12, window.innerHeight - 230);

    const ta = el('textarea', {
      class: 'rc-textarea',
      placeholder: isQuote ? '写下你的想法、疑问或笔记… (Ctrl+Enter 发送)' : '描述这个区域/图表要讨论的点…',
    });

    const save = async (ask) => {
      const text = ta.value.trim();
      if (isQuote) {
        const snap = state.pendingSelection;
        state.pendingSelection = null;
        window.getSelection()?.removeAllRanges();
        await createNote({ kind: 'quote', quote: snap, comment: text, ask });
      } else {
        const b = state.pendingBox;
        state.pendingBox = null;
        await createNote({ kind: 'box', box: b, comment: text, ask });
      }
      if (ask) state.drawerOpen = true;
      renderAll();
    };

    ta.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        save(true);
      } else if (ev.key === 'Escape') {
        state.pendingSelection = null;
        state.pendingBox = null;
        renderAll();
      }
    });

    const box = el('div', {
      class: 'rc-composer',
      style: { left: `${left}px`, top: `${top}px` },
    }, [
      isQuote
        ? el('div', { class: 'rc-quote-preview', text: `“${state.pendingSelection.exact.slice(0, 140)}”` })
        : el('div', { class: 'rc-quote-preview', text: `▭ 区域框选 (${Math.round(state.pendingBox.width)}×${Math.round(state.pendingBox.height)})` }),
      ta,
      el('div', { class: 'rc-row' }, [
        el('button', {
          class: 'rc-btn sm',
          text: '取消',
          onclick: () => {
            state.pendingSelection = null;
            state.pendingBox = null;
            renderAll();
          },
        }),
        el('div', { style: { display: 'flex', gap: '6px' } }, [
          el('button', { class: 'rc-btn sm', text: '仅保存', onclick: () => save(false) }),
          el('button', { class: 'rc-btn sm primary', text: '保存并问 Agent', onclick: () => save(true) }),
        ]),
      ]),
    ]);
    uiLayer.appendChild(box);
    setTimeout(() => ta.focus(), 10);
  }

  function renderDrawer() {
    if (!state.drawerOpen) return;
    const list = routeNotes();

    const header = el('div', { class: 'rc-drawer-hd' }, [
      el('div', { class: 'rc-drawer-title' }, [
        el('span', { text: `📖 协同伴读 · v${VERSION}` }),
        el('button', {
          class: 'rc-btn sm',
          text: '✕',
          onclick: () => { state.drawerOpen = false; renderAll(); },
        }),
      ]),
      el('div', { class: 'rc-drawer-meta', text: `Session: ${state.sessionId}` }),
      el('div', { class: 'rc-row' }, [
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('button', {
            class: `rc-btn sm${state.boxMode ? ' active' : ''}`,
            text: state.boxMode ? '▭ 框选中…' : '▭ 拉框',
            onclick: () => {
              state.boxMode = !state.boxMode;
              renderAll();
            },
          }),
          el('button', {
            class: `rc-btn sm${state.highlightsVisible ? ' active' : ''}`,
            text: state.highlightsVisible ? '👁 显示' : '👁 已隐藏',
            onclick: () => {
              state.highlightsVisible = !state.highlightsVisible;
              renderAll();
            },
          }),
        ]),
        el('div', { style: { display: 'flex', gap: '4px' } }, [
          el('button', {
            class: `rc-btn sm${state.filterScope === 'route' ? ' active' : ''}`,
            text: state.filterScope === 'route' ? '本页' : '全 Session',
            onclick: () => {
              state.filterScope = state.filterScope === 'route' ? 'session' : 'route';
              renderAll();
            },
          }),
          el('button', {
            class: `rc-btn sm${state.showResolved ? ' active' : ''}`,
            text: state.showResolved ? '含已解决' : '仅活跃',
            onclick: () => {
              state.showResolved = !state.showResolved;
              renderAll();
            },
          }),
        ]),
      ]),
    ]);

    const body = el('div', { class: 'rc-drawer-body' });
    if (!list.length) {
      body.appendChild(el('div', {
        class: 'rc-empty',
        text: '还没有批注。\n直接选中网页上的文字即可弹出「高亮 / 批注 / 问 Agent」菜单，或点击上方「▭ 拉框」标注图表。',
      }));
    } else {
      for (const note of list) {
        const replyInput = el('textarea', {
          class: 'rc-textarea',
          style: { minHeight: '42px' },
          placeholder: '继续追问或补充评论…',
        });
        const card = el('div', {
          class: `rc-card${state.activeNoteId === note.id ? ' active' : ''}${note.lifecycle === 'resolved' ? ' resolved' : ''}`,
          onclick: () => {
            state.activeNoteId = note.id;
            renderHighlights();
          },
        }, [
          el('div', { class: 'rc-card-top' }, [
            el('span', { text: `#${note.number} · ${note.kind === 'box' ? '▭ 框选' : '✨ 划词'}${note.asked ? ' · 待 Agent 回复' : ''}${note.lifecycle === 'resolved' ? ' · 已解决' : ''}` }),
            el('button', {
              class: 'rc-btn sm',
              text: note.lifecycle === 'resolved' ? '重开' : '解决',
              onclick: async (ev) => {
                ev.stopPropagation();
                await setLifecycle(note.id, note.lifecycle === 'resolved' ? 'active' : 'resolved', { by: 'human' });
              },
            }),
          ]),
          note.quote?.exact
            ? el('div', { class: 'rc-quote-preview', text: `“${note.quote.exact}”` })
            : el('div', { class: 'rc-quote-preview', text: `▭ 区域 (${note.box?.width || 0}×${note.box?.height || 0}) @ ${note.route}` }),
          ...note.messages.map((m) =>
            el('div', { class: `rc-msg ${m.author}` }, [
              el('div', { class: 'rc-msg-meta', text: `${m.author === 'agent' ? '🤖 Agent' : '🧑 我'} · ${new Date(m.at).toLocaleTimeString()}` }),
              el('div', { text: m.text }),
            ])
          ),
          el('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '2px' } }, [
            replyInput,
            el('div', { class: 'rc-row' }, [
              el('span', { style: { fontSize: '10px', color: '#9ca3af' }, text: note.id }),
              el('div', { style: { display: 'flex', gap: '4px' } }, [
                el('button', {
                  class: 'rc-btn sm',
                  text: '追加',
                  onclick: async (ev) => {
                    ev.stopPropagation();
                    if (!replyInput.value.trim()) return;
                    await addMessage(note.id, { author: 'human', text: replyInput.value, triggerSend: false });
                  },
                }),
                el('button', {
                  class: 'rc-btn sm primary',
                  text: '发送 Agent',
                  onclick: async (ev) => {
                    ev.stopPropagation();
                    if (!replyInput.value.trim()) return;
                    await addMessage(note.id, { author: 'human', text: replyInput.value, triggerSend: true });
                    toast(`已发送 #${note.number} 给 Agent`);
                  },
                }),
              ]),
            ]),
          ]),
        ]);
        body.appendChild(card);
      }
    }

    const footer = el('div', { class: 'rc-drawer-ft' }, [
      el('button', {
        class: 'rc-btn sm warn',
        text: '↻ Reset UI',
        title: '从 IndexedDB 重新加载并重绘（不删笔记）',
        onclick: () => api.reset({ clearDb: false }),
      }),
      el('button', {
        class: 'rc-btn sm primary',
        text: '📤 发送队列 (Alt+Q)',
        onclick: () => api.sendToAgent({ trigger: 'button' }),
      }),
    ]);

    uiLayer.appendChild(el('div', { class: 'rc-drawer' }, [header, body, footer]));
  }

  function renderAll() {
    if (state.tornDown) return;
    renderHighlights();
    renderBoxOverlay();
    uiLayer.replaceChildren();
    renderPill();
    renderSelectionMenu();
    renderComposer();
    renderDrawer();
  }

  // --- Event Listeners (all tracked for clean teardown!) ---
  const onMouseUp = (ev) => {
    if (state.tornDown || state.boxMode) return;
    if (host.contains(ev.target)) return;
    setTimeout(() => {
      if (state.tornDown) return;
      if (state.pendingSelection?.composing || state.pendingBox) return;
      const snap = getSelectionSnapshot();
      state.pendingSelection = snap;
      renderAll();
    }, 10);
  };

  const onMouseDown = (ev) => {
    if (state.tornDown) return;
    if (host.contains(ev.target)) return;
    if (state.pendingSelection && !state.pendingSelection.composing) {
      state.pendingSelection = null;
      renderAll();
    }
  };

  const onKeyDown = (ev) => {
    if (state.tornDown) return;
    if (ev.key === 'Escape' && state.boxMode) {
      state.boxMode = false;
      state.dragStart = null;
      renderAll();
    } else if (ev.altKey && (ev.key === 'r' || ev.key === 'R')) {
      ev.preventDefault();
      state.drawerOpen = !state.drawerOpen;
      renderAll();
    } else if (ev.altKey && (ev.key === 'q' || ev.key === 'Q')) {
      ev.preventDefault();
      api.sendToAgent({ trigger: 'hotkey' });
    }
  };

  let rafPending = false;
  const scheduleRepaint = () => {
    if (state.tornDown || rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      renderHighlights();
    });
  };

  const routeInterval = setInterval(() => {
    if (state.tornDown) return;
    const r = currentRoute();
    if (r !== state.routeObserverUrl) {
      state.routeObserverUrl = r;
      state.pendingSelection = null;
      renderAll();
    }
  }, 500);

  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', scheduleRepaint, { passive: true, capture: true });
  window.addEventListener('resize', scheduleRepaint, { passive: true });

  // --- Public Agent & Lifecycle API ---
  const api = {
    version: VERSION,
    instanceId,
    get ready() { return state.ready && !state.tornDown; },

    getSummary() {
      const r = currentRoute();
      const active = state.notes.filter((n) => n.lifecycle === 'active');
      const onRoute = state.notes.filter((n) => n.route === r && n.lifecycle === 'active');
      return {
        version: VERSION,
        instanceId,
        ready: api.ready,
        dbAvailable,
        sessionId: state.sessionId,
        currentRoute: r,
        latestSeq: state.latestSeq,
        eventSeq: state.eventSeq,
        highlightsVisible: state.highlightsVisible,
        drawerOpen: state.drawerOpen,
        counts: {
          total: state.notes.length,
          active: active.length,
          onRoute: onRoute.length,
          asked: active.filter((n) => n.asked).length,
          resolved: state.notes.filter((n) => n.lifecycle === 'resolved').length,
          archived: state.notes.filter((n) => n.lifecycle === 'archived').length,
        },
      };
    },

    getNotes({ sessionId = null, routeOnly = false, sinceSeq = 0, order = 'newest', includeArchived = false } = {}) {
      let arr = state.notes.slice();
      if (sessionId) arr = arr.filter((n) => n.sessionId === sessionId);
      if (routeOnly) {
        const r = currentRoute();
        arr = arr.filter((n) => n.route === r);
      }
      if (!includeArchived) arr = arr.filter((n) => n.lifecycle !== 'archived');
      if (sinceSeq > 0) arr = arr.filter((n) => (n.seq || 0) > sinceSeq);
      arr.sort((a, b) => order === 'oldest' ? (a.seq - b.seq) : (b.seq - a.seq));
      return arr;
    },

    exportSession() {
      const session = state.sessions.get(state.sessionId) || { id: state.sessionId, title: state.sessionId };
      return {
        exportedAt: new Date().toISOString(),
        version: VERSION,
        session,
        notes: state.notes.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)),
      };
    },

    async switchSession(sessionId, title = null) {
      state.sessionId = sessionId;
      saveSessionId(sessionId);
      await ensureSession(sessionId, title || sessionId);
      await hydrateFromDb();
      emit('session_switched', { sessionId });
      renderAll();
      return api.getSummary();
    },

    replyToNote(noteId, { text, author = 'agent' } = {}) {
      return addMessage(noteId, { author, text, triggerSend: false });
    },

    resolveNote(noteId, { by = 'agent', reason = 'resolved' } = {}) {
      return setLifecycle(noteId, 'resolved', { by, reason });
    },

    setDrawerOpen(open) {
      state.drawerOpen = !!open;
      renderAll();
    },

    setHighlightsVisible(vis) {
      state.highlightsVisible = !!vis;
      renderAll();
    },

    sendToAgent({ trigger = 'api', noteId = null } = {}) {
      emit('send', { trigger, noteId, activeCount: state.notes.filter((n) => n.lifecycle === 'active').length });
      toast('已唤醒 Agent 处理伴读批注');
      return api.getSummary();
    },

    waitForUpdate(sinceEventSeq = state.eventSeq, timeoutMs = 25000, opts = {}) {
      if (state.tornDown) {
        return Promise.resolve({ timeout: true, tornDown: true, eventSeq: state.eventSeq, latestSeq: state.latestSeq });
      }
      const eventsList = opts && Array.isArray(opts.events) ? opts.events : null;
      const eventSet = eventsList && eventsList.length && !eventsList.includes('all') ? new Set(eventsList) : null;

      // Return immediately if matching event already occurred after sinceEventSeq
      const missed = state.events.find((e) => e.eventSeq > sinceEventSeq && (!eventSet || eventSet.has(e.type)));
      if (missed) {
        return Promise.resolve({ timeout: false, eventSeq: state.eventSeq, latestSeq: state.latestSeq, event: missed });
      }

      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          state.waiters = state.waiters.filter((w) => w.timer !== timer);
          resolve({ timeout: true, eventSeq: state.eventSeq, latestSeq: state.latestSeq });
        }, Math.max(500, Math.min(timeoutMs, 120000)));
        state.waiters.push({ timer, resolve, eventSet });
      });
    },

    async reset({ clearDb = false, clearSession = false } = {}) {
      if (clearDb) {
        await idbClear(STORE_NOTES);
        await idbClear(STORE_SESSIONS);
        state.notes = [];
        state.sessions.clear();
        state.latestSeq = 0;
      } else if (clearSession) {
        const remaining = (await idbGetAll(STORE_NOTES)).filter((n) => n.sessionId !== state.sessionId);
        await idbClear(STORE_NOTES);
        for (const n of remaining) await idbPut(STORE_NOTES, n);
        state.notes = [];
        state.latestSeq = 0;
      }
      state.pendingSelection = null;
      state.pendingBox = null;
      state.boxMode = false;
      state.dragStart = null;
      await hydrateFromDb();
      emit('reset', { clearDb, clearSession });
      renderAll();
      toast(clearDb ? '已清空离线 DB 并重置' : '已从离线 DB 重新加载');
      return api.getSummary();
    },

    teardown({ keepDb = true, reason = 'manual' } = {}) {
      if (state.tornDown) return { ok: true, already: true };
      state.tornDown = true;
      state.ready = false;
      clearInterval(routeInterval);
      clearTimeout(toastTimer);
      document.removeEventListener('mouseup', onMouseUp, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', scheduleRepaint, true);
      window.removeEventListener('resize', scheduleRepaint);
      // Wake pending waiters cleanly
      for (const w of state.waiters) {
        clearTimeout(w.timer);
        w.resolve({ timeout: true, tornDown: true, eventSeq: state.eventSeq, latestSeq: state.latestSeq });
      }
      state.waiters = [];
      host.remove();
      if (!keepDb) {
        idbClear(STORE_NOTES);
        idbClear(STORE_SESSIONS);
      }
      if (NS.modules.reading_companion?.instanceId === instanceId) {
        delete NS.modules.reading_companion;
      }
      console.log(`[reading_companion] torn down (${reason}, instance=${instanceId})`);
      return { ok: true, reason, instanceId };
    },
  };

  NS.modules.reading_companion = api;

  async function mount() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', mount, { once: true });
      return;
    }
    document.body.appendChild(host);
    state.sessionId = loadInitialSessionId();
    state.pillPos = loadPillPos();
    await hydrateFromDb();
    state.ready = true;
    renderAll();
    if (window.__playwright_companion_reading_autostart__ === 'expanded') {
      state.drawerOpen = true;
      renderAll();
    }
    console.log(`[reading_companion] mounted v${VERSION} (${instanceId}), session=${state.sessionId}, notes=${state.notes.length}`);
  }

  mount();
})();
