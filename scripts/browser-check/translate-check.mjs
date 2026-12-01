// Page translation of the terminal panels, in a Chrome that really translates
// (issue #23): Angband, Larn and Moria, vector view and ?view=debug, and the
// map of NetHack's ?view=debug, which is glyphs only and has to stay as drawn.
//
// Chrome is started with a profile that always translates English into
// VH_TRANSLATE_TO (default pl), so the page text goes to Google's translator.
// That is why this gate is not part of check:gates: it needs google-chrome and
// the network, and exits 3 ("could not run") when the page never translates.
// Needs a dev server (npm run dev -- --port 5199) and a GPU for the vector view.
//
// What fails it, decided before the first run:
//   - a panel's rows collapse, or a run starts left of its column;
//   - text in an untranslatable run (menu letters, numbers, map glyphs) differs
//     from the engine's own grid, or a run inside the map is translatable;
//   - a panel shows no translated run at all (the checks above would be vacuous);
//   - fewer than half of an inventory's translated runs survive closing and
//     reopening it (a rewritten run is translated again).
// Runs pushed right of their column by a longer translation are reported, not
// failed: how far text grows is the translator's, not ours.
import { chromium } from "playwright";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_BASE = process.env.NH_URL ?? "http://localhost:5199/";
const TO = process.env.VH_TRANSLATE_TO ?? "pl";
const BOOT_MS = 90000;
const TRANSLATE_MS = 20000;

// `steps`: each screen in turn gets its key. `keys`: after those, any screen that matches
// gets its key. `play`: the screen that ends the birth. `effect`: keys that put something
// in a side panel that is otherwise empty.
const GAMES = {
  angband: {
    view: "__angbandView", close: "Escape", map: { x: 13, y: 1, w: 67, h: 22 },
    steps: [], keys: [[/select your character traits|a\) Human/, "@"], [/-more-/, "Enter"]],
    overlayKey: "Enter", play: /LEVEL/,
  },
  larn: {
    view: "__larnView", close: " ", map: { x: 0, y: 0, w: 67, h: 17 },
    steps: [], keys: [[/Welcome to the game of Larn/, "Enter"]],
    play: /Spells:/, effect: ["c", "p", "r", "o"], // cast protection
  },
  moria: {
    view: "__moriaView", close: "Escape", map: { x: 13, y: 1, w: 67, h: 22 },
    steps: [
      [/Umoria 5\.7\.15/, "Enter"], [/Choose a race \(\? for Help\):/, "a"], [/Choose a sex \(\? for Help\):/, "m"],
      [/Hit space to re-roll or ESC to accept/, "Escape"], [/Choose a class \(\? for Help\):/, "a"],
      [/Enter your player's name/, "Enter"], [/press any key to continue, or Q to exit/i, " "],
    ],
    keys: [], play: /LEV\s+:/,
  },
};

const fail = [];
const check = (ok, msg) => { console.log(`  ${ok ? "OK  " : "FAIL"} ${msg}`); if (!ok) fail.push(msg); };

/** The engine's own grid and input state, whichever view is up. */
const READ = (name) => {
  const v = window[name];
  const overlay = document.getElementById("overlay");
  return {
    text: (v?.tty ?? v?.grid)?.toText() ?? "",
    waiting: !!v?.keys?.waiter && !v.keys.buffer.length,
    overlay: typeof v?.overlay === "boolean" ? v.overlay : v && "mapShown" in v ? !v.mapShown : !overlay.hidden,
  };
};

const READ_WAITING = (name) => !!window[name]?.keys?.waiter && !window[name].keys.buffer.length;

/** One panel, measured. `src` is the grid text the panel was cut from, or null. */
const PANEL = ([sel, src, map]) => {
  const el = document.querySelector(sel);
  if (!el || el.hidden) return null;
  const rows = [...el.querySelectorAll(":scope > .trow")];
  const out = { rows: rows.length, runs: 0, translated: 0, displaced: 0, left: 0, altered: [], inMap: 0, letters: 0, order: true };
  const probe = el.appendChild(document.createElement("span"));
  probe.style.cssText = "position:absolute;visibility:hidden;width:100ch";
  const ch = probe.getBoundingClientRect().width / 100;
  probe.remove();
  let top = -Infinity;
  rows.forEach((row, y) => {
    const box = row.getBoundingClientRect();
    if (box.top <= top) out.order = false;
    top = box.top;
    let col = 0;
    for (const run of row.querySelectorAll(":scope > div")) {
      const fixed = run.getAttribute("translate") === "no";
      const text = run.textContent;
      out.runs++;
      if (run.querySelector("font")) fixed ? out.altered.push(text) : out.translated++;
      if (fixed && src && src[y].substr(col, text.length) !== text) out.altered.push(text);
      if (fixed && /^\w\)$/.test(text)) out.letters++;
      if (!fixed && map && y >= map.y && y < map.y + map.h && col >= map.x && col < map.x + map.w) out.inMap++;
      const at = run.getBoundingClientRect().left - box.left - col * ch;
      if (at < -1) out.left++;
      if (at > 1) out.displaced++;
      col += parseInt(run.style.minWidth.slice(4), 10);
    }
  });
  return out;
};

