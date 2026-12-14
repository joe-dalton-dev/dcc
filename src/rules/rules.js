/* DCC Crawler Tools: the ONE shared rules module (spec A8).
   Plain ES2019 script, no imports. Defines the global DCCRules and also works under Node (require).
   Source docs: the DCC RPG project docs 01-12 (claude/*.md); docs/RULES.md is the condensed summary.
   Data values are copied unchanged from the published v1 builder unless a comment says otherwise. */
var DCCRules = (function () {
  'use strict';

  // ---------------------------------------------------------------- data

  // The five stats and their names, doc 02 §2
  var STATS = ['STR','INT','CON','DEX','CHA'];
  var STAT_NAMES = {STR:'Strength',INT:'Intelligence',CON:'Constitution',DEX:'Dexterity',CHA:'Charisma'};
  // Standard array, doc 02 §2 (GM decision: everyone uses it; answers only set the order)
  var ARRAY = [6,5,4,3,2];

  // Life path stages and ranks: human Tables 1-4, animal Tables 5-8, doc 02 §3
  var ERAS_HUMAN = [{g:'Childhood',rk:1,t:'Table 1',q:'Which kid were you?'},{g:'Adolescence',rk:1,t:'Table 2',q:'How did you spend your teens?'},{g:'Career',rk:3,t:'Table 3',q:'What do you do for work?'},{g:'Hobby',rk:2,t:'Table 4',q:'What\'s your hobby?'}];
  var ERAS_ANIMAL = [{g:'Youth',rk:1,t:'Table 5',q:'How did you come into the world?'},{g:'Training',rk:1,t:'Table 6',q:'What kind of training did you get?'},{g:'Adult',rk:3,t:'Table 7',q:'What kind of grown-up animal are you?'},{g:'Quirk',rk:2,t:'Table 8',q:'What\'s your quirk?'}];

  // Life path backgrounds, [stage][bg] = [name, [skill, skill, skill]]: human Tables 1-4, doc 02 §3
  var LIFE_HUMAN = [
 [['Latchkey Kid',['Streetwise','Perception','Stealth']],['Crafty Kid',['Fabricate','Repair','Salvage']],['Excitable Kid',['Escape Artist','Endurance','Running']],['Gymnast',['Endurance','Jumping','Performance']],['Military Brat',['Deception','Streetwise','Tactics']],['MMO Kid',['Fabricate','Engineering','Tactics']],['Only Child',['Good First Impression','Investigation','Negotiation']],['Outdoor Kid',['Animal Handling','Climbing','Swimming']],['Problem Child',['Intimidate','Deception','Pugilism']],['Scamp',['Hide in Shadows','Jumping','Throwing']],['Teacher\'s Pet',['Catcher','Perception','Good First Impression']],['Wild Child',['Stealth','Survival','Running']]],
 [['Family Farm',['Animal Handling','Fabricate','Tracking']],['Drama Nerd',['Fabricate','Deception','Performance']],['Drop-Out',['Chopper Pilot','Streetwise','Survival']],['Greek Life',['Negotiation','Intimidate','Taunt']],['Influencer',['Negotiation','Persuasion','Performance']],['Jock',['Endurance','Jumping','Throwing']],['McJob',['Determine Value','Negotiation','Repair']],['Popular',['Good First Impression','Perception','Persuasion']],['Religious',['Catcher','First Aid','Persuasion']],['Student Government',['Deception','Persuasion','Investigation']],['Nerd',['Investigation','Repair','Fabricate']],['Weirdo',['Streetwise','Intimidate','Fabricate']]],
 [['Criminal',['Deception','Stealth','Streetwise']],['Service Industry',['Dagger','Endurance','Sleight of Hand']],['Small Business Owner',['Determine Value','Negotiation','Perception']],['Medical',['Sleight of Hand','Detect Lies','First Aid']],['Law Enforcement',['Detect Lies','Handgun','Investigation']],['Gig Worker',['Driving','Escape Artist','Negotiation']],['Teacher',['Detect Lies','Perception','Performance']],['Office Drone',['Dumpster Diving','Endurance','Investigation']],['Entertainer',['Deception','Good First Impression','Performance']],['Unhoused',['Dumpster Diving','Streetwise','Survival']],['Middle Manager',['Deception','Intimidate','Negotiation']],['Military',['Handgun','Survival','Tactics']]],
 [['Collector',['Fabricate','Determine Value','Investigation']],['Cosplay',['Fabricate','Performance','Salvage']],['Drinker',['Deception','Intimidate','Streetwise']],['Gamer',['Aiming','Perception','Tactics']],['Gym Rat',['Running','Endurance','Swimming']],['Hunting',['Tracking','Shotgun','Stealth']],['Music',['Perception','Performance','Sleight of Hand']],['Motorsports',['Driving','Repair','Salvage']],['Climber',['Climbing','Jumping','Endurance']],['Pop Culture',['Determine Value','Investigation','Perception']],['Tinkering',['Engineering','Repair','Salvage']],['Travel',['Endurance','Negotiation','Streetwise']]]
];
  // Animal Tables 5-8, doc 02 §3
  var LIFE_ANIMAL = [
 [['Abandoned',['Hide in Shadows','Endurance','Survival']],['Farmed',['Escape Artist','Climbing','Light on Your Feet']],['Litter-Raised',['Animal Handling','Detect Lies','Back Claw']],['Pampered',['Negotiation','Good First Impression','Persuasion']],['Runt',['Hide in Shadows','Escape Artist','Stealth']],['Stray',['Back Claw','Streetwise','Survival']]],
 [['Clever',['Investigation','Detect Lies','Dodge']],['Free Range',['Escape Artist','Survival','Tracking']],['Pack Mentality',['Animal Handling','Persuasion','Tactics']],['Mischievous',['Deception','Persuasion','Sleight of Hand']],['Watcher',['Ambush','Investigation','Perception']],['Well-Trained',['Light on Your Feet','Catcher','Performance']]],
 [['Guard',['Catcher','Perception','Taunt']],['Pile of Floof',['Escape Artist','Deception','Persuasion']],['Scrapper',['Light on Your Feet','Streetwise','Survival']],['Show Animal',['Good First Impression','Light on Your Feet','Performance']],['Support Animal',['Determine Value','First Aid','Perception']],['Working',['Animal Handling','Endurance','Perception']]],
 [['Chow Hound',['Dumpster Diving','Investigation','Intimidate']],['Cuddly',['Good First Impression','Persuasion','Negotiation']],['Curious',['Climbing','Perception','Swimming']],['Hunter',['Hide in Shadows','Stealth','Tracking']],['Playful',['Persuasion','Dodge','Intimidate']],['Social',['Animal Handling','Taunt','Perception']]]
];

  // Book skills, doc 02 §6: name: [stat, kind, check, attack info [range, base die, damage type, damage stat]]
  var SKILLS = {
 'Aiming':['—','Passive','Passive (ranged attacks)'],'Ambush':['INT','Utility','INT-Opposed'],'Animal Handling':['CHA','Utility','INT-Opposed'],
 'Axe':['STR','Attack','Evade',['Melee','1d6','Slashing','STR']],'Bow':['DEX','Attack','Evade',['Ranged 100 ft, two hands','1d6','Piercing','STR']],
 'Catcher':['—','Passive','Passive, Interrupt'],'Chopper Pilot':['DEX','Utility','Unopposed'],'Climbing':['STR','Utility','Unopposed'],
 'Club':['STR','Attack','Evade',['Melee','1d6','Bludgeoning','STR']],'Crossbow':['DEX','Attack','Evade',['Ranged 50 ft, two hands, once per round','1d8','Piercing','']],
 'Dagger':['DEX','Attack','Evade',['Melee','1d4','Piercing','STR']],'Deception':['CHA','Utility','INT-Opposed'],'Detect Lies':['INT','Utility','CHA-Opposed'],
 'Detect Trap':['INT','Utility','Unopposed'],'Determine Value':['—','Passive','Passive'],'Dodge':['—','Passive','Passive'],'Driving':['DEX','Utility','Unopposed'],
 'Dumpster Diving':['INT','Utility','Unopposed'],'Endurance':['CON','Utility','Unopposed'],'Engineering':['INT','Utility','Unopposed'],
 'Escape Artist':['DEX','Utility','Unopposed or STR-Opposed'],'Explosives Handling':['INT','Utility','Unopposed'],'Fabricate':['INT','Utility','Unopposed'],
 'Find Crawler':['—','Passive','Passive'],'First Aid':['INT','Utility','Unopposed'],'Foot Soldier':['STR','Attack','Evade',['Melee','1d4','Bludgeoning','STR']],
 'Goblin Explosives':['INT','Utility','Unopposed'],'Good First Impression':['CHA','Utility','INT-Opposed'],'Handgun':['DEX','Attack','Evade',['Ranged 150 ft','1d8','Piercing','']],
 'Hide in Shadows':['DEX','Utility','INT-Opposed'],'Improvised Weapons':['STR','Attack','Evade',['Melee','1d4','Bludgeoning','STR']],
 'Incendiary Device Handling':['INT','Utility','Unopposed'],'Intimidate':['STR','Utility','CHA-Opposed'],'Investigation':['INT','Utility','Unopposed'],
 'Javelin':['DEX','Attack','Evade',['Ranged 40 ft','1d8','Piercing','STR']],'Jumping':['STR','Utility','Unopposed'],'Lockpicking':['DEX','Utility','Unopposed'],
 'Longsword':['STR','Attack','Evade',['Melee','1d8','Slashing','STR']],'Negotiation':['CHA','Utility','INT-Opposed'],
 'Noggin Nocker':['STR','Attack','Evade',['Melee','1d4','Bludgeoning','CON']],'Perception':['INT','Utility','Unopposed'],'Performance':['CHA','Utility','Unopposed'],
 'Persuasion':['CHA','Utility','INT-Opposed'],'Polearm':['STR','Attack','Evade',['Melee, reach 10 ft, two hands','1d8','Piercing','STR']],
 'Pugilism':['DEX','Attack','Evade',['Melee','1d2','Bludgeoning','STR']],'Quarterstaff':['STR','Attack','Evade',['Melee, reach 10 ft, two hands','1d6','Bludgeoning','STR']],
 'Regeneration':['—','Passive','Passive'],'Repair':['INT','Utility','Unopposed'],'Running':['DEX','Utility','Unopposed'],'Salvage':['INT','Utility','Unopposed'],
 'Shotgun':['DEX','Attack','Evade',['Ranged 30 ft, two hands','1d10','Piercing','']],'Shuriken':['DEX','Attack','Evade',['Ranged 30 ft','1d4','Piercing','STR']],
 'Sleight of Hand':['DEX','Utility','INT-Opposed'],'Slingshot':['DEX','Attack','Evade',['Ranged 30 ft, two hands','1d2','Bludgeoning','STR']],
 'Stealth':['DEX','Utility','INT-Opposed'],'Streetwise':['CHA','Utility','Unopposed'],'Survival':['CON','Utility','Unopposed'],'Swimming':['STR','Utility','Unopposed'],
 'Tactics':['INT','Utility','Unopposed'],'Taunt':['CHA','Utility','INT-Opposed, Interrupt'],'Throwing':['STR','Utility','Unopposed, or vs Evade to hit a foe'],
 'Tracking':['INT','Utility','Unopposed'],'Unarmed Combat':['STR','Attack','Evade',['Melee','1d4','Bludgeoning','STR']],
 'Back Claw':['STR','Attack','Evade',['Melee','1d6','Slashing','STR']],'Bite':['STR','Attack','Evade',['Melee, target needs an appendage','1d8','Piercing','STR']],'Slice Attack':['DEX','Attack','Evade',['Melee','1d4','Slashing','STR']],'Light on Your Feet':['DEX','Utility','Unopposed'],
 'Warhammer':['STR','Attack','Evade',['Melee, two hands','1d10','Bludgeoning','STR']],'Wrasslin\'':['STR','Attack','Evade',['Melee, two hands','1d4','Bludgeoning','STR']]
};
  // Skills only animals may take, doc 02 §3 (animal tables) and §4
  var ANIMAL_ONLY = ['Back Claw','Bite','Slice Attack','Light on Your Feet'];
  // Weapon skills a human may walk in with, doc 02 §4 / §6
  var WEAPONS = ['Axe','Bow','Club','Crossbow','Dagger','Handgun','Improvised Weapons','Javelin','Longsword','Polearm','Quarterstaff','Shotgun','Shuriken','Slingshot','Warhammer'];
  // Specialised unarmed styles, doc 02 §6
  var FISTS = ['Foot Soldier','Noggin Nocker','Pugilism','Wrasslin\''];
  // Animal natural weapons for the second combat skill (GM ruling, doc 12)
  var ANIMAL_NATURAL = ['Bite', 'Back Claw'];
  // Starting spells, doc 02 §4: [mana, range, base die, damage type, AI favor]
  var SPELLS = {'Dirt Clod':[1,'100 ft','1d2','Bludgeoning',2],'Fire Fingers':[3,'Melee','1d4','Fire',1],'Frost Scar':[2,'Melee','1d4','Ice',1],'Shock Treatment':[2,'30 ft','1d2','Electric',2],'Soul Collector':[4,'50 ft','1d4','Necrotic',1]};
  // AI Favor tags on attacks, doc 02 §6
  var AI_FAVOR = {'Unarmed Combat':1,'Improvised Weapons':1,'Dagger':1,'Shuriken':1,'Slingshot':2,'Foot Soldier':1,'Noggin Nocker':1,'Pugilism':2,'Wrasslin\'':1,'Slice Attack':1};
  // What each skill does and its rank 5 upgrade, summarised in our own words, doc 02 §6
  var NOTES = {
 'Aiming':['On a ranged attack, take Disadvantage to add your Aiming ranks; a hit adds 1d4 damage.','+1d4 more damage'],
 'Ambush':['When a mob heads your way unaware, win an INT-opposed check to act first, attacking with Advantage.','Surprise attacks add an Ambush rank damage die'],
 'Animal Handling':['Calm, befriend or guide animals. On a success the animal won\'t attack you.','Pick an animal type: Advantage against it'],
 'Catcher':['Leap in and take a direct hit meant for an adjacent ally (a 10 ft Step is allowed). No Evade.','+5 DR when taking hits this way'],
 'Chopper Pilot':['Stunts, races and chases on a motorcycle. Disadvantage on attacks while piloting.','Your chopper gets +5 Move'],
 'Climbing':['Fast or dangerous climbs. Check every minute. Disadvantage on attacks while climbing.','Check every 5 minutes'],
 'Deception':['Lie and get away with it. Disadvantage if the target has Detect Lies.','Use it while gambling'],
 'Detect Lies':['Sense whether someone is lying to you.','A failed check never gets worse than a Fail'],
 'Detect Trap':['Spot non-magic traps on a room, door or chest. Disadvantage scanning a whole room or while moving.','Detect magic traps too'],
 'Determine Value':['Your inventory sorts by value (no gold shown). Ranks only rise by magic.','Tabbed inventory with item history'],
 'Dodge':['+1 Evade buff. Advances through Evading until rank 5.','+1 more Evade, and an extra 5 ft Step when you Evade'],
 'Driving':['Chases, stunts and dodging wrecks. Disadvantage on attacks while driving.','No Disadvantage attacking while driving'],
 'Dumpster Diving':['An hour searching a 50 ft square turns up what you need or something interesting.','Also find a rank die\'s worth of Misc. Junk'],
 'Endurance':['Keep going through grinding, long walks and hard work without getting Fatigued.','Ignore the effects of a Major Fail on these checks'],
 'Engineering':['Build things with moving parts, fluids or chemicals from junk. No vehicles.','Pick a specialty item: Advantage making it'],
 'Escape Artist':['Slip out of restraints, or out of being Held (STR-opposed).','Escape unseen, then take a Step'],
 'Explosives Handling':['Safely handle standard explosives. Throw them with Throwing.','Identify type, status and materials of explosives'],
 'Fabricate':['Make simple mundane items without moving parts from junk.','Pick a specialty item: Advantage making it'],
 'Find Crawler':['Your HUD shows crawlers within 1,000 ft. Ranks only rise by magic.','Range grows to 5 miles'],
 'First Aid':['The patient regains 1 health slot, more on better successes. Once per rest.','Spend 5 minutes to also heal a Minor Injury'],
 'Goblin Explosives':['Safely use goblin explosives. A natural 1 to 4 is a critical fail.','Critical fail only on 3 or less, and you can identify them'],
 'Good First Impression':['A wary NPC or mob approaches with curiosity instead of attacking. Individuals only.','Lower-level mobs leave your party alone unless attacked'],
 'Hide in Shadows':['Stay hidden in shadow or out of sight. Advantage behind cover bigger than you.','Works in dim light without cover'],
 'Incendiary Device Handling':['Safely handle incendiary devices. Throw them with Throwing.','Identify type, status and materials of incendiaries'],
 'Intimidate':['Scare the wits out of a foe. On a success it gains the Staggered debuff.','The target can only use its actions to move away'],
 'Investigation':['Ten minutes studying an area or puzzle teaches you something useful. One action when Looking for Clues.','Advantage in areas you know'],
 'Jumping':['A running leap of up to rank + STR feet, 1 ft high.','Add your DEX to the height'],
 'Lockpicking':['Pick a lock in floor-number minutes. Disadvantage without proper tools.','No noise and no trace'],
 'Negotiation':['Haggle a price 10% in your favor. Not with your own party.','Party members get your price too'],
 'Perception':['Notice details others miss. Also used when Looking for Clues.','Halve the penalty for cluttered areas'],
 'Performance':['Wow an audience with your chosen performance type (comedy, guitar, screamo…).','Add a second performance type'],
 'Persuasion':['About 10 minutes of talk gets someone to follow a reasonable suggestion.','They follow as long as it isn\'t too costly for them'],
 'Regeneration':['Heal 1 health slot every round, or every other round, depending on rank vs CON.','Minor and Major Injuries clear over time'],
 'Repair':['Two hours fixes simple broken items without moving parts.','Repair things with moving parts'],
 'Running':['Races, chases and sprints. Check every minute, +1 per 10 ft of Move.','Check every 2 minutes, and +5 ft Move'],
 'Salvage':['An hour taking something apart recovers about half its useful materials.','Salvaging takes 30 minutes'],
 'Sleight of Hand':['Move small objects without being spotted, like shoplifting.','Pick the pockets of NPCs and mobs'],
 'Stealth':['Move undetected or surprise a mob. Before combat you gain a free non-attack action.','Your surprise action can be an attack with Advantage'],
 'Streetwise':['Pick up rumors, find shady goods and people, stay unnoticed in towns.','Hear an extra rumor'],
 'Survival':['Get through harsh, remote places with little food or water.','No extra damage from a Critical Fail'],
 'Swimming':['Swim when it matters. Check every 30 seconds; Fatigued after a minute.','Fatigued only after 2 minutes'],
 'Tactics':['Once per combat, give the party +1 on Attack, Damage or Evade checks.','Advantage if you watch the battlefield for 5 minutes first'],
 'Taunt':['Draw a mob\'s attack within 30 ft onto yourself.','Free Evade checks against taunted attacks'],
 'Throwing':['Throw up to your STR in pounds, out to STR × 10 ft. Also how you throw explosives.','Advantage throwing to someone who wants to catch it'],
 'Tracking':['Find and follow tracks. Check again every 15 minutes.','Follow tracks for 30 minutes between checks'],
 'Light on Your Feet':['Animal leap: rank × 2 ft far, DEX × 2 ft high.','Rank × 3 ft far, DEX × 3 ft high'],
 'Axe':['','+1d6 base damage'],'Club':['','+1d6 base damage'],'Improvised Weapons':['Swing anything from 1 lb up to your STR in pounds.','+1d4 base damage, and you can throw it Rank × 5 ft'],
 'Warhammer':['','+1d10 base damage'],'Dagger':['','+1d4 base damage, and it ignores DR'],'Longsword':['','+1d8 base damage'],
 'Polearm':['Attack 10 ft away, even diagonally.','+1d8 base damage'],'Quarterstaff':['Attack 10 ft away, even diagonally.','+1d6 base damage'],
 'Bow':['Needs ammunition.','+1d6 base damage'],'Crossbow':['Needs ammunition. Once per round.','+1d8 base damage'],'Handgun':['Needs ammunition. Reload after a Major Fail.','+1d8 base damage'],
 'Javelin':['','+1d8 base damage'],'Shotgun':['Needs ammunition. Reload after a Major Fail.','+1d10 base damage'],'Shuriken':['','+1d4 base damage, range 40 ft'],
 'Slingshot':['','+1d2 base damage, and range grows by your Strength in feet'],
 'Unarmed Combat':['A mix of every strike. Can\'t use Damage Effects.','+1d4 base damage'],
 'Foot Soldier':['Damage Effects: Powerful Strike or Smush.','+1d4 base damage'],
 'Noggin Nocker':['A headbutt. You lose 1 health slot on a hit. Damage Effects: Skullcracker or Powerful Strike.','+1d4 base damage, and no damage to you'],
 'Pugilism':['Punching. Damage Effects: Iron Punch or Powerful Strike.','+2d2 base damage'],
 'Wrasslin\'':['On a hit the target is Held. Damage Effects: Choke Out or Toss.','Keep someone Held at no action cost'],
 'Slice Attack':['Every animal starts with it.','+1d4 base damage'],'Back Claw':['','+1d6 base damage'],'Bite':['','+1d8 base damage'],
 'Dirt Clod':['A magical clod of dirt.','+2d2 base damage'],'Fire Fingers':['Flame leaps from your fingers.','+1d4 base damage'],
 'Frost Scar':['A frigid slice that leaves rime on the target.','+1d4, and the target can\'t heal itself next round'],
 'Shock Treatment':['Bolts of electricity from your fingers.','+1d2, or Stun the target instead of damaging it'],
 'Soul Collector':['Siphon the spirit from your target.','+1d4, plus bonus damage after killing blows'],
 'Heal':['Self only, heals 2 health slots. Max rank 1.','None']
};

  // Personality questions (a house method for setting the array order; GM decision)
  var QUESTIONS = [
 {g:'Childhood',q:'As a kid, you were the one who…',a:[
  ['Climbed everything, fell off everything, got back up','CON'],['Was gone on a bike until the streetlights came on','DEX'],['Took the toaster apart to see how it worked','INT'],['Talked your way out of every punishment','CHA'],['Ran the playground. Nobody messed with your friends','STR']]},
 {g:'Adolescence',q:'You got through your teens by…',a:[
  ['Sports. Practice every single day','STR'],['Band, theater, or anything with a stage','CHA'],['Working a part-time job and smiling at awful customers','CON'],['Head down, grades up, outlasting everyone','INT'],['Fixing cars in somebody\'s garage','DEX']]},
 {g:'Work',q:'At work, you\'re the one who…',a:[
  ['Lifts, hauls and builds','STR'],['Works the double shift without complaining','CON'],['Fixes what nobody else can figure out','INT'],['Gets the client to say yes','CHA'],['Is quickest on their feet when things go sideways','DEX']]},
 {g:'Weekends',q:'A free weekend looks like…',a:[
  ['Martial arts, climbing, or a rec league','STR'],['Music, dance, gaming, or anything with quick hands','DEX'],['Hosting: grill going, house full, nobody leaves hungry','CHA'],['Somewhere with no signal: hiking, camping, fishing','CON'],['A workshop, a puzzle, or a rabbit hole of research','INT']]},
 {g:'Under pressure',q:'The smoke alarm goes off at 3 a.m. You…',a:[
  ['Kick the door open and carry people out','STR'],['Are somehow already outside. With shoes on','DEX'],['Find the source and deal with it before the trucks arrive','INT'],['Call it in, count heads, give everyone a job','CHA'],['Go back in for one last sweep when you really shouldn\'t','CON']]},
 {g:'Social',q:'At a party, you\'re the one…',a:[
  ['Undefeated at beer pong and darts','DEX'],['On the dance floor, or holding the room with a story','CHA'],['Still standing at 4 a.m. after everyone else tapped out','CON'],['In the kitchen, deep in one conversation, noticing everything','INT'],['Carrying the keg, then fixing the speakers','STR']]},
 {g:'The stairwell',q:'The world is ending and the stairwell is open. Ten seconds. You grab…',a:[
  ['A crowbar or a sledgehammer','STR'],['A hiking pack and the bow you never really learned to use','CON'],['The toolbox. And all the duct tape','INT'],['Your pet, or your person','CHA'],['The biggest kitchen knife and a bad attitude','DEX']]},
 {g:'Your flaw',q:'Your friends would say your most annoying habit is…',a:[
  ['Never sitting still','DEX'],['Never giving a straight answer','CHA'],['Never dropping an argument. Ever','CON'],['Reading the manual. Twice. Out loud','INT'],['Saying "I can fix that" and reaching for a hammer','STR']]}
];
  // Real-world measures (house method; each answer counts 0-2 toward its stat, PASS counts 1)
  var MEASURES = [
 {st:'STR',q:'Your bench press, compared to your body weight',a:['Never tried, or the empty bar is plenty','Around half my body weight','My body weight or more']},
 {st:'STR',q:'Bringing in the groceries, you…',a:['Make two or three trips','Get it all in one trip, arms shaking','Take it all in one trip, plus the water crates']},
 {st:'DEX',q:'Stand on one leg with your eyes closed. Go on, try it now. You last…',a:['Under 5 seconds','5 to 20 seconds','Over 20 seconds. Bring on the tightrope']},
 {st:'DEX',q:'You drop your keys. You…',a:['Hear them hit the floor','Catch them about half the time','Snatch them before they pass your knee']},
 {st:'CON',q:'How often does a cold or flu knock you flat?',a:['Several times a year','Once or twice a year','Rarely. You can\'t remember the last time']},
 {st:'CON',q:'How long can you walk or hike before you\'re done for the day?',a:['An hour or so','A few hours','All day, and again tomorrow']},
 {st:'INT',q:'A new gadget, app or game rulebook lands in your lap. You…',a:['Wait for someone to show you','Work it out with the manual','Have it figured out before anyone opens the manual']},
 {st:'INT',q:'The most demanding thing you\'ve studied or trained for. Self-taught counts.',a:['School, and life since','A trade, a college degree or military training','An advanced degree, or expert level in your field']},
 {st:'CHA',q:'How often do strangers start talking to you?',a:['Almost never','Now and then','Constantly. You know your barista\'s life story']},
 {st:'CHA',q:'Someone hands you the mic for a surprise toast. You…',a:['Freeze','Get through it fine','Have the room laughing, then crying']}
];
  // Animal personality questions (spec Y; house method, same shape as QUESTIONS: one answer per stat)
  var ANIMAL_QUESTIONS = [
 {g:'Youth',q:'When you were little, you were the one who…',a:[
  ['Pounced on anything that moved, including your own tail','DEX'],['Shoved your way to the front at every feeding','STR'],['Got picked first by every visitor who came to look','CHA'],['Ate something you really shouldn\'t have and felt fine by morning','CON'],['Worked out which cupboard the treats live in','INT']]},
 {g:'Home',q:'Your favorite spot in the house is…',a:[
  ['The big bed. You took it from the humans years ago','STR'],['Right in the middle of whoever has company over','CHA'],['Outside, whatever the weather','CON'],['The window with a view of the whole street','INT'],['On top of the fridge. Nobody knows how you get up there','DEX']]},
 {g:'Your job',q:'The humans think your job around here is…',a:[
  ['Hauling, digging, or holding the gate against all comers','STR'],['Walking every mile they do, and then some','CON'],['Knowing where everything is, and who moved it','INT'],['Making every bad day better','CHA'],['Catching mice, flies, frisbees, whatever is going','DEX']]},
 {g:'The vet',q:'A trip to the vet goes like this:',a:[
  ['Two techs, one towel, and nobody wins','STR'],['You\'re out of the carrier and under a cabinet before the door shuts','DEX'],['Treats from the whole front desk on the way out','CHA'],['You don\'t even flinch at the needle','CON'],['You knew the moment the carrier came out, and hid where they\'d never look','INT']]},
 {g:'Under pressure',q:'Something crashes in the dark at 3 a.m. You…',a:[
  ['Charge at it, making the biggest noise you can','STR'],['Are on top of the bookcase before it stops rolling','DEX'],['Freeze, listen, and work out exactly what it was','INT'],['Wake every human in the house and lead them to it','CHA'],['Go back to sleep. You\'ve heard worse','CON']]},
 {g:'Social',q:'Wherever your kind gathers, you\'re the one…',a:[
  ['Winning every chase, never once caught','DEX'],['Friends with everyone inside five minutes','CHA'],['Still running laps when the rest are flat in the shade','CON'],['Off to one side, working out who\'s who','INT'],['Deciding who gets the stick','STR']]},
 {g:'The stairwell',q:'The world is ending and the stairwell is open. You go in with…',a:[
  ['Your whole bed, dragged by one corner','STR'],['Nothing at all. You\'re built for the long haul','CON'],['The one toy whose squeak only you understand','INT'],['Your person. Well, your person follows you, which is the same thing','CHA'],['A sandwich, swiped off the counter on the way past','DEX']]},
 {g:'Your flaw',q:'Your humans would say your worst habit is…',a:[
  ['Knocking things off tables, one at a time, holding eye contact','DEX'],['Demanding attention the second anyone sits down','CHA'],['Eating absolutely anything','CON'],['Learning how every door, latch and lid opens','INT'],['Pulling on the leash like it owes you money','STR']]}
];
  // Animal real-world measures (spec Y; same shape as MEASURES: two per stat, answers 0-2, PASS counts 1)
  var ANIMAL_MEASURES = [
 {st:'STR',q:'Tug-of-war with a grown human. You…',a:['Let go almost at once','Hold your own for a while','Drag them across the room']},
 {st:'STR',q:'A heavy door stands between you and dinner. You…',a:['Wait for someone to open it','Shove at it until it gives a little','Push it open yourself']},
 {st:'DEX',q:'From a standstill, you can jump…',a:['Barely off the floor','Onto a chair or the couch','Onto a counter, or over the fence']},
 {st:'DEX',q:'Someone tosses you a treat. You…',a:['Watch it bounce off your nose','Catch it about half the time','Snatch it out of the air every time']},
 {st:'CON',q:'How often do you end up at the vet because you\'re sick?',a:['Several times a year','Once a year or so','Hardly ever']},
 {st:'CON',q:'On a long walk or a day outdoors, you last…',a:['Twenty minutes, then you want carrying','An hour or two','All day, and you want more tomorrow']},
 {st:'INT',q:'How many words or commands do you really understand?',a:['Your name, and dinner','A handful, when you feel like it','Dozens. You just choose which ones to obey']},
 {st:'INT',q:'A new puzzle feeder or a tricky latch shows up. You…',a:['Ignore it, or stare at it','Work it out after a few tries','Have it open before your human finishes setting it up']},
 {st:'CHA',q:'When strangers come over, they…',a:['Barely notice you, or you hide','Give you a pat or two','Ignore the humans and fuss over you all evening']},
 {st:'CHA',q:'How many humans would drop everything to get you what you want?',a:['Maybe one, on a good day','Everyone in your household','The whole street, the mail carrier and the vet\'s front desk']}
];
  var PASS = 9;

  // Table 1 stat modifiers, doc 01 §2 / doc 02 §2: [highest score, modifier]
  var MOD_TABLE = [[2, 1], [5, 2], [9, 3], [19, 4], [49, 5], [99, 6], [149, 7], [199, 8], [299, 9], [Infinity, 10]];

  // Table 14 rank damage die, doc 02 §6 / doc 03 §3 (read from a photo; GM accepts it).
  // [highest rank, die]. This is the ONE place Table 14 lives: correct it here and every page follows.
  var RANK_DIE = [[1, '1'], [3, '1d2'], [5, '1d4'], [7, '1d6'], [9, '1d8'], [11, '1d10']];

  // Untrained skills, doc 01 §3, doc 02 §6; untrained hit damage is a GM ruling, doc 12.
  // The single note shown on the preview, the text sheet and the PDF (spec A3).
  var UNTRAINED_NOTE = 'Attack or Utility skills you don\'t have roll with Disadvantage and add only the stat mod; ' +
    'an untrained hit deals 1 + STR mod, whatever the weapon, no die rolled. ' +
    'On Floors 1–2, note each one tried and gain Rank 1 in one of them at the end of a 2-hour session. ' +
    'Spells and Passive skills can\'t be used untrained (a scroll still works).';

  // Derived constants, doc 02 §5
  var START = { level: 1, floor: 1, dr: 0, move: 20, step: 10, slots: 10 };

  var SKILL_NAMES = Object.keys(SKILLS);
  var SKILL_LOOKUP = Object.fromEntries(SKILL_NAMES.map(function (n) { return [n.toLowerCase(), n]; }));
  var SPELL_NAMES = Object.keys(SPELLS);

  // ---------------------------------------------------------------- helpers

  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function low(v) { return str(v).trim().toLowerCase(); }

  // Table 1, doc 02 §2: stat score -> modifier.
  // A missing or non-numeric score (undefined, NaN, 'x', '') returns 0 rather than throwing, so a bad
  // stored value shows as +0 instead of a silent +10. Numeric strings ('6') are read as numbers.
  function modOf(score) {
    if (typeof score === 'string' && score.trim() !== '') score = Number(score);
    if (typeof score !== 'number' || !isFinite(score)) return 0;
    for (var i = 0; i < MOD_TABLE.length; i++) if (score <= MOD_TABLE[i][0]) return MOD_TABLE[i][1];
    return MOD_TABLE[MOD_TABLE.length - 1][1];
  }
  // Table 1, doc 02 §2: modifier as printed on the sheet
  function fmtMod(score) { return '+' + modOf(score); }

  // Table 14, doc 02 §6: rank -> rank damage die. Ranks past the table keep its last die (as v1).
  function rankDie(rank) {
    for (var i = 0; i < RANK_DIE.length; i++) if (rank <= RANK_DIE[i][0]) return RANK_DIE[i][1];
    return RANK_DIE[RANK_DIE.length - 1][1];
  }

  // Stage tables for a human or an animal, doc 02 §3
  function eras(p) { return p && p.an ? ERAS_ANIMAL : ERAS_HUMAN; }
  function lifeTables(p) { return p && p.an ? LIFE_ANIMAL : LIFE_HUMAN; }

  // Question and measure sets for a draft (spec Y): animal sets only for an animal draft marked aq
  function questions(p) { return p && p.an && p.aq ? ANIMAL_QUESTIONS : QUESTIONS; }
  function measures(p) { return p && p.an && p.aq ? ANIMAL_MEASURES : MEASURES; }

  // Builder steps for a path (house flow; used by problems)
  function steps(m) {
    var qs = (m === 'real' ? MEASURES : QUESTIONS).map(function (_, i) { return (m === 'real' ? 'r' : 'q') + i; });
    return ['mode'].concat(qs, ['e0', 'e1', 'e2', 'e3', 'stats', 'combat', 'fin']);
  }

  function isPerm(o) {
    return Array.isArray(o) && o.length === 5 && STATS.every(function (t) { return o.indexOf(t) >= 0; });
  }

  // Answer tally behind the array order (house method, GM decision: answers only set the order)
  function lean(p) {
    var b = { STR: 0, INT: 0, CON: 0, DEX: 0, CHA: 0 }, first = {};
    if (p.m === 'real') {
      measures(p).forEach(function (q, i) { var v = (p.ra || [])[i]; if (v >= 0) b[q.st] += v === PASS ? 1 : v; });
    } else {
      var Q = questions(p);
      (p.a || []).forEach(function (x, i) {
        if (x >= 0 && Q[i] && Q[i].a[x]) {
          var t = Q[i].a[x][1]; b[t]++; if (first[t] === undefined) first[t] = i;
        }
      });
    }
    return { b: b, first: first };
  }
  // Most-picked stat first; ties by first answer, then stat order (house method)
  function autoOrder(p) {
    var l = lean(p), b = l.b, first = l.first;
    var f = function (t) { return first[t] === undefined ? 99 : first[t]; };
    return STATS.slice().sort(function (x, y) { return b[y] - b[x] || f(x) - f(y) || STATS.indexOf(x) - STATS.indexOf(y); });
  }
  function order(p) { return isPerm(p.ord) ? p.ord : autoOrder(p); }
  // Standard array laid on the order, doc 02 §2
  function stats(p) { var o = order(p), st = {}; o.forEach(function (t, i) { st[t] = ARRAY[i]; }); return st; }

  // Book name for a typed skill name, or undefined
  function book(n) { return SKILL_LOOKUP[low(n)]; }
  function note(n) { return NOTES[n] || null; }

  // A skill object: book skills take their book stat, kind and check (doc 02 §6); own skills are Utility, GM decides
  function mk(n, rk, src, stOverride) {
    var b = book(n);
    if (b) { var d = SKILLS[b]; return { n: b, st: d[0], kind: d[1], ck: d[2], atk: d[3], rk: rk, src: src, bk: 1 }; }
    return { n: str(n).trim(), st: stOverride || '?', kind: 'Utility', ck: 'GM decides', rk: rk, src: src, bk: 0 };
  }

  // Life path skills at the stage ranks, doc 02 §3
  function lpSkills(p) {
    var out = [], E = eras(p), T = lifeTables(p);
    (p.lp || []).forEach(function (L, i) {
      if (!L || !E[i]) return;
      if (L.b >= 0 && T[i][L.b]) {
        (L.pk || []).forEach(function (n) { out.push(mk(n, E[i].rk, E[i].g + ': ' + T[i][L.b][0])); });
      } else if (L.b === -1) {
        (L.cs || []).forEach(function (c) {
          if (c && str(c.n).trim()) out.push(mk(c.n, E[i].rk, E[i].g + ': ' + (L.cn || 'own background'), c.st));
        });
      }
    });
    return out;
  }

  // Full skill list, doc 02 §4: life path, the free combat skill at rank 3, one more at rank 3, Heal at rank 1
  function skills(p) {
    var out = lpSkills(p);
    out.push(mk(p.an ? 'Slice Attack' : 'Unarmed Combat', 3, 'Everyone'));
    var cb = p.cb || {};
    if (cb.k === 'spell' && SPELLS[cb.n]) {
      out.push({ n: cb.n, st: 'INT', kind: 'Spell', ck: 'Evade', rk: 3, src: 'Starting spell', sp: SPELLS[cb.n] });
    } else if ((cb.k === 'fist' || cb.k === 'nat') && SKILLS[cb.n]) {
      out.push(mk(cb.n, 3, cb.k === 'nat' ? 'Natural weapon' : 'Unarmed style'));
    } else if (cb.k === 'weapon' && str(cb.n).trim()) {
      var s = mk(cb.n, 3, 'Weapon', cb.st);
      if (!s.bk) { s.kind = 'Attack'; s.ck = 'Evade'; s.atk = ['Melee', 'GM sets', '', '']; s.st = cb.st || 'STR'; }
      out.push(s);
    }
    // Heal, doc 02 §4: 1 mana, self only, 2 slots, Interrupt, max rank 1
    out.push({ n: 'Heal', st: '—', kind: 'Spell', ck: 'Passive, Interrupt', rk: 1, src: 'Everyone', note: '1 mana, self only, heals 2 health slots, max rank 1' });
    return out;
  }

  // Stat mod a skill adds (Table 1), or null for skills with no stat
  function stMod(s, st) { return STATS.indexOf(s.st) >= 0 ? modOf(st[s.st]) : null; }

  // No double dipping, doc 02 §3: lower-case names held outside life path `stage`
  // (the other three stages, plus a non-spell combat pick; spells never appear in the life path tables)
  function heldOutside(p, stage) {
    var s = new Set(), T = lifeTables(p);
    (p.lp || []).forEach(function (M, j) {
      if (j === stage || !M) return;
      if (M.b >= 0 && T[j] && T[j][M.b]) (M.pk || []).forEach(function (n) { if (low(n)) s.add(low(n)); });
      else if (M.b === -1) (M.cs || []).forEach(function (c) { if (c && low(c.n)) s.add(low(c.n)); });
    });
    var cb = p.cb || {};
    if (cb.k && cb.k !== 'spell' && low(cb.n)) s.add(low(cb.n));
    return s;
  }

  // No double dipping, doc 02 §3: the background's skills (as printed) already held outside the stage
  function clash(p, stage, bg) {
    var T = lifeTables(p), row = T[stage] && T[stage][bg];
    if (!row) return [];
    var o = heldOutside(p, stage);
    return row[1].filter(function (n) { return o.has(n.toLowerCase()); });
  }

  // GM ruling, doc 12 (dead-end backgrounds are blocked): fewer than 2 new skills -> can't be taken
  function deadEnd(p, stage, bg) { return clash(p, stage, bg).length >= 2; }

  // No double dipping, doc 02 §3: the stage's own skills (as picked or typed) that repeat a skill the crawler
  // already has: held outside the stage, the other "My own" skill of the same stage, the skill every crawler
  // gets (Unarmed Combat or Slice Attack), Heal, or the chosen starting spell
  function stageRepeats(p, stage) {
    var L = (p.lp || [])[stage], T = lifeTables(p);
    if (!L) return [];
    var o = heldOutside(p, stage);
    if (L.b >= 0 && T[stage] && T[stage][L.b]) return (L.pk || []).filter(function (n) { return o.has(low(n)); });
    if (L.b !== -1) return [];
    var cb = p.cb || {}, fixed = [low(p.an ? 'Slice Attack' : 'Unarmed Combat'), 'heal'];
    if (cb.k === 'spell' && SPELLS[cb.n]) fixed.push(low(cb.n));
    var names = (L.cs || []).map(function (c) { return c ? str(c.n).trim() : ''; }), out = [];
    names.forEach(function (n, j) {
      var k = low(n);
      if (!k || out.some(function (x) { return low(x) === k; })) return;
      var twice = names.some(function (m, q) { return q !== j && low(m) === k; });
      if (o.has(k) || fixed.indexOf(k) >= 0 || twice) out.push(n);
    });
    return out;
  }

  // GM ruling, doc 12 + doc 02 §3: the stage's choice can't be completed without taking a skill twice
  function stageWarning(p, stage) {
    var L = (p.lp || [])[stage], T = lifeTables(p);
    if (!L) return false;
    if (L.b >= 0 && T[stage] && T[stage][L.b] && deadEnd(p, stage, L.b)) return true;
    return stageRepeats(p, stage).length > 0;
  }

  // Extra combat skill rules, doc 02 §4 + GM ruling (doc 12) for animals: what is wrong with the pick, or null.
  // kind 'dup' (already held: also reported by the "appears twice" line), 'species', 'spell', 'notattack', 'animal'
  function combatIssue(p) {
    var cb = p.cb || {}, n = str(cb.n).trim(), k = low(n);
    if (p.an && (cb.k === 'weapon' || cb.k === 'fist')) return { kind: 'species', msg: 'Animals take Tooth and claw (Bite or Back Claw) or Magic as their extra combat skill. Pick one of those.' };
    if (!p.an && cb.k === 'nat') return { kind: 'species', msg: 'Bite and Back Claw are for animal crawlers. Pick a weapon, Magic or a fighting style.' };
    if (!k || cb.k === 'spell') return null;
    var held = lpSkills(p).map(function (s) { return low(s.n); }).concat([low(p.an ? 'Slice Attack' : 'Unarmed Combat'), 'heal']);
    var shown = book(n) || n;
    if (held.indexOf(k) >= 0) return { kind: 'dup', msg: 'You already have ' + shown + ', and no skill can be taken twice. Pick or name a different one.' };
    if (cb.k !== 'weapon') return null;
    if (SPELL_NAMES.some(function (x) { return low(x) === k; })) return { kind: 'spell', msg: shown + ' is a spell, not a weapon. Choose Magic for a spell, or name a different weapon.' };
    var b = book(n);
    if (b && SKILLS[b][1] !== 'Attack') return { kind: 'notattack', msg: b + ' isn\'t an attack skill. Pick a weapon from the list, or name a different one.' };
    if (b && !p.an && ANIMAL_ONLY.indexOf(b) >= 0) return { kind: 'animal', msg: b + ' is an animal-only skill. Pick a weapon from the list, or name a different one.' };
    return null;
  }

  // Dodge: +1 Evade per rank, GM ruling, doc 12 (and doc 02 §6 Dodge note)
  function dodgeRank(skillList) {
    var d = (skillList || []).filter(function (s) { return s && s.n === 'Dodge'; })[0];
    return d ? d.rk : 0;
  }

  // Derived values, doc 02 §5 (Evade + Dodge: GM ruling, doc 12)
  function derived(p) {
    var st = stats(p), sk = skills(p), slot = modOf(st.CON), dex = modOf(st.DEX), dodge = dodgeRank(sk);
    return {
      level: START.level, floor: START.floor,
      slotValue: slot, health: START.slots * slot,
      maxMana: st.INT,
      dexMod: dex, dodge: dodge, evadeBonus: dex + dodge,
      dr: START.dr, move: START.move, step: START.step,
      aiFavor: p.an ? 0 : 1,
      size: p.an ? (p.sz || 'Small') : 'Medium'
    };
  }

  // Attack line, doc 02 §6 / doc 03 §3: to hit = d20 + rank + stat mod; damage = base die + rank die (Table 14) + damage stat mod
  function attackLine(s, st) {
    if (s.sp) {
      var mana = s.sp[0], rng = s.sp[1], dice = s.sp[2], ty = s.sp[3], ai = s.sp[4], casts = Math.floor(st.INT / mana);
      return {
        hit: 'd20 + ' + s.rk + ' + ' + modOf(st.INT),
        dmg: dice + ' + ' + modOf(st.INT) + ' ' + ty,
        rng: rng,
        extra: mana + ' mana (' + casts + ' cast' + (casts === 1 ? '' : 's') + ' from full)' + (ai ? ', AI Favor ' + ai : '')
      };
    }
    var a = s.atk, m = stMod(s, st), aif = AI_FAVOR[s.n];
    if (a[1] === 'GM sets') return { hit: 'd20 + ' + s.rk + ' + ' + m, dmg: 'GM sets the damage', rng: a[0], extra: '' };
    return {
      hit: 'd20 + ' + s.rk + ' + ' + m,
      dmg: a[1] + ' + ' + rankDie(s.rk) + (a[3] ? ' + ' + modOf(st[a[3]]) : '') + ' ' + a[2],
      rng: a[0],
      extra: aif ? 'AI Favor ' + aif + (FISTS.indexOf(s.n) >= 0 ? ' if no Damage Effect' : '') : ''
    };
  }

  // Suggested hotlist: attacks, spells and Heal (v1)
  function hotlist(sk) { return sk.filter(function (s) { return s.kind === 'Attack' || s.sp || s.n === 'Heal'; }).map(function (s) { return s.n; }); }
  // A skill's sheet note: what it does and its rank 5 upgrade (doc 02 §6, our words)
  function upNote(s) {
    var n = note(s.n);
    if (s.note) return s.note;
    if (!n) return s.bk === 0 ? 'Your own skill: agree the details with your GM' : '';
    return [n[0], n[1] && n[1] !== 'None' ? 'Rank 5: ' + n[1] : ''].filter(Boolean).join(' · ');
  }

  // What still stops a crawler being finished (v1), plus no double dipping per stage (GM ruling, doc 12). Each item
  // carries the builder step that fixes it (spec ZD2, finish-goto); problems() gives the messages alone.
  function problemItems(p) {
    var out = [], ks = steps(p.m), E = eras(p), T = lifeTables(p);
    var at = function (k) { return ks.indexOf(k); };
    var add = function (msg, step) { out.push({ msg: msg, step: step }); };
    var miss = ks.map(function (x, i) {
      return (x[0] === 'r' && !((p.ra || [])[+x.slice(1)] >= 0)) || (x[0] === 'q' && !((p.a || [])[+x.slice(1)] >= 0)) ? i : 0;
    }).filter(Boolean);
    // ZD14: the measures path names its steps "measure N"
    if (miss.length) add('Answer ' + (p.m === 'real' ? 'measure ' : 'question ') + miss.join(', ') + '.', miss[0]);
    if (p.an && !str(p.sp).trim()) add('Name your species.', 0);
    var lp = p.lp || [];
    var badLp = [0, 1, 2, 3].filter(function (i) {
      var L = lp[i] || {};
      if (L.b >= 0) return (L.pk || []).length !== 2;
      if (L.b === -1) return !(L.cs || []).every(function (c) { return c && str(c.n).trim() && (book(c.n) || STATS.indexOf(c.st) >= 0); });
      return true;
    });
    if (badLp.length) add('Pick a background and two skills for: ' + badLp.map(function (i) { return E[i].g; }).join(', ') + '.', at('e' + badLp[0]));
    var cb = p.cb || {}, st = stats(p), cs = at('combat');
    if (!cb.k) add('Choose your extra combat skill.', cs);
    else if (cb.k === 'spell' && (!SPELLS[cb.n] || st.INT < 4)) add(st.INT < 4 ? 'A starting spell needs Intelligence 4 or more. Pick another option, or move Intelligence up.' : 'Pick your starting spell.', cs);
    else if (cb.k !== 'spell' && !str(cb.n).trim()) add('Pick or name your extra combat skill.', cs);
    var ci = combatIssue(p);
    if (ci && ci.kind !== 'dup') add(ci.msg, cs);
    var stageLines = [], covered = {};
    [0, 1, 2, 3].forEach(function (i) {
      if (!stageWarning(p, i)) return;
      var L = lp[i];
      if (L.b >= 0 && deadEnd(p, i, L.b)) {
        stageLines.push({ msg: 'No double dipping: you already have ' + clash(p, i, L.b).join(' and ') + ', so the ' + E[i].g + ' background ' +
          T[i][L.b][0] + ' can\'t give you two new skills. Pick another ' + E[i].g + ' background.', step: at('e' + i) });
      } else {
        var names = stageRepeats(p, i);
        names.forEach(function (n) { covered[low(n)] = 1; });
        stageLines.push({ msg: 'No double dipping: ' + E[i].g + ' repeats ' + names.join(' and ') + ', which you already have. Change it there or here.', step: at('e' + i) });
      }
    });
    // skills listed twice, apart from those a stage line above already names
    var seen = {}, dup = [];
    skills(p).forEach(function (s) { var k = s.n.toLowerCase(); if (seen[k] && dup.indexOf(s.n) < 0 && !covered[low(s.n)]) dup.push(s.n); seen[k] = 1; });
    if (dup.length) add('No double dipping: ' + dup.join(', ') + ' appears twice. Pick a different one.', cs);
    return out.concat(stageLines);
  }
  function problems(p) {
    return problemItems(p).map(function (x) { return x.msg; });
  }

  // ---------------------------------------------------------------- party codes (DCC5, unchanged from v1)

  function b64enc(s) {
    var u = unescape(encodeURIComponent(s));
    return typeof btoa === 'function' ? btoa(u) : Buffer.from(u, 'binary').toString('base64');
  }
  function b64dec(s) {
    var u = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    return decodeURIComponent(escape(u));
  }
  // The fields a party code carries (v1 pick)
  function pick(p) {
    var cb = p.cb || {};
    var o = { m: p.m, an: p.an, sp: p.sp, sz: p.sz, lp: p.lp, n: p.n, no: p.no, pr: p.pr, ord: isPerm(p.ord) ? p.ord : null,
      cb: { k: cb.k, n: cb.n, st: cb.st }, t: p.t, l: p.l, r: p.r, cl: p.cl, pk: p.pk, od: p.od };
    if (p.m === 'real') o.ra = p.ra; else o.a = p.a;
    if (p.an && p.aq) o.aq = 1;
    return o;
  }
  function encode(p) { return 'DCC5.' + b64enc(JSON.stringify(pick(p))); }

  function s40(v) { return str(v).slice(0, 40); }
  function s400(v) { return str(v).slice(0, 400); }
  function bad() { return new Error('bad'); }
  // Read a DCC5 party code back into a draft, checking every field (v1 dec)
  function decode(code) {
    var s = str(code).trim();
    if (s.indexOf('DCC5.') !== 0) throw new Error('old');
    var o = JSON.parse(b64dec(s.slice(5)));
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad();
    var p = { m: o.m === 'real' ? 'real' : 'who', an: !!o.an, sp: s40(o.sp), sz: o.sz === 'Medium' ? 'Medium' : 'Small',
      n: s40(o.n) || 'Unnamed', no: s40(o.no), pr: s40(o.pr), t: s400(o.t), l: s400(o.l), r: s400(o.r), cl: s400(o.cl), pk: s400(o.pk), od: s400(o.od) };
    if (p.an && o.aq === 1) p.aq = 1;
    if (p.m === 'who') {
      if (!Array.isArray(o.a) || o.a.length !== QUESTIONS.length || o.a.some(function (x) { return !(Number.isInteger(x) && x >= 0 && x < 5); })) throw bad();
      p.a = o.a;
    } else {
      if (!Array.isArray(o.ra) || o.ra.length !== MEASURES.length || o.ra.some(function (x) { return [0, 1, 2, PASS].indexOf(x) < 0; })) throw bad();
      p.ra = o.ra;
    }
    if (!Array.isArray(o.lp) || o.lp.length !== 4) throw bad();
    var T = p.an ? LIFE_ANIMAL : LIFE_HUMAN;
    p.lp = o.lp.map(function (L, i) {
      L = L && typeof L === 'object' ? L : {};
      var b = Number.isInteger(L.b) && L.b >= -1 && L.b < T[i].length ? L.b : null;
      var cs = Array.isArray(L.cs) ? L.cs : [];
      return {
        b: b,
        pk: b >= 0 ? (Array.isArray(L.pk) ? L.pk : []).filter(function (n) { return T[i][b][1].indexOf(n) >= 0; }).slice(0, 2) : [],
        cn: s40(L.cn),
        cs: [0, 1].map(function (j) { var c = cs[j] && typeof cs[j] === 'object' ? cs[j] : {}; return { n: s40(c.n), st: STATS.indexOf(c.st) >= 0 ? c.st : '' }; })
      };
    });
    p.ord = isPerm(o.ord) ? o.ord : null;
    var cb = o.cb && typeof o.cb === 'object' ? o.cb : {};
    p.cb = { k: ['weapon', 'spell', 'fist', 'nat'].indexOf(cb.k) >= 0 ? cb.k : '', n: s40(cb.n), st: STATS.indexOf(cb.st) >= 0 ? cb.st : 'STR' };
    if (p.cb.k === 'spell' && !SPELLS[p.cb.n]) p.cb.n = '';
    if (p.cb.k === 'fist' && FISTS.indexOf(p.cb.n) < 0) p.cb.n = '';
    if (p.cb.k === 'nat' && ANIMAL_NATURAL.indexOf(p.cb.n) < 0) p.cb.n = '';
    // Combinations the builder can never export (v1 blocked export while problems() listed them):
    // a combat pick that doesn't fit the species, and any skill held twice
    if (p.an ? (p.cb.k === 'weapon' || p.cb.k === 'fist') : p.cb.k === 'nat') throw bad();
    var seen = {};
    skills(p).forEach(function (s) { var k = low(s.n); if (seen[k]) throw bad(); seen[k] = 1; });
    return p;
  }

  return {
    // data
    STATS: STATS, STAT_NAMES: STAT_NAMES, ARRAY: ARRAY,
    ERAS_HUMAN: ERAS_HUMAN, ERAS_ANIMAL: ERAS_ANIMAL, LIFE_HUMAN: LIFE_HUMAN, LIFE_ANIMAL: LIFE_ANIMAL,
    SKILLS: SKILLS, SPELLS: SPELLS, WEAPONS: WEAPONS, FISTS: FISTS, ANIMAL_NATURAL: ANIMAL_NATURAL, ANIMAL_ONLY: ANIMAL_ONLY,
    AI_FAVOR: AI_FAVOR, NOTES: NOTES, QUESTIONS: QUESTIONS, MEASURES: MEASURES, ANIMAL_QUESTIONS: ANIMAL_QUESTIONS, ANIMAL_MEASURES: ANIMAL_MEASURES, questions: questions, measures: measures, PASS: PASS,
    RANK_DIE: RANK_DIE, MOD_TABLE: MOD_TABLE, UNTRAINED_NOTE: UNTRAINED_NOTE,
    SKILL_NAMES: SKILL_NAMES, SPELL_NAMES: SPELL_NAMES,
    // functions (contract)
    modOf: modOf, fmtMod: fmtMod, rankDie: rankDie, eras: eras, lifeTables: lifeTables,
    lean: lean, autoOrder: autoOrder, order: order, stats: stats, lpSkills: lpSkills, skills: skills,
    heldOutside: heldOutside, clash: clash, deadEnd: deadEnd, stageWarning: stageWarning, stageRepeats: stageRepeats, combatIssue: combatIssue,
    dodgeRank: dodgeRank, derived: derived, attackLine: attackLine, problems: problems, problemItems: problemItems,
    encode: encode, decode: decode,
    // helpers the pages share
    steps: steps, isPerm: isPerm, book: book, note: note, mk: mk, stMod: stMod, hotlist: hotlist, upNote: upNote, pick: pick
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCRules;
