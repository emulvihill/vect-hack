// Angband scenarios (rows in angband-scenarios.mjs): each row is set up from
// one base save, persisted, then replayed from the persisted blob. At every
// command wait the vector view (map records through the real classifier) must
// match the engine's own 80x24 TTY, every bolt the TTY draws must arrive as an
// effect event, and the item must do what the row expects, read through the
// view and the Look describe export. --only "<kind>" runs one row; --save
// writes each persisted scenario to .scenarios/<slug>.vhsave for F4. --sweep
// runs every kind the create menus list, in child processes (--child).
import "fake-indexeddb/auto";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { KC_ENTER, bootAngband, fail } from "./angband-play.mjs";
import { BASE, DIVERGES, NOT_EXERCISED, ON_FLOOR, ROWS, SWEEP_ROWS, USE } from "./angband-scenarios.mjs";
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
let live = null; // the newest session, closed when its row fails

async function boot(blob) {
  if (blob) await stashPendingImport(VOLUMES.angband.id, blob);
  const s = live = { mirror: new Map(), hero: null, level: null, overlay: true, messages: [], effects: [],
    frames: null, quit: null, dead: false, wait: null, wake: null };
  const wake = () => s.wake?.();
  s.engine = await bootAngband({
    onEvent: (ev) => {
      if (ev.name === "level") { s.level = ev; s.hero = null; s.mirror.clear(); }
      if (ev.name === "message") s.messages.push(ev.text);
      if (ev.name === "message" && /^You die\./.test(ev.text)) s.dead = true;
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
    if (s.dead) return; // the death screens are not play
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
const menu = (s) => [...s.engine.grid.toText().matchAll(/([a-zA-Z])\) (.+?)(?=\s{2,}|\s*$|[a-zA-Z]\) )/gm)]
  .map(([, key, text]) => ({ key, text: text.trim() })).filter((i) => !/^All /.test(i.text)); // "All <tval>" is not a kind

function pick(s, label) {
  const items = menu(s);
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
  // Hallucinating, map_info (cave-map.c) rolls a phantom on any grid, once for
  // the TTY and once for the tap: only a blank TTY cell is comparable, and the
  // tap's own phantoms are flagged.
  const halluc = g[TTY_ROWS - 1].map((c) => c.ch).join("").includes("Halluc");
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) {
      const wx = x - o.x, wy = y - o.y;
      if (wx < 0 || wy < 0 || wx >= s.level.width || wy >= s.level.height) continue;
      const t = g[y][x], m = s.mirror.get(at(wx, wy)), v = m?.cell;
      if (halluc && (t.ch !== " " || m?.rec[GRID.FLAGS] & GRID_FLAG.HALLUCINATE)) continue;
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
  if (g[TTY_ROWS - 1].map((c) => c.ch).join("").includes("Halluc")) return out; // phantoms, see parity()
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
  if (ON_FLOOR.includes(tval)) return null;
  const from = s.messages.length;
  await send(s, ["g"]);
  const got = s.messages.slice(from).map((m) => m.match(/^You have (.*) \(([a-z0-9])\)\.$/)).find(Boolean);
  return got?.[1] ?? fail(`picking up ${kind} named no inventory slot: ${s.messages.slice(from).join(" | ")}`);
}

/** Use the item: the first item prompt picks it by name (menus relabel), any
 * later one (enchant, recharge, identify) gets Escape; a direction with no
 * target is east; a choice of effects takes the first; banishment is declined. */
function use(s, kind, name, row) {
  let asked = false, quiver = false;
  return send(s, [USE[kind.split("/")[0]]], (line) => {
    if (/\[y\/n\]/.test(line)) return "y";
    if (/^Direction/.test(line)) return row.with ? toward(s, row.with) : "6";
    if (/^Which effect/.test(line)) return "a";
    if (/^Choose a monster race/.test(line)) return KC_ESCAPE;
    if (!/which/i.test(line)) return null;
    if (asked) return KC_ESCAPE;
    // One item per line; a tag follows whitespace ("turns) " is not one).
    const hit = [...s.engine.grid.toText().matchAll(/\s([a-z0-9])\) (.+)/g)].find(([, , text]) => text.startsWith(name));
    if (hit) {
      asked = true;
      return hit[1];
    }
    if (quiver || !/\| for Quiver/.test(line)) fail(`${name} is not on offer`);
    quiver = true;
    return "|";
  });
}

async function setup(row, base) {
  const s = await boot(base);
  await send(s, [KC_ENTER]);
  if (row.prep) {
    await use(s, row.prep, await create(s, row.prep), row);
    await send(s, ["R&", KC_ENTER]); // rest off the blindness
  }
  const name = await create(s, row.kind);
  if (row.with) await send(s, [CTRL_A, "n", row.with, KC_ENTER]);
  if (row.away) {
    const from = s.hero;
    const m = near(s, 1).find((c) => c.text?.includes(row.with)) ?? fail(`${row.with} was not summoned beside the hero`);
    await send(s, [DIR[`${from.x - m.x},${from.y - m.y}`].repeat(row.away)]);
    if (Math.max(Math.abs(s.hero.x - from.x), Math.abs(s.hero.y - from.y)) !== row.away)
      fail(`could not step ${row.away} away from ${row.with}`);
  }
  return { blob: await saveExit(s), name };
}

let selfChecked = false;
async function scenario(row, base) {
  const tval = row.kind.split("/")[0];
  if (!USE[tval]) fail(`no use key for ${tval}`);
  for (const k of Object.keys(row.expect)) if (!EXPECT[k]) fail(`unknown expectation ${k}`);
  if (row.with && !READS_WITH.some((k) => k in row.expect)) fail(`summons ${row.with} but no expectation reads it`);

  const { blob, name } = await setup(row, base);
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
  await use(s, row.kind, name, row);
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
  if (s.dead !== !!row.dies) fail(s.dead ? `the hero died: ${after.messages.join(" | ")}` : "the hero was declared to die");
  if (!s.dead && !s.mirror.get(at(s.hero.x, s.hero.y))?.cell.hero) fail("the hero is not on the map");
  for (const [k, v] of Object.entries(row.expect))
    if (!EXPECT[k](v, after, before)) fail(`${k} did not hold; messages: ${after.messages.join(" | ")}`);

  if (!s.dead) await send(s, [CTRL_A, "X", "y"]);
  if (!s.dead && s.quit?.msg !== "user choice") fail(`quit without saving ended as ${JSON.stringify(s.quit)}`);
  await s.engine.close();
  const bolts = new Set(frames.flatMap((f) => f.tty.map((b) => `${b.x},${b.y},${b.ch}`))).size;
  if ("effects" in row.expect && !bolts) fail("no bolt reached the TTY");
  console.log(`OK: ${row.kind}: ${Object.keys(row.expect).join(", ")}; ${bolts} TTY bolt cells, ${after.effects} effects`);
}

/** Every "tval/kind" Angband's create menus list, read off the menus themselves. */
async function listKinds(base) {
  const s = await boot(base);
  await send(s, [KC_ENTER]);
  let tvals = [];
  await send(s, [CTRL_A, "c"], () => ((tvals = menu(s)), KC_ESCAPE));
  const kinds = [];
  for (const tval of tvals) {
    let opened = false;
    await send(s, [CTRL_A, "c"], (line) => {
      if (/^What kind of object/.test(line)) return opened ? KC_ESCAPE : ((opened = true), tval.key);
      if (!/^What kind of/.test(line)) return null;
      kinds.push(...menu(s).map((i) => `${tval.text}/${i.text}`));
      return KC_ESCAPE;
    });
  }
  await send(s, [CTRL_A, "X", "y"]);
  await s.engine.close();
  return kinds;
}

const rowFor = (kind) => [...ROWS, ...SWEEP_ROWS].find((r) => r.kind === kind) ?? { kind, expect: {} };

async function buildBase() {
  const s = await boot(null);
  await send(s, BASE);
  return saveExit(s);
}

/** One row, its failure as text; a failed row's engine is closed so the next can own the volume. */
async function attempt(row, base) {
  try {
    await scenario(row, base);
    return null;
  } catch (e) {
    await live?.engine.close().catch(() => {});
    return String(e.message).replace(/^FAIL: /, "");
  }
}

if (args.includes("--child")) {
  const [dir, n] = args.slice(args.indexOf("--child") + 1);
  const base = readFileSync(join(dir, "base.vhsave"));
  for (const kind of JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8"))) {
    const error = await attempt(rowFor(kind), base);
    console.log("ROW " + JSON.stringify({ kind, error }));
  }
  process.exit(0);
}

if (args.includes("--sweep")) {
  const base = await buildBase();
  const kinds = await listKinds(base);
  const why = (k) => NOT_EXERCISED[k] ?? NOT_EXERCISED[k.split("/")[0]];
  const skipped = kinds.filter(why);
  const todo = kinds.filter((k) => !skipped.includes(k));
  // ~7.5 MB stays behind per engine instance: 50 rows per child, two at a time.
  const dir = mkdtempSync(join(tmpdir(), "vh-sweep-"));
  writeFileSync(join(dir, "base.vhsave"), base);
  const slices = [];
  for (let i = 0; i < todo.length; i += 50) slices.push(todo.slice(i, i + 50));
  slices.forEach((kinds, n) => writeFileSync(join(dir, `${n}.json`), JSON.stringify(kinds)));
  const outcome = new Map();
  const runSlice = (n) => new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", dir, String(n)],
      { stdio: ["ignore", "pipe", "inherit"] });
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith("ROW ")) { const r = JSON.parse(line.slice(4)); outcome.set(r.kind, r.error); }
    });
    // A child that died names the row it died in; the rest of its slice is "not reached".
    child.on("exit", (code, signal) => {
      const lost = slices[n].find((k) => !outcome.has(k));
      if (lost) outcome.set(lost, `the engine process died (${code ?? signal}) in this row`);
      resolve();
    });
  });
  let next = 0;
  await Promise.all([0, 1].map(async () => { while (next < slices.length) await runSlice(next++); }));
  rmSync(dir, { recursive: true });

  const bad = [];
  for (const kind of todo) {
    const error = outcome.has(kind) ? outcome.get(kind) : "not reached: its child process died first";
    const d = DIVERGES[kind];
    const verdict = !error ? (d ? "FAIL (allow-listed but passed)" : "ok")
      : d?.error.test(error) ? `DIVERGES ${d.why}: ${error}` : `FAIL ${error}`;
    console.log(`${kind}: ${verdict}`);
    if (verdict.startsWith("FAIL")) bad.push(kind);
  }
  skipped.forEach((k) => console.log(`${k}: not exercised, ${why(k)}`));
  const ran = todo.filter((k) => outcome.has(k)).length;
  console.log(`${ran} rows run + ${skipped.length} not exercised = ${ran + skipped.length}; the menus list ${kinds.length}`);
  if (ran + skipped.length !== kinds.length) fail("rows run and kinds not exercised do not add up to the menus");
  if (bad.length) fail(`${bad.length} sweep rows failed`);
  console.log(`OK: sweep of ${kinds.length} kinds; ${Object.keys(DIVERGES).length} allow-listed divergences`);
  process.exit(0);
}

const rows = only ? [rowFor(only)] : ROWS;

const base = await buildBase();
for (const row of rows) {
  try {
    await scenario(row, base);
  } catch (e) {
    throw new Error(`FAIL: ${row.kind}: ${String(e.message).replace(/^FAIL: /, "")}`, { cause: e });
  }
}
console.log(`OK: ${rows.length} Angband scenarios: the vector view matched the TTY at every command wait`);
process.exit(0);
