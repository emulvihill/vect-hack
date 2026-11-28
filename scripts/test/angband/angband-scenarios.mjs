// Angband scenario rows for test-angband-scenarios.mjs: data only.
const ENTER = 0x9c, CTRL_A = 1, CTRL_W = 23;

// Human Warrior, wizard mode, jump to DL1, walk from the start corridor into
// its lit room, banish everything within 20. The driver saves it.
export const BASE = [
  ENTER, "aaa", ENTER, ENTER, "y", ENTER,
  CTRL_W, "y", CTRL_A, "jy1", ENTER, "n",
  "222", "66666666666666", "999666",
  CTRL_A, "z20", ENTER,
];

// Per-tval use key; the responder answers the item and direction prompts.
export const USE = { Scrolls: "r", Potions: "q", Wands: "a", Rings: "w" };

// kind: create-menu "tval/kind" labels. with: monster summoned asleep beside
// the hero; away: steps back from it before saving. prep: used during setup.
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
  { kind: "Potions/Cure Light Wounds", expect: { message: /Cure Light Wounds/ } },
];
