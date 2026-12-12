/* The table home (spec H1-AC6, T1, S1): the signed-in email's games from GET /api/me in two sections, "Games you run"
   (the DM board, plus "New party" for a GM only) and "Games you play in" (the play screen, plus a join-by-code form
   with the Join screen's rules, spec J2-AC2).
   A classic script loaded after /js/dom.js. Markup reaches the page only through DCCDom.html, and every value from
   the server is escaped first, so a party name holding markup shows as text. Nothing is kept in storage. */
/* global DCCDom, DCCLogout, document, fetch, location */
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
  var ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  function say(text, bad) {
    var el = $('msg');
    el.textContent = text;
    el.className = bad ? 'err' : 'mut';
  }

  function row(p) {
    var gm = p.role === 'gm';
    var id = esc(p.id);
    // The GM opens the board (and can look at the play screen); a player opens the play screen on their own crawler (T2).
    var open = gm
      ? '<a class="go" data-testid="table-party-open" href="/b/' +
        id +
        '">Open the DM board</a>' +
        '<a class="alt-link" data-testid="table-party-play" href="/p/' +
        id +
        '">Player screen</a>'
      : '<a class="go" data-testid="table-party-open" href="/p/' + id + '?crawler=mine">Play</a>';
    return (
      '<li class="party" data-testid="table-party" data-party="' +
      id +
      '" data-role="' +
      (gm ? 'gm' : 'player') +
      '"><p class="name">' +
      esc(p.name || 'Party') +
      '</p><p class="acts">' +
      open +
      '</p></li>'
    );
  }

  // Spec S1: games the caller runs go in the DM section (shown to a GM, or to anyone who runs a game), the rest in
  // the player section, which is always shown and holds the join form.
  function renderParties(parties, isGm) {
    var list = (parties || []).filter(function (p) {
      return p && ID.test(p.id);
    });
    var runs = list.filter(function (p) {
      return p.role === 'gm';
    });
    var plays = list.filter(function (p) {
      return p.role !== 'gm';
    });
    var dm = document.querySelector('[data-testid=table-dm]');
    dm.hidden = !(isGm || runs.length);
    DCCDom.html(
      $('dm-parties'),
      runs.length
        ? '<ul class="parties">' + runs.map(row).join('') + '</ul>'
        : '<p class="mut" data-testid="table-dm-empty">You don\u2019t run any games yet.' +
            (isGm ? ' Start one with New party.' : '') +
            '</p>',
    );
    DCCDom.html(
      $('play-parties'),
      plays.length
        ? '<ul class="parties">' + plays.map(row).join('') + '</ul>'
        : '<p class="mut" data-testid="table-empty">No games yet. Type a party code below to join one, or ask your DM to add you.</p>',
    );
  }

  function load() {
    return fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('status');
        return res.json();
      })
      .then(function (me) {
        $('who').textContent = 'Signed in as ' + String(me.email || '');
        DCCLogout.known(true);
        DCCLogout.place(document.querySelector('header.top'));
        renderParties(me.parties, me.gm === true);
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
        DCCDom.html(
          $('play-parties'),
          '<p class="err">Your games could not be loaded. Reload the page to try again.</p>',
        );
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

  // Join by code (spec J2-AC2's rules): formatted as typed, checked again by the server, then the play screen.
  var JOIN_MESSAGES = {
    not_found: 'No party has that code. Check it with your DM.',
    rate: 'Too many tries. Wait a bit and try again.',
    full: 'This party has no free seats. Ask your DM.',
  };

  function clean(text) {
    var out = '';
    var t = String(text).toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0');
    for (var i = 0; i < t.length && out.length < 8; i++) if (ALPHABET.indexOf(t[i]) >= 0) out += t[i];
    return out;
  }
  function format(chars) {
    return chars.length > 4 ? chars.slice(0, 4) + '-' + chars.slice(4) : chars;
  }
  function joinSay(text, bad) {
    var el = $('join-msg');
    el.textContent = text;
    el.className = bad ? 'err' : 'mut';
  }

  function join() {
    var input = $('join-code');
    var go = $('join-go');
    var chars = clean(input.value);
    input.value = format(chars);
    if (chars.length !== 8) {
      joinSay('A party code has 8 letters and numbers, like XXXX-XXXX.', true);
      input.focus();
      return;
    }
    go.disabled = true;
    joinSay('Joining…');
    fetch('/api/join', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code: format(chars) }),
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
        if (out.status === 200 && ID.test(String(out.body.partyId))) {
          joinSay('Joined. Opening the game…');
          location.assign('/p/' + out.body.partyId);
          return;
        }
        var code = out.status === 429 ? 'rate' : out.status === 404 ? 'not_found' : out.body.error;
        joinSay(JOIN_MESSAGES[code] || "Couldn't join right now. Try again.", true);
        go.disabled = false;
      })
      .catch(function () {
        joinSay("The party server can't be reached right now. Check the connection and try again.", true);
        go.disabled = false;
      });
  }

  $('join-code').addEventListener('input', function () {
    var input = $('join-code');
    var shown = format(clean(input.value));
    if (input.value !== shown) input.value = shown;
    if ($('join-msg').className === 'err') joinSay('');
  });
  $('join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    join();
  });

  load();
})();
