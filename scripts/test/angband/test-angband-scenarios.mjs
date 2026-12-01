// Angband item scenarios (rows in angband-scenarios.mjs), each replayed from its persisted save: at every command wait the
// view must match the TTY, every TTY bolt must arrive as an effect (a beam trail is named), and the use must take effect as
// the row expects. --only "<kind>" runs one row; --save writes .scenarios/<slug>.vhsave for F4 (and, for a monster row,
// <slug>.prelude.json, the keys and lines before play, and <slug>.turns.json and .keys.json, each played turn's lines and
// keys), in a sweep too, and a monster sweep's verdicts as .scenarios/monsters.json; --sweep runs every menu kind.
// --sweep monsters (or --only "Monsters/<name>") summons each monster.txt race beside the hero: Look must name it (a
// camouflaged one must change a cell instead), and still does after a reload from its blob; then the hero stands still while
// it acts, and each of its powers is observed, resisted, not fired or not exercised (the totals count a failed row's as not reached).
// --watch <ms> redraws the TTY, its status row joined to ours, at each command wait whose text changed, then pauses, so a
// person can follow the rows of a single run (--only, or the hand rows); refused with --sweep (rows play in child processes).
import "fake-indexeddb/auto";
import { fork } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CTRL_X, KC_ENTER, bootAngband, fail } from "./angband-play.mjs";
import { BASE, BLOW_EFFECTS, FLAG_TEMPLATES, HIDDEN, MONSTER_PREP, NOT_EXERCISED, ON_FLOOR, ROWS, SPELL_TEMPLATES, STRUCTURAL,
  TEMPLATES, TURNS, UNPROVED_FLAGS, USE } from "./angband-scenarios.mjs";
import { AngbandClassifier } from "../../../src/modules/angband/classifier.ts";
import { GRID, GRID_FLAG, GRID_STRIDE } from "../../../src/modules/angband/mapRecords.ts";
import { KC_ESCAPE } from "../../../src/modules/angband/protocol.ts";
import { COLS, ROWS as TTY_ROWS } from "../../../src/modules/angband/grid.ts";
import { terrainOf } from "../../../src/backplane/cell.ts";
import { VOLUMES } from "../../../src/backplane/volumes.ts";
import { stashPendingImport } from "../../../src/backplane/pendingImport.ts";

// Angband seeds its RNG from the clock; the savefile then carries it.
Date.now = () => 1_700_000_000_000;

const CTRL_A = 1, CTRL_W = 23;
// The TTY map (ui-term.h SCREEN_WID/SCREEN_ROWS): no last column, no status row.
const COL_MAP = 13, MAP_RIGHT = COLS - 2, ROW_MAP = 1, MAP_BOTTOM = TTY_ROWS - 2;
const BOLT = "*|/-\\"; // bolt_pict_wasm's text glyphs
const gamedata = (f) => readFileSync(new URL(`../../../external/angband/lib/gamedata/${f}.txt`, import.meta.url), "utf8");
// What a hallucination phantom can draw: any race's or kind's glyph (ui-map.c hallucinatory_*).
const PHANTOM = new Set(["monster_base", "monster", "object", "object_base"].flatMap((f) =>
  [...gamedata(f).matchAll(/^(?:glyph|graphics):(.)/gm)].map((m) => m[1])));
// Each object.txt kind's first effect, under its menu tval (object_base name, "~" plural).
const TVAL = Object.fromEntries([...gamedata("object_base").matchAll(/^name:([^:\n]+):(.+)$/gm)]
  .map(([, type, name]) => [type, name.replace("~", "s")]));
const OBJECTS = gamedata("object").split("\n\n").flatMap((b) => {
  const name = b.match(/^name:(.*)$/m)?.[1], type = b.match(/^type:(.*)$/m)?.[1];
  return name && type ? [{ tval: TVAL[type], name: name.replace("& ", "").replaceAll("~", ""), effect: b.match(/^effect:(.*)$/m)?.[1] }] : [];
});
/** A menu kind's first object.txt effect ("TYPE:PARAM:..."), or undefined. */
function effectOf(kind) {
  const [tval, label] = kind.split("/");
  const same = OBJECTS.filter((o) => o.tval === tval);
  const exact = same.filter((o) => o.name === label);
  const hits = exact.length ? exact : same.filter((o) => o.name.startsWith(label));
  return hits.length === 1 ? hits[0].effect : undefined;
}
const flagsOf = (b, key = "flags") => [...b.matchAll(new RegExp(`^${key}:(.*)$`, "gm"))].flatMap((m) => m[1].split("|").map((f) => f.trim()));
const BASES = Object.fromEntries(gamedata("monster_base").split("\n\n").flatMap((b) => {
  const name = b.match(/^name:(.*)$/m)?.[1];
  return name ? [[name, { flags: flagsOf(b), glyph: b.match(/^glyph:(.*)$/m)?.[1] }]] : [];
}));
// monster.txt records in file order, so the index is the ridx; base flags merged (UNAWARE is one), flags-off taken out
// (mon-init.c). mimics: the glyph of the object a race with mimic: lines hides under, the same as its own in the data.
// power: spell power, the depth unless spell-power: says; alt: "SPELL:vis|invis|miss" overrides, "" for silence.
const RACES = gamedata("monster").split("\n\n").flatMap((b) => {
  const name = b.match(/^name:(.*)$/m)?.[1], base = BASES[b.match(/^base:(.*)$/m)?.[1]], off = flagsOf(b, "flags-off");
  const depth = Number(b.match(/^depth:(\d+)/m)?.[1] ?? 0);
  return name ? [{ name, depth, power: Number(b.match(/^spell-power:(\d+)/m)?.[1] ?? depth),
    plural: b.match(/^plural:(.*)$/m)?.[1] ?? `${name}${name.endsWith("s") ? "es" : "s"}`, // mon-desc.c plural_aux
    mimics: /^mimic:/m.test(b) ? b.match(/^glyph:(.*)$/m)?.[1] ?? base?.glyph : null,
    flags: new Set([...flagsOf(b), ...base?.flags ?? []].filter((f) => !off.includes(f))),
    spells: [...new Set(flagsOf(b, "spells").filter(Boolean))],
    blows: [...b.matchAll(/^blow:([^:\n]*):?([^:\n]*)/gm)].map(([, method, effect]) => ({ method, effect: effect || "NONE" })),
    alt: Object.fromEntries([...b.matchAll(/^message-(vis|invis|miss):([^:\n]+):?(.*)$/gm)].map(([, v, spell, text]) => [`${spell}:${v}`, text])),
  }] : [];
});
// monster_spell.txt: each spell's message levels (power-cutoff: opens the next) and its first effect.
const SPELLS = Object.fromEntries(gamedata("monster_spell").split("\n\n").flatMap((b) => {
  const name = b.match(/^name:(.*)$/m)?.[1], levels = [{ power: 0 }];
  for (const [, key, v] of b.matchAll(/^(power-cutoff|message-vis|message-invis|message-miss):(.*)$/gm))
    if (key === "power-cutoff") levels.push({ power: Number(v) });
    else levels.at(-1)[key.slice(8)] = v;
  return name ? [[name, { levels, effect: b.match(/^effect:(.*)$/m)?.[1] }]] : [];
}));
// blow_methods.txt: each method's act lines, one picked at random per blow.
const ACTS = Object.fromEntries(gamedata("blow_methods").split("\n\n").flatMap((b) => {
  const name = b.match(/^name:(.*)$/m)?.[1];
  return name ? [[name, [...b.matchAll(/^act:(.*)$/gm)].map((m) => m[1])]] : [];
}));
const MONSTERS = "Monsters/";
const ROSTER = RACES.map((r) => MONSTERS + r.name);
/** The HIDDEN key that keeps Look from naming the race beside the hero, or null. */
const hiddenBy = (r) => (r.flags.has("UNAWARE") ? "UNAWARE" : null);
/** Look's name for the race (mon-desc.c monster_desc, MDESC_IND_VIS): a unique bare, others with "a" or "an". */
const lookName = (r) => (r.flags.has("UNIQUE") ? r.name : `${/^[aeiou]/i.test(r.name) ? "an" : "a"} ${r.name}`);
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A message template as the engine fills it for race r (mon-spell.c spell_message, mon-blows.c), as a pattern or (rx false) a
 * sample. {name}: "the <name>" or a unique's bare name, capitalised leading, "," after a NAME_COMMA name unless punctuation
 * follows (always under std, MDESC_STANDARD), maybe " (offscreen)"; unseen, "something" or "someone".
 */
function fill(r, text, { seen = true, rx = true, std = false } = {}) {
  const parts = text.split(/\{(\w+)\}/), sex = r.flags.has("MALE") ? 1 : r.flags.has("FEMALE") ? 2 : 0;
  const lit = (t) => (rx ? esc(t) : t);
  return parts.map((p, i) => {
    if (i % 2 === 0) return lit(p);
    const cap = (t) => (i === 1 && !parts[0] ? t[0].toUpperCase() + t.slice(1) : t);
    if (p === "name" && !seen) return lit(cap(sex ? "someone" : "something"));
    if (p === "name") {
      const comma = r.flags.has("NAME_COMMA") && (std || !".!?;:,'".includes(parts[i + 1]?.[0] ?? "")) ? "," : "";
      return lit(cap(`${r.flags.has("UNIQUE") ? "" : "the "}${r.name}${comma}`)) + (rx ? "(?: \\(offscreen\\))?" : "");
    }
    if (p === "pronoun") return seen ? ["its", "his", "her"][sex] : "its";
    if (p === "type") return rx ? ".+?" : "fire";
    if (p === "oftype") return rx ? "(?: of .+?)?" : " of fire";
    return { target: "you", oftarget: "your", has: "have" }[p] ?? "";
  }).join("");
}
/** The race's texts for a spell at the level its spell power reaches (mon-spell.c:109-112); a race override wins. */
function textsOf(r, spell) {
  const level = (SPELLS[spell] ?? fail(`${r.name}: no spell ${spell} in monster_spell.txt`)).levels.findLast((l) => l.power <= r.power);
  return Object.fromEntries(["vis", "miss", "invis"].map((v) => [v, r.alt[`${spell}:${v}`] ?? level[v]]));
}
const samples = (r, t) => [t.vis && fill(r, t.vis, { rx: false }), t.miss && fill(r, t.miss, { rx: false }),
  t.invis && fill(r, t.invis, { seen: false, rx: false })].filter(Boolean);