/** Waits until the count of translated runs has stopped growing. */
async function settle(page) {
  let last = -1;
  const deadline = Date.now() + TRANSLATE_MS;
  for (;;) {
    await page.waitForTimeout(700);
    const n = await page.evaluate(() => document.querySelectorAll(".trow font").length);
    if ((n === last && n > 0) || Date.now() > deadline) return;
    last = n;
  }
}

async function panel(page, label, sel, { src = null, map = null, letters = false, wrap = false } = {}) {
  await settle(page);
  const p = await page.evaluate(PANEL, [sel, src, map]);
  if (!p) { check(false, `${label}: on screen`); return; }
  check(p.order && (!src || p.rows === src.length), `${label}: ${p.rows} rows, in order`);
  // a status row may wrap, and a wrapped run starts at the left edge again
  if (!wrap) check(p.left === 0, `${label}: no run left of its column (${p.displaced} of ${p.runs} pushed right)`);
  check(p.altered.length === 0, `${label}: untranslatable runs as the engine drew them ${JSON.stringify(p.altered.slice(0, 5))}`);
  check(p.translated > 0, `${label}: ${p.translated} runs translated`);
  if (map) check(p.inMap === 0, `${label}: no translatable run inside the map`);
  if (letters) check(p.letters > 0, `${label}: ${p.letters} menu letters kept`);
}

const source = async (page, game) => (await page.evaluate(READ, game.view)).text.split("\n");

/** Answers the birth screens from the engine's grid until the game is in play. */
async function play(page, game, label) {
  const deadline = Date.now() + BOOT_MS;
  const steps = [...game.steps];
  for (;;) {
    const s = await page.evaluate(READ, game.view);
    if (Date.now() > deadline) throw new Error(`${label}: stuck at ${JSON.stringify(s.text.trim().slice(0, 200))}`);
    if (!s.overlay && game.play.test(s.text)) return;
    const key = steps.length
      ? steps[0][0].test(s.text) ? steps[0][1] : null
      : game.keys.find(([screen]) => screen.test(s.text))?.[1] ?? (s.overlay ? game.overlayKey : null);
    if (key && s.waiting) {
      await page.keyboard.press(key);
      steps.shift();
    }
    await page.waitForTimeout(150);
  }
}

/** Sends one key once the engine is waiting for it. */
async function press(page, game, key) {
  await page.waitForFunction(READ_WAITING, game.view, { timeout: BOOT_MS });
  await page.keyboard.press(key);
}

const shown = (page, sel, want) => page.waitForFunction(
  ([s, w]) => !document.querySelector(s).hidden === w, [sel, want], { timeout: BOOT_MS });

await fetch(URL_BASE).catch(() => {
  console.error(`FAIL: no dev server at ${URL_BASE} — run: npm run dev -- --port 5199`);
  process.exit(1);
});

const profile = mkdtempSync(join(tmpdir(), "vh-translate-"));
mkdirSync(join(profile, "Default"));
writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({
  translate: { enabled: true }, translate_allowlists: { en: TO }, translate_recent_target: TO,
  translate_blocked_languages: [TO], intl: { accept_languages: TO, selected_languages: TO },
}));
const done = async (code) => { await context?.close(); rmSync(profile, { recursive: true, force: true }); process.exit(code); };
const context = await chromium.launchPersistentContext(profile, {
  channel: "chrome", headless: true, viewport: { width: 1280, height: 800 },
  // Playwright switches translation and background fetches off; the last --disable-features wins.
  ignoreDefaultArgs: ["--disable-component-update", "--disable-background-networking"],
  env: { ...process.env, LANGUAGE: TO },
  args: [`--lang=${TO}`, "--disable-features=DialMediaRouteProvider",
    "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan"],
}).catch((error) => { console.error(`could not run: ${error.message.split("\n")[0]}`); });
if (!context) await done(3);
const page = context.pages()[0] ?? await context.newPage();
const cdp = await context.newCDPSession(page);

