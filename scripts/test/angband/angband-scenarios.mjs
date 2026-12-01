// Angband scenario rows for test-angband-scenarios.mjs: data only.
const ENTER = 0x9c, CTRL_A = 1, CTRL_W = 23;

// Human Warrior, wizard mode, jump to DL1, walk from the start corridor into
// its lit room; then level 50 (devices fire, and see-invisible and telepathy
// stay out: class.txt grants a Warrior neither), every object kind known (so
// charges are printed), everything within 20 banished. The driver saves it.
export const BASE = [
  ENTER, "aaa", ENTER, ENTER, "y", ENTER,
  CTRL_W, "y", CTRL_A, "jy1", ENTER, "n",
  "222", "66666666666666", "999666",
  CTRL_A, "A", CTRL_A, "l", CTRL_A, "z20", ENTER,
];

// The monster roster's base adds, after BASE: timed, 10000 turns of each (TIMED_INC) with its first grade's message (player_timed.txt):
// a taunt, so monsters skip the flee logic (mon-move.c), and the four elemental resists, which the per-turn cure keeps (no poison
// resist: it would silence blow:POISON); wear, the ring, so an INVISIBLE race is drawn, and armour with pluses for DISENCHANT to
// strip; carry, a charged wand for DRAIN_CHARGES.
export const MONSTER_PREP = {
  timed: { TAUNT: "You start aggravating your enemies!", OPP_ACID: "You feel resistant to acid!",
    OPP_ELEC: "You feel resistant to electricity!", OPP_FIRE: "You feel resistant to fire!", OPP_COLD: "You feel resistant to cold!" },
  wear: ["Rings/See Invisible", "Cloaks/Ethereal Cloak", "Shields/Mithril Shield", "Gloves/Set of Alchemist's Gloves"],
  carry: "Wands/Magic Missile",
};