// An unseen caster's line names nobody, so any race's power that prints it could have: it credits only if no other does.
const UNSEEN = Object.groupBy(RACES.flatMap((r) => r.spells.flatMap((s) => {
  const t = textsOf(r, s).invis;
  return t ? [fill(r, t, { seen: false, rx: false })] : [];
})), (x) => x);
// "{name}" in an evidence pattern: the race as a line names it, leading or not, then an optional "," and " (offscreen)".
const named = (r) => (re) => new RegExp(re.source.replaceAll("{name}", `${r.flags.has("UNIQUE") ? "" : "[Tt]he "}${esc(r.name)},?(?: \\(offscreen\\))?`));
/** The SPELL_TEMPLATES key a spell's first effect looks up, "TYPE:PARAM" then "TYPE", or undefined. */
const spellKey = (spell) => {
  const e = SPELLS[spell].effect.split(":");
  return [e.slice(0, 2).join(":"), e[0]].find((k) => SPELL_TEMPLATES[k]);
};
/** Every power of the race (each spell, each blow effect but HURT and NONE, each templated flag), its anchored patterns, or why none. */
// A shape-changed monster's later lines carry the shape's name, so they credit no power of the race (mon-util.c).
function powersOf(r) {
  const spells = r.spells.map((name) => {
    const t = textsOf(r, name);
    const patterns = [t.vis && fill(r, t.vis), t.miss && fill(r, t.miss),
      t.invis && UNSEEN[fill(r, t.invis, { seen: false, rx: false })].length === 1 && fill(r, t.invis, { seen: false })]
      .filter(Boolean).map((x) => new RegExp(`^${x}$`));
    return { name, kind: "spell", texts: t, patterns, miss: t.miss && new RegExp(`^${fill(r, t.miss)}$`), template: SPELL_TEMPLATES[spellKey(name)],
      reason: STRUCTURAL[name] ?? (patterns.length ? null : "no line of its own: silent, or only a nameless one others print") };
  });
  const blows = [...new Set(r.blows.map((b) => b.effect))].filter((e) => e !== "HURT" && e !== "NONE").map((e) => ({
    name: `blow:${e}`, kind: "blow", effect: e, template: BLOW_EFFECTS[e], patterns: (BLOW_EFFECTS[e]?.evidence ?? []).map(named(r)),
    saves: (BLOW_EFFECTS[e]?.saved ?? []).map(named(r)), leads: BLOW_EFFECTS[e]?.leads, reason: BLOW_EFFECTS[e] ? null : "no evidence pattern yet" }));
  const flags = [...r.flags].filter((f) => FLAG_TEMPLATES[f]).map((f) => ({
    name: `flag:${f}`, kind: "flag", template: FLAG_TEMPLATES[f], patterns: (FLAG_TEMPLATES[f].evidence ?? []).map(named(r)),
    watch: FLAG_TEMPLATES[f].watch, reason: null }));
  const unproved = [...r.flags].filter((f) => UNPROVED_FLAGS[f]).map((f) => ({ name: `flag:${f}`, kind: "flag", patterns: [], reason: UNPROVED_FLAGS[f] }));
  return [...spells, ...blows, ...flags, ...unproved];
}
/** The race's blow lines (mon-blows.c display_blow_message_vs_player), each with the effects of the blows that print it. */
const blowLines = (r) => Object.entries(Object.groupBy(r.blows, (b) => b.method)).flatMap(([method, bs]) => ACTS[method].map((act) => ({
  re: new RegExp(`^${fill(r, `{name} ${act}${/['!]$/.test(act) ? "" : "."}`, { std: true })}(?: \\(\\d+\\))?$`),
  effects: new Set(bs.map((b) => b.effect)) })));
const loose = (t) => t.split(/\{(\w+)\}/).map((p, i) => (i % 2 ? (p === "oftype" ? "(?: of .+?)?" : ".+?") : esc(p))).join("");
// Ends a blow's claim on the effect lines after it: any monster's spell line, blow line, or a blow's "misses you." or
// "is repelled." (mon-attack.c make_attack_normal), whoever's.
const ACTION = new RegExp(`^(?:${[...Object.values(SPELLS).flatMap((s) => s.levels.flatMap((l) => [l.vis, l.miss, l.invis])),
  ...RACES.flatMap((r) => Object.values(r.alt))].filter(Boolean).map(loose)
  .concat(Object.values(ACTS).flat().map((a) => `.+ ${loose(a)}[.]?(?: \\(\\d+\\))?`), ".+ misses you\\.", ".+ is repelled\\.").join("|")})$`);
/** The proof template for a used (not worn) kind's effect, and its key. */
function templateOf(kind) {
  const e = effectOf(kind)?.split(":");
  if (!e || USE[kind.split("/")[0]] === "w") return null;
  const key = [e.slice(0, 2).join(":"), e[0]].find((k) => TEMPLATES[k]);
  return key ? { key, ...TEMPLATES[key] } : null;
}
// 66x22 map cells, each a phantom at two 1-in-128 rolls (cave-map.c): 23 expected, 52 is 6 sd above.
const PHANTOM_CAP = 52;
// Refused uses (cmd-obj.c, player-util.c, cmd-cave.c, player-attack.c); FAILED is a device roll a retry may pass (check_devices).
const REFUSED = /has no charges|is still charging|^You have no \w+ to |^You have nothing (you can )?to |^You cannot |^You can't |^You see nothing there|^You are too confused|no light to read/;
const FAILED = /^You failed to .* properly\.$/;
const DIR = { "-1,1": "1", "0,1": "2", "1,1": "3", "-1,0": "4", "1,0": "6", "-1,-1": "7", "0,-1": "8", "1,-1": "9" };
const classifier = new AngbandClassifier();
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] ?? fail("--only needs a kind") : null;
const watch = args.includes("--watch") ? Number(args[args.indexOf("--watch") + 1]) : null;
if (watch !== null && !(watch >= 0)) fail("--watch needs a pause in ms");
if (watch !== null && args.includes("--sweep")) fail("--watch follows a single run: a sweep's rows play in child processes");
let clock = ""; // the watched status line: the row, and the turn while it plays
const at = (x, y) => y * 256 + x;
const MAX_RANGE = 256; // near() radius that takes in the whole level
// Left in the volume after each export: a boot that really loaded its blob has none.
const CANARY = `${VOLUMES.angband.mountpoint}/save/canary`;
let live = null; // the newest session, closed when its row fails

async function boot(blob) {
  if (blob) await stashPendingImport(VOLUMES.angband.id, blob);
  const s = live = { mirror: new Map(), hero: null, level: null, overlay: true, messages: [], effects: [],
    frames: null, quit: null, dead: false, wait: null, wake: null, parityChecks: 0, flushes: 0 };
  const wake = () => s.wake?.();
  s.engine = await bootAngband({
    onEvent: (ev) => {
      if (ev.name === "level") { s.level = ev; s.hero = null; s.mirror.clear(); }
      if (ev.name === "message") { s.messages.push(ev.text); if (/^You die\./.test(ev.text)) s.dead = true; }
      if (ev.name === "overlay") s.overlay = ev.active;
      if (ev.name === "flush" && s.frames && !s.overlay) try { // a throw here would end the process, not the row: send() rethrows it
        // A glyph the records explain a frame later was a record lag, not a bolt.
        const last = s.frames.at(-1);
        if (last) last.tty = last.tty.filter((b) => s.mirror.get(at(b.x, b.y))?.cell.ch !== b.ch);
        s.frames.push({ tty: ttyBolts(s), fx: s.effects.slice(s.fxSeen), halluc: hallucinating(s) });
        s.fxSeen = s.effects.length;
      } catch (e) { s.thrown ??= e; }
      if (ev.name === "flush") s.flushes++;
      if (ev.name !== "map") return;
      const cells = classifier.classify(ev.records);
      cells.forEach(({ x, y, cell }, i) => {
        const old = s.mirror.get(at(x, y)), was = old && old.cell.ch !== cell.ch ? { ch: old.cell.ch, rgb: old.cell.rgb, flush: s.flushes } : old?.was;
        s.mirror.set(at(x, y), { x, y, cell, flags: ev.records[i * GRID_STRIDE + GRID.FLAGS], was });
        if (cell.hero) s.hero = { x, y };
      });
    },
    bridge: {
      effect: (x, y, cp, _color, rgb, beam) => s.effects.push({ x, y, ch: String.fromCodePoint(cp), rgb, beam: !!beam }),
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

/** Types `keys`, answering -more- and unqueued prompts, to the next command wait; map parity is checked at each. */
async function send(s, keys, answer = () => null, limit = 50) {
  const queue = keys.flatMap((k) => (typeof k === "number" ? [k] : [...k]));
  for (let n = queue.length + limit; ; n--) {
    await idle(s);
    if (s.thrown) throw s.thrown;
    if (s.dead) fail(`the hero died: ${s.messages.slice(-3).join(" | ")}`); // no row plays the death screens
    if (s.quit) {
      if (!s.quit.wasNull && s.quit.msg !== "user choice") fail(`the engine died: ${s.quit.msg}`);
      return;
    }
    if (s.wait.cmd && !s.overlay) { // mid-command (-more-) frames may lag by a cell
      s.parityChecks++;
      const bad = parity(s);
      if (bad.length) fail(`map parity at "${top(s)}": ${bad.length} cells, ${bad.slice(0, 5).join("; ")}`);
      const screen = watch !== null && s.engine.grid.toText();
      if (screen && screen !== s.shown) { // 24 lines, the message line on top: the engine's status row shares our status line
        const rows = (s.shown = screen).split("\n");
        process.stdout.write(`\x1b[H\x1b[2J${rows.slice(0, -1).join("\n")}\n${`${clock} | ${rows.at(-1).trim()}`.slice(0, COLS)}`);
        await new Promise((r) => setTimeout(r, watch));
      }
    }
    const line = top(s), more = line.includes("-more-");
    let key;
    if (more) key = KC_ENTER;
    else if (queue.length) key = queue.shift();
    else if (s.wait.cmd) return;
    else key = answer(line, s) ?? fail(`no answer for the prompt "${line}":\n${s.engine.grid.toText()}`);
    if (n <= 0) fail(`still at "${line}" after ${limit} keys`);
    const { resolve } = s.wait, code = typeof key === "number" ? key : key.codePointAt(0);
    s.wait = null;
    if (s.log && !more) s.log.push(code); // the keys a replay must send; it answers -more- itself
    resolve({ code, mods: 0 });
  }
}

const menu = (s) => [...s.engine.grid.toText().matchAll(/([a-zA-Z])\) (.+?)(?=\s{2,}|\s*$|[a-zA-Z]\) )/gm)]
  .map(([, key, text]) => ({ key, text: text.trim() })).filter((i) => !/^All /.test(i.text)); // "All <tval>" is not a kind
// Item lines on screen, [, letter, text]: a tag follows whitespace ("turns) " is not one).
const letters = (s) => [...s.engine.grid.toText().matchAll(/\s([a-z0-9])\) (.+)/g)];

/** The menu letter labelled `label`, or the one label it prefixes either way (two-column menus truncate). */
function pick(s, label) {
  const items = menu(s);
  const exact = items.filter((i) => i.text === label);
  const hits = exact.length ? exact : items.filter((i) => i.text.startsWith(label) || label.startsWith(i.text));
  if (hits.length !== 1) fail(`menu label "${label}" matched ${hits.map((h) => h.text).join(", ") || "nothing"}`);
  return hits[0].key;
}

/** The TTY map's world origin, from its one '@'; `lax` keeps the last one while a blast covers it. */
function panel(s, lax) {
  const g = s.engine.grid.cells, hero = heroOf(s), found = [];
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) if (g[y][x].ch === "@") found.push({ x: x - hero.x, y: y - hero.y });
  // Hero on the origin's cell: no scroll; mid-command, skip a stale "@" and take a lone other one as a scroll.
  const last = s.panel?.level === s.level ? s.panel : null;
  const kept = last?.from === at(hero.x, hero.y);
  if (kept && (lax || hallucinating(s))) return last;
  const is = (x, y) => (o) => o.x === x && o.y === y;
  let one = found.length === 1 ? found[0] : null;
  if (lax && last) {
    const stale = is(last.x + last.from % 256 - hero.x, last.y + (last.from >> 8) - hero.y), live = found.filter((o) => !stale(o));
    one = found.find(is(last.x, last.y)) ?? (live.length === 1 && !hallucinating(s) ? live[0] : null);
    if (!one) return last; // not re-derived, so its cell stays
  }
  if (found.length > 1 && !one) fail(`two @ on the TTY map:\n${s.engine.grid.toText()}`);
  if (one) return (s.panel = { x: one.x, y: one.y, from: at(hero.x, hero.y), level: s.level });
  return (lax && s.panel) || fail(`no @ on the TTY map:\n${s.engine.grid.toText()}`);
}

const status = (s) => s.engine.grid.cells[TTY_ROWS - 1].map((c) => c.ch).join("");
const hallucinating = (s) => status(s).includes("Halluc");
/** A TTY phantom: a race or kind glyph where the view shows terrain, or (onHero) the hero, whose grid cave-map.c can give one. */
const phantom = (t, v, onHero) => PHANTOM.has(t.ch) && v && (onHero && v.hero || v.category !== "being" && v.category !== "item");

/** TTY map cells the view draws differently (a blank has no colour); phantoms roll apart: the tap's are skipped, the TTY's capped while hallucinating. */
function parity(s) {
  const g = s.engine.grid.cells, o = panel(s), bad = [], halluc = hallucinating(s);
  let phantoms = 0;
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) {
      const wx = x - o.x, wy = y - o.y;
      if (wx < 0 || wy < 0 || wx >= s.level.width || wy >= s.level.height) continue;
      const t = g[y][x], m = s.mirror.get(at(wx, wy)), v = m?.cell;
      if (m?.flags & GRID_FLAG.HALLUCINATE) continue;
      if (v && v.ch === t.ch && (t.ch === " " || v.rgb === t.rgb)) continue;
      if (halluc && phantom(t, v, true) && ++phantoms <= PHANTOM_CAP) continue;
      bad.push(`(${wx},${wy}) TTY "${t.ch}" #${t.rgb.toString(16)} view "${v?.ch}" #${v?.rgb.toString(16)}`);
    }
  return bad;
}

/** Bolt glyphs on the TTY map that the records do not explain, in world cells. */
function ttyBolts(s) {
  const g = s.engine.grid.cells, o = panel(s, true), out = [];
  for (let y = ROW_MAP; y <= MAP_BOTTOM; y++)
    for (let x = COL_MAP; x <= MAP_RIGHT; x++) {
      const t = g[y][x], wx = x - o.x, wy = y - o.y, m = s.mirror.get(at(wx, wy)), v = m?.cell;
      if (m?.flags & GRID_FLAG.HALLUCINATE) continue; // the tap's own phantom, as in parity()
      // The TTY a frame behind the records: the glyph a record replaced since the last frame (a weapon a monster stepped onto).
      const behind = m?.was?.flush === s.flushes && m.was.ch === t.ch && m.was.rgb === t.rgb;
      if (BOLT.includes(t.ch) && v?.ch !== t.ch && !behind) out.push({ x: wx, y: wy, ch: t.ch, rgb: t.rgb, phantom: phantom(t, v) });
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
    inView: cells.filter((c) => c.flags & GRID_FLAG.IN_VIEW).length,
    view: new Set(cells.filter((c) => c.flags & GRID_FLAG.IN_VIEW).map((c) => at(c.x, c.y))),
    category: new Map(cells.map((c) => [at(c.x, c.y), c.cell.category])),
    size: { width: s.level.width, height: s.level.height },
    names: new Map(cells.filter((c) => c.cell.category === "being" && !c.cell.hero)
      .map((c) => [at(c.x, c.y), describe(s, c.x, c.y)?.replace(/ \(.*$/, "") ?? ""])), // Look's name, its state dropped
    terrain: new Map(cells.map((c) => [at(c.x, c.y), terrainOf(c.cell)])), // under a being or item, as the view builds it
    messages: s.messages.slice(since.messages),
    effects: s.effects.length - since.effects,
  };
}

// Each holds(value, snapshot, before); a row whose before already holds is refused.
const EXPECT = {
  appears: (re, s) => s.near.some((c) => c.d === 1 && c.cell.category === "being" && re.test(c.text ?? "")),
  look: (re, s) => s.near.some((c) => re.test(c.text ?? "")),
  hurt: (name, s) => naming(name, s).every((c) => !/\((unhurt|undamaged)/.test(c.text)), // target.c look_mon_desc
  gone: (name, s) => !naming(name, s).length,
  more: (name, s, b) => naming(name, s).length > naming(name, b).length,
  effects: (n, s) => s.effects >= n,
  revealed: (_, s, b) => s.unseen < b.unseen,
  relit: (_, s, b) => s.inView > b.inView,
  darkened: (_, s, b) => s.inView < b.inView,
  mined: (_, s, b) => [...b.terrain].some(([k, c]) => c === "wall" && s.terrain.get(k) === "floor"),
  moved: (_, s, b) => s.hero.x !== b.hero.x || s.hero.y !== b.hero.y,
  message: (re, s) => s.messages.some((m) => re.test(m)),
  // "But nothing comes.", or a Look name new to a landing grid or one step off, on more cells within 3 of them than before.
  arrived: (_, s, b) => s.messages.includes("But nothing comes.") || [...around(b.landing, 1)].some((k) => {
    const name = s.names.get(k), local = around(b.landing, 3), count = (x) => [...local].filter((j) => x.names.get(j) === name).length;
    return name !== undefined && name !== b.names.get(k) && count(s) > count(b);
  }),
};
/** at() keys of cells within r steps of any in `keys`. */
function around(keys, r) {
  const out = new Set();
  for (const k of keys)
    for (let y = (k >> 8) - r; y <= (k >> 8) + r; y++)
      for (let x = k % 256 - r; x <= k % 256 + r; x++) if (x >= 0 && y >= 0) out.add(at(x, y));
  return out;
}
const NAMED = ["hurt", "gone", "more"];
const READS_WITH = ["appears", "look", ...NAMED];
/** Cells within six naming `name` (a pattern: matching it); none means gone, which no drawn but undescribable being may hide. */
function naming(name, s) {
  const named = s.near.filter((c) => c.text && (name instanceof RegExp ? name.test(c.text) : c.text.includes(name)));
  if (!named.length && s.near.some((c) => c.cell.category === "being" && !c.text)) fail(`a being is drawn that the engine cannot describe`);
  return named;
}

async function saveExit(s) {
  await send(s, [CTRL_X], (line) => (/Press Return/.test(line) ? KC_ESCAPE : null)); // Escape skips the score list
  if (!s.quit?.wasNull) fail(`Ctrl-X did not save and exit: ${JSON.stringify(s.quit)}`);
  const { bytes } = s.engine.persist.exportSave(new Date());
  s.engine.FS.writeFile(CANARY, "");
  await s.engine.close();
  return bytes;
}

async function create(s, kind) {
  const [tval, label] = kind.split("/");
  await send(s, [CTRL_A, "c"], (line) =>
    (/^What kind of object/.test(line) ? pick(s, tval) : /^What kind of/.test(line) ? pick(s, label) : null));
  if (ON_FLOOR.includes(tval)) return null; // used where it lies: no pack entry to name
  const from = s.messages.length;
  await send(s, ["g"]);
  const name = s.messages.slice(from).map((m) => m.match(/^You have (.*) \([a-z0-9]\)\.$/)?.[1]).find(Boolean)
    ?? fail(`picking up ${kind} named no inventory slot: ${s.messages.slice(from).join(" | ")}`);
  return { name, count: count(name.split(" ")[0]), charges: Number(name.match(/\((\d+) charges?\)/)?.[1]) };
}

const count = (n) => (n === "no more" ? 0 : /^an?$/.test(n) ? 1 : Number(n));
/** The pack line for the item, a stack one smaller. */
const consumed = (ms, item) => ms.some((m) => {
  const n = m.match(/^You have (no more|an?|\d+) /)?.[1];
  return n !== undefined && count(n) === item.count - 1;
}) ? `the stack fell from ${item.count} to ${item.count - 1}` : null;
/** inven_item_charges, one charge down. */
const charged = (ms, item) => (ms.includes(`You have ${item.charges - 1} charge${item.charges === 2 ? "" : "s"} remaining.`)
  ? `charges fell from ${item.charges} to ${item.charges - 1}` : null);
/** Per use key, what the engine prints only once it accepted the use (cmd-obj.c use_aux, obj-gear.c); null if nothing. */
const USED = {
  r: consumed, q: consumed, E: consumed, v: consumed, a: charged, u: charged,
  w: (ms) => ms.find((m) => /^(You are wielding|You are shooting with|Your light source is|You are wearing) /.test(m)) ?? null,
  o: (ms) => (ms.includes("You have picked the lock.") ? "its lock was picked" : null),
  // A zapped rod says nothing; its pack line reads "(charging)".
  z: async (ms, item, s) => {
    let pack = "";
    await send(s, ["i"], () => ((pack = s.engine.grid.toText()), KC_ESCAPE));
    return pack.split("\n").some((l) => l.includes(item.name) && l.includes("(charging)")) ? "its pack line reads (charging)" : null;
  },
};

/** The engine's own account of the item (obj-info.c, the I command): its "When ..." sentence, else what it lists. */
async function inspect(s, kind, item) {
  let text = null, name = null, floor = false;
  await send(s, ["I"], (line) => {
    const screen = s.engine.grid.toText();
    if (screen.includes("(Press any key")) {
      const lines = screen.split("(Press any key")[0].split("\n").map((l) => l.trim());
      name = lines[0];
      text = lines.slice(1).filter((l) => l && !/^(Created by|Can be destroyed|Your chance of success|You do not know|It cannot be harmed|Takes \d+ turns)/.test(l))
        .join(" ").replace(/^It requires a target\. /, "");
      return KC_ESCAPE;
    }
    if (!/which/i.test(line)) return null;
    if (item) return choose(s, line, item, {});
    if (/- for floor/.test(line) && !floor) return (floor = true), "-";
    return letters(s)[0]?.[1] ?? fail(`nothing to inspect at "${line}"`);
  });
  const sentence = (x) => x.match(/^.*?\.(?=\s|$)/)?.[0] ?? x;
  const when = text?.match(/When .*?\.(?=\s|$)/)?.[0];
  if (when) return when;
  if (text) return `No effect to use; the engine says: ${sentence(text)}`;
  if (name) return `No effect to use; the engine names it only: ${name}.`;
  return fail(`the engine gave no description of ${kind}`);
}

/** The pack letter for the item, by name (menus relabel), switching to the quiver once if it is there. */
function choose(s, line, item, state) {
  const hit = letters(s).find(([, , text]) => text.startsWith(item.name));
  if (hit) return hit[1];
  if (state.quiver || !/\| for Quiver/.test(line)) fail(`${item.name} is not on offer`);
  state.quiver = true;
  return "|";
}

/** One use: the first item prompt takes the item, a second the carried item or the first legal one; s.how keeps the answers. */
function useOnce(s, useKey, item, row) {
  const state = {};
  let picked = false;
  return send(s, [useKey], (line) => {
    if (/\[y\/n\]/.test(line)) return "y";
    if (/^Direction/.test(line)) return (s.how.add(row.with ? `aimed at the ${row.with}` : "aimed east")), row.with ? toward(s, row.with) : "6";
    if (/^Which effect/.test(line)) return s.how.add("the first effect chosen"), "a";
    if (/^Choose a monster race/.test(line)) return s.how.add("kobolds named to banish"), "k";
    if (!/which/i.test(line)) return null;
    if (picked && row.carried) // in the pack: no quiver switch
      return s.how.add(`${row.carried.name} chosen at the second prompt`), choose(s, line, row.carried, { quiver: true });
    if (picked) {
      s.how.add("the first legal item chosen at the second prompt");
      return letters(s)[0]?.[1] ?? fail(`nothing to choose at "${line}"`);
    }
    if (!item) fail(`"${line}" asked for an item used where it lies`);
    const key = choose(s, line, item, state);
    picked = key !== "|";
    return key;
  });
}

/** Uses the item until the engine shows it took effect; a refusal fails, a failed device roll retries, five tries at most. */
async function use(s, kind, item, row) {
  const useKey = USE[kind.split("/")[0]];
  s.how = new Set();
  for (let tries = 1; ; tries++) {
    const from = s.messages.length;
    await useOnce(s, useKey, item, row);
    const ms = s.messages.slice(from);
    const refused = ms.find((m) => REFUSED.test(m));
    if (refused) fail(`the engine refused the use: ${refused}`);
    const evidence = await USED[useKey](ms, item, s);
    if (evidence && status(s).includes("Blind")) { // what a use shows is read once the blindness it caused is rested off
      await send(s, ["R&", KC_ENTER]);
      if (status(s).includes("Blind")) fail("still blind after resting");
      s.how.add("the blindness then rested off");
    }
    if (evidence) return tries > 1 ? `${evidence}, on try ${tries}` : evidence;
    if (!ms.some((m) => FAILED.test(m)) || tries === 5)
      fail(`no sign the use took effect after ${tries} tries: ${ms.join(" | ") || "no messages"}`);
  }
}

async function setup(row, base) {
  const s = await boot(base);
  await send(s, [KC_ENTER]);
  if (row.prep) await use(s, row.prep, await create(s, row.prep), row);
  if (row.carry) row.carried = await create(s, row.carry);
  const item = await create(s, row.kind);
  row.seen = row.effect ?? await inspect(s, row.kind, item); // kept on the row: a failing row still reports it
  if (row.with) await send(s, [CTRL_A, "n", row.with, KC_ENTER]);
  if (row.away) {
    const from = s.hero;
    const m = near(s, 1).find((c) => c.text?.includes(row.with)) ?? fail(`${row.with} was not summoned beside the hero`);
    // Back off along the line, up to `away` steps; a wall may stop it sooner, but one step is the least.
    const dir = DIR[`${from.x - m.x},${from.y - m.y}`];
    for (let i = 0; i < row.away; i++) {
      const at0 = s.hero;
      await send(s, [dir]);
      if (s.hero.x === at0.x && s.hero.y === at0.y) break;
    }
    if (s.hero.x === from.x && s.hero.y === from.y) fail(`could not step away from ${row.with}`);
    row.distance = Math.max(Math.abs(s.hero.x - m.x), Math.abs(s.hero.y - m.y)); // what {distance} in proves says
  }
  return { blob: await saveExit(s), item };
}

/** The row's proves sentence with the distance its setup really reached; none before it got there. */
const filled = (row) => (row.proves?.includes("{distance}") && row.distance === undefined ? undefined
  : row.proves?.replace("{distance}", row.distance));

const slug = (kind) => kind.toLowerCase().replace(/[^a-z0-9]+/g, "-");
function keep(row, blob, ext = ".vhsave") {
  if (!args.includes("--save")) return;
  const dir = new URL("../../../.scenarios/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL(slug(row.kind) + ext, dir), blob);
}
/** Under --save, two rows of a run must never write the same file. */
function distinctSlugs(kinds) {
  if (!args.includes("--save")) return;
  const seen = new Map();
  for (const k of kinds) if (seen.has(slug(k))) fail(`"${seen.get(slug(k))}" and "${k}" would both save as ${slug(k)}`); else seen.set(slug(k), k);
}

let selfChecked = false;
function selfCheck(s) {
  if (selfChecked) return;
  const hero = s.mirror.get(at(s.hero.x, s.hero.y));
  const cell = hero.cell;
  hero.cell = { ...cell, ch: " " };
  if (!parity(s).some((b) => b.startsWith(`(${s.hero.x},${s.hero.y})`))) fail("map parity cannot see a blanked cell");
  hero.cell = cell;
  selfChecked = true;
}

/** Every TTY bolt in the frames arrived as an effect; returns the beam-trail cell count. */
function checkFrames(frames, after) {
  if (after.effects && !frames.length) fail(`${after.effects} effect events but no map frame was captured`);
  // A blast's events all come with its first frame while the TTY grows it: an effect may lead by frames, or lag by one.
  const same = (b) => (e) => e.x === b.x && e.y === b.y && e.ch === b.ch && e.rgb === b.rgb;
  // The beam trail: display_bolt redraws a cell its head crossed as "*" in its colour; on_bolt sends only the head.
  const crossed = (b) => (e) => e.beam && e.x === b.x && e.y === b.y && e.rgb === b.rgb;
  const trail = new Set();
  frames.forEach(({ tty, halluc }, i) => {
    let phantoms = 0; // as in parity()
    for (const b of tty) {
      if (frames.slice(0, i + 2).some((f) => f.fx.some(same(b)))) continue;
      if (b.ch === "*" && frames.slice(0, i).some((f) => f.fx.some(crossed(b)))) trail.add(`${b.x},${b.y}`);
      else if (!(halluc && b.phantom && ++phantoms <= PHANTOM_CAP))
        fail(`the TTY drew "${b.ch}" at (${b.x},${b.y}) with no matching effect event`);
    }
  });
  return trail.size;
}

async function quitNoSave(s) {
  await send(s, [CTRL_A, "X", "y"]);
  if (s.quit?.msg !== "user choice") fail(`quit without saving ended as ${JSON.stringify(s.quit)}`);
  await s.engine.close();
}

async function scenario(row, base) {
  const tval = row.kind.split("/")[0];
  if (!USE[tval]) fail(`no use key for ${tval}`);
  for (const k of Object.keys(row.expect)) if (!EXPECT[k]) fail(`unknown expectation ${k}`);
  if (row.with && !READS_WITH.some((k) => k in row.expect)) fail(`summons ${row.with} but no expectation reads it`);

  if (row.via === "hand" && (!row.effect || !row.proves)) fail("a hand row needs an effect and a proves sentence");
  const { blob, item } = await setup(row, base);
  keep(row, blob);

  const s = await boot(blob);
  await send(s, [KC_ENTER]);
  selfCheck(s);
  const before = snapshot(s, { messages: 0, effects: 0 });
  if ("appears" in row.expect && before.near.some((c) => c.d === 1 && c.cell.category === "being"))
    fail(`a being is already drawn beside the hero`);
  for (const [k, v] of Object.entries(row.expect)) {
    if (NAMED.includes(k) && !naming(v, before).length) fail(`no ${v} in sight before the use`);
    if (EXPECT[k](v, before, before)) fail(`${k} already holds before the action`);
  }

  const mark = { messages: s.messages.length, effects: s.effects.length };
  s.frames = [];
  s.fxSeen = s.effects.length;
  const evidence = await use(s, row.kind, item, row);
  const how = [...s.how].join(", ");
  row.accepted = `${item ? "Created, picked up" : "Created where it lies"}, saved and reloaded from its blob, `
    + `then used with "${USE[tval]}"${how ? `, ${how}` : ""}; the engine accepted it (${evidence})`; // a failing row still says it
  if (s.quit) fail(`the engine quit mid-scenario: ${JSON.stringify(s.quit)}`);
  const after = snapshot(s, mark);
  const frames = s.frames;
  s.frames = null;
  if (!s.parityChecks) fail("map parity never ran");
  row.trail = checkFrames(frames, after);
  if (!s.mirror.get(at(s.hero.x, s.hero.y))?.cell.hero) fail("the hero is not on the map");
  for (const [k, v] of Object.entries(row.expect))
    if (!EXPECT[k](v, after, before)) fail(`${k} did not hold; messages: ${after.messages.join(" | ")}`);

  await quitNoSave(s);
  const bolts = new Set(frames.flatMap((f) => f.tty.map((b) => `${b.x},${b.y},${b.ch}`))).size;
  if ("effects" in row.expect && !bolts) fail("no bolt reached the TTY");
  const proves = filled(row) ?? `${row.accepted}, so this proves only that the view matched the TTY and the use was accepted, not the effect.`;
  return { effect: row.seen, proves, trail: row.trail };
}

const beings = (s) => near(s, 1).filter((c) => c.cell.category === "being").map((c) => c.text ?? "(undescribed)").join(", ") || "none drawn";

/** A monster roster row: summoned by index beside the hero, Look names it (a hidden one leaves its trace), and again after a reload. */
async function roster(row, base) {
  const re = row.look;
  const looked = (s) => EXPECT.appears(re, { near: near(s, 1) });
  const s = await boot(base);
  await send(s, [KC_ENTER]);
  selfCheck(s);
  if (near(s, 1).some((c) => c.cell.category === "being")) fail("a being is already drawn beside the hero");
  const was = new Map(near(s, 1).map((c) => [at(c.x, c.y), c.cell]));
  const changed = (s) => near(s, 1).filter((c) => {
    const w = was.get(at(c.x, c.y));
    return w && (w.ch !== c.cell.ch || w.category !== c.cell.category);
  });
  // A mimic draws the glyph it mimics; a lurker keeps the floor's, so only the tap's being flag (vect-hack-dcqk) changes its cell.
  const trace = (s) => changed(s).find((c) => c.cell.ch === (row.mimics ?? was.get(at(c.x, c.y)).ch));
  const landed = (s) => !!trace(s);
  const check = (s, when) => {
    if (row.hidden && looked(s)) fail(`${when}predicted hidden, but Look names it beside the hero`);
    if (row.hidden && !landed(s)) fail(`${when}no cell beside the hero changed to ${row.mimics ? `the "${row.mimics}" it mimics`
      : "a being on the floor's glyph"}; changed: ${changed(s).map((c) => `"${c.cell.ch}" ${c.cell.category}`).join(", ") || "none"}`);
    if (!row.hidden && !looked(s)) fail(`${when}Look names no "${row.name}" beside the hero; beside it: ${beings(s)}`);
  };

  const from = s.messages.length;
  await send(s, [CTRL_A, "n", String(row.race), KC_ENTER]);
  const refused = s.messages.slice(from).find((m) => /^(Could not place monster|No monster found)\.$/.test(m));
  if (refused) fail(`the summon was refused: ${refused}`);
  if (s.quit) fail(`the engine quit mid-scenario: ${JSON.stringify(s.quit)}`);
  if (!s.parityChecks) fail("map parity never ran");
  if (!s.mirror.get(at(s.hero.x, s.hero.y))?.cell.hero) fail("the hero is not on the map");
  check(s, "");

  const blob = await saveExit(s);
  keep(row, blob);
  const t = await boot(blob);
  t.log = [], t.logFrom = t.messages.length; // the prelude: every key and line from the load to the first played turn
  await send(t, [KC_ENTER]);
  check(t, "after the reload ");
  let whole = null; // Look's health word for the revealed race
  if (row.hidden) {
    // A zero-game-time debug bolt (BOLT_AWARE, dice 0: no damage, no timer) at the changed cell reveals it (project-mon.c);
    // MON_SLOW has wake:1 (projection.txt), so it also wakes the race, aware, at the cost of one RNG draw (mon-util.c monster_wake):
    // project-mon.c wakes it once for the projection; the player-attack path wakes only on damage.
    const c = trace(t), from = t.messages.length;
    await send(t, [CTRL_A, "E", "BOLT_AWARE", KC_ENTER, "0", KC_ENTER, "MON_SLOW", KC_ENTER, KC_ENTER, KC_ENTER, KC_ENTER, KC_ENTER],
      (line) => (/^Direction/.test(line) ? DIR[`${c.x - t.hero.x},${c.y - t.hero.y}`] : null));
    const text = near(t, 1).find((n) => re.test(n.text ?? ""))?.text ?? fail(`the reveal left Look naming no "${row.name}" beside the hero; beside it: ${beings(t)}`);
    whole = text.match(/\((unhurt|undamaged)\b/)?.[1]; // undamaged: nonliving (target.c)
    if (!whole || /slowed/.test(text)) fail(`the reveal touched it: Look says "${text}"`);
    if (row.mimics && !t.messages.slice(from).some((m) => /^The .+ was really a monster!$/.test(m)))
      fail(`a mimic's reveal printed no "was really a monster" line: ${t.messages.slice(from).join(" | ")}`);
  }
  const home = t.level, account = await play(t, row);
  // Each played turn's lines and keys, from its first key to the next turn's.
  keep(row, JSON.stringify(row.turns), ".turns.json");
  keep(row, JSON.stringify(row.keys), ".keys.json");
  keep(row, JSON.stringify(row.prelude), ".prelude.json");
  // Without See Invisible an invisible race is not drawn (mon-util.c update_mon). After play, so the ring's two game turns
  // change no row's accounting; the check is made only while the hero is on the level and the race is in view.
  const named = (s) => near(s, MAX_RANGE).some((c) => re.test(c.text ?? ""));
  let ringed = "";
  if (RACES[row.race].flags.has("INVISIBLE") && !row.hidden) {
    const ring = async (key, line) => {
      const from = t.messages.length;
      await send(t, [key], (l) => (/^Die\? /.test(l) ? ((died = true), "n") : /which/i.test(l)
        ? letters(t).find(([, , x]) => x.includes("See Invisible"))?.[1] ?? fail(`no ring at "${l}"`) : null), PLAY_KEYS);
      if (t.level === home && !t.messages.slice(from).some((m) => line.test(m))) fail(`"${key}" did not move the ring: ${t.messages.slice(from).join(" | ")}`);
    };
    const clear = () => !/Blind|Halluc/.test(status(t)); // a blind or hallucinating hero's Look names nothing
    let died = false;
    const away = (when) => `The hero ${died ? "would have died" : "left the level"} ${when}, so that check stopped there.`;
    await send(t, [CTRL_A, "a"]); // a zero-time cure: play may end on a blind turn
    if (t.level !== home || !named(t)) ringed = "After play the hero was off the level or the race out of view, so the Ring of See Invisible stayed on.";
    else {
      await wizard(t);
      await ring("t", /^You were wearing a Ring of See Invisible/);
      if (t.level !== home) ringed = away("while the Ring of See Invisible was off");
      else if (!clear()) ringed = "The hero was blind or hallucinating with the Ring of See Invisible off, so nothing is claimed.";
      else {
        const still = near(t, MAX_RANGE).filter((c) => re.test(c.text ?? ""));
        if (still.length) fail(`without See Invisible it is still named: ${still.map((c) => c.text).join(", ")}`);
        await ring("w", /^You are wearing a Ring of See Invisible/);
        ringed = t.level !== home ? away("in the turn the Ring of See Invisible went back on") : !clear() ? "With the Ring of See Invisible back on the hero was blind or hallucinating, so nothing is claimed."
          : named(t) ? "After play, with the Ring of See Invisible taken off (a real command), Look names it on no cell; worn again, Look names it again."
          : "Worn again, the Ring of See Invisible let Look name the race on no cell, so nothing is claimed.";
      }
    }
  }
  await quitNoSave(t);
  const revealed = row.hidden ? `After the reload a zero-time debug bolt that does no damage and sets no timer (BOLT_AWARE, dice 0) at that cell reveals it: `
    + `Look then names it exactly "${row.name}", ${whole} and not slowed, beside the hero${row.mimics ? ", after the engine's own \"… was really a monster!\" line" : ""}; `
    + "the bolt also wakes it, so it starts play awake and aware." : "";
  const played = account.stop === "nothing to watch" ? "No power has a line to watch, so no turn is played."
    : `Then the hero stands still, cured each turn, for up to ${TURNS} turns (a turn is one stand-still command; a paralysed hero `
      + "lets several game turns pass inside one): a power is observed when the engine's own line for it, from a monster of this race, "
      + "appears in a turn whose checks all held, which shows it fired, not what it did.";
  const templated = row.powers.filter((p) => [...account.observed, ...account.resisted].some(([n, , note]) => n === p.name && note?.startsWith(HELD)))
    .map((p) => p.template.proves);
  return { effect: row.effect, proves: [row.proves, revealed, ringed, played, ...templated].filter(Boolean).join(" "), trail: row.trail, account };
}

/** Wizard mode on, once: a load leaves it off (player->wizard is not saved), and it makes a death ask "Die?" first. */
async function wizard(s) {
  if (s.wizard) return;
  const from = s.messages.length;
  await send(s, [CTRL_W]);
  if (!s.messages.slice(from).includes("Wizard mode on.")) fail(`wizard mode did not come on: ${s.messages.slice(from).join(" | ")}`);
  s.wizard = true;
}

// -more- prompts one turn may raise: a summoned crowd or a run of breaths prints many lines.
const PLAY_KEYS = 1000;
const HELD = "template held";

/** The hero stands still, cured each turn (Ctrl-A a takes no game time), until every watched power is seen, the level changes, or TURNS. */
async function play(s, row) {
  const seen = new Map(), notes = new Map(), saved = new Set(), judged = new Set(), level = s.level, watched = row.powers.filter((p) => !p.reason);
  // A templated missile that has only missed drew nothing yet: the row keeps playing for its first hit.
  const voided = new Map(); // a watch that can no longer be judged, with the reason
  const done = (p) => voided.has(p.name) || (seen.has(p.name) && !(p.template && p.miss && !judged.has(p.name)));
  row.turns = [], row.keys = [];
  let turn = 0, died = false, stop = null;
  // Wizard mode asks before a death; "n" cheats it and sends the hero to town (wiz-debug.c).
  const answer = (line) => (/^Die\? /.test(line) ? ((died = true), "n") : null);
  if (watched.length) await wizard(s);
  let start = null; // the start of play, from a cured view: what a watch and a lit template compare with
  if (row.powers.some((p) => p.watch || p.template?.lit)) {
    await send(s, [CTRL_A, "a"], answer, PLAY_KEYS);
    if (/Blind|Halluc/.test(status(s))) fail(`the hero is blind or hallucinating at the start of play: ${status(s).trim()}`);
    start = snapshot(s, { messages: s.messages.length, effects: s.effects.length });
  }
  const moved = (x) => x.hero.x !== start.hero.x || x.hero.y !== start.hero.y; // the six-cell window and the view are elsewhere
  while (!stop) {
    if (watched.every(done)) stop = turn ? `all seen${voided.size ? " or voided" : ""} at turn ${turn}` : "nothing to watch";
    else if (turn === TURNS) stop = `turn budget of ${TURNS} spent`;
    else {
      turn++;
      if (turn === 1) row.prelude = { keys: s.log, lines: s.messages.slice(s.logFrom) };
      row.keys.push(s.log = []);
      clock = `${row.kind}: turn ${turn} of ${TURNS}`;
      const mark = { messages: s.messages.length, effects: s.effects.length };
      await send(s, [CTRL_A, "a"], answer, PLAY_KEYS); // the cure takes no game time; before is of the cured view
      const before = row.powers.some((p) => p.template && !judged.has(p.name)) ? snapshot(s, mark) : null;
      s.frames = [];
      s.fxSeen = s.effects.length;
      const checks = s.parityChecks;
      await send(s, [","], answer, PLAY_KEYS);
      if (s.quit) fail(`the engine quit at turn ${turn}: ${JSON.stringify(s.quit)}`);
      if (s.parityChecks === checks) fail(`map parity never ran in turn ${turn}`);
      row.trail = (row.trail ?? 0) + checkFrames(s.frames, { effects: s.effects.length - mark.effects });
      s.frames = null;
      // A turn that ends in town shows another level, so it judges nothing.
      const away = died ? "the hero would have died" : s.level !== level ? "the hero left the level" : null;
      const hits = credit(row, s.messages.slice(mark.messages)), sight = status(s); // the hero's state once: a cured template's cure is its own
      for (const { p, save } of hits) if (!seen.has(p.name)) seen.set(p.name, turn), save && saved.add(p.name);
      for (const p of new Set(hits.map((h) => h.p))) {
        const lines = hits.filter((h) => h.p === p).map((h) => h.line);
        if (!p.template || judged.has(p.name) || (!away && p.miss && lines.every((l) => p.miss.test(l)))) continue;
        judged.add(p.name);
        // A cured template is judged from the view after a zero-time cure (the view is recomputed at that command wait).
        const cure = !away && p.template.cured && /Blind/.test(sight);
        if (cure) await send(s, [CTRL_A, "a"], answer, PLAY_KEYS);
        // A lit template makes no claim once something has darkened the room since play began (judged on the cured before-view).
        const note = away ? `template skipped: ${away}` : p.template.lit && moved(before)
          ? "template skipped: the hero has left the cell play started on, so the view cannot be compared with it"
          : p.template.lit && before.inView < start.inView
          ? "template skipped: the room was already darker than at the start of play" : judge(s, row, p, before, mark, lines, cure ? status(s) : sight);
        notes.set(p.name, turn === seen.get(p.name) ? note : `${note} at its first hit, turn ${turn}`);
      }
      // A flag with no line of its own is watched: judged each clear turn against the start of play, seen the first turn it holds.
      for (const p of row.powers.filter((q) => q.watch && !seen.has(q.name) && !voided.has(q.name) && !away && !/Blind|Halluc/.test(sight))) {
        const after = snapshot(s, mark);
        if (moved(after)) { voided.set(p.name, "the hero left the cell play started on, so the six-cell window moved"); continue; }
        // A watch's "{name}" is the race as Look names it, anchored, so no other race's name containing it counts.
        if (Object.entries(p.watch).every(([k, v]) => EXPECT[k](v === "{name}" ? row.look : v, after, start)))
          seen.set(p.name, turn), judged.add(p.name), notes.set(p.name, HELD);
      }
      row.turns.push(s.messages.slice(mark.messages)); // wider than credit()'s slice: a cured template's cure is in it
      if (died) stop = `would have died at turn ${turn}`;
      else if (s.level !== level) stop = `left the level at turn ${turn}`;
    }
  }
  clock = row.kind;
  if (!turn) row.prelude = { keys: s.log, lines: s.messages.slice(s.logFrom) };
  s.log = null;
  for (const p of row.powers) if (p.template && seen.has(p.name) && !judged.has(p.name)) notes.set(p.name, "template skipped: the spell only ever missed");
  const account = { observed: [], notFired: [], notExercised: [], stop, resisted: [] };
  for (const p of row.powers)
    if (seen.has(p.name)) account[saved.has(p.name) ? "resisted" : "observed"].push([p.name, seen.get(p.name), notes.get(p.name)]);
    else if (p.reason || voided.has(p.name)) account.notExercised.push([p.name, p.reason ?? voided.get(p.name)]);
    else account.notFired.push(p.name);
  return account;
}

/**
 * Every line of the turn that credits a power, in order: a spell by its own line; a blow effect by an evidence (or, resisted, a
 * save) line after the race's blow line for a blow carrying it, before any other action line; a leading line is held for that blow line.
 */
function credit(row, messages) {
  const hits = [], take = (p, line, save) => hits.push({ p, line, save });
  let carried = null, held = [];
  for (const m of messages) {
    const spell = row.powers.find((p) => p.kind === "spell" && p.patterns.some((re) => re.test(m)));
    const blow = row.blowLines.find((b) => b.re.test(m));
    if (blow) for (const [p, line, save] of held) if (blow.effects.has(p.effect)) take(p, line, save);
    if (spell || blow || ACTION.test(m)) (carried = blow?.effects ?? null), (held = []);
    // A line two candidates' patterns match credits neither.
    const fits = row.powers.flatMap((p) => (p.kind === "flag" || p.leads || carried?.has(p.effect) ? [[p, m, false], [p, m, true]] : [])
      .filter(([q, , save]) => (save ? q.saves : q.patterns)?.some((re) => re.test(m))));
    if (spell) take(spell, m, false);
    else if (fits.length === 1) fits[0][0].leads ? held.push(fits[0]) : take(...fits[0]);
  }
  return hits;
}

/** A template's expectation on the turn it is judged (the turn's lines of the power given): HELD, or why it was skipped; one that does not hold fails. */
function judge(s, row, p, before, mark, lines, sight) {
  if (!Object.keys(p.template.expect ?? {}).length) return "template skipped: it has no expectation";
  // The engine prints each cast's failure line right after it: a turn with fewer failures than casts had one that took.
  const failed = p.template.failed?.map(named(RACES[row.race]));
  if (failed && s.messages.slice(mark.messages).filter((m) => failed.some((re) => re.test(m))).length >= lines.length)
    return "template skipped: the change failed";
  if (/Blind|Halluc/.test(sight)) return `template skipped: the hero was ${sight.includes("Blind") ? "blind" : "hallucinating"}`;
  const after = snapshot(s, mark);
  // A comparison of two views from two cells compares two places (a teleport, a quake's throw).
  if (["darkened", "arrived"].some((k) => k in p.template.expect) && EXPECT.moved(null, after, before)) return "template skipped: the hero moved during the turn";
  // Summons land within 4 of the caster's turn-start cell, nearest first (mon-summon.c; it casts instead of moving, mon-move.c).
  if ("arrived" in p.template.expect) {
    const casters = before.near.filter((c) => row.look.test(c.text ?? ""));
    if (!casters.length) return "template skipped: Look named no caster within six of the hero at the turn's start";
    before.landing = new Set();
    for (const c of casters) {
      const crowd = (d) => [...before.names.keys()].filter((k) => k !== at(c.x, c.y) && distance(c, k) <= d + 2).length;
      // A floor grid with an undetected trap is no landing grid for the engine, so d can be one short of its distance.
      const empty = (d) => landing(before, c, d).filter((k) => before.category.get(k) === "floor" && before.view.has(k)).length;
      const d = [1, 2, 3, 4].find((n) => empty(n) > crowd(n)) ?? 4, grids = landing(before, c, d);
      if (grids.some((k) => !before.view.has(k) || !after.view.has(k)))
        return `template skipped: a grid within ${d} of the caster, where its summon could land, was out of the hero's view at the turn's start or end`;
      for (const k of grids) if (k !== at(c.x, c.y)) before.landing.add(k);
    }
  }
  for (const [k, v] of Object.entries(p.template.expect)) {
    const want = typeof v === "string" ? v.replaceAll("{name}", row.kind.slice(MONSTERS.length)) : v;
    // A key that reads only the after-snapshot (two parameters) can already hold before the turn; a comparing key cannot.
    if (EXPECT[k].length < 3 && EXPECT[k](want, before)) return `template skipped: ${k} already held before`;
    if (!EXPECT[k](want, after, before) && k === "arrived" && leftInTurn(before, after))
      return "template skipped: a being of a race not drawn at the turn's start died or left in it, so the arrival cannot be told apart";
    if (!EXPECT[k](want, after, before)) fail(`${p.name}: ${k} did not hold; messages: ${after.messages.join(" | ")}`);
  }
  return HELD;
}

// A seen being dying (list-mon-message.h DIE, DESTROYED; subject from mon-msg.c get_subject) or leaving by BLINK or TPORT.
const GONE = [/^(?:\d+ )?(?:The )?(.+?),?(?: \(offscreen\))? (?:dies|die|is destroyed|are destroyed)\.$/,
  ...["BLINK", "TPORT"].flatMap((sp) => SPELLS[sp].levels.map((l) => l.vis)).filter(Boolean)
    .map((t) => new RegExp(`^${esc(t).replace("\\{name\\}", "(?:The )?(.+?),?(?: \\(offscreen\\))?")}$`))];
/** A race's name for its singular or plural subject. */
const RACE_OF = new Map(RACES.flatMap((r) => [[r.name, r.name], [r.plural, r.name]]));
/** A being of a race drawn nowhere at the turn's start died or left by its own spell in the turn. */
function leftInTurn(before, after) {
  const there = new Set([...before.names.values()].map((n) => n.replace(/^an? /, "")));
  return after.messages.some((m) => GONE.some((re) => { const n = m.match(re)?.[1]; return n && RACE_OF.has(n) && !there.has(RACE_OF.get(n)); }));
}
/** Angband's distance (cave-view.c) from a cell to a cell or an at() key. */
function distance(a, b) {
  const { x, y } = typeof b === "number" ? { x: b % 256, y: b >> 8 } : b, dy = Math.abs(a.y - y), dx = Math.abs(a.x - x);
  return dy > dx ? dy + (dx >> 1) : dx + (dy >> 1);
}

const STEPS = Object.keys(DIR).map((d) => d.split(",").map(Number));
// Grids within r reached past no known wall or closed door; this can pass a diagonal los() cannot (cave-view.c).
function landing(snap, { x, y }, r) {
  const out = (g) => g.x < 0 || g.y < 0 || g.x >= snap.size.width || g.y >= snap.size.height || distance(g, { x, y }) > r;
  const reached = new Set([at(x, y)]), todo = [{ x, y }];
  while (todo.length) {
    const g = todo.pop();
    for (const [dx, dy] of STEPS) {
      const n = { x: g.x + dx, y: g.y + dy }, k = at(n.x, n.y);
      if (reached.has(k) || out(n) || ["wall", "door"].includes(snap.terrain.get(k))) continue;
      reached.add(k);
      todo.push(n);
    }
  }
  return [...reached];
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

/** The hand row, else a generated one with its template's fields bar the effect, which the engine states; via says which: "hand", the template key or "acceptance". */
function rowFor(kind) {
  if (kind.startsWith(MONSTERS)) return raceRow(kind);
  const hand = ROWS.find((r) => r.kind === kind);
  if (hand) return { ...hand, via: "hand" };
  const { key = "acceptance", effect: _, ...fields } = templateOf(kind) ?? {};
  return { expect: {}, ...fields, kind, via: key };
}

/** A roster row: race is the monster.txt index the summon prompt takes, name what Look calls it. */
function raceRow(kind) {
  const race = ROSTER.indexOf(kind), r = RACES[race] ?? fail(`no race named "${kind.slice(MONSTERS.length)}" in monster.txt`);
  const name = lookName(r), hidden = hiddenBy(r);
  const alike = RACES.filter((o) => o !== r && hiddenBy(o) && o.mimics === r.mimics).length; // the row cannot tell these from it
  return { kind, race, name, look: new RegExp(`^${esc(name)}(?: \\(|$)`), // "a kobold" is not "a large kobold"
    hidden, mimics: r.mimics, powers: powersOf(r), blowLines: blowLines(r),
    effect: `Summons race ${race} of monster.txt (depth ${r.depth}) by index beside the taunting hero, who sees invisible and resists acid, electricity, fire and cold.`,
    proves: hidden ? `Hidden because ${HIDDEN[hidden]}. So Look must not name it beside the hero, and a cell beside the hero must change `
      + `with the summon to draw ${r.mimics ? `the "${r.mimics}" it mimics` : "a being on the floor's own glyph, which only the tap's being flag tells apart"}`
      + `${alike ? `, as ${alike} other camouflaged race${alike > 1 ? "s" : ""} would` : ""}; both hold again after a save and a reload from its blob.`
      : `No being is drawn beside the hero before the summon; after it the view draws one there that Look names exactly "${name}", and still does after a save and a reload from its blob.` };
}

async function buildBase(prep) {
  const s = await boot(null);
  await send(s, BASE);
  for (const [effect, line] of Object.entries(prep?.timed ?? {})) {
    const from = s.messages.length;
    await send(s, [CTRL_A, "E", "TIMED_INC", KC_ENTER, "10000", KC_ENTER, effect, KC_ENTER, KC_ENTER, KC_ENTER, KC_ENTER, KC_ENTER]);
    if (!s.messages.slice(from).includes(line)) fail(`${effect} did not take: ${s.messages.slice(from).join(" | ") || "no messages"}`);
  }
  for (const kind of prep?.wear ?? []) await use(s, kind, await create(s, kind), {});
  if (prep?.carry) await create(s, prep.carry);
  return saveExit(s);
}

/** One row's error (null on a pass) and sentences; a failed row's engine is closed so the next owns the volume. */
async function attempt(row, base) {
  clock = row.kind;
  try {
    return { error: null, ...await (row.race === undefined ? scenario(row, base) : roster(row, base)) };
  } catch (e) {
    await live?.engine.close().catch(() => {});
    return { error: String(e.message).replace(/^FAIL: /, ""), effect: row.seen ?? row.effect,
      proves: filled(row) ?? (row.accepted ? `${row.accepted}, then a later check failed.` : "(none: the row failed before the engine accepted the use)"),
      trail: row.trail };
  }
}
const said = (r) => `${r.kind}: ${verdict(r)}\n  effect: ${r.effect ?? "(not reached)"}\n  proves: ${r.proves ?? "(not reached)"}`
  + (r.account ? `\n  ${accounted(r.account)}` : "");
const trailed = (r) => (r.trail ? `the beam trail at ${r.trail} cells` : null);
const verdict = (r) => (r.error !== null ? `FAIL ${r.error}${trailed(r) ? `; also ${trailed(r)}` : ""}`
  : r.account?.notFired.length ? `NOT FIRED: ${r.account.notFired.join(", ")}${trailed(r) ? `; also ${trailed(r)}` : ""}`
  : trailed(r) ? `BEAM TRAIL: ${trailed(r)}; every other check held` : "ok");
const listed = (ps) => ps.map(([p, turn, note]) => `${p}@${turn}${note ? ` (${note})` : ""}`).join(", ") || "none";
const accounted = (a) => `observed: ${listed(a.observed)}; `
  + `not fired: ${a.notFired.join(", ") || "none"}; not exercised: ${Object.entries(Object.groupBy(a.notExercised, ([, why]) => why))
    .map(([why, ps]) => `${ps.map(([p]) => p).join(", ")} (${why})`).join(", ") || "none"}; stop: ${a.stop}; resisted: ${listed(a.resisted)}`;

if (args.includes("--child")) {
  const { base, kinds } = await new Promise((resolve) => process.once("message", resolve));
  for (const kind of kinds) {
    const r = { kind, ...await attempt(rowFor(kind), base) };
    await new Promise((sent) => process.send(r, sent)); // sent before the exit below
  }
  process.exit(0);
}

/** The scrape found effects, every template is used, every table key names a menu kind, every tval has a use or a reason. */
function checkCoverage(kinds, todo) {
  if (!PHANTOM.size || !OBJECTS.some((o) => o.tval && o.effect)) fail("the gamedata scrape came back empty");
  for (const [key, tp] of Object.entries(TEMPLATES)) if (!tp.effect || !tp.proves) fail(`template ${key} needs an effect and a proves sentence`);
  const used = new Set(todo.map((k) => rowFor(k).via));
  for (const key of Object.keys(TEMPLATES)) if (!used.has(key)) fail(`template ${key}: no menu kind uses it`);
  for (const [tval, key] of Object.entries(USE)) if (!USED[key]) fail(`${tval}: use key "${key}" has no acceptance check`);
  const tvals = new Set(kinds.map((k) => k.split("/")[0]));
  for (const tval of tvals) if (!USE[tval] && !NOT_EXERCISED[tval]) fail(`menu tval ${tval} has no use key and no reason`);
  const keys = [...Object.keys(USE), ...ON_FLOOR, ...Object.keys(NOT_EXERCISED).filter((k) => !k.startsWith(MONSTERS)),
    ...ROWS.flatMap((r) => [r.kind, r.prep, r.carry].filter(Boolean))];
  for (const k of keys) if (!(k.includes("/") ? kinds.includes(k) : tvals.has(k))) fail(`${k} names nothing the menus list`);
}

/** The race scrape is whole (record 0 the player, one per name: line), every Monsters key names a race, every HIDDEN reason is used. */
function checkRoster() {
  if (RACES[0]?.name !== "<player>" || RACES.length !== gamedata("monster").match(/^name:/gm).length)
    fail(`the monster.txt scrape came back short: ${RACES.length} records, the first "${RACES[0]?.name}"`);
  if (new Set(ROSTER).size !== ROSTER.length) fail("monster.txt names a race twice, so a name cannot pick its index");
  for (const k of Object.keys(NOT_EXERCISED)) if (k.startsWith(MONSTERS) && !ROSTER.includes(k)) fail(`${k} names no race in monster.txt`);
  const used = new Set(RACES.map(hiddenBy));
  for (const key of Object.keys(HIDDEN)) if (!used.has(key)) fail(`hidden reason ${key}: no race has it`);
  // Every table entry is whole, and is what the accounting looks up for some race the sweep runs.
  const run = RACES.filter((_, i) => !NOT_EXERCISED[ROSTER[i]]);
  for (const f of Object.keys(UNPROVED_FLAGS)) if (!run.some((r) => r.flags.has(f))) fail(`UNPROVED_FLAGS.${f}: no race run carries it`);
  for (const f of Object.keys(UNPROVED_FLAGS)) if (FLAG_TEMPLATES[f]) fail(`${f} is both proved (FLAG_TEMPLATES) and named unproved`);
  const looked = { STRUCTURAL: run.flatMap((r) => r.spells), SPELL_TEMPLATES: run.flatMap((r) => r.spells.map(spellKey)),
    BLOW_EFFECTS: run.flatMap((r) => r.blows.map((b) => b.effect)), FLAG_TEMPLATES: run.flatMap((r) => [...r.flags]) };
  for (const [table, entries] of Object.entries({ STRUCTURAL, SPELL_TEMPLATES, BLOW_EFFECTS, FLAG_TEMPLATES }))
    for (const [k, t] of Object.entries(entries)) {
      const entry = `${table}.${k}`;
      if (!looked[table].includes(k) || table === "BLOW_EFFECTS" && /^(HURT|NONE)$/.test(k)) fail(`${entry}: no race run looks it up`);
      if (table === "STRUCTURAL") continue;
      if (typeof t.effect !== "string" || typeof t.proves !== "string") fail(`${entry} needs an effect and a proves sentence`);
      const anchored = (res) => Array.isArray(res) && res.every((re) => re instanceof RegExp && /^\^.*\$$/.test(re.source));
      const fields = ["effect", "proves", "expect", "failed", "cured", "lit", ...table === "SPELL_TEMPLATES" ? [] : ["evidence"],
        ...table === "BLOW_EFFECTS" ? ["saved", "leads"] : [], ...table === "FLAG_TEMPLATES" ? ["watch"] : []];
      for (const f of Object.keys(t)) if (!fields.includes(f)) fail(`${entry}: unknown field ${f}`);
      for (const f of ["leads", "cured", "lit"]) if (f in t && typeof t[f] !== "boolean") fail(`${entry}: ${f} is true or false`);
      if (table !== "SPELL_TEMPLATES" && !t.watch && !(t.evidence?.length && anchored(t.evidence))) fail(`${entry} needs evidence: one or more anchored patterns`);
      if (t.watch && (t.evidence || !Object.keys(t.watch).length)) fail(`${entry}: a watch takes the place of evidence`);
      for (const k of Object.keys(t.watch ?? {})) if (EXPECT[k]?.length !== 3) fail(`${entry}: watch key ${k} must compare with the start of play`);
      if ("saved" in t && !anchored(t.saved)) fail(`${entry}: saved is a list of anchored save lines`);
      if ("failed" in t && !anchored(t.failed)) fail(`${entry}: failed is a list of anchored failure lines`);
      for (const key of Object.keys(t.expect ?? {})) if (!EXPECT[key]) fail(`${entry}: no expectation ${key}`);
    }
  if (RACES.some((r) => "BLINK:vis" in r.alt || "TPORT:vis" in r.alt)) fail("a race overrides BLINK's or TPORT's line, which GONE does not read");
  for (const r of RACES) {
    for (const b of r.blows) if (!ACTS[b.method]?.length) fail(`${r.name}: blow method ${b.method} has no act line`);
    // Each spell's patterns match its own lines and no other spell's of the race.
    const spells = powersOf(r).filter((p) => p.kind === "spell");
    for (const p of spells) {
      if (!p.patterns.every((re) => samples(r, p.texts).some((x) => re.test(x)))) fail(`${r.name}: a ${p.name} pattern misses its own line`);
      for (const q of spells) if (q !== p && samples(r, q.texts).some((x) => p.patterns.some((re) => re.test(x))))
        fail(`${r.name}: a ${p.name} pattern matches ${q.name}'s line`);
    }
  }
}

// Ten times the slowest row a measured sweep took (2.0 s, Staffs/Starlight).
const ROW_DEADLINE_MS = 20_000;
// About 5x the slowest row (40.1 s, Boldor); a sweep of up to 321 s (measured under host load) plus four 200 s stalls in one
// lane fits package.json's timeout 1200. A child peaked at 1.35 GB (2.07 GB under --save) in the measured runs, so eight at a time.
const MONSTER_DEADLINE_MS = 200_000, MONSTER_LANES = 8;

/** Runs the rows in child processes, `lanes` at a time, printing each verdict as it lands; a child hung past `deadline` on a row fails it. */
async function sweep(todo, base, lanes, deadline) {
  distinctSlugs(todo);
  // ~7.5 MB stays behind per engine instance: 50 rows per child.
  const result = new Map(), broken = [];
  const report = (r) => { result.set(r.kind, r); console.log(said(r)); };
  const slices = [];
  for (let i = 0; i < todo.length; i += 50) slices.push(todo.slice(i, i + 50));
  const runSlice = (n) => new Promise((resolve) => {
    const child = fork(fileURLToPath(import.meta.url), ["--child", ...args.filter((a) => a === "--save")],
      { serialization: "advanced", stdio: ["ignore", "ignore", "inherit", "ipc"] });
    let hung = false, done = false, timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { hung = true; child.kill("SIGKILL"); }, deadline);
    };
    arm();
    child.send({ base, kinds: slices[n] });
    child.on("message", (r) => { report(r); arm(); });
    // A dead or hung child fails the row it was on, the rest are not reached; error may precede close, the first ends it.
    const end = (why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const lost = slices[n].filter((k) => !result.has(k));
      lost.forEach((kind, i) => report({ kind, error: i ? "not reached: its child process died first"
        : `${why ?? "the child exited early"} in this row` }));
      if (!lost.length && why) broken.push(`the child for slice ${n}: ${why}`);
      resolve();
    };
    child.on("error", (err) => end(`could not run: ${err.message}`));
    child.on("close", (code, signal) => end(hung ? `hung past ${deadline / 1000} s`
      : code ? `the engine process exited ${code}` : signal ? `the engine process died (${signal})` : null));
  });
  let next = 0;
  await Promise.all(Array.from({ length: lanes }, async () => { while (next < slices.length) await runSlice(next++); }));
  if (broken.length) fail(broken.join("; "));
  return result;
}

if (args.includes("--sweep") && args[args.indexOf("--sweep") + 1] === "monsters") {
  checkRoster();
  const todo = ROSTER.filter((k) => !NOT_EXERCISED[k]);
  const result = await sweep(todo, await buildBase(MONSTER_PREP), MONSTER_LANES, MONSTER_DEADLINE_MS);
  if (args.includes("--save")) {
    const dir = new URL("../../../.scenarios/", import.meta.url);
    mkdirSync(dir, { recursive: true });
    writeFileSync(new URL("monsters.json", dir), JSON.stringify({
      rows: todo.map((k) => result.get(k)), notRun: ROSTER.filter((k) => NOT_EXERCISED[k]).map((k) => [k, NOT_EXERCISED[k]]) }));
  }
  for (const k of ROSTER.filter((k) => NOT_EXERCISED[k])) console.log(`${k}: not exercised, ${NOT_EXERCISED[k]}`);
  console.log(`of the ${ROSTER.length} monster.txt records: ${todo.length} rows run, ${ROSTER.length - todo.length} not exercised`);
  const passed = todo.filter((k) => result.get(k).error === null);
  const hidden = Object.groupBy(todo.filter((k) => rowFor(k).hidden), (k) => rowFor(k).hidden);
  console.log(`${passed.filter((k) => !rowFor(k).hidden).length} drawn and named beside the hero, ${Object.values(hidden).flat().length} hidden: `
    + Object.keys(HIDDEN).map((key) => `${key} ${hidden[key]?.length ?? 0}`).join(", "));
  const accounts = todo.map((k) => result.get(k).account).filter(Boolean);
  const kindOf = (p) => (p.startsWith("blow:") ? "blow effects" : p.startsWith("flag:") ? "flags" : "spells");
  const split = (ps) => `${ps.length} (${Object.entries(Object.groupBy(ps, kindOf)).map(([k, v]) => `${k} ${v.length}`).join(", ")})`;
  const tally = (xs) => Object.entries(Object.groupBy(xs, (x) => x)).map(([x, v]) => `${x} ${v.length}`).join(", ");
  const unexercised = accounts.flatMap((a) => a.notExercised);
  const unreached = todo.filter((k) => !result.get(k).account).flatMap((k) => rowFor(k).powers.map((p) => p.name));
  console.log(`powers: observed ${split(accounts.flatMap((a) => a.observed.map(([p]) => p)))}, resisted ${split(accounts.flatMap((a) => a.resisted.map(([p]) => p)))}, `
    + `not fired ${split(accounts.flatMap((a) => a.notFired))}, `
    + `not exercised ${split(unexercised.map(([p]) => p))}, not reached ${unreached.length ? `${split(unreached)} (its row failed)` : 0}`);
  console.log(`not exercised: ${Object.entries(Object.groupBy(unexercised, ([, why]) => why)).map(([why, v]) => `${v.length}: ${why}`).join(" | ")}`);
  console.log(`stops: ${tally(accounts.map((a) => a.stop.replace(/ at turn \d+$/, "")))}`);
  console.log(`${todo.filter((k) => result.get(k).account?.notFired.length).length} rows NOT FIRED`);
  const bad = todo.length - passed.length;
  console.log(`${passed.length} rows without a FAIL, ${bad} failed`);
  if (bad) fail(`${bad} sweep rows failed`);
  console.log(`OK: monster roster of ${ROSTER.length} records`);
  process.exit(0);
}

if (args.includes("--sweep")) {
  const base = await buildBase();
  const kinds = await listKinds(base);
  const why = (k) => NOT_EXERCISED[k] ?? NOT_EXERCISED[k.split("/")[0]];
  const todo = kinds.filter((k) => !why(k));
  checkCoverage(kinds, todo);
  const result = await sweep(todo, base, 2, ROW_DEADLINE_MS);

  for (const k of kinds.filter(why)) console.log(`${k}: not exercised, ${why(k)}`);
  console.log(`${todo.length} rows + ${kinds.length - todo.length} not exercised = the ${kinds.length} kinds the menus list`);
  // How each row is proven, and the effects still without a template.
  const via = Object.groupBy(todo, (k) => rowFor(k).via);
  const templated = Object.entries(via).filter(([key]) => TEMPLATES[key]);
  console.log(`${via.hand?.length ?? 0} by a hand row, ${templated.reduce((n, [, v]) => n + v.length, 0)} by an effect template, `
    + `${via.acceptance?.length ?? 0} parity and acceptance only`);
  for (const [key, v] of templated) console.log(`  template ${key} (${v.length}): ${TEMPLATES[key].effect}`);
  const bucket = (k) => ({ w: "(worn)", v: "(thrown)", o: "(opened)" })[USE[k.split("/")[0]]] ?? effectOf(k)?.split(":")[0] ?? "(no effect line)";
  const untemplated = Object.groupBy(via.acceptance ?? [], bucket);
  console.log("  untemplated: " + Object.entries(untemplated).sort((a, b) => b[1].length - a[1].length).map(([e, v]) => `${e} ${v.length}`).join(", "));
  const trails = todo.filter((k) => result.get(k).trail).length;
  console.log(`${trails} rows show the beam trail: the TTY redraws a cell a beam's head crossed as "*" (ui-display.c display_bolt); the tap sends only the head (main-wasm.c on_bolt)`);
  const bad = todo.filter((k) => result.get(k).error !== null).length;
  if (bad) fail(`${bad} sweep rows failed`);
  console.log(`OK: sweep of ${kinds.length} kinds; ${trails} rows show the beam-trail divergence`);
  process.exit(0);
}

const race = only?.startsWith(MONSTERS);
if (race) checkRoster();
const base = await buildBase(race ? MONSTER_PREP : null);
if (only && !race && !(await listKinds(base)).includes(only)) fail(`no kind named "${only}" in the create menus`);
const rows = (only ? [only] : ROWS.filter((r) => !r.sweep).map((r) => r.kind)).map(rowFor);
distinctSlugs(rows.map((r) => r.kind));
for (const row of rows) {
  const r = { kind: row.kind, ...await attempt(row, base) };
  console.log(`${watch !== null ? "\n" : ""}${said(r)}`);
  if (r.error !== null) fail(`${row.kind}: ${r.error}`);
}
console.log(`OK: ${rows.length} Angband scenarios: the vector view matched the TTY at every command wait`);
process.exit(0);
