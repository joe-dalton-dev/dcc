/* The table's play page (spec U5, S1, T1, T2, U4-AC3): your characters on top (placed ones with Play, Edit and Level up;
   unplaced ones with Edit, Delete and "Use in a game", in a game you play in or one you run, U8), then the games you
   play in and the join form.
   Needs /table/common.js. Each section loads on its own, so one failing leaves the other working. */
/* global DCCTable, DCCConfirm, document, location */
(function () {
  'use strict';
  var T = DCCTable;
  var $ = T.$;
  var esc = T.esc;
  var SAFE = /^[A-Za-z0-9_-]{1,64}$/;

  var games = {}; // partyId -> name, from /api/me and `open`
  var myParties = null; // /api/me parties, drawn once the characters are in
  var chars = null; // the last /api/characters answer

  // ---- the games you play in (S1, T1)
  function partyRow(p) {
    var id = esc(p.id);
    return (
      '<li class="party" data-testid="table-party" data-party="' +
      id +
      '" data-role="player"><p class="name">' +
      esc(p.name || 'Party') +
      '</p><p class="acts"><a class="go" data-testid="table-party-open" href="/p/' +
      id +
      '?crawler=mine">Play</a></p></li>'
    );
  }

  // U5-AC4: only the games joined with no character of yours: a game that holds one of your characters (`placed`)
  // is left out; when the characters could not be loaded, every game.
  function renderParties(parties, heldIds) {
    var plays = (parties || []).filter(function (p) {
      return p && T.ID.test(p.id) && p.role !== 'gm' && !(heldIds && heldIds[p.id]);
    });
    T.html(
      $('play-parties'),
      plays.length
        ? '<ul class="parties">' + plays.map(partyRow).join('') + '</ul>'
        : '<p class="mut" data-testid="table-empty">No games yet. Type a party code below to join one, or ask your DM to add you.</p>',
    );
  }

  // ---- the characters (U5)
  // U8-AC6: each refusal of `placing` has its own line
  var PLACE_REFUSED = {
    has_crawler: 'You already have a character in that game.',
    placing: 'This character is already joining another game. Cancel that first.',
  };
  function placeRefusal(out) {
    if (out.status === 404) return "That game wasn't found, or you're not in it.";
    var code = out.status === 409 && out.body ? out.body.error : '';
    return Object.prototype.hasOwnProperty.call(PLACE_REFUSED, code)
      ? PLACE_REFUSED[code]
      : "The character couldn't be placed. Try again.";
  }

  function sheetHref(c) {
    return '/p/' + esc(c.partyId) + '?crawler=mine';
  }

  function placedRow(c) {
    var href = sheetHref(c);
    var spend = Number(c.unspent) > 0;
    return (
      '<li class="char" data-testid="char-row" data-kind="placed" data-id="' +
      esc(c.crawlerId) +
      '"><p class="name">' +
      esc(c.name || 'Crawler') +
      '</p><p class="meta">Level ' +
      esc(Number(c.level) || 1) +
      ' · in ' +
      esc(c.party || 'a game') +
      (spend ? ' · ' + esc(Number(c.unspent)) + ' to spend' : '') +
      '</p><p class="acts"><a class="go" data-testid="char-play" href="' +
      href +
      '">Play</a><a class="go alt" data-testid="char-edit" href="' +
      href +
      '&amp;tab=sheet">Edit</a>' +
      (spend ? '<a class="go" data-testid="char-levelup" href="' + href + '&amp;tab=sheet">Level up</a>' : '') +
      // Spec Z2-AC3: Delete opens the character's Sheet with the delete pop-up
      '<a class="go alt" data-testid="char-delete" href="' +
      href +
      '&amp;tab=sheet&amp;delete=1">Delete</a>' +
      '</p></li>'
    );
  }

  function unplacedRow(c) {
    var id = esc(c.id);
    var placing = typeof c.placing === 'string' && T.ID.test(c.placing) ? c.placing : '';
    // Spec Z3-AC5: a character back from a deleted game (a DCT1. code) can't be changed in the builder: no Edit
    var played = c.played === true;
    var edit = played ? '' : '<a class="go alt" data-testid="char-edit" href="/builder/?character=' + id + '">Edit</a>';
    var del = '<button type="button" class="go alt" data-testid="char-delete">Delete</button>';
    var body;
    if (placing) {
      body =
        '<p class="meta">Joining ' +
        esc(games[placing] || 'a game') +
        '</p><p class="acts"><a class="go" data-testid="char-finish" href="/p/' +
        esc(placing) +
        '?crawler=mine&amp;character=' +
        id +
        '">Finish joining</a>' +
        edit +
        '<button type="button" class="go alt" data-testid="char-cancel">Cancel joining</button>' +
        del +
        '</p>';
    } else {
      body =
        '<p class="meta">' +
        (played ? 'Not in a game yet · has played before' : 'Not in a game yet') +
        '</p><p class="acts"><button type="button" class="go" data-testid="char-use">Use in a game</button>' +
        edit +
        del +
        '</p><div class="use-slot"></div>';
    }
    return (
      '<li class="char" data-testid="char-row" data-kind="unplaced" data-id="' +
      id +
      '"><p class="name">' +
      esc(c.name || 'Crawler') +
      '</p>' +
      body +
      '</li>'
    );
  }

  function renderChars() {
    var placed = (chars.placed || []).filter(function (c) {
      return c && T.ID.test(String(c.partyId)) && SAFE.test(String(c.crawlerId));
    });
    var unplaced = (chars.unplaced || []).filter(function (c) {
      return c && SAFE.test(String(c.id));
    });
    var host = $('chars');
    if (!placed.length && !unplaced.length) {
      T.html(host, '<p class="mut" data-testid="char-empty">No characters yet. Make one in the builder.</p>');
      return;
    }
    T.html(
      host,
      '<ul class="chars-list" data-testid="char-list">' +
        placed.map(placedRow).join('') +
        unplaced.map(unplacedRow).join('') +
        '</ul>',
    );
  }

  function findChar(id) {
    return (chars.unplaced || []).filter(function (c) {
      return c.id === id;
    })[0];
  }

  // "Use in a game" form (U4-AC3): a typed code is joined first, then the character is placed, then the party opens.
  function openUse(li) {
    var slot = li.querySelector('.use-slot');
    if (slot.firstChild) {
      T.html(slot, '');
      return;
    }
    var options = '<option value="">Choose a game</option>';
    (chars.open || []).forEach(function (o) {
      if (o && T.ID.test(String(o.partyId))) {
        options += '<option value="' + esc(o.partyId) + '">' + esc(o.party || 'Party') + '</option>';
      }
    });
    T.html(
      slot,
      '<form class="use-form" data-testid="char-use-form" novalidate>' +
        '<label class="lbl" for="use-party">Game</label>' +
        '<select id="use-party" class="sel" data-testid="char-use-party">' +
        options +
        '</select>' +
        '<label class="lbl" for="use-code">Or a party code</label>' +
        '<input id="use-code" class="code-in" data-testid="char-use-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="20" placeholder="XXXX-XXXX" />' +
        '<button type="submit" class="go" data-testid="char-use-go">Use here</button>' +
        '<p class="mut" data-testid="char-use-msg" role="status" aria-live="polite"></p></form>',
    );
    var form = slot.querySelector('form');
    var code = form.querySelector('input');
    var sel = form.querySelector('select');
    var go = form.querySelector('button');
    var msg = form.querySelector('[data-testid=char-use-msg]');
    // The ids that reach the address come from the server's own answer, looked up by the row's key (never DOM text).
    var key = li.getAttribute('data-id');
    var mine = (chars.unplaced || []).filter(function (c) {
      return c && c.id === key;
    })[0];
    var id = mine ? String(mine.id) : '';
    function openParty(value) {
      var hit = (chars.open || []).filter(function (o) {
        return o && o.partyId === value;
      })[0];
      return hit ? String(hit.partyId) : '';
    }
    function say(text, bad) {
      msg.textContent = text;
      msg.className = bad ? 'err' : 'mut';
    }
    code.addEventListener('input', function () {
      var shown = T.format(T.clean(code.value));
      if (code.value !== shown) code.value = shown;
    });
    function place(partyId) {
      // Only a 64-hex party id and a character id of our own shape ever reach the address (no open redirect).
      if (!T.ID.test(String(partyId)) || !SAFE.test(String(id))) {
        say("The character couldn't be placed. Try again.", true);
        go.disabled = false;
        return Promise.resolve();
      }
      return T.call('/api/characters/' + encodeURIComponent(id) + '/placing', 'POST', { partyId: partyId }).then(
        function (out) {
          if (out.status !== 200) {
            say(placeRefusal(out), true);
            go.disabled = false;
            return;
          }
          say('Opening the game…');
          // Literal checks on the two values themselves, right before they reach the address (no open redirect).
          if (typeof partyId !== 'string' || !/^[0-9a-f]{64}$/.test(partyId)) return;
          if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
          location.assign('/p/' + partyId + '?crawler=mine&character=' + id);
        },
      );
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var typed = T.clean(code.value);
      code.value = T.format(typed);
      if (!typed && !sel.value) {
        say('Choose a game, or type a party code of 8 letters and numbers.', true);
        return;
      }
      if (typed && typed.length !== 8) {
        say('A party code has 8 letters and numbers, like XXXX-XXXX.', true);
        code.focus();
        return;
      }
      go.disabled = true;
      say('Working…');
      var step = typed
        ? T.joinByCode(typed).then(function (r) {
            if (r.message) {
              say(r.message, true);
              go.disabled = false;
              return null;
            }
            return place(r.partyId);
          })
        : place(openParty(sel.value));
      step.catch(function () {
        say("The party server can't be reached right now. Try again.", true);
        go.disabled = false;
      });
    });
    sel.focus();
  }

  function rowMsg(li, text) {
    var m = li.querySelector('.del-msg');
    if (!m) {
      m = document.createElement('p');
      m.className = 'err del-msg';
      m.setAttribute('role', 'status');
      li.appendChild(m);
    }
    m.textContent = text;
  }

  // Spec Z2-AC2: the approve pop-up (never window.confirm); the Delete button is disabled while the request is out
  function deleteChar(li, button) {
    var id = li.getAttribute('data-id');
    var c = findChar(id);
    if (!c || button.disabled) return;
    var name = c.name ? String(c.name) : 'this character';
    var lines = ['This character is deleted for good. This cannot be undone.'];
    if (typeof c.placing === 'string' && T.ID.test(c.placing))
      lines.push('It is also no longer joining ' + (games[c.placing] || 'that game') + '.');
    DCCConfirm.ask({
      title: 'Delete ' + name + '?',
      lines: lines,
    }).then(function (ok) {
      if (!ok) return;
      button.disabled = true;
      button.textContent = 'Deleting…';
      T.call('/api/characters/' + encodeURIComponent(id), 'DELETE')
        .then(function (out) {
          if (out.status !== 204 && out.status !== 200 && out.status !== 404) throw new Error('status');
          chars.unplaced = chars.unplaced.filter(function (x) {
            return x.id !== id;
          });
          renderChars();
        })
        .catch(function () {
          button.disabled = false;
          button.textContent = 'Delete';
          rowMsg(li, "The character couldn't be deleted. Nothing changed. Try again.");
        });
    });
  }

  function cancelJoin(li) {
    var id = li.getAttribute('data-id');
    T.call('/api/characters/' + encodeURIComponent(id) + '/placing', 'DELETE')
      .then(function (out) {
        if (out.status !== 204 && out.status !== 200) throw new Error('status');
        var c = findChar(id);
        if (c) delete c.placing;
        renderChars();
      })
      .catch(function () {
        rowMsg(li, "Joining couldn't be cancelled. Try again.");
      });
  }

  $('chars').addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('button[data-testid]') : null;
    if (!el) return;
    var li = el.closest('li[data-testid=char-row]');
    if (!li) return;
    if (el.getAttribute('data-testid') === 'char-use') openUse(li);
    else if (el.getAttribute('data-testid') === 'char-delete') deleteChar(li, el);
    else if (el.getAttribute('data-testid') === 'char-cancel') cancelJoin(li);
  });

  // ---- the join form (T1-AC5)
  function joinSay(text, bad) {
    var el = $('join-msg');
    el.textContent = text;
    el.className = bad ? 'err' : 'mut';
  }

  function join() {
    var input = $('join-code');
    var go = $('join-go');
    var typed = T.clean(input.value);
    input.value = T.format(typed);
    if (typed.length !== 8) {
      joinSay('A party code has 8 letters and numbers, like XXXX-XXXX.', true);
      input.focus();
      return;
    }
    go.disabled = true;
    joinSay('Joining…');
    T.joinByCode(typed)
      .then(function (r) {
        if (r.partyId) {
          joinSay('Joined. Opening the game…');
          location.assign('/p/' + r.partyId);
          return;
        }
        joinSay(r.message, true);
        go.disabled = false;
      })
      .catch(function () {
        joinSay("The party server can't be reached right now. Check the connection and try again.", true);
        go.disabled = false;
      });
  }

  $('join-code').addEventListener('input', function () {
    var input = $('join-code');
    var shown = T.format(T.clean(input.value));
    if (input.value !== shown) input.value = shown;
    if ($('join-msg').className === 'err') joinSay('');
  });
  $('join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    join();
  });

  // ---- loading
  var meDone = T.loadMe()
    .then(function (me) {
      (me.parties || []).forEach(function (p) {
        if (p && T.ID.test(p.id)) games[p.id] = p.name;
      });
      myParties = me.parties || [];
    })
    .catch(function () {
      $('who').hidden = true;
      T.html($('play-parties'), '<p class="err">Your games could not be loaded. Reload the page to try again.</p>');
    });

  var charsDone = T.call('/api/characters', 'GET')
    .then(function (out) {
      if (out.status !== 200) throw new Error('status');
      chars = out.body;
      chars.unplaced = chars.unplaced || [];
      chars.placed = chars.placed || [];
      chars.open = chars.open || [];
      return chars;
    })
    .catch(function () {
      T.html($('chars'), '<p class="err">Your characters could not be loaded. Reload the page to try again.</p>');
      return null;
    });

  // the names of games being joined come from /api/me or `open`, so draw the characters once both are in
  Promise.all([meDone, charsDone]).then(function (r) {
    if (myParties) {
      var heldIds = null;
      if (r[1]) {
        heldIds = {};
        (r[1].placed || []).forEach(function (c) {
          if (c && c.partyId) heldIds[c.partyId] = true;
        });
      }
      renderParties(myParties, heldIds);
    }
    if (!r[1]) return;
    r[1].open.forEach(function (o) {
      if (o && T.ID.test(String(o.partyId)) && !games[o.partyId]) games[o.partyId] = o.party;
    });
    renderChars();
  });
})();
