// Angband scenarios (rows in angband-scenarios.mjs): each row is set up from
// one base save, persisted, then replayed from the persisted blob. At every
// command wait the vector view (map records through the real classifier) must
// match the engine's own 80x24 TTY, every bolt the TTY draws must arrive as an
// effect event, and the item must do what the row expects, read through the
// view and the Look describe export. --only "<kind>" runs one row; --save
// writes each persisted scenario to .scenarios/<slug>.vhsave for F4.
import "fake-indexeddb/auto";
import { mkdirSync, writeFileSync } from "node:fs";
import { KC_ENTER, bootAngband, fail } from "./angband-play.mjs";
import { BASE, ROWS, USE } from "./angband-scenarios.mjs";
import { AngbandClassifier } from "../../../src/modules/angband/classifier.ts";
import { GRID, GRID_FLAG, GRID_STRIDE } from "../../../src/modules/angband/mapRecords.ts";
import { COLS, ROWS as TTY_ROWS } from "../../../src/modules/angband/grid.ts";
import { VOLUMES } from "../../../src/backplane/volumes.ts";
import { stashPendingImport } from "../../../src/backplane/pendingImport.ts";

// Angband seeds its RNG from the clock; the savefile then carries it.
Date.now = () => 1_700_000_000_000;

const CTRL_A = 1, CTRL_X = 24, KC_ESCAPE = 0xe000;
// The TTY map (ui-term.h SCREEN_WID/SCREEN_ROWS): no last column, no status row.
const COL_MAP = 13, MAP_RIGHT = COLS - 2, ROW_MAP = 1, MAP_BOTTOM = TTY_ROWS - 2;
const BOLT = "*|/-\\"; // bolt_pict_wasm's text glyphs
const DIR = { "-1,1": "1", "0,1": "2", "1,1": "3", "-1,0": "4", "1,0": "6", "-1,-1": "7", "0,-1": "8", "1,-1": "9" };
const classifier = new AngbandClassifier();
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] ?? fail("--only needs a kind") : null;
const at = (x, y) => y * 256 + x;
// Left in the volume after each export: a boot that really loaded its blob has none.
const CANARY = `${VOLUMES.angband.mountpoint}/save/canary`;

async function boot(blob) {
  if (blob) await stashPendingImport(VOLUMES.angband.id, blob);
  const s = { mirror: new Map(), hero: null, level: null, overlay: true, messages: [], effects: [],
    frames: null, quit: null, wait: null, wake: null };
  const wake = () => s.wake?.();
  s.engine = await bootAngband({
    onEvent: (ev) => {
      if (ev.name === "level") { s.level = ev; s.hero = null; s.mirror.clear(); }
      if (ev.name === "message") s.messages.push(ev.text);
      if (ev.name === "overlay") s.overlay = ev.active;
      if (ev.name === "flush" && s.frames && !s.overlay) {
        s.frames.push({ tty: ttyBolts(s), fx: s.effects.slice(s.fxSeen) });
        s.fxSeen = s.effects.length;
      }
      if (ev.name !== "map") return;
      const cells = classifier.classify(ev.records);
      cells.forEach(({ x, y, cell }, i) => {
        const rec = ev.records.slice(i * GRID_STRIDE, (i + 1) * GRID_STRIDE);
        s.mirror.set(at(x, y), { x, y, cell, rec });
        if (cell.hero) s.hero = { x, y };
      });
    },
    bridge: {
      effect: (x, y, cp, _color, rgb) => s.effects.push({ x, y, ch: String.fromCodePoint(cp), rgb }),
      quit: (msg, wasNull) => { s.quit = { msg, wasNull }; wake(); },
    },
    keys: (_wait, cmd) => new Promise((resolve) => { s.wait = { cmd, resolve }; wake(); }),
  });
  if (blob && s.engine.FS.analyzePath(CANARY).exists) fail("booted from the leftover volume, not the blob");
  return s;
}

const idle = (s) => new Promise((resolve) => {
  if (s.wait || s.quit) return resolve();
  s.wake = () => { s.wake = null; resolve(); };
});
const top = (s) => s.engine.grid.toText().split("\n")[0].trim();
const heroOf = (s) => s.hero ?? fail("no PLAYER record in the map stream");

