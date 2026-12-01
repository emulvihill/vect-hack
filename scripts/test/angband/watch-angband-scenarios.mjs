// Replays monster rows of test-angband-scenarios.mjs in the 3D client at a watchable pace: each row's blob (--save) goes in
// through F4, then the test's own keys, one hero turn per --pace ms, under a caption of the powers the test credited. Each
// turn's engine lines must equal the test's (its .turns.json); the first that does not is "replay diverged at turn N" and
// fails the row. The test is skipped while the row's .scenarios files are newer than all it rests on (delete them to force a
// run). Needs a dev server.
//   node scripts/test/angband/watch-angband-scenarios.mjs --only "Monsters/kobold shaman" [--only …] [--pace 100]
//     [--url http://localhost:5173/] [--record <dir>]   (--record: headless, one .webm; else headed if a display exists)
// --random [n] instead of --only: "<hero> versus <race>" for races of monster.txt in shuffled order, n of them or until
// interrupted (Ctrl-C ends cleanly, with a count); --record needs n.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { NOT_EXERCISED } from "./angband-scenarios.mjs";
import { mapKey } from "../../../src/modules/angband/keys.ts";

const USAGE = 'usage: watch-angband-scenarios.mjs (--only "Monsters/<race>" [--only …] | --random [n]) [--pace ms] [--url u] [--record dir]';
const usage = (why) => { console.error(`${why}\n${USAGE}`); process.exit(2); };
const opts = { "--only": [], "--random": null, "--pace": "100", "--url": "http://localhost:5173/", "--record": null };
for (let i = 2; i < process.argv.length; i += 2) {
  const [flag, value] = process.argv.slice(i, i + 2);
  if (!Object.hasOwn(opts, flag)) usage(`unknown argument ${flag}`);
  if (flag === "--random") { // its count is optional
    opts[flag] = /^\d+$/.test(value ?? "") ? Number(value) : (i--, Infinity);
    continue;
  }
  if (value === undefined || value.startsWith("--")) usage(`${flag} needs a value`);
  if (flag === "--only") opts[flag].push(value);
  else opts[flag] = value;
}
const ROWS = opts["--only"], RANDOM = opts["--random"], PACE = Number(opts["--pace"]), URL_BASE = opts["--url"], RECORD = opts["--record"];
if (RANDOM !== null && ROWS.length) usage("--random and --only together");
if (RANDOM === null && !ROWS.length) usage("no --only row and no --random");
if (RANDOM === 0) usage("--random 0 plays nothing");
if (RANDOM === Infinity && RECORD) usage("--record with --random needs a count: one endless video is no use");
if (ROWS.some((r) => !r.startsWith("Monsters/"))) usage("each --only row is Monsters/<race>");
if (!(PACE >= 0)) usage(`--pace ${opts["--pace"]} is not a number of ms`);
const TITLE_MS = 1500; // --random's title, held over the summoned race: time to read six or seven words
const DRIVER = fileURLToPath(new URL("./test-angband-scenarios.mjs", import.meta.url));
const DRIVER_MS = 180_000; // about 7x the slowest monster row run alone, base build included (aether vortex, 24.4 s)
const slug = (row) => row.toLowerCase().replace(/[^a-z0-9]+/g, "-"); // the driver's keep()
const scenario = (row, ext) => fileURLToPath(new URL(`../../../.scenarios/${slug(row)}.${ext}`, import.meta.url));
const VIEWPORT = { width: 1280, height: 800 };
const CHROMIUM_ARGS = ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan"]; // the render gates'
const ctrl = (key) => ({ key, ctrlKey: true });
// saveUpload.ts's and persistFs.ts's words for an import that did not happen.
const REFUSED = /not a save this can load|is an? \w+ save; this is|^Could not |Left your current game alone|save menu failed/;
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** The files the cache is judged against: the driver's relative imports, transitively (the rows file, the play harness, the
 *  src modules, the engine's JS), the engine's wasm and data, and everything under the gamedata the driver parses. Bare
 *  imports (node_modules) and the node version are not covered; a relative import that resolves nowhere is skipped. */
