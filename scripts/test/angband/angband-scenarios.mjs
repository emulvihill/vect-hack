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

// Per-tval use key (ui-game.c); the responder answers the item and direction prompts.
export const USE = {
  Scrolls: "r", Potions: "q", Food: "E", Mushrooms: "E", Wands: "a", Rods: "z", Staffs: "u",
  Shots: "v", Arrows: "v", Bolts: "v", Flasks: "v", Chests: "o",
};
for (const t of ["Rings", "Amulets", "Lights", "Diggers", "Bows", "Hafted weapons", "Polearms",
  "Bladed weapons", "Boots", "Gloves", "Helms", "Crowns", "Shields", "Cloaks", "Soft Armors",
  "Hard Armors", "Dragon Armors"]) USE[t] = "w";

// Used where they lie: a chest is opened, not carried.
export const ON_FLOOR = ["Chests"];

// Tvals or kinds the sweep names but does not run, with the reason.
export const NOT_EXERCISED = {
  ...Object.fromEntries(["Magic Books", "Prayer Books", "Nature Books", "Shadow Books"]
    .map((t) => [t, "a Warrior cannot cast from a book"])),
  "Mushrooms/Turbulence": "4.2.6 gives it no effect, so eating it aborts the engine (assert in cmd-obj.c use_aux)",
  ...Object.fromEntries(["Scrolls/Remove Curse", "Scrolls/*Remove Curse*", "Staffs/Remove Curse"].map((k) => [k,
    "it offers only known curses of power 1-99, and on DL1 Curse Armour rolls power 10 x m_bonus(9, 1), nearly always 0"])),
};

// Sweep rows that fail because VectHack really differs from the TTY:
// kind -> the divergence, and the failure it accounts for.
const BEAM_TRAIL = {
  why: "the TTY leaves a beam's * trail behind its head; the tap sends only the head (main-wasm.c on_bolt)",
  error: /^the TTY drew "\*" at/,
};
export const DIVERGES = Object.fromEntries([
  "Wands/Lightning Bolts", "Wands/Light", "Wands/Stone to Mud",
  "Wands/Darkness", "Wands/Disable Traps", "Rods/Lightning Bolts", "Rods/Disable Traps", "Rods/Light",
  "Staffs/Starlight",
].map((k) => [k, BEAM_TRAIL]));

// kind: create-menu "tval/kind" labels. effect: what the item does (object.txt);
// proves: the setup and before/after that shows it, which the other fields build.
// with: monster summoned asleep beside the hero; away: steps back from it, up
// to that many (a wall may stop it), before saving. prep: used during setup. dies: why the hero is meant to die.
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
];

// Sweep-only overrides: carry is created and picked up first, for the use to act on.
export const SWEEP_ROWS = [
  { kind: "Scrolls/Recharging", carry: "Wands/Stinking Cloud", expect: {},
    effect: "Adds charges to a wand or staff, at a risk of destroying it (RECHARGE:6).",
    proves: "A Wand of Stinking Cloud is carried and chosen at the second prompt; only parity and the engine consuming the scroll are checked, not the charges." },
  { kind: "Scrolls/Identify Rune", carry: "Rings/Resist Poison", expect: {},
    effect: "Reveals one unknown rune on an item (IDENTIFY).",
    proves: "A Ring of Resist Poison with an unknown rune is carried and chosen at the second prompt; only parity and the engine consuming the scroll are checked, not the rune." },
];

// Proof templates by object.txt effect ("TYPE:PARAM" first, then "TYPE"), for a
// generated row whose item is used, not worn. The row takes the fields.
const HIT = { with: "red jelly", away: 3, expect: { effects: 1, hurt: "red jelly" },
  effect: "Strikes a monster with a projection.",
  proves: "A red jelly (117 hp, never moves, no immunities) sleeps {distance} cells away in line: aimed at it, the item must put effect cells in the stream, each matching the TTY, and Look must stop calling it undamaged (a jelly is not living), or it is gone." };
const STATUS = (word) => ({ with: "floating eye", expect: { look: new RegExp(`floating eye \\(.*${word}`) },
  effect: `Leaves a monster ${word}.`,
  proves: `A floating eye (immune to fear only) sleeps beside the hero: aimed at it, the item must make Look describe it as ${word}, which it did not before.` });
const REVEALS = { expect: { revealed: true }, effect: "Reveals the map or what lies in it.",
  proves: "Used in the base room, it must leave fewer cells of the view unknown than before." };
export const TEMPLATES = {
  ...Object.fromEntries(["BALL", "BOLT", "BOLT_OR_BEAM", "BEAM", "ARC", "BOLT_STATUS_DAM:MON_DRAIN"].map((k) => [k, HIT])),
  "BOLT_AWARE:MON_SLOW": STATUS("slowed"), "BOLT_AWARE:MON_HOLD": STATUS("held"),
  "BOLT_AWARE:MON_CONF": STATUS("confused"), "BOLT_AWARE:MON_STUN": STATUS("stunned"),
  "BOLT_STATUS:MON_SPEED": STATUS("hasted"),
  MAP_AREA: REVEALS, LIGHT_LEVEL: REVEALS, DETECT_ORE: REVEALS,
  DETECT_INVISIBLE_MONSTERS: { with: "clear icky thing", expect: { appears: /clear icky thing/ },
    effect: "Detects invisible monsters nearby.",
    proves: "A clear icky thing sleeps beside a hero who cannot see invisible: no being is drawn or named there before, and after the use the view draws a being that Look names." },
  LIGHT_AREA: { prep: "Scrolls/Darkness", expect: { relit: true }, effect: "Lights the user's room.",
    proves: "The base room is first darkened with a Scroll of Darkness and the blindness rested off; after the use more cells are in view." },
  TELEPORT: { expect: { moved: true }, effect: "Teleports the user.",
    proves: "Used in the base room, the hero's map record must be on another cell after." },
};
