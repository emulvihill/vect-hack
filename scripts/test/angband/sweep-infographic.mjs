// Builds .scenarios/infographic.html from a `sweep:angband-monsters -- --save` run: monsters.json (the verdicts) and each
// row's .turns.json, with names, glyphs and power descriptions from the engine's gamedata and colours from z-color.c.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { TURNS } from "./angband-scenarios.mjs";

const at = (p) => new URL(`../../../${p}`, import.meta.url);
const read = (p) => readFileSync(at(p), "utf8");
const records = (f) => read(`external/angband/lib/gamedata/${f}.txt`).split("\n\n");
const field = (b, k) => b.match(new RegExp(`^${k}:(.*)$`, "m"))?.[1];

// z-color.c: angband_color_table rows give each index's RGB, color_table rows each letter's index; Dark is drawn Light Dark.
const zc = read("external/angband/src/z-color.c");
const rgb = [...zc.matchAll(/\{0x00, (0x\w\w), (0x\w\w), (0x\w\w)\}, \/\* *\d+/g)]
  .map((m) => "#" + m.slice(1).map((h) => h.slice(2)).join(""));
const colour = Object.fromEntries([...zc.matchAll(/\{'(.)', "[^"]+", \{(\d+),/g)].map(([, c, i]) => [c, rgb[Number(i)]]));
colour.d = colour.D;

const bases = Object.fromEntries(records("monster_base").map((b) => [field(b, "name"), field(b, "glyph")]));
const races = Object.fromEntries(records("monster").filter((b) => field(b, "name")).map((b) => [field(b, "name"), {
  glyph: field(b, "glyph") ?? bases[field(b, "base")], colour: colour[field(b, "color")] ?? colour.w,
  depth: Number(field(b, "depth") ?? 0), unique: /^flags:.*\bUNIQUE\b/m.test(b) }]));
const power = Object.fromEntries(records("monster").filter((b) => field(b, "name"))
  .map((b) => [field(b, "name"), Number(field(b, "spell-power") ?? field(b, "depth") ?? 0)]));
// Each race's first blow method per effect, so "paralyze with a gaze" is told apart from the HOLD spell's "paralyze".
const method = Object.fromEntries(records("monster").filter((b) => field(b, "name")).map((b) => [field(b, "name"),
  Object.fromEntries([...b.matchAll(/^blow:([^:\n]*):([^:\n]*)/gm)].reverse().map(([, m, e]) => [e, m]))]));
const WITH = { SPORE: "spores", ENGULF: "an engulf" };

// Power names as verb phrases: monster_spell.txt's lore for the tier the race's spell power reaches (the driver's textsOf),
// blow_effects.txt's desc.
const spells = Object.fromEntries(records("monster_spell").map((b) => [field(b, "name"),
  b.split(/^(?=power-cutoff:)/m).map((t) => ({ power: Number(field(t, "power-cutoff") ?? 0), lore: field(t, "lore") }))]));
const blows = Object.fromEntries(records("blow_effects").map((b) => [field(b, "name"), field(b, "desc")]));
const FLAGS = { MULTIPLY: "breed", PASS_WALL: "pass through walls", KILL_WALL: "tunnel through walls", NEVER_MOVE: "never move",
  NEVER_BLOW: "never attack in melee", ATTR_CLEAR: "be see-through" };
// blow_methods.txt act lines that strike (not the taunts), as "<who>[,] <act> you." for the page's attack counts.
const TAUNT = /^(asks|begs|dances|defiles|gives|humiliates|insults|looks|makes|moons|mumbles|says|seems|tells|wants)\b/;
const acts = [...new Set(read("external/angband/lib/gamedata/blow_methods.txt").match(/^act:.*$/gm).map((l) => l.slice(4))
  .filter((a) => !TAUNT.test(a)).map((a) => a.replace("{target}", "you")))];
const attack = `^(.+?),? (misses you|${acts.join("|")})[.!]$`;
const phrase = (p, race) => {
  const [k, v] = p.includes(":") && /^(blow|flag):/.test(p) ? p.split(":") : ["spell", p];
  const m = method[race]?.[v];
  if (k === "blow") return `${blows[v] ?? v.toLowerCase()}${m ? ` with ${WITH[m] ?? `a ${m.toLowerCase()}`}` : ""}`;
  if (k === "flag") return FLAGS[v] ?? v.toLowerCase();
  const lore = spells[v]?.findLast((l) => l.lore && l.power <= (power[race] ?? 0))?.lore ?? v.toLowerCase();
  return v.startsWith("BR_") ? `breathe ${lore}` : lore;
};

const { rows, notRun } = JSON.parse(read(".scenarios/monsters.json"));
const strings = [], index = new Map();
const intern = (s) => index.get(s) ?? (index.set(s, strings.length), strings.push(s), strings.length - 1);
const monsters = rows.map((r) => {
  const name = r.kind.replace(/^Monsters\//, ""), a = r.account;
  let turns = [];
  try { turns = JSON.parse(read(`.scenarios/${r.kind.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.turns.json`)); } catch { /* no turn played */ }
  return { name, ...races[name], error: r.error, stop: a?.stop ?? null,
    observed: (a?.observed ?? []).map(([p, t]) => [p, phrase(p, name), t]), resisted: (a?.resisted ?? []).map(([p, t]) => [p, phrase(p, name), t]),
    notFired: (a?.notFired ?? []).map((p) => [p, phrase(p, name)]), notExercised: (a?.notExercised ?? []).map(([p, why]) => [p, phrase(p, name), why]),
    turns: turns.map((lines) => lines.map(intern)) };
});
const kinds = (a) => Object.groupBy(a, (p) => (p.startsWith("blow:") ? "blow effects" : p.startsWith("flag:") ? "flags" : "spells"));
const count = (pick) => Object.fromEntries(Object.entries(kinds(rows.flatMap((r) => (r.account ? pick(r.account) : []))))
  .map(([k, v]) => [k, v.length]));
const totals = {
  observed: count((a) => a.observed.map(([p]) => p)), resisted: count((a) => a.resisted.map(([p]) => p)),
  notFired: count((a) => a.notFired), notExercised: count((a) => a.notExercised.map(([p]) => p)),
  stops: Object.groupBy(monsters, (m) => (m.stop ?? "failed").replace(/ at turn \d+$/, "")),
  reasons: Object.entries(Object.groupBy(rows.flatMap((r) => r.account?.notExercised ?? []), ([, why]) => why))
    .map(([why, v]) => [why, [...new Set(v.map(([p]) => phrase(p)))], v.length]).sort((a, b) => b[2] - a[2]),
  failed: rows.filter((r) => r.error !== null).length,
  turns: monsters.reduce((n, m) => n + m.turns.length, 0),
};
for (const [k, v] of Object.entries(totals.stops)) totals.stops[k] = v.length;

const skin = JSON.parse(read("src/skins/quadrascan.json"));
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const data = { monsters, notRun, strings, totals, attack, budget: TURNS, branch: git("rev-parse", "--abbrev-ref", "HEAD"), skin: { ...skin.clr, ...skin.css },
  made: new Date().toISOString().slice(0, 10), commit: git("rev-parse", "--short", "HEAD") };
const out = read("scripts/test/angband/sweep-infographic.html").replace("/*DATA*/null", () => JSON.stringify(data));
writeFileSync(at(".scenarios/infographic.html"), out);
console.log(`.scenarios/infographic.html: ${monsters.length} rows, ${totals.turns} turns, ${(out.length / 1e6).toFixed(1)} MB`);