function inputs() {
  const seen = new Set(), walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:import|from)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const p = fileURLToPath(new URL(spec, pathToFileURL(file)));
      const found = [p, `${p}.ts`].find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
      if (found) walk(found);
    }
  };
  walk(DRIVER);
  const engine = fileURLToPath(new URL("../../../public/modules/angband/", import.meta.url));
  const data = fileURLToPath(new URL("../../../external/angband/lib/gamedata/", import.meta.url));
  return [...seen, `${engine}angband.wasm`, `${engine}angband.data`, ...readdirSync(data, { recursive: true }).map((f) => data + f)];
}
const mtime = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs;
let listed = null; // the list, not its mtimes: an input edited mid-run must make the next row cold
let child = null; // the running test, killed on SIGINT/SIGTERM

/** The row's account: the turns' messages from its log, its prelude and per-turn keys, the powers credited per turn, the line
 *  and stop. Reused from .scenarios when its blob, log, prelude, turn keys and account line are all newer than every input;
 *  otherwise the test runs with --save. */
async function testRow(row) {
  const kept = ["vhsave", "turns.json", "prelude.json", "keys.json", "account.txt"].map((e) => scenario(row, e));
  try {
    listed ??= inputs();
  } catch (e) {
    return { error: `could not list the test's inputs: ${e.message}` };
  }
  const newest = Math.max(...listed.map((f) => mtime(f) ?? Infinity));
  if (Math.min(...kept.map((f) => mtime(f) ?? -Infinity)) > newest) {
    let line = "";
    try { line = readFileSync(kept[4], "utf8").trim(); } catch { /* gone since the stat: discarded below */ }
    const acct = account(row, line);
    if (!acct.error) return { ...acct, cached: true };
    console.log(`${row}: cache discarded (${acct.error}), running the test`);
  }
  for (const f of kept) rmSync(f, { force: true }); // never a stale log or account
  const { e, out } = await new Promise((resolve) => {
    child = execFile(process.execPath, [DRIVER, "--only", row, "--save"], { timeout: DRIVER_MS, killSignal: "SIGKILL" },
      (e, out) => { child = null; resolve({ e, out }); });
  });
  if (e) { // killed is the timeout's own kill
    return { error: e.killed ? `the test ran past ${DRIVER_MS / 1000} s` : e.signal ? `the test was killed by ${e.signal}`
      : `the test failed: ${out.split("\n").find((l) => l.startsWith(row)) ?? e.message}` };
  }
  const line = out.split("\n").find((l) => l.startsWith("  observed: "))?.trim();
  if (!line) return { error: "the test printed no observed: line" };
  const acct = account(row, line);
  if (!acct.error) writeFileSync(kept[4], `${line}\n`); // last, so a whole cache is newer than the files it describes
  return acct;
}

// Each Angband keycode with the keydown the client's own mapKey turns into it: printable keys, the named keys mapKey knows (keys.ts
// does not export their table, only their names are here), and Ctrl with @..._ (its KTRL fold).
const KEYS = new Map();
for (const e of [...Array.from({ length: 0x5f }, (_, i) => ({ key: String.fromCharCode(0x20 + i) })),
  ...["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp", "Home", "PageUp", "End", "PageDown", "Insert", "Enter", "Tab", "Delete",
    "Backspace", "Escape"].map((key) => ({ key })),
  ...Array.from({ length: 0x20 }, (_, i) => ctrl(String.fromCharCode(0x40 + i).toLowerCase()))]) {
  const k = mapKey(e);
  if (k && !k.mods && !KEYS.has(k.code)) KEYS.set(k.code, e);
}
const keyFor = (code) => KEYS.get(code) ?? null;

