/* DCC Crawler Tools: the fan-project notice and the rules gate (spec Workstream N, N2 and N3).
   Plain script, no imports: defines the global DCCNotice and also loads under Node (require), like src/shared/dom.js.
   Every served page loads it (/js/notice.js) ahead of its own scripts; it runs at once:
   - N2: fills the page's footer[data-testid="fan-notice"], or adds one at the end of <body>, with the notice and the
     links to the official rules.
   - N3: on a tool page (<body data-rules-gate>), unless localStorage["dccRules.v1.owned"] is "1", opens the rules
     gate: a modal dialog with the buy link, a checkbox and a Continue button. Everything else on the page is inert
     while it is open. Continue stores the key (nothing else; nothing is sent anywhere) and closes it.
   Nodes are built with createElement and textContent only, so no markup string reaches a Trusted Types sink.
   This file is the only place the game's full title and the official links appear (spec N4: the content check's
   scoped allow names this file and its built copies). */
var DCCNotice = (function () {
  'use strict';

  var KEY = 'dccRules.v1.owned';
  var GAME = 'Dungeon Crawler Carl';
  var PUBLISHER = 'Renegade Game Studios';
  var CORE_URL = 'https://renegadegamestudios.com/dungeon-crawler-carl-rpg-core-rulebook/';
  var STARTER_URL = 'https://renegadegamestudios.com/dungeon-crawler-carl-rpg-starter-set/';
  var CHECK_LABEL = 'I have bought the official ' + GAME + ' RPG rules';
  var NEW_TAB = ' (' + PUBLISHER + ', opens in a new tab)';

  // localStorage, or null where it is missing or refused (a sandboxed frame, storage switched off)
  function storageOf(win) {
    try {
      var s = win && win.localStorage;
      return s && typeof s.getItem === 'function' ? s : null;
    } catch (e) {
      return null;
    }
  }

  function isOwned(storage) {
    try {
      return Boolean(storage) && storage.getItem(KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function remember(storage) {
    try {
      if (storage) storage.setItem(KEY, '1');
      return true;
    } catch (e) {
      return false; // N3-AC2: without storage the gate still closes for this page view
    }
  }

  // A small element builder: attrs are set with setAttribute (never src or an on* handler), kids are nodes or text.
  function el(doc, tag, attrs, kids) {
    var node = doc.createElement(tag);
    for (var k in attrs || {}) if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k]);
    (kids || []).forEach(function (kid) {
      node.appendChild(typeof kid === 'string' ? doc.createTextNode(kid) : kid);
    });
    return node;
  }

  // A link to the official site: plain navigation in a new tab, no referrer, no opener (N2-AC1, AC2).
  // Its name starts with the visible text and says where it goes and that it opens a new tab.
  function buyLink(doc, testid, href, text, cls) {
    var attrs = { class: cls, 'data-testid': testid, href: href, target: '_blank', rel: 'noopener noreferrer' };
    attrs['aria-label'] = text + NEW_TAB;
    return el(doc, 'a', attrs, [text]);
  }

  // N2: the notice, in the page's own footer when it has one (one contentinfo landmark per page), else a new footer.
  function renderNotice(doc) {
    var body = doc.body;
    if (!body || doc.querySelector('[data-dcc-notice]')) return null;
    var foot = doc.querySelector('footer[data-testid="fan-notice"]');
    if (!foot) {
      foot = el(doc, 'footer', { class: 'dcc-fan', 'data-testid': 'fan-notice' });
      var gate = doc.querySelector('[data-testid="rules-gate"]');
      body.insertBefore(foot, gate || firstScript(body));
    }
    foot.classList.add('dcc-fan');
    var text = el(doc, 'p', { class: 'dcc-fan-text', 'data-dcc-notice': '' }, [
      'Crawler Tools is a free fan project. It is not affiliated with or endorsed by ' + PUBLISHER + '. ',
      GAME + ' is a trademark of its owners. To play you need the official rules, sold by ' + PUBLISHER + '.',
    ]);
    var links = el(doc, 'p', { class: 'dcc-fan-links' }, [
      buyLink(doc, 'fan-notice-buy', CORE_URL, 'Buy the core rulebook', 'dcc-fan-link'),
      buyLink(doc, 'fan-notice-starter', STARTER_URL, 'Get the starter set', 'dcc-fan-link'),
    ]);
    foot.appendChild(text);
    foot.appendChild(links);
    return foot;
  }

  // The first script element that is a direct child of body (new nodes go before the page's scripts), or null for the end
  function firstScript(body) {
    for (var n = body.firstElementChild; n; n = n.nextElementSibling) if (n.tagName === 'SCRIPT') return n;
    return null;
  }

  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

  // N3: the gate. Returns {node, close} or null when it is not needed.
  function openGate(doc, storage) {
    var body = doc.body;
    if (!body || doc.querySelector('[data-testid="rules-gate"]')) return null;
    var before = doc.activeElement;

    var check = el(doc, 'input', { type: 'checkbox', id: 'dcc-gate-check', 'data-testid': 'rules-gate-check' });
    var go = el(doc, 'button', { type: 'button', class: 'dcc-gate-go', 'data-testid': 'rules-gate-continue' }, [
      'Continue',
    ]);
    go.disabled = true;
    var card = el(doc, 'div', { class: 'dcc-gate-card' }, [
      el(doc, 'span', { class: 'dcc-gate-chip' }, ['Before you play']),
      el(doc, 'h2', { id: 'dcc-gate-title', class: 'dcc-gate-title' }, ['Bring the official rules']),
      el(doc, 'p', { id: 'dcc-gate-text', class: 'dcc-gate-text' }, [
        'Crawler Tools is a free fan project that helps at the table; it does not replace the game. ' +
          'To use these tools you must buy the official ' +
          GAME +
          ' RPG books from the official site, ' +
          PUBLISHER +
          '.',
      ]),
      el(doc, 'p', { class: 'dcc-gate-links' }, [
        buyLink(doc, 'rules-gate-buy', CORE_URL, 'Buy the core rulebook', 'dcc-gate-buy'),
      ]),
      el(doc, 'label', { class: 'dcc-gate-check', for: 'dcc-gate-check' }, [check, el(doc, 'span', {}, [CHECK_LABEL])]),
      go,
      el(doc, 'p', { class: 'dcc-gate-small' }, ['Your answer is kept in this browser only. Nothing is sent to us.']),
    ]);
    var gate = el(
      doc,
      'div',
      {
        class: 'dcc-gate',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dcc-gate-title',
        'aria-describedby': 'dcc-gate-text',
        tabindex: '-1',
        'data-testid': 'rules-gate',
      },
      [card],
    );

    // Everything else on the page is inert while the gate is open (N3-AC3); what was inert already stays so.
    var made = [];
    for (var n = body.firstElementChild; n; n = n.nextElementSibling) {
      if (n.tagName === 'SCRIPT' || n.hasAttribute('inert')) continue;
      n.setAttribute('inert', '');
      made.push(n);
    }
    body.classList.add('dcc-gated');
    body.appendChild(gate);

    check.addEventListener('change', function () {
      go.disabled = !check.checked;
    });

    // Focus stays in the dialog: Tab wraps; Escape does nothing (N3-AC3).
    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key !== 'Tab') return;
      var items = Array.prototype.filter.call(gate.querySelectorAll(FOCUSABLE), function (x) {
        return !x.disabled;
      });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      var at = doc.activeElement;
      if (e.shiftKey && (at === first || at === gate || !gate.contains(at))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !gate.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    }
    function onFocus(e) {
      if (!gate.contains(e.target)) gate.focus();
    }
    doc.addEventListener('keydown', onKey, true);
    doc.addEventListener('focusin', onFocus, true);

    function close() {
      if (!gate.parentNode) return;
      doc.removeEventListener('keydown', onKey, true);
      doc.removeEventListener('focusin', onFocus, true);
      gate.parentNode.removeChild(gate);
      made.forEach(function (x) {
        x.removeAttribute('inert');
      });
      body.classList.remove('dcc-gated');
      returnFocus(doc, before);
    }
    go.addEventListener('click', function () {
      if (!check.checked) return;
      remember(storage); // N3-AC2: "1", and nothing else
      close();
    });

    gate.focus();
    return { node: gate, close: close };
  }

  // Back to what had focus before the gate, else the page's main content (made focusable for this, N3-AC2)
  function returnFocus(doc, before) {
    if (before && before !== doc.body && before.isConnected && typeof before.focus === 'function') {
      before.focus();
      if (doc.activeElement === before) return;
    }
    var main = doc.querySelector('main') || doc.body;
    if (main !== doc.body && !main.hasAttribute('tabindex')) {
      main.setAttribute('tabindex', '-1');
      main.classList.add('dcc-gate-return');
    }
    if (typeof main.focus === 'function') main.focus({ preventScroll: true });
  }

  function needsGate(doc) {
    return Boolean(doc.body && doc.body.hasAttribute('data-rules-gate'));
  }

  // Runs both parts for a page; returns the gate handle when it opened.
  function start(doc, win) {
    renderNotice(doc);
    var storage = storageOf(win);
    if (!needsGate(doc) || isOwned(storage)) return null;
    return openGate(doc, storage);
  }

  var gate = typeof document !== 'undefined' && typeof window !== 'undefined' ? start(document, window) : null;

  return {
    KEY: KEY,
    CORE_URL: CORE_URL,
    STARTER_URL: STARTER_URL,
    CHECK_LABEL: CHECK_LABEL,
    isOwned: isOwned,
    renderNotice: renderNotice,
    openGate: openGate,
    start: start,
    gate: gate,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCNotice;
