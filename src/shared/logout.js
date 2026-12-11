/* DCC Crawler Tools: the "Log out" link on the private table (spec Workstream O, O1).
   Plain script, no imports: defines the global DCCLogout and also loads under Node (require), like src/shared/dom.js.
   Sign-in on the table is Cloudflare Access, so the link goes to /cdn-cgi/access/logout on the table's own host.
   The demo has no sign-in and never shows it: a page calls DCCLogout.known(true) only once it has found it is on the
   table (GET /api/me answered, or <meta name="dcc-library" content="api">), then DCCLogout.place(host) after each time
   it draws the header. place() adds one <a data-testid="logout"> at the end of the host's first .in (or the host).
   Before the page navigates, the click removes this app's own keys for the signed-in person (O1-AC3): localStorage keys
   starting "dccParty." and sessionStorage keys starting "dcc". The link then navigates as usual (same tab).
   Nodes are built with createElement and textContent only; the style is in /css/notice.css (class dcc-logout). */
var DCCLogout = (function () {
  'use strict';

  var HREF = '/cdn-cgi/access/logout';
  var on = false;

  function clear(store, prefix) {
    try {
      if (!store) return;
      var doomed = [];
      for (var i = 0; i < store.length; i++) {
        var k = store.key(i);
        if (typeof k === 'string' && k.indexOf(prefix) === 0) doomed.push(k);
      }
      doomed.forEach(function (k) {
        store.removeItem(k);
      });
    } catch (e) {
      /* storage missing or refused: nothing to clear */
    }
  }

  // Removes the party keys of this device (localStorage "dccParty.*") and the session keys (sessionStorage "dcc*")
  function wipe(win) {
    var w = win || (typeof window !== 'undefined' ? window : null);
    if (!w) return;
    var ls = null;
    var ss = null;
    try {
      ls = w.localStorage;
    } catch (e) {}
    try {
      ss = w.sessionStorage;
    } catch (e) {}
    clear(ls, 'dccParty.');
    clear(ss, 'dcc');
  }

  function known(isTable) {
    on = isTable === true;
  }

  function place(host) {
    if (!on || !host || typeof document === 'undefined') return null;
    var old = host.querySelector('[data-testid="logout"]');
    if (old) return old;
    var a = document.createElement('a');
    a.className = 'dcc-logout';
    a.setAttribute('href', HREF);
    a.dataset.testid = 'logout';
    a.textContent = 'Log out';
    a.addEventListener('click', function () {
      wipe();
    });
    (host.querySelector('.in') || host).appendChild(a);
    return a;
  }

  return { HREF: HREF, known: known, place: place, wipe: wipe };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DCCLogout;
