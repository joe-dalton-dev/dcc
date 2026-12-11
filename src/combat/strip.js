'use strict';
/* global DCCCombat, document, module */
/* The player's mob strip (spec M3-AC5): DCCMobStrip.mount(container, ctx) -> unmount(), the same ctx as the board.
   Shown whenever a fight runs: each mob's letter, name, size and health band (as text and colour; a down mob struck
   through), its debuff names (M4), and the actions declared against the viewer's own crawler ("B: Breath · Evade vs 14 · Acid · cone").
   It reads getState().fight as given: the player's redacted DCCCombat.playerView (party mode) or, for a whole fight,
   it makes that view itself, so no slots, DR or Evade of a mob ever reach the page.
   Markup only through ctx.dom.html with every typed value escaped. */
var DCCMobStrip = (function () {
  var BANDS = { full: 'Unhurt', high: 'Over half', low: 'Half or less', down: 'Down' };

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function tid(id) {
    return 'data-testid="' + id + '"';
  }
  function declText(d) {
    var parts = [d.name || 'Other'];
    if (d.hit !== null && d.hit !== undefined) parts.push('Evade vs ' + d.hit);
    if (d.type) parts.push(d.type);
    if (d.shape && d.shape !== 'single') parts.push(d.shape);
    return parts.join(' · ');
  }
  // Each mob's debuff names only (spec M4-AC3): never stacks or rounds
  function debuffsHtml(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return (
      ' <span class="cb-sdebuffs">' +
      list
        .map(function (n) {
          return '<span class="cb-chip cb-debuff" ' + tid('strip-debuff') + '>' + esc(n) + '</span>';
        })
        .join(' ') +
      '</span>'
    );
  }
  /** The view a player may see, whichever shape the state holds. */
  function viewOf(fight) {
    if (!fight || typeof fight !== 'object' || !Array.isArray(fight.mobs)) return null;
    var whole = fight.mobs.some(function (m) {
      return m && m.slots !== undefined;
    });
    return whole ? DCCCombat.playerView(fight) : fight;
  }

  function mount(container, ctx) {
    var live = true;
    var root = document.createElement('div');
    root.className = 'cb-stripwrap';
    container.appendChild(root);

    function render() {
      if (!live) return;
      var st = ctx.getState() || {};
      var v = viewOf(st.fight);
      if (!v) {
        ctx.dom.html(root, '');
        return;
      }
      var me = st.you && st.you.crawlerId ? st.you.crawlerId : null;
      var step = DCCCombat.STEPS[v.step - 1];
      var mine = [];
      var h =
        '<section class="cb-strip" ' +
        tid('mob-strip') +
        ' aria-labelledby="cb-strip-h"><h2 id="cb-strip-h">Mobs · Round ' +
        esc(v.round) +
        (step ? ' · ' + esc(step.name) : '') +
        '</h2><ul class="cb-strip-list">';
      v.mobs.forEach(function (m) {
        var band = Object.prototype.hasOwnProperty.call(BANDS, m.band) ? m.band : 'full';
        h +=
          '<li class="cb-smob b-' +
          band +
          '" ' +
          tid('strip-mob') +
          ' data-letter="' +
          esc(m.letter) +
          '" data-band="' +
          band +
          '"><b class="cb-letter">' +
          esc(m.letter) +
          '</b> ' +
          (band === 'down' ? '<s>' : '') +
          '<span class="cb-sname">' +
          esc(m.name) +
          '</span>' +
          (band === 'down' ? '</s>' : '') +
          ' <span class="cb-ssize">' +
          esc(m.sizeName) +
          '</span> <span class="cb-band">' +
          BANDS[band] +
          '</span>' +
          debuffsHtml(m.debuffs) +
          '</li>';
        (m.declared || []).forEach(function (d) {
          if (me && (d.targets || []).indexOf(me) >= 0) mine.push(m.letter + ': ' + declText(d));
        });
      });
      h += '</ul>';
      if (mine.length) {
        h +=
          '<ul class="cb-strip-decl" aria-label="Coming at you">' +
          mine
            .map(function (t) {
              return '<li ' + tid('strip-declared') + '>' + esc(t) + '</li>';
            })
            .join('') +
          '</ul>';
      }
      ctx.dom.html(root, h + '</section>');
    }
    var unsub = ctx.subscribe(render);
    render();
    return function unmount() {
      if (!live) return;
      live = false;
      if (typeof unsub === 'function') unsub();
      if (root.parentNode) root.parentNode.removeChild(root);
    };
  }

  return { mount: mount, viewOf: viewOf };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCMobStrip;