/** Type `keys`, answering -more- and any prompt the queue does not, until the
 * next command-level wait. Map parity is checked at every command wait. */
async function send(s, keys, answer = () => null) {
  const queue = keys.flatMap((k) => (typeof k === "number" ? [k] : [...k]));
  for (let n = queue.length + 50; ; n--) {
    await idle(s);
    if (s.quit) {
      if (!s.quit.wasNull && s.quit.msg !== "user choice") fail(`the engine died: ${s.quit.msg}`);
      return;
    }
    if (s.wait.cmd && !s.overlay) checkParity(s); // mid-command (-more-) frames may lag by a cell
    const line = top(s);
    let key;
    if (line.includes("-more-")) key = KC_ENTER;
    else if (queue.length) key = queue.shift();
    else if (s.wait.cmd) return;
    else key = answer(line, s) ?? fail(`no answer for the prompt "${line}":\n${s.engine.grid.toText()}`);
    if (n <= 0) fail(`still at "${line}" after 50 keys`);
    const { resolve } = s.wait;
    s.wait = null;
    resolve({ code: typeof key === "number" ? key : key.codePointAt(0), mods: 0 });
  }
}

/** The menu letter whose label is `label`, or the one label it prefixes
 * either way (the two-column menus truncate). */
function pick(s, label) {
  const items = [...s.engine.grid.toText().matchAll(/([a-zA-Z])\) (.+?)(?=\s{2,}|\s*$|[a-zA-Z]\) )/gm)]
    .map(([, key, text]) => ({ key, text }));
  const exact = items.filter((i) => i.text === label);
  const hits = exact.length ? exact : items.filter((i) => i.text.startsWith(label) || label.startsWith(i.text));
  if (hits.length !== 1) fail(`menu label "${label}" matched ${hits.map((h) => h.text).join(", ") || "nothing"}`);
  return hits[0].key;
}

/** Where the TTY map's world origin is, from its one '@'. Mid-animation a
 * blast may cover it; `lax` then keeps the last known origin. */
function panel(s, lax) {
  const g = s.engine.grid.cells, hero = heroOf(s);
  let found = null;
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++)
      if (g[y][x].ch === "@") {
        if (found) fail(`two @ on the TTY map:\n${s.engine.grid.toText()}`);
        found = { x: x - hero.x, y: y - hero.y };
      }
  if (found) return (s.panel = found);
  return (lax && s.panel) || fail(`no @ on the TTY map:\n${s.engine.grid.toText()}`);
}

/** Every TTY map cell the view draws differently. A blank has no colour. */
function parity(s) {
  const g = s.engine.grid.cells, o = panel(s), bad = [];
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) {
      const wx = x - o.x, wy = y - o.y;
      if (wx < 0 || wy < 0 || wx >= s.level.width || wy >= s.level.height) continue;
      const t = g[y][x], v = s.mirror.get(at(wx, wy))?.cell;
      if (!v || v.ch !== t.ch || (t.ch !== " " && v.rgb !== t.rgb))
        bad.push(`(${wx},${wy}) TTY "${t.ch}" #${t.rgb.toString(16)} view "${v?.ch}" #${v?.rgb.toString(16)}`);
    }
  return bad;
}

function checkParity(s) {
  s.parityChecks = (s.parityChecks ?? 0) + 1;
  const bad = parity(s);
  if (bad.length) fail(`map parity at "${top(s)}": ${bad.length} cells, ${bad.slice(0, 5).join("; ")}`);
}

/** Bolt glyphs on the TTY map that the records do not explain, in world cells. */
function ttyBolts(s) {
  const g = s.engine.grid.cells, o = panel(s, true), out = [];
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) {
      const t = g[y][x], wx = x - o.x, wy = y - o.y;
      if (BOLT.includes(t.ch) && s.mirror.get(at(wx, wy))?.cell.ch !== t.ch)
        out.push({ x: wx, y: wy, ch: t.ch, rgb: t.rgb });
    }
  return out;
}

const describe = (s, x, y) => s.engine.mod.ccall("vect_angband_describe", "string", ["number", "number"], [x, y]) || null;

