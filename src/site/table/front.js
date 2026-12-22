/* The table's front page (spec ZF8, U2): "Pick up where you left off" (the game the caller runs and their crawler),
   then plain rows to everything else. Someone with no game and no crawler gets the tour card instead.
   Needs /table/common.js. The "Your characters", "Join a game" and tour rows need no answer; the rest appear once
   GET /api/me (and, for the cards, GET /api/characters) have answered. localStorage "dccParty.last"
   ({"id":"<64 hex>","as":"gm"|"play"}, written by the DM board and the party page) only picks which game or crawler
   comes first: nothing depends on it. */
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

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // One black and gold card. `href` is built by the caller from a checked id; every name goes in as text.
  function card(testid, title, line, href, action) {
    var box = el('section', 'resume');
    box.setAttribute('data-testid', testid);
    box.setAttribute('aria-labelledby', testid + '-h');
    var h = el('h2', '', title);
    h.id = testid + '-h';
    var a = el('a', 'go', action);
    a.setAttribute('href', href);
    box.appendChild(h);
    box.appendChild(el('p', '', line));
    box.appendChild(a);
    return box;
  }

  // The entry of `list` this browser opened last (when `wanted`), else the first
  function preferred(list, key, wanted) {
    return (
      list.filter(function (x) {
        return !!wanted && x[key] === wanted;
      })[0] || list[0]
    );
  }

  // The game they run: the one opened last if they still run it, else the first
  function gameCard(runs, l) {
    var p = preferred(runs, 'id', l && l.id);
    if (!p) return null;
    var id = p.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return null;
    return card(
      'front-resume-game',
      String(p.name || 'Your game'),
      'You run this game.',
      '/b/' + id,
      'Open the DM board',
    );
  }

  // Their crawler: the one in the game played last, else the first placed; with none placed, a game they play in
  function crawlerCard(placed, plays, l) {
    var played = l && l.as === 'play' ? l.id : '';
    var c = preferred(placed, 'partyId', played);
    if (c) {
      var partyId = c.partyId;
      if (typeof partyId !== 'string' || !/^[0-9a-f]{64}$/.test(partyId)) return null;
      var name =
        String(c.name || '')
          .replace(/ \(sample\)$/, '')
          .trim() || 'Crawler';
      return card(
        'front-resume-crawler',
        name,
        'Level ' + (Number(c.level) || 1) + ' crawler in ' + String(c.party || 'a game') + '.',
        '/p/' + partyId + '?crawler=mine',
        'Play ' + name.split(/\s+/)[0],
      );
    }
    var p = preferred(plays, 'id', played);
    if (!p) return null;
    var id = p.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return null;
    var game = String(p.name || 'Your game');
    return card(
      'front-resume-crawler',
      game,
      'You play in this game.',
      '/p/' + id + '?crawler=mine',
      'Play in ' + game,
    );
  }

  function showContinue(cards) {
    var box = el('section', 'resume-all');
    box.setAttribute('data-testid', 'front-continue');
    box.setAttribute('aria-labelledby', 'front-h');
    var grid = el('div', 'resume-grid');
    cards.forEach(function (c) {
      grid.appendChild(c);
    });
    var h = T.$('front-h');
    var main = h.parentNode;
    main.insertBefore(box, h);
    h.textContent = 'Pick up where you left off';
    box.appendChild(h);
    box.appendChild(grid);
  }

  // No game and no crawler: the tour is the first card, and its row goes
  function showTour() {
    var row = T.$('l-tour');
    row.parentNode.removeChild(row);
    var box = el('section', 'card tour-card');
    box.setAttribute('aria-labelledby', 'f-tour-h');
    var h = el('h2', '', 'New here?');
    h.id = 'f-tour-h';
    var a = el('a', 'go', 'Take the tour');
    a.setAttribute('data-testid', 'front-tour');
    a.setAttribute('href', '/tour/');
    box.appendChild(h);
    box.appendChild(el('p', 'mut', 'A five-minute walk through making a character and playing a round.'));
    box.appendChild(a);
    var title = T.$('front-h');
    title.parentNode.insertBefore(box, title.nextSibling);
  }

  function offer(rowId, yes) {
    var row = T.$(rowId);
    if (yes) row.hidden = false;
    else row.parentNode.removeChild(row);
  }

  // The crawlers placed in games; null when they can't be read (the rest of the page still works)
  var characters = T.call('/api/characters', 'GET')
    .then(function (out) {
      if (out.status !== 200) return null;
      return (out.body.placed || []).filter(function (c) {
        return c && T.ID.test(String(c.partyId));
      });
    })
    .catch(function () {
      return null;
    });

  // A slow answer counts as none after 3 seconds: the cards don't wait for it
  var patience = new Promise(function (resolve) {
    window.setTimeout(resolve, 3000, null);
  });

  T.loadMe()
    .then(function (me) {
      var parties = (me.parties || []).filter(function (p) {
        return p && T.ID.test(String(p.id));
      });
      var runs = parties.filter(function (p) {
        return p.role === 'gm';
      });
      var plays = parties.filter(function (p) {
        return p.role !== 'gm';
      });
      offer('l-run', me.gm === true || runs.length > 0);
      offer('l-library', me.gm === true);
      return Promise.race([characters, patience]).then(function (placed) {
        var l = last();
        var cards = [gameCard(runs, l), crawlerCard(placed || [], plays, l)].filter(Boolean);
        if (cards.length) showContinue(cards);
        else showTour();
      });
    })
    .catch(function () {
      document.getElementById('who').hidden = true;
      T.html(T.$('front-err'), 'Your games could not be loaded. Reload the page to try again.');
    });
})();