/** Parses the account line and reads the row's turn log beside it; an error says which part is wrong. */
function account(row, line) {
  const m = line.match(/^observed: (.*?); not fired: .*; stop: ([^;]*); resisted: ([^;]*)$/);
  if (!m) return { error: `the test's account line did not parse: ${line}` };
  const powers = new Map();
  for (const [list, how] of [[m[1], ""], [m[3], " (resisted)"]])
    for (const [, p, t] of list.matchAll(/([\w:]+)@(\d+)/g)) powers.set(Number(t), [...powers.get(Number(t)) ?? [], p + how]);
  let turns;
  try {
    turns = JSON.parse(readFileSync(scenario(row, "turns.json"), "utf8"));
  } catch (e) {
    return { error: `no turn log from the test: ${e.message}` };
  }
  if (!Array.isArray(turns) || !turns.every(Array.isArray)) return { error: "the test's turn log is not an array of turns" };
  if (Math.max(0, ...powers.keys()) > turns.length) return { error: `the test credits powers past the ${turns.length} turns its log holds` };
  let pre;
  try {
    pre = JSON.parse(readFileSync(scenario(row, "prelude.json"), "utf8"));
  } catch (e) {
    return { error: `no prelude from the test: ${e.message}` };
  }
  // { keys, lines }: an array is the old format, from before the lines were recorded, so the cache is stale.
  const codes = pre?.keys, preludeLines = pre?.lines;
  if (!Array.isArray(codes) || !codes.every(Number.isInteger) || !Array.isArray(preludeLines) || !preludeLines.every((l) => typeof l === "string"))
    return { error: "the test's prelude is not { keys: [codes], lines: [strings] }" };
  let turnCodes;
  try {
    turnCodes = JSON.parse(readFileSync(scenario(row, "keys.json"), "utf8"));
  } catch (e) {
    return { error: `no turn keys from the test: ${e.message}` };
  }
  if (!Array.isArray(turnCodes) || !turnCodes.every((t) => Array.isArray(t) && t.every(Number.isInteger)))
    return { error: "the test's turn keys are not an array of key-code arrays" };
  if (turnCodes.length !== turns.length) return { error: `the test recorded keys for ${turnCodes.length} turns and lines for ${turns.length}` };
  const bad = [codes, ...turnCodes].flat().find((c) => !keyFor(c));
  if (bad !== undefined) return { error: `recorded key ${bad} has no keyboard form` };
  const prelude = codes.map(keyFor), keys = turnCodes.map((t) => t.map(keyFor));
  // The hero's full name, from the savefile's own description record (save.c wr_description: "<name>, L50 …" or "<name>, dead").
  const hero = new TextDecoder().decode(readFileSync(scenario(row, "vhsave"))).match(/description\0[^]*?([^\0]{1,32}), (?:L\d+ |dead )/)?.[1];
  if (!hero) return { error: "the saved game names no hero" };
  return { line, stop: m[2], powers, turns, prelude, preludeLines, keys, hero };
}