/** Cells within `r` of the hero, with the engine's own name for each. */
function near(s, r) {
  const out = [], hero = heroOf(s);
  for (const c of s.mirror.values()) {
    const d = Math.max(Math.abs(c.x - hero.x), Math.abs(c.y - hero.y));
    if (d > 0 && d <= r) out.push({ ...c, d, text: describe(s, c.x, c.y) });
  }
  return out;
}

function toward(s, name) {
  const m = near(s, 6).find((c) => c.text?.includes(name)) ?? fail(`no ${name} in sight to aim at`);
  const dx = m.x - s.hero.x, dy = m.y - s.hero.y;
  if (dx && dy && Math.abs(dx) !== Math.abs(dy)) fail(`${name} at (${dx},${dy}) is off every direction line`);
  return DIR[`${Math.sign(dx)},${Math.sign(dy)}`];
}

function snapshot(s, since) {
  const cells = [...s.mirror.values()];
  return {
    hero: { ...heroOf(s) },
    near: near(s, 6),
    unseen: cells.filter((c) => c.cell.category === "unseen").length,
    inView: cells.filter((c) => c.rec[GRID.FLAGS] & GRID_FLAG.IN_VIEW).length,
    messages: s.messages.slice(since.messages),
    effects: s.effects.length - since.effects,
  };
}

// Each holds(value, snapshot, before); a row whose before already holds is refused.
const EXPECT = {
  appears: (re, s) => s.near.some((c) => c.d === 1 && c.cell.category === "being" && re.test(c.text ?? "")),
  look: (re, s) => s.near.some((c) => re.test(c.text ?? "")),
  effects: (n, s) => s.effects >= n,
  revealed: (_, s, b) => s.unseen < b.unseen,
  relit: (_, s, b) => s.inView > b.inView,
  moved: (_, s, b) => s.hero.x !== b.hero.x || s.hero.y !== b.hero.y,
  message: (re, s) => s.messages.some((m) => re.test(m)),
};
const READS_WITH = ["appears", "look"];

async function saveExit(s) {
  await send(s, [CTRL_X], (line) => (/Press Return/.test(line) ? KC_ESCAPE : null)); // Escape skips the score list
  if (!s.quit?.wasNull) fail(`Ctrl-X did not save and exit: ${JSON.stringify(s.quit)}`);
  const { bytes } = s.engine.persist.exportSave(new Date());
  s.engine.FS.writeFile(CANARY, "");
  await s.engine.close();
  return bytes;
}

async function create(s, kind) {
  const [tval, name] = kind.split("/");
  await send(s, [CTRL_A, "c"], (line) =>
    (/^What kind of object/.test(line) ? pick(s, tval) : /^What kind of/.test(line) ? pick(s, name) : null));
  const from = s.messages.length;
  await send(s, ["g"]);
  const letter = s.messages.slice(from).map((m) => m.match(/^You have .* \(([a-z])\)\.$/)?.[1]).find(Boolean);
  return letter ?? fail(`picking up ${kind} named no inventory letter: ${s.messages.slice(from).join(" | ")}`);
}

const use = (s, kind, letter, row) => send(s, [USE[kind.split("/")[0]]], (line) =>
  (/\[y\/n\]/.test(line) ? "y" : /^Direction/.test(line) ? toward(s, row.with) : /which/i.test(line) ? letter : null));

async function setup(row, base) {
  const s = await boot(base);
  await send(s, [KC_ENTER]);
  if (row.prep) {
    await use(s, row.prep, await create(s, row.prep), row);
    await send(s, ["R&", KC_ENTER]); // rest off the blindness
  }
  const letter = await create(s, row.kind);
  if (row.with) await send(s, [CTRL_A, "n", row.with, KC_ENTER]);
  if (row.away) {
    const from = s.hero;
    const m = near(s, 1).find((c) => c.text?.includes(row.with)) ?? fail(`${row.with} was not summoned beside the hero`);
    await send(s, [DIR[`${from.x - m.x},${from.y - m.y}`].repeat(row.away)]);
    if (Math.max(Math.abs(s.hero.x - from.x), Math.abs(s.hero.y - from.y)) !== row.away)
      fail(`could not step ${row.away} away from ${row.with}`);
  }
  return { blob: await saveExit(s), letter };
}

