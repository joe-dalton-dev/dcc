/* global DCCLibrary, module, require */
/* exported DCCPack */
/* DCC Crawler Tools: the sample pack (DCCPack), spec workstream X2. Original content only (no book names), opt-in:
   the GM library page copies it into the GM's own library ("Add the sample pack"); the loot box opener
   (src/library/lootbox.js) reads it directly.
   Plain script: defines the global DCCPack, and module.exports under Node.
   The data lives in src/library/pack-data.json. The build (build.mjs) writes it into the served copy of this file in
   place of the marker below; under Node (unit tests, scripts) the file is read with require.
     DCCPack = { version, monsters, items, encounters, loot, boxes, addTo(store) }
   monsters, items, encounters and loot are lists of { key, value }: key a stable slug (m-, i-, e-, l-), value a
   record normalised by its DCCLibrary validator (so it passes it unchanged). Item entries also carry `boxes` (box
   type ids) and `significant` when true. Encounter entries name monsters by `monsterKey` and loot entries items by
   `itemKey`; addTo turns them into store ids. */
var DCCPack = (function () {
  'use strict';
  var L = typeof DCCLibrary !== 'undefined' ? DCCLibrary : require('./library.js');
  var DATA = /* dcc:pack-data */ null;
  if (DATA === null && typeof require === 'function') DATA = require('./pack-data.json');
  if (!DATA || typeof DATA !== 'object') DATA = {};

  var PAGE = 100;
  var MAX_ROWS = 5000;

  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function copy(v) {
    return JSON.parse(JSON.stringify(v));
  }
  function low(s) {
    return String(s || '')
      .trim()
      .toLowerCase();
  }

  // A record through its validator; an entry that fails is left out (the unit test catches it, the pack never ships
  // a broken record to a GM's library). Entry key fields (monsterKey, itemKey) are kept beside the validated fields.
  function normal(validate, value) {
    var v = validate(value);
    return v.ok ? v.value : null;
  }
  function withKeys(value, list, keyField, idField) {
    var src = copy(value);
    var keys = arr(src.entries).map(function (e) {
      var k = e && typeof e === 'object' ? e[keyField] : undefined;
      if (e && typeof e === 'object') {
        delete e[keyField];
        // the validator needs the store's field; a placeholder id until addTo maps the key (encounters only)
        if (idField && e[idField] === undefined) e[idField] = typeof k === 'string' ? k : 'unknown';
      }
      return k;
    });
    var v = normal(list, src);
    if (!v) return null;
    v.entries.forEach(function (e, i) {
      if (idField) delete e[idField];
      if (typeof keys[i] === 'string') e[keyField] = keys[i];
    });
    return v;
  }

  function build(list, fn) {
    var out = [];
    arr(list).forEach(function (e) {
      if (!e || typeof e.key !== 'string') return;
      var value = fn(e.value);
      if (!value) return;
      var entry = { key: e.key, value: value };
      if (Array.isArray(e.boxes)) entry.boxes = e.boxes.slice();
      if (e.significant === true) entry.significant = true;
      if (Number.isInteger(e.floor)) entry.floor = e.floor;
      out.push(entry);
    });
    return out;
  }

  var monsters = build(DATA.monsters, function (v) {
    return normal(L.validateMonster, v);
  });
  var items = build(DATA.items, function (v) {
    return normal(L.validateItem, v);
  });
  var encounters = build(DATA.encounters, function (v) {
    return withKeys(v, L.validateEncounter, 'monsterKey', 'monsterId');
  });
  var loot = build(DATA.loot, function (v) {
    return withKeys(v, L.validateLootTable, 'itemKey', null);
  });
  var boxes = DATA.boxes && typeof DATA.boxes === 'object' ? copy(DATA.boxes) : {};
  ['quips', 'bases'].forEach(function (k) {
    if (!boxes[k] || typeof boxes[k] !== 'object' || Array.isArray(boxes[k])) boxes[k] = {};
  });
  ['makers', 'enchantedLines'].forEach(function (k) {
    boxes[k] = arr(boxes[k]).filter(function (s) {
      return typeof s === 'string' && s.trim() !== '';
    });
  });

  /** All rows of one store kind, following the cursor. Resolves the rows, rejects Error(code). */
  function listAll(kind, name) {
    var rows = [];
    function next(cursor) {
      var opts = { limit: PAGE };
      if (cursor) opts.cursor = cursor;
      return Promise.resolve(kind.list(opts)).then(function (r) {
        if (!r || !r.ok) {
          var e = codeError((r && r.code) || 'server');
          e.kind = name;
          throw e;
        }
        rows = rows.concat(arr(r.value && r.value.items));
        if (r.value && r.value.cursor && rows.length < MAX_ROWS) return next(r.value.cursor);
        return rows;
      });
    }
    return next(null);
  }
  function codeError(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  /** Spec X2-AC4: add the pack to a stores.js-shaped store ({ monsters, items, encounters, loot }). Monsters and
      items first, then encounters and loot with pack keys mapped to the new (or existing) ids. A record whose kind
      and name (case-insensitive) is already in the store is skipped and references use the existing id.
      -> Promise of { added: { monsters, items, encounters, loot }, skipped }. A store refusal rejects with
      Error(code) (`code` and the counts so far on it). */
  function addTo(store) {
    var added = { monsters: 0, items: 0, encounters: 0, loot: 0 },
      skipped = 0,
      ids = {};
    if (!store || typeof store !== 'object') return Promise.reject(codeError('store'));
    function kindStep(name, list, toValue) {
      var kind = store[name];
      return listAll(kind, name).then(function (rows) {
        var byName = {};
        rows.forEach(function (r) {
          if (r && r.value && typeof r.value.name === 'string') byName[low(r.value.name)] = r.id;
        });
        return list.reduce(function (p, entry) {
          return p.then(function () {
            var name0 = low(entry.value.name);
            if (Object.prototype.hasOwnProperty.call(byName, name0)) {
              ids[entry.key] = byName[name0];
              skipped++;
              return;
            }
            return Promise.resolve(kind.create(toValue(entry.value))).then(function (r) {
              if (!r || !r.ok) {
                var e = codeError((r && r.code) || 'server');
                e.kind = name;
                e.added = added;
                e.skipped = skipped;
                throw e;
              }
              ids[entry.key] = r.value.id;
              byName[name0] = r.value.id;
              added[name]++;
            });
          });
        }, Promise.resolve());
      });
    }
    var same = function (v) {
      return copy(v);
    };
    return kindStep('monsters', monsters, same)
      .then(function () {
        return kindStep('items', items, same);
      })
      .then(function () {
        return kindStep('encounters', encounters, function (v) {
          var out = copy(v);
          out.entries = out.entries
            .filter(function (e) {
              return Object.prototype.hasOwnProperty.call(ids, e.monsterKey);
            })
            .map(function (e) {
              return { monsterId: ids[e.monsterKey], count: e.count };
            });
          return out;
        });
      })
      .then(function () {
        return kindStep('loot', loot, function (v) {
          var out = copy(v);
          out.entries = out.entries.map(function (e) {
            var r = { text: e.text, weight: e.weight };
            if (e.itemKey !== undefined && Object.prototype.hasOwnProperty.call(ids, e.itemKey))
              r.itemId = ids[e.itemKey];
            if (e.aiText !== undefined) r.aiText = e.aiText;
            return r;
          });
          return out;
        });
      })
      .then(function () {
        return { added: added, skipped: skipped };
      });
  }

  /** The record a pack entry stands for, with its key fields replaced by ids from `ids` ({ key: id }; a key not in
      it keeps the key as its id). For checking pack records with their validators. */
  function record(kind, entry, ids) {
    var map = ids && typeof ids === 'object' ? ids : {};
    var v = copy(entry && entry.value ? entry.value : entry);
    var field = kind === 'encounters' ? 'monsterKey' : kind === 'loot' ? 'itemKey' : null;
    if (field) {
      v.entries = arr(v.entries).map(function (e) {
        var k = e[field];
        delete e[field];
        if (typeof k === 'string') e[field === 'monsterKey' ? 'monsterId' : 'itemId'] = map[k] || k;
        return e;
      });
    }
    return v;
  }

  return {
    version: Number.isInteger(DATA.version) ? DATA.version : 1,
    monsters: monsters,
    items: items,
    encounters: encounters,
    loot: loot,
    boxes: boxes,
    addTo: addTo,
    record: record,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCPack;
