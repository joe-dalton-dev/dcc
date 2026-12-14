'use strict';
/* global DCCPanels, DCCLibrary, DCCLibraryStores, DCCLootBox, window, document, module */
/* exported DCCKitPanel */
/* The GM loot panel (spec K2-AC3, screen contract docs/KIT-UI.md "Loot panel"). A classic script defining the global
   DCCKitPanel, following the lead's Phase 4 panel contract:
     DCCKitPanel.mount(container, ctx) -> unmount()
     ctx = { role, getState(), subscribe(cb) -> unsubscribe, send(op) -> Promise<result>, dom: DCCDom,
             library? }   library: a stores.js-shaped store ({ monsters, items, encounters, loot }); by default the
                          store the GM library page uses (the API store when the page carries
                          <meta name="dcc-library" content="api">, else this device's localStore(localStorage)).
   unmount also carries setLibrary(store) (replace the store and list again) and refresh() (list again).
   The panel only reads the library and sends ops (lootRoll, itemAdd, wealth); the party server or LocalStore applies
   them. "Open a loot box" (spec X4-AC5) opens a DCCLootBox (src/library/lootbox.js) in this browser with the panel's
   box rng (DCCKitPanel.setBoxRng(fn), Math.random by default) and gives what came out with itemAdd and wealth.
   Every element is built with createElement and every value set as textContent or a value: no markup is written. */
