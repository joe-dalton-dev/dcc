/* DCC Crawler Tools: the sample crawlers (DCCSamples), spec F1-AC9 and Interfaces.
   Plain script, no imports, like rules.js: defines the global DCCSamples and also works under Node (require).
   Three original sample crawlers (Dana, Marcus, Sam), moved unchanged from the builder page (stage 1). They are
   builder drafts: the builder shows them in an empty party, and a new live party starts with them (codes()).
   No characters, items or monsters from the game (CLAUDE.md). */
var DCCSamples = (function () {
  'use strict';
  var R = typeof DCCRules !== 'undefined' ? DCCRules : require('./rules.js');

  // smp: 1 marks a sample; the builder clears the samples when a real crawler is added
  var RAW = [
    {
      m: 'who',
      n: 'Dana (sample)',
      no: '2041187',
      a: [4, 0, 0, 0, 0, 4, 0, 4],
      lp: [
        { b: 2, pk: ['Escape Artist', 'Running'] },
        { b: 5, pk: ['Jumping', 'Throwing'] },
        { b: 11, pk: ['Survival', 'Tactics'] },
        { b: 8, pk: ['Climbing', 'Endurance'] },
      ],
      ord: null,
      cb: { k: 'weapon', n: 'Warhammer', st: 'STR' },
      smp: 1,
    },
    {
      m: 'who',
      n: 'Marcus (sample)',
      no: '1650302',
      a: [2, 3, 2, 4, 2, 3, 2, 3],
      lp: [
        { b: 5, pk: ['Fabricate', 'Engineering'] },
        { b: 10, pk: ['Investigation', 'Repair'] },
        { b: 3, pk: ['Detect Lies', 'First Aid'] },
        { b: 3, pk: ['Aiming', 'Perception'] },
      ],
      ord: null,
      cb: { k: 'spell', n: 'Fire Fingers', st: 'INT' },
      smp: 1,
    },
    {
      m: 'real',
      n: 'Sam (sample)',
      no: '8887123',
      ra: [2, 2, 1, 1, 2, 1, 0, 1, 1, 0],
      lp: [
        { b: 7, pk: ['Climbing', 'Swimming'] },
        { b: 0, pk: ['Animal Handling', 'Tracking'] },
        {
          b: -1,
          cn: 'Welder',
          cs: [
            { n: 'Welding', st: 'DEX' },
            { n: 'Fabricate', st: '' },
          ],
        },
        {
          b: -1,
          cn: 'Fly fishing',
          cs: [
            { n: 'Fly Tying', st: 'DEX' },
            { n: 'Survival', st: '' },
          ],
        },
      ],
      ord: null,
      cb: { k: 'fist', n: "Wrasslin'", st: 'STR' },
      smp: 1,
    },
  ];

  // Filled in exactly as the builder did: draft defaults first, then every life path stage completed
  var DRAFTS = RAW.map(function (p) {
    return Object.assign({ an: false, sp: '', sz: 'Small' }, p, {
      lp: p.lp.map(function (L) {
        return Object.assign(
          {
            pk: [],
            cn: '',
            cs: [
              { n: '', st: '' },
              { n: '', st: '' },
            ],
          },
          L,
        );
      }),
    });
  });

  // The samples' DCC5. party codes, in order
  function codes() {
    return DRAFTS.map(function (p) {
      return R.encode(p);
    });
  }

  return { DRAFTS: DRAFTS, codes: codes };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCSamples;