// Turns of play after the reload: each turn the hero is cured and stands still (one command) while the race acts.
export const TURNS = 500;
// Spells culled beside a hero at full health (mon-attack.c remove_bad_spells); one that fires anyway is observed.
export const STRUCTURAL = {
  HEAL: "culled while the caster is unhurt", HEAL_KIN: "culled with no injured kin nearby",
  TELE_TO: "culled with the hero at distance 1", TELE_SELF_TO: "culled with the hero at distance 1",
};
// Keyed by a spell's first monster_spell.txt effect, "TYPE:PARAM" then "TYPE": { expect: { <EXPECT key>: value }, effect, proves }.
export const SPELL_TEMPLATES = {
  // Projections from beside the hero: the hero's own grid is always in view, so a cast that drew nothing sends no effect.
  BREATH: { expect: { effects: 1 }, effect: "Breathes an arc of its element from its own grid through the hero's (hit 100, no save).",
    proves: "At least one effect event arrives on the turn the breath line first appears: the arc was drawn, not just announced." },
  BALL: { expect: { effects: 2 }, effect: "Casts a ball (BA_* or STORM) that travels the one grid to the hero and explodes on the hero's grid.",
    proves: "At least two effect events (the travel cell and the blast) arrive on the turn the ball's line first appears." },
  "BOLT:ARROW": { expect: { effects: 1 }, effect: "Fires or hurls a missile (SHOT, ARROW, BOLT, BOULDER); a hit projects a bolt to the hero, a miss draws nothing.",
    proves: "At least one bolt effect event arrives on the first turn with a hit line; a miss line shows it fired but drew nothing, so the row keeps playing for a hit and says if it only ever missed." },
  BOLT: { expect: { effects: 1 }, effect: "Casts a bolt of an element or a magic missile at the hero (hit 100).",
    proves: "At least one bolt effect event arrives on the turn the cast line first appears." },
  SHORT_BEAM: { expect: { effects: 1 }, effect: "Fires a beam of set length (BE_ELEC 5, BE_NETH 10 cells) from the caster through the hero.",
    proves: "The beam runs from the caster toward the hero, and every one of its cells in the hero's view sends an effect event (the hero's own grid, if the beam reaches it, always is): at least one arrives on the turn its line first appears." },
  LASH: { expect: { effects: 1 }, effect: "Whips (2 cells) or spits (3 cells) a beam of its first blow's lash type through the hero.",
    proves: "The lash runs from the caster toward the hero, and every one of its cells in the hero's view sends an effect event (the hero's own grid, if the lash reaches it, always is): at least one arrives on the turn its line first appears." },
  SUMMON: { expect: { arrived: true }, effect: "Places awake monsters of the spell's type on empty floor grids in the caster's sight, at the least distance (1 to 4) that has one; prints \"But nothing comes.\" when it placed none (no eligible race, no such grid, or the placement failing).",
    proves: "On the turn the summon line first appears, with Look naming the caster at the turn's start, the hero on one cell, and every grid out to R in the hero's view at the turn's start and end (R: the least distance from 1 to 4 whose empty floor grids in view outnumber the other beings drawn within R + 2 of the caster, else 4), the engine says \"But nothing comes.\" or Look gives, at the turn's end, a name on one of those grids or one step off it that was not on that grid at the start (a camouflaged being reads as its disguise), with that name on more cells within three of those grids than at the start. A being that blinked, was cloned or lost its camouflage there that turn would satisfy it too, and a being of that name leaving that region in the same turn can fail a correct summon." },
  "TELEPORT:AWAY": { expect: { moved: true }, effect: "TELE_AWAY: teleports the hero about 100 grids (hit 100, no save).",
    proves: "The hero's map record is on another cell at the end of the turn the line first appears; the hero never moves otherwise." },
  TELEPORT_TO: { expect: { moved: true }, effect: "TELE_TO: moves the hero to a free grid next to the caster; it is never cast with the hero adjacent.",
    proves: "The hero's map record is on another cell at the end of the turn the line first appears." },
  // TELE_SELF_TO moves the caster, not the hero; this entry keeps it from TELEPORT_TO's moved.
  "TELEPORT_TO:SELF": { effect: "TELE_SELF_TO: the caster jumps to a free grid within two of the hero.", proves: "Nothing beyond its line: no key says where the caster landed." },
  // Name-less on purpose: a regex value gets no {name}, and a hasted monster that shape-changes stays hasted.
  "MON_TIMED_INC:FAST": { expect: { look: / \(.*\bhasted\b/ }, effect: "HASTE: adds 50 turns of haste to the caster (no save); Look then says \"hasted\".",
    proves: "On the turn the haste line first appears, Look describes a cell within six as hasted, which none was when the turn began." },
  "MON_TIMED_INC:CHANGED": { expect: { gone: "{name}" },
    effect: "SHAPECHANGE: the caster takes one of its shapes (or a race it could summon) for 5+d10 turns, so Look names the shape.",
    proves: "On the turn the spell is first seen, no cell within six is still named for the race: Look names the shape instead.",
    // A shape the engine cannot find (the Maiar of Manwë and Varda near DL1, the enchantress) prints this and keeps the race.
    failed: [/^{name} shimmers for a moment\.$/] },
  // DARKNESS blinds this hero every time: cured lets the turn be judged from the view after a zero-time cure.
  // lit: a room something darkened before this cast (an unseen earlier one) has nothing left to show.
  DARKEN_AREA: { expect: { darkened: true }, cured: true, lit: true,
    effect: "DARKNESS: unlights the hero's room and casts a weak dark ball on the hero, which blinds a hero without dark resistance.",
    proves: "On the turn DARKNESS is first seen, with the blindness cured at no game time, fewer cells are in view than at the turn's start; no claim is made if the hero has left the cell play started on or moved during the turn, or the turn began darker than play did." },
  WEB: { expect: { look: /^web$/ }, effect: "WEAVE: webs every trap-free floor grid within 1 of the caster (2 above spell power 40, 3 above 80), the hero's included.",
    proves: "On the turn WEAVE is first seen, Look names a cell within six \"web\", the web trap kind's own name, which none was before." },
  // The three player traps of depth 1 (trap.txt appear:1); the hero's search skill reveals each.
  "TOUCH:MAKE_TRAP": { expect: { look: /^(teleport rune|confusion gas trap|siren)$/ },
    effect: "TRAPS: a radius-3 ball on the hero; each empty floor grid in it gets a random depth-1 trap with chance 1 in 4, revealed at once if the hero's search skill (70 here) reaches its power (trap.c square_reveal_trap).",
    proves: "On the turn TRAPS is first seen, Look names a cell within six as a depth-1 player trap, which only the spell can have added." },
};
// Keyed by blow effect: { evidence: [/^…$/], effect, proves, expect? }; credited only after the race's own blow line.
export const BLOW_EFFECTS = {
  // Element lines print before the race's own blow line (mon-blows.c melee_effect_elemental): they lead.
  ...Object.fromEntries([["ACID", "covered in acid!"], ["ELEC", "struck by electricity!"], ["FIRE", "enveloped in flames!"], ["COLD", "covered with frost!"]]
    .map(([e, line]) => [e, { evidence: [new RegExp(`^You are ${line}$`)], leads: true,
      effect: `The blow prints its element line, then deals the larger of its physical and its ${e.toLowerCase()} damage (a third under the hero's temporary resist), which may destroy unworn items.`,
      proves: "The engine's own element line for this blow came right before the race's blow line of a method carrying it, so the element handler ran." }])),
  POISON: { evidence: [/^You are poisoned!$/, /^You are more poisoned!$/],
    effect: "A hit does poison damage, then adds 5 + 1d(level) turns of poison; poison stacks.",
    proves: "The poison line followed the race's own blow line: the timer started, or rose on a second poison blow in the turn." },
  BLIND: { evidence: [/^You are blind\.$/], effect: "The blow does its damage, then blinds the hero for 10 + 1d(level) turns (no save).",
    proves: "'You are blind.' followed the race's own blow line: the blindness timer started." },
  CONFUSE: { evidence: [/^You are confused!$/, /^You are more confused!$/], effect: "The blow does its damage, then confuses the hero for 3 + 1d(level) turns (no save).",
    proves: "The confusion line followed the race's own blow line: the timer started, or rose on a second confusing blow in the turn." },
  // Lands only past a saving throw of about 70%; "You resist the effects!" is not listed, so the row waits for a landing.
  PARALYZE: { evidence: [/^You are paralysed!$/], effect: "The blow does its damage, then, past the hero's saving throw, paralyses for 3 + 1d(level) turns.",
    proves: "'You are paralysed!' followed the race's own blow line: the paralysis landed." },
  // A level-30 Warrior's BRAVERY_30 refuses fear: on a failed save the engine prints the shared "You resist the effect!", which is
  // deliberately not listed, so the blow's own save line is the only one that credits it.
  TERRIFY: { evidence: [/^You are terrified!$/, /^You are more scared!$/], saved: [/^You stand your ground!$/],
    effect: "The blow does its damage, then rolls the hero's saving throw ('You stand your ground!'), else tries fear, which this hero refuses.",
    proves: "A fear line, or the blow's own save line, followed the race's blow line: the terrify handler ran (resisted when the hero saved)." },
  // Stat drains (effect-handler-general.c DRAIN_STAT): this hero sustains nothing, and the cure restores each turn.
  ...Object.fromEntries([["STR", "weak"], ["INT", "stupid"], ["WIS", "naive"], ["DEX", "clumsy"], ["CON", "sickly"]].map(([stat, word]) => [`LOSE_${stat}`, {
    evidence: [new RegExp(`^You feel very ${word}\\.$`)], effect: `The blow does its damage, then drains ${stat} by one step.`,
    proves: `'You feel very ${word}.' followed the race's own blow line, which only a landed ${stat} drain prints.` }])),
  LOSE_ALL: { evidence: ["weak", "clumsy", "sickly", "stupid", "naive"].map((w) => new RegExp(`^You feel very ${w}\\.$`)),
    effect: "The blow does its damage, then drains STR, DEX, CON, INT and WIS by one step each.",
    proves: "A drain line followed the race's own blow line: the handler ran, though one line does not show all five drains." },
  // One line for every strength: phantom and shadow carry two on one TOUCH, so neither is credited there.
  ...Object.fromEntries([10, 20, 40, 80].map((n) => [`EXP_${n}`, { evidence: [/^You feel your life draining away!$/],
    effect: `The blow does its damage, then drains ${n}d6 experience and more from a hero without hold life.`,
    proves: "'You feel your life draining away!' followed the race's own blow line: the experience drain ran." }])),
  // The debug "make powerful" (18/100 DEX, level 50) makes this hero always save against theft: the save lines credit as resisted.
  EAT_GOLD: { evidence: [/^Your purse feels lighter\.$/, /^\d+ coins were stolen!$/], saved: [/^You quickly protect your money pouch!$/],
    effect: "A hit rolls the hero's DEX-and-level save; a failed save takes some gold and the thief teleports away.",
    proves: "A theft line, or the blow's own save line, followed the race's blow line: the theft handler ran (resisted when the hero saved)." },
  EAT_ITEM: { evidence: [/^(?:Your|One of your) .+ \(\S\) was stolen!$/], saved: [/^You grab hold of your backpack!$/], expect: { gone: "{name}" },
    effect: "A hit rolls the same save; a failed save takes one pack item, and the thief teleports away, saved or not.",
    proves: "A theft or save line followed the race's blow line, and the thief is no longer within six: the handler ran and set its hit-and-run blink." },
  EAT_FOOD: { evidence: [/^(?:Your .+|One of your .+) \(\S\) was eaten!$/],
    effect: "Up to ten random picks of the pack; the first edible stack found loses one item, named in the line.",
    proves: "The eaten line followed the race's own blow line: the blow ate a pack item." },
  EAT_LIGHT: { evidence: [/^Your light dims\.$/], effect: "Drains 250 + 1d250 turns of fuel from the wielded torch.",
    proves: "'Your light dims.' followed the race's own blow line: the torch lost fuel." },
  HALLU: { evidence: [/^You feel drugged!$/, /^You feel more drugged!$/],
    effect: "The blow does its damage, then raises the hero's hallucination by 3 + 1d(level/2) turns (no chaos resistance here).",
    proves: "The drugged line followed the race's own blow line: the hallucination timer started, or rose on a second blow in the turn." },
  // 1 in 5 per landed blow, and silent while it lasts: the cure does not clear it.
  BLACK_BREATH: { evidence: [/^You are overcome by the Black Breath\.$/],
    effect: "The blow does its damage, then with chance 1 in 5 starts the Black Breath for damage/10 turns (unresistable).",
    proves: "The Black Breath line followed the race's own blow line: the timer went from off to on." },
  SHATTER: { evidence: [/^The ground shakes! The ceiling caves in!$/], expect: { darkened: true }, lit: true,
    effect: "A landed blow over 23 damage sets off an earthquake of radius damage/12 on the monster: grids change, and the lit room loses its light.",
    proves: "The quake line followed the race's own blow line, and fewer cells are in view than at the turn's start, from the same cell: the quake put out the room's light; no claim is made if the hero has left the cell play started on, or the turn began darker than play did." },
  // Three of the hero's eight eligible slots hold a plus, so at first about 3 in 8 landings print (effect-handler-general.c).
  DISENCHANT: { evidence: [/^Your .+ \([a-z]\) (?:was|were) disenchanted!$/],
    effect: "The blow does its damage, then picks a worn slot other than a ring, amulet or light at random; if the item there has a positive plus, a weapon or bow loses a point of to-hit and to-dam, anything else a point of to-ac (sometimes two above +5), and the line is printed.",
    proves: "The engine's line that a worn item was disenchanted followed the race's own blow line: the blow landed on an item with a plus." },
  // The one wand rolled 14 charges on this base (6+d10, object.txt): once the row's landings have drained it, later ones print nothing.
  DRAIN_CHARGES: { evidence: [/^Energy drains from your pack!$/],
    effect: "The blow does its damage, then tries 10 random slots of the 23-slot pack; a charged wand or staff found loses rlev / (its level + 2) + 1 charges, the line is printed, and the monster heals rlev hp per charge, up to its maximum.",
    proves: "'Energy drains from your pack!' followed the race's own blow line: the blow landed and drained the carried wand." },
};
// Keyed by race flag: { evidence: [/^…$/] } credited by any line of the turn ("{name}" is the race's message name), or, for a
// flag with no line of its own, { watch: { <comparing EXPECT key>: value } } judged each turn against the start of play ("{name}" is
// the race as Look names it, anchored); plus effect, proves.
// Race flags each carrier's row names as not exercised, with the reason. SMASH_WALL is absent: only Morgoth carries it.
const WALLS = "a race summoned beside a still hero fights it and never needs to cross a wall, and crossing one prints no line";
export const UNPROVED_FLAGS = {
  PASS_WALL: WALLS, KILL_WALL: WALLS,
  NEVER_MOVE: "beside a still hero no race needs to move, so staying put shows nothing, and the flag prints no line",
  NEVER_BLOW: "it prints no line, and a monster beside the hero that never hits shows only an absence",
  ATTR_CLEAR: "the clear races are white and the lit floor under them is drawn white too, so the colour cannot show it; the mimic carriers draw the object they mimic",
};
export const FLAG_TEMPLATES = {
  // A breeder prints nothing (mon-move.c monster_turn_multiply); its clone lands awake beside it.
  MULTIPLY: { watch: { more: "{name}" }, effect: "Each awake turn the breeder may clone itself into an empty grid next to it, using that turn.",
    proves: "On some played turn, with the hero still on the cell play started on, Look names the race on more cells within six than at the start of play: a clone does that, and so would a same-race monster walking in." },
};

// Per-tval use key (ui-game.c); the responder answers the item and direction prompts.
export const USE = {
  Scrolls: "r", Potions: "q", Food: "E", Mushrooms: "E", Wands: "a", Rods: "z", Staffs: "u",
  Shots: "v", Arrows: "v", Bolts: "v", Flasks: "v", Chests: "o",
  ...Object.fromEntries(["Rings", "Amulets", "Lights", "Diggers", "Bows", "Hafted weapons", "Polearms",
    "Bladed weapons", "Boots", "Gloves", "Helms", "Crowns", "Shields", "Cloaks", "Soft Armors",
    "Hard Armors", "Dragon Armors"].map((t) => [t, "w"])),
};

// Used where they lie: a chest is opened, not carried.
export const ON_FLOOR = ["Chests"];

// Tvals, kinds or monster.txt races the sweeps name but do not run, with the reason.
const BOOK = "a Warrior cannot cast from a book";
const CURSE = "it offers only known curses of power 1-99, and on DL1 Curse Armour rolls power 10 x m_bonus(9, 1), nearly always 0";
export const NOT_EXERCISED = {
  "Magic Books": BOOK, "Prayer Books": BOOK, "Nature Books": BOOK, "Shadow Books": BOOK,
  "Mushrooms/Turbulence": "4.2.6 gives it no effect, so eating it aborts the engine (assert in cmd-obj.c use_aux)",
  "Scrolls/Remove Curse": CURSE, "Scrolls/*Remove Curse*": CURSE, "Staffs/Remove Curse": CURSE,
  "Monsters/<player>": "it is the player's picture, not a race, and the summon prompt refuses index 0",
  ...Object.fromEntries(["Sauron, the Sorcerer", "Wolf-Sauron", "Serpent-Sauron", "Vampire-Sauron", "Morgoth, Lord of Darkness"]
    .map((n) => [`Monsters/${n}`, "FORCE_DEPTH refuses it above its depth, and the base is DL1 (mon-make.c)"])),
};

// Why a race beside the hero is not named by Look (the driver's predicate picks the key). Not unlight: the torch (light 2)
// makes adjacent grids close, seen at any light level (cave-view.c become_viewable); without it they are not drawn.
export const HIDDEN = {
  UNAWARE: "it is camouflaged (UNAWARE, from monster_base.txt): the map draws what lies under it, the object it mimics or bare floor, and Look names a monster only once it is obvious",
};

// kind: create-menu "tval/kind" labels. effect: what the item does (object.txt);
// proves: the setup and before/after that shows it, which the other fields build.
// with: monster summoned asleep beside the hero; away: steps back from it, up
// to that many (a wall may stop it), before saving. prep: used during setup.
// carry: created and picked up first, then chosen at the use's second prompt. sweep: the sweep runs it, npm test does not.
export const ROWS = [
  { kind: "Scrolls/Detect Invisible", with: "clear icky thing",
    effect: "Detects invisible monsters in the area around the reader (DETECT_INVISIBLE_MONSTERS).",
    proves: "A clear icky thing sleeps beside a hero who cannot see invisible: no being is drawn or named there before the read, and after it the view draws a being that Look names, with the detection message.",
    expect: { appears: /clear icky thing/, message: /presence of invisible/ } },
  { kind: "Scrolls/Magic Mapping",
    effect: "Maps the area around the reader (MAP_AREA, 22 by 40).",
    proves: "Read in the base room, it must leave fewer cells of the view unknown than before.",
    expect: { revealed: true } },
  { kind: "Wands/Magic Missile", with: "floating eye", away: 3,
    effect: "Fires a bolt, sometimes a beam, of magic missile for 3d4 (BOLT_OR_BEAM:MISSILE).",
    proves: "A floating eye sleeps {distance} cells north in line: aimed at it, the wand must put at least two bolt cells in the effect stream, each matching the TTY, and Look must stop calling the eye unhurt.",
    expect: { effects: 2, look: /floating eye \((?!unhurt)/ } },
  { kind: "Scrolls/Light", prep: "Scrolls/Darkness",
    effect: "Lights the reader's room and bursts weak light around them (LIGHT_AREA, SPHERE:LIGHT_WEAK:2).",
    proves: "The base room is first darkened with a Scroll of Darkness and the blindness rested off; after the read more cells are in view.",
    expect: { relit: true } },
  { kind: "Scrolls/Phase Door",
    effect: "Teleports the reader up to 10 squares (TELEPORT:10).",
    proves: "Read in the base room, the hero's map record must be on another cell after.",
    expect: { moved: true } },
  { kind: "Rings/See Invisible", with: "clear icky thing",
    effect: "Lets the wearer see invisible monsters (SEE_INVIS).",
    proves: "A clear icky thing sleeps beside a hero who cannot see invisible: no being is drawn or named there before the ring goes on, and after it the view draws a being that Look names.",
    expect: { appears: /clear icky thing/ } },
  { kind: "Wands/Hold Monster", with: "floating eye",
    effect: "Fires a bolt that holds a monster in place (BOLT_AWARE:MON_HOLD).",
    proves: "A floating eye sleeps beside the hero: aimed at it, the wand must make Look describe it as held, which it did not before.",
    expect: { look: /floating eye \(.*held/ } },
  { kind: "Potions/Speed",
    effect: "Hastes the drinker for 20+2d10 turns (TIMED_INC:FAST).",
    proves: "Only the engine's message shows it: the haste-onset message must appear, and the item's name does not contain it; the map is parity-checked only.",
    expect: { message: /moving faster/ } },
  { kind: "Scrolls/Recharging", sweep: true, carry: "Wands/Stinking Cloud", expect: {},
    effect: "Adds charges to a wand or staff, at a risk of destroying it (RECHARGE, dice 6).",
    proves: "A Wand of Stinking Cloud is carried and chosen at the second prompt; only parity and the engine consuming the scroll are checked, not the charges." },
  { kind: "Scrolls/Identify Rune", sweep: true, carry: "Rings/Resist Poison", expect: {},
    effect: "Reveals one unknown rune on an item (IDENTIFY).",
    proves: "A Ring of Resist Poison with an unknown rune is carried and chosen at the second prompt; only parity and the engine consuming the scroll are checked, not the rune." },
];

// Proof templates by object.txt effect ("TYPE:PARAM", then "TYPE") for used, not worn, kinds; the row takes the fields.
const HIT = { with: "red jelly", away: 3, expect: { effects: 1, hurt: "red jelly" },
  effect: "Strikes a monster with a projection.",
  proves: "A red jelly (117 hp, never moves, no resistances) sleeps {distance} cells away in line: aimed at it, the item must put effect cells in the stream, each matching the TTY, and Look must stop calling it undamaged (a jelly is not living), or it is gone." };
const STATUS = (word, how = "aimed at it") => ({ with: "floating eye", expect: { look: new RegExp(`floating eye \\(.*${word}`) },
  effect: `Leaves a monster ${word}.`,
  proves: `A floating eye (immune to fear only) sleeps beside the hero: ${how}, the item must make Look describe it as ${word}, which it did not before.` });
// project-mon.c project_monster_dispel: no saving throw.
const DISPEL = { with: "zombified orc", expect: { hurt: "zombified orc" }, effect: "Hurts the monsters in line of sight it dispels.",
  proves: "A zombified orc (undead and evil, about 50 hp, never afraid) is summoned beside the hero: used in its line of sight, the item must make Look stop calling it undamaged, or it is gone, which in one turn only death does." };
const REVEALS = { expect: { revealed: true }, effect: "Reveals the map or what lies in it.",
  proves: "Used in the base room, it must leave fewer cells of the view unknown than before." };
export const TEMPLATES = {
  ...Object.fromEntries(["BALL", "BOLT", "BOLT_OR_BEAM", "BEAM", "ARC", "BOLT_STATUS_DAM:MON_DRAIN"].map((k) => [k, HIT])),
  "BOLT_AWARE:MON_SLOW": STATUS("slowed"), "BOLT_AWARE:MON_HOLD": STATUS("held"),
  "BOLT_AWARE:MON_CONF": STATUS("confused"), "BOLT_AWARE:MON_STUN": STATUS("stunned"),
  "BOLT_STATUS:MON_SPEED": STATUS("hasted"),
  // list-mon-timed.h: slowing and hasting get no saving throw.
  "PROJECT_LOS:MON_SLOW": STATUS("slowed", "used in its line of sight"), "PROJECT_LOS:MON_SPEED": STATUS("hasted", "used in its line of sight"),
  "PROJECT_LOS:DISP_UNDEAD": DISPEL, "PROJECT_LOS:DISP_EVIL": DISPEL, "PROJECT_LOS:DISP_ALL": DISPEL,
  // cmd-obj.c device boost only adds to the 100-cell dice; TELEPORT (effect-handler-general.c) moves that by under a quarter.
  "BOLT_STATUS:AWAY_ALL": { with: "floating eye", expect: { gone: "floating eye" }, effect: "Teleports a monster away.",
    proves: "A floating eye (never moves) sleeps beside the hero: aimed at it, the item must leave nothing within six cells that Look names a floating eye; teleport other sends it to the floor grid nearest a distance of at least three quarters of 100 cells, so never within six on this level." },
  // mon-move.c multiply_monster: the clone takes any empty grid next to the original.
  "BOLT_STATUS:MON_CLONE": { with: "floating eye", expect: { more: "floating eye" }, effect: "Clones a monster.",
    proves: "A floating eye sleeps beside the hero in the open room: aimed at it, the item must make Look name a floating eye on more cells than before." },
  DARKEN_AREA: { expect: { darkened: true }, effect: "Darkens the user's room.",
    proves: "Used in the lit base room, then the blindness it causes rested off, fewer cells must be in view than before." },
  // project-feat.c KILL_WALL: granite always turns to mud, permanent rock never.
  "LINE:KILL_WALL": { expect: { mined: true }, effect: "Turns a wall to mud.",
    proves: "Aimed east across the base room, a cell the view drew as wall before must be drawn as floor after." },
  MAP_AREA: REVEALS, LIGHT_LEVEL: REVEALS, DETECT_ORE: REVEALS,
  DETECT_INVISIBLE_MONSTERS: { with: "clear icky thing", expect: { appears: /clear icky thing/ },
    effect: "Detects invisible monsters nearby.",
    proves: "A clear icky thing sleeps beside a hero who cannot see invisible: no being is drawn or named there before, and after the use the view draws a being that Look names." },
  LIGHT_AREA: { prep: "Scrolls/Darkness", expect: { relit: true }, effect: "Lights the user's room.",
    proves: "The base room is first darkened with a Scroll of Darkness and the blindness rested off; after the use more cells are in view." },
  TELEPORT: { expect: { moved: true }, effect: "Teleports the user.",
    proves: "Used in the base room, the hero's map record must be on another cell after." },
};
