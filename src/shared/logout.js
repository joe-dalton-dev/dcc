/* DCC Crawler Tools: the "Log out" link on the private table (spec Workstream O, O1).
   Plain script, no imports: defines the global DCCLogout and also loads under Node (require), like src/shared/dom.js.
   Sign-in on the table is Cloudflare Access, so the link goes to /cdn-cgi/access/logout on the table's own host.
   The demo has no sign-in and never shows it: a page calls DCCLogout.known(true) only once it has found it is on the
   table (GET /api/me answered, or <meta name="dcc-library" content="api">), then DCCLogout.place(host) after each time
   it draws the header. place() adds one <a data-testid="logout"> at the end of the host's first .in (or the host), with
   one Home link (data-testid "home-link", to the front page) before it on every page but the front page "/" (spec ZA1-AC1).
   When the header has a DM bar (spec ZE1-AC1), the row goes into its [data-acct-slot] instead.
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

  // The front page ("/", body data-testid table-home) is home itself, so it gets no Home link (ZA1-AC1)
  function atHome() {
    try {
      var b = typeof document !== 'undefined' && document.body;
      if (b && b.getAttribute('data-testid') === 'table-home') return true;
      return typeof location !== 'undefined' && location.pathname === '/';
    } catch (e) {
      return false;
    }
  }

  function link(cls, href, testid, text) {
    var a = document.createElement('a');
    a.className = cls;
    a.setAttribute('href', href);
    a.dataset.testid = testid;
    a.textContent = text;
    return a;
  }

  // Adds the Home link (ZA1-AC1, not on "/") and the Log out link in one row at the end of the host's first .in (or the
  // host). A second call finds them and adds nothing.
  function place(host) {
    if (!on || !host || typeof document === 'undefined') return null;
    var old = host.querySelector('[data-testid="logout"]');
    if (old) return old;
    var row = document.createElement('span');
    row.className = 'dcc-acct';
    if (!atHome() && !host.querySelector('[data-testid="home-link"]')) {
      row.appendChild(link('dcc-logout dcc-home', '/', 'home-link', 'Home'));
    }
    var a = link('dcc-logout', HREF, 'logout', 'Log out');
    a.addEventListener('click', function () {
      wipe();
    });
    row.appendChild(a);
    // Spec ZE1-AC1: on a DM page Home and Log out end the header's DM bar
    (host.querySelector('[data-acct-slot]') || host.querySelector('.in') || host).appendChild(row);
    return a;
  }

  return { HREF: HREF, known: known, place: place, wipe: wipe };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DCCLogout;
