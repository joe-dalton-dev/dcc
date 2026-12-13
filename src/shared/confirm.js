/* DCC Crawler Tools: the approve pop-up for every delete (spec Workstream Z, Z1).
   Plain script, no imports: defines the global DCCConfirm and also loads under Node (require), like src/shared/dom.js.
   DCCConfirm.ask({ title, lines, approve, cancel, approveTid, cancelTid }) opens a modal
   <dialog data-testid="confirm-dialog"> and resolves true on Approve, false on Cancel, Escape or a click on the
   backdrop (Z1-AC1). Focus goes to Cancel on opening and back to the button that opened it on closing; only one
   pop-up is open at a time, and a second ask while one is open resolves false at once (Z1-AC2).
   Every node is built with createElement and every string set with textContent (Z1-AC3), so it needs no Trusted
   Types policy and shows names with markup as text. The style is in /css/notice.css (class dcc-confirm, Z1-AC4). */
var DCCConfirm = (function () {
  'use strict';

  var current = null; // { dialog, finish } while a pop-up is open
  var seq = 0;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = String(text);
    return n;
  }

  // The element to give focus back to: the opener, or (when the page redrew it) the element now carrying its testid
  function refocus(opener, tid) {
    var target = opener;
    if ((!target || !target.isConnected) && tid) {
      var all = document.querySelectorAll('[data-testid]');
      for (var i = 0; i < all.length; i++) {
        if (all[i].getAttribute('data-testid') === tid) {
          target = all[i];
          break;
        }
      }
    }
    if (target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch (e) {}
    }
  }

  function ask(opts) {
    var o = opts || {};
    if (current || typeof document === 'undefined') return Promise.resolve(false);
    var opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    var openerTid = opener && opener.getAttribute ? opener.getAttribute('data-testid') : null;
    seq += 1;
    var titleId = 'dcc-confirm-title-' + seq;
    var bodyId = 'dcc-confirm-body-' + seq;

    var dialog = el('dialog', 'dcc-confirm');
    dialog.setAttribute('data-testid', 'confirm-dialog');
    dialog.setAttribute('aria-labelledby', titleId);
    dialog.setAttribute('aria-describedby', bodyId);
    var box = el('div', 'dcc-confirm-box');
    var title = el('h2', 'dcc-confirm-title', o.title || 'Are you sure?');
    title.id = titleId;
    title.setAttribute('data-testid', 'confirm-title');
    var body = el('div', 'dcc-confirm-body');
    body.id = bodyId;
    body.setAttribute('data-testid', 'confirm-body');
    (Array.isArray(o.lines) ? o.lines : o.lines ? [o.lines] : []).forEach(function (line) {
      if (line !== null && line !== undefined && line !== '') body.appendChild(el('p', '', line));
    });
    var row = el('div', 'dcc-confirm-row');
    var cancel = el('button', 'dcc-confirm-btn dcc-confirm-cancel', o.cancel || 'Cancel');
    cancel.type = 'button';
    cancel.setAttribute('data-testid', o.cancelTid || 'confirm-cancel');
    var approve = el('button', 'dcc-confirm-btn dcc-confirm-approve', o.approve || 'Approve');
    approve.type = 'button';
    approve.setAttribute('data-testid', o.approveTid || 'confirm-approve');
    row.appendChild(cancel);
    row.appendChild(approve);
    box.appendChild(title);
    box.appendChild(body);
    box.appendChild(row);
    dialog.appendChild(box);

    return new Promise(function (resolve) {
      var done = false;
      function finish(answer, ev) {
        if (ev) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        if (done) return;
        done = true;
        current = null;
        try {
          if (dialog.open) dialog.close();
        } catch (e) {}
        if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
        refocus(opener, openerTid);
        resolve(answer);
      }
      approve.addEventListener('click', function (ev) {
        finish(true, ev);
      });
      cancel.addEventListener('click', function (ev) {
        finish(false, ev);
      });
      // Escape: the dialog's own cancel event, and the key itself so page-wide Escape handlers never see it
      dialog.addEventListener('cancel', function (ev) {
        finish(false, ev);
      });
      dialog.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' || ev.key === 'Esc') finish(false, ev);
      });
      // A click on the backdrop lands on the dialog itself, outside its box
      dialog.addEventListener('click', function (ev) {
        if (ev.target === dialog) finish(false, ev);
        else ev.stopPropagation();
      });
      current = { dialog: dialog, finish: finish };
      document.body.appendChild(dialog);
      try {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      } catch (e) {
        dialog.setAttribute('open', '');
      }
      cancel.focus();
    });
  }

  /**
   * The lines of a party delete's pop-up (spec Z3-AC1, AC3), from its crawlers [{ name, claimed }]. On the table
   * (`table` true) claimed crawlers go back to their players' My characters and unclaimed ones are deleted.
   */
  function partyLines(list, table) {
    var all = Array.isArray(list) ? list : [];
    var names = function (claimed) {
      return all
        .filter(function (x) {
          return claimed === undefined || !!x.claimed === claimed;
        })
        .map(function (x) {
          return x.name;
        });
    };
    var lines = ['Everyone is signed out of this game and its board, fights and logs are deleted.'];
    if (table) {
      if (names(true).length)
        lines.push("These characters go back to their players' My characters: " + names(true).join(', ') + '.');
      if (names(false).length)
        lines.push('These characters have no player and are deleted: ' + names(false).join(', ') + '.');
    } else if (all.length) lines.push('Its crawlers are deleted: ' + names().join(', ') + '.');
    lines.push('This cannot be undone.');
    return lines;
  }

  /** Whether a pop-up is open now. */
  function isOpen() {
    return !!current;
  }

  return { ask: ask, isOpen: isOpen, partyLines: partyLines };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DCCConfirm;
