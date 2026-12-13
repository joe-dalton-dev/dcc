/* The table's front page (spec U2): the tour, Play a character, and Run a game for a GM or anyone who runs a game.
   Needs /table/common.js. The tour and Play links are always there; Run appears once GET /api/me has answered. */
/* global DCCTable, document */
(function () {
  'use strict';
  var T = DCCTable;
  T.loadMe()
    .then(function (me) {
      var runs =
        me.gm === true ||
        (me.parties || []).some(function (p) {
          return p && p.role === 'gm';
        });
      document.getElementById('f-run').hidden = !runs;
    })
    .catch(function () {
      document.getElementById('who').hidden = true;
      T.html(T.$('front-err'), 'Your games could not be loaded. Reload the page to try again.');
    });
})();
