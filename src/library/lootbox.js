/* global DCCLibrary, DCCPack, module, require */
/* exported DCCLootBox */
/* DCC Crawler Tools: loot boxes (DCCLootBox), spec workstream X3. Plain script: defines the global DCCLootBox, and
   module.exports under Node. Pure: dice only from the injected rng (returns [0, 1)), no time, no I/O.
     TYPES   the 13 box types, in order: { id, label, for } (what earns one, in our own words)
     TIERS   the library's tier ids (bronze ... celestial)
     open({ type, tier, floor }, rng, pack?) -> { type, tier, quip, gold, items } or null (unknown type or tier)
   pack defaults to DCCPack (src/library/pack.js). The opener runs in the GM's browser; what it gives goes to a crawler
   through the existing GM-only itemAdd and wealth ops (spec X decisions).
   The rng is called in this order: the quip, the gold dice, the item-count die, one call per item picked from the
   pack, then for the enchanted item (Silver up) the base, the maker, each benefit (rollBenefit, then its detail)
   and its line. */
var DCCLootBox = (function () {
  'use strict';
  var L = typeof DCCLibrary !== 'undefined' ? DCCLibrary : require('./library.js');
  function defaultPack() {
    return typeof DCCPack !== 'undefined' ? DCCPack : require('./pack.js');
  }

  var TYPES = [
    { id: 'adventurer', label: 'Adventurer', for: 'Ordinary progress: a room cleared, a Floor explored' },
    { id: 'assassin', label: "Assassin's", for: 'Killing something before it knew you were there' },
    { id: 'asshole', label: 'Asshole', for: 'Being a spectacular jerk that the audience enjoyed' },
    { id: 'boss', label: 'Boss', for: 'Killing a boss' },
    { id: 'blast', label: 'Demolition', for: 'Blowing up a lot of things at once' },
    { id: 'looter', label: 'Looter', for: 'Searching every corner and every corpse' },
    { id: 'longshot', label: 'Long Shot', for: 'Pulling off something with terrible odds' },
    { id: 'roughluck', label: 'Rough Luck', for: 'A run of truly bad luck, as a consolation' },
    { id: 'mechanic', label: "Mechanic's", for: 'Building, fixing or breaking a machine on purpose' },
    { id: 'pet', label: 'Pet', for: 'Your pet doing something worth a prize' },
    { id: 'quest', label: 'Quest', for: 'Finishing a quest' },
    { id: 'savage', label: 'Savage', for: 'An especially brutal kill' },
    { id: 'survivor', label: "Survivor's", for: 'Living through something that should have killed you' },
  ];
  var TIERS = L.TIERS.map(function (t) {
    return t.id;
  });
  // Gold by tier (doc 11 section 7): [count, die, multiplier]
  var GOLD = {
    bronze: [1, 10, 1],
    silver: [1, 10, 100],
    gold: [1, 6, 1000],
    platinum: [2, 6, 1000],
    legendary: [1, 10, 10000],
    celestial: [0, 0, 0],
  };
  var DEFAULT_QUIP = 'A loot box. Open it. What could possibly go wrong?';
  var DEFAULT_BASES = ['Trinket'];
  var DEFAULT_MAKERS = ['Unknown Maker'];
  var DEFAULT_LINE = '{name}. Enchanted. Probably on purpose.';
  var RESIST_TYPES = ['Fire', 'Cold', 'Acid', 'Lightning', 'Poison', 'Piercing', 'Slashing', 'Bludgeoning'];
  var STATS = L.STATS;
  // Plain words for an enchanted item's benefits (no numbers beyond the stat and DR ones)
  var BENEFIT_TEXT = {
    skill: 'One rank in a skill you already have, chosen when you first equip it',
    buff: 'Once per Floor, a buff of the GM’s choosing for one fight',
    passive: 'A passive skill at Floor rank, chosen by the GM',
    spell: 'A built-in spell with a cooldown, chosen by the GM',
    unique: 'Something unique: the GM decides what, and it is weird',
    recovery: 'Full Health or full Mana, once per Floor',
  };

  var HAS = Object.prototype.hasOwnProperty;
  function typeOf(id) {
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].id === id) return TYPES[i];
    return null;
  }
  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function strs(v) {
    return arr(v).filter(function (s) {
      return typeof s === 'string' && s.trim() !== '';
    });
  }
  function pick(list, rng) {
    var i = Math.floor(rng() * list.length);
    return list[Math.max(0, Math.min(list.length - 1, i))];
  }
  function die(n, rng) {
    return Math.max(1, Math.min(n, 1 + Math.floor(rng() * n)));
  }
  function copy(v) {
    return JSON.parse(JSON.stringify(v));
  }

  /** The gold in a box of a tier: bronze 1d10, silver 1d10x100, gold 1d6x1,000, platinum 2d6x1,000, legendary
      1d10x10,000, celestial 0. */
  function goldFor(tier, rng) {
    var g = GOLD[tier];
    var sum = 0;
    for (var i = 0; i < g[0]; i++) sum += die(g[1], rng);
    return sum * g[2];
  }
  /** Items in a box of a tier: bronze and silver 1 + 1d3, gold and platinum 2 + 1d2, legendary and celestial 3. */
  function countFor(ti, rng) {
    if (ti <= 1) return 1 + die(3, rng);
    if (ti <= 3) return 2 + die(2, rng);
    return 3;
  }

  // The pack items that can come out of a box of `type`: tier at or below the draw tier, the Floor allowed, and
  // items of significance only from Gold boxes up or from Boss and Quest boxes
  // Items at the draw tier or one below come first (a Gold box isn't mostly Bronze junk); lower tiers only once
  // those run out
  function pool(pack, type, drawTi, sigOk, floor, taken) {
    var all = fit(pack, type, drawTi, sigOk, floor, taken);
    var near = all.filter(function (e) {
      return TIERS.indexOf(e.value.tier) >= drawTi - 1;
    });
    return near.length ? near : all;
  }
  function fit(pack, type, drawTi, sigOk, floor, taken) {
    return arr(pack && pack.items).filter(function (e) {
      if (!e || !e.value || taken.indexOf(e.key) >= 0) return false;
      if (arr(e.boxes).indexOf(type) < 0) return false;
      var ti = TIERS.indexOf(e.value.tier);
      if (ti < 0 || ti > drawTi) return false;
      if (e.significant === true && !sigOk) return false;
      if (Number.isInteger(e.floor) && e.floor > floor) return false;
      return true;
    });
  }

  function benefitFor(kind, ti, rng) {
    var r = L.rollBenefit(kind, rng);
    var id = r.benefit.id;
    // Stat X on the Tutorial Floors (doc 11 section 8): Silver +2, Gold +3, then a percentage
    var x = [2, 2, 3, '+5%', '+10%', '+20%'][ti];
    if (id === 'stat') return { kind: 'stat', stat: pick(STATS, rng), x: x, when: 'equipped' };
    if (id === 'dr') return { kind: 'dr', x: 1, when: 'equipped' };
    if (id === 'resist') return { kind: 'resist', text: 'Resistance to ' + pick(RESIST_TYPES, rng), when: 'equipped' };
    return { kind: id, text: BENEFIT_TEXT[id], when: 'equipped' };
  }

  /** The enchanted item: "The [base] of the [maker]", the draw tier's benefits from the benefit tables. */
  function enchanted(pack, type, drawTi, rng) {
    var b = pack && pack.boxes ? pack.boxes : {};
    var bases = b.bases && typeof b.bases === 'object' ? b.bases : {};
    var forType = strs(HAS.call(bases, type) ? bases[type] : []).concat(strs(bases.any));
    var base = pick(forType.length ? forType : DEFAULT_BASES, rng).trim();
    var makers = strs(b.makers);
    var maker = pick(makers.length ? makers : DEFAULT_MAKERS, rng).trim();
    base = base.replace(/(^|[\s-])(\p{Ll})/gu, function (m, a, c) {
      return a + c.toUpperCase();
    });
    // Gold and up are usually called "Enchanted" (doc 11 section 8, naming)
    var lead = drawTi >= TIERS.indexOf('gold') ? 'The Enchanted ' : 'The ';
    var name = lead + base + ' of the ' + maker;
    if (name.length > L.LIMITS.name) name = 'The ' + base + ' of the ' + maker;
    if (name.length > L.LIMITS.name) name = ('The ' + base).slice(0, L.LIMITS.name);
    var tier = TIERS[drawTi];
    var benefits = [];
    for (var i = 0; i < L.benefitCount(tier); i++) benefits.push(benefitFor('accessory', drawTi, rng));
    var lines = strs(b.enchantedLines);
    var line = pick(lines.length ? lines : [DEFAULT_LINE], rng)
      .split('{name}')
      .join(name)
      .trim()
      .slice(0, L.LIMITS.text);
    var v = L.validateItem({
      name: name,
      kind: 'accessory',
      tier: tier,
      slot: 'other',
      benefits: benefits,
      aiText: line,
    });
    return v.ok ? v.value : null;
  }

  function fallbackLine(pack, name) {
    var lines = strs(pack && pack.boxes ? pack.boxes.enchantedLines : []);
    return (lines[0] || DEFAULT_LINE).split('{name}').join(name).trim().slice(0, L.LIMITS.text);
  }

  /** Spec X3-AC2..AC4: open a box -> { type, tier, quip, gold, items } (deterministic for an rng), or null for an
      unknown type or tier. */
  function open(box, rng, pack) {
    if (typeof rng !== 'function') throw new Error('rng');
    var o = box && typeof box === 'object' ? box : {};
    var t = typeOf(o.type);
    var ti = TIERS.indexOf(o.tier);
    if (!t || ti < 0) return null;
    var p = pack === undefined || pack === null ? defaultPack() : pack;
    var floor = Number.isInteger(o.floor) && o.floor >= 1 && o.floor <= 99 ? o.floor : 1;
    // A Boss box draws as if one tier higher (capped at celestial): its count, pool and enchanted item; gold stays the box's own
    var drawTi = t.id === 'boss' ? Math.min(ti + 1, TIERS.length - 1) : ti;
    var sigOk = ti >= TIERS.indexOf('gold') || t.id === 'boss' || t.id === 'quest';

    var quips = p && p.boxes && p.boxes.quips && typeof p.boxes.quips === 'object' ? p.boxes.quips : {};
    var qs = strs(HAS.call(quips, t.id) ? quips[t.id] : []);
    var quip = pick(qs.length ? qs : strs(quips.any).length ? strs(quips.any) : [DEFAULT_QUIP], rng);
    var gold = goldFor(o.tier, rng);
    var count = countFor(drawTi, rng);
    var fromPack = drawTi >= 1 ? count - 1 : count;

    var items = [],
      taken = [];
    var draw = function (type) {
      while (items.length < fromPack) {
        var list = pool(p, type, drawTi, sigOk, floor, taken);
        if (!list.length) return;
        var e = pick(list, rng);
        taken.push(e.key);
        var v = L.validateItem(copy(e.value));
        if (!v.ok) continue;
        // Every item carries a line (the pack's items all have one; this covers a hand-made pack)
        if (!v.value.aiText) v.value.aiText = fallbackLine(p, v.value.name);
        items.push(v.value);
      }
    };
    draw(t.id);
    if (t.id !== 'adventurer') draw('adventurer');
    if (drawTi >= 1) {
      var ench = enchanted(p, t.id, drawTi, rng);
      if (ench) items.push(ench);
    }
    return { type: t.id, tier: o.tier, quip: quip, gold: gold, items: items };
  }

  return { TYPES: TYPES, TIERS: TIERS, open: open };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCLootBox;
