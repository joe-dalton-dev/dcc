'use strict';
/* global DCCBoard, PartyStore, PartyApi, DCCLogout, DCCConfirm, DCCClockUI */
// The DM board page at /b/<partyId> (spec H4-AC2; docs/TRACKER-UI.md "DM board"). Loaded last, after board.js and
// the panel files. It finds the caller's role (GET /api/parties/<id>/me) and the app (GET /api/me answers only on
// the table), opens the party store and starts the board. Full-page notices are the tracker's.
(() => {
  const $ = (id) => document.getElementById(id);
  const tid = (id) => `data-testid="${id}"`;
  const esc = (v) =>
    String(v === null || v === undefined ? '' : v).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const html = DCCDom.html;
  const FINAL = ['signed-out', 'missing', 'busy', 'error'];
  const LAST_KEY = 'dccParty.last'; // spec ZA3-AC3: { id, as: 'gm' } for the front page's Continue card
  const COMBAT_TRACKER = 'dcc.combat.tracker'; // spec ZA4-AC2: where the library's Start fight goes
  const lsSet = (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  };
  const CONN = { connecting: 'Connecting…', open: 'Live', reconnecting: 'Reconnecting…', closed: 'Offline' };

  const m = /^\/b\/([0-9a-f]{64})$/.exec(location.pathname);
  const partyId = m ? m[1] : null;
  // The board takes no link: any fragment goes at once, so no secret stays in the address bar or history
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);

  let store = null;
  let app = 'demo';
  let final = null;
  let why = '';
  let role = null;
  // Spec J2-AC1, ZE2: the game code, fetched from GET .../code each time the board opens; memory only. It shows on the
  // small copy button in the header's DM bar; New code lives in the Members and links panel (ZE4), which tells this
  // page a new code through the window event `dcc-code-changed`.
  const PARTY_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
  let code = null;
  let codeMsg = null;
  let codeCopied = 0;
  let codeTimer = null;
  async function loadCode() {
    const r = await PartyApi.code(partyId);
    if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) code = r.json.partyCode;
    else codeMsg = { kind: 'error', t: "Couldn't load the game code. Reload to try again." };
    header();
  }
  window.addEventListener('dcc-code-changed', (e) => {
    if (e.detail && PARTY_CODE.test(String(e.detail))) {
      code = e.detail;
      codeCopied = 0;
      codeMsg = null;
      header();
    }
  });
  // Spec ZF AC-S2, ZF3-AC1: the phone header. The code is written in one place at a time: in the copy button, or, under
  // 600 px, behind the menu (the button then reads "Copy code").
  const phone = window.matchMedia('(max-width: 599px)');
  let menuOpen = false; // not kept across reloads
  phone.addEventListener('change', () => header());
  function setMenu(open) {
    menuOpen = open;
    const box = document.querySelector('#hdr .in');
    const btn = document.querySelector('[data-testid="header-menu"]');
    if (box && open) box.dataset.menu = 'open';
    else if (box) delete box.dataset.menu;
    if (btn) btn.setAttribute('aria-expanded', String(open));
  }
  async function copyCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      codeMsg = null;
      codeCopied = Date.now();
      clearTimeout(codeTimer);
      codeTimer = setTimeout(() => {
        codeCopied = 0;
        header();
      }, 2000);
    } catch (e) {
      codeMsg = { kind: 'ok', t: 'Copying was blocked here. The game code is selected: copy it yourself.' };
    }
    if (codeMsg && phone.matches) setMenu(true); // the code to copy by hand is in there
    header();
    if (codeMsg) {
      const el = document.querySelector('[data-testid="board-party-code"]');
      if (el) window.getSelection().selectAllChildren(el);
    }
  }
  // Spec ZE1-AC1: the DM bar, the same row as the party page's: code, DM board, Character sheets | delete, Home, Log out.
  // On a phone (ZF3-AC1) the bar is the whole header above the clock, in reading order: the name, the connection when
  // it is not Live, Copy code, Menu, and then what the menu holds (`.hd-more`).
  function dmBar(p) {
    const done = codeCopied && Date.now() - codeCopied < 2000;
    const small = phone.matches;
    const v = `<b class="v" ${tid('board-party-code')} aria-live="polite">${code ? esc(code) : '····-····'}</b>`;
    const words = small
      ? `<b class="k">${done ? 'Copied' : 'Copy code'}</b>`
      : `<b class="k">Game code</b> ${v} <b class="k">${done ? 'Copied' : 'Copy'}</b>`;
    const copy = `<button type="button" class="btn hbtn hcode2" data-code="copy" title="Game code: tap to copy" ${tid('board-party-code-copy')} ${code ? '' : 'disabled'}>${words}</button>`;
    const menu = `<button type="button" class="btn hd-menu" data-menu-btn aria-expanded="${menuOpen}" ${tid('header-menu')}>Menu</button>`;
    const links = `<a class="hbtn on hd-more" href="/b/${partyId}" aria-current="page" ${tid('board-nav-board')}>DM board</a><a class="hbtn hd-more" href="/p/${partyId}" ${tid('board-tracker')}>Character sheets</a><span class="dm-sp"></span><button type="button" class="btn hbtn del hd-more" data-board-delete="1" ${tid('party-delete')} ${deleting ? 'disabled aria-busy="true"' : ''}>${deleting ? 'Deleting…' : 'Delete game…'}</button><span class="dm-acct hd-more" data-acct-slot></span>`;
    const bar = (inner) => `<nav class="dm-bar" aria-label="DM pages" ${tid('dm-bar')}>${inner}</nav>`;
    return small
      ? bar(
          `${p.name}${p.live ? '' : p.pill}${copy}${menu}${p.kicker}${p.rename}${p.live ? p.pill : ''}<span class="hd-more hd-code">Game code ${v}</span>${links}`,
        )
      : `${p.kicker}<div class="r1"><div class="rn-row">${p.name}${p.rename}</div>${p.pill}</div>${bar(copy + menu + links)}`;
  }
  // Spec Z3-AC1: "Delete party…" in the header, GM only, through the approve pop-up. On 204 or 404 the table goes to
  // /run/ (the demo shows the party-missing notice); a failure shows a line in the header and keeps the party.
  let deleting = false;
  let deleteMsg = '';
  async function askDelete() {
    if (deleting || role !== 'gm' || final) return;
    const s = store && store.state();
    const name = s && s.party ? s.party.name : 'this game';
    const list = (s ? s.crawlers : []).map((c) => ({
      name: String(c.rec.identity.name).replace(/ \(sample\)$/, ''),
      claimed: c.claimed,
    }));
    deleteMsg = '';
    const ok = await DCCConfirm.ask({
      title: `Delete ${name}?`,
      lines: DCCConfirm.partyLines(list, app === 'table'),
      approveTid: 'party-delete-confirm',
      cancelTid: 'party-delete-cancel',
    });
    if (!ok) return header();
    deleting = true;
    header();
    const r = await PartyApi.remove(partyId);
    deleting = false;
    const gone = r.status === 204 || r.status === 404;
    if (gone && app === 'table') return location.assign('/run/');
    if (gone || r.status === 401) return showFinal(gone ? 'missing' : 'signed-out');
    deleteMsg = "Couldn't delete the game. Nothing changed. Try again.";
    header();
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('[data-menu-btn]')) return setMenu(!menuOpen);
    if (e.target.closest && e.target.closest('[data-board-delete]')) askDelete();
    const c = e.target.closest && e.target.closest('[data-code]');
    if (c && c.dataset.code === 'copy') copyCode();
  });

  // Spec U9-AC2/AC3: the GM renames the party in the header (op `rename`). While the form is open the header is not
  // redrawn, so live updates never clear what is typed; only the connection state is.
  let renaming = false;
  let renameSending = false;
  let renameMsg = '';
  const nameNow = () => {
    const s = store && store.state();
    return s && s.party && s.party.name ? s.party.name : 'Live game';
  };
  const canRename = () => role === 'gm' && !final && !!(store && store.state());
  function renameForm(name) {
    const msg = renameMsg
      ? `<span class="rn-msg" role="alert" ${tid('board-rename-msg')}>${esc(renameMsg)}</span>`
      : `<span class="rn-msg" role="status" ${tid('board-rename-msg')}></span>`;
    return `<div class="rn" ${tid('board-rename-form')}><label class="vh" for="board-rename-input">Game name</label><input id="board-rename-input" class="rn-in" type="text" maxlength="40" autocomplete="off" value="${esc(name)}" ${tid('board-rename-input')}><button type="button" class="btn gold" data-rn="save" ${tid('board-rename-save')} ${renameSending ? 'disabled' : ''}>Save</button><button type="button" class="btn" data-rn="cancel" ${tid('board-rename-cancel')}>Cancel</button>${msg}</div>`;
  }
  function renameOpen() {
    if (!canRename()) return;
    renaming = true;
    renameMsg = '';
    header();
    const box = $('board-rename-input');
    if (box) {
      box.focus();
      box.select();
    }
  }
  function renameClose() {
    renaming = false;
    renameSending = false;
    renameMsg = '';
    header();
    const b = ['board-rename', 'header-menu']
      .map((id) => document.querySelector(`[data-testid="${id}"]`))
      .find((x) => x && x.getClientRects().length);
    if (b) b.focus();
  }
  function renameShow(text) {
    renameMsg = text;
    const el = document.querySelector('[data-testid="board-rename-msg"]');
    if (el) {
      el.textContent = text;
      el.setAttribute('role', 'alert');
    }
    const save = document.querySelector('[data-testid="board-rename-save"]');
    if (save) save.disabled = renameSending;
  }
  async function renameSave() {
    const box = $('board-rename-input');
    if (!box || renameSending) return;
    const v = box.value.trim();
    if (!v || v.length > 40) return renameShow('Type a name of 1 to 40 characters.');
    if (v === nameNow()) return renameClose();
    renameSending = true;
    renameShow('');
    try {
      await store.send({ type: 'rename', name: v });
      renameClose();
    } catch (e) {
      renameSending = false;
      renameShow("Couldn't rename the game. Try again.");
    }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-rn]');
    if (!b) return;
    if (b.dataset.rn === 'open') renameOpen();
    else if (b.dataset.rn === 'save') renameSave();
    else if (b.dataset.rn === 'cancel') renameClose();
  });
  // Escape closes the phone menu, unless it is meant for something in front of the header
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menuOpen || !phone.matches || e.defaultPrevented) return;
    if (e.target && e.target.id === 'board-rename-input') return;
    if (document.body.classList.contains('board-full') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    setMenu(false);
    const b = document.querySelector('[data-testid="header-menu"]');
    if (b) b.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (!e.target || e.target.id !== 'board-rename-input') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      renameSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renameClose();
    }
  });

  // Spec GC: the game clock in the red header (time to collapse, the time, the fight's round)
  function clockStrip() {
    const s = store && !final ? store.state() : null;
    return s && typeof DCCClockUI !== 'undefined' ? DCCClockUI.headHtml(s.clock, s.fight) : '';
  }
  // Live waits behind the phone's menu; anything else shows in the row (ZF3-AC1)
  const connClass = (conn) => `sv conn ${conn}${conn === 'open' ? ' hd-more' : ''}`;
  // A redraw keeps the focus on the header button that had it
  function header() {
    const a = document.activeElement;
    const had = a && $('hdr').contains(a) ? a.dataset.testid : null;
    drawHeader();
    if (!had || a.isConnected) return;
    const b = document.querySelector(`#hdr [data-testid="${had}"]`);
    if (b) b.focus({ preventScroll: true });
  }
  function drawHeader() {
    // Spec ZB1-AC5: a player sees only the notice: no game name, connection pill or Character sheets link
    if (role === 'player' && !final) {
      document.title = 'DM board';
      html($('hdr'), `<div class="in"><h1 ${tid('board-label')}>DM board</h1></div>`);
      DCCLogout.place($('hdr'));
      return;
    }
    // Spec ZC1-AC4: a signed-in email that is not in the game sees no game name, pill or "DM board" label
    if (final === 'signed-out' && app === 'table') {
      document.title = "You're not in this game";
      html($('hdr'), `<div class="in"><h1 ${tid('board-label')}>DM board</h1></div>`);
      DCCLogout.place($('hdr'));
      return;
    }
    const st = store ? store.status() : 'connecting';
    const conn = FINAL.indexOf(st) >= 0 || final ? 'closed' : st;
    if (renaming && !canRename()) renaming = false;
    const open = renaming && $('board-rename-input');
    if (open) {
      const c = document.querySelector('#hdr [data-testid="conn-state"]');
      if (c) {
        c.className = connClass(conn);
        c.dataset.state = conn;
        c.textContent = CONN[conn];
      }
      if ($('board-clock-slot')) html($('board-clock-slot'), clockStrip());
      return;
    }
    const name = nameNow();
    const dm = !!partyId && !final && role === 'gm'; // only the DM's header has a menu
    if (!dm) menuOpen = false;
    // Spec ZA2-AC5: the board is titled with the game's name; a small "DM board" label sits above it
    const title = `${name} · DM board`;
    if (document.title !== title) document.title = title;
    // While the rename form is open the page keeps its one heading, read by screen readers only (U9-AC6)
    const parts = {
      live: conn === 'open',
      kicker: `<small class="lbl bd-kicker${dm ? ' hd-more' : ''}" ${tid('board-label')}>DM board</small>`,
      name: renaming ? `<h1 class="vh">${esc(name)}</h1>` : `<h1 ${tid('party-name')}>${esc(name)}</h1>`,
      rename: renaming
        ? renameForm(name)
        : canRename()
          ? `<button type="button" class="btn rn-go hd-more" data-rn="open" ${tid('board-rename')}>Rename</button>`
          : '',
      pill: `<span class="${connClass(conn)}" data-state="${conn}" role="status" ${tid('conn-state')}>${CONN[conn]}</span>`,
    };
    const head = dm
      ? dmBar(parts)
      : `${parts.kicker}<div class="r1"><div class="rn-row">${parts.name}${parts.rename}</div>${parts.pill}</div>`;
    const codeLine =
      dm && codeMsg
        ? `<div class="msg" data-kind="${codeMsg.kind}" role="status" ${tid('board-party-code-msg')}>${esc(codeMsg.t)}</div>`
        : '';
    const delLine =
      dm && deleteMsg ? `<div class="msg" role="status" ${tid('party-delete-msg')}>${esc(deleteMsg)}</div>` : '';
    html(
      $('hdr'),
      `<div class="in${dm ? ' bd-in' : ''}"${menuOpen ? ' data-menu="open"' : ''}>${head}${codeLine}${delLine}<div id="board-clock-slot">${clockStrip()}</div></div>`,
    );
    DCCLogout.place($('hdr'));
  }

  const NOTICES = {
    'signed-out': [
      'signed-out',
      'This link no longer works',
      'This device has no seat in this game. Ask the DM for the current link and open it here.',
    ],
    missing: [
      'party-missing',
      'This game is gone',
      'The DM deleted it, or the link is wrong. Nothing about it is kept.',
    ],
    busy: [
      'party-busy',
      'The live games are busy today',
      "The site has used up today's share. Your game is kept: come back after midnight UTC.",
    ],
    error: ['party-error', 'Something went wrong', ''],
  };
  function showFinal(kind, text) {
    final = kind;
    if (text) why = text;
    DCCBoard.stop();
    if (store) store.stop();
    const [id, title0, body] = NOTICES[kind];
    const title = kind === 'signed-out' && app === 'table' ? "You're not in this game" : title0;
    const t =
      kind === 'signed-out' && app === 'table'
        ? "You aren't a member of this game, or it no longer exists. Ask the DM to add you."
        : body || why || 'Try again later.';
    html(
      $('board'),
      `<div class="card warn notice" role="alert" ${tid(id)}><h2>${title}</h2><p>${esc(t)}</p><a class="btn pri" href="/" ${tid('party-home')}>Back to the front page</a></div>`,
    );
    header();
  }

  async function detectApp() {
    const r = await PartyApi.call('GET', '/api/me');
    return r.status === 200 && r.json && typeof r.json.email === 'string' ? 'table' : 'demo';
  }

  async function boot() {
    header();
    if (!partyId) return showFinal('missing');
    // Spec ZA4-AC2: the library's Start fight comes back to this board (the party page notes /p/<id> the same way)
    lsSet(COMBAT_TRACKER, location.pathname);
    const [a, me] = await Promise.all([detectApp(), PartyApi.me(partyId)]);
    app = a;
    DCCLogout.known(a === 'table');
    const s = me.status;
    if (s !== 200 || !me.json) {
      if (s === 401 || s === 403) return showFinal('signed-out');
      if (s === 404) return showFinal(app === 'table' ? 'signed-out' : 'missing');
      if (s === 503) return showFinal('busy');
      return showFinal(
        'error',
        s === 0
          ? "The game server can't be reached right now. Check the connection and reload."
          : 'The game server had a problem. Try again later.',
      );
    }
    role = me.json.role === 'gm' ? 'gm' : 'player';
    // Spec ZA3-AC3: the front page's Continue card reads this; the GM's board is where the GM continues
    if (role === 'gm') lsSet(LAST_KEY, JSON.stringify({ id: partyId, as: 'gm' }));
    if (role === 'gm') loadCode();
    header();
    const root = $('board');
    let h = '';
    if (role !== 'gm')
      h += `<div class="card gold" ${tid('board-gm-only')}><h2>The DM board is for the DM</h2><p>Your crawler is on its sheet.</p><a class="btn pri" href="/p/${partyId}" ${tid('board-player-link')}>Open your crawler</a></div>`;
    if (role !== 'gm') {
      html(root, h);
      return;
    }
    html(root, `${h}<div id="board-root"></div>`);
    header();
    store = PartyStore.create({ partyId });
    store.subscribe((ev) => {
      if (final) return;
      const st = store.status();
      if (FINAL.indexOf(st) >= 0) return showFinal(st);
      header();
    });
    DCCBoard.start($('board-root'), store, { role, app, partyId });
    store.start();
  }

  // Leaving the page unmounts every panel and closes the socket (H4-AC4)
  window.addEventListener('pagehide', () => {
    DCCBoard.stop();
    if (store) store.stop();
  });
  // Back from the browser's page cache: the board was stopped on pagehide, so load it again
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload();
  });

  boot();
})();