// In the page: wraps the view as main.ts publishes it (always forwarding) to log messages and notices, mirror the TTY's top
// line and see when the engine parks on a key; send() is the test's send() over real keydown events.
const OBSERVE = () => {
  const w = window.__watch = { top: Array(80).fill(" "), messages: [], notices: [], parked: null, onPark: null };
  let view = null;
  Object.defineProperty(window, "__angbandView", { configurable: true, get: () => view, set: (v) => {
    view = v;
    const handle = v.handle.bind(v), nextKey = v.nextKey.bind(v), notice = v.onNotice.bind(v);
    const put = (x, s) => [...s].forEach((ch, i) => { if (x + i < 80) w.top[x + i] = ch; });
    v.handle = (ev) => {
      if (ev.name === "text" && ev.y === 0) put(ev.x, ev.text);
      if (ev.name === "wipe" && ev.y === 0) put(ev.x, " ".repeat(ev.n));
      if (ev.name === "clear") w.top.fill(" ");
      if (ev.name === "message") w.messages.push(ev.text);
      return handle(ev);
    };
    v.onNotice = (text) => { w.notices.push(text); return notice(text); };
    v.nextKey = (wait, cmd) => {
      const r = nextKey(wait, cmd);
      if (r instanceof Promise) { w.parked = { cmd }; w.onPark?.(); }
      return r;
    };
  } });
  const parked = () => new Promise((resolve) => {
    if (w.parked) return resolve(true);
    w.onPark = () => resolve(true);
    setTimeout(resolve, 30_000, false);
  });
  const press = (init) => {
    w.parked = w.onPark = null;
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
  };
  // The queue is the test's recorded keys for a prelude or a turn, so it answers every prompt and nothing else may.
  w.send = async (queue) => {
    const from = w.messages.length, done = (r) => ({ messages: w.messages.slice(from), ...r });
    const stuck = (why) => done({ stuck: queue.length ? `${why}, with ${queue.length} recorded keys left` : why });
    for (let n = 0; n < 1000; n++) {
      if (!await parked()) return stuck("no key wait for 30 s");
      const line = w.top.join("").trim();
      if (line.includes("-more-")) press({ key: "Enter" });
      else if (queue.length) press(queue.shift());
      else if (w.parked.cmd) return done({});
      else return done({ stuck: `the recorded keys ran out at "${line}"` });
    }
    return stuck("1000 keys in one turn");
  };
  w.caption = (text, bad) => {
    let el = document.getElementById("watch-caption");
    if (!el) {
      el = Object.assign(document.createElement("pre"), { id: "watch-caption" });
      el.style.cssText = "position:fixed;bottom:3em;right:1em;z-index:99;margin:0;padding:.6em 1em;font:16px/1.4 monospace;"
        + "background:rgba(0,0,0,.7);border:1px solid #555;pointer-events:none;max-width:44em;white-space:pre-wrap";
      document.body.append(el);
    }
    el.textContent = text;
    el.style.color = bad ? "#ff6060" : "#e0e0e0";
  };
  w.title = (text) => {
    let el = document.getElementById("watch-title");
    if (!el) {
      el = Object.assign(document.createElement("div"), { id: "watch-title" });
      el.style.cssText = "position:fixed;top:30%;left:0;right:0;z-index:99;text-align:center;font:bold 44px/1.3 monospace;"
        + "color:#e0e0e0;text-shadow:0 0 12px #000,0 0 4px #000;pointer-events:none";
      document.body.append(el);
    }
    el.textContent = text;
  };
};

/** Imports the row's blob through F4 and waits for the engine to say it loaded; returns null, or why not. */
async function load(page, row) {
  await page.evaluate(() => { window.__watch.notices.length = 0; });
  picked = { file: scenario(row, "vhsave"), error: null };
  const loaded = page.waitForEvent("load", { timeout: 60_000 }).then(() => true, () => false);
  await page.keyboard.press("F4");
  for (let reloaded = null; reloaded === null;) {
    reloaded = await Promise.race([loaded, sleep(250).then(() => null)]);
    if (reloaded === false) return "the page did not reload within 60 s of F4";
    if (picked.error) return `the file chooser failed: ${picked.error}`;
    const refused = reloaded ? null : await page.evaluate((re) => window.__watch.notices.find((n) => new RegExp(re).test(n)), REFUSED.source)
      .catch(() => null); // the page is mid-reload
    if (refused) return `the import was refused: ${refused}`;
  }
  const said = await page.waitForFunction(() => window.__watch.notices.find((n) => /^(Loaded the save file|Could not load)/.test(n)),
    null, { timeout: 60_000 }).then((h) => h.jsonValue());
  return /^Loaded/.test(said) ? null : `the import failed: ${said}`;
}

const titleOf = (row, acct) => `${acct.hero} versus ${row.slice("Monsters/".length)}`;

