// Test-only shim: exposes the v1 published builder's rules code (prior-art/builder-v1-published.html)
// under the DCCRules names from docs/ARCHITECTURE.md, so the unit tests can be run against v1 to show
// which checks v1 already meets and which fail for the right reason (new API / new behaviour).
// Usage: DCC_RULES_PATH=tests/support/v1_rules_shim.cjs node --test tests/unit/
// Functions v1 does not have (derived, heldOutside, clash, deadEnd, stageWarning, dodgeRank, UNTRAINED_NOTE,
// RANK_DIE, ANIMAL_NATURAL) are left undefined on purpose.
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../../prior-art/builder-v1-published.html'), 'utf8');
const cut = (from, to) => {
  const i = html.indexOf(from), j = html.indexOf(to, i);
  if (i < 0 || j < 0) throw new Error('v1 shim: marker not found ' + from);
  return html.slice(i, j);
};
const body = [
  cut('const ST=', 'const load='),
  cut('const steps=', 'const hotlist='),
  cut('const enc=', 'const myCode='),
  `return {STATS:ST,STAT_NAMES:SN,ARRAY:ARR,ERAS_HUMAN:ERAH,ERAS_ANIMAL:ERAA,LIFE_HUMAN:LPH,LIFE_ANIMAL:LPA,
    SKILLS:SKD,SPELLS:SPD,WEAPONS,FISTS,ANIMAL_ONLY,AI_FAVOR:AIF,NOTES,QUESTIONS:Q,MEASURES:RQ,PASS,
    modOf,fmtMod,rankDie,eras,lifeTables:lpt,lean,autoOrder,order,stats,lpSkills,skills,attackLine,problems,
    encode:p=>enc(pick(p)),decode:dec};`
].join('\n');
module.exports = new Function(body)();
