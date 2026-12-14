/* The table's front page (spec U2, ZA3-AC2, ZA3-AC3): Continue (the game this browser opened last), the tour, Play a
   character, and Run a game for a GM or anyone who runs a game.
   Needs /table/common.js. The tour and Play links are always there; Run and Continue appear once GET /api/me has
   answered. Continue reads localStorage "dccParty.last" ({"id":"<64 hex>","as":"gm"|"play"}, written by the DM board
   and the party page) and shows only when that id is one of the caller's games (and, for "gm", one they run). */
/* global DCCTable, document, window */
(function () {
  'use strict';
  var T = DCCTable;

  // The last game this browser opened, or null when the key is missing, unreadable or malformed
  function last() {
    var raw = null;
    try {
      raw = window.localStorage.getItem('dccParty.last');
    } catch (e) {
      return null;
    }
    if (typeof raw !== 'string') return null;
    var v = null;
    try {
      v = JSON.parse(raw);
    } catch (e) {
      return null;
    }
    if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !T.ID.test(v.id)) return null;
    if (v.as !== 'gm' && v.as !== 'play') return null;
    return { id: v.id, as: v.as };
  }

  function showContinue(me) {
    var l = last();
    if (!l) return;
    var p = (me.parties || []).filter(function (x) {
      return x && x.id === l.id && T.ID.test(String(x.id));
    })[0];
    if (!p) return;
    if (l.as === 'gm' && p.role !== 'gm') return;
    // The address is built from the checked 64-hex id only (no open redirect); the name goes in as text.
    var href = l.as === 'gm' ? '/b/' + p.id : '/p/' + p.id + '?crawler=mine';
    // The card is made only when it applies (absent otherwise), from elements and text: no markup.
    var card = document.createElement('section');
    card.className = 'card cont';
    card.setAttribute('data-testid', 'front-continue');
    card.setAttribute('aria-labelledby', 'f-cont-h');
    var h = document.createElement('h2');
    h.id = 'f-cont-h';
    h.textContent = 'Continue';
    var what = document.createElement('p');
    what.className = 'mut';
    what.textContent = l.as === 'gm' ? 'The DM board of the game you ran last.' : 'The game you played last.';
    var a = document.createElement('a');
    a.className = 'go';
    a.setAttribute('href', href);
    a.textContent = String(p.name || 'Your game');
    card.appendChild(h);
    card.appendChild(what);
    card.appendChild(a);
    var tiles = document.querySelector('.tiles.front');
    tiles.insertBefore(card, tiles.firstChild);
  }

  T.loadMe()
    .then(function (me) {
      var runs =
        me.gm === true ||
        (me.parties || []).some(function (p) {
          return p && p.role === 'gm';
        });
      document.getElementById('f-run').hidden = !runs;
      showContinue(me);
    })
    .catch(function () {
      document.getElementById('who').hidden = true;
      T.html(T.$('front-err'), 'Your games could not be loaded. Reload the page to try again.');
    });
})();
