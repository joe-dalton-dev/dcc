'use strict';
/* global DCCBoard, PartyApi */
// Built-in panel `members` (spec H4-AC7; docs/TRACKER-UI.md "Panel members").
// Both apps: the game code with New code (spec ZE4; the header's DM bar copies it) and the invite link with copy and reset. Table only: the member list with add and remove (the table API,
// spec H "Table API") and a crawler-to-member `assign` select per crawler (op `assign`, spec H2-AC6).
// Secrets: a new invite link is shown from the response that made it and is never stored. On the demo the link this
// device kept when it made the party (F4-AC2, the one exception) is shown until it is replaced; a reset removes it.
// The header strip (page.js) and this panel tell each other a new link through a window event, in memory only.
DCCBoard.register({
  id: 'members',
  title: 'Members and links',
  roles: ['gm'],
  order: 20,
  mount(container, ctx) {
    const esc = (v) =>
      String(v === null || v === undefined ? '' : v).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      );
    const tid = (id) => `data-testid="${id}"`;
    const info = DCCBoard.context() || { app: 'demo', partyId: '' };
    const table = info.app === 'table';
    const id = info.partyId;
    const INVITE_KEY = 'dccParty.v1.invite.' + id;
    const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
    let gone = false;
    let invite = null;
    let madeHere = null; // a link made on this page, memory only
    let inviteMsg = null;
    let members = null; // table: [{ email, role, crawlers }] or null while loading
    let listErr = '';
    let memberMsg = null;
    let busy = false;
    // Spec ZE4: the game code, memory only, fetched when the panel mounts
    const PARTY_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
    let code = null;
    let codeAsk = false;
    let codeMsg = null;

    const readKept = () => {
      try {
        const kept = localStorage.getItem(INVITE_KEY);
        return (kept && kept.indexOf(location.origin + '/p/' + id + '#join=') === 0 ? kept : null) || madeHere;
      } catch (e) {
        return null;
      }
    };
    invite = readKept();
    // The header strip made or replaced the kept link
    const onKept = (e) => {
      if (e.detail) madeHere = e.detail;
      invite = readKept();
      if (!gone) drawInvite();
    };
    window.addEventListener('dcc-invite-changed', onKept);

    ctx.dom.html(
      container,
      `<div class="col" ${tid('members')}><div class="mb-code"></div><div class="mb-invite"></div>${
        table
          ? `<div class="mb-list"></div><div class="fld"><label for="mb-email">Add a player by email</label><input class="inp" id="mb-email" type="email" autocomplete="off" spellcheck="false" maxlength="254" ${tid('member-email')}></div><div class="row"><button class="btn pri" data-act="member-add" ${tid('member-add')}>Add player</button></div><div class="mb-msg"></div><div class="mb-assign"></div>`
          : ''
      }</div>`,
    );
    const root = container.firstElementChild;
    const $ = (sel) => root.querySelector(sel);

    const line = (m, t) =>
      m
        ? `<p class="msg${m.kind === 'ok' ? ' okm' : ''}" data-kind="${m.kind}" role="status" ${tid(t)}>${esc(m.t)}</p>`
        : '';

    function drawCode() {
      ctx.dom.html(
        $('.mb-code'),
        `<div class="fld"><span class="lbl">Game code</span><b class="mb-code-v" ${tid('members-code')}>${code ? esc(code) : '····-····'}</b><p class="sm">Players type it on Play a character or at <b>${esc(location.host)}/join/</b>.</p></div>${
          codeAsk
            ? `<p class="sm">The old code stops working. Players already in stay in.</p><div class="row"><button class="btn red" data-act="code-confirm" ${tid('board-party-code-reset-confirm')}>Make a new code</button><button class="btn" data-act="code-cancel" ${tid('board-party-code-reset-cancel')}>Keep this code</button></div>`
            : `<div class="row"><button class="btn" data-act="code-reset" ${tid('board-party-code-reset')}>New code</button></div>`
        }${line(codeMsg, 'board-party-code-msg-panel')}`,
      );
    }
    async function loadCode() {
      const r = await PartyApi.code(id);
      if (gone) return;
      if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) code = r.json.partyCode;
      else codeMsg = { kind: 'error', t: "Couldn't load the game code. Reload to try again." };
      drawCode();
    }
    async function resetCode() {
      codeAsk = false;
      codeMsg = null;
      const r = await PartyApi.codeReset(id);
      if (gone) return;
      if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) {
        code = r.json.partyCode;
        codeMsg = { kind: 'ok', t: 'New game code made. The old code no longer works.' };
        window.dispatchEvent(new CustomEvent('dcc-code-changed', { detail: code }));
      } else codeMsg = { kind: 'error', t: "Couldn't make a new code. Try again." };
      drawCode();
    }

    function drawInvite() {
      ctx.dom.html(
        $('.mb-invite'),
        `<div class="fld"><span class="lbl">Invite link for players</span>${
          invite
            ? `<code class="lnk" ${tid('invite-link')}>${esc(invite)}</code>`
            : `<p class="sm mut" ${tid('invite-hidden')}>${table ? 'Make a new invite link to see it here. It is shown once and never kept.' : 'Not on this device. Make a new one to share it (players then open the new one).'}</p>`
        }</div>
      <div class="row">${invite ? `<button class="btn" data-act="invite-copy" ${tid('invite-copy')}>Copy invite link</button>` : ''}<button class="btn" data-act="invite-reset" ${tid('invite-reset')}>New invite link</button></div>
      ${line(inviteMsg, 'invite-msg')}
      <p class="sm mut">${table ? 'A new link stops the old one working; members stay members.' : 'A new link stops the old one working and signs every player out: they open the new one and claim their crawler again.'}</p>`,
      );
    }

    function crawlersOf(email) {
      const s = ctx.getState();
      if (!s) return [];
      return s.crawlers.filter((c) => c.player === email).map((c) => String(c.rec.identity.name));
    }
    function drawList() {
      if (!table) return;
      let rows;
      if (members === null) rows = `<p class="sm mut">${listErr ? esc(listErr) : 'Loading members…'}</p>`;
      else
        rows = `<ul class="ls" ${tid('member-list')}>${members
          .map((m) => {
            const names = crawlersOf(m.email);
            return `<li class="li" ${tid('member-row')} data-email="${esc(m.email)}"><div><b>${esc(m.email)}</b><span class="sm mut">${m.role === 'gm' ? 'DM' : 'Player'}${names.length ? ' · ' + esc(names.join(', ')) : ''}</span></div>${
              m.role === 'gm'
                ? ''
                : `<button class="btn" data-act="member-remove" data-email="${esc(m.email)}" aria-label="Remove ${esc(m.email)}" ${tid('member-remove')} ${busy ? 'disabled' : ''}>Remove</button>`
            }</li>`;
          })
          .join('')}</ul>`;
      ctx.dom.html($('.mb-list'), `<h3 class="lbl">Members</h3>${rows}`);
      ctx.dom.html($('.mb-msg'), line(memberMsg, 'member-msg'));
      $('[data-testid="member-add"]').disabled = busy;
    }
    function drawAssign() {
      if (!table) return;
      const s = ctx.getState();
      const box = $('.mb-assign');
      if (!s || !members) {
        ctx.dom.html(box, '');
        return;
      }
      // Keep a select the GM is using
      if (box.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return;
      const emails = members.map((m) => m.email);
      ctx.dom.html(
        box,
        `<h3 class="lbl">Who plays which crawler</h3>${
          s.crawlers.length
            ? s.crawlers
                .map((c) => {
                  const cid = esc(c.rec.id);
                  const cur = typeof c.player === 'string' ? c.player : '';
                  const opts = [''].concat(emails.indexOf(cur) < 0 && cur ? [cur] : [], emails);
                  return `<div class="fld"><label for="as-${cid}">${esc(c.rec.identity.name)}</label><select class="inp" id="as-${cid}" data-id="${cid}" ${tid('assign')}>${opts
                    .map(
                      (e) =>
                        `<option value="${esc(e)}"${e === cur ? ' selected' : ''}>${e ? esc(e) : 'Nobody'}</option>`,
                    )
                    .join('')}</select></div>`;
                })
                .join('')
            : '<p class="sm mut">No crawlers yet.</p>'
        }`,
      );
    }

    async function loadMembers() {
      const r = await PartyApi.call('GET', `/api/parties/${id}/members`);
      if (gone) return;
      if (r.status === 200 && Array.isArray(r.json)) {
        members = r.json.filter((m) => m && typeof m.email === 'string');
        listErr = '';
      } else listErr = "Couldn't load the members. Reload the page to try again.";
      drawList();
      drawAssign();
    }

    async function resetInvite() {
      inviteMsg = null;
      const r = await PartyApi.reset(id, 'invite');
      if (gone) return;
      if (
        r.status === 200 &&
        r.json &&
        typeof r.json.secret === 'string' &&
        /^[A-Za-z0-9_-]{1,128}$/.test(r.json.secret)
      ) {
        madeHere = `${location.origin}/p/${id}#join=${r.json.secret}`;
        invite = madeHere;
        // The old kept link is now dead: remove it. The new link is held in memory only, never written.
        try {
          localStorage.removeItem(INVITE_KEY);
        } catch (e) {}
        window.dispatchEvent(new CustomEvent('dcc-invite-changed', { detail: madeHere }));
        inviteMsg = { kind: 'ok', t: 'New invite link made. The old one no longer works.' };
      } else inviteMsg = { kind: 'error', t: "Couldn't make a new link. Try again." };
      drawInvite();
    }
    async function copyInvite() {
      try {
        await navigator.clipboard.writeText(invite);
        inviteMsg = { kind: 'ok', t: 'Invite link copied.' };
      } catch (e) {
        const el = $('[data-testid="invite-link"]');
        if (el) window.getSelection().selectAllChildren(el);
        inviteMsg = { kind: 'ok', t: 'Copying was blocked here. The link is selected: copy it yourself.' };
      }
      if (!gone) drawInvite();
    }
    const MEMBER_ERR = {
      400: "That isn't an email address.",
      403: 'Only the DM can change the members.',
      404: 'That party or member is gone.',
      409: 'The party is full.',
      429: 'Too many member changes this hour. Try again later.',
    };
    async function changeMember(method, email) {
      busy = true;
      memberMsg = null;
      drawList();
      const r = await PartyApi.call(method, `/api/parties/${id}/members`, { email });
      if (gone) return;
      busy = false;
      if (r.status >= 200 && r.status < 300) {
        memberMsg = { kind: 'ok', t: method === 'POST' ? `Added ${email}.` : `Removed ${email}.` };
        if (method === 'POST') $('[data-testid="member-email"]').value = '';
        await loadMembers();
        return;
      }
      memberMsg = { kind: 'error', t: MEMBER_ERR[r.status] || "That didn't work. Try again." };
      drawList();
    }

    function onClick(ev) {
      const btn = ev.target.closest('button[data-act]');
      if (!btn) return;
      const a = btn.dataset.act;
      if (a === 'code-reset' || a === 'code-cancel') {
        codeAsk = a === 'code-reset';
        codeMsg = null;
        drawCode();
      } else if (a === 'code-confirm') resetCode();
      else if (a === 'invite-reset') resetInvite();
      else if (a === 'invite-copy' && invite) copyInvite();
      else if (a === 'member-add') {
        const email = String($('[data-testid="member-email"]').value || '')
          .trim()
          .toLowerCase();
        if (!EMAIL.test(email) || email.length > 254) {
          memberMsg = { kind: 'error', t: "That isn't an email address." };
          drawList();
          return;
        }
        changeMember('POST', email);
      } else if (a === 'member-remove') changeMember('DELETE', btn.dataset.email);
    }
    function onChange(ev) {
      const sel = ev.target;
      if (!sel.matches || !sel.matches('select[data-testid="assign"]')) return;
      const cid = sel.dataset.id;
      sel.disabled = true;
      ctx.send({ type: 'assign', cid, email: sel.value }).then(
        () => {
          memberMsg = null;
          sel.blur();
          drawList();
          drawAssign();
        },
        (e) => {
          memberMsg = {
            kind: 'error',
            t: e && e.message === 'invalid' ? "That person isn't a member." : "Couldn't assign that crawler.",
          };
          sel.blur();
          drawList();
          drawAssign();
        },
      );
    }

    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    const off = ctx.subscribe(() => {
      if (!table) return;
      drawList();
      drawAssign();
    });
    drawCode();
    loadCode();
    drawInvite();
    drawList();
    if (table) loadMembers();
    return () => {
      gone = true;
      window.removeEventListener('dcc-invite-changed', onKept);
      off();
      root.removeEventListener('click', onClick);
      root.removeEventListener('change', onChange);
    };
  },
});
