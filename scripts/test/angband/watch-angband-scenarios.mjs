// Replays monster rows of test-angband-scenarios.mjs in the 3D client at a watchable pace: each row's blob (--save) goes in
// through F4, then the test's own keys, one hero turn per --pace ms, under a caption of the powers the test observed. A turn
// whose engine lines disagree with the test's account is "replay diverged at turn N" and fails the row. Needs a dev server.
//   node scripts/test/angband/watch-angband-scenarios.mjs --only "Monsters/kobold shaman" [--only …] [--pace 100]
//     [--url http://localhost:5173/] [--record <dir>]   (--record: headless, one .webm; else headed if a display exists)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { BLOW_EFFECTS, FLAG_TEMPLATES } from "./angband-scenarios.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const ROWS = args.flatMap((a, i) => (args[i - 1] === "--only" ? [a] : []));
const PACE = Number(opt("--pace", 100)), URL_BASE = opt("--url", "http://localhost:5173/"), RECORD = opt("--record", null);
if (!ROWS.length || ROWS.some((r) => !r.startsWith("Monsters/")) || !(PACE >= 0)) {
  console.error('usage: watch-angband-scenarios.mjs --only "Monsters/<race>" [--only …] [--pace ms] [--url u] [--record dir]');
  process.exit(2);
}
const DRIVER = fileURLToPath(new URL("./test-angband-scenarios.mjs", import.meta.url));
const slug = (row) => row.toLowerCase().replace(/[^a-z]+/g, "-"); // the driver's keep()
const blobOf = (row) => fileURLToPath(new URL(`../../../.scenarios/${slug(row)}.vhsave`, import.meta.url));
const VIEWPORT = { width: 1280, height: 800 };
const CHROMIUM_ARGS = ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan"]; // the render gates'
const ctrl = (key) => ({ key, ctrlKey: true });
const TURN = [ctrl("a"), { key: "a" }, { key: "," }]; // the test's play(): cure-all, then stand still
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

const gamedata = (f) => Object.fromEntries(readFileSync(new URL(`../../../external/angband/lib/gamedata/${f}.txt`, import.meta.url), "utf8")
  .split("\n\n").flatMap((b) => { const n = b.match(/^name:(.*)$/m)?.[1]; return n ? [[n, b]] : []; }));
const SPELLS = gamedata("monster_spell"), RACES = gamedata("monster");
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A power's lines from this race, as the driver words them: a spell's seen and missed lines at the race's spell power, else the table's evidence. */
function patternsOf(race, power) {
  const name = `(?:[Tt]he )?${esc(race)},?(?: \\(offscreen\\))?`, [kind, key] = power.split(":");
  if (key) return ((kind === "blow" ? BLOW_EFFECTS : FLAG_TEMPLATES)[key]?.evidence ?? []).map((re) => new RegExp(re.source.replaceAll("{name}", name)));
  const r = RACES[race], level = Number(r.match(/^spell-power:(\d+)/m)?.[1] ?? r.match(/^depth:(\d+)/m)?.[1] ?? 0);
  const part = SPELLS[power].split(/^power-cutoff:/m).findLast((p, i) => !i || Number.parseInt(p) <= level);
  return ["vis", "miss"].flatMap((v) => {
    const text = r.match(new RegExp(`^message-${v}:${power}:(.*)$`, "m"))?.[1] ?? part.match(new RegExp(`^message-${v}:(.*)$`, "m"))?.[1];
    return text ? [new RegExp(`^${text.split(/\{(\w+)\}/).map((p, i) => (i % 2 ? (p === "name" ? name : ".*?") : esc(p))).join("")}$`)] : [];
  });
}

/** Runs the row with --save; its account: observed [power, turn], not fired, the stop line and the turns it played. */
function testRow(row) {
  let out;
  try {
    out = execFileSync(process.execPath, [DRIVER, "--only", row, "--save"], { encoding: "utf8", stdio: "pipe" });
  } catch (e) {
    return { error: `the test failed: ${e.stdout?.split("\n").find((l) => l.startsWith(row)) ?? e.message}` };
  }
  const m = out.match(/^ {2}observed: (.*?); not fired: (.*?); not exercised: .*; stop: ([^;]*)(?:; resisted: (.*))?$/m);
  if (!m) return { error: "the test printed no observed: line" };
  // A resisted power still printed its own line that turn, a save line after it.
  return { line: m[0].trim(), observed: new Map([...`${m[1]} ${m[4] ?? ""}`.matchAll(/([\w:]+)@(\d+)/g)].map(([, p, t]) => [p, Number(t)])),
    notFired: m[2] === "none" ? [] : m[2].split(", "), stop: m[3], turns: Number(m[3].match(/(?:at turn|budget of) (\d+)/)?.[1] ?? 0) };
}

