/* The table home (spec H1-AC6): the signed-in email's parties from GET /api/me, and "New party" for a GM only.
   A classic script loaded after /js/dom.js. Markup reaches the page only through DCCDom.html, and every value from
   the server is escaped first, so a party name holding markup shows as text. The only thing kept in storage is the new party's invite link (spec V3-AC3). */
/* global DCCDom, document, fetch, location, localStorage */
(function () {
  'use strict';

  var $ = function (id) {
    return document.getElementById(id);
  };

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var ID = /^[0-9a-f]{64}$/;
  var ROLE = { gm: 'GM', player: 'Player' };

  function say(text, bad) {
    var el = $('msg');
    el.textContent = text;
    el.className = bad ? 'err' : 'mut';
  }

  function renderParties(parties) {
    var list = (parties || []).filter(function (p) {
      return p && ID.test(p.id);
    });
    if (!list.length) {
      DCCDom.html(
        $('parties'),
        '<p class="mut" data-testid="table-empty">No parties yet. Ask your GM to add you, or open an invite link.</p>',
      );
      return;
    }
    var rows = list.map(function (p) {
      var role = ROLE[p.role] || 'Player';
      // The GM opens the board; a player opens the party in the tracker.
      var href = (p.role === 'gm' ? '/b/' : '/p/') + p.id;
      return (
        '<li class="party" data-testid="table-party" data-party="' +
        esc(p.id) +
        '"><a href="' +
        esc(href) +
        '">' +
        esc(p.name || 'Party') +
        '</a><span class="role">' +
        esc(role) +
        '</span></li>'
      );
    });
    DCCDom.html($('parties'), '<ul class="parties">' + rows.join('') + '</ul>');
  }

  function load() {
    return fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('status');
        return res.json();
      })
      .then(function (me) {
        $('who').textContent = 'Signed in as ' + String(me.email || '');
        renderParties(me.parties);
        // "New party" exists only for an email on the GM list (the server checks again on POST).
        if (me.gm === true) {
          DCCDom.html(
            $('gm'),
            '<button type="button" class="go" id="new-party" data-testid="table-new-party">New party</button>',
          );
          $('new-party').addEventListener('click', newParty);
        }
      })
      .catch(function () {
        DCCDom.html($('parties'), '<p class="err">Your parties could not be loaded. Reload the page to try again.</p>');
      });
  }

  var MESSAGES = {
    forbidden: 'Only a GM can start a party.',
    limit: 'You already have 20 parties. Delete one to start another.',
    not_ready: 'Starting a party on the table arrives in the next release.',
  };

  function newParty() {
    var button = $('new-party');
    button.disabled = true;
    say('Starting a party…');
    fetch('/api/parties', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}',
    })
      .then(function (res) {
        return res.json().then(
          function (body) {
            return { status: res.status, body: body || {} };
          },
          function () {
            return { status: res.status, body: {} };
          },
        );
      })
      .then(function (out) {
        if (out.status === 201 && ID.test(String(out.body.partyId))) {
          // Keep the invite link on this device so the board shows it at once (spec V3-AC3); the GM link is never kept.
          // The link goes to storage only, never into the address of the next page.
          if (/^[A-Za-z0-9_-]{1,128}$/.test(String(out.body.inviteSecret))) {
            try {
              // codeql[js/clear-text-storage-of-sensitive-data]
              localStorage.setItem(
                'dccParty.v1.invite.' + out.body.partyId,
                location.origin + '/p/' + out.body.partyId + '#join=' + out.body.inviteSecret,
              );
            } catch (e) {}
          }
          location.assign('/b/' + out.body.partyId);
          return;
        }
        say(MESSAGES[out.body.error] || 'The party could not be started. Try again.', true);
        button.disabled = false;
      })
      .catch(function () {
        say('The party could not be started. Try again.', true);
        button.disabled = false;
      });
  }

  load();
})();
