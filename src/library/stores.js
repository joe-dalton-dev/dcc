'use strict';
/* global DCCLibrary, module, require, crypto, btoa, atob */
/* exported DCCLibraryStores */
/* The GM library page's two stores (spec L2-AC8), with the same result shapes as libraryStore (src/library/store.js):
   an object with monsters, items, encounters and loot, each giving list({ limit, cursor }), get(id), create(value),
   update(id, value, version) and remove(id), all returning a Promise of
     { ok: true, value }               value is a row { id, version, value, updated }, or { items, cursor } for list
     { ok: true }                      for remove
     { ok: false, code }               code 'invalid' (with errors), 'not_found', 'stale' or 'limit'
   plus, here only: 'storage' (this device's localStorage threw or holds something unreadable), 'network' (fetch
   failed) and 'server' (any other answer from the table server, with its status).
   - localStore(storage): this device. One localStorage key per kind, `dcc.lib.<kind>`, holding the rows as JSON.
   - apiStore(fetch, base): the L-Routes client (spec "L-Routes"), base '/api/library' by default.
   Plain script: defines the global DCCLibraryStores, and module.exports under Node. */
var DCCLibraryStores = (function () {
  var L = typeof DCCLibrary !== 'undefined' ? DCCLibrary : require('./library.js');

  var KINDS = {
    monsters: { prefix: 'm_', validate: L.validateMonster, cap: 500 },
    items: { prefix: 'i_', validate: L.validateItem, cap: 1000 },
    encounters: { prefix: 'e_', validate: L.validateEncounter, cap: 200 },
    loot: { prefix: 'l_', validate: L.validateLootTable, cap: 100 },
  };
  var KEY = 'dcc.lib.';
  var LIST_DEFAULT = 50;
  var LIST_MAX = 100;
  var BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
  var NOT_FOUND = { ok: false, code: 'not_found' };

  function fail(code) {
    return { ok: false, code: code };
  }
  function invalid(errors) {
    return { ok: false, code: 'invalid', errors: errors };
  }
  function copy(v) {
    return JSON.parse(JSON.stringify(v));
  }
  function isPlain(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /** A new id: the kind's prefix and 20 lowercase base32 characters from crypto.getRandomValues (as store.js). */
  function newId(prefix) {
    var bytes = crypto.getRandomValues(new Uint8Array(20));
    var id = prefix;
    for (var i = 0; i < bytes.length; i++) id += BASE32[bytes[i] & 31];
    return id;
  }

  /** 'YYYY-MM-DD HH:MM:SS.SSS' (UTC), as store.js: sorts as text. */
  function stamp(ms) {
    return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
  }
  /** Now, or 1 ms after the newest row if that is later: "newest first" is the order of writes. */
  function nextStamp(rows) {
    var now = Date.now();
    var last = NaN;
    rows.forEach(function (r) {
      var t = Date.parse(r.updated.replace(' ', 'T') + 'Z');
      if (Number.isFinite(t) && !(t <= last)) last = t;
    });
    return stamp(Number.isFinite(last) && last >= now ? last + 1 : now);
  }
  function newestFirst(a, b) {
    if (a.updated !== b.updated) return a.updated < b.updated ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  }

  // The cursor: base64url of [updated, id] of the last row returned (ids and stamps are ASCII).
  function encodeCursor(row) {
    return btoa(JSON.stringify([row.updated, row.id]))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  function decodeCursor(cursor) {
    if (typeof cursor !== 'string' || cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
    try {
      var v = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')));
      if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') return null;
      return v;
    } catch (e) {
      return null;
    }
  }
  /** list's options -> { limit, after } or an 'invalid' result (as store.js). */
  function listOpts(opts) {
    var o = isPlain(opts) ? opts : {};
    var limit = o.limit === undefined || o.limit === null || o.limit === '' ? LIST_DEFAULT : o.limit;
    if (typeof limit === 'string' && /^\d{1,3}$/.test(limit)) limit = Number(limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) return invalid([{ path: 'limit', code: 'range' }]);
    var after = null;
    if (o.cursor !== undefined && o.cursor !== null && o.cursor !== '') {
      after = decodeCursor(o.cursor);
      if (!after) return invalid([{ path: 'cursor', code: 'type' }]);
    }
    return { limit: limit, after: after };
  }

  // ---------------------------------------------------------------- this device

  function localKind(storage, name) {
    var k = KINDS[name];
    var key = KEY + name;
    var idShape = new RegExp('^' + k.prefix + '[a-z2-7]{20}$');

    // The stored rows, each checked again (the value through the validator): a row that fails is left out.
    // Throws 'storage' when storage is missing, throws, or holds something that is not a list.
    function read() {
      var raw;
      try {
        raw = storage.getItem(key);
      } catch (e) {
        throw new Error('storage');
      }
      if (raw === null || raw === undefined) return [];
      var list;
      try {
        list = JSON.parse(raw);
      } catch (e) {
        throw new Error('storage');
      }
      if (!Array.isArray(list)) throw new Error('storage');
      var rows = [];
      list.forEach(function (r) {
        if (!isPlain(r) || typeof r.id !== 'string' || !idShape.test(r.id)) return;
        if (!Number.isInteger(r.version) || r.version < 1 || typeof r.updated !== 'string') return;
        var v = k.validate(r.value);
        if (v.ok) rows.push({ id: r.id, version: r.version, value: v.value, updated: r.updated });
      });
      return rows;
    }
    function write(rows) {
      try {
        storage.setItem(key, JSON.stringify(rows));
      } catch (e) {
        throw new Error('storage');
      }
    }
    // Runs fn(rows) and turns a storage failure into { ok: false, code: 'storage' }.
    function guard(fn) {
      return new Promise(function (resolve) {
        try {
          resolve(fn(read()));
        } catch (e) {
          resolve(fail('storage'));
        }
      });
    }
    function find(rows, id) {
      for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return i;
      return -1;
    }

    return {
      list: function (opts) {
        var o = listOpts(opts);
        if (o.ok === false) return Promise.resolve(o);
        return guard(function (rows) {
          rows.sort(newestFirst);
          if (o.after) {
            var a = { updated: o.after[0], id: o.after[1] };
            rows = rows.filter(function (r) {
              return newestFirst(r, a) > 0;
            });
          }
          var page = rows.slice(0, o.limit);
          var cursor = rows.length > o.limit ? encodeCursor(page[page.length - 1]) : null;
          return { ok: true, value: { items: copy(page), cursor: cursor } };
        });
      },
      get: function (id) {
        return guard(function (rows) {
          var i = typeof id === 'string' ? find(rows, id) : -1;
          return i < 0 ? NOT_FOUND : { ok: true, value: copy(rows[i]) };
        });
      },
      create: function (value) {
        var v = k.validate(value);
        if (!v.ok) return Promise.resolve(invalid(v.errors));
        return guard(function (rows) {
          if (rows.length >= k.cap) return fail('limit');
          var id;
          do id = newId(k.prefix);
          while (find(rows, id) >= 0);
          var row = { id: id, version: 1, value: v.value, updated: nextStamp(rows) };
          rows.push(row);
          write(rows);
          return { ok: true, value: copy(row) };
        });
      },
      update: function (id, value, version) {
        var v = k.validate(value);
        if (!v.ok) return Promise.resolve(invalid(v.errors));
        if (!Number.isInteger(version) || version < 1)
          return Promise.resolve(invalid([{ path: 'version', code: 'type' }]));
        return guard(function (rows) {
          var i = typeof id === 'string' ? find(rows, id) : -1;
          if (i < 0) return NOT_FOUND;
          if (rows[i].version !== version) return fail('stale');
          var row = { id: id, version: version + 1, value: v.value, updated: nextStamp(rows) };
          rows[i] = row;
          write(rows);
          return { ok: true, value: copy(row) };
        });
      },
      remove: function (id) {
        return guard(function (rows) {
          var i = typeof id === 'string' ? find(rows, id) : -1;
          if (i < 0) return NOT_FOUND;
          rows.splice(i, 1);
          write(rows);
          return { ok: true };
        });
      },
    };
  }

  /** This device's store. `storage` is window.localStorage (or null when the browser blocks it: every call is then
      { ok: false, code: 'storage' }). */
  function localStore(storage) {
    var out = {};
    Object.keys(KINDS).forEach(function (name) {
      out[name] = localKind(storage, name);
    });
    return out;
  }

  // ---------------------------------------------------------------- the table (L-Routes)

  var CODES = ['invalid', 'not_found', 'stale', 'limit'];

  function apiKind(fetchFn, base, name) {
    var k = KINDS[name];
    var root = base + '/' + name;

    // One request -> { status, data } (data: the parsed JSON body or null), or null when fetch failed.
    function call(method, path, body) {
      var init = {
        method: method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      var res;
      return Promise.resolve()
        .then(function () {
          return fetchFn(root + path, init);
        })
        .then(function (r) {
          res = r;
          if (res.status === 204) return null;
          return res.json().catch(function () {
            return null;
          });
        })
        .then(
          function (data) {
            return { status: res.status, data: data };
          },
          function () {
            return null;
          },
        );
    }
    // A failed answer -> { ok: false, code } (409 without a known code: 'limit' for a create, else 'stale')
    function failure(r, conflict) {
      if (!r) return fail('network');
      var code = isPlain(r.data) && CODES.indexOf(r.data.code) >= 0 ? r.data.code : null;
      if (r.status === 400) {
        var out = invalid(isPlain(r.data) && Array.isArray(r.data.errors) ? r.data.errors : []);
        if (code && code !== 'invalid') out.code = code;
        return out;
      }
      if (r.status === 404) return NOT_FOUND;
      if (r.status === 409) return fail(code === 'limit' || code === 'stale' ? code : conflict);
      return { ok: false, code: 'server', status: r.status };
    }
    function row(r) {
      var d = r.data;
      if (!isPlain(d) || typeof d.id !== 'string' || !Number.isInteger(d.version))
        return { ok: false, code: 'server', status: r.status };
      return {
        ok: true,
        value: { id: d.id, version: d.version, value: d.value, updated: d.updated === undefined ? null : d.updated },
      };
    }
    function idPath(id) {
      return '/' + encodeURIComponent(String(id));
    }

    return {
      list: function (opts) {
        var o = listOpts(opts);
        if (o.ok === false) return Promise.resolve(o);
        var q = '?limit=' + o.limit + (isPlain(opts) && o.after ? '&cursor=' + encodeURIComponent(opts.cursor) : '');
        return call('GET', q).then(function (r) {
          if (!r || r.status !== 200) return failure(r, 'stale');
          if (!isPlain(r.data) || !Array.isArray(r.data.items)) return { ok: false, code: 'server', status: r.status };
          return {
            ok: true,
            value: { items: r.data.items, cursor: typeof r.data.cursor === 'string' ? r.data.cursor : null },
          };
        });
      },
      get: function (id) {
        return call('GET', idPath(id)).then(function (r) {
          return r && r.status === 200 ? row(r) : failure(r, 'stale');
        });
      },
      create: function (value) {
        var v = k.validate(value);
        if (!v.ok) return Promise.resolve(invalid(v.errors));
        return call('POST', '', v.value).then(function (r) {
          return r && (r.status === 201 || r.status === 200) ? row(r) : failure(r, 'limit');
        });
      },
      update: function (id, value, version) {
        var v = k.validate(value);
        if (!v.ok) return Promise.resolve(invalid(v.errors));
        if (!Number.isInteger(version) || version < 1)
          return Promise.resolve(invalid([{ path: 'version', code: 'type' }]));
        return call('PUT', idPath(id), { version: version, value: v.value }).then(function (r) {
          return r && r.status === 200 ? row(r) : failure(r, 'stale');
        });
      },
      remove: function (id) {
        return call('DELETE', idPath(id)).then(function (r) {
          return r && (r.status === 204 || r.status === 200) ? { ok: true } : failure(r, 'stale');
        });
      },
    };
  }

  /** The L-Routes client: `fetchFn` is window.fetch (or a stand-in), `base` the routes' root ('/api/library'). */
  function apiStore(fetchFn, base) {
    var b = typeof base === 'string' && base !== '' ? base.replace(/\/+$/, '') : '/api/library';
    var out = {};
    Object.keys(KINDS).forEach(function (name) {
      out[name] = apiKind(fetchFn, b, name);
    });
    return out;
  }

  return { KINDS: Object.keys(KINDS), KEY_PREFIX: KEY, localStore: localStore, apiStore: apiStore, newId: newId };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCLibraryStores;