const quote = (m) => (m === undefined ? "(no line)" : JSON.stringify(m));
/** The first line where the replay's differ from the test's, said, or null. */
function differ(test, got) {
  const k = [...Array(Math.max(test.length, got.length)).keys()].find((k) => test[k] !== got[k]);
  return k === undefined ? null : `line ${k + 1} is ${quote(test[k])} in the test, ${quote(got[k])} in the replay`;
}

/** Plays the test's prelude and turns, each compared line for line; why is null on a match, compared counts the lines. */
async function watch(page, row, acct) {
  const want = acct.turns, fired = [], title = titleOf(row, acct);
  let turn = 0, latest = "", why = null, where = "the replay could not start";
  const failure = () => why && `${where}: ${why}`;
  const caption = () => page.evaluate(([t, b]) => window.__watch.caption(t, b), [[title, `turn ${turn}/${want.length}   (test: ${acct.stop})`,
    ...fired, latest && `> ${latest}`, failure()].filter(Boolean).join("\n"), Boolean(why)]).catch(() => {}); // a page mid-reload has none
  const send = (keys) => page.evaluate((k) => window.__watch.send(k), keys);
  const thrown = () => pageErrors[0] && `the page threw: ${pageErrors[0]}`;
  await caption(); // this row's, before the import: a refused one stays on the same page
  why = await load(page, row) ?? (pageErrors[0] ? `the page threw during the import: ${pageErrors[0]}` : null);
  // The keys the test gave the engine between the load and its first turn (Enter, Ctrl-W, a reveal), compared like a turn.
  if (!why) {
    where = "replay diverged before turn 1";
    const r = await send(acct.prelude);
    why = thrown() ?? r.stuck ?? differ(acct.preludeLines, r.messages);
    latest = r.messages.at(-1) ?? "";
  }
  await caption();
  if (!why && RANDOM) { // over the summoned race, before its first turn
    await page.evaluate((t) => window.__watch.title(t), title);
    await sleep(TITLE_MS);
    await page.evaluate(() => window.__watch.title(""));
  }
  while (!why && turn < want.length) {
    const t0 = Date.now();
    turn++;
    where = `replay diverged at turn ${turn}`;
    await caption();
    const r = await send(acct.keys[turn - 1]);
    why = thrown() ?? r.stuck ?? differ(want[turn - 1], r.messages);
    if (acct.powers.has(turn)) fired.push(`turn ${turn}: ${acct.powers.get(turn).join(", ")}`), console.log(`  ${fired.at(-1)}`);
    latest = r.messages.at(-1) ?? latest;
    await caption();
    await sleep(PACE - (Date.now() - t0));
  }
  why ??= thrown();
  await caption();
  await sleep(2000);
  return { why: failure(), compared: acct.preludeLines.length + want.flat().length };
}

/** --only's rows, or --random's: the races of monster.txt the sweep runs, shuffled, re-shuffled when spent, never one twice running. */
function* picks() {
  if (RANDOM === null) return yield* ROWS;
  const races = [...readFileSync(new URL("../../../external/angband/lib/gamedata/monster.txt", import.meta.url), "utf8")
    .matchAll(/^name:(.*)$/gm)].map((m) => `Monsters/${m[1]}`).filter((r) => !NOT_EXERCISED[r]);
  let last = null;
  for (let left = RANDOM; ;) {
    let deck; // redrawn, not rotated: a rotation would always deal the last race last
    do deck = races.map((r) => [Math.random(), r]).sort((a, b) => a[0] - b[0]).map(([, r]) => r);
    while (races.length > 1 && deck[0] === last);
    for (const r of deck) {
      if (left-- <= 0) return;
      yield (last = r);
    }
  }
}

const shown = [], matched = [], empty = [];
let browser = null, launching = null, context = null, page = null, finishing = null, stopping = false, opened;
let pageErrors = [], picked = null;
/** Ends the run once, however it ends (done, a throw, a signal): the test child killed, a recording kept, the browser closed,
 *  one line of count. A second caller awaits the same run. */
