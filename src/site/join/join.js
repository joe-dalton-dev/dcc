/* The Join screen (spec J2-AC2), on both sites: one field for the short party code. It formats the code as it is
   typed (XXXX-XXXX: upper case, I and L read as 1 and O as 0, anything else dropped), sends it to POST /api/join and,
   on success, goes to the party at /p/<id>, where the existing join screen lets the player claim a crawler. The
   server normalises and checks the code again. A classic script loaded after /js/dom.js; it makes no markup (text
   only), and keeps nothing in storage. On the table (GET /api/me answers) it adds the Log out link. */
/* global DCCLogout, document, fetch, location */
(function () {
  'use strict';

  var ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  var ID = /^[0-9a-f]{64}$/;
  var MESSAGES = {
    not_found: 'No party has that code. Check it with your DM.',
    rate: 'Too many tries. Wait a bit and try again.',
    busy: 'The live parties are busy today. Come back after midnight UTC.',
    full: 'This party has no free seats. Ask your DM.',
  };

  var input = document.getElementById('join-code');
  var go = document.getElementById('join-go');
  var msg = document.getElementById('join-msg');

  /** The code's characters so far (at most 8), from whatever was typed or pasted. */
  function clean(text) {
    var out = '';
    var t = String(text).toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0');
    for (var i = 0; i < t.length && out.length < 8; i++) if (ALPHABET.indexOf(t[i]) >= 0) out += t[i];
    return out;
  }
  function format(chars) {
    return chars.length > 4 ? chars.slice(0, 4) + '-' + chars.slice(4) : chars;
  }

  function say(text, bad) {
    msg.textContent = text;
    msg.className = bad ? 'err' : 'mut';
  }

  input.addEventListener('input', function () {
    var shown = format(clean(input.value));
    if (input.value !== shown) input.value = shown;
    if (msg.className === 'err') say('');
  });

  function join() {
    var chars = clean(input.value);
    input.value = format(chars);
    if (chars.length !== 8) {
      say('A party code has 8 letters and numbers, like XXXX-XXXX.', true);
      input.focus();
      return;
    }
    go.disabled = true;
    say('Joining…');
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
          say('Joined. Opening the party…');
          location.assign('/p/' + out.body.partyId);
          return;
        }
        var code = out.status === 429 ? 'rate' : out.status === 404 ? 'not_found' : out.body.error;
        say(MESSAGES[code] || "Couldn't join right now. Try again.", true);
        go.disabled = false;
      })
      .catch(function () {
        say("The party server can't be reached right now. Check the connection and try again.", true);
        go.disabled = false;
      });
  }

  document.getElementById('join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    join();
  });

  // The table's Log out link (spec O1): only once GET /api/me has answered with a signed-in email
  fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .then(function (me) {
      if (me && typeof me.email === 'string') {
        DCCLogout.known(true);
        DCCLogout.place(document.querySelector('header.top'));
      }
    })
    .catch(function () {});
})();