var DCCKitPanel = (function () {
  var ARROW = '→';
  var PAGE = 100;
  var MAX_ROWS = 1000;

  /** The library store the GM library page would use on this page (spec L2-AC8). */
  function defaultLibrary() {
    if (typeof DCCLibraryStores === 'undefined') return null;
    var meta = document.querySelector('meta[name="dcc-library"]');
    if (meta && meta.getAttribute('content') === 'api') {
      return DCCLibraryStores.apiStore(window.fetch.bind(window), '/api/library');
    }
    var storage = null;
    try {
      storage = window.localStorage;
    } catch (e) {}
    return DCCLibraryStores.localStore(storage);
  }

  // The loot box dice (spec X decisions: the opener runs in the GM's browser with an injected rng)
  var boxRng = Math.random;
  function setBoxRng(fn) {
    boxRng = typeof fn === 'function' ? fn : Math.random;
  }
  function boxes() {
    return typeof DCCLootBox === 'object' && DCCLootBox ? DCCLootBox : null;
  }
  function tierName(id) {
    var t = (DCCLibrary.TIERS || []).filter(function (x) {
      return x.id === id;
    })[0];
    return t ? t.name : id;
  }
  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  var uid = 0;
  function h(tag, o) {
    var el = document.createElement(tag);
    o = o || {};
    if (o.tid) el.setAttribute('data-testid', o.tid);
    if (o.cls) el.className = o.cls;
    if (o.text !== undefined) el.textContent = String(o.text);
    if (o.attrs) {
      Object.keys(o.attrs).forEach(function (k) {
        el.setAttribute(k, String(o.attrs[k]));
      });
    }
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]);
    return el;
  }
  function field(label, control) {
    var id = 'kp' + ++uid;
    control.id = id;
    return h('div', { cls: 'fld' }, h('label', { text: label, attrs: { for: id } }), control);
  }
  function options(sel, list, chosen) {
    list.forEach(function (o) {
      var op = h('option', { text: o.text });
      op.value = o.value;
      if (o.value === chosen) op.selected = true;
      sel.appendChild(op);
    });
    return sel;
  }
  function codeOf(e) {
    return (e && e.message) || String(e || 'refused');
  }
  var REFUSED = {
    invalid: 'Not a valid item or table',
    cap: "That crawler's kit is full",
    not_found: 'That crawler is no longer here',
    forbidden: 'Only the DM can do that',
    stale: 'That crawler changed on another device first',
  };

  /** All rows of one kind, following the cursor (at most MAX_ROWS). Resolves { ok, rows } or { ok: false, code }. */
  function listAll(kind) {
    var rows = [];
    function next(cursor) {
      var opts = { limit: PAGE };
      if (cursor) opts.cursor = cursor;
      return Promise.resolve(kind.list(opts)).then(function (r) {
        if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'server' };
        rows = rows.concat(r.value.items || []);
        if (r.value.cursor && rows.length < MAX_ROWS) return next(r.value.cursor);
        return { ok: true, rows: rows };
      });
    }
    return next(null);
  }

  function mount(container, ctx) {
    var lib = ctx.library || defaultLibrary();
    var st = {
      loaded: false,
      tables: [],
      items: [],
      table: '',
      item: '',
      to: '',
      code: '',
      msg: '',
      result: '',
      busy: false,
      boxType: 'adventurer',
      boxTier: 'bronze',
      box: null,
    };
    var seq = 0;
    var root = h('section', { tid: 'kit-panel', cls: 'card kit-panel', attrs: { 'aria-labelledby': 'kp-h' } });
    container.appendChild(root);

    function crawlers() {
      var s = ctx.getState();
      return s && s.crawlers ? s.crawlers.map((c) => c.rec) : [];
    }
    // Spec ZC3-AC2: the default target is, first, the first crawler a player has claimed or been given, then the
    // first non-sample, then the first; samples are listed last (ZC4-AC1: the server's flag, DCCPanels.isSample)
    function isSample(rec, list) {
      return typeof DCCPanels !== 'undefined' && DCCPanels.isSample
        ? DCCPanels.isSample(rec, list)
        : rec.sample === true;
    }
    function ordered() {
      var s = ctx.getState();
      var entries = s && s.crawlers ? s.crawlers : [];
      var recs = entries.map((c) => c.rec);
      var plain = recs.filter((r) => !isSample(r, recs));
      return plain.concat(recs.filter((r) => isSample(r, recs)));
    }
    function defaultTarget() {
      var s = ctx.getState();
      var entries = s && s.crawlers ? s.crawlers : [];
      var recs = entries.map((c) => c.rec);
      var owned = entries.find((c) => c.claimed || (typeof c.player === 'string' && c.player !== ''));
      var pick = owned ? owned.rec : recs.find((r) => !isSample(r, recs)) || recs[0];
      return pick || null;
    }
    function target() {
      var list = crawlers();
      return list.find((r) => r.id === st.to) || defaultTarget();
    }
    function nameOf(row) {
      return row && row.value ? row.value.name : '';
    }

    function render() {
      var list = ordered();
      if (!list.some((r) => r.id === st.to)) st.to = defaultTarget() ? defaultTarget().id : '';
      if (!st.tables.some((t) => t.id === st.table)) st.table = st.tables[0] ? st.tables[0].id : '';
      if (!st.items.some((t) => t.id === st.item)) st.item = st.items[0] ? st.items[0].id : '';
      var keep = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
      uid = 0;
      root.textContent = '';
      root.appendChild(
        h(
          'div',
          { cls: 'h4' },
          h('h3', { text: 'Loot', attrs: { id: 'kp-h' } }),
          h('span', { cls: 'sm mut', text: 'DM only' }),
        ),
      );
      if (st.msg) root.appendChild(h('div', { cls: 'msg', tid: 'loot-msg', text: st.msg, attrs: { role: 'alert' } }));
      if (!st.loaded && !st.msg) root.appendChild(h('p', { cls: 'sm mut', text: 'Reading your library…' }));

      var to = options(
        h('select', { cls: 'inp', tid: 'loot-to' }),
        list.map((r) => ({ value: r.id, text: r.identity.name })),
        st.to,
      );
      to.addEventListener('change', function () {
        st.to = to.value;
      });
      root.appendChild(field('Give to', to));

      if (st.loaded && !st.tables.length) {
        var a = h('a', {
          cls: 'btn',
          text: 'Open the DM library',
          attrs: { href: '/library/', 'aria-label': 'Open the DM library' },
        });
        root.appendChild(
          h('div', { cls: 'msg gm kp-empty', tid: 'loot-empty' }, h('p', { text: 'No loot tables yet.' }), a),
        );
      } else if (st.tables.length) {
        var tsel = options(
          h('select', { cls: 'inp', tid: 'loot-table' }),
          st.tables.map((t) => ({ value: t.id, text: nameOf(t) })),
          st.table,
        );
        tsel.addEventListener('change', function () {
          st.table = tsel.value;
        });
        root.appendChild(field('Loot table', tsel));
        var roll = h('button', { cls: 'btn pri', tid: 'loot-roll', text: 'Roll loot' });
        roll.type = 'button';
        roll.disabled = st.busy || !list.length;
        roll.addEventListener('click', doRoll);
        root.appendChild(h('div', { cls: 'row' }, roll));
      }

      if (st.items.length) {
        var isel = options(
          h('select', { cls: 'inp', tid: 'loot-item' }),
          st.items.map((t) => ({ value: t.id, text: nameOf(t) })),
          st.item,
        );
        isel.addEventListener('change', function () {
          st.item = isel.value;
        });
        var give = h('button', { cls: 'btn', tid: 'loot-give', text: 'Give item' });
        give.type = 'button';
        give.disabled = st.busy || !list.length;
        give.addEventListener('click', doGive);
        root.appendChild(field('DM library item', isel));
        root.appendChild(h('div', { cls: 'row' }, give));
      }

      var code = h('input', { cls: 'inp', tid: 'loot-code', attrs: { autocomplete: 'off', spellcheck: 'false' } });
      code.value = st.code;
      code.placeholder = 'DIT1.…';
      code.addEventListener('input', function () {
        st.code = code.value;
      });
      var go = h('button', { cls: 'btn', tid: 'loot-code-go', text: 'Give pasted item' });
      go.type = 'button';
      go.disabled = st.busy || !list.length;
      go.addEventListener('click', doCode);
      root.appendChild(field('Item share code', code));
      root.appendChild(h('div', { cls: 'row' }, go));

      if (boxes()) root.appendChild(boxPart(list));

      if (st.result)
        root.appendChild(h('p', { cls: 'msg okm', tid: 'loot-result', text: st.result, attrs: { role: 'status' } }));
      if (keep) {
        var el = document.getElementById(keep);
        if (el) el.focus({ preventScroll: true });
      }
    }

    // Spec X4-AC5: "Open a loot box": type and tier, Open, then the result card with Give and Reroll
    function boxPart(list) {
      var B = boxes();
      var part = h('div', { cls: 'kp-box', attrs: { role: 'group', 'aria-labelledby': 'kp-box-h' } });
      part.appendChild(h('h4', { text: 'Open a loot box', attrs: { id: 'kp-box-h' } }));
      var type = options(
        h('select', { cls: 'inp', tid: 'box-type' }),
        B.TYPES.map(function (t) {
          return { value: t.id, text: t.label };
        }),
        st.boxType,
      );
      type.addEventListener('change', function () {
        st.boxType = type.value;
        render();
      });
      var tier = options(
        h('select', { cls: 'inp', tid: 'box-tier' }),
        B.TIERS.map(function (t) {
          return { value: t, text: tierName(t) };
        }),
        st.boxTier,
      );
      tier.addEventListener('change', function () {
        st.boxTier = tier.value;
      });
      var forText = (B.TYPES.filter((t) => t.id === st.boxType)[0] || {}).for;
      part.appendChild(h('div', { cls: 'kp-two' }, field('Box type', type), field('Box tier', tier)));
      if (forText) part.appendChild(h('p', { cls: 'sm mut', text: 'Earned by: ' + forText }));
      var go = h('button', { cls: 'btn pri', tid: 'box-open', text: 'Open the box' });
      go.type = 'button';
      go.disabled = st.busy;
      go.addEventListener('click', doOpen);
      part.appendChild(h('div', { cls: 'row' }, go));
      var b = st.box;
      if (b) {
        var card = h('div', { cls: 'kp-boxres', tid: 'box-result', attrs: { role: 'status' } });
        var label = (B.TYPES.filter((t) => t.id === b.type)[0] || { label: b.type }).label;
        card.appendChild(h('p', { cls: 'kp-boxh', text: tierName(b.tier) + ' ' + label + ' box' }));
        card.appendChild(h('p', { cls: 'kp-quip', tid: 'box-quip', text: b.quip }));
        card.appendChild(h('p', { cls: 'kp-gold', tid: 'box-gold', text: b.gold + ' gold' }));
        var ul = h('ul', { cls: 'kp-lines' });
        b.items.forEach(function (it, i) {
          var li = h(
            'li',
            { tid: 'box-line', attrs: { 'data-index': i } },
            h('b', { text: it.name }),
            h('span', { cls: 'sm mut', text: ' · ' + tierName(it.tier) }),
          );
          if (it.aiText) li.appendChild(h('span', { cls: 'sm kp-ai', text: it.aiText }));
          ul.appendChild(li);
        });
        card.appendChild(ul);
        if (!b.items.length) card.appendChild(h('p', { cls: 'sm mut', text: 'No items came out of this one.' }));
        var give = h('button', { cls: 'btn gold', tid: 'box-give', text: 'Give it all' });
        give.type = 'button';
        give.disabled = st.busy || !list.length || (!b.items.length && !(b.gold > 0));
        var who = target();
        if (who) give.setAttribute('aria-label', 'Give it all to ' + who.identity.name);
        give.addEventListener('click', doBoxGive);
        var again = h('button', { cls: 'btn', tid: 'box-reroll', text: 'Reroll' });
        again.type = 'button';
        again.disabled = st.busy;
        again.addEventListener('click', function () {
          openBox(b.type, b.tier);
        });
        card.appendChild(h('div', { cls: 'row' }, give, again));
        part.appendChild(card);
      }
      return part;
    }
    function openBox(type, tier) {
      var who = target();
      var floor = who && who.state && Number.isInteger(who.state.floor) ? who.state.floor : 1;
      var r = null;
      try {
        r = boxes().open({ type: type, tier: tier, floor: floor }, boxRng);
      } catch (e) {
        r = null;
      }
      st.result = '';
      if (!r) {
        st.box = null;
        st.msg = "That box can't be opened.";
      } else {
        st.box = r;
        st.msg = '';
      }
      render();
    }
    function doOpen() {
      openBox(st.boxType, st.boxTier);
    }
    function doBoxGive() {
      var b = st.box,
        who = target();
      if (!b || !who || st.busy) return;
      var given = 0;
      var ops = b.items.map(function (it) {
        return { type: 'itemAdd', cid: who.id, item: it };
      });
      if (b.gold > 0) ops.push({ type: 'wealth', cid: who.id, field: 'gold', delta: b.gold });
      st.busy = true;
      st.msg = '';
      st.result = '';
      render();
      ops
        .reduce(function (p, op) {
          return p.then(function () {
            return Promise.resolve(ctx.send(op)).then(function () {
              if (op.type === 'itemAdd') given++;
            });
          });
        }, Promise.resolve())
        .then(
          function () {
            st.busy = false;
            st.box = null;
            st.result =
              'Box: ' +
              plural(b.items.length, 'item', 'items') +
              ' and ' +
              b.gold +
              ' gold ' +
              ARROW +
              ' ' +
              who.identity.name;
            render();
          },
          function (e) {
            st.busy = false;
            var c = codeOf(e);
            st.msg =
              (REFUSED[c] || "That can't be done right now (" + c + ').') +
              (given ? ' ' + plural(given, 'item was', 'items were') + ' given before that.' : '');
            render();
          },
        );
    }

    function list() {
      var my = ++seq;
      if (!lib) {
        st.loaded = true;
        st.msg = "Your library can't be read on this page.";
        render();
        return Promise.resolve();
      }
      st.loaded = false;
      render();
      var fail = function (code) {
        if (my !== seq) return;
        st.loaded = true;
        st.tables = [];
        st.items = [];
        st.msg = "Couldn't read your library (" + code + '). Try again.';
        render();
      };
      return Promise.all([listAll(lib.loot), listAll(lib.items)]).then(
        function (r) {
          if (my !== seq) return;
          var bad = r.filter((x) => !x.ok)[0];
          if (bad) return fail(bad.code);
          st.loaded = true;
          st.msg = '';
          st.tables = r[0].rows;
          st.items = r[1].rows;
          render();
        },
        function (e) {
          fail(codeOf(e) === 'storage' ? 'storage' : 'network');
        },
      );
    }

    function send(op, done) {
      st.busy = true;
      st.msg = '';
      render();
      return Promise.resolve()
        .then(function () {
          return ctx.send(op);
        })
        .then(
          function (res) {
            st.busy = false;
            done(res || {});
            render();
          },
          function (e) {
            st.busy = false;
            var c = codeOf(e);
            st.msg = REFUSED[c] || "That can't be done right now (" + c + ').';
            render();
          },
        );
    }

    // The items a table's entries link to, by library id (at most 50, each { id, ...record })
    function linked(table) {
      var ids = [];
      table.entries.forEach(function (e) {
        if (e.itemId && ids.indexOf(e.itemId) < 0 && ids.length < 50) ids.push(e.itemId);
      });
      return Promise.all(
        ids.map(function (id) {
          var row = st.items.find((r) => r.id === id);
          if (row) return row;
          return Promise.resolve(lib.items.get(id)).then(
            (r) => (r && r.ok ? r.value : null),
            () => null,
          );
        }),
      ).then(function (rows) {
        return rows.filter(Boolean).map((r) => Object.assign({}, r.value, { id: r.id }));
      });
    }

    function doRoll() {
      var row = st.tables.find((t) => t.id === st.table),
        who = target();
      if (!row || !who) return;
      st.result = '';
      linked(row.value).then(function (items) {
        send({ type: 'lootRoll', cid: who.id, table: row.value, items: items }, function (res) {
          var text = res.pick ? res.pick.text : '';
          st.result = 'Loot: ' + text + ' ' + ARROW + ' ' + who.identity.name;
        });
      });
    }
    function doGive() {
      var row = st.items.find((t) => t.id === st.item),
        who = target();
      if (!row || !who) return;
      st.result = '';
      send({ type: 'itemAdd', cid: who.id, item: row.value }, function () {
        st.result = 'Gave ' + row.value.name + ' ' + ARROW + ' ' + who.identity.name;
      });
    }
    function doCode() {
      var who = target(),
        code = st.code.trim();
      if (!who) return;
      st.result = '';
      var d = code ? DCCLibrary.decode(code) : { ok: false };
      if (!d.ok || d.kind !== 'item') {
        st.msg = 'Not a valid item code';
        render();
        return;
      }
      send({ type: 'itemAdd', cid: who.id, code: code }, function () {
        st.code = '';
        st.result = 'Gave ' + d.value.name + ' ' + ARROW + ' ' + who.identity.name;
      });
    }

    var unsubscribe = ctx.subscribe ? ctx.subscribe(render) : null;
    list();

    function unmount() {
      seq++;
      if (typeof unsubscribe === 'function') unsubscribe();
      if (root.parentNode) root.parentNode.removeChild(root);
    }
    unmount.setLibrary = function (store) {
      lib = store || defaultLibrary();
      st.msg = '';
      st.result = '';
      return list();
    };
    unmount.refresh = list;
    return unmount;
  }

  return { mount: mount, defaultLibrary: defaultLibrary, setBoxRng: setBoxRng };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCKitPanel;
