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
  // Spec V3-AC2/AC3: the GM's invite link in the header above the panels. Read from the link the demo kept (F4-AC2), or held
  // in memory from the response that made it. The table keeps nothing; this page stores nothing.
  const INVITE_KEY = partyId ? 'dccParty.v1.invite.' + partyId : '';
  let invite = null;
  let madeHere = null; // a link made on this page, memory only
  let inviteMsg = null;
  // Spec J2-AC1: the party code, fetched from GET .../code each time the board opens; memory only
  const PARTY_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
  let code = null;
  let codeAsk = false;
  let codeMsg = null;
  async function loadCode() {
    const r = await PartyApi.code(partyId);
    if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) code = r.json.partyCode;
    else codeMsg = { kind: 'error', t: "Couldn't load the game code. Reload to try again." };
    header();
  }
  // Copy text to the clipboard; when that is blocked, select the element showing it. The message to show.
  async function copyText(text, what, testid) {
    try {
      await navigator.clipboard.writeText(text);
      return { kind: 'ok', t: `${what} copied.` };
    } catch (e) {
      const el = document.querySelector(`[data-testid="${testid}"]`);
      if (el) window.getSelection().selectAllChildren(el);
      return { kind: 'ok', t: `Copying was blocked here. The ${what.toLowerCase()} is selected: copy it yourself.` };
    }
  }
  async function codeAct(a) {
    codeAsk = a === 'reset';
    if (a === 'copy' && code) codeMsg = await copyText(code, 'Game code', 'board-party-code');
    else if (a === 'confirm') {
      const r = await PartyApi.codeReset(partyId);
      const ok = r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode));
      if (ok) code = r.json.partyCode;
      codeMsg = ok
        ? { kind: 'ok', t: 'New game code made. The old code no longer works.' }
        : { kind: 'error', t: "Couldn't make a new code. Try again." };
    }
    header();
  }
  function codeBlock() {
    const msg = codeMsg
      ? `<div class="msg${codeMsg.kind === 'ok' ? ' okm' : ''}" data-kind="${codeMsg.kind}" role="status" ${tid('board-party-code-msg')}>${esc(codeMsg.t)}</div>`
      : '';
    const buttons = codeAsk
      ? `<p class="sm">The old code stops working. Players already in stay in.</p><div class="row"><button type="button" class="btn red" data-code="confirm" ${tid('board-party-code-reset-confirm')}>Make a new code</button><button type="button" class="btn" data-code="cancel" ${tid('board-party-code-reset-cancel')}>Keep this code</button></div>`
      : `<div class="row"><button type="button" class="btn" data-code="copy" ${tid('board-party-code-copy')} ${code ? '' : 'disabled'}>Copy code</button><button type="button" class="btn" data-code="reset" ${tid('board-party-code-reset')}>New code</button></div>`;
    return `<div class="pcode"><span class="lbl">Game code</span><b class="pcode-v" ${tid('board-party-code')} aria-live="polite">${code ? esc(code) : '····-····'}</b><p class="sm">Read it out: players type it on Play a character or at <b>${esc(location.host)}/join/</b>.</p>${buttons}${msg}</div>`;
  }
  const readKept = () => {
    try {
      const k = INVITE_KEY && localStorage.getItem(INVITE_KEY);
      return (k && k.indexOf(location.origin + '/p/' + partyId + '#join=') === 0 ? k : null) || madeHere;
    } catch (e) {
      return null;
    }
  };
  function inviteStrip() {
    if (role !== 'gm' || final) return '';
    const msg = inviteMsg
      ? `<div class="msg${inviteMsg.kind === 'ok' ? ' okm' : ''}" data-kind="${inviteMsg.kind}" role="status">${esc(inviteMsg.t)}</div>`
      : '';
    // Spec ZB4-AC2: on the table the strip shows the game code only; invite links stay in the Members and links panel
    if (app === 'table')
      return `<div class="card gold bd-invite" ${tid('board-invite')}><div class="h4"><b class="lbl">Invite players</b></div>${codeBlock()}</div>`;
    return `<div class="card gold bd-invite" ${tid('board-invite')}><div class="h4"><b class="lbl">Invite players</b></div>${codeBlock()}<div class="pinv">${
      invite
        ? `<span class="lbl">Or share the invite link</span><code class="lnk" ${tid('board-invite-link')}>${esc(invite)}</code><p class="sm">Players open this link to join.</p><div class="row"><button type="button" class="btn" data-inv="copy" ${tid('board-invite-copy')}>Copy invite link</button></div>`
        : `<p class="sm">Make a new invite link to see it here. It is shown once and never kept on the table (players then open the new one).</p><div class="row"><button type="button" class="btn" data-inv="new" ${tid('board-invite-new')}>New invite link</button></div>`
    }${msg}</div></div>`;
  }
  async function inviteAct(a) {
    if (a === 'copy' && invite) inviteMsg = await copyText(invite, 'Invite link', 'board-invite-link');
    else if (a === 'new') {
      const r = await PartyApi.reset(partyId, 'invite');
      if (r.status === 200 && r.json && /^[A-Za-z0-9_-]{1,128}$/.test(String(r.json.secret))) {
        madeHere = `${location.origin}/p/${partyId}#join=${r.json.secret}`;
        try {
          // the old kept link is now dead: remove it. The new link is held in memory only, never written.
          if (INVITE_KEY) localStorage.removeItem(INVITE_KEY);
        } catch (e) {}
        invite = madeHere;
        inviteMsg = { kind: 'ok', t: 'New invite link made. Players must open it again.' };
        window.dispatchEvent(new CustomEvent('dcc-invite-changed', { detail: madeHere }));
      } else inviteMsg = { kind: 'error', t: "Couldn't make a new link. Try again." };
    } else return;
    header();
  }
  window.addEventListener('dcc-invite-changed', (e) => {
    if (e.detail) madeHere = e.detail;
    invite = readKept();
    header();
  });
  // Spec Z3-AC1: "Delete party…" in the header, GM only, through the approve pop-up. On 204 or 404 the table goes to
  // /run/ (the demo shows the party-missing notice); a failure shows a line in the header and keeps the party.
  let deleting = false;
  let deleteMsg = '';
  async function askDelete() {
    if (deleting || role !== 'gm' || final) return;
    const s = store && store.state();
    const name = s && s.party ? s.party.name : 'this party';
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
    deleteMsg = "Couldn't delete the party. Nothing changed. Try again.";
    header();
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('[data-board-delete]')) askDelete();
    const b = e.target.closest && e.target.closest('[data-inv]');
    if (b) inviteAct(b.dataset.inv);
    const c = e.target.closest && e.target.closest('[data-code]');
    if (c) codeAct(c.dataset.code);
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
    const b = document.querySelector('[data-testid="board-rename"]');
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
      renameShow("Couldn't rename the party. Try again.");
    }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-rn]');
    if (!b) return;
    if (b.dataset.rn === 'open') renameOpen();
    else if (b.dataset.rn === 'save') renameSave();
    else if (b.dataset.rn === 'cancel') renameClose();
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
  function header() {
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
        c.className = `sv conn ${conn}`;
        c.dataset.state = conn;
        c.textContent = CONN[conn];
      }
      if ($('board-invite-slot')) html($('board-invite-slot'), inviteStrip());
      if ($('board-clock-slot')) html($('board-clock-slot'), clockStrip());
      return;
    }
    const name = nameNow();
    // Spec ZA2-AC5: the board is titled with the game's name; a small "DM board" label sits above it
    const title = `${name} · DM board`;
    if (document.title !== title) document.title = title;
    // While the rename form is open the page keeps its one heading, read by screen readers only (U9-AC6)
    const nameRow = renaming
      ? `<h1 class="vh">${esc(name)}</h1>${renameForm(name)}`
      : `<h1 ${tid('party-name')}>${esc(name)}</h1>${canRename() ? `<button type="button" class="btn rn-go" data-rn="open" ${tid('board-rename')}>Rename</button>` : ''}`;
    html(
      $('hdr'),
      `<div class="in"><small class="lbl bd-kicker" ${tid('board-label')}>DM board</small><div class="r1"><div class="rn-row">${nameRow}</div><span class="sv conn ${conn}" data-state="${conn}" role="status" ${tid('conn-state')}>${CONN[conn]}</span></div>
      ${partyId && !final ? `<div class="r1"><a class="hlink" href="/p/${partyId}" ${tid('board-tracker')}>Character sheets</a>${role === 'gm' ? `<button type="button" class="btn red bd-del" data-board-delete="1" ${tid('party-delete')} ${deleting ? 'disabled aria-busy="true"' : ''}>${deleting ? 'Deleting…' : 'Delete party…'}</button>` : ''}</div>` : ''}${deleteMsg && !final ? `<div class="msg" role="status" ${tid('party-delete-msg')}>${esc(deleteMsg)}</div>` : ''}<div id="board-clock-slot">${clockStrip()}</div></div>`,
    );
    DCCLogout.place($('hdr'));
    if ($('board-invite-slot')) html($('board-invite-slot'), inviteStrip());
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
          ? "The party server can't be reached right now. Check the connection and reload."
          : 'The party server had a problem. Try again later.',
      );
    }
    role = me.json.role === 'gm' ? 'gm' : 'player';
    // Spec ZA3-AC3: the front page's Continue card reads this; the GM's board is where the GM continues
    if (role === 'gm') lsSet(LAST_KEY, JSON.stringify({ id: partyId, as: 'gm' }));
    invite = readKept();
    if (role === 'gm') loadCode();
    header();
    const root = $('board');
    let h = '';
    if (role !== 'gm')
      h += `<div class="card gold" ${tid('board-gm-only')}><h2>The DM board is for the DM</h2><p>Your character is on its sheet.</p><a class="btn pri" href="/p/${partyId}" ${tid('board-player-link')}>Open your character</a></div>`;
    if (role !== 'gm') {
      html(root, h);
      return;
    }
    html(root, `${h}<div id="board-invite-slot"></div><div id="board-root"></div>`);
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