// In the page: wraps the view as main.ts publishes it (always forwarding) to log messages, notices and level events, mirror
// the TTY's top line and see when the engine parks on a key; send() is the test's send() over real keydown events.
const OBSERVE = () => {
  const w = window.__watch = { top: Array(80).fill(" "), messages: [], notices: [], levels: 0, parked: null, onPark: null };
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
      if (ev.name === "level") w.levels++;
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
  w.send = async (queue) => {
    const from = w.messages.length, levels = w.levels, done = (r) => ({ messages: w.messages.slice(from), left: w.levels !== levels, ...r });
    let died = false;
    for (let n = 0; n < 1000; n++) {
      if (!await parked()) return done({ stuck: "no key wait for 30 s" });
      const line = w.top.join("").trim();
      if (line.includes("-more-")) press({ key: "Enter" });
      else if (queue.length) press(queue.shift());
      else if (w.parked.cmd) return done({ died });
      else if (/^Die\? /.test(line)) { died = true; press({ key: "n" }); } // wizard mode cheats death
      else return done({ stuck: `no answer for "${line}"` });
    }
    return done({ stuck: "1000 keys in one turn" });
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
};

/** Imports the row's blob through F4 and plays the test's turns; returns null, or why the replay diverged. */
async function watch(page, row, acct) {
  const race = row.slice("Monsters/".length), dead = acct.stop.startsWith("would have died"), left = acct.stop.startsWith("left the level");
  page.once("dialog", (d) => d.accept());
  picked = blobOf(row);
  await Promise.all([page.waitForEvent("load"), page.keyboard.press("F4")]);
  await page.waitForFunction(() => window.__watch.notices.some((n) => /^Loaded the save file/.test(n)), null, { timeout: 60_000 });
  const checked = [...acct.observed.keys(), ...acct.notFired].map((p) => [p, patternsOf(race, p)]);
  const send = (keys) => page.evaluate((k) => window.__watch.send(k), keys);
  const fired = [], seen = new Set();
  let turn = 0, latest = "", why = null;
  const caption = () => page.evaluate(([t, b]) => window.__watch.caption(t, b), [[`${race}   turn ${turn}/${acct.turns}   (test: ${acct.stop})`,
    ...fired, latest && `> ${latest}`, why && `replay diverged at turn ${turn}: ${why}`].filter(Boolean).join("\n"), Boolean(why)]);
  // The test's roster() and play(): Enter past the load, and wizard mode back on if any turn is played.
  why = (await send([{ key: "Enter" }])).stuck ?? null;
  if (!why && acct.turns && !(await send([ctrl("w")])).messages.includes("Wizard mode on.")) why = "wizard mode did not come on";
  for (const [p, res] of checked) if (!res.length && acct.observed.has(p)) why ??= `no line to check ${p} by`;
  await caption();
  while (!why && turn < acct.turns) {
    const t0 = Date.now(), end = ++turn === acct.turns;
    await caption();
    const r = await send([...TURN]);
    for (const [p, res] of checked) {
      const hit = seen.has(p) ? null : r.messages.find((m) => res.some((re) => re.test(m)));
      if (hit) seen.add(p), fired.push(`turn ${turn}: ${p}  "${hit}"`), console.log(`  ${fired.at(-1)}`);
      if (hit && acct.observed.get(p) !== turn) why ??= `${p} fired, the test saw it ${acct.observed.has(p) ? `at turn ${acct.observed.get(p)}` : "never"}`;
      if (!seen.has(p) && acct.observed.get(p) === turn) why ??= `no ${p} line, the test saw one`;
    }
    why ??= r.stuck ?? (r.died !== (dead && end) ? `the hero ${r.died ? "would have died" : "did not die"}`
      : !r.died && r.left !== (left && end) ? `the hero ${r.left ? "left" : "did not leave"} the level` : null);
    latest = r.messages.at(-1) ?? latest;
    await caption();
    await sleep(PACE - (Date.now() - t0));
  }
  await caption();
  await sleep(2000);
  return why && `replay diverged at turn ${turn}: ${why}`;
}

await fetch(URL_BASE).catch(() => {
  console.error(`no dev server at ${URL_BASE}: run npm run dev, or pass --url`);
  process.exit(1);
});
const headless = Boolean(RECORD) || !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
if (RECORD) mkdirSync(RECORD, { recursive: true });
const browser = await chromium.launch({ headless, args: CHROMIUM_ARGS });
const context = await browser.newContext({ viewport: VIEWPORT, ...RECORD && { recordVideo: { dir: RECORD, size: VIEWPORT } } });
const page = await context.newPage();
const opened = Date.now();
page.on("pageerror", (e) => console.error(`page error: ${e.message}`));
// Registered once, up front: adding the listener turns interception on asynchronously, and a picker opened before then is lost.
let picked = null;
page.on("filechooser", (c) => c.setFiles(picked));
await page.addInitScript(OBSERVE);
await page.goto(`${URL_BASE}?game=angband`);
console.log(`backend ${await page.waitForFunction(() => window.__watch.parked && window.__angbandView.renderer?.backend, null, { timeout: 60_000 })
  .then((h) => h.jsonValue())}, ${headless ? "headless" : "headed"}, pace ${PACE} ms`);
let failed = 0;
for (const row of ROWS) {
  const acct = testRow(row);
  console.log(`${row}: ${acct.line ?? acct.error}${RECORD ? ` (video at ${((Date.now() - opened) / 1000).toFixed(1)} s)` : ""}`);
  const why = acct.error ?? await watch(page, row, acct).catch((e) => `the replay broke: ${e.message.split("\n")[0]}`);
  console.log(`  ${why ?? `replay matched the test over ${acct.turns} turns`}`);
  if (why) failed++;
}
const video = page.video();
await context.close();
if (video) {
  const file = `${RECORD}/${ROWS.map((r) => slug(r.slice("Monsters/".length))).join("_")}.webm`;
  await video.saveAs(file);
  await video.delete();
  console.log(`video: ${file}`);
}
await browser.close();
process.exit(failed ? 1 : 0);