try {
  for (const [name, game] of Object.entries(GAMES)) {
    console.log(`${name}: vector view, English to ${TO}`);
    await page.goto(`${URL_BASE}?game=${name}`);
    await page.waitForFunction((v) => !!window[v]?.renderer, game.view, { timeout: BOOT_MS });
    await shown(page, "#overlay", true);
    const translated = await page.waitForFunction(
      () => /translated-/.test(document.documentElement.className), null, { timeout: TRANSLATE_MS }).catch(() => null);
    if (!translated) {
      console.error("could not run: Chrome did not translate the page (google-chrome and the network are needed)");
      await done(3);
    }
    await panel(page, "first screen", "#overlay", { src: await source(page, game) });
    await play(page, game, name);
    // Larn's spell fails about one game in three and a new character has one: a
    // game it failed in is deleted and another started.
    for (let games = 1; game.effect; games++) {
      for (const key of game.effect) await press(page, game, key);
      await page.waitForFunction(READ_WAITING, game.view, { timeout: BOOT_MS });
      if (games === 6 || await page.evaluate((id) => !document.getElementById(id).hidden, `${name}-sidebar`)) break;
      await page.goto("about:blank");
      await cdp.send("Storage.clearDataForOrigin", { origin: new URL(URL_BASE).origin, storageTypes: "all" });
      await page.goto(`${URL_BASE}?game=${name}`);
      await page.waitForFunction((v) => !!window[v]?.renderer, game.view, { timeout: BOOT_MS });
      await play(page, game, name);
    }
    await panel(page, "side panel", `#${name}-sidebar`);
    await panel(page, "status", "#status", { wrap: true });

    await press(page, game, "i");
    await shown(page, "#overlay", true);
    await panel(page, "inventory", "#overlay", { src: await source(page, game), letters: true });
    await page.evaluate(() => {
      window.__vhRuns = [...document.querySelectorAll("#overlay .trow > div")]
        .map((run) => [run, run.querySelector("font")]).filter(([, font]) => font);
    });
    await press(page, game, game.close);
    await shown(page, "#overlay", false);
    await press(page, game, "i");
    await shown(page, "#overlay", true);
    await page.waitForTimeout(1500);
    const [kept, of] = await page.evaluate(() =>
      [window.__vhRuns.filter(([run, font]) => run.isConnected && run.contains(font)).length, window.__vhRuns.length]);
    check(of > 0 && kept * 2 >= of, `inventory reopened: ${kept} of ${of} translated runs not written again`);
    await page.keyboard.press(game.close);

    console.log(`${name}: text view`);
    await page.goto(`${URL_BASE}?game=${name}&view=debug`);
    await page.waitForFunction((v) => !!window[v]?.grid, game.view, { timeout: BOOT_MS });
    await play(page, game, `${name} text view`);
    await panel(page, "#map", "#map", { src: await source(page, game), map: game.map });
  }

  console.log("nethack: text view");
  await page.goto(`${URL_BASE}?game=nethack&view=debug`);
  // A lawful human Valkyrie, no tutorial: each key once the screen has moved on from the last.
  const screen = () => {
    const [overlay, prompt, messages] = ["overlay", "prompt", "messages"].map((id) => document.getElementById(id));
    return [overlay.hidden, prompt.hidden, overlay.querySelectorAll(".macc").length, messages.childElementCount].join();
  };
  let last = "true,true,0,0";
  for (const key of ["n", "v", "h", "l", "y", "Enter", "n"]) {
    for (const until = Date.now() + BOOT_MS; await page.evaluate(screen) === last && Date.now() < until;)
      await page.waitForTimeout(100);
    await page.waitForTimeout(300);
    last = await page.evaluate(screen);
    await page.keyboard.press(key);
  }
  await page.waitForFunction(() => document.getElementById("map").textContent.includes("@"), null, { timeout: BOOT_MS });
  await page.waitForFunction(() => document.querySelector("#messages font, #status font"), null, { timeout: TRANSLATE_MS })
    .catch(() => {});
  const nh = await page.evaluate(() => ({
    map: document.querySelectorAll("#map font").length,
    around: document.querySelectorAll("#messages font, #status font").length,
  }));
  check(nh.around > 0 && nh.map === 0, `#map: glyphs as drawn, with ${nh.around} translated runs around it`);
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  await done(1);
}
console.log(fail.length ? `\n${fail.length} failed` : "\nall translation checks passed");
await done(fail.length ? 1 : 0);