let selfChecked = false;
async function scenario(row, base) {
  const tval = row.kind.split("/")[0];
  if (!USE[tval]) fail(`no use key for ${tval}`);
  for (const k of Object.keys(row.expect)) if (!EXPECT[k]) fail(`unknown expectation ${k}`);
  if (row.with && !READS_WITH.some((k) => k in row.expect)) fail(`summons ${row.with} but no expectation reads it`);

  const { blob, letter } = await setup(row, base);
  if (args.includes("--save")) {
    const dir = new URL("../../../.scenarios/", import.meta.url);
    mkdirSync(dir, { recursive: true });
    writeFileSync(new URL(row.kind.toLowerCase().replace(/[^a-z]+/g, "-") + ".vhsave", dir), blob);
  }

  const s = await boot(blob);
  await send(s, [KC_ENTER]);
  if (!selfChecked) {
    const hero = s.mirror.get(at(s.hero.x, s.hero.y));
    const cell = hero.cell;
    hero.cell = { ...cell, ch: " " };
    if (!parity(s).some((b) => b.startsWith(`(${s.hero.x},${s.hero.y})`))) fail("map parity cannot see a blanked cell");
    hero.cell = cell;
    selfChecked = true;
  }
  const before = snapshot(s, { messages: 0, effects: 0 });
  if ("appears" in row.expect && before.near.some((c) => c.d === 1 && c.cell.category === "being"))
    fail(`a being is already drawn beside the hero`);
  for (const [k, v] of Object.entries(row.expect))
    if (EXPECT[k](v, before, before)) fail(`${k} already holds before the action`);

  const mark = { messages: s.messages.length, effects: s.effects.length };
  s.frames = [];
  s.fxSeen = s.effects.length;
  await use(s, row.kind, letter, row);
  if (s.quit) fail(`the engine quit mid-scenario: ${JSON.stringify(s.quit)}`);
  const after = snapshot(s, mark);
  const frames = s.frames;
  s.frames = null;
  if (!s.parityChecks) fail("map parity never ran");
  if (after.effects && !frames.length) fail(`${after.effects} effect events but no map frame was captured`);

  // A blast's events all come with its first frame while the TTY grows it,
  // so an effect may lead the TTY by several frames, or lag it by one.
  const same = (b) => (e) => e.x === b.x && e.y === b.y && e.ch === b.ch && e.rgb === b.rgb;
  frames.forEach(({ tty }, i) => tty.forEach((b) => {
    if (!frames.slice(0, i + 2).some((f) => f.fx.some(same(b))))
      fail(`the TTY drew "${b.ch}" at (${b.x},${b.y}) with no matching effect event`);
  }));
  if (!s.mirror.get(at(s.hero.x, s.hero.y))?.cell.hero || after.messages.some((m) => /You die/.test(m)))
    fail(`the hero did not survive`);
  for (const [k, v] of Object.entries(row.expect))
    if (!EXPECT[k](v, after, before)) fail(`${k} did not hold; messages: ${after.messages.join(" | ")}`);

  await send(s, [CTRL_A, "X", "y"]);
  if (s.quit?.msg !== "user choice") fail(`quit without saving ended as ${JSON.stringify(s.quit)}`);
  await s.engine.close();
  const bolts = new Set(frames.flatMap((f) => f.tty.map((b) => `${b.x},${b.y},${b.ch}`))).size;
  if ("effects" in row.expect && !bolts) fail("no bolt reached the TTY");
  console.log(`OK: ${row.kind}: ${Object.keys(row.expect).join(", ")}; ${bolts} TTY bolt cells, ${after.effects} effects`);
}

const rows = only ? ROWS.filter((r) => r.kind === only) : ROWS;
if (!rows.length) fail(`no scenario named "${only}"`);

const first = await boot(null);
await send(first, BASE);
const base = await saveExit(first);
for (const row of rows) {
  try {
    await scenario(row, base);
  } catch (e) {
    throw new Error(`FAIL: ${row.kind}: ${String(e.message).replace(/^FAIL: /, "")}`, { cause: e });
  }
}
console.log(`OK: ${rows.length} Angband scenarios: the vector view matched the TTY at every command wait`);
process.exit(0);
