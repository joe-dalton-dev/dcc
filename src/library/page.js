'use strict';
/* global DCCLibrary, DCCConfirm, DCCEffects, DCCLibraryStores, DCCPack, DCCLogout, window, document, navigator, setTimeout, clearTimeout */
/* The GM library page (spec L2, screen contract docs/LIBRARY-UI.md): monsters, items, encounters and loot tables,
   each with a list, "+ New", share-code import, an editor form and a live preview.
   Every element is built with createElement and every typed value is set as textContent or an input's value: this
   page writes no markup at all (spec L2-AC1, F1-AC2/AC3). The store is DCCLibraryStores.localStore (this device)
   or, when the page carries <meta name="dcc-library" content="api">, DCCLibraryStores.apiStore (the table). */
(function () {
  const L = DCCLibrary;
  const MINUS = '−';
  const sg = (n) => (n < 0 ? MINUS + -n : '+' + n);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

  // ---------------------------------------------------------------- the store (spec L2-AC8)
  const meta = document.querySelector('meta[name="dcc-library"]');
  const mode = meta && meta.getAttribute('content') === 'api' ? 'api' : 'local';
  let storage = null;
  try {
    storage = window.localStorage;
  } catch (e) {}
  const store =
    mode === 'api'
      ? DCCLibraryStores.apiStore(window.fetch.bind(window), '/api/library')
      : DCCLibraryStores.localStore(storage);

  // ---------------------------------------------------------------- building elements (text only, never markup)
  let uid = 0;
  const nid = () => 'lf' + ++uid;
  function add(el, kids) {
    for (const k of kids) {
      if (Array.isArray(k)) add(el, k);
      else if (k === null || k === undefined || k === false || k === '') continue;
      else el.append(typeof k === 'object' ? k : document.createTextNode(String(k)));
    }
    return el;
  }
  /** h('div', { tid, cls, text, attrs, props, on }, ...children) */
  function h(tag, o, ...kids) {
    const el = document.createElement(tag);
    if (o) {
      if (o.tid) el.dataset.testid = o.tid;
      if (o.cls) el.className = o.cls;
      if (o.attrs) {
        for (const k of Object.keys(o.attrs)) {
          const v = o.attrs[k];
          if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
        }
      }
      if (o.props) for (const k of Object.keys(o.props)) el[k] = o.props[k];
      if (o.text !== undefined) el.textContent = String(o.text);
      if (o.on) for (const k of Object.keys(o.on)) el.addEventListener(k, o.on[k]);
    }
    return add(el, kids);
  }
  /** A button. o: tid, cls, click, disabled, label (aria-label), attrs */
  function btn(text, o) {
    const p = o || {};
    return h(
      'button',
      {
        tid: p.tid,
        cls: 'btn ' + (p.cls || ''),
        attrs: Object.assign({ type: 'button', 'aria-label': p.label, disabled: !!p.disabled }, p.attrs || {}),
        on: p.click ? { click: guard(p.click) } : null,
      },
      text,
    );
  }
  /** A toggle with aria-pressed */
  function toggle(tid, text, on, click, label, cls) {
    return h(
      'button',
      {
        tid,
        cls: cls || 'tg',
        attrs: { type: 'button', 'aria-pressed': on ? 'true' : 'false', 'aria-label': label },
        on: { click: guard(click) },
      },
      text,
    );
  }
  /** A labelled field */
  function fld(label, input, cls) {
    if (!input.id) input.id = nid();
    return h('div', { cls: 'fld ' + (cls || '') }, h('label', { props: { htmlFor: input.id }, text: label }), input);
  }
  /** Typed text: set(value) on every input event, then the live parts refresh */
  function textIn(tid, value, set, o) {
    const p = o || {};
    return h('input', {
      tid,
      cls: 'inp',
      attrs: {
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: p.placeholder,
        'aria-label': p.label,
      },
      props: { value: value === undefined || value === null ? '' : String(value) },
      on: {
        input: (e) => {
          set(e.target.value);
          live();
        },
        keydown: p.enter
          ? (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                guard(p.enter)();
              }
            }
          : null,
      },
    });
  }
  function area(tid, value, set, o) {
    const p = o || {};
    return h('textarea', {
      tid,
      cls: 'inp ' + (p.cls || ''),
      attrs: {
        rows: p.rows || 3,
        spellcheck: p.code ? 'false' : 'true',
        placeholder: p.placeholder,
        readonly: !!p.readonly,
      },
      props: { value: value || '' },
      on: set
        ? {
            input: (e) => {
              set(e.target.value);
              if (!p.quiet) live();
            },
          }
        : null,
    });
  }
  /** A whole number typed in an input (ASCII digits). Empty: undefined when blank is 'zero' (the record's default
      applies), else NaN (the validator reports "needs a whole number"). */
  function parseNum(s, blank) {
    const t = String(s).trim();
    if (t === '') return blank === 'zero' ? undefined : NaN;
    return /^-?\d{1,6}$/.test(t) ? Number(t) : NaN;
  }
  function numIn(tid, value, set, o) {
    const p = o || {};
    return h('input', {
      tid,
      cls: 'inp num',
      attrs: { type: 'number', inputmode: 'numeric', step: 1, min: p.min, max: p.max, 'aria-label': p.label },
      props: { value: Number.isFinite(value) ? String(value) : '' },
      on: {
        input: (e) => {
          set(parseNum(e.target.value, p.blank));
          live();
        },
      },
    });
  }
  function select(tid, options, value, set, o) {
    const p = o || {};
    return h(
      'select',
      {
        tid,
        cls: 'inp',
        attrs: { 'aria-label': p.label },
        on: {
          change: (e) => {
            set(e.target.value);
            if (p.render) render();
            else live();
          },
        },
      },
      options.map(([v, text]) => h('option', { props: { value: v, selected: v === value }, text })),
    );
  }

  // ---------------------------------------------------------------- state
  const TABS = [
    {
      id: 'monsters',
      p: 'mon',
      label: 'Monsters',
      count: 'My monsters',
      one: 'monster',
      many: 'monsters',
      code: 'monster',
    },
    { id: 'items', p: 'item', label: 'Items', count: 'My items', one: 'item', many: 'items', code: 'item' },
    {
      id: 'encounters',
      p: 'enc',
      label: 'Encounters',
      count: 'Saved encounters',
      one: 'encounter',
      many: 'encounters',
      code: 'encounter',
    },
    {
      id: 'loot',
      p: 'loot',
      label: 'Loot tables',
      count: 'Loot tables',
      one: 'loot table',
      many: 'loot tables',
      code: null,
    },
  ];
  const TAB = Object.fromEntries(TABS.map((t) => [t.id, t]));
  const VALIDATE = {
    monsters: L.validateMonster,
    items: L.validateItem,
    encounters: L.validateEncounter,
    loot: L.validateLootTable,
  };
  const KIND_NAMES = { mob: 'Mob', elite: 'Elite', boss: 'Boss', rival: 'Rival', npc: 'NPC' };
  const ITEM_KIND_NAMES = {
    weapon: 'Weapon',
    armour: 'Armour',
    accessory: 'Accessory',
    consumable: 'Consumable',
    scroll: 'Scroll',
    gear: 'Gear',
  };
  const WEIGHT_NAMES = {
    light: 'Light',
    medium: 'Medium',
    heavy: 'Heavy',
    veryheavy: 'Very heavy',
    massive: 'Massive',
    colossal: 'Colossal',
    unliftable: 'Unliftable',
  };
  const SLOT_NAMES = {
    none: 'No slot',
    head: 'Head',
    face: 'Face',
    neck: 'Neck',
    torso: 'Torso',
    hands: 'Hands',
    held1: 'One hand',
    held2: 'Two hands',
    waist: 'Waist',
    legs: 'Legs',
    feet: 'Feet',
    ring: 'Ring',
    other: 'Other',
    arms: 'Arms',
    back: 'Back',
    eyes: 'Eyes',
    ears: 'Ears',
    cape: 'Cape',
    wrist: 'Wrists',
    nipple: 'Nipple rings',
    piercing: 'Piercings',
    knees: 'Knees',
    tail: 'Tail',
  };
  const SHAPE_NAMES = { single: 'Single target', cone: 'Cone', line: 'Line', burst: 'Burst', aura: 'Aura' };
  const WHEN_NAMES = { equipped: 'When equipped', carried: 'When carried', used: 'When used' };
  const TYPE_LISTS = [
    ['resist', 'Resists', 'Resist'],
    ['vuln', 'Vulnerable to', 'Vulnerable'],
    ['immune', 'Immune to', 'Immune'],
  ];
  // Every benefit kind's name, including the ones on no d6 table (X5: '+X Hotlist slots')
  const BENEFIT_NAMES = Object.assign({}, L.BENEFIT_NAMES);
  const tierOf = (id) => L.TIERS.find((t) => t.id === id) || null;

  function blank(kind) {
    if (kind === 'monsters') {
      const stats = {};
      L.STATS.forEach((s) => {
        stats[s] = 1;
      });
      return {
        v: 1,
        name: '',
        where: '',
        kind: 'mob',
        size: 4,
        type: '',
        level: 1,
        hb: { slots: 1, each: 1 },
        dr: { n: 0, f: false },
        surprise: { n: 0, f: false },
        evade: { n: 0, f: false },
        move: { ft: 30, step: false, note: '' },
        stats,
        resist: [],
        vuln: [],
        immune: [],
        attacks: [],
        special: [],
        loot: '',
        description: '',
      };
    }
    if (kind === 'items') {
      return {
        v: 1,
        name: '',
        kind: 'gear',
        tier: 'bronze',
        slot: 'none',
        dr: 0,
        benefits: [],
        uses: 0,
        description: '',
      };
    }
    if (kind === 'encounters') {
      return { v: 1, name: '', floor: 1, threat: 'moderate', status: 'ready', entries: [], notes: '' };
    }
    return { v: 1, name: '', tier: '', entries: [] };
  }
  const blankWeapon = () => ({ skill: '', stat: 'STR', dmgStat: '', die: '', type: '', range: '', reminders: [] });
  // Spec W2-A: an item's optional "When used" effect. The form keeps every field; the record holds only those the
  // effect uses (none at all when the effect is None)
  const blankUse = () => ({
    effect: '',
    dice: '',
    damageType: '',
    targets: '',
    area: false,
    debuff: '',
    rounds: undefined,
    rank: undefined,
  });
  const USE_EFFECTS = [
    ['', 'None'],
    ['heal', 'Heal'],
    ['mana', 'Mana'],
    ['damage', 'Damage'],
    ['debuff', 'Debuff'],
  ];
  const USE_TARGETS = [
    ['self', 'Self only'],
    ['allies', 'Self or another crawler'],
    ['enemies', 'Enemies'],
    ['any', 'Anyone'],
  ];
  const useTargetsDefault = (effect) => (effect === 'heal' || effect === 'mana' ? 'allies' : 'enemies');
  const useDebuffs = () => (typeof DCCEffects === 'object' && DCCEffects ? DCCEffects.CATALOGUE : []);
  /** The record's `use` from the form, or undefined for None. */
  function useRecord(u, kind) {
    if (!u || !u.effect) return undefined;
    const e = u.effect,
      out = { effect: e, targets: u.targets || useTargetsDefault(e) };
    if (e !== 'debuff') out.dice = String(u.dice || '').trim();
    if (e === 'damage' && String(u.damageType || '').trim()) out.damageType = String(u.damageType).trim();
    if (e === 'damage' || e === 'debuff') out.area = !!u.area;
    if (e === 'debuff') {
      out.debuff = u.debuff || (useDebuffs()[0] || {}).id || '';
      if (u.rounds !== undefined) out.rounds = u.rounds;
    }
    // W2-D AC2: a damage scroll's cast rank (left out when blank: rank 1)
    if (e === 'damage' && kind === 'scroll' && u.rank !== undefined) out.rank = u.rank;
    return out;
  }
  /** The one-line summary of an item's `use` (spec W2-A AC2): "heal 2d4", "1d4 piercing · area", "blind 1 rd". */
  function useLine(u) {
    if (!u || typeof u !== 'object' || !u.effect) return '';
    const e = u.effect;
    let t = '';
    if (e === 'heal' || e === 'mana') t = e + ' ' + (u.dice || '?');
    else if (e === 'damage') t = (u.dice || '?') + (u.damageType ? ' ' + String(u.damageType).toLowerCase() : '');
    else if (e === 'debuff') {
      const d = useDebuffs().find((x) => x.id === u.debuff);
      t = (d ? d.name : u.debuff || 'debuff').toLowerCase() + (u.rounds ? ' ' + u.rounds + ' rd' : '');
    } else return '';
    return t + (u.area ? ' · area' : '') + (u.rank ? ' · rank ' + u.rank : '');
  }

  /** An editor: the record being edited (draft), its id and version once saved, and the form's own state. */
  function newEd(kind, prev) {
    const x = prev ? prev.x : {};
    return {
      id: null,
      version: 0,
      draft: blank(kind),
      weapon: blankWeapon(),
      use: blankUse(),
      chip: { resist: '', vuln: '', immune: '', rem: '' },
      del: false,
      imp: false,
      impText: '',
      impErr: '',
      share: false,
      busy: false,
      rolled: '',
      result: null,
      pick: '',
      // view settings kept across records: the preview Floor, party size and bestiary search
      x: { floor: x.floor || 1, party: x.party === undefined ? 4 : x.party, search: x.search || '' },
    };
  }
  /** Puts a validated record into an editor's form shape. */
  function load(kind, ed, value) {
    const v = clone(value);
    if (kind === 'items') {
      ed.weapon = v.weapon ? v.weapon : blankWeapon();
      delete v.weapon;
      ed.use = Object.assign(blankUse(), v.use || {});
      ed.use.area = !!ed.use.area;
      if (ed.use.dice === undefined) ed.use.dice = '';
      delete v.use;
      v.benefits = (v.benefits || []).map((b) => ({
        kind: b.kind,
        stat: b.stat || '',
        skill: b.skill || '',
        text: b.text || '',
        x: b.x === undefined || b.x === 0 ? '' : String(b.x),
        when: b.when || 'equipped',
      }));
    }
    ed.draft = v;
  }
  /** The record the form holds now (input to the validator; may be invalid). */
  function record(kind, ed) {
    if (kind !== 'items') return ed.draft;
    const d = ed.draft;
    const r = Object.assign({}, d, {
      benefits: d.benefits.map((b) => {
        const out = { kind: b.kind, when: b.when };
        ['stat', 'skill', 'text'].forEach((k) => {
          if (b[k].trim() !== '') out[k] = b[k];
        });
        const x = b.x.trim().replace(MINUS, '-');
        if (x !== '') out.x = /^[+-]?\d{1,3}$/.test(x) ? Number(x) : x;
        return out;
      }),
    });
    if (d.kind === 'weapon') r.weapon = ed.weapon;
    const use = useRecord(ed.use, d.kind);
    if (use) r.use = use;
    return r;
  }
  const check = (kind, ed) => VALIDATE[kind](record(kind, ed));

  const S = {
    tab: 'monsters',
    lists: { monsters: [], items: [], encounters: [], loot: [] },
    loaded: { monsters: false, items: false, encounters: false, loot: false },
    error: '',
    dmOnly: false,
    rng: Math.random,
    ed: {},
  };
  TABS.forEach((t) => {
    S.ed[t.id] = newEd(t.id);
  });

  // ---------------------------------------------------------------- plain-word reasons (spec L2-AC2)
  const LABELS = {
    name: 'Name',
    where: 'Where',
    type: 'Type',
    kind: 'Kind',
    size: 'Size',
    level: 'Level',
    'hb.slots': 'Health Bar slots',
    'hb.each': 'Slot value',
    'dr.n': 'DR',
    'surprise.n': 'Surprise',
    'evade.n': 'Evade',
    'move.ft': 'Move',
    'move.note': 'Move note',
    loot: 'Loot',
    'hit.n': 'To hit',
    dmg: 'Damage',
    shape: 'Shape',
    range: 'Range',
    debuff: 'Debuff',
    text: 'Text',
    tier: 'Loot tier',
    slot: 'Gear slot',
    dr: 'DR',
    uses: 'Uses',
    description: 'Description',
    aiText: 'System AI says',
    skill: 'Skill',
    stat: 'Stat',
    dmgStat: 'Stat to damage',
    die: 'Base die',
    x: 'Amount',
    when: 'When',
    floor: 'Floor',
    threat: 'Threat',
    notes: 'Notes',
    count: 'Count',
    weight: 'Weight',
    monsterId: 'Monster',
    'use.effect': 'When used: effect',
    'use.dice': 'When used: dice',
    'use.damageType': 'When used: damage type',
    'use.targets': 'When used: targets',
    'use.area': 'When used: area',
    'use.debuff': 'When used: debuff',
    'use.rounds': 'When used: rounds',
    'rest.short': 'Rest effect: short rest',
    'rest.long': 'Rest effect: long rest',
    'rest.day': 'Rest effect: full day',
    'rest.when': 'Rest effect: works when',
    'rest.who': 'Rest effect: who',
  };
  const RANGES = {
    size: [1, 8],
    level: [0, 50],
    'hb.slots': [1, 40],
    'hb.each': [1, 20],
    'dr.n': [0, 40],
    'surprise.n': [0, 40],
    'evade.n': [0, 40],
    'hit.n': [0, 40],
    'move.ft': [0, 300],
    stat: [1, 20],
    dr: [0, 20],
    uses: [0, 99],
    x: [-99, 99],
    floor: [1, 99],
    count: [1, 20],
    weight: [1, 100],
    'use.rounds': [0, 99],
  };
  const LONG = { name: 60, loot: 500, text: 500, description: 500, aiText: 500, notes: 1000 };
  const LISTS = {
    attacks: 'Attack',
    special: 'Special rule',
    benefits: 'Benefit',
    reminders: 'Reminder',
    resist: 'Resist',
    vuln: 'Vulnerable',
    immune: 'Immune',
  };
  const fmtNum = (n) => (n < 0 ? MINUS + -n : String(n));
  function at(obj, segs) {
    let v = obj;
    for (const s of segs) v = v !== null && typeof v === 'object' ? v[s] : undefined;
    return v;
  }
  function reason(kind, e, rec) {
    const segs = e.path === '' ? [] : e.path.split('.');
    let pre = '';
    let rest = segs.filter((s) => s !== 'weapon');
    for (let i = 0; i < rest.length - 1; i++) {
      const list = rest[i] === 'entries' ? (kind === 'loot' ? 'Entry' : 'Monster') : LISTS[rest[i]];
      if (list && /^\d+$/.test(rest[i + 1])) {
        pre = list + ' ' + (Number(rest[i + 1]) + 1);
        rest = rest.slice(i + 2);
        break;
      }
    }
    let key = rest.join('.');
    if (/^stats\.(STR|INT|CON|DEX|CHA)$/.test(key)) key = 'stat:' + rest[1];
    const inAttack = pre.indexOf('Attack') === 0;
    let label = key.indexOf('stat:') === 0 ? key.slice(5) : LABELS[key] || key;
    if (key === 'type') label = inAttack || segs[0] === 'weapon' ? 'Damage type' : 'Type';
    const lead = (t) => (pre ? pre + ': ' + t : t);
    switch (e.code) {
      case 'dice':
        if (key === 'use.dice') return 'When used: dice needs dice, like 2d4 or 1d6+2';
        if (key === 'die') return 'Base die needs dice, like 1d8 or 2d6';
        return lead('Damage needs dice and a bonus, like 1d6+2 or 2d8');
      case 'required':
        if (key === 'use.dice') return 'When used: dice needs dice, like 2d4 or 1d6+2';
        if (key === 'dmg') return lead('Damage needs dice and a bonus, like 1d6+2 or 2d8');
        if (key === 'die') return 'Base die needs dice, like 1d8 or 2d6';
        if (key === 'name') return pre ? pre + ' needs a name' : 'Give it a name';
        if (key === 'kind') return kind === 'items' ? 'Pick what kind of item it is' : 'Pick a kind';
        if (key === 'tier') return 'Pick a loot tier';
        if (key === 'threat') return 'Pick a threat';
        if (key === 'stat') return 'Pick the stat to hit with';
        if (key === '' && pre) return lead('it is empty');
        return lead(label + ' is needed');
      case 'type':
        if (key === 'x') return lead('the amount is a whole number like 2 or ' + MINUS + '1, or a percent like 10%');
        return lead(label + ' needs a whole number');
      case 'range': {
        const r = RANGES[key.indexOf('stat:') === 0 ? 'stat' : key];
        return lead(r ? label + ' goes from ' + fmtNum(r[0]) + ' to ' + fmtNum(r[1]) : label + ' is out of range');
      }
      case 'length': {
        const cap = kind === 'monsters' && key === 'description' ? L.LIMITS.description : LONG[key] || 40;
        return lead((key === '' ? 'It' : label) + ' is too long: at most ' + cap.toLocaleString('en') + ' characters');
      }
      case 'enum':
        return lead('Pick a ' + label.toLowerCase());
      case 'duplicate':
        return '"' + String(at(rec, segs)) + '" is listed twice across resist, vulnerable and immune';
      case 'too_many': {
        if (key === 'benefits') {
          const t = tierOf(rec.tier);
          const n = t ? t.benefits : 0;
          const extra = (rec.benefits || []).length - n;
          return (t ? t.name : 'This tier') + ' allows ' + plural(n, 'benefit') + ': remove ' + extra;
        }
        if (kind === 'encounters' && key === 'entries')
          return 'At most 12 different monsters and 40 mobs in one encounter';
        if (kind === 'loot' && key === 'entries') return 'At most 50 entries in a loot table';
        return 'Too many in ' + (LISTS[key] || label).toLowerCase() + ': at most 8';
      }
      default:
        return lead((label || 'Something') + ' is not valid');
    }
  }
  function reasons(kind, errors, rec) {
    const out = [];
    errors.forEach((e) => {
      const r = reason(kind, e, rec);
      if (out.indexOf(r) < 0) out.push(r);
    });
    return out;
  }

  // ---------------------------------------------------------------- failures (spec N5: never silent)
  const LIMITS = { monsters: 500, items: 1000, encounters: 200, loot: 100 };
  function why(kind, r) {
    switch (r.code) {
      case 'storage':
        return "this device's storage is full or blocked";
      case 'network':
        return "the table server couldn't be reached";
      case 'stale':
        return 'it was changed somewhere else since you opened it; open it again from the list to get the latest';
      case 'limit':
        return 'the library is full (at most ' + LIMITS[kind] + ' ' + TAB[kind].many + ')';
      case 'not_found':
        return 'it no longer exists; it may have been deleted somewhere else';
      case 'invalid':
        return 'the record was refused as not valid';
      default:
        return 'the table server answered with an error' + (r.status ? ' (' + r.status + ')' : '');
    }
  }
  function failed(action, kind, r) {
    const t = TAB[kind];
    if (action === 'load') S.error = "Couldn't load your " + t.many + ': ' + why(kind, r) + '.';
    else if (action === 'delete') S.error = 'Not deleted: ' + why(kind, r) + '.';
    else S.error = 'Not saved: ' + why(kind, r) + '. Your changes are still in the form.';
    // The alert line sits at the top of the page; on a phone Save is far below it
    if (action !== 'load')
      toast(action === 'delete' ? 'Not deleted: see the message at the top' : 'Not saved: see the message at the top');
  }
  /** Wraps a handler so an exception or rejection shows on the page instead of the console. */
  function guard(fn) {
    return function (...args) {
      try {
        const p = fn.apply(this, args);
        if (p && typeof p.then === 'function') p.catch(oops);
      } catch (e) {
        oops();
      }
    };
  }
  function oops() {
    S.error = 'Something went wrong on this page. Nothing was lost that was saved; try again.';
    render();
  }

  // ---------------------------------------------------------------- toast
  let toastT = 0;
  function toast(t) {
    const el = document.getElementById('toast');
    el.textContent = t;
    el.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(() => {
      el.classList.remove('on');
      el.textContent = '';
    }, 2600);
  }

  // ---------------------------------------------------------------- loading and saving
  async function listAll(kind) {
    const rows = [];
    let cursor = null;
    for (let i = 0; i < 50; i++) {
      const r = await store[kind].list({ limit: 100, cursor });
      if (!r.ok) return r;
      rows.push(...r.value.items);
      cursor = r.value.cursor;
      if (!cursor) break;
    }
    return { ok: true, value: rows };
  }
  async function loadKind(kind) {
    const r = await listAll(kind);
    S.loaded[kind] = true;
    if (!r.ok) {
      // Spec ZC1-AC3: a 403 means the caller is not a DM; the page shows one notice, not an editor and an error
      if (r.status === 403) S.dmOnly = true;
      else failed('load', kind, r);
      return;
    }
    S.lists[kind] = r.value;
  }
  async function loadAll() {
    await Promise.all(TABS.map((t) => loadKind(t.id)));
    render();
  }

  async function save(kind) {
    const ed = S.ed[kind];
    const v = check(kind, ed);
    if (!v.ok || ed.busy) return;
    ed.busy = true;
    render();
    const r = ed.id ? await store[kind].update(ed.id, v.value, ed.version) : await store[kind].create(v.value);
    ed.busy = false;
    if (!r.ok) {
      failed('save', kind, r);
      render();
      return;
    }
    ed.id = r.value.id;
    ed.version = r.value.version;
    ed.del = false;
    // Edits typed while the save was on its way stay in the form; otherwise the form shows the stored record.
    const now = check(kind, ed);
    const edited = !now.ok || JSON.stringify(now.value) !== JSON.stringify(v.value);
    if (!edited) load(kind, ed, r.value.value === undefined ? v.value : r.value.value);
    S.lists[kind] = [r.value].concat(S.lists[kind].filter((x) => x.id !== r.value.id));
    S.error = '';
    toast('Saved');
    render();
  }
  // Spec Z4-AC1: the approve pop-up names the record; Approve deletes it as before
  async function askRemove(kind, rec) {
    const t = TAB[kind];
    const ed = S.ed[kind];
    if (!ed.id || ed.busy) return;
    const name = String((rec && rec.name) || '').trim() || 'this ' + t.one;
    const ok = await DCCConfirm.ask({
      title: 'Delete ' + name + '?',
      lines: ['This ' + t.one + ' is deleted from your library for good. This cannot be undone.'],
      approveTid: t.p + '-delete-confirm',
      cancelTid: t.p + '-delete-cancel',
    });
    if (ok && S.ed[kind] === ed && ed.id) remove(kind);
  }
  async function remove(kind) {
    const ed = S.ed[kind];
    const id = ed.id;
    ed.busy = true;
    ed.del = true;
    render();
    const r = await store[kind].remove(id);
    ed.busy = false;
    ed.del = false;
    if (!r.ok) {
      failed('delete', kind, r);
      render();
      return;
    }
    S.lists[kind] = S.lists[kind].filter((x) => x.id !== id);
    S.ed[kind] = newEd(kind, ed);
    S.error = '';
    toast('Deleted');
    render(TAB[kind].p + '-new');
  }
  // "Start fight" (spec M4-AC5): the Library can't know which party is open, so it leaves the encounter for the
  // tracker the GM last opened (the path that page noted, checked here so it can only be this site's tracker, a
  // party page or a DM board, spec ZA4-AC2: no open redirect), else /run/ on the table (API store) and /tracker/ on the
  // demo. The page selects it on its board; nothing starts by itself.
  const TRACKER_PATH = /^\/(tracker\/|[pb]\/[0-9a-f]{64})$/;
  function trackerPath() {
    let p = null;
    try {
      p = storage ? storage.getItem('dcc.combat.tracker') : null;
    } catch (e) {}
    return typeof p === 'string' && TRACKER_PATH.test(p) ? p : mode === 'api' ? '/run/' : '/tracker/';
  }
  // ZB4-AC7: on the table, the games the caller runs (GET /api/me, newest first), read once when first needed.
  // Resolves to [{ id, name }] (64-hex ids only), or null when /api/me can't be read.
  const PARTY_ID = /^[0-9a-f]{64}$/;
  let runsP = null;
  function myRuns() {
    if (!runsP) {
      runsP = window
        .fetch('/api/me', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : null))
        .then((me) =>
          me && Array.isArray(me.parties)
            ? me.parties
                .filter((p) => p && p.role === 'gm' && PARTY_ID.test(String(p.id)))
                .map((p) => ({ id: String(p.id), name: String(p.name || 'Game') }))
            : null,
        )
        .catch(() => null)
        .then((runs) => {
          if (!runs) runsP = null; // try again on the next press
          return runs;
        });
    }
    return runsP;
  }
  /** The game the caller opened last, among `runs`: the board or party page the tracker noted, else dccParty.last. */
  function lastRun(runs) {
    const has = (id) => runs.some((r) => r.id === id);
    let p = null;
    try {
      p = storage ? storage.getItem('dcc.combat.tracker') : null;
    } catch (e) {}
    const m = typeof p === 'string' ? /^\/[pb]\/([0-9a-f]{64})$/.exec(p) : null;
    if (m && has(m[1])) return m[1];
    try {
      const v = JSON.parse(storage ? storage.getItem('dccParty.last') : 'null');
      if (v && typeof v.id === 'string' && has(v.id)) return v.id;
    } catch (e) {}
    return runs[0].id;
  }
  function handOver(id) {
    try {
      storage.setItem('dcc.combat.pending', JSON.stringify({ encounterId: id, at: Date.now() }));
    } catch (e) {
      S.error = 'This browser won’t let the Library hand the encounter to the tracker (storage is blocked).';
      render();
      return false;
    }
    return true;
  }
  function openBoard(partyId) {
    // Only a 64-hex id from the caller's own /api/me answer reaches the address (no open redirect).
    if (typeof partyId !== 'string' || !/^[0-9a-f]{64}$/.test(partyId)) return;
    window.location.assign('/b/' + partyId);
  }
  async function startFight(id) {
    const ed = S.ed.encounters;
    if (mode === 'api') {
      const runs = await myRuns();
      if (runs && runs.length > 1) {
        ed.fightPick = { encounterId: id, runs, chosen: lastRun(runs) };
        render('lib-fight-game');
        return;
      }
      if (runs && runs.length === 1) {
        if (handOver(id)) openBoard(runs[0].id);
        return;
      }
    }
    if (handOver(id)) window.location.assign(trackerPath());
  }
  function fightGo() {
    const pick = S.ed.encounters.fightPick;
    if (!pick) return;
    const hit = pick.runs.filter((r) => r.id === pick.chosen)[0];
    if (!hit) return;
    if (handOver(pick.encounterId)) openBoard(hit.id);
  }
  function open(kind, row) {
    const ed = newEd(kind, S.ed[kind]);
    ed.id = row.id;
    ed.version = row.version;
    load(kind, ed, row.value);
    S.ed[kind] = ed;
    render(TAB[kind].p + '-name');
  }
  function fresh(kind) {
    S.ed[kind] = newEd(kind, S.ed[kind]);
    render(TAB[kind].p + '-name');
  }
  function importCode(kind) {
    const t = TAB[kind];
    const ed = S.ed[kind];
    const r = L.decode(ed.impText.trim());
    const NAMES = { monster: 'a monster', item: 'an item', encounter: 'an encounter' };
    const PREFIX = { monster: 'DMN1.', item: 'DIT1.', encounter: 'DEN1.' };
    if (!r.ok) {
      ed.impErr =
        r.code === 'prefix'
          ? 'That is not ' + NAMES[t.code] + ' share code: those start with ' + PREFIX[t.code]
          : r.code === 'too_big'
            ? 'That code is too long to be a share code.'
            : 'That code is damaged or does not hold a valid ' + t.one + '.';
    } else if (r.kind !== t.code) {
      ed.impErr = 'That is ' + NAMES[r.kind] + ' code: import it on its own tab.';
    } else {
      const next = newEd(kind, ed);
      load(kind, next, r.value);
      S.ed[kind] = next;
      toast('Imported: not saved yet');
      render(t.p + '-name');
      return;
    }
    render(t.p + '-import-text');
  }
  function share(kind) {
    const ed = S.ed[kind];
    const v = check(kind, ed);
    if (!v.ok) return;
    ed.share = true;
    render();
    const ta = document.querySelector('[data-testid="' + TAB[kind].p + '-share-code"]');
    const code = ta.value;
    let ok = false;
    try {
      ta.focus();
      ta.select();
      ok = document.execCommand('copy');
    } catch (e) {}
    if (ok) toast('Copied');
    else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(
        () => toast('Copied'),
        () => toast('Select the code and copy it'),
      );
    } else toast('Select the code and copy it');
  }

  // ---------------------------------------------------------------- rendering
  let parts = [];
  /** A part of the view redrawn on every input event (spec: the preview re-renders on input). Holds no text input. */
  function part(fn, cls) {
    const box = h('div', { cls: cls || 'part' });
    const run = () => {
      box.replaceChildren();
      add(box, [fn()]);
    };
    parts.push(run);
    run();
    return box;
  }
  function live() {
    parts.forEach((run) => run());
  }
  function focusKey() {
    const a = document.activeElement;
    if (!a || !a.dataset || !a.dataset.testid) return null;
    const host = a.parentElement ? a.parentElement.closest('[data-index],[data-id]') : null;
    let sel = null;
    try {
      if (typeof a.selectionStart === 'number') sel = [a.selectionStart, a.selectionEnd];
    } catch (e) {}
    return { tid: a.dataset.testid, host: host ? host.dataset.index || 'id:' + host.dataset.id : null, sel };
  }
  function restoreFocus(k) {
    if (!k) return false;
    const els = document.querySelectorAll('[data-testid="' + k.tid + '"]');
    for (const el of els) {
      const host = el.parentElement ? el.parentElement.closest('[data-index],[data-id]') : null;
      const hk = host ? host.dataset.index || 'id:' + host.dataset.id : null;
      if (hk === k.host && !el.disabled) {
        el.focus();
        try {
          if (k.sel && typeof el.selectionStart === 'number') el.setSelectionRange(k.sel[0], k.sel[1]);
        } catch (e) {}
        return true;
      }
    }
    return false;
  }
  /** Redraws the page, keeping the focused control (or focusing `then`, a testid, when given). */
  function render(then) {
    const k = focusKey();
    parts = [];
    if (S.dmOnly) {
      document.getElementById('tabs').parentNode.hidden = true;
      document.getElementById('pack').hidden = true;
      document.getElementById('err').replaceChildren();
      document
        .getElementById('main')
        .replaceChildren(
          h(
            'section',
            { tid: 'lib-dm-only', cls: 'card', attrs: { role: 'status' } },
            h('p', { text: 'The DM library is for DMs.' }),
            h('a', { tid: 'lib-dm-only-home', cls: 'btn', attrs: { href: '/' }, text: 'Back to the front page' }),
          ),
        );
      renderMode();
      return;
    }
    renderTabs();
    renderMode();
    renderPack();
    renderError();
    const main = document.getElementById('main');
    main.replaceChildren(VIEWS[S.tab]());
    // While a save or delete is on its way the form is locked, so nothing typed meanwhile is lost to the re-render
    // that follows the answer (a fieldset's disabled reaches every control inside it).
    if (S.ed[S.tab] && S.ed[S.tab].busy) main.querySelectorAll('fieldset.sec').forEach((f) => (f.disabled = true));
    const target = then ? { tid: then, host: null, sel: null } : null;
    if (!(target && restoreFocus(target))) restoreFocus(k);
  }
  function renderMode() {
    const el = document.getElementById('store-mode');
    // ZB5-AC6: on the table the header carries the site brand and no store chip; the demo keeps "This device"
    el.textContent = mode === 'api' ? 'Table' : 'This device';
    el.title = mode === 'api' ? 'Saved to your table library' : 'Saved in this browser only';
    el.hidden = mode === 'api';
    DCCLogout.known(mode === 'api');
    DCCLogout.place(el.closest('header'));
  }
  function renderError() {
    const box = document.getElementById('err');
    box.replaceChildren();
    if (S.error) {
      box.append(
        h(
          'div',
          { cls: 'errline' },
          h('p', { tid: 'save-error', attrs: { role: 'alert' }, text: S.error }),
          btn('Dismiss', {
            tid: 'save-error-dismiss',
            cls: 'sm',
            click: () => {
              S.error = '';
              render();
            },
          }),
        ),
      );
    }
  }
  // ---------------------------------------------------------------- the sample pack (spec X4-AC2)
  const PACK = typeof DCCPack === 'object' && DCCPack ? DCCPack : null;
  const packUi = { open: false, busy: false, result: '' };
  function packCount(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }
  function renderPack() {
    const box = document.getElementById('pack');
    if (!box) return;
    box.replaceChildren();
    if (!PACK) return;
    box.append(
      btn(packUi.open ? 'Close the sample pack' : 'Sample pack', {
        tid: 'pack-open',
        cls: packUi.open ? '' : 'gold',
        attrs: { 'aria-expanded': packUi.open ? 'true' : 'false', 'aria-controls': 'pack-card' },
        click: () => {
          packUi.open = !packUi.open;
          render('pack-open');
        },
      }),
    );
    if (!packUi.open) return;
    const spells = PACK.items.filter((e) => (e.value.benefits || []).some((b) => b.kind === 'spell')).length;
    box.append(
      h(
        'section',
        { tid: 'pack-card', cls: 'card packcard', attrs: { id: 'pack-card', 'aria-labelledby': 'pack-h' } },
        h('h2', { attrs: { id: 'pack-h' }, text: 'Add the sample pack' }),
        h('p', {
          text:
            'Original content written for these tools, for Floors 1 and 2: nothing from the books. Adding it copies it ' +
            'into your own library as ordinary records you can edit or delete. Anything with the same name you already have is skipped.',
        }),
        h(
          'ul',
          { tid: 'pack-contents' },
          h('li', { text: packCount(PACK.monsters.length, 'monster', 'monsters') }),
          h('li', {
            text:
              packCount(PACK.items.length, 'item', 'items') +
              (spells ? ' (' + packCount(spells, 'carries a spell', 'carry spells') + ')' : ''),
          }),
          h('li', { text: packCount(PACK.encounters.length, 'encounter', 'encounters') }),
          h('li', { text: packCount(PACK.loot.length, 'loot table', 'loot tables') }),
        ),
        h(
          'div',
          { cls: 'row' },
          btn(packUi.busy ? 'Adding…' : 'Add to my library', {
            tid: 'pack-add',
            cls: 'pri',
            disabled: packUi.busy,
            click: addPack,
          }),
        ),
        packUi.result
          ? h('p', { tid: 'pack-result', cls: 'result', attrs: { role: 'status' }, text: packUi.result })
          : null,
      ),
    );
  }
  async function addPack() {
    if (packUi.busy) return;
    packUi.busy = true;
    packUi.result = '';
    render('pack-add');
    let res = null;
    try {
      res = await PACK.addTo(store);
    } catch (e) {
      const kind = e && TAB[e.kind] ? e.kind : 'items';
      S.error = 'Sample pack not added: ' + why(kind, { code: (e && e.code) || 'server' }) + '.';
      const a = e && e.added;
      if (a) {
        const n = a.monsters + a.items + a.encounters + a.loot;
        if (n) S.error += ' ' + n + ' records were added before that.';
      }
    }
    packUi.busy = false;
    if (res) {
      const n = res.added.monsters + res.added.items + res.added.encounters + res.added.loot;
      packUi.result = 'Added ' + n + ', skipped ' + res.skipped;
      S.error = '';
      toast('Sample pack added');
    }
    await Promise.all(TABS.map((t) => loadKind(t.id)));
    render('pack-add');
  }

  function renderTabs() {
    const bar = document.getElementById('tabs');
    bar.replaceChildren(
      ...TABS.map((t, i) =>
        h(
          'button',
          {
            tid: 'tab-' + t.id,
            attrs: {
              type: 'button',
              role: 'tab',
              id: 'tab-' + t.id,
              'aria-selected': S.tab === t.id ? 'true' : 'false',
              'aria-controls': 'view-' + t.id,
              tabindex: S.tab === t.id ? '0' : '-1',
            },
            on: {
              click: () => {
                S.tab = t.id;
                render();
              },
              keydown: (e) => {
                const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                if (!d) return;
                e.preventDefault();
                S.tab = TABS[(i + d + TABS.length) % TABS.length].id;
                render('tab-' + S.tab);
              },
            },
          },
          t.label,
        ),
      ),
    );
  }

  // ---------------------------------------------------------------- shared view parts
  function rowLine(kind, v) {
    if (kind === 'monsters') {
      const a = L.atFloor(v, 1);
      return [KIND_NAMES[a.kind] || cap(a.kind), 'Level ' + a.level, 'HB ' + a.slots + '×' + a.slotValue].join(' · ');
    }
    if (kind === 'items') {
      const t = tierOf(v.tier);
      const u = useLine(v.use);
      return ((t ? t.name + ' ' : '') + (ITEM_KIND_NAMES[v.kind] || '').toLowerCase()).trim() + (u ? ' · ' + u : '');
    }
    if (kind === 'encounters') {
      const mobs = (v.entries || []).reduce((n, e) => n + (Number.isInteger(e.count) ? e.count : 0), 0);
      return [cap(v.threat), 'Floor ' + v.floor, plural(mobs, 'mob')].join(' · ');
    }
    const t = tierOf(v.tier);
    return [t ? t.name : 'Any tier', plural((v.entries || []).length, 'entry', 'entries')].join(' · ');
  }
  function listCard(kind) {
    const t = TAB[kind];
    const ed = S.ed[kind];
    const rows = S.lists[kind];
    return h(
      'section',
      { cls: 'card', attrs: { 'aria-labelledby': t.p + '-count' } },
      h(
        'div',
        { cls: 'h4' },
        h('h2', { tid: t.p + '-count', attrs: { id: t.p + '-count' }, text: t.count + ' · ' + rows.length }),
        btn('+ New', { tid: t.p + '-new', cls: 'gold', label: 'New ' + t.one, click: () => fresh(kind) }),
      ),
      !S.loaded[kind]
        ? h('p', { cls: 'mut sm', text: 'Loading…' })
        : rows.length === 0
          ? h(
              'div',
              { tid: t.p + '-empty', cls: 'empty' },
              h('p', { text: 'No ' + t.many + ' yet. Make one, or load the Sample pack.' }),
              btn('Create your first ' + t.one, { tid: t.p + '-empty-new', cls: 'pri', click: () => fresh(kind) }),
            )
          : h(
              'div',
              { cls: 'ls' },
              rows.map((r) =>
                h(
                  'button',
                  {
                    tid: t.p + '-row',
                    cls: 'li',
                    attrs: { type: 'button', 'data-id': r.id, 'aria-current': ed.id === r.id ? 'true' : null },
                    on: { click: guard(() => open(kind, r)) },
                  },
                  h(
                    'span',
                    null,
                    h('b', { text: r.value && typeof r.value.name === 'string' ? r.value.name : '' }),
                    h('span', { cls: 'mut sm', text: rowLine(kind, r.value || {}) }),
                  ),
                  h('span', { cls: 'r', attrs: { 'aria-hidden': 'true' }, text: '›' }),
                ),
              ),
            ),
      t.code ? importBox(kind) : null,
    );
  }
  function importBox(kind) {
    const t = TAB[kind];
    const ed = S.ed[kind];
    return h(
      'div',
      { cls: 'imp' },
      btn('Import a share code', {
        tid: t.p + '-import-open',
        cls: 'ghost',
        attrs: { 'aria-expanded': ed.imp ? 'true' : 'false' },
        click: () => {
          ed.imp = !ed.imp;
          ed.impErr = '';
          render(ed.imp ? t.p + '-import-text' : null);
        },
      }),
      ed.imp
        ? [
            fld(
              'Paste a ' + t.one + ' share code',
              area(
                t.p + '-import-text',
                ed.impText,
                (v) => {
                  ed.impText = v;
                },
                {
                  code: true,
                  quiet: true,
                  cls: 'code',
                  placeholder: { monster: 'DMN1.…', item: 'DIT1.…', encounter: 'DEN1.…' }[t.code],
                },
              ),
            ),
            btn('Import into the form', { tid: t.p + '-import-go', cls: 'pri', click: () => importCode(kind) }),
            ed.impErr
              ? h('p', { tid: t.p + '-import-error', cls: 'msg', attrs: { role: 'alert' }, text: ed.impErr })
              : null,
          ]
        : null,
    );
  }
  /** Save, the reasons it can't, share and delete: redrawn on every input. */
  function actions(kind) {
    const t = TAB[kind];
    return part(() => {
      const ed = S.ed[kind];
      const rec = record(kind, ed);
      const v = VALIDATE[kind](rec);
      const code = t.code && v.ok ? L.encode(t.code, v.value) : null;
      return [
        v.ok
          ? null
          : h(
              'div',
              { tid: t.p + '-invalid', cls: 'msg', attrs: { id: t.p + '-why' } },
              h('b', { text: 'Not ready to save' }),
              reasons(kind, v.errors, rec).map((line) => h('div', { text: line })),
            ),
        h(
          'div',
          { cls: 'row acts' },
          btn(kind === 'encounters' ? 'Save for later' : 'Save', {
            tid: t.p + '-save',
            cls: 'pri grow',
            disabled: !v.ok || ed.busy,
            attrs: { 'aria-describedby': v.ok ? null : t.p + '-why' },
            click: () => save(kind),
          }),
          code ? btn('Copy share code', { tid: t.p + '-share', click: () => share(kind) }) : null,
          // Spec Z4-AC1: Delete opens the approve pop-up (DCCConfirm); Approve and Cancel keep the old testids
          ed.id
            ? btn(ed.busy && ed.del ? 'Deleting…' : 'Delete', {
                tid: t.p + '-delete',
                cls: 'warn',
                disabled: ed.busy,
                click: () => askRemove(kind, rec),
              })
            : null,
        ),
        // Q decisions: a record whose code would pass 8 KiB has no code, and the page says so
        t.code && v.ok && !code
          ? h('p', {
              tid: t.p + '-share-none',
              cls: 'sm mut',
              text: 'Too big for a share code (over 8 KiB). Shorten the description to share it.',
            })
          : null,
        code && ed.share
          ? fld(
              'Share code (anyone can import it)',
              area(t.p + '-share-code', code, null, { code: true, readonly: true, cls: 'code' }),
            )
          : null,
      ];
    }, 'stack');
  }
  function formHead(kind) {
    const t = TAB[kind];
    const ed = S.ed[kind];
    return h(
      'div',
      { cls: 'h4' },
      h('h2', { text: (ed.id ? 'Edit ' : 'New ') + t.one }),
      ed.id ? h('span', { cls: 'ch', text: 'Saved' }) : h('span', { cls: 'ch ty', text: 'Not saved yet' }),
    );
  }
  function seg(items, cls) {
    return h('div', { cls: 'seg ' + (cls || ''), attrs: { role: 'group' } }, items);
  }
  function section(title, ...kids) {
    return h('fieldset', { cls: 'sec' }, h('legend', { text: title }), kids);
  }
  /** Removable chips with their own input and Add button (resist/vuln/immune, weapon reminders). */
  function chips(pfx, label, list, ed, chipKey, max) {
    const doAdd = () => {
      const v = ed.chip[chipKey].trim();
      if (!v || list.length >= max) return;
      list.push(v);
      ed.chip[chipKey] = '';
      render(pfx + '-input');
    };
    return h(
      'div',
      { cls: 'chipf' },
      h(
        'div',
        { cls: 'row' },
        fld(
          label,
          textIn(
            pfx + '-input',
            ed.chip[chipKey],
            (v) => {
              ed.chip[chipKey] = v;
            },
            { enter: doAdd },
          ),
          'grow',
        ),
        btn('Add', {
          tid: pfx + '-add',
          cls: 'end',
          label: 'Add to ' + label,
          disabled: list.length >= max,
          click: doAdd,
        }),
      ),
      list.length
        ? h(
            'div',
            { cls: 'chips' },
            list.map((v, i) =>
              h(
                'span',
                { tid: pfx + '-chip', cls: 'ch rmv', attrs: { 'data-index': i } },
                h('span', { text: v }),
                h('button', {
                  tid: pfx + '-remove',
                  cls: 'x',
                  attrs: { type: 'button', 'aria-label': 'Remove ' + v },
                  on: {
                    click: guard(() => {
                      list.splice(i, 1);
                      render(pfx + '-input');
                    }),
                  },
                }),
              ),
            ),
          )
        : null,
    );
  }

  // ---------------------------------------------------------------- Monsters
  function floorNumField(d, key, label) {
    return h(
      'div',
      { cls: 'fn' },
      fld(
        label,
        numIn('mon-' + key, d[key].n, (v) => (d[key].n = v), { min: 0, max: 40, blank: 'zero' }),
      ),
      toggle(
        'mon-' + key + '-f',
        '+F',
        d[key].f,
        () => {
          d[key].f = !d[key].f;
          render();
        },
        '+F: add the Floor to ' + label,
        'tg f',
      ),
    );
  }
  function monsterForm() {
    const ed = S.ed.monsters;
    const d = ed.draft;
    return h(
      'section',
      { cls: 'card form', attrs: { 'aria-label': 'Monster form' } },
      formHead('monsters'),
      section(
        'Who it is',
        fld(
          'Name',
          textIn('mon-name', d.name, (v) => (d.name = v), { placeholder: 'Brass Drone' }),
        ),
        h(
          'div',
          { cls: 'g2' },
          fld(
            'Where it lives',
            textIn('mon-where', d.where, (v) => (d.where = v), { placeholder: 'Floor 2 sewers' }),
          ),
          fld(
            'Type',
            textIn('mon-type', d.type, (v) => (d.type = v), { placeholder: 'Construct' }),
          ),
        ),
        h('div', { cls: 'lbl', attrs: { id: 'mon-kind-l' }, text: 'Kind' }),
        h(
          'div',
          { cls: 'seg', attrs: { role: 'group', 'aria-labelledby': 'mon-kind-l' } },
          L.KINDS.map((k) =>
            h(
              'button',
              {
                tid: 'mon-kind-' + k,
                attrs: { type: 'button', 'aria-pressed': d.kind === k ? 'true' : 'false' },
                on: {
                  click: guard(() => {
                    d.kind = k;
                    render();
                  }),
                },
              },
              KIND_NAMES[k],
            ),
          ),
        ),
        h(
          'div',
          { cls: 'g2' },
          fld(
            'Size',
            select(
              'mon-size',
              L.SIZES.map((s) => [String(s.n), s.n + ' · ' + s.name]),
              String(d.size),
              (v) => (d.size = Number(v)),
            ),
          ),
          fld(
            'Level',
            numIn('mon-level', d.level, (v) => (d.level = v), { min: 0, max: 50 }),
          ),
        ),
      ),
      section(
        'Health and defence',
        h(
          'div',
          { cls: 'g2' },
          fld(
            'Health Bar slots',
            numIn('mon-hb-slots', d.hb.slots, (v) => (d.hb.slots = v), { min: 1, max: 40 }),
          ),
          fld(
            'Each slot is worth',
            numIn('mon-hb-each', d.hb.each, (v) => (d.hb.each = v), { min: 1, max: 20 }),
          ),
        ),
        h('p', { cls: 'mut sm', text: '+F adds the party’s Floor when the number is shown or used.' }),
        h(
          'div',
          { cls: 'g3' },
          floorNumField(d, 'evade', 'Evade'),
          floorNumField(d, 'dr', 'DR'),
          floorNumField(d, 'surprise', 'Surprise'),
        ),
        h(
          'div',
          { cls: 'g2' },
          fld(
            'Move (feet)',
            numIn('mon-move', d.move.ft, (v) => (d.move.ft = v), { min: 0, max: 300 }),
          ),
          fld(
            'Move note',
            textIn('mon-move-note', d.move.note, (v) => (d.move.note = v), { placeholder: 'Climbs walls' }),
          ),
        ),
        toggle('mon-move-step', 'Moves by Step', d.move.step, () => {
          d.move.step = !d.move.step;
          render();
        }),
      ),
      section(
        'Stats',
        h(
          'div',
          { cls: 'statg' },
          L.STATS.map((s) =>
            h(
              'div',
              { cls: 'stat' },
              fld(
                s,
                numIn('mon-stat-' + s, d.stats[s], (v) => (d.stats[s] = v), { min: 1, max: 20 }),
              ),
              part(() =>
                h('span', {
                  tid: 'mon-mod-' + s,
                  cls: 'mod num',
                  text: 'mod ' + sg(L.statMod(Number.isFinite(d.stats[s]) ? d.stats[s] : 1)),
                }),
              ),
            ),
          ),
        ),
      ),
      section(
        'Resist, vulnerable, immune',
        h('p', { cls: 'mut sm', text: 'Damage types. Resist halves, vulnerable doubles, immune takes none.' }),
        TYPE_LISTS.map(([k, , short]) => chips('mon-' + k, short, d[k], ed, k, 8)),
      ),
      section(
        'Attacks',
        d.attacks.map((a, i) =>
          h(
            'div',
            { tid: 'mon-attack', cls: 'sub', attrs: { 'data-index': i } },
            h(
              'div',
              { cls: 'h4' },
              h('h3', { text: 'Attack ' + (i + 1) }),
              btn('Remove', {
                tid: 'mon-attack-remove',
                cls: 'sm',
                label: 'Remove attack ' + (i + 1),
                click: () => {
                  d.attacks.splice(i, 1);
                  render('mon-attack-add');
                },
              }),
            ),
            fld(
              'Name',
              textIn('mon-attack-name', a.name, (v) => (a.name = v), { placeholder: 'Grinding claw' }),
            ),
            h(
              'div',
              { cls: 'g2' },
              h(
                'div',
                { cls: 'fn' },
                fld(
                  'To hit (Evade vs)',
                  numIn('mon-attack-hit', a.hit.n, (v) => (a.hit.n = v), { min: 0, max: 40, blank: 'zero' }),
                ),
                toggle(
                  'mon-attack-hit-f',
                  '+F',
                  a.hit.f,
                  () => {
                    a.hit.f = !a.hit.f;
                    render();
                  },
                  '+F: add the Floor to attack ' + (i + 1) + ' to hit',
                  'tg f',
                ),
              ),
              h(
                'div',
                { cls: 'fn' },
                fld(
                  'Damage',
                  textIn('mon-attack-dmg', a.dmg, (v) => (a.dmg = v), { placeholder: '1d6+2' }),
                ),
                toggle(
                  'mon-attack-dmg-f',
                  '+F',
                  a.dmgF,
                  () => {
                    a.dmgF = !a.dmgF;
                    render();
                  },
                  '+F: add the Floor to attack ' + (i + 1) + ' damage',
                  'tg f',
                ),
              ),
            ),
            h(
              'div',
              { cls: 'g2' },
              fld(
                'Damage type',
                textIn('mon-attack-type', a.type, (v) => (a.type = v), { placeholder: 'Blunt' }),
              ),
              fld(
                'Shape',
                select(
                  'mon-attack-shape',
                  L.SHAPES.map((s) => [s, SHAPE_NAMES[s]]),
                  a.shape,
                  (v) => (a.shape = v),
                ),
              ),
              fld(
                'Range',
                textIn('mon-attack-range', a.range, (v) => (a.range = v), { placeholder: 'Reach' }),
              ),
              fld(
                'Debuff on Major Fail',
                textIn('mon-attack-debuff', a.debuff, (v) => (a.debuff = v), { placeholder: 'Dazed' }),
              ),
            ),
            toggle('mon-attack-splash', 'Splash', a.splash, () => {
              a.splash = !a.splash;
              render();
            }),
          ),
        ),
        btn('+ Add an attack', {
          tid: 'mon-attack-add',
          cls: 'ghost',
          disabled: d.attacks.length >= 8,
          click: () => {
            d.attacks.push({
              name: '',
              hit: { n: 0, f: false },
              dmg: '',
              dmgF: false,
              type: '',
              shape: 'single',
              range: '',
              splash: false,
              debuff: '',
            });
            render();
            focusLast('mon-attack-name');
          },
        }),
      ),
      section(
        'Special rules',
        d.special.map((s, i) =>
          h(
            'div',
            { tid: 'mon-special', cls: 'sub', attrs: { 'data-index': i } },
            h(
              'div',
              { cls: 'h4' },
              h('h3', { text: 'Rule ' + (i + 1) }),
              btn('Remove', {
                tid: 'mon-special-remove',
                cls: 'sm',
                label: 'Remove rule ' + (i + 1),
                click: () => {
                  d.special.splice(i, 1);
                  render('mon-special-add');
                },
              }),
            ),
            fld(
              'Name',
              textIn('mon-special-name', s.name, (v) => (s.name = v), { placeholder: 'Rusted plating' }),
            ),
            fld(
              'What it does',
              area('mon-special-text', s.text, (v) => (s.text = v)),
            ),
          ),
        ),
        btn('+ Add a special rule', {
          tid: 'mon-special-add',
          cls: 'ghost',
          disabled: d.special.length >= 8,
          click: () => {
            d.special.push({ name: '', text: '' });
            render();
            focusLast('mon-special-name');
          },
        }),
      ),
      section(
        'Loot',
        fld(
          'What it drops',
          area('mon-loot', d.loot, (v) => (d.loot = v)),
        ),
      ),
      // Q2-AC1: the GM's own description; GM-only, never sent to players
      section(
        'Description',
        h('p', { cls: 'sm mut', attrs: { id: 'mon-description-hint' }, text: 'Only you see this. Players never do.' }),
        fld(
          'Description',
          area('mon-description', d.description, (v) => (d.description = v), {
            rows: 6,
            placeholder: 'What it looks like, how it acts, what it wants',
          }),
        ),
      ),
      aiSection('mon', d, 'What the crawler’s interface says when they look at it'),
      actions('monsters'),
    );
  }
  /** The "System AI says" line on a preview card (X4-AC1), shown only when not empty; line breaks kept. */
  function aiPreview(tid, text) {
    const t = typeof text === 'string' ? text.trim() : '';
    return t
      ? h(
          'p',
          { cls: 'sm desc aisay', tid },
          h('span', { cls: 'aisay-l', text: 'System AI says' }),
          h('span', { text: t }),
        )
      : null;
  }
  function focusLast(tid) {
    const els = document.querySelectorAll('[data-testid="' + tid + '"]');
    if (els.length) els[els.length - 1].focus();
  }
  function monsterPreview() {
    const ed = S.ed.monsters;
    return h(
      'section',
      { cls: 'card pv', attrs: { 'aria-label': 'Preview' } },
      h(
        'div',
        { cls: 'h4' },
        h('h2', { text: 'Preview' }),
        seg(
          [1, 2].map((f) =>
            toggle(
              'mon-floor-' + f,
              'Floor ' + f,
              ed.x.floor === f,
              () => {
                ed.x.floor = f;
                render();
              },
              null,
              'fb',
            ),
          ),
          'fl',
        ),
      ),
      part(() => {
        const d = ed.draft;
        const fl = ed.x.floor;
        const v = L.atFloor(d, fl);
        const mob = L.mobFromMonster(d, fl, 0);
        const name = d.name.trim();
        const line = [
          KIND_NAMES[v.kind] || cap(v.kind),
          v.sizeName + ' (' + v.size + ')',
          v.type,
          'Level ' + v.level,
          d.where.trim(),
        ].filter(Boolean);
        const move = v.move.ft + ' ft' + (v.move.step ? ' · Step' : '') + (v.move.note ? ' · ' + v.move.note : '');
        const types = TYPE_LISTS.filter(([k]) => v[k].length).map(([k, words]) => words + ' ' + v[k].join(', '));
        return h(
          'div',
          { tid: 'mon-preview', cls: 'mcard' },
          h(
            'div',
            { cls: 'mband' },
            h('h3', { tid: 'mon-preview-name', text: name || 'Unnamed monster' }),
            h('p', { tid: 'mon-preview-line', text: line.join(' · ') }),
          ),
          h(
            'div',
            { cls: 'mbody' },
            h(
              'p',
              null,
              h('span', { cls: 'lbl', text: 'Health Bar ' }),
              h('span', { tid: 'mon-preview-health', text: plural(v.slots, 'slot') + ' of ' + v.slotValue }),
            ),
            h(
              'div',
              { cls: 'tiles' },
              [
                ['Evade', 'mon-preview-evade', v.evade],
                ['DR', 'mon-preview-dr', v.dr],
                ['Surprise', 'mon-preview-surprise', v.surprise],
                ['Move', 'mon-preview-move', move],
              ].map(([label, tid, val]) =>
                h('div', { cls: 'tile' }, h('small', { text: label }), h('b', { tid, cls: 'num', text: val })),
              ),
            ),
            h('p', {
              tid: 'mon-preview-stats',
              cls: 'num',
              text: L.STATS.map((s) => s + ' ' + v.stats[s] + ' (' + sg(v.mods[s]) + ')').join(' · '),
            }),
            types.length ? h('p', { tid: 'mon-preview-types', cls: 'sm', text: types.join(' · ') }) : null,
            v.attacks.map((a) =>
              h(
                'div',
                { tid: 'mon-preview-attack', cls: 'atk' },
                h('div', {
                  text: [a.name, 'Evade vs ' + a.hit, (a.damage + ' ' + a.type).trim(), a.range]
                    .filter(Boolean)
                    .join(' · '),
                }),
                a.debuff ? h('div', { cls: 'sm mut', text: 'Major Fail or worse: ' + a.debuff }) : null,
              ),
            ),
            v.special.map((s) =>
              h('p', { cls: 'sm', tid: 'mon-preview-special' }, h('b', { text: s.name + '. ' }), s.text),
            ),
            v.loot ? h('p', { cls: 'sm mut', tid: 'mon-preview-loot', text: 'Loot: ' + v.loot }) : null,
            v.description.trim()
              ? h('p', { cls: 'sm desc', tid: 'mon-preview-description', text: v.description.trim() })
              : null,
            aiPreview('mon-preview-aitext', v.aiText),
            h(
              'div',
              { tid: 'mon-preview-board', cls: 'board' },
              h('small', { text: 'On the combat board' }),
              h('span', {
                cls: 'pre num',
                text:
                  (mob.name || 'Unnamed') +
                  ' ' +
                  mob.letter +
                  '  ' +
                  mob.slots +
                  '/' +
                  mob.slots +
                  ' slots · Evade ' +
                  mob.evade +
                  ' · DR ' +
                  mob.dr,
              }),
            ),
          ),
        );
      }),
    );
  }
  function viewMonsters() {
    return h(
      'div',
      {
        cls: 'view three',
        tid: 'view-monsters',
        attrs: { id: 'view-monsters', role: 'tabpanel', 'aria-labelledby': 'tab-monsters' },
      },
      h('div', { cls: 'col' }, listCard('monsters')),
      h('div', { cls: 'col' }, monsterForm()),
      h('div', { cls: 'col side' }, monsterPreview()),
    );
  }

  // ---------------------------------------------------------------- Items
  function itemForm() {
    const ed = S.ed.items;
    const d = ed.draft;
    const w = ed.weapon;
    const max = L.benefitCount(d.tier);
    const table = L.BENEFIT_TABLES[d.kind] || [];
    // Spec X5-AC6: the pick list is the d6 table plus the kinds on no table (Hotlist slots for armour, accessories, gear)
    const picks = L.BENEFIT_PICKS[d.kind] || [];
    if (!picks.some((b) => b.id === ed.pick)) ed.pick = picks.length ? picks[0].id : '';
    const full = d.benefits.length >= max;
    return h(
      'section',
      { cls: 'card form', attrs: { 'aria-label': 'Item form' } },
      formHead('items'),
      section(
        'What it is',
        fld(
          'Name',
          textIn('item-name', d.name, (v) => (d.name = v), { placeholder: 'Copper Lantern' }),
        ),
        h('div', { cls: 'lbl', attrs: { id: 'item-kind-l' }, text: 'Kind' }),
        h(
          'div',
          { cls: 'seg wrap3', attrs: { role: 'group', 'aria-labelledby': 'item-kind-l' } },
          L.ITEM_KINDS.map((k) =>
            h(
              'button',
              {
                tid: 'item-kind-' + k,
                attrs: { type: 'button', 'aria-pressed': d.kind === k ? 'true' : 'false' },
                on: {
                  click: guard(() => {
                    d.kind = k;
                    render();
                  }),
                },
              },
              ITEM_KIND_NAMES[k],
            ),
          ),
        ),
        h('div', { cls: 'lbl', attrs: { id: 'item-tier-l' }, text: 'Loot tier' }),
        h(
          'div',
          { cls: 'seg wrap3 tiers', attrs: { role: 'group', 'aria-labelledby': 'item-tier-l' } },
          L.TIERS.map((t) =>
            h(
              'button',
              {
                tid: 'item-tier-' + t.id,
                cls: 'tier-' + t.id,
                attrs: { type: 'button', 'aria-pressed': d.tier === t.id ? 'true' : 'false' },
                on: {
                  click: guard(() => {
                    d.tier = t.id;
                    render();
                  }),
                },
              },
              t.name,
              h('small', { text: plural(t.benefits, 'benefit') }),
            ),
          ),
        ),
        h(
          'div',
          { cls: 'g3' },
          fld(
            'Gear slot',
            select(
              'item-slot',
              L.SLOTS.map((s) => [s, SLOT_NAMES[s]]),
              d.slot,
              (v) => (d.slot = v),
            ),
          ),
          fld(
            'Weight',
            select(
              'item-weight',
              [['none', 'Not set']].concat(L.WEIGHT_IDS.map((w) => [w, WEIGHT_NAMES[w]])),
              d.weight || 'none',
              (v) => {
                if (v === 'none') delete d.weight;
                else d.weight = v;
              },
              { label: 'Weight' },
            ),
          ),
          fld(
            'DR',
            numIn('item-dr', d.dr, (v) => (d.dr = v), { min: 0, max: 20, blank: 'zero' }),
          ),
          fld(
            'Uses (0: not used up)',
            numIn('item-uses', d.uses, (v) => (d.uses = v), { min: 0, max: 99, blank: 'zero' }),
          ),
        ),
      ),
      d.kind === 'weapon'
        ? h(
            'fieldset',
            { tid: 'item-weapon', cls: 'sec' },
            h('legend', { text: 'Weapon' }),
            h(
              'div',
              { cls: 'g2' },
              fld(
                'Skill',
                textIn('item-w-skill', w.skill, (v) => (w.skill = v), { placeholder: 'Swords' }),
              ),
              fld(
                'Stat to hit',
                select(
                  'item-w-stat',
                  L.STATS.map((s) => [s, s]),
                  w.stat,
                  (v) => (w.stat = v),
                ),
              ),
              fld(
                'Stat to damage',
                select(
                  'item-w-dmgstat',
                  [['', 'None']].concat(L.STATS.map((s) => [s, s])),
                  w.dmgStat,
                  (v) => (w.dmgStat = v),
                ),
              ),
              fld(
                'Base die',
                textIn('item-w-die', w.die, (v) => (w.die = v), { placeholder: '1d8' }),
              ),
              fld(
                'Damage type',
                textIn('item-w-type', w.type, (v) => (w.type = v), { placeholder: 'Slashing' }),
              ),
              fld(
                'Range',
                textIn('item-w-range', w.range, (v) => (w.range = v), { placeholder: 'Melee' }),
              ),
            ),
            chips('item-w-rem', 'Reminders', w.reminders, ed, 'rem', 8),
          )
        : null,
      useSection(ed),
      restSection(d),
      section(
        'Benefits',
        h('p', { tid: 'item-benefits-count', cls: 'lbl', text: 'Benefits · ' + d.benefits.length + ' of ' + max }),
        max === 0 ? h('p', { cls: 'mut sm', text: 'Bronze items have no benefits.' }) : null,
        h(
          'div',
          { cls: 'row' },
          btn('Roll', {
            tid: 'item-benefit-roll',
            cls: 'gold',
            label: 'Roll a benefit (d6)',
            disabled: full || !table.length,
            click: () => {
              const r = L.rollBenefit(d.kind, S.rng);
              if (!r) return;
              d.benefits.push({ kind: r.benefit.id, stat: '', skill: '', text: '', x: '', when: 'equipped' });
              ed.rolled = 'Rolled ' + r.roll + ' on the d6: ' + r.benefit.name;
              render('item-benefit-roll');
            },
          }),
          h(
            'div',
            { cls: 'row grow pick' },
            select(
              'item-benefit-pick',
              picks.map((b) => [b.id, b.name]),
              ed.pick,
              (v) => (ed.pick = v),
              { label: 'Pick a benefit kind' },
            ),
            btn('Pick', {
              tid: 'item-benefit-pick-add',
              disabled: full || !ed.pick,
              label: 'Pick: add the chosen benefit',
              click: () => {
                const x = ed.pick === 'hotlist' ? String(L.HOTLIST_X.min) : '';
                d.benefits.push({ kind: ed.pick, stat: '', skill: '', text: '', x, when: 'equipped' });
                ed.rolled = '';
                render('item-benefit-pick-add');
              },
            }),
          ),
        ),
        ed.rolled
          ? h('p', { tid: 'item-benefit-rolled', cls: 'msg gm', attrs: { role: 'status' }, text: ed.rolled })
          : null,
        d.benefits.map((b, i) =>
          h(
            'div',
            { tid: 'item-benefit', cls: 'sub', attrs: { 'data-index': i } },
            h(
              'div',
              { cls: 'h4' },
              h('h3', { tid: 'item-benefit-kind', text: BENEFIT_NAMES[b.kind] || b.kind }),
              btn('Remove', {
                tid: 'item-benefit-remove',
                cls: 'sm',
                label: 'Remove benefit ' + (i + 1),
                click: () => {
                  d.benefits.splice(i, 1);
                  render('item-benefits-count');
                },
              }),
            ),
            b.kind === 'hotlist'
              ? fld(
                  'Extra Hotlist slots (' + L.HOTLIST_X.min + '-' + L.HOTLIST_X.max + ', while worn)',
                  numIn(
                    'item-benefit-x',
                    b.x === '' ? NaN : Number(b.x),
                    (v) => (b.x = v === undefined || Number.isNaN(v) ? '' : String(v)),
                    { min: L.HOTLIST_X.min, max: L.HOTLIST_X.max },
                  ),
                )
              : h(
                  'div',
                  { cls: 'g2' },
                  fld(
                    'Stat',
                    textIn('item-benefit-stat', b.stat, (v) => (b.stat = v), { placeholder: 'DEX' }),
                  ),
                  fld(
                    'Skill',
                    textIn('item-benefit-skill', b.skill, (v) => (b.skill = v), { placeholder: 'Lockpicking' }),
                  ),
                  fld(
                    'Amount (+X or %)',
                    textIn('item-benefit-x', b.x, (v) => (b.x = v), { placeholder: '+1' }),
                  ),
                  fld(
                    'When',
                    select(
                      'item-benefit-when',
                      Object.keys(WHEN_NAMES).map((k) => [k, WHEN_NAMES[k]]),
                      b.when,
                      (v) => (b.when = v),
                    ),
                  ),
                ),
            fld(
              'What it does',
              textIn('item-benefit-text', b.text, (v) => (b.text = v)),
            ),
          ),
        ),
      ),
      section(
        'Description',
        fld(
          'Description',
          area('item-description', d.description, (v) => (d.description = v)),
        ),
      ),
      aiSection('item', d, 'What the system says about it when a crawler picks it up'),
      actions('items'),
    );
  }
  // Spec X4-AC1: the player-facing "System AI says" text (monsters and items), left out of the record when blank
  function aiSection(p, d, placeholder) {
    return section(
      'System AI says',
      h('p', { cls: 'sm mut', attrs: { id: p + '-aitext-hint' }, text: 'Players see this.' }),
      fld(
        'System AI says',
        area(p + '-aitext', d.aiText, (v) => (d.aiText = v), { rows: 4, placeholder }),
      ),
    );
  }
  // Spec W2-A AC2: the "When used" section, showing only the fields the effect uses
  // Spec GC (mockup RestItems): an item's Rest effect. Each rest's time (normal, shorter or instant), when it works
  // and who it helps. All normal: no effect (the record leaves `rest` out).
  const REST_TIMES = {
    short: [
      [7200, '2 h (normal)'],
      [3600, '1 h'],
      [1800, '30 min'],
      [0, 'Instant'],
    ],
    long: [
      [28800, '8 h (normal)'],
      [14400, '4 h'],
      [7200, '2 h'],
      [0, 'Instant'],
    ],
    day: [
      [108000, '30 h (normal)'],
      [54000, '15 h'],
      [0, 'Instant'],
    ],
  };
  const REST_LABELS = { short: 'Short rest', long: 'Long rest', day: 'Full day' };
  function restSection(d) {
    const r = d.rest || {};
    const put = (k, v) => {
      const next = Object.assign({ when: 'carried', who: 'owner' }, d.rest || {});
      if (k === 'when' || k === 'who') next[k] = v;
      else if (Number(v) === REST_TIMES[k][0][0]) delete next[k];
      else next[k] = Number(v);
      if (['short', 'long', 'day'].some((x) => next[x] !== undefined)) d.rest = next;
      else delete d.rest;
    };
    return h(
      'fieldset',
      { tid: 'item-rest', cls: 'sec' },
      h('legend', { text: 'Rest effect' }),
      h('p', {
        cls: 'mut sm',
        text: 'Makes rests shorter. Several items: the shortest time wins. The heal stays the normal rest’s heal.',
      }),
      h(
        'div',
        { cls: 'g3' },
        ['short', 'long', 'day'].map((k) =>
          fld(
            REST_LABELS[k],
            select(
              'item-rest-' + k,
              REST_TIMES[k].map(([v, t]) => [String(v), t]),
              String(r[k] === undefined ? REST_TIMES[k][0][0] : r[k]),
              (v) => put(k, v),
              { render: true, label: REST_LABELS[k] },
            ),
          ),
        ),
      ),
      d.rest
        ? h(
            'div',
            { cls: 'g2' },
            fld(
              'Works when',
              select(
                'item-rest-when',
                [
                  ['carried', 'Carried'],
                  ['equipped', 'Equipped'],
                ],
                r.when || 'carried',
                (v) => put('when', v),
                { label: 'Works when' },
              ),
            ),
            fld(
              'Who',
              select(
                'item-rest-who',
                [
                  ['owner', 'Its owner'],
                  ['party', 'The whole party'],
                ],
                r.who || 'owner',
                (v) => put('who', v),
                { label: 'Who it helps' },
              ),
            ),
          )
        : null,
    );
  }
  function useSection(ed) {
    const u = ed.use;
    const e = u.effect;
    const deb = useDebuffs();
    return h(
      'fieldset',
      { tid: 'item-use', cls: 'sec' },
      h('legend', { text: 'When used' }),
      h(
        'div',
        { cls: 'g2' },
        fld(
          'Effect',
          select('item-use-effect', USE_EFFECTS, e, (v) => (u.effect = v), { render: true }),
        ),
        e
          ? fld(
              'Targets',
              select('item-use-targets', USE_TARGETS, u.targets || useTargetsDefault(e), (v) => (u.targets = v)),
            )
          : null,
        e && e !== 'debuff'
          ? fld(
              'Dice',
              textIn('item-use-dice', u.dice, (v) => (u.dice = v), { placeholder: e === 'damage' ? '1d6+2' : '2d4' }),
            )
          : null,
        e === 'damage'
          ? fld(
              'Damage type',
              textIn('item-use-type', u.damageType, (v) => (u.damageType = v), { placeholder: 'Piercing' }),
            )
          : null,
        e === 'debuff'
          ? fld(
              'Debuff',
              select(
                'item-use-debuff',
                deb.map((d) => [d.id, d.name]),
                u.debuff || (deb[0] || {}).id || '',
                (v) => (u.debuff = v),
              ),
            )
          : null,
        e === 'damage' && ed.draft && ed.draft.kind === 'scroll'
          ? fld(
              'Scroll rank (blank: 1)',
              numIn('item-use-rank', u.rank, (v) => (u.rank = v), { min: 1, max: 15, blank: 'zero' }),
            )
          : null,
        e === 'debuff'
          ? fld(
              'Rounds (0: not timed)',
              numIn('item-use-rounds', u.rounds, (v) => (u.rounds = v), { min: 0, max: 99, blank: 'zero' }),
            )
          : null,
      ),
      e === 'damage' || e === 'debuff'
        ? toggle(
            'item-use-area',
            'Area: hits every target picked',
            u.area,
            () => {
              u.area = !u.area;
              render('item-use-area');
            },
            null,
            'tg',
          )
        : null,
      e
        ? null
        : h('p', { cls: 'mut sm', text: 'No effect: using it is noted in the log and the DM says what happens.' }),
    );
  }
  function itemPreview() {
    const ed = S.ed.items;
    return h(
      'section',
      { cls: 'card pv', attrs: { 'aria-label': 'Preview' } },
      h('h2', { text: 'Item card' }),
      part(() => {
        const c = L.itemCard(record('items', ed));
        return h(
          'div',
          { tid: 'item-card', cls: 'icard tier-' + ed.draft.tier },
          h(
            'div',
            { cls: 'mband' },
            h('h3', { tid: 'item-card-title', text: c.title || 'Unnamed item' }),
            h('span', { tid: 'item-card-tier', cls: 'ch ai', text: c.tier }),
          ),
          h(
            'div',
            { cls: 'mbody' },
            h('p', { tid: 'item-card-line1', cls: 'lbl', text: c.line1 }),
            h('p', { tid: 'item-card-line2', text: c.line2 }),
            useLine(record('items', ed).use)
              ? h('p', { tid: 'item-card-use', text: 'When used: ' + useLine(record('items', ed).use) })
              : null,
            c.reminders.length
              ? h(
                  'div',
                  { cls: 'chips' },
                  c.reminders.map((r) => h('span', { tid: 'item-card-reminder', cls: 'ch', text: r })),
                )
              : null,
            c.description ? h('p', { tid: 'item-card-description', cls: 'mut', text: c.description }) : null,
            aiPreview('item-preview-aitext', record('items', ed).aiText),
          ),
        );
      }),
      h('p', { cls: 'mut sm', text: 'Giving an item to a crawler comes with the party tools.' }),
    );
  }
  function viewItems() {
    return h(
      'div',
      {
        cls: 'view three',
        tid: 'view-items',
        attrs: { id: 'view-items', role: 'tabpanel', 'aria-labelledby': 'tab-items' },
      },
      h('div', { cls: 'col' }, listCard('items')),
      h('div', { cls: 'col' }, itemForm()),
      h('div', { cls: 'col side' }, itemPreview()),
    );
  }

  // ---------------------------------------------------------------- Encounters
  function monstersById() {
    const m = new Map();
    S.lists.monsters.forEach((r) => m.set(r.id, r.value));
    return m;
  }
  const partySize = (ed) => (Number.isFinite(ed.x.party) ? ed.x.party : 4);
  const total = (d) => d.entries.reduce((n, e) => n + e.count, 0);
  function bestiary() {
    const ed = S.ed.encounters;
    const d = ed.draft;
    return h(
      'section',
      { cls: 'card', attrs: { 'aria-labelledby': 'enc-best-h' } },
      h('h2', { attrs: { id: 'enc-best-h' }, text: 'Bestiary' }),
      S.lists.monsters.length === 0 && S.loaded.monsters
        ? h(
            'div',
            { tid: 'enc-bestiary-empty', cls: 'empty' },
            h('p', { text: 'You have no monsters yet. Make them on the Monsters tab, then add them here.' }),
            btn('Go to Monsters', {
              tid: 'enc-bestiary-go',
              cls: 'pri',
              click: () => {
                S.tab = 'monsters';
                render('tab-monsters');
              },
            }),
          )
        : [
            fld(
              'Search your monsters',
              textIn('enc-search', ed.x.search, (v) => (ed.x.search = v), { placeholder: 'Name' }),
            ),
            part(() => {
              const q = ed.x.search.trim().toLowerCase();
              const fl = Number.isFinite(d.floor) ? d.floor : 1;
              const rows = S.lists.monsters.filter(
                (r) =>
                  String(r.value.name || '')
                    .toLowerCase()
                    .indexOf(q) >= 0,
              );
              if (!rows.length) return h('p', { cls: 'mut sm', text: 'No monster matches.' });
              return h(
                'div',
                { cls: 'ls' },
                rows.map((r) => {
                  const v = L.atFloor(r.value, fl);
                  const has = d.entries.find((e) => e.monsterId === r.id);
                  const can = total(d) < 40 && (has ? has.count < 20 : d.entries.length < 12);
                  return h(
                    'div',
                    { tid: 'enc-bestiary-row', cls: 'li', attrs: { 'data-id': r.id } },
                    h(
                      'span',
                      null,
                      h('b', { text: v.name }),
                      h('span', {
                        cls: 'mut sm',
                        text: ['Level ' + v.level, 'HB ' + v.slots + '×' + v.slotValue, 'Evade ' + v.evade].join(' · '),
                      }),
                    ),
                    btn('+', {
                      tid: 'enc-bestiary-add',
                      cls: 'gold sq',
                      label: 'Add ' + v.name,
                      disabled: !can,
                      click: () => {
                        if (has) has.count++;
                        else d.entries.push({ monsterId: r.id, count: 1 });
                        render();
                      },
                    }),
                  );
                }),
              );
            }),
          ],
    );
  }
  function encounterForm() {
    const ed = S.ed.encounters;
    const d = ed.draft;
    return h(
      'section',
      { cls: 'card form', attrs: { 'aria-label': 'Encounter form' } },
      formHead('encounters'),
      fld(
        'Encounter name',
        textIn('enc-name', d.name, (v) => (d.name = v), { placeholder: 'Boiler room ambush' }),
      ),
      h(
        'div',
        { cls: 'g2' },
        fld(
          'Floor',
          numIn('enc-floor', d.floor, (v) => (d.floor = v), { min: 1, max: 99 }),
        ),
        fld(
          'Party size',
          numIn('enc-party', ed.x.party, (v) => (ed.x.party = v), { min: 1, max: 12 }),
        ),
      ),
      h('div', { cls: 'lbl', attrs: { id: 'enc-threat-l' }, text: 'Threat' }),
      part(() =>
        h(
          'div',
          { cls: 'seg wrap2', attrs: { role: 'group', 'aria-labelledby': 'enc-threat-l' } },
          L.THREATS.map((t) => {
            const c = L.threatCount(t, partySize(ed));
            return h(
              'button',
              {
                tid: 'enc-threat-' + t,
                attrs: { type: 'button', 'aria-pressed': d.threat === t ? 'true' : 'false' },
                on: {
                  click: guard(() => {
                    d.threat = t;
                    render();
                  }),
                },
              },
              cap(t),
              h('small', { text: c.orMore ? c.count + ' or more' : 'about ' + plural(c.count, 'mob') }),
            );
          }),
        ),
      ),
      h('h3', { cls: 'lbl', text: 'Monsters in this encounter' }),
      part(() => {
        if (!d.entries.length) return h('p', { cls: 'mut sm', text: 'Add monsters from the bestiary with +.' });
        const byId = monstersById();
        const lets = L.letters(d.entries);
        const fl = Number.isFinite(d.floor) ? d.floor : 1;
        return h(
          'div',
          { cls: 'ls' },
          d.entries.map((e, i) => {
            const m = byId.get(e.monsterId);
            const v = m ? L.atFloor(m, fl) : null;
            const name = v ? v.name : 'Missing monster';
            return h(
              'div',
              { tid: 'enc-entry', cls: 'li ent' + (v ? '' : ' gone'), attrs: { 'data-id': e.monsterId } },
              h(
                'span',
                null,
                h('b', { text: name + '  ' + lets[i].join(', ') }),
                h('span', {
                  cls: 'mut sm',
                  text: v
                    ? ['HB ' + v.slots + '×' + v.slotValue, 'Evade ' + v.evade].join(' · ')
                    : 'No longer in your library',
                }),
              ),
              h(
                'span',
                { cls: 'cnt' },
                btn(MINUS, {
                  tid: 'enc-entry-minus',
                  cls: 'sq',
                  label: 'One fewer ' + name,
                  click: () => {
                    if (e.count <= 1) d.entries.splice(i, 1);
                    else e.count--;
                    render();
                  },
                }),
                h('span', {
                  tid: 'enc-entry-count',
                  cls: 'num',
                  attrs: { 'aria-label': name + ' count' },
                  text: e.count,
                }),
                btn('+', {
                  tid: 'enc-entry-plus',
                  cls: 'sq',
                  label: 'One more ' + name,
                  disabled: e.count >= 20 || total(d) >= 40,
                  click: () => {
                    e.count++;
                    render();
                  },
                }),
              ),
            );
          }),
        );
      }),
      part(() => {
        const s = L.encounterSummary(d, monstersById(), Number.isFinite(d.floor) ? d.floor : 1, partySize(ed));
        return s.missing.length
          ? h('p', {
              tid: 'enc-missing',
              cls: 'msg',
              text:
                plural(s.missing.length, 'monster') +
                ' in this encounter ' +
                (s.missing.length === 1 ? 'is' : 'are') +
                ' no longer in your library. Remove ' +
                (s.missing.length === 1 ? 'it' : 'them') +
                ' with ' +
                MINUS +
                '.',
            })
          : null;
      }),
      fld(
        'Notes',
        area('enc-notes', d.notes, (v) => (d.notes = v), { rows: 3 }),
      ),
      part(() => {
        const ed = S.ed.encounters;
        const saved = !!ed.id;
        return [
          btn('Start fight → combat board', {
            tid: 'enc-start',
            cls: 'red',
            disabled: !saved || ed.busy,
            attrs: { 'aria-describedby': 'enc-start-note' },
            click: () => startFight(ed.id),
          }),
          fightPicker(ed),
          h('p', {
            tid: 'enc-start-note',
            cls: 'mut sm',
            attrs: { id: 'enc-start-note' },
            text: saved
              ? mode === 'api'
                ? 'Opens the DM board with this encounter picked; if you run more than one game, it asks which first. The fight starts when you press Start fight there.'
                : 'Opens the combat board in the tracker you used last, with this encounter picked. The fight starts when you press Start fight there.'
              : 'Save the encounter first',
          }),
        ];
      }, 'stack'),
      actions('encounters'),
    );
  }
  // ZB4-AC7: "Which game?" for a DM who runs more than one, under Start fight
  function fightPicker(ed) {
    const pick = ed.fightPick;
    if (!pick || pick.encounterId !== ed.id) return null;
    // Its own change handler: the choice is kept without redrawing the part that holds it
    const sel = h(
      'select',
      { tid: 'lib-fight-game', cls: 'inp', on: { change: (e) => (pick.chosen = e.target.value) } },
      pick.runs.map((r) => h('option', { props: { value: r.id, selected: r.id === pick.chosen }, text: r.name })),
    );
    return h(
      'div',
      { cls: 'fightpick', tid: 'lib-fight-pick' },
      fld('Which game?', sel),
      h(
        'div',
        { cls: 'row' },
        btn('Open its DM board', { tid: 'lib-fight-go', cls: 'red', click: fightGo }),
        btn('Cancel', {
          tid: 'lib-fight-cancel',
          click: () => {
            ed.fightPick = null;
            render('enc-start');
          },
        }),
      ),
    );
  }
  function encounterSummaryCard() {
    const ed = S.ed.encounters;
    return h(
      'section',
      { cls: 'card pv', attrs: { 'aria-label': 'Summary' } },
      part(() => {
        const d = ed.draft;
        const size = partySize(ed);
        const s = L.encounterSummary(d, monstersById(), Number.isFinite(d.floor) ? d.floor : 1, size);
        const r = s.evadeRange;
        const sug = s.suggested;
        return h(
          'div',
          { tid: 'enc-summary', cls: 'mcard' },
          h('div', { cls: 'mband' }, h('h2', { text: 'What the party is facing' })),
          h(
            'div',
            { cls: 'mbody' },
            h('p', {
              tid: 'enc-summary-mobs',
              cls: 'big',
              text: plural(s.mobs, 'mob') + ', ' + plural(s.attacksPerRound, 'attack') + ' a round.',
            }),
            h('p', {
              tid: 'enc-summary-evade',
              text: r
                ? r[0] === r[1]
                  ? 'Evade checks against ' + r[0] + '.'
                  : 'Evade checks against ' + r[0] + ' to ' + r[1] + '.'
                : 'No monsters added yet.',
            }),
            sug
              ? h('p', {
                  tid: 'enc-summary-threat',
                  text:
                    cap(s.threat) +
                    ' for ' +
                    plural(Math.max(2, Math.min(7, Math.floor(size))), 'crawler') +
                    ': ' +
                    (sug.orMore ? sug.count + ' or more mobs.' : 'about ' + plural(sug.count, 'mob') + '.'),
                })
              : null,
            h('p', { cls: 'mut sm', text: 'Elites and bosses act once per crawler each round.' }),
          ),
        );
      }),
    );
  }
  function viewEncounters() {
    return h(
      'div',
      {
        cls: 'view three',
        tid: 'view-encounters',
        attrs: { id: 'view-encounters', role: 'tabpanel', 'aria-labelledby': 'tab-encounters' },
      },
      h('div', { cls: 'col' }, listCard('encounters'), bestiary()),
      h('div', { cls: 'col' }, encounterForm()),
      h('div', { cls: 'col side' }, encounterSummaryCard()),
    );
  }

  // ---------------------------------------------------------------- Loot tables
  function lootForm() {
    const ed = S.ed.loot;
    const d = ed.draft;
    return h(
      'section',
      { cls: 'card form', attrs: { 'aria-label': 'Loot table form' } },
      formHead('loot'),
      h(
        'div',
        { cls: 'g2' },
        fld(
          'Name',
          textIn('loot-name', d.name, (v) => (d.name = v), { placeholder: 'Boiler room crates' }),
        ),
        fld(
          'Tier',
          select('loot-tier', [['', 'Any']].concat(L.TIERS.map((t) => [t.id, t.name])), d.tier, (v) => (d.tier = v)),
        ),
      ),
      h('h3', { cls: 'lbl', text: 'Entries' }),
      d.entries.length
        ? null
        : h('p', { cls: 'mut sm', text: 'No entries yet. Add what can turn up, and how likely each is.' }),
      d.entries.map((e, i) =>
        h(
          'div',
          { tid: 'loot-entry', cls: 'sub lrow', attrs: { 'data-index': i } },
          fld(
            'Entry ' + (i + 1),
            textIn('loot-entry-text', e.text, (v) => (e.text = v), { placeholder: 'A bent copper key' }),
            'grow',
          ),
          fld(
            'Weight',
            numIn('loot-entry-weight', e.weight, (v) => (e.weight = v), { min: 1, max: 100 }),
            'w',
          ),
          // X4-AC1: an optional "System AI says" line, copied onto the item this entry gives
          fld(
            'System AI says (optional)',
            textIn('loot-entry-aitext', e.aiText, (v) => (e.aiText = v), {
              placeholder: 'What the system says when it turns up',
            }),
            'grow full',
          ),
          btn('Remove', {
            tid: 'loot-entry-remove',
            cls: 'end',
            label: 'Remove entry ' + (i + 1),
            click: () => {
              d.entries.splice(i, 1);
              render('loot-entry-add');
            },
          }),
        ),
      ),
      btn('+ Add an entry', {
        tid: 'loot-entry-add',
        cls: 'ghost',
        disabled: d.entries.length >= 50,
        click: () => {
          d.entries.push({ text: '', weight: 1 });
          render();
          focusLast('loot-entry-text');
        },
      }),
      actions('loot'),
    );
  }
  function lootRoll() {
    const ed = S.ed.loot;
    const d = ed.draft;
    return h(
      'section',
      { cls: 'card pv', attrs: { 'aria-label': 'Roll on this table' } },
      h('h2', { text: 'Roll on this table' }),
      h('p', { cls: 'mut sm', text: 'A higher weight turns up more often.' }),
      btn('Roll', {
        tid: 'loot-roll',
        cls: 'gold big',
        disabled: d.entries.length === 0,
        click: () => {
          const e = L.rollLoot(d, S.rng);
          ed.result = e ? String(e.text) : 'No entry has a weight to roll on.';
          render('loot-roll');
        },
      }),
      ed.result !== null
        ? h('p', { tid: 'loot-result', cls: 'result', attrs: { role: 'status' }, text: ed.result })
        : null,
    );
  }
  function viewLoot() {
    return h(
      'div',
      {
        cls: 'view three',
        tid: 'view-loot',
        attrs: { id: 'view-loot', role: 'tabpanel', 'aria-labelledby': 'tab-loot' },
      },
      h('div', { cls: 'col' }, listCard('loot')),
      h('div', { cls: 'col' }, lootForm()),
      h('div', { cls: 'col side' }, lootRoll()),
    );
  }

  const VIEWS = { monsters: viewMonsters, items: viewItems, encounters: viewEncounters, loot: viewLoot };

  // ---------------------------------------------------------------- test hook (docs/LIBRARY-UI.md)
  window.__dccLibrary = {
    setRng(fn) {
      S.rng = typeof fn === 'function' ? fn : Math.random;
    },
    store: () => store,
    mode: () => mode,
    async dump() {
      const out = {};
      for (const t of TABS) {
        const r = await listAll(t.id);
        if (!r.ok) throw new Error(r.code);
        out[t.id] = r.value;
      }
      return out;
    },
  };

  // Another tab on this device changed the library: reload the lists (the open forms are left as they are)
  if (mode === 'local') {
    window.addEventListener('storage', (e) => {
      if (e.key === null || String(e.key).indexOf(DCCLibraryStores.KEY_PREFIX) === 0) loadAll().catch(oops);
    });
  }

  render();
  loadAll().catch(oops);
})();