const finish = (signal, error) => (finishing ??= (async () => {
  stopping = true;
  child?.kill("SIGKILL");
  if (error) console.error(`the run broke: ${error.message.split("\n")[0]}`);
  browser ??= await launching?.catch(() => null); // a signal mid-launch waits for the browser, so it can be closed
  const video = page?.video();
  await context?.close().catch(() => {});
  if (video) {
    const names = RANDOM === null ? shown.map((r) => slug(r.slice("Monsters/".length))).join("_") : "";
    const file = `${RECORD}/${names || `${RANDOM === null ? "watch" : "random"}-${Date.now()}`}.webm`;
    await video.saveAs(file).then(() => console.log(`video: ${file}`), (e) => console.error(`the video was not kept: ${e.message}`));
    await video.delete().catch(() => {});
  }
  await browser?.close().catch(() => {});
  const failed = shown.length - matched.length - empty.length;
  console.log(`${signal ? `${signal}: ` : ""}played ${shown.length}, ${matched.length} matched, ${empty.length} nothing to compare, ${failed} failed`);
  process.exit(failed || error ? 1 : 0);
})());
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (finishing ? process.exit(130) : void finish(signal))); // a second one: at once

await fetch(URL_BASE).catch(() => {
  console.error(`no dev server at ${URL_BASE}: run npm run dev, or pass --url`);
  process.exit(1);
});
const headless = Boolean(RECORD) || !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
if (RECORD) mkdirSync(RECORD, { recursive: true });
let error = null;
try {
  // The signals are ours (finish() above), so Playwright's own handlers cannot close the browser under a running row.
  browser = await (launching = chromium.launch({ headless, args: CHROMIUM_ARGS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }));
  context = await browser.newContext({ viewport: VIEWPORT, ...RECORD && { recordVideo: { dir: RECORD, size: VIEWPORT } } });
  page = await context.newPage();
  opened = Date.now();
  page.on("pageerror", (e) => { console.error(`page error: ${e.message}`); pageErrors.push(e.message); });
  // Registered once, up front: adding the listener turns interception on asynchronously, and a picker opened before then is lost.
  page.on("filechooser", (c) => c.setFiles(picked?.file ?? []).catch((e) => { if (picked) picked.error = e.message.split("\n")[0]; }));
  page.on("dialog", (d) => d.accept().catch(() => {})); // the import's confirm
  await page.addInitScript(OBSERVE);
  await page.goto(`${URL_BASE}?game=angband`);
  console.log(`backend ${await page.waitForFunction(() => window.__watch.parked && window.__angbandView.renderer?.backend, null, { timeout: 60_000 })
    .then((h) => h.jsonValue())}, ${headless ? "headless" : "headed"}, pace ${PACE} ms`);
  for (const row of picks()) {
    const acct = await testRow(row);
    if (stopping) break; // a signal mid-row: the row is not counted
    if (RANDOM !== null && acct.hero) console.log(titleOf(row, acct));
    console.log(`${row}: ${acct.line ?? acct.error}${acct.cached ? " (cached)" : ""}${RECORD ? ` (video at ${((Date.now() - opened) / 1000).toFixed(1)} s)` : ""}`);
    pageErrors = [];
    const { why, compared } = acct.error ? { why: acct.error } : await watch(page, row, acct)
      .catch((e) => ({ why: `the replay broke: ${e.message.split("\n")[0]}` }));
    if (stopping) break;
    const lines = (n, what) => `${n} line${n === 1 ? "" : "s"} ${what}`, n = acct.turns?.length;
    console.log(`  ${why ?? (!compared ? "nothing to compare: the test played no turn"
      : `replay matched the test's ${lines(acct.preludeLines.length, "before turn 1")}${n ? ` and ${lines(acct.turns.flat().length, `over ${n} turns`)}` : "; the test played no turn"}`)}`);
    shown.push(row);
    if (!why) (compared ? matched : empty).push(row);
  }
} catch (e) {
  error = stopping ? null : e; // once stopping, a throw is the teardown's
} finally {
  await finish(null, error);
}
