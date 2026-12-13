/* The table's pages (spec Workstream U, H1-AC6): what the front page, /run/ and /play/ share.
   A classic script loaded after /js/dom.js and /js/logout.js. Markup reaches a page only through DCCDom.html, and every
   value from the server is escaped first, so a party or character name holding markup shows as text. Nothing is kept
   in storage. Defines the global DCCTable. */
/* global DCCDom, DCCLogout, document, fetch, window */
window.DCCTable = (function () {
  'use strict';

  var ID = /^[0-9a-f]{64}$/;
  var ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // The result of a fetch as {status, body}; a body that is not JSON is {}.
  function call(url, method, payload) {
    var init = {
      method: method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    };
    if (payload !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }
    return fetch(url, init).then(function (res) {
      return res.text().then(function (text) {
        var body = {};
        try {
          body = text ? JSON.parse(text) || {} : {};
        } catch (e) {
          body = {};
        }
        return { status: res.status, body: body };
      });
    });
  }

  // GET /api/me, then the signed-in line and the logout link (spec O1). Resolves to the answer, rejects on any failure.
  function loadMe() {
    return call('/api/me', 'GET').then(function (out) {
      if (out.status !== 200) throw new Error('status');
      var me = out.body;
      $('who').textContent = 'Signed in as ' + String(me.email || '');
      DCCLogout.known(true);
      DCCLogout.place(document.querySelector('header.top'));
      return me;
    });
  }

  // Party codes: the Join screen's rules (spec J2-AC2)
  function clean(text) {
    var out = '';
    var t = String(text).toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0');
    for (var i = 0; i < t.length && out.length < 8; i++) if (ALPHABET.indexOf(t[i]) >= 0) out += t[i];
    return out;
  }
  function format(chars) {
    return chars.length > 4 ? chars.slice(0, 4) + '-' + chars.slice(4) : chars;
  }

  var JOIN_MESSAGES = {
    not_found: 'No party has that code. Check it with your DM.',
    rate: 'Too many tries. Wait a bit and try again.',
    full: 'This party has no free seats. Ask your DM.',
  };

  // POST /api/join {code}: resolves to {partyId} or {message}
  function joinByCode(chars) {
    return call('/api/join', 'POST', { code: format(chars) }).then(function (out) {
      if (out.status === 200 && ID.test(String(out.body.partyId))) return { partyId: out.body.partyId };
      var code = out.status === 429 ? 'rate' : out.status === 404 ? 'not_found' : out.body.error;
      return { message: JOIN_MESSAGES[code] || "Couldn't join right now. Try again." };
    });
  }

  return {
    ID: ID,
    $: $,
    esc: esc,
    call: call,
    loadMe: loadMe,
    clean: clean,
    format: format,
    joinByCode: joinByCode,
    html: DCCDom.html,
  };
})();
