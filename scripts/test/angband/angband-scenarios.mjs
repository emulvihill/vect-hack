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
  "Wands/Lightning Bolts", "Wands/Fire Bolts", "Wands/Acid Bolts", "Wands/Light", "Wands/Stone to Mud",
  "Wands/Darkness", "Wands/Disable Traps", "Rods/Lightning Bolts", "Rods/Disable Traps", "Rods/Light",
  "Staffs/Starlight",
].map((k) => [k, BEAM_TRAIL]));

// kind: create-menu "tval/kind" labels. with: monster summoned asleep beside
// the hero; away: steps back from it before saving. prep: used during setup.
// dies: why the hero is meant to die. Every other menu kind runs generic checks only.
export const ROWS = [
  { kind: "Scrolls/Detect Invisible", with: "clear icky thing",
    expect: { appears: /clear icky thing/, message: /presence of invisible/ } },
  { kind: "Scrolls/Magic Mapping", expect: { revealed: true } },
  { kind: "Wands/Magic Missile", with: "floating eye", away: 3,
    expect: { effects: 2, look: /floating eye \((?!unhurt)/ } },
  { kind: "Scrolls/Light", prep: "Scrolls/Darkness", expect: { relit: true } },
  { kind: "Scrolls/Phase Door", expect: { moved: true } },
  { kind: "Rings/See Invisible", with: "clear icky thing", expect: { appears: /clear icky thing/ } },
  { kind: "Wands/Hold Monster", with: "floating eye", expect: { look: /floating eye \(.*held/ } },
  { kind: "Potions/Speed", expect: { message: /moving faster/ } },
];

// Sweep-only overrides: carry is created and picked up first, for the use to act on.
export const SWEEP_ROWS = [
  { kind: "Scrolls/Recharging", carry: "Wands/Stinking Cloud", expect: {} },
  { kind: "Scrolls/Identify Rune", carry: "Rings/Resist Poison", expect: {} }, // a rune the hero does not know
];
