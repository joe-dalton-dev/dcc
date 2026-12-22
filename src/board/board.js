'use strict';
/* exported DCCBoard */
// The DM board shell and its panel registry (spec H4, "Interfaces"; docs/TRACKER-UI.md "DM board").
// Classic script, loaded after /js/dom.js and /tracker/party.js and before the panel files.
//
// Adding a panel (Phase 4): write src/board/panels/<id>.js, which calls DCCBoard.register({ … }), and add "<id>" to
// src/board/panels.json (load order). The build adds its <script> tag to the board page. Nothing else changes.
//
//   DCCBoard.register({
//     id: 'my-panel',              // ^[a-z][a-z0-9-]{1,30}$, unique (a duplicate throws)
//     title: 'My panel',           // the section's heading
//     roles: ['gm'],               // who sees it: ⊆ ['gm', 'player'] (default ['gm'])
//     apps: ['demo', 'table'],     // where: ⊆ ['demo', 'table'] (default both)
//     order: 100,                  // lower first (default 100); the GM can reorder, kept on the device
//     size: 'normal',              // 'normal' (one grid cell) or 'wide' (a whole row from 900 px); the GM can change
//                                  // it (panel-wide), kept on the device; any panel can also go full screen
//     mount(container, ctx) {      // container: the panel's own element (empty)
//       const off = ctx.subscribe((state) => draw(state));
//       draw(ctx.getState());
//       return () => off();        // unmount: remove listeners, timers, subscriptions
//     },
//   });
//
// Spec ZF1: above the grid the board draws `board-tiles`, one button per panel plus Arrange. Two ways to show the same
// panels: the saved layout, and the fight view (a fight is on and the board is not being arranged): Combat first, full
// width and open, every other panel tucked away until its tile is pressed. Panels never unmount for it, and the saved
// layout is neither read nor written by it.
//
// ctx is frozen, with exactly: role ('gm' | 'player'); getState() (the party snapshot { version, party, crawlers,
// logs, you, fight, clock } (fight: the role's view of the running fight, spec M, or null; clock: the game clock, spec GC), a deep-frozen copy, or null before the first snapshot); subscribe(cb) → unsubscribe (cb(state) after
// every snapshot and event); send(op) → Promise (the store's apply: resolves with the ack result, rejects
// Error(code)); dom (DCCDom: the only way to set markup, under Trusted Types). Escape every value put in markup.
// A panel whose mount or subscribe callback throws is unmounted and shows an error in its own section only.
// DCCBoard.context() gives { app, role, partyId } for panels that call the HTTP API themselves.
// DCCBoard.library() gives the GM library store for panels that read it (combat, kit; integrator, final wave): the API
// store (DCCLibraryStores.apiStore on /api/library, the D1 library) on the table, this device's store on the demo; one
// per running board, null with no board or when /library/stores.js is not loaded.
const DCCBoard = (() => {
  const ID = /^[a-z][a-z0-9-]{1,30}$/;
  const ROLES = ['gm', 'player'];
  const APPS = ['demo', 'table'];
  const LAYOUT_KEY = 'dccBoard.v1.layout';
  const SIZES = ['normal', 'wide'];
  const FIGHT_PANEL = 'combat'; // spec ZF1: always the first tile, and the panel the fight view is about
  const registry = []; // frozen panel definitions, registration order
  let active = null; // the running board

  const esc = (v) =>
    String(v === null || v === undefined ? '' : v).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const tid = (id) => `data-testid="${id}"`;

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach((k) => deepFreeze(o[k]));
    }
    return o;
  }

  // ------------------------------------------------------------ registry
  function subset(value, allowed, fallback, what) {
    if (value === undefined) return fallback.slice();
    if (!Array.isArray(value) || !value.length || value.some((v) => allowed.indexOf(v) < 0))
      throw new TypeError(`DCCBoard: ${what} must be a non-empty list from ${allowed.join(', ')}`);
    return allowed.filter((v) => value.indexOf(v) >= 0);
  }
  function register(panel) {
    if (!panel || typeof panel !== 'object') throw new TypeError('DCCBoard: a panel is an object');
    const id = panel.id;
    if (typeof id !== 'string' || !ID.test(id)) throw new TypeError('DCCBoard: bad panel id');
    if (registry.some((p) => p.id === id)) throw new Error(`DCCBoard: panel ${id} is already registered`);
    if (typeof panel.title !== 'string' || !panel.title.trim() || panel.title.length > 60)
      throw new TypeError(`DCCBoard: panel ${id} needs a title (1 to 60 characters)`);
    if (typeof panel.mount !== 'function') throw new TypeError(`DCCBoard: panel ${id} needs mount()`);
    const order = panel.order === undefined ? 100 : panel.order;
    if (typeof order !== 'number' || !Number.isFinite(order)) throw new TypeError(`DCCBoard: panel ${id}: bad order`);
    const size = panel.size === undefined ? 'normal' : panel.size;
    if (SIZES.indexOf(size) < 0) throw new TypeError(`DCCBoard: panel ${id}: size is 'normal' or 'wide'`);
    const def = Object.freeze({
      id,
      title: panel.title,
      roles: Object.freeze(subset(panel.roles, ROLES, ['gm'], 'roles')),
      apps: Object.freeze(subset(panel.apps, APPS, APPS, 'apps')),
      order,
      size,
      mount: panel.mount,
    });
    registry.push(def);
    if (active) active.add(def);
    return def;
  }

  // ------------------------------------------------------------ layout (UI only, on this device)
  // { order: [id], collapsed: [id], sizes: { id: 'wide' | 'normal' } } (spec H4, R1-AC4); anything unreadable is dropped
  function emptyLayout() {
    return { order: [], collapsed: [], sizes: {} };
  }
  function readLayout(storage) {
    const out = emptyLayout();
    try {
      const v = JSON.parse(storage.getItem(LAYOUT_KEY));
      ['order', 'collapsed'].forEach((k) => {
        if (v && Array.isArray(v[k])) out[k] = v[k].filter((x) => typeof x === 'string' && ID.test(x)).slice(0, 100);
      });
      const z = v && v.sizes;
      if (z && typeof z === 'object' && !Array.isArray(z)) {
        Object.keys(z)
          .filter((k) => ID.test(k) && SIZES.indexOf(z[k]) >= 0)
          .slice(0, 100)
          .forEach((k) => {
            out.sizes[k] = z[k];
          });
      }
    } catch (e) {}
    return out;
  }
  function writeLayout(storage, layout) {
    try {
      storage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch (e) {}
  }

  // ------------------------------------------------------------ the board
  function start(root, store, opts) {
    if (active) active.stop();
    const o = opts || {};
    const role = o.role === 'gm' ? 'gm' : 'player';
    const app = o.app === 'table' ? 'table' : 'demo';
    const info = Object.freeze({ app, role, partyId: typeof o.partyId === 'string' ? o.partyId : '' });
    let storage = null;
    try {
      storage = o.storage || window.localStorage;
    } catch (e) {}
    const layout = storage ? readLayout(storage) : emptyLayout();
    const entries = []; // { def, section, body, unmount, subs: Set, failed }, display order
    let stopped = false;
    let cached; // the frozen snapshot for the current store state (undefined: not made yet)
    let full = null; // the entry shown full screen (R1-AC5), at most one; not kept across reloads

    let arranging = false; // spec ZF1-AC3: not kept across reloads
    let fightId = null; // the running fight's id, or null
    let spoils = false; // a fight just ended here: Combat stays open whatever the layout says (ZF1-AC8)
    let seen = false; // a snapshot has arrived: a fight that starts from here on is news, not the page loading
    const peek = new Set(); // ids of the panels opened from their tile during this fight (ZF1-AC4)

    DCCDom.html(
      root,
      `<nav class="btiles" aria-label="Board tiles" ${tid('board-tiles')}><button type="button" class="btn btile-arr" aria-pressed="false" ${tid('board-arrange')}>Arrange tiles</button></nav><div class="bgrid" ${tid('board-grid')}></div>`,
    );
    const tiles = root.firstElementChild;
    const arrangeBtn = tiles.firstElementChild;
    const grid = root.lastElementChild;

    const matches = (def) => def.roles.indexOf(role) >= 0 && def.apps.indexOf(app) >= 0;
    const rank = (def) => {
      const i = layout.order.indexOf(def.id);
      return i < 0 ? Infinity : i;
    };
    const compare = (a, b) => rank(a) - rank(b) || a.order - b.order || registry.indexOf(a) - registry.indexOf(b) || 0;
    const save = () => {
      if (!storage) return;
      layout.order = entries.map((e) => e.def.id);
      writeLayout(storage, layout);
    };

    function getState() {
      if (cached === undefined) {
        const s = store.state();
        cached = s
          ? deepFreeze(
              JSON.parse(
                JSON.stringify({
                  version: s.version,
                  party: s.party,
                  crawlers: s.crawlers,
                  logs: s.logs,
                  you: s.you,
                  fight: s.fight || null,
                  clock: s.clock || null,
                }),
              ),
            )
          : null;
      }
      return cached;
    }

    function fail(e) {
      if (e.failed) return;
      e.failed = true;
      e.subs.clear();
      const un = e.unmount;
      e.unmount = null;
      try {
        if (un) un();
      } catch (err) {}
      DCCDom.html(
        e.body,
        `<div class="msg" role="alert" ${tid('panel-error')}><b>This panel stopped working.</b> The rest of the board still works; reload the page to try it again.</div>`,
      );
      paint(); // a Combat panel that stopped working ends the fight view: the other panels come back
      try {
        console.warn(`DCCBoard: panel ${e.def.id} failed`);
      } catch (err) {}
    }

    function makeCtx(e) {
      return Object.freeze({
        role,
        getState,
        subscribe(cb) {
          if (typeof cb !== 'function') throw new TypeError('DCCBoard: subscribe needs a function');
          if (stopped || e.failed || e.done) return () => {};
          const s = { cb };
          e.subs.add(s);
          return () => {
            e.subs.delete(s);
          };
        },
        send(op) {
          if (stopped || e.done) return Promise.reject(new Error('closed'));
          if (!op || typeof op !== 'object') return Promise.reject(new Error('invalid'));
          let copy;
          try {
            copy = JSON.parse(JSON.stringify(op));
          } catch (err) {
            return Promise.reject(new Error('invalid'));
          }
          return store.apply(copy);
        },
        dom: DCCDom,
      });
    }

    const sizeOf = (def) =>
      Object.prototype.hasOwnProperty.call(layout.sizes, def.id) ? layout.sizes[def.id] : def.size;
    const isCollapsed = (def) => layout.collapsed.indexOf(def.id) >= 0;

    // The buttons' words and states are set by paint()
    function sectionHtml(def) {
      const b = `bp-${def.id}`;
      const t = esc(def.title);
      return `<div class="bp-h"><h2 id="${b}-h">${t}</h2><div class="bp-tools">
      <button type="button" class="btn bp-btn" data-act="up" aria-label="Move ${t} earlier" ${tid('panel-up')}>↑</button>
      <button type="button" class="btn bp-btn" data-act="down" aria-label="Move ${t} later" ${tid('panel-down')}>↓</button>
      <button type="button" class="btn bp-btn" data-act="collapse" aria-expanded="true" aria-controls="${b}-b" ${tid('panel-collapse')}>Hide<span class="vh"> ${t}</span></button>
      <button type="button" class="btn bp-btn bp-wide" data-act="wide" aria-pressed="false" ${tid('panel-wide')}>Wide<span class="vh"> ${t}</span></button>
      <button type="button" class="btn bp-btn bp-full" data-act="full" aria-pressed="false" ${tid('panel-full')}>Full screen<span class="vh"> ${t}</span></button></div></div>
      <div class="bp-b" id="${b}-b"></div>`;
    }
    const act = (e, name) => e.section.querySelector(`.bp-tools [data-act="${name}"]`);

    // ---------------------------------------------------------- what is drawn (spec ZF1)
    const combat = () => entries.find((e) => e.def.id === FIGHT_PANEL) || null;
    const fightView = () => {
      const c = combat();
      return fightId !== null && !arranging && !!c && !c.failed;
    };
    const holder = () => entries.find((e) => e.section.contains(document.activeElement)) || null;
    const focusLost = () => !document.activeElement || document.activeElement === document.body;

    // Puts a parent's children in this order; `keep` (what holds the focus) is never the one moved, so it keeps it
    function reorder(parent, nodes, keep) {
      const k = keep ? nodes.indexOf(keep) : -1;
      let ref = null;
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (i !== k && nodes[i].nextSibling !== ref) parent.insertBefore(nodes[i], ref);
        ref = nodes[i];
      }
    }

    // The one place that says which panels are drawn, open and wide, in which order, and what the buttons and tiles read
    function paint() {
      if (stopped) return;
      const fv = fightView();
      const c = combat();
      const combatFirst = c ? [c].concat(entries.filter((e) => e !== c)) : entries;
      grid.toggleAttribute('data-arranging', arranging);
      arrangeBtn.setAttribute('aria-pressed', String(arranging));
      arrangeBtn.textContent = arranging ? 'Done arranging' : 'Arrange tiles';
      entries.forEach((e, i) => {
        const id = e.def.id;
        const lead = fv && e === c;
        const shown = !fv || lead || peek.has(id) || full === e;
        const open = fv || full === e || (spoils && e === c) || !isCollapsed(e.def);
        const wide = sizeOf(e.def) === 'wide';
        e.section.hidden = !shown;
        e.body.hidden = !open;
        if (fv ? lead || e.def.size === 'wide' : wide) e.section.dataset.size = 'wide';
        else delete e.section.dataset.size;
        act(e, 'up').disabled = i === 0;
        act(e, 'down').disabled = i === entries.length - 1;
        const hide = act(e, 'collapse');
        hide.hidden = lead;
        hide.setAttribute('aria-expanded', String(open));
        hide.firstChild.textContent = open ? 'Hide' : 'Show';
        const w = act(e, 'wide');
        w.setAttribute('aria-pressed', String(wide));
        w.firstChild.textContent = wide ? 'Narrow' : 'Wide';
        const f = act(e, 'full');
        f.setAttribute('aria-pressed', String(full === e));
        f.firstChild.textContent = full === e ? 'Exit full screen' : 'Full screen';
        e.tile.setAttribute('aria-pressed', String(shown && open));
      });
      const at = holder();
      reorder(
        grid,
        (fv ? combatFirst : entries).map((e) => e.section),
        at && at.section,
      );
      reorder(
        tiles,
        combatFirst.map((e) => e.tile).concat(arrangeBtn),
        tiles.contains(document.activeElement) ? document.activeElement : null,
      );
    }

    // Brings a panel to the top of the window, and moves the focus to its heading when asked
    function bring(e, focus) {
      const h = e.section.querySelector('.bp-h h2');
      if (focus) {
        h.setAttribute('tabindex', '-1');
        h.focus({ preventScroll: true });
      }
      if (full !== e) e.section.scrollIntoView({ block: 'start' });
    }

    // Spec ZF1-AC2: a tile shows its panel, opened if it was collapsed (kept, as Show keeps it) or tucked away
    function openTile(e) {
      if (full && full !== e) exitFull(full, false);
      if (fightView()) peek.add(e.def.id);
      else if (isCollapsed(e.def)) {
        layout.collapsed = layout.collapsed.filter((x) => x !== e.def.id);
        save();
      }
      paint();
      bring(e, true);
    }

    // Spec ZF1-AC6: a fight started or ended. `held` is the panel that had the focus before the panels redrew.
    function fightTurn(state, held) {
      const next = state && state.fight ? String(state.fight.id || 'fight') : null;
      const news = seen;
      if (state) seen = true;
      if (next === fightId) return;
      fightId = next;
      spoils = news && next === null;
      peek.clear();
      const c = combat();
      if (!news || !c) return paint(); // the page opened in the middle of a fight: nothing scrolls
      const el = document.activeElement;
      if (next !== null && held && held !== c && held.section.contains(el)) {
        // Someone is typing in another panel: it stays, at the same place in the window
        peek.add(held.def.id);
        const top = el.getBoundingClientRect().top;
        paint();
        window.scrollBy(0, el.getBoundingClientRect().top - top);
        return;
      }
      if (full && full !== c) exitFull(full, false);
      paint();
      bring(c, held === c || focusLost());
    }

    function add(def) {
      if (stopped || !matches(def) || entries.some((e) => e.def.id === def.id)) return;
      const section = document.createElement('section');
      section.className = 'bp';
      section.dataset.testid = 'board-panel';
      section.dataset.panel = def.id;
      section.setAttribute('aria-labelledby', `bp-${def.id}-h`);
      DCCDom.html(section, sectionHtml(def));
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'btn btile';
      tile.dataset.testid = 'board-tile';
      tile.dataset.panel = def.id;
      tile.textContent = def.title;
      const e = {
        def,
        section,
        tile,
        body: section.querySelector('.bp-b'),
        unmount: null,
        subs: new Set(),
        failed: false,
      };
      let at = entries.findIndex((x) => compare(def, x.def) < 0);
      if (at < 0) at = entries.length;
      entries.splice(at, 0, e);
      grid.appendChild(section);
      paint();
      try {
        const un = def.mount(e.body, makeCtx(e));
        e.unmount = typeof un === 'function' ? un : null;
      } catch (err) {
        fail(e);
      }
    }

    function move(e, by) {
      const i = entries.indexOf(e);
      const j = i + by;
      if (i < 0 || j < 0 || j >= entries.length) return;
      entries.splice(i, 1);
      entries.splice(j, 0, e);
      paint();
      save();
      const btn = act(e, by < 0 ? 'up' : 'down');
      (btn.disabled ? act(e, 'collapse') : btn).focus();
    }

    // Hide / Show. In the fight view Hide tucks the panel away again, and the focus goes to its tile
    function toggle(e, byMouse) {
      if (fightView()) {
        peek.delete(e.def.id);
        paint();
        e.tile.focus({ preventScroll: byMouse });
        return;
      }
      const hide = !e.body.hidden;
      if (e === combat()) spoils = false;
      layout.collapsed = layout.collapsed.filter((x) => x !== e.def.id);
      if (hide) layout.collapsed.push(e.def.id);
      paint();
      save();
    }

    // Wide (R1-AC2): the section spans the grid's row from 900 px; the choice overrides the panel's default, both ways
    function resize(e) {
      layout.sizes[e.def.id] = sizeOf(e.def) === 'wide' ? 'normal' : 'wide';
      paint();
      save();
    }

    // Full screen (R1-AC5): a fixed overlay over the window, one panel at a time, Escape or the button ends it
    function enterFull(e) {
      if (full && full !== e) exitFull(full, false);
      full = e;
      e.section.dataset.full = 'true';
      document.body.classList.add('board-full');
      paint();
      e.body.scrollTop = 0;
    }
    function exitFull(e, focus) {
      if (full !== e) return;
      full = null;
      delete e.section.dataset.full;
      document.body.classList.remove('board-full');
      paint();
      if (!focus) return;
      // Its button is drawn only while arranging (ZF1-AC3): else the next best place in the same panel
      const to = [act(e, 'full'), act(e, 'collapse'), e.tile].find((b) => b.getClientRects().length);
      if (to) to.focus();
    }
    function onKey(ev) {
      if (ev.key !== 'Escape' || !full || ev.defaultPrevented) return;
      ev.preventDefault();
      exitFull(full, true);
    }
    document.addEventListener('keydown', onKey);

    tiles.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn === arrangeBtn) {
        arranging = !arranging;
        paint();
        return;
      }
      const e = entries.find((x) => x.tile === btn);
      if (e) openTile(e);
    });

    // The shell's own buttons (collapse, move, size, full screen); a panel's clicks are its own
    grid.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.bp-tools button');
      if (!btn) return;
      const e = entries.find((x) => x.section.contains(btn));
      if (!e) return;
      const a = btn.dataset.act;
      if (a === 'collapse') toggle(e, ev.detail > 0);
      else if (a === 'wide') resize(e);
      else if (a === 'full') {
        if (full === e) exitFull(e, true);
        else enterFull(e);
      } else move(e, a === 'up' ? -1 : 1);
    });

    // One subscription to the store for the whole board; each panel callback is isolated
    store.subscribe((m) => {
      if (stopped || !m || m.kind !== 'state') return;
      cached = undefined;
      const held = holder();
      entries.slice().forEach((e) => {
        if (e.failed) return;
        const st = getState();
        for (const s of Array.from(e.subs)) {
          if (!e.subs.has(s)) continue;
          try {
            s.cb(st);
          } catch (err) {
            fail(e);
            return;
          }
        }
      });
      fightTurn(getState(), held);
    });

    function stop() {
      if (stopped) return;
      stopped = true;
      if (full) exitFull(full, false);
      document.removeEventListener('keydown', onKey);
      entries.forEach((e) => {
        e.done = true;
        e.subs.clear();
        const un = e.unmount;
        e.unmount = null;
        try {
          if (un) un();
        } catch (err) {}
      });
      entries.length = 0;
      if (active === board) active = null;
    }

    const board = {
      add,
      stop,
      info,
      mounted: () => entries.filter((e) => !e.failed).map((e) => e.def.id),
      subscribers: () => entries.reduce((n, e) => n + e.subs.size, 0),
    };
    active = board;
    registry.slice().sort(compare).forEach(add);
    return { stop };
  }

  function libraryFor(app) {
    const S = window.DCCLibraryStores;
    if (!S) return null;
    if (app === 'table') return S.apiStore(window.fetch.bind(window), '/api/library');
    let storage = null;
    try {
      storage = window.localStorage;
    } catch (e) {}
    return S.localStore(storage);
  }

  const api = {
    register,
    panels: () => registry.slice(),
    start,
    stop: () => {
      if (active) active.stop();
    },
    context: () => (active ? active.info : null),
    library: () => {
      if (!active) return null;
      if (active.library === undefined) active.library = libraryFor(active.info.app);
      return active.library;
    },
    LAYOUT_KEY,
  };

  // Test hook (docs/TRACKER-UI.md "DM board")
  window.__dccBoard = {
    panels: () => registry.slice(), // the registered definitions (frozen), as DCCBoard.panels()
    mounted: () => (active ? active.mounted() : []),
    subscribers: () => (active ? active.subscribers() : 0),
  };
  return Object.freeze(api);
})();
