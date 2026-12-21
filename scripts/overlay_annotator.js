/**
 * Browser Interactive Multi-Box Overlay Annotator & DOM Element Inspector (v3.0.0)
 *
 * Injected into active web pages via Playwright (`browser_evaluate` or `--init-script`).
 * Implements the Real-Time / Live co-working surface pattern:
 * - Orthogonal `lifecycle` (active | archived | purged) x `presence` (visible | offscreen | detached)
 * - 3-tier resilient Anchor Fingerprints + throttled lazy SPA re-binding across tab/modal switches
 * - Stealth-by-default boxes with `Alt+H` toggle & toolbar eye button (zero bare-`Alt` hijack)
 * - Three-tier Recycle Bin + newest-first `seq` mailbox API for coding agents
 */
(() => {
  // 0. Tear down any previous instance (DOM + listeners + observers + history hooks) if present
  if (typeof window.__overlay_cleanup__ === 'function') {
    try { window.__overlay_cleanup__(); } catch (_) {}
  }

  let initialized = false;
  let domLoadedHandler = null;
  let bodyObserver = null;

  // Trusted Types Policy for strict CSP environments (e.g. Google Flow, Google.com)
  let ttPolicy = null;
  if (typeof window !== 'undefined' && window.trustedTypes && typeof window.trustedTypes.createPolicy === 'function') {
    try {
      ttPolicy = window.trustedTypes.createPolicy('playwright_companion', {
        createHTML: s => s
      });
    } catch (_) {
      try {
        ttPolicy = window.trustedTypes.defaultPolicy || null;
      } catch (_) {}
    }
  }
  const setHTML = (el, html) => {
    if (ttPolicy) {
      el.innerHTML = ttPolicy.createHTML(html);
    } else {
      el.innerHTML = html;
    }
  };
  const clearEl = (el) => {
    if (!el) return;
    if (typeof el.replaceChildren === 'function') {
      el.replaceChildren();
    } else {
      el.textContent = '';
    }
  };

  let teardown = () => {
    if (domLoadedHandler) {
      document.removeEventListener('DOMContentLoaded', domLoadedHandler);
      window.removeEventListener('load', domLoadedHandler);
      domLoadedHandler = null;
    }
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    if (window.__overlay_cleanup__ === teardown) delete window.__overlay_cleanup__;
    if (window.__playwright_companion__?.modules?.overlay_annotator) {
      delete window.__playwright_companion__.modules.overlay_annotator;
    }
  };
  window.__overlay_cleanup__ = teardown;

  // Pre-register namespace for immediate discovery across all lifecycle stages
  window.__playwright_companion__ = window.__playwright_companion__ || {
    version: '1.0.0',
    modules: {}
  };

  // Provide early impression placeholder if queried before DOMContentLoaded
  if (!window.__playwright_companion__.modules.overlay_annotator) {
    window.__playwright_companion__.modules.overlay_annotator = {
      version: '3.0.0',
      get ready() {
        if (!initialized && document.body) {
          init();
        }
        return initialized;
      }
    };
  }

  function init() {
    if (initialized) return;
    if (document.getElementById('__overlay_container__')) return;
    if (!document.body) return;

    initialized = true;
    if (domLoadedHandler) {
      document.removeEventListener('DOMContentLoaded', domLoadedHandler);
      window.removeEventListener('load', domLoadedHandler);
      domLoadedHandler = null;
    }
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }

    // 1. Utilities: route, escaping, ID/class denoising, text similarity
    const cssEscape = (val) => {
      const s = String(val ?? '');
      if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(s);
      }
      return s.replace(/([^\w-])/g, '\\$1');
    };
    const normalizeText = (txt) => String(txt ?? '').trim().replace(/\s+/g, ' ');
    const currentRoute = () => `${window.location.pathname || '/'}${window.location.search || ''}${window.location.hash || ''}`;

    const GENERATED_ID_PATTERNS = [
      /^[:_]r[0-9a-z]+:?$/i,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      /^[0-9a-f]{12,}$/i,
      /^[0-9a-f]{6,}(?:-[0-9a-f]{4,})+$/i,
      /^\d+$/,
      /^(?:ember\d+|radix-|headlessui-|react-select-|mui-|rc_select_)/i
    ];
    function isGeneratedId(id) {
      if (!id) return true;
      const s = String(id).trim();
      if (!s) return true;
      return GENERATED_ID_PATTERNS.some(re => re.test(s));
    }

    const TRANSIENT_CLASSES = new Set([
      'active', 'selected', 'open', 'is-open', 'is-active', 'is-selected',
      'focused', 'is-focused', 'hover', 'disabled', 'hidden', 'visible',
      'show', 'showing', 'collapsed', 'expanded'
    ]);
    function getStableClasses(el) {
      const raw = el && el.className ? String(el.className).trim() : '';
      if (!raw) return [];
      const out = [];
      for (const cls of raw.split(/\s+/)) {
        if (!cls || cls.length > 48) continue;
        if (TRANSIENT_CLASSES.has(cls.toLowerCase())) continue;
        if (cls.includes(':') || cls.includes('[') || cls.includes(']')) continue;
        if (/__[A-Za-z0-9_-]{4,}/.test(cls)) continue;
        if (/_[a-f0-9]{5,}$/i.test(cls)) continue;
        if (/^(?:css|sc|emotion)-[a-z0-9_-]+$/i.test(cls)) continue;
        if (/^[a-z]{1,2}[0-9]{4,}$/i.test(cls)) continue;
        if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(cls)) out.push(cls);
        if (out.length >= 2) break;
      }
      return out;
    }

    function isUniqueSelector(sel) {
      if (!sel) return false;
      try {
        return document.querySelectorAll(sel).length === 1;
      } catch (_) {
        return false;
      }
    }

    function findL1Selector(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = el.tagName.toLowerCase();
      const testAttrs = ['data-testid', 'data-test', 'data-cy', 'data-item-uid'];
      for (const attr of testAttrs) {
        const val = el.getAttribute(attr);
        if (val) {
          const sel = `[${attr}="${cssEscape(val)}"]`;
          if (isUniqueSelector(sel)) return sel;
        }
      }
      if (el.id && !isGeneratedId(el.id)) {
        const sel = `#${cssEscape(el.id)}`;
        if (isUniqueSelector(sel)) return sel;
      }
      const role = el.getAttribute('role');
      const ariaLabel = el.getAttribute('aria-label');
      if (role && ariaLabel) {
        const sel = `${tag}[role="${cssEscape(role)}"][aria-label="${cssEscape(ariaLabel)}"]`;
        if (isUniqueSelector(sel)) return sel;
      }
      if (ariaLabel) {
        const sel = `${tag}[aria-label="${cssEscape(ariaLabel)}"]`;
        if (isUniqueSelector(sel)) return sel;
      }
      const nameAttr = el.getAttribute('name');
      if (nameAttr) {
        const sel = `${tag}[name="${cssEscape(nameAttr)}"]`;
        if (isUniqueSelector(sel)) return sel;
      }
      if (tag === 'a') {
        const hrefAttr = el.getAttribute('href');
        if (hrefAttr && hrefAttr !== '#') {
          const sel = `a[href="${cssEscape(hrefAttr)}"]`;
          if (isUniqueSelector(sel)) return sel;
        }
      }
      return null;
    }

    function buildL2Selector(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return '';
      const parts = [];
      let curr = el;
      let depth = 0;
      while (curr && curr.nodeType === Node.ELEMENT_NODE && curr !== document.documentElement && curr !== document.body && depth < 12) {
        if (curr !== el) {
          const anchorL1 = findL1Selector(curr);
          if (anchorL1) {
            parts.unshift(anchorL1);
            break;
          }
        }
        const tag = curr.tagName.toLowerCase();
        let seg = tag;
        const stableClasses = getStableClasses(curr);
        if (stableClasses.length > 0) {
          seg += stableClasses.map(c => `.${cssEscape(c)}`).join('');
        }
        const parent = curr.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(item => item.tagName.toLowerCase() === tag);
          if (siblings.length > 1) {
            seg += `:nth-of-type(${siblings.indexOf(curr) + 1})`;
          }
        }
        parts.unshift(seg);
        curr = parent;
        depth++;
      }
      return parts.join(' > ');
    }

    function getUniqueCssSelector(el) {
      return findL1Selector(el) || buildL2Selector(el);
    }

    function getAriaDescription(el) {
      return el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt') || '';
    }

    function extractAnchorFingerprint(el) {
      const r = el.getBoundingClientRect();
      return {
        l1Selector: findL1Selector(el),
        l2Selector: buildL2Selector(el),
        tagName: el.tagName.toUpperCase(),
        textPrefix: normalizeText(el.innerText || el.textContent || '').slice(0, 64),
        originRoute: currentRoute(),
        rectSnapshot: {
          x: Math.round(r.x + window.scrollX),
          y: Math.round(r.y + window.scrollY),
          width: Math.round(r.width),
          height: Math.round(r.height)
        }
      };
    }

    function bigrams(str) {
      const out = new Set();
      for (let i = 0; i < str.length - 1; i++) {
        out.add(str.slice(i, i + 2));
      }
      return out;
    }

    function weakTextMatch(storedText, candidateEl) {
      const a = normalizeText(storedText || '').slice(0, 64);
      if (!a || /^\d+$/.test(a)) return true;
      const b = normalizeText(candidateEl?.innerText || candidateEl?.textContent || '').slice(0, 64);
      if (!b) return false;
      const al = a.toLowerCase();
      const bl = b.toLowerCase();
      if (al === bl || al.includes(bl) || bl.includes(al)) return true;

      const toksA = al.split(/[\s,.;:!?()[\]{}"']+/).filter(Boolean);
      const toksB = new Set(bl.split(/[\s,.;:!?()[\]{}"']+/).filter(Boolean));
      if (toksA.length > 1 && toksB.size > 0) {
        let hits = 0;
        for (const t of toksA) if (toksB.has(t)) hits++;
        if (hits / Math.max(toksA.length, toksB.size) >= 0.5) return true;
      }

      if (al.length >= 2 && bl.length >= 2) {
        const bgA = bigrams(al);
        const bgB = bigrams(bl);
        let hits = 0;
        for (const g of bgA) if (bgB.has(g)) hits++;
        if (hits / Math.min(bgA.size, bgB.size) >= 0.5) return true;
      }
      return false;
    }

    // 2. Root Container — top-layer popover="manual" host so the overlay always
    // renders above modal <dialog>s and page popovers. Child layers share this
    // single top-layer stacking context (overlay < boxes < ghost < popup < toolbar < toast).
    const root = document.createElement('div');
    root.id = '__overlay_container__';
    root.setAttribute('popover', 'manual');
    root.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;user-select:none;z-index:2147483647;';

    const styleEl = document.createElement('style');
    styleEl.textContent = `
      #__overlay_container__::backdrop { display: none; }
      @keyframes agentPulse { 0%,100% { transform: scale(1); opacity:1; } 50% { transform: scale(1.2); opacity:0.8; } }
      .overlay-btn { cursor:pointer; font-size:12px; font-weight:500; border-radius:6px; border:none; transition:all 0.15s ease; font-family:inherit; }
      .overlay-btn:hover { filter: brightness(1.15); transform: translateY(-1px); }
      .overlay-btn:active { transform: translateY(0); }
    `;
    root.appendChild(styleEl);

    // 3. Global Store (Real-Time Ephemeral Inbox + Recycle Bin)
    const annotations = []; // holds active + archived (purged items are removed)
    const runtimeAnchors = new Map(); // annoId -> { anno, els: Element[], fit: {x,y,w,h} }
    let annotationCounter = 0;
    let seqCounter = 0;
    let eventSeq = 0;
    let lastEvent = null;
    const changeWaiters = new Set();
    let paused = false;
    let folded = true;
    let hidden = false;
    let boxesVisible = false;
    let editingId = null;
    let drawerOpen = false;
    let drawerTab = 'active'; // 'active' | 'bin'
    let firstStealthToastShown = false;

    const toViewportBox = (box) => ({
      x: Math.round(box.x - window.scrollX),
      y: Math.round(box.y - window.scrollY),
      width: Math.round(box.width),
      height: Math.round(box.height)
    });

    const cloneElementInfo = (elInfo, useViewport) => ({
      ...elInfo,
      rect: useViewport ? toViewportBox(elInfo.rect) : { ...elInfo.rect }
    });

    const serializeAnnotation = (anno, useViewport = false) => ({
      id: anno.id,
      number: anno.number,
      seq: anno.seq,
      createdAt: anno.createdAt,
      updatedAt: anno.updatedAt,
      lifecycle: anno.lifecycle,
      hidden: anno.hidden,
      presence: anno.presence,
      inViewport: anno.inViewport,
      routeMatches: anno.routeMatches,
      detachedAt: anno.detachedAt,
      originUrl: anno.originUrl,
      originRoute: anno.originRoute,
      archivedAt: anno.archivedAt,
      archivedBy: anno.archivedBy,
      archiveReason: anno.archiveReason,
      anchored: anno.anchored,
      anchor: anno.anchor ? { ...anno.anchor } : null,
      box: useViewport ? toViewportBox(anno.box) : { ...anno.box },
      viewportBox: toViewportBox(anno.box),
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1
      },
      comment: anno.comment,
      elements: anno.elements.map(elInfo => cloneElementInfo(elInfo, useViewport))
    });

    function syncLegacyGlobals() {
      const activeNewest = annotations
        .filter(a => a.lifecycle === 'active')
        .sort((a, b) => b.seq - a.seq);
      window.__overlay_annotations__ = activeNewest;
      window.__selected_elements__ = activeNewest;
    }
    window.__overlay_annotations__ = [];
    window.__selected_elements__ = window.__overlay_annotations__;
    window.__overlay_annotations_viewport__ = (opts) => getViewportAnnotations(opts);

    // 4. Unified Floating Control Bar (morphs between compact circular launcher & expanded toolbar)
    const toolbar = document.createElement('div');
    toolbar.id = '__overlay_toolbar__';
    toolbar.style.cssText = 'position:fixed;right:20px;bottom:20px;background:linear-gradient(135deg,#0f172a,#1e293b);color:#f8fafc;box-shadow:0 10px 25px -5px rgba(0,0,0,0.5),0 0 0 1px rgba(255,255,255,0.12);pointer-events:auto;z-index:2147483649;backdrop-filter:blur(8px);transition:width 0.22s cubic-bezier(0.16,1,0.3,1),height 0.22s cubic-bezier(0.16,1,0.3,1),border-radius 0.22s cubic-bezier(0.16,1,0.3,1),padding 0.22s cubic-bezier(0.16,1,0.3,1);box-sizing:border-box;user-select:none;display:flex;align-items:center;justify-content:center;';

    const foldedView = document.createElement('div');
    foldedView.id = '__overlay_folded_view__';
    foldedView.style.cssText = 'display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-size:22px;user-select:none;cursor:pointer;';
    foldedView.title = 'Open overlay (Alt+A \u00b7 drag to move)';
    setHTML(foldedView, `
      <span id="__overlay_fab_icon__">&#x270E;</span>
      <span id="__overlay_fab_badge__" style="position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 4px;border-radius:9999px;background:#2563eb;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;box-sizing:border-box;"></span>
    `);
    toolbar.appendChild(foldedView);

    const expandedView = document.createElement('div');
    expandedView.id = '__overlay_expanded_view__';
    expandedView.style.cssText = 'display:none;align-items:center;gap:10px;white-space:nowrap;font-size:13px;';
    setHTML(expandedView, `
      <div style="display:flex;align-items:center;gap:8px;">
        <button id="__overlay_fold_btn__" class="overlay-btn" title="Fold into button (Alt+A)" style="background:#10b981;box-shadow:0 0 8px rgba(16,185,129,0.7);color:#0f172a;width:18px;height:18px;padding:0;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:11px;font-weight:900;border:none;transition:all 0.15s ease;line-height:1;">&#x25BE;</button>
        <span style="font-weight:600;letter-spacing:-0.2px;cursor:move;">Multi-Box Overlay Annotator</span>
      </div>
      <span style="color:#64748b;height:12px;border-left:1px solid #334155;"></span>
      <span id="__overlay_status__" style="color:#94a3b8;font-size:12px;cursor:move;">Drag to draw Box #1</span>
      <button id="__overlay_drawer_btn__" class="overlay-btn" title="Open annotations inbox &amp; Recycle Bin" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;height:24px;padding:0 8px;border-radius:9999px;display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;"><span id="__overlay_drawer_btn_label__">&#x1F4CB; 0</span></button>
      <button id="__overlay_boxes_btn__" class="overlay-btn" title="Show annotation boxes (Alt+H)" aria-pressed="false" style="background:#334155;color:#cbd5e1;width:24px;height:24px;padding:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;transition:all 0.15s ease;"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg></button>
      <button id="__overlay_send_btn__" class="overlay-btn" title="Send annotations to agent (Alt+Q)" style="background:#2563eb;color:#fff;height:24px;padding:0 10px;border-radius:9999px;display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;">Send</button>
      <button id="__overlay_pause_btn__" class="overlay-btn" title="Pause annotating (interact with page)" style="background:#f59e0b;color:#1e293b;width:24px;height:24px;padding:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:11px;line-height:1;font-weight:700;">&#x23F8;&#xFE0E;</button>
      <button id="__overlay_clear_btn__" class="overlay-btn" title="Archive all active boxes to Recycle Bin" style="background:#334155;color:#e2e8f0;width:24px;height:24px;padding:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>
      <button id="__overlay_close_btn__" class="overlay-btn" title="Dismiss annotator — press Alt+A to reopen" style="background:#dc2626;color:#fff;width:24px;height:24px;padding:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;line-height:1;">&#x2715;</button>
    `);
    toolbar.appendChild(expandedView);
    root.appendChild(toolbar);

    // Compact Inbox & Recycle Bin Drawer
    const drawer = document.createElement('div');
    drawer.id = '__overlay_drawer__';
    drawer.style.cssText = 'position:fixed;right:20px;bottom:72px;width:360px;max-width:calc(100vw - 24px);max-height:360px;background:#0f172a;color:#f8fafc;border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,0.55),0 0 0 1px rgba(255,255,255,0.14);pointer-events:auto;z-index:2147483649;display:none;flex-direction:column;overflow:hidden;font-size:12px;';
    drawer.addEventListener('mousedown', (e) => e.stopPropagation());
    root.appendChild(drawer);

    // 5. Drag, boxes, ghost, and popup layers (all inside top-layer root)
    const overlay = document.createElement('div');
    overlay.id = '__overlay_drag_layer__';
    overlay.style.cssText = 'position:fixed;inset:0;cursor:crosshair;pointer-events:auto;z-index:2147483645;';
    root.appendChild(overlay);

    // Document-anchored Boxes layer (fixed inside top-layer root, translated by scroll)
    const boxesLayer = document.createElement('div');
    boxesLayer.id = '__overlay_boxes_layer__';
    boxesLayer.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483646;';
    root.appendChild(boxesLayer);

    const ghostBox = document.createElement('div');
    ghostBox.style.cssText = 'position:fixed;border:2px dashed #3b82f6;background:rgba(59,130,246,0.12);pointer-events:none;display:none;z-index:2147483647;border-radius:4px;';
    root.appendChild(ghostBox);

    const popupLayer = document.createElement('div');
    popupLayer.id = '__overlay_popup_layer__';
    popupLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483648;';
    root.appendChild(popupLayer);

    const layerOriginX = 0;
    const layerOriginY = 0;
    function syncBoxesLayerScroll() {
      boxesLayer.style.transform = `translate(${-window.scrollX}px, ${-window.scrollY}px)`;
    }
    syncBoxesLayerScroll();

    function getTopModalDialog() {
      const dialogs = document.querySelectorAll('dialog[open]');
      for (let i = dialogs.length - 1; i >= 0; i--) {
        try {
          if (dialogs[i].matches(':modal')) return dialogs[i];
        } catch (_) {}
      }
      return null;
    }

    let promotingOverlay = false;
    function promoteOverlay() {
      if (promotingOverlay) return;
      const targetParent = getTopModalDialog() || document.body || document.documentElement;
      if (!targetParent) return;
      promotingOverlay = true;
      try {
        if (root.parentElement !== targetParent) {
          if (typeof root.matches === 'function') {
            try { if (root.matches(':popover-open')) root.hidePopover(); } catch (_) {}
          }
          targetParent.appendChild(root);
        }
        if (typeof root.showPopover === 'function') {
          try {
            if (root.matches(':popover-open')) root.hidePopover();
            root.showPopover();
          } catch (_) {}
        }
      } finally {
        promotingOverlay = false;
      }
    }

    promoteOverlay();

    const boundDialogCloses = new WeakSet();
    const origShowModal = typeof HTMLDialogElement !== 'undefined' && HTMLDialogElement.prototype.showModal
      ? HTMLDialogElement.prototype.showModal
      : null;
    const origDialogClose = typeof HTMLDialogElement !== 'undefined' && HTMLDialogElement.prototype.close
      ? HTMLDialogElement.prototype.close
      : null;
    const origShowPopover = typeof HTMLElement !== 'undefined' && HTMLElement.prototype.showPopover
      ? HTMLElement.prototype.showPopover
      : null;

    let wrappedShowModal = null;
    let wrappedDialogClose = null;
    let wrappedShowPopover = null;

    if (origShowModal) {
      wrappedShowModal = function (...args) {
        const ret = origShowModal.apply(this, args);
        if (!boundDialogCloses.has(this)) {
          boundDialogCloses.add(this);
          this.addEventListener('close', promoteOverlay);
        }
        promoteOverlay();
        return ret;
      };
      HTMLDialogElement.prototype.showModal = wrappedShowModal;
    }
    if (origDialogClose) {
      wrappedDialogClose = function (...args) {
        const ret = origDialogClose.apply(this, args);
        promoteOverlay();
        return ret;
      };
      HTMLDialogElement.prototype.close = wrappedDialogClose;
    }
    if (origShowPopover) {
      wrappedShowPopover = function (...args) {
        const ret = origShowPopover.apply(this, args);
        if (this !== root) promoteOverlay();
        return ret;
      };
      HTMLElement.prototype.showPopover = wrappedShowPopover;
    }

    // 6. Status, Hint Toast & Drawer Rendering
    function showHint(msg) {
      const old = document.getElementById('__overlay_hint_toast__');
      if (old) old.remove();
      const toast = document.createElement('div');
      toast.id = '__overlay_hint_toast__';
      toast.style.cssText = 'position:fixed;right:20px;bottom:20px;background:#0f172a;color:#f8fafc;padding:10px 16px;border-radius:9999px;font-size:13px;box-shadow:0 10px 25px -5px rgba(0,0,0,0.5),0 0 0 1px rgba(255,255,255,0.12);z-index:2147483650;pointer-events:none;transition:opacity 0.4s;opacity:1;';
      toast.textContent = msg;
      root.appendChild(toast);
      setTimeout(() => { toast.style.opacity = '0'; }, 3200);
      setTimeout(() => toast.remove(), 3700);
    }

    function computeCounts() {
      const counts = { active: 0, visible: 0, offscreen: 0, detached: 0, hidden: 0, archived: 0 };
      for (const a of annotations) {
        if (a.lifecycle === 'archived') {
          counts.archived++;
          continue;
        }
        if (a.lifecycle !== 'active') continue;
        counts.active++;
        if (a.hidden) counts.hidden++;
        if (a.presence === 'visible') counts.visible++;
        else if (a.presence === 'offscreen') counts.offscreen++;
        else counts.detached++;
      }
      return counts;
    }

    function updateBadge() {
      const counts = computeCounts();
      const badge = document.getElementById('__overlay_fab_badge__');
      if (badge) {
        badge.style.display = (folded && counts.active > 0) ? 'flex' : 'none';
        badge.textContent = counts.active > 99 ? '99+' : String(counts.active);
      }
      const drawerLabel = document.getElementById('__overlay_drawer_btn_label__');
      if (drawerLabel) {
        drawerLabel.textContent = counts.archived > 0
          ? `\u{1F4CB} ${counts.active} \u00b7 \u{1F5D1} ${counts.archived}`
          : `\u{1F4CB} ${counts.active}`;
      }
      toolbar.title = folded ? 'Open overlay (Alt+A \u00b7 drag to move)' : 'Overlay toolbar (drag to move)';
    }

    function updateStatus() {
      updateBadge();
      const statusEl = document.getElementById('__overlay_status__');
      if (!statusEl) return;
      const counts = computeCounts();
      if (paused) {
        setHTML(statusEl, `<span style="color:#f59e0b;font-weight:600;">Paused</span> <span style="color:#64748b;">\u2014 page interactive${counts.active ? ` \u00b7 ${counts.active} active` : ''}</span>`);
        return;
      }
      if (counts.active === 0) {
        const nextNum = annotationCounter + 1;
        setHTML(statusEl, counts.archived > 0
          ? `Drag to draw Box #${nextNum} <span style="color:#64748b;">(${counts.archived} in bin)</span>`
          : `Drag to draw Box #${nextNum}`);
      } else {
        const detNote = counts.detached > 0 ? ` \u00b7 ${counts.detached} detached` : '';
        const visNote = boxesVisible ? 'boxes visible' : 'Alt+H to show';
        setHTML(statusEl, `<span style="color:#10b981;font-weight:600;">${counts.active} active</span> <span style="color:#64748b;">(${visNote}${detNote})</span>`);
      }
    }

    // 7. Visibility Gate: Stealth-by-Default + Alt+H Toggle & Toolbar Button
    const EYE_OPEN_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
    const EYE_OFF_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

    function updateBoxesToggleBtn() {
      const btn = document.getElementById('__overlay_boxes_btn__');
      if (!btn) return;
      setHTML(btn, boxesVisible ? EYE_OPEN_SVG : EYE_OFF_SVG);
      btn.title = boxesVisible ? 'Hide annotation boxes (Alt+H)' : 'Show annotation boxes (Alt+H)';
      btn.setAttribute('aria-pressed', boxesVisible ? 'true' : 'false');
      btn.style.background = boxesVisible ? '#3b82f6' : '#334155';
      btn.style.color = boxesVisible ? '#fff' : '#cbd5e1';
      btn.style.boxShadow = boxesVisible ? '0 0 8px rgba(59,130,246,0.65)' : 'none';
    }

    function setBoxesVisible(next) {
      const target = !!next;
      if (boxesVisible === target) {
        updateBoxesToggleBtn();
        return;
      }
      boxesVisible = target;
      updateBoxesToggleBtn();
      if (boxesVisible) {
        syncLiveState();
      } else {
        renderAllVisibleBoxes();
        updateStatus();
      }
    }

    function toggleBoxesVisible() {
      setBoxesVisible(!boxesVisible);
    }

    function shouldRenderBox(anno) {
      if (editingId === anno.id) return true;
      return !hidden && !folded && boxesVisible
        && anno.lifecycle === 'active'
        && !anno.hidden
        && anno.presence === 'visible';
    }

    function renderAnnotationBox(anno) {
      const existing = document.getElementById(`__anno_${anno.id}__`);
      if (!shouldRenderBox(anno)) {
        if (existing) existing.remove();
        return;
      }
      if (existing) existing.remove();

      const boxWrapper = document.createElement('div');
      boxWrapper.id = `__anno_${anno.id}__`;
      boxWrapper.style.cssText = `position:absolute;left:${anno.box.x - layerOriginX}px;top:${anno.box.y - layerOriginY}px;width:${anno.box.width}px;height:${anno.box.height}px;border:2px solid #3b82f6;background:rgba(59,130,246,0.08);border-radius:4px;box-sizing:border-box;pointer-events:none;`;

      anno.elements.forEach(elInfo => {
        const relX = elInfo.rect.x - anno.box.x;
        const relY = elInfo.rect.y - anno.box.y;
        const elHl = document.createElement('div');
        elHl.style.cssText = `position:absolute;left:${relX}px;top:${relY}px;width:${elInfo.rect.width}px;height:${elInfo.rect.height}px;border:1.5px solid #10b981;background:rgba(16,185,129,0.15);box-sizing:border-box;border-radius:2px;`;
        boxWrapper.appendChild(elHl);
      });

      const header = document.createElement('div');
      header.style.cssText = 'position:absolute;bottom:100%;left:-2px;margin-bottom:4px;display:flex;align-items:center;gap:5px;pointer-events:auto;z-index:10;';

      const numBadge = document.createElement('div');
      numBadge.style.cssText = 'background:#2563eb;color:#fff;font-size:11px;font-weight:700;padding:2px 7px;border-radius:4px;box-shadow:0 2px 4px rgba(0,0,0,0.3);';
      numBadge.textContent = `#${anno.number}`;
      header.appendChild(numBadge);

      const commentBadge = document.createElement('div');
      commentBadge.style.cssText = 'background:#0f172a;color:#f8fafc;font-size:11px;padding:2px 8px;border-radius:4px;border:1px solid #334155;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;box-shadow:0 2px 4px rgba(0,0,0,0.3);';
      commentBadge.title = 'Click or double-click to edit comment';
      commentBadge.textContent = anno.comment ? `\u{1F4AC} ${anno.comment}` : '+ Add comment';
      const openEditor = (e) => {
        e.stopPropagation();
        e.preventDefault();
        openCommentPopup(anno);
      };
      commentBadge.addEventListener('click', openEditor);
      commentBadge.addEventListener('dblclick', openEditor);
      header.appendChild(commentBadge);

      const hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.style.cssText = 'background:#334155;color:#e2e8f0;border:none;border-radius:4px;width:18px;height:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:11px;line-height:1;padding:0;';
      hideBtn.textContent = '\u{1F648}';
      hideBtn.title = 'Hide this box (keeps active)';
      hideBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setBoxHidden(anno.id, true);
      });
      header.appendChild(hideBtn);

      const archiveBtn = document.createElement('button');
      archiveBtn.type = 'button';
      archiveBtn.style.cssText = 'background:#475569;color:#fff;border:none;border-radius:4px;width:18px;height:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:11px;line-height:1;padding:0;';
      archiveBtn.textContent = '\u00d7';
      archiveBtn.title = 'Archive annotation to Recycle Bin';
      archiveBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        archiveAnnotation(anno.id, { by: 'user', reason: 'user_archived' });
      });
      header.appendChild(archiveBtn);

      boxWrapper.appendChild(header);
      boxesLayer.appendChild(boxWrapper);
    }

    function renderAllVisibleBoxes() {
      for (const anno of annotations) {
        renderAnnotationBox(anno);
      }
    }

    function openCommentPopup(anno) {
      if (anno.lifecycle !== 'active') return;
      editingId = anno.id;
      renderAnnotationBox(anno);
      clearEl(popupLayer);

      const popup = document.createElement('div');
      const vpX = anno.box.x - window.scrollX;
      const vpY = anno.box.y - window.scrollY;
      const posX = Math.max(10, Math.min(window.innerWidth - 310, vpX));
      const posY = Math.max(68, Math.min(window.innerHeight - 60, vpY + 22));

      popup.style.cssText = `position:fixed;left:${posX}px;top:${posY}px;background:#0f172a;padding:6px 10px;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.4),0 0 0 1px rgba(255,255,255,0.15);display:flex;align-items:center;gap:6px;pointer-events:auto;z-index:2147483648;`;

      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = `Instruction / note for Box #${anno.number}...`;
      input.value = anno.comment || '';
      input.style.cssText = 'background:#1e293b;border:1px solid #475569;color:#f8fafc;padding:5px 8px;border-radius:4px;font-size:12px;width:220px;outline:none;';

      const saveBtn = document.createElement('button');
      saveBtn.className = 'overlay-btn';
      saveBtn.textContent = 'Save';
      saveBtn.style.cssText = 'background:#2563eb;color:#fff;padding:5px 10px;';

      const dismiss = () => {
        editingId = null;
        clearEl(popupLayer);
        renderAnnotationBox(anno);
        updateStatus();
        renderDrawer();
      };

      const save = () => {
        const val = input.value.trim();
        anno.comment = val || null;
        anno.updatedAt = Date.now();
        syncLegacyGlobals();
        editingId = null;
        clearEl(popupLayer);
        renderAnnotationBox(anno);
        updateStatus();
        renderDrawer();
        emitChange('saved', anno);
        if (!firstStealthToastShown && !boxesVisible) {
          firstStealthToastShown = true;
          showHint(`Box #${anno.number} saved \u2014 press Alt+H or click the eye button to show`);
        }
      };

      saveBtn.addEventListener('click', save);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') dismiss();
      });

      popup.appendChild(input);
      popup.appendChild(saveBtn);
      popupLayer.appendChild(popup);

      setTimeout(() => input.focus(), 30);
    }

    function renderDrawer() {
      if (!drawerOpen || hidden || folded) {
        drawer.style.display = 'none';
        return;
      }
      // Keep drawer positioned neatly near the toolbar
      const tbRect = toolbar.getBoundingClientRect();
      if (toolbar.style.left && toolbar.style.left !== 'auto') {
        const dLeft = Math.max(8, Math.min(window.innerWidth - 368, tbRect.left));
        const aboveTop = tbRect.top - 368;
        if (aboveTop >= 8) {
          drawer.style.top = 'auto';
          drawer.style.bottom = `${Math.max(8, window.innerHeight - tbRect.top + 8)}px`;
        } else {
          drawer.style.bottom = 'auto';
          drawer.style.top = `${Math.min(window.innerHeight - 180, tbRect.bottom + 8)}px`;
        }
        drawer.style.right = 'auto';
        drawer.style.left = `${dLeft}px`;
      } else {
        drawer.style.left = 'auto';
        drawer.style.top = 'auto';
        drawer.style.right = '20px';
        drawer.style.bottom = '72px';
      }

      drawer.style.display = 'flex';
      clearEl(drawer);

      const counts = computeCounts();
      const header = document.createElement('div');
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #1e293b;background:#111c33;';

      const tabs = document.createElement('div');
      tabs.style.cssText = 'display:flex;gap:6px;';

      const makeTabBtn = (id, label) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'overlay-btn';
        const isSel = drawerTab === id;
        btn.style.cssText = `padding:3px 9px;font-size:11px;font-weight:600;background:${isSel ? '#2563eb' : '#1e293b'};color:${isSel ? '#fff' : '#94a3b8'};`;
        btn.textContent = label;
        btn.addEventListener('click', () => { drawerTab = id; renderDrawer(); });
        return btn;
      };
      tabs.appendChild(makeTabBtn('active', `Active (${counts.active})`));
      tabs.appendChild(makeTabBtn('bin', `Bin (${counts.archived})`));
      header.appendChild(tabs);

      const closeDrawerBtn = document.createElement('button');
      closeDrawerBtn.type = 'button';
      closeDrawerBtn.className = 'overlay-btn';
      closeDrawerBtn.textContent = '\u00d7';
      closeDrawerBtn.style.cssText = 'background:transparent;color:#94a3b8;width:22px;height:22px;padding:0;font-size:14px;';
      closeDrawerBtn.addEventListener('click', () => { drawerOpen = false; renderDrawer(); });
      header.appendChild(closeDrawerBtn);
      drawer.appendChild(header);

      const listEl = document.createElement('div');
      listEl.style.cssText = 'overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:6px;flex:1;';

      const items = annotations
        .filter(a => a.lifecycle === (drawerTab === 'bin' ? 'archived' : 'active'))
        .sort((a, b) => b.seq - a.seq);

      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:18px 8px;text-align:center;color:#64748b;font-size:12px;';
        empty.textContent = drawerTab === 'bin' ? 'Recycle Bin is empty.' : 'No active annotations yet. Drag on the page to draw.';
        listEl.appendChild(empty);
      } else {
        for (const anno of items) {
          const row = document.createElement('div');
          row.style.cssText = 'background:#1e293b;border:1px solid #334155;border-radius:8px;padding:7px 9px;display:flex;flex-direction:column;gap:5px;';

          const top = document.createElement('div');
          top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

          const leftInfo = document.createElement('div');
          leftInfo.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;min-width:0;';

          const num = document.createElement('span');
          num.style.cssText = 'background:#2563eb;color:#fff;font-weight:700;font-size:10px;padding:1px 6px;border-radius:4px;';
          num.textContent = `#${anno.number}`;
          leftInfo.appendChild(num);

          if (drawerTab === 'active') {
            const pBadge = document.createElement('span');
            const pColor = anno.presence === 'visible' ? '#10b981' : (anno.presence === 'offscreen' ? '#f59e0b' : '#94a3b8');
            pBadge.style.cssText = `background:rgba(15,23,42,0.7);color:${pColor};border:1px solid ${pColor};font-size:10px;padding:0 5px;border-radius:4px;`;
            pBadge.textContent = anno.presence;
            leftInfo.appendChild(pBadge);

            if (anno.hidden) {
              const hBadge = document.createElement('span');
              hBadge.style.cssText = 'background:#334155;color:#cbd5e1;font-size:10px;padding:0 5px;border-radius:4px;';
              hBadge.textContent = 'hidden';
              leftInfo.appendChild(hBadge);
            }
          } else {
            const aBadge = document.createElement('span');
            aBadge.style.cssText = 'background:#334155;color:#cbd5e1;font-size:10px;padding:0 5px;border-radius:4px;';
            aBadge.textContent = `by ${anno.archivedBy || 'user'}`;
            leftInfo.appendChild(aBadge);
          }
          top.appendChild(leftInfo);

          const actions = document.createElement('div');
          actions.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';
          const mkAct = (label, bg, fg, title, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'overlay-btn';
            b.textContent = label;
            b.title = title;
            b.style.cssText = `background:${bg};color:${fg};padding:2px 6px;font-size:10px;border-radius:4px;`;
            b.addEventListener('click', (e) => { e.stopPropagation(); onClick(b); });
            return b;
          };

          if (drawerTab === 'active') {
            actions.appendChild(mkAct(
              anno.hidden ? 'Unhide' : 'Hide',
              '#334155', '#e2e8f0',
              anno.hidden ? 'Show box again' : 'Hide box',
              () => setBoxHidden(anno.id, !anno.hidden)
            ));
            actions.appendChild(mkAct(
              'Edit',
              '#1d4ed8', '#fff',
              'Scroll to anchor & edit comment',
              () => {
                const rt = runtimeAnchors.get(anno.id);
                const firstEl = rt && rt.els.find(el => el && el.isConnected);
                if (firstEl && typeof firstEl.scrollIntoView === 'function') {
                  try { firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                }
                syncLiveState();
                openCommentPopup(anno);
              }
            ));
            actions.appendChild(mkAct(
              'Archive',
              '#475569', '#fff',
              'Move to Recycle Bin',
              () => archiveAnnotation(anno.id, { by: 'user', reason: 'user_archived' })
            ));
          } else {
            actions.appendChild(mkAct(
              'Restore',
              '#059669', '#fff',
              'Restore to active',
              () => restoreAnnotation(anno.id)
            ));
            actions.appendChild(mkAct(
              'Purge',
              '#991b1b', '#fff',
              'Permanently delete',
              (btn) => {
                if (btn.dataset.confirm !== '1') {
                  btn.dataset.confirm = '1';
                  btn.textContent = 'Delete?';
                  btn.style.background = '#dc2626';
                  return;
                }
                purgeAnnotation(anno.id);
              }
            ));
          }
          top.appendChild(actions);
          row.appendChild(top);

          const text = document.createElement('div');
          text.style.cssText = 'color:#e2e8f0;font-size:11px;line-height:1.35;word-break:break-word;';
          const summary = anno.comment || (anno.elements[0] && (anno.elements[0].text || anno.elements[0].selector)) || '(region box)';
          text.textContent = anno.archiveReason && drawerTab === 'bin'
            ? `${summary} (${anno.archiveReason})`
            : summary;
          row.appendChild(text);

          listEl.appendChild(row);
        }
      }
      drawer.appendChild(listEl);

      // Footer contextual action
      if (drawerTab === 'active' && counts.detached > 0) {
        const footer = document.createElement('div');
        footer.style.cssText = 'padding:6px 8px;border-top:1px solid #1e293b;background:#111c33;display:flex;justify-content:flex-end;';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'overlay-btn';
        btn.textContent = `Archive detached (${counts.detached})`;
        btn.style.cssText = 'background:#334155;color:#e2e8f0;padding:4px 8px;font-size:11px;';
        btn.addEventListener('click', () => {
          const detIds = annotations.filter(a => a.lifecycle === 'active' && a.presence === 'detached').map(a => a.id);
          archiveMany(detIds, { by: 'user', reason: 'user_cleared_detached' });
        });
        footer.appendChild(btn);
        drawer.appendChild(footer);
      } else if (drawerTab === 'bin' && counts.archived > 0) {
        const footer = document.createElement('div');
        footer.style.cssText = 'padding:6px 8px;border-top:1px solid #1e293b;background:#111c33;display:flex;justify-content:flex-end;';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'overlay-btn';
        btn.textContent = `Empty Bin (${counts.archived})`;
        btn.style.cssText = 'background:#7f1d1d;color:#fecaca;padding:4px 8px;font-size:11px;';
        btn.addEventListener('click', () => {
          if (btn.dataset.confirm !== '1') {
            btn.dataset.confirm = '1';
            btn.textContent = 'Confirm Empty Bin?';
            btn.style.background = '#dc2626';
            btn.style.color = '#fff';
            return;
          }
          purgeArchived();
        });
        footer.appendChild(btn);
        drawer.appendChild(footer);
      }
    }

    // 8. Resilient Element Anchoring, Presence Tracking & Lazy SPA Re-Bind Engine
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => scheduleReanchor()) : null;
    const intersectionObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(() => scheduleReanchor(), { threshold: [0, 0.01] }) : null;

    function unionRectOf(els) {
      const live = els.filter(el => el && el.isConnected);
      if (!live.length) return null;
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      let anyVisibleStyle = false;
      for (const el of live) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const st = window.getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0)) continue;
        anyVisibleStyle = true;
        const px = r.x + window.scrollX, py = r.y + window.scrollY;
        x1 = Math.min(x1, px); y1 = Math.min(y1, py);
        x2 = Math.max(x2, px + r.width); y2 = Math.max(y2, py + r.height);
      }
      if (!anyVisibleStyle || x1 > x2 || y1 > y2) return null;
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }

    function isRectInViewport(vpRect) {
      return vpRect.width > 0 && vpRect.height > 0 &&
        (vpRect.x + vpRect.width) > 0 &&
        (vpRect.y + vpRect.height) > 0 &&
        vpRect.x < window.innerWidth &&
        vpRect.y < window.innerHeight;
    }

    function observeAnchoredElements(els) {
      for (const el of els) {
        if (!el || !el.isConnected) continue;
        if (resizeObserver) { try { resizeObserver.observe(el); } catch (_) {} }
        if (intersectionObserver) { try { intersectionObserver.observe(el); } catch (_) {} }
      }
    }

    function unobserveAnchoredElements(els) {
      for (const el of els) {
        if (!el) continue;
        if (resizeObserver) { try { resizeObserver.unobserve(el); } catch (_) {} }
        if (intersectionObserver) { try { intersectionObserver.unobserve(el); } catch (_) {} }
      }
    }

    function registerAnchor(anno, els) {
      const u = unionRectOf(els);
      if (!u || u.width <= 0 || u.height <= 0) return;
      const fit = {
        x: (anno.box.x - u.x) / u.width,
        y: (anno.box.y - u.y) / u.height,
        w: anno.box.width / u.width,
        h: anno.box.height / u.height
      };
      runtimeAnchors.set(anno.id, { anno, els: els.slice(), fit });
      observeAnchoredElements(els);
      anno.anchored = true;
      if (anno.anchor) {
        anno.anchor.offset = {
          dx: Math.round(anno.box.x - u.x),
          dy: Math.round(anno.box.y - u.y),
          w: Math.round(anno.box.width),
          h: Math.round(anno.box.height)
        };
      }
    }

    function matchFingerprint(fp, allowL2OnCurrentRoute) {
      if (!fp) return null;
      // Tier L1: unique semantic identifier (works across routes when globally unique, or exact semantic match)
      if (fp.l1Selector) {
        try {
          const matches = Array.from(document.querySelectorAll(fp.l1Selector));
          if (matches.length === 1) {
            const cand = matches[0];
            if ((!fp.tagName || cand.tagName.toUpperCase() === fp.tagName) && weakTextMatch(fp.textPrefix, cand)) {
              return cand;
            }
          }
        } catch (_) {}
      }
      // Tier L2: structural path only allowed when route matches
      if (allowL2OnCurrentRoute && fp.l2Selector) {
        try {
          const matches = Array.from(document.querySelectorAll(fp.l2Selector));
          if (matches.length === 1) {
            const cand = matches[0];
            if ((!fp.tagName || cand.tagName.toUpperCase() === fp.tagName) && weakTextMatch(fp.textPrefix, cand)) {
              return cand;
            }
          }
        } catch (_) {}
      }
      return null;
    }

    function attemptRebind(anno) {
      if (anno.lifecycle !== 'active' || !anno.anchored) return false;
      const rt = runtimeAnchors.get(anno.id);
      if (!rt) return false;

      const routeNow = currentRoute();
      const routeMatches = routeNow === anno.originRoute;
      let reboundAny = false;

      for (let i = 0; i < anno.elements.length; i++) {
        const curEl = rt.els[i];
        if (curEl && curEl.isConnected) continue;
        const fp = anno.elements[i]?.fingerprint || (i === 0 ? anno.anchor : null);
        const match = matchFingerprint(fp, routeMatches);
        if (match && match.isConnected) {
          rt.els[i] = match;
          reboundAny = true;
        }
      }
      if (reboundAny) {
        observeAnchoredElements(rt.els);
      }
      return reboundAny;
    }

    function computePresenceAndRefresh(anno) {
      const routeNow = currentRoute();
      anno.routeMatches = routeNow === anno.originRoute;

      if (anno.anchored) {
        const rt = runtimeAnchors.get(anno.id);
        let connected = rt ? rt.els.filter(el => el && el.isConnected) : [];
        if (connected.length === 0) {
          if (attemptRebind(anno)) {
            connected = rt ? rt.els.filter(el => el && el.isConnected) : [];
          }
        }
        if (connected.length === 0) {
          anno.presence = 'detached';
          anno.inViewport = false;
          if (!anno.detachedAt) anno.detachedAt = Date.now();
          return;
        }

        const u = unionRectOf(connected);
        if (!u) {
          anno.presence = 'offscreen';
          anno.inViewport = false;
          anno.detachedAt = null;
          return;
        }

        if (rt && rt.fit) {
          anno.box = {
            x: Math.round(u.x + rt.fit.x * u.width),
            y: Math.round(u.y + rt.fit.y * u.height),
            width: Math.round(rt.fit.w * u.width),
            height: Math.round(rt.fit.h * u.height)
          };
          anno.elements.forEach((info, i) => {
            const el = rt.els[i];
            if (!el || !el.isConnected) return;
            const r = el.getBoundingClientRect();
            info.rect = {
              x: Math.round(r.x + window.scrollX),
              y: Math.round(r.y + window.scrollY),
              width: Math.round(r.width),
              height: Math.round(r.height)
            };
          });
        }
        anno.viewportBox = toViewportBox(anno.box);
        const visibleInVp = isRectInViewport(anno.viewportBox);
        anno.inViewport = visibleInVp;
        anno.presence = visibleInVp ? 'visible' : 'offscreen';
        anno.detachedAt = null;
      } else {
        if (!anno.routeMatches) {
          anno.presence = 'detached';
          anno.inViewport = false;
          if (!anno.detachedAt) anno.detachedAt = Date.now();
          return;
        }
        anno.viewportBox = toViewportBox(anno.box);
        const visibleInVp = isRectInViewport(anno.viewportBox);
        anno.inViewport = visibleInVp;
        anno.presence = visibleInVp ? 'visible' : 'offscreen';
        anno.detachedAt = null;
      }
    }

    function syncLiveState() {
      syncBoxesLayerScroll();
      for (const anno of annotations) {
        if (anno.lifecycle === 'active') {
          computePresenceAndRefresh(anno);
        } else {
          anno.inViewport = false;
        }
      }
      renderAllVisibleBoxes();
      updateStatus();
      if (drawerOpen) renderDrawer();
    }

    let reanchorQueued = false;
    function scheduleReanchor() {
      if (reanchorQueued) return;
      reanchorQueued = true;
      requestAnimationFrame(() => {
        reanchorQueued = false;
        syncLiveState();
      });
    }

    let rebindTimer = null;
    function scheduleLazyRebind() {
      const hasDetached = annotations.some(a => a.lifecycle === 'active' && a.presence === 'detached');
      if (!hasDetached) {
        scheduleReanchor();
        return;
      }
      if (rebindTimer !== null) return;
      rebindTimer = setTimeout(() => {
        rebindTimer = null;
        syncLiveState();
      }, 200);
    }

    const mutationObserver = new MutationObserver((muts) => {
      const expectedParent = getTopModalDialog() || document.body || document.documentElement;
      if (!root.isConnected || (expectedParent && root.parentElement !== expectedParent)) {
        promoteOverlay();
      }
      for (const m of muts) {
        const t = m.target.nodeType === Node.ELEMENT_NODE ? m.target : m.target.parentElement;
        if (t && (t.closest('#__overlay_container__') || t.closest('#__overlay_boxes_layer__') || t.closest('#__overlay_hint_toast__'))) continue;
        scheduleLazyRebind();
        return;
      }
    });
    const targetToObserve = document.body || document.documentElement;
    if (targetToObserve) {
      mutationObserver.observe(targetToObserve, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'open']
      });
    }

    // Intercept History API + route events safely
    const origPushState = typeof history !== 'undefined' && typeof history.pushState === 'function' ? history.pushState : null;
    const origReplaceState = typeof history !== 'undefined' && typeof history.replaceState === 'function' ? history.replaceState : null;
    const wrappedPushState = origPushState
      ? function (...args) { const res = origPushState.apply(this, args); scheduleLazyRebind(); return res; }
      : null;
    const wrappedReplaceState = origReplaceState
      ? function (...args) { const res = origReplaceState.apply(this, args); scheduleLazyRebind(); return res; }
      : null;
    if (wrappedPushState) history.pushState = wrappedPushState;
    if (wrappedReplaceState) history.replaceState = wrappedReplaceState;

    const onRouteChange = () => scheduleLazyRebind();
    const onScrollSync = () => {
      syncBoxesLayerScroll();
      scheduleReanchor();
    };
    window.addEventListener('scroll', onScrollSync, { capture: true, passive: true });
    window.addEventListener('resize', scheduleReanchor);
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);

    // 9. Lifecycle & Mailbox Operations
    function findById(id) {
      return annotations.find(a => a.id === id) || null;
    }

    function archiveAnnotation(id, opts = {}) {
      const anno = findById(id);
      if (!anno) return null;
      if (editingId === anno.id) {
        editingId = null;
        clearEl(popupLayer);
      }
      anno.lifecycle = 'archived';
      anno.archivedAt = Date.now();
      anno.archivedBy = opts.by || 'agent';
      anno.archiveReason = opts.reason || null;
      anno.updatedAt = anno.archivedAt;
      anno.inViewport = false;
      syncLegacyGlobals();
      renderAnnotationBox(anno);
      updateStatus();
      renderDrawer();
      emitChange('archived', anno);
      return serializeAnnotation(anno);
    }

    function archiveMany(ids, opts = {}) {
      const idSet = new Set(Array.isArray(ids) ? ids : []);
      const results = [];
      for (const id of idSet) {
        const res = archiveAnnotation(id, opts);
        if (res) results.push(res);
      }
      return results;
    }

    function archiveUpToSeq(maxSeq, opts = {}) {
      const seqNum = Number(maxSeq);
      if (!Number.isFinite(seqNum)) return [];
      const targetIds = annotations
        .filter(a => a.lifecycle === 'active' && a.seq <= seqNum)
        .map(a => a.id);
      return archiveMany(targetIds, opts);
    }

    function restoreAnnotation(id) {
      const anno = findById(id);
      if (!anno || anno.lifecycle !== 'archived') return null;
      anno.lifecycle = 'active';
      anno.archivedAt = null;
      anno.archivedBy = null;
      anno.archiveReason = null;
      anno.updatedAt = Date.now();
      syncLegacyGlobals();
      syncLiveState();
      emitChange('restored', anno);
      return serializeAnnotation(anno);
    }

    function purgeAnnotation(id, opts = {}) {
      const idx = annotations.findIndex(a => a.id === id);
      if (idx === -1) return { ok: false, reason: 'not_found' };
      const anno = annotations[idx];
      if (anno.lifecycle !== 'archived' && !opts.force) {
        return { ok: false, reason: 'must_be_archived_first' };
      }
      if (editingId === anno.id) {
        editingId = null;
        clearEl(popupLayer);
      }
      const rt = runtimeAnchors.get(anno.id);
      if (rt) {
        unobserveAnchoredElements(rt.els);
        runtimeAnchors.delete(anno.id);
      }
      document.getElementById(`__anno_${anno.id}__`)?.remove();
      annotations.splice(idx, 1);
      syncLegacyGlobals();
      updateStatus();
      renderDrawer();
      emitChange('purged', anno);
      return { ok: true, id };
    }

    function purgeArchived() {
      const archivedIds = annotations.filter(a => a.lifecycle === 'archived').map(a => a.id);
      for (const id of archivedIds) purgeAnnotation(id, { force: true });
      return { purged: archivedIds.length };
    }

    function setBoxHidden(id, nextHidden) {
      const anno = findById(id);
      if (!anno) return null;
      anno.hidden = !!nextHidden;
      anno.updatedAt = Date.now();
      renderAnnotationBox(anno);
      updateStatus();
      renderDrawer();
      return serializeAnnotation(anno);
    }

    function filterAnnotations(opts = {}) {
      syncLiveState();
      const reqLifecycle = opts.lifecycle;
      const includeArchived = Boolean(opts.includeArchived);
      const presenceFilter = opts.presence || 'all';
      const order = opts.order || 'newest';
      const sinceSeq = typeof opts.sinceSeq === 'number' ? opts.sinceSeq : 0;
      const limit = typeof opts.limit === 'number' && opts.limit >= 0 ? opts.limit : undefined;

      let list = annotations.filter(a => {
        if (a.seq <= sinceSeq) return false;
        if (reqLifecycle === 'archived') return a.lifecycle === 'archived';
        if (reqLifecycle === 'active') return a.lifecycle === 'active';
        if (includeArchived) return a.lifecycle === 'active' || a.lifecycle === 'archived';
        return a.lifecycle === 'active';
      });

      if (presenceFilter === 'attached') {
        list = list.filter(a => a.presence === 'visible' || a.presence === 'offscreen');
      } else if (presenceFilter === 'visible' || presenceFilter === 'offscreen' || presenceFilter === 'detached') {
        list = list.filter(a => a.presence === presenceFilter);
      }

      list.sort((a, b) => (order === 'oldest' ? a.seq - b.seq : b.seq - a.seq));
      if (limit !== undefined) list = list.slice(0, limit);
      return list;
    }

    function getAnnotations(opts = {}) {
      return filterAnnotations(opts).map(a => serializeAnnotation(a, false));
    }

    function getLatestAnnotation(opts = {}) {
      const list = filterAnnotations({ ...opts, order: 'newest', limit: 1 });
      return list.length > 0 ? serializeAnnotation(list[0], false) : null;
    }

    function getViewportAnnotations(opts = {}) {
      const merged = { presence: 'visible', order: 'newest', includeArchived: false, sinceSeq: 0, ...opts };
      return filterAnnotations(merged).map(a => serializeAnnotation(a, true));
    }

    function emitChange(type, anno = null, extra = null) {
      eventSeq++;
      lastEvent = {
        type,
        eventSeq,
        annoId: anno ? anno.id : null,
        annoSeq: anno ? anno.seq : null,
        ...(extra && typeof extra === 'object' ? extra : {}),
        at: Date.now()
      };
      if (typeof window.__pw_companion_emit__ === 'function') {
        try { window.__pw_companion_emit__(lastEvent); } catch (_) { /* ignore binding errors */ }
      }
      for (const waiter of Array.from(changeWaiters)) {
        if (eventSeq <= waiter.sinceEventSeq) continue;
        if (waiter.events && !waiter.events.has(type)) continue;
        clearTimeout(waiter.timer);
        changeWaiters.delete(waiter);
        waiter.resolve(buildWaitResult(false, false));
      }
    }

    function sendToAgent(opts = {}) {
      syncLiveState();
      const activeCount = computeCounts().active;
      const trigger = (opts && opts.trigger) || 'api';
      const note = opts && opts.note ? String(opts.note) : null;
      emitChange('send', null, { activeCount, trigger, ...(note ? { note } : {}) });
      showHint(`Sent ${activeCount} annotation${activeCount === 1 ? '' : 's'} to agent (Alt+Q)`);
      return { ok: true, eventSeq, activeCount, trigger };
    }

    function buildWaitResult(timeout, tornDown = false) {
      return {
        timeout,
        ...(tornDown ? { tornDown: true } : {}),
        eventSeq,
        latestSeq: seqCounter,
        event: lastEvent,
        summary: getSummary(),
        annotations: getAnnotations({ includeArchived: false })
      };
    }

    function waitForUpdate(sinceEventSeq = eventSeq, timeoutMs = 25000, opts = {}) {
      const targetSeq = Number.isFinite(Number(sinceEventSeq)) ? Number(sinceEventSeq) : eventSeq;
      const ms = Math.max(0, Math.min(Number(timeoutMs) || 0, 120000));
      const events = Array.isArray(opts.events) && opts.events.length > 0 ? new Set(opts.events) : null;

      if (eventSeq > targetSeq && (!events || (lastEvent && events.has(lastEvent.type)))) {
        return Promise.resolve(buildWaitResult(false, false));
      }

      return new Promise((resolve) => {
        const waiter = { sinceEventSeq: targetSeq, events, resolve, timer: null };
        waiter.timer = setTimeout(() => {
          changeWaiters.delete(waiter);
          resolve(buildWaitResult(true, false));
        }, ms);
        changeWaiters.add(waiter);
      });
    }

    function getSummary() {
      syncLiveState();
      return {
        version: '3.0.0',
        latestSeq: seqCounter,
        eventSeq,
        currentRoute: currentRoute(),
        toolbarExpanded: !folded && !hidden,
        boxesVisible,
        altPeeking: boxesVisible,
        counts: computeCounts()
      };
    }

    // 10. Launcher Fold / Hide / Drag Mechanics
    function setFoldedState(next) {
      folded = !!next;
      if (folded) {
        boxesVisible = false;
        drawerOpen = false;
        updateBoxesToggleBtn();
      }
      overlay.style.pointerEvents = (folded || paused) ? 'none' : 'auto';
      overlay.style.cursor = (folded || paused) ? 'default' : 'crosshair';

      if (folded) {
        toolbar.style.width = '48px';
        toolbar.style.height = '48px';
        toolbar.style.padding = '0';
        toolbar.style.borderRadius = '9999px';
        toolbar.style.cursor = 'pointer';
        foldedView.style.display = 'flex';
        expandedView.style.display = 'none';
        drawer.style.display = 'none';

        ghostBox.style.display = 'none';
        isDragging = false;
        editingId = null;
        clearEl(popupLayer);
        renderAllVisibleBoxes();
        updateBadge();
      } else {
        toolbar.style.width = 'auto';
        toolbar.style.height = 'auto';
        toolbar.style.minHeight = '42px';
        toolbar.style.padding = '7px 14px';
        toolbar.style.borderRadius = '9999px';
        toolbar.style.cursor = 'move';
        foldedView.style.display = 'none';
        expandedView.style.display = 'flex';

        if (toolbar.style.left && toolbar.style.left !== 'auto') {
          requestAnimationFrame(() => {
            const w = toolbar.offsetWidth || 560;
            const h = toolbar.offsetHeight || 44;
            const maxLeft = Math.max(8, window.innerWidth - w - 8);
            const maxTop = Math.max(8, window.innerHeight - h - 8);
            const curLeft = parseFloat(toolbar.style.left);
            const curTop = parseFloat(toolbar.style.top);
            if (curLeft > maxLeft) toolbar.style.left = maxLeft + 'px';
            if (curTop > maxTop) toolbar.style.top = maxTop + 'px';
          });
        }
        syncLiveState();
      }
    }

    function setHiddenState(next) {
      hidden = !!next;
      if (hidden) {
        boxesVisible = false;
        drawerOpen = false;
        updateBoxesToggleBtn();
        editingId = null;
        clearEl(popupLayer);
        ghostBox.style.display = 'none';
        isDragging = false;
      }
      root.style.display = hidden ? 'none' : '';
      boxesLayer.style.display = hidden ? 'none' : '';
      renderAllVisibleBoxes();
      updateStatus();
      renderDrawer();
    }

    function summon() {
      setHiddenState(false);
      setFoldedState(false);
    }

    function toggleLauncher() {
      boxesVisible = false;
      updateBoxesToggleBtn();
      if (hidden) {
        summon();
      } else {
        setFoldedState(!folded);
      }
    }

    // 11. Mouse Selection Drag Layer
    let startX = 0, startY = 0, isDragging = false;

    const onOverlayMouseDown = (e) => {
      if (e.target.closest('#__overlay_toolbar__') || e.target.closest('#__overlay_popup_layer__') || e.target.closest('#__overlay_drawer__')) return;
      startX = e.clientX;
      startY = e.clientY;
      isDragging = true;
      ghostBox.style.left = startX + 'px';
      ghostBox.style.top = startY + 'px';
      ghostBox.style.width = '0px';
      ghostBox.style.height = '0px';
      ghostBox.style.display = 'block';
    };
    overlay.addEventListener('mousedown', onOverlayMouseDown);

    const onWindowMouseMove = (e) => {
      if (barDrag) {
        if (Math.abs(e.clientX - barDrag.startX) > 4 || Math.abs(e.clientY - barDrag.startY) > 4) {
          barMoved = true;
        }
        const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
        const x = Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX - barDrag.dx));
        const y = Math.max(8, Math.min(window.innerHeight - h - 8, e.clientY - barDrag.dy));
        toolbar.style.left = x + 'px';
        toolbar.style.top = y + 'px';
        if (drawerOpen) renderDrawer();
      }
      if (!isDragging) return;
      const left = Math.min(startX, e.clientX);
      const top = Math.min(startY, e.clientY);
      ghostBox.style.left = left + 'px';
      ghostBox.style.top = top + 'px';
      ghostBox.style.width = Math.abs(e.clientX - startX) + 'px';
      ghostBox.style.height = Math.abs(e.clientY - startY) + 'px';
    };

    const onWindowMouseUp = () => {
      if (barDrag) {
        const wasClick = !barMoved;
        barDrag = null;
        if (wasClick && folded) {
          setFoldedState(false);
        }
      }
      if (!isDragging) return;
      isDragging = false;
      const rect = ghostBox.getBoundingClientRect();
      ghostBox.style.display = 'none';

      if (rect.width < 10 || rect.height < 10) return;
      const boxArea = rect.width * rect.height;

      const rawCandidates = Array.from(document.querySelectorAll('body *')).filter(el => {
        if (el.closest('#__overlay_container__') || el.closest('#__overlay_boxes_layer__') || el.closest('#__overlay_hint_toast__')) return false;
        if (['path', 'g', 'defs', 'clippath', 'polygon', 'polyline', 'circle', 'rect', 'line'].includes(el.tagName.toLowerCase())) {
          if (el.closest('svg')) return false;
        }
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const elArea = r.width * r.height;
        if (elArea > boxArea * 1.8 && (r.width > rect.width * 1.5 || r.height > rect.height * 1.5)) return false;

        const centerX = r.left + r.width / 2;
        const centerY = r.top + r.height / 2;
        const centerInBox = (centerX >= rect.left && centerX <= rect.right && centerY >= rect.top && centerY <= rect.bottom);
        const overlapX = Math.max(0, Math.min(r.right, rect.right) - Math.max(r.left, rect.left));
        const overlapY = Math.max(0, Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top));
        const overlapArea = overlapX * overlapY;
        if (!centerInBox && (overlapArea / elArea < 0.5)) return false;

        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
        return true;
      });

      const filtered = rawCandidates.filter(el => {
        const hasContainedDescendant = rawCandidates.some(other => other !== el && el.contains(other));
        if (hasContainedDescendant) {
          return ['BUTTON', 'A'].includes(el.tagName);
        }
        return true;
      });

      const finalElements = filtered.filter(el => {
        if (el.tagName === 'SPAN' || el.tagName === 'DIV' || el.tagName === 'SVG') {
          const interactiveParent = el.closest('button, a, [role="button"]');
          if (interactiveParent && filtered.includes(interactiveParent)) return false;
        }
        return true;
      });

      const routeNow = currentRoute();
      const elements = finalElements.map(el => {
        const r = el.getBoundingClientRect();
        const fp = extractAnchorFingerprint(el);
        return {
          tagName: el.tagName.toLowerCase(),
          id: el.id || null,
          name: el.getAttribute('name') || null,
          className: el.className ? String(el.className) : null,
          selector: fp.l1Selector || fp.l2Selector || getUniqueCssSelector(el),
          fingerprint: fp,
          ariaLabel: getAriaDescription(el) || null,
          role: el.getAttribute('role') || null,
          text: normalizeText(el.innerText || el.textContent || '').slice(0, 100) || null,
          value: el.value !== undefined && el.value !== '' ? el.value : null,
          href: el.href || null,
          rect: {
            x: Math.round(r.x + window.scrollX),
            y: Math.round(r.y + window.scrollY),
            width: Math.round(r.width),
            height: Math.round(r.height)
          }
        };
      });

      annotationCounter++;
      seqCounter++;
      const now = Date.now();
      const pageBox = {
        x: Math.round(rect.x + window.scrollX),
        y: Math.round(rect.y + window.scrollY),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };

      const anno = {
        id: `ovl_${now}_${annotationCounter}`,
        number: annotationCounter,
        seq: seqCounter,
        createdAt: now,
        updatedAt: now,
        lifecycle: 'active',
        hidden: false,
        presence: 'visible',
        inViewport: true,
        routeMatches: true,
        detachedAt: null,
        originUrl: window.location.href,
        originRoute: routeNow,
        archivedAt: null,
        archivedBy: null,
        archiveReason: null,
        anchored: finalElements.length > 0,
        anchor: elements[0] ? { ...elements[0].fingerprint } : null,
        box: pageBox,
        viewportBox: toViewportBox(pageBox),
        scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          dpr: window.devicePixelRatio || 1
        },
        comment: null,
        elements
      };

      annotations.push(anno);
      if (finalElements.length > 0) registerAnchor(anno, finalElements);
      computePresenceAndRefresh(anno);
      syncLegacyGlobals();
      emitChange('created', anno);
      openCommentPopup(anno);
      updateStatus();
      renderDrawer();
    };

    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);

    // 12. Toolbar Dragging & Button Handlers
    let barDrag = null, barMoved = false;
    toolbar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button, input')) return;
      e.preventDefault();
      e.stopPropagation();
      const r = toolbar.getBoundingClientRect();
      toolbar.style.right = 'auto';
      toolbar.style.bottom = 'auto';
      toolbar.style.left = r.left + 'px';
      toolbar.style.top = r.top + 'px';
      barDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top, startX: e.clientX, startY: e.clientY };
      barMoved = false;
    });

    // Global hotkeys: Alt+A (toggle bar), Alt+Q (send to agent), Alt+H (toggle boxes when expanded)
    const onGlobalKeyDown = (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyA') {
        e.preventDefault();
        e.stopPropagation();
        toggleLauncher();
        return;
      }
      if (!hidden && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyQ') {
        e.preventDefault();
        e.stopPropagation();
        sendToAgent({ trigger: 'hotkey' });
        return;
      }
      // Strict guard: only handle Alt+H when toolbar is expanded (never hijack bare Alt)
      if (!hidden && !folded && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyH') {
        e.preventDefault();
        e.stopPropagation();
        toggleBoxesVisible();
        return;
      }
    };

    window.addEventListener('keydown', onGlobalKeyDown, true);

    document.getElementById('__overlay_boxes_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBoxesVisible();
    });

    document.getElementById('__overlay_drawer_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      drawerOpen = !drawerOpen;
      if (drawerOpen) syncLiveState();
      renderDrawer();
    });

    document.getElementById('__overlay_send_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      sendToAgent({ trigger: 'button' });
    });

    document.getElementById('__overlay_pause_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      paused = !paused;
      overlay.style.pointerEvents = (paused || folded) ? 'none' : 'auto';
      overlay.style.cursor = (paused || folded) ? 'default' : 'crosshair';
      const btn = document.getElementById('__overlay_pause_btn__');
      setHTML(btn, paused ? '&#x25B6;&#xFE0E;' : '&#x23F8;&#xFE0E;');
      btn.title = paused ? 'Resume annotating' : 'Pause annotating (interact with page)';
      btn.style.background = paused ? '#10b981' : '#f59e0b';
      btn.style.color = paused ? '#fff' : '#1e293b';
      if (paused) { ghostBox.style.display = 'none'; isDragging = false; }
      updateStatus();
    });

    document.getElementById('__overlay_clear_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      const activeIds = annotations.filter(a => a.lifecycle === 'active').map(a => a.id);
      if (activeIds.length === 0) {
        showHint('No active annotations to archive');
        return;
      }
      archiveMany(activeIds, { by: 'user', reason: 'toolbar_clear' });
      showHint(`Archived ${activeIds.length} annotation${activeIds.length > 1 ? 's' : ''} to Recycle Bin`);
    });

    document.getElementById('__overlay_fold_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      setFoldedState(true);
    });

    document.getElementById('__overlay_close_btn__').addEventListener('click', (e) => {
      e.stopPropagation();
      setHiddenState(true);
      showHint('Overlay closed \u2014 press Alt+A to reopen');
    });

    // 13. Unified Teardown
    teardown = () => {
      for (const waiter of Array.from(changeWaiters)) {
        clearTimeout(waiter.timer);
        changeWaiters.delete(waiter);
        waiter.resolve(buildWaitResult(true, true));
      }
      if (rebindTimer !== null) {
        clearTimeout(rebindTimer);
        rebindTimer = null;
      }
      for (const rt of runtimeAnchors.values()) {
        unobserveAnchoredElements(rt.els);
      }
      runtimeAnchors.clear();
      if (resizeObserver) resizeObserver.disconnect();
      if (intersectionObserver) intersectionObserver.disconnect();
      mutationObserver.disconnect();
      if (wrappedPushState && history.pushState === wrappedPushState) history.pushState = origPushState;
      if (wrappedReplaceState && history.replaceState === wrappedReplaceState) history.replaceState = origReplaceState;
      if (wrappedShowModal && HTMLDialogElement.prototype.showModal === wrappedShowModal) HTMLDialogElement.prototype.showModal = origShowModal;
      if (wrappedDialogClose && HTMLDialogElement.prototype.close === wrappedDialogClose) HTMLDialogElement.prototype.close = origDialogClose;
      if (wrappedShowPopover && HTMLElement.prototype.showPopover === wrappedShowPopover) HTMLElement.prototype.showPopover = origShowPopover;
      window.removeEventListener('scroll', onScrollSync, { capture: true });
      window.removeEventListener('resize', scheduleReanchor);
      window.removeEventListener('popstate', onRouteChange);
      window.removeEventListener('hashchange', onRouteChange);
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('keydown', onGlobalKeyDown, true);
      document.getElementById('__overlay_hint_toast__')?.remove();
      root.remove();
      boxesLayer.remove();
      if (window.__overlay_cleanup__ === teardown) delete window.__overlay_cleanup__;
      if (window.__playwright_companion__?.modules?.overlay_annotator) {
        delete window.__playwright_companion__.modules.overlay_annotator;
      }
    };
    window.__overlay_cleanup__ = teardown;

    // 14. Register v3.0.0 Agent Mailbox API
    window.__playwright_companion__ = window.__playwright_companion__ || {
      version: '1.0.0',
      modules: {}
    };

    window.__playwright_companion__.modules.overlay_annotator = {
      version: '3.0.0',
      ready: true,
      get paused() { return paused; },
      get folded() { return folded; },
      get hidden() { return hidden; },
      get toolbarExpanded() { return !folded && !hidden; },
      get boxesVisible() { return boxesVisible; },
      get altPeeking() { return boxesVisible; },
      setBoxesVisible,
      toggleBoxesVisible,
      setPaused(state) {
        if (paused !== !!state) {
          document.getElementById('__overlay_pause_btn__')?.click();
        }
      },
      setFolded(state) {
        if (hidden) setHiddenState(false);
        setFoldedState(!!state);
      },
      toggleFolded() {
        if (hidden) { summon(); return; }
        setFoldedState(!folded);
      },
      show() {
        summon();
      },
      hide() {
        setHiddenState(true);
      },
      toggleVisibility() {
        toggleLauncher();
      },
      clear(opts = {}) {
        if (opts && opts.purge === true) {
          const allIds = annotations.map(a => a.id);
          for (const id of allIds) purgeAnnotation(id, { force: true });
          annotationCounter = 0;
          return { purged: allIds.length };
        }
        const activeIds = annotations.filter(a => a.lifecycle === 'active').map(a => a.id);
        return archiveMany(activeIds, { by: (opts && opts.by) || 'agent', reason: (opts && opts.reason) || 'cleared' });
      },
      getAnnotations(opts = {}) {
        return getAnnotations(opts);
      },
      getLatestAnnotation(opts = {}) {
        return getLatestAnnotation(opts);
      },
      getSummary() {
        return getSummary();
      },
      waitForUpdate(sinceEventSeq, timeoutMs, opts = {}) {
        return waitForUpdate(sinceEventSeq, timeoutMs, opts);
      },
      sendToAgent(opts = {}) {
        return sendToAgent(opts);
      },
      getViewportAnnotations(opts = {}) {
        return getViewportAnnotations(opts);
      },
      getActiveBoxCount() {
        return computeCounts().active;
      },
      archiveAnnotation(id, opts = {}) {
        return archiveAnnotation(id, opts);
      },
      archiveMany(ids, opts = {}) {
        return archiveMany(ids, opts);
      },
      archiveUpToSeq(seq, opts = {}) {
        return archiveUpToSeq(seq, opts);
      },
      restoreAnnotation(id) {
        return restoreAnnotation(id);
      },
      purgeAnnotation(id, opts = {}) {
        return purgeAnnotation(id, opts);
      },
      purgeArchived() {
        return purgeArchived();
      },
      setBoxHidden(id, nextHidden) {
        return setBoxHidden(id, nextHidden);
      },
      rebindNow() {
        syncLiveState();
        return getSummary();
      },
      cleanup() {
        teardown();
      }
    };

    setFoldedState(window.__playwright_companion_autostart__ !== 'expanded');
  } // end init()

  if (!document.body) {
    domLoadedHandler = () => {
      if (document.body) init();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', domLoadedHandler, { once: true });
      window.addEventListener('load', domLoadedHandler, { once: true });
    }
    if (document.documentElement) {
      bodyObserver = new MutationObserver(() => {
        if (document.body) {
          if (bodyObserver) {
            bodyObserver.disconnect();
            bodyObserver = null;
          }
          init();
        }
      });
      bodyObserver.observe(document.documentElement, { childList: true });
    }
  } else {
    init();
  }

  return initialized
    ? 'Playwright Companion (Overlay Annotator v3.0) ready!'
    : 'Playwright Companion (Overlay Annotator v3.0) initialized (waiting for DOM)';
})();
