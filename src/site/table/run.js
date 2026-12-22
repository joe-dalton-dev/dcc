/* The table's run page (spec U3, H1-AC6, S1): the games the signed-in email runs, the DM board link of each, and "New
   game" for a DM only (ZA2-AC1). Needs /table/common.js. */
/* global DCCTable, DCCConfirm, location, document */
(function () {
  'use strict';
  var T = DCCTable;
  var $ = T.$;
  var esc = T.esc;

  function say(text, bad) {
    var el = $('msg');
    el.textContent = text;
    el.className = bad ? 'err' : 'mut';
  }

  function row(p) {
    var id = esc(p.id);
    return (
      '<li class="party" data-testid="table-party" data-party="' +
      id +
      '" data-role="gm"><p class="name">' +
      esc(p.name || 'Game') +
      '</p><p class="acts"><a class="go" data-testid="table-party-open" href="/b/' +
      id +
      '">Open the DM board</a><a class="alt-link" data-testid="table-party-play" href="/p/' +
      id +
      '">Character sheets</a><button type="button" class="alt-link del" data-testid="table-party-delete" data-delete="' +
      id +
      '">Delete</button></p></li>'
    );
  }

  // Spec Z3-AC2: each row's Delete, through the approve pop-up. On 204 or 404 the row leaves the list; anything else
  // shows in table-msg and keeps the row.
  function deleteParty(button) {
    var li = button.closest('[data-testid="table-party"]');
    var id = button.getAttribute('data-delete');
    if (!li || !T.ID.test(String(id)) || button.disabled) return;
    var nameEl = li.querySelector('.name');
    var name = nameEl ? nameEl.textContent : 'this game';
    DCCConfirm.ask({
      title: 'Delete ' + name + '?',
      lines: [
        'Everyone is signed out of this game and its board, fights and logs are deleted.',
        "Players' characters go back to their My characters list. Characters with no player are deleted.",
        'This cannot be undone.',
      ],
      approveTid: 'party-delete-confirm',
      cancelTid: 'party-delete-cancel',
    }).then(function (ok) {
      if (!ok) return;
      button.disabled = true;
      button.textContent = 'Deleting…';
      say('Deleting ' + name + '…');
      var back = function (text) {
        button.disabled = false;
        button.textContent = 'Delete';
        say(text, true);
      };
      T.call('/api/parties/' + id, 'DELETE')
        .then(function (out) {
          if (out.status === 204 || out.status === 404) {
            var list = li.parentNode;
            li.parentNode.removeChild(li);
            say(name + ' was deleted.');
            if (list && !list.children.length) {
              T.html($('dm-parties'), '<p class="mut" data-testid="table-dm-empty">You don’t run any games yet.</p>');
              // ZF9-AC1: with no games, New game is the gold button again
              var start = $('new-party');
              if (start) start.classList.remove('alt');
            }
            return;
          }
          back(
            out.status === 403
              ? 'Only the DM can delete that game.'
              : 'The game could not be deleted. Nothing changed. Try again.',
          );
        })
        .catch(function () {
          back('The game could not be deleted. Nothing changed. Try again.');
        });
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-testid="table-party-delete"]') : null;
    if (b) deleteParty(b);
  });

  var MESSAGES = {
    forbidden: 'Only a DM can start a game.',
    limit: 'You already have 20 games. Delete one to start another.',
    not_ready: 'Starting a game on the table arrives in the next release.',
  };

  function newParty() {
    var button = $('new-party');
    button.disabled = true;
    var name = $('new-party-name').value.trim();
    say('Starting a game…');
    T.call('/api/parties', 'POST', name ? { name: name } : {})
      .then(function (out) {
        if (out.status === 201 && T.ID.test(String(out.body.partyId))) {
          location.assign('/b/' + out.body.partyId);
          return;
        }
        say(MESSAGES[out.body.error] || 'The game could not be started. Try again.', true);
        button.disabled = false;
      })
      .catch(function () {
        say('The game could not be started. Try again.', true);
        button.disabled = false;
      });
  }

  T.loadMe()
    .then(function (me) {
      var runs = (me.parties || []).filter(function (p) {
        return p && T.ID.test(p.id) && p.role === 'gm';
      });
      var isGm = me.gm === true;
      T.html(
        $('dm-parties'),
        runs.length
          ? '<ul class="parties">' + runs.map(row).join('') + '</ul>'
          : '<p class="mut" data-testid="table-dm-empty">' +
              (isGm
                ? 'You don’t run any games yet. Start one with New game.'
                : "Only DMs on the table's list can start a game. Ask your DM to add you to theirs.") +
              '</p>',
      );
      $('signin-note').hidden = !isGm;
      $('tools-card').hidden = !isGm;
      if (isGm) {
        T.html(
          $('gm'),
          '<label for="new-party-name" class="lbl">Game name</label>' +
            '<input id="new-party-name" class="name-in" data-testid="table-new-party-name" type="text" ' +
            'autocomplete="off" maxlength="40" placeholder="e.g. Saturday crew" />' +
            '<button type="button" class="go' +
            // ZF9-AC1: a game's "Open the DM board" is the gold button; New game is only when there is none
            (runs.length ? ' alt' : '') +
            '" id="new-party" data-testid="table-new-party">New game</button>',
        );
        $('new-party').addEventListener('click', newParty);
        // U9-AC1: Enter in the name starts the party, as the button does
        $('new-party-name').addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && !$('new-party').disabled) {
            e.preventDefault();
            newParty();
          }
        });
      }
    })
    .catch(function () {
      $('who').hidden = true;
      T.html($('dm-parties'), '<p class="err">Your games could not be loaded. Reload the page to try again.</p>');
    });
})();
