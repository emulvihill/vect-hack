# What each engine test pins

Every test group `package.json` runs, and what each one pins.

`npm test` runs every Module's engine tests — **there is no fast subset worth
preferring.** The per-Module groups name a failure; they are not permission to
leave a Module unrun. `npm test` is typecheck, then one `vitest run` over every
project: it reports every failure rather than stopping at the first, and its
exit code is what matters: never pipe it.

## Vitest projects

`vitest.config.ts` splits the suite into projects; `--project` picks them
(`npx vitest run --project engine-larn`, `--project "engine-*"`).

| Project | Script | What it runs |
| --- | --- | --- |
| `unit` | `test:render` | every `*.test.ts`; no engine build (CI runs this) |
| `engine-<game>` | `test:<game>` | `scripts/test/<game>/<game>.engine.ts`: each `test:<game>-*` script, in `package.json` order |
| all `engine-*` | `test:engines` | the four engine projects |

An engine test is a `package.json` script, `timeout N node <driver>`, and
nothing else registers it: `scripts/test/engine.ts` turns every
`test:<game>-*` script into one vitest test, run through `npm run`, with
vitest's limit at N plus 30 seconds so the script's own `timeout` fires first.
A script without a `timeout N` prefix is refused. Within a Module the scripts
run one after another; the four Modules and `unit` run in parallel, which is
safe because every driver boots its own engine against its own fake
IndexedDB and temp directories. A failing script's last 80 lines of output are
in the failure message; a passing one prints nothing. Run a single script
directly (`npm run test:larn-trace`) to watch its output live.

The authority for what exists is `package.json`. If a name here disagrees with
it, `package.json` is right and this file is stale.

## Layout of `scripts/test/`

A test lives in the folder of the code it exercises. `vitest` finds every
`*.test.ts` below `scripts/test/` and `scripts/dev/`; the `test-<game>-*.mjs`
engine drivers are run by name from `package.json`, through each Module's
`<game>.engine.ts`.

| Folder | What lives there |
| --- | --- |
| `nethack/` `angband/` `larn/` `moria/` | one Module each: its unit tests, its engine drivers, their shared helpers (`*-play.mjs`, `bot-fixtures.ts`, NetHack's DOM stub `stub-dom.ts` and fake wasm heap `fake-heap.ts`, `moria-checkpoint-fixtures.ts`), native harnesses (`*.cpp`) and fixtures |
| `backplane/` | `src/backplane` outside the save path: cells, sessions, describe, the key queue |
| `saves/` | the save system across `src/backplane` and `src/ui`, and `fake-fs.ts`, the Emscripten FS stand-in every save-path test shares |
| `render/` | `src/render`: terrain, entities, effects, cameras, picking |
| `ui/` | `src/ui`: HUD, gaze, touch, GPU detection, page links |
| `bot/` | the shared `src/bot` layer and its node-importability |
| `tooling/` | the gate drivers in `scripts/browser-check` and build guards in `scripts/build` |

A test that spans every Module or guards the whole tree (layering, the
cross-Module teardowns, `main.ts` with no GPU, skins) stays at the top level,
as does `worker-harness.ts`: the stand-in core and worker globals every
Module's worker-entry test boots against.

## NetHack — `npm run test:nethack`

| Group | What it pins |
| --- | --- |
| `test:nethack-boot` | node smoke test: the engine boots to the shim boundary |
| `test:nethack-persist` | saves/scores round-trip through a real IDBFS |
| `test:nethack-save-restore` | drives NetHack through `#save`, reload, restore |
| `test:nethack-tabs` | two live engines: the second must not wipe the first |
| `test:nethack-autosave` | checkpoints land, a closed tab's game comes back |

## Angband — `npm run test:angband`

| Group | What it pins |
| --- | --- |
| `test:angband-boot` | node smoke test: Angband boots to the birth screen |
| `test:angband-persist` | saves/scores/user data survive; a losing tab cannot delete them |
| `test:angband-save-restore` | Ctrl-X save, reload, same character (real engine) |
| `test:angband-autosave` | a checkpoint alone survives a tab that never quit |
| `test:angband-borg` | the built-in borg plays unattended, no fatal |
| `test:angband-borg-pace` | with borg.txt's factor set as `?borg=<ms>` sets it, every inventory and store key waits the move pace, each pause holding the menu frame rather than the dungeon (the wrapper took the hook, the overlay order and the clock agree) |
| `test:angband-borg-death` | native retirement reaches a stable manual tombstone, Information inspection remains manual, and leaving the menu quits cleanly |
| `test:angband-scenarios` | item scenarios, each booted from its persisted save and refused if it booted from anything else (`angband-scenarios.mjs`): at every command wait the classified map matches the engine's own TTY (while hallucinating, the tap's own flagged phantoms are skipped and phantoms the TTY rolled over terrain or the hero's own cell are tolerated up to a counted cap), every bolt it draws arrives as an effect save the beam trail below (a bolt glyph equal to the glyph a record replaced in that frame is the TTY a frame behind, not a bolt), the engine shows the use took effect, and each row's expectation holds through the view, Look or the message log; each row prints its effect and proves sentences |

On demand, not in `npm test`: `npm run sweep:angband` runs every kind the create menus list through the same checks, with an effect template's expectation where one fits, in child processes, printing each row's verdict as it lands; kinds not exercised are named in `angband-scenarios.mjs`. `npm run sweep:angband-monsters` summons every `monster.txt` race by index beside a taunting hero who sees invisible, resists acid, electricity, fire and cold, wears enchanted armour and carries a charged wand (the resists teach each monster that its elemental bolts, balls and breaths are resisted, `birth_ai_learn`, mon-spell.c unset_spells, so such a spell can end a row not fired for that reason), under the same checks: Look must name exactly that race beside the hero, and again after a reload from its blob. A camouflaged (UNAWARE) race is the exception: Look must not name it, and a cell beside the hero must change with the summon to draw the glyph it mimics (a lurker's, the floor's own, which only the tap's being flag tells apart), both before and after the reload; then a zero-time debug bolt (BOLT_AWARE, dice 0) at that cell reveals it to Look and wakes it, so it starts play awake and aware. Then the hero stands still, cured each turn, for up to `TURNS` turns while the race acts, and every power is accounted for: a spell, a blow effect but HURT and NONE (a blow that does nothing), or a race flag in `FLAG_TEMPLATES`, is observed (the engine's own line for it, from a monster of this race, appears in a turn whose checks held; a blow effect only after the race's own blow line; a flag with no line of its own, MULTIPLY, is watched each clear turn against the start of play), resisted (an effect that cannot land on this hero, credited by its own save line), not fired (named, `NOT FIRED`, never a pass), or not exercised with its reason (the flags in `UNPROVED_FLAGS` are named, not proved), and the totals count a failed row's powers as not reached; a row fails only on a broken check or a template's expectation. A `cured` template (DARKNESS, which blinds) is judged after a zero-time cure, a `lit` one claims nothing on a turn that began darker than play did, MULTIPLY and DARKNESS claim nothing once the hero has left the cell play started on, and a template that compares two views (DARKNESS, SHATTER, SUMMON) claims nothing when the hero changed cells during the judged turn. SUMMON claims nothing unless Look names its caster at the turn's start and every grid out to R is in view at the turn's start and end (R: the least distance from 1 to 4 whose empty floor grids in view outnumber the other beings drawn within R + 2 of the caster, else 4); it then holds on "But nothing comes." or on a Look name, at the turn's end, on one of those grids or one step off it that was not on that grid at the start (a camouflaged being reads as its disguise), with that name on more cells within three of those grids than at the start. A being that blinked, was cloned or lost its camouflage there that turn satisfies it too, and a being of that name leaving that region can fail a correct summon; when it does not hold on a turn in which a being of a race not drawn at its start died or left, it claims nothing. After play an INVISIBLE race is proved with the Ring of See Invisible: taken off, Look names it on no cell; worn again, Look names it again; a hero off the level, blind or hallucinating, or a race out of view claims nothing. The beam trail is reported by name in both, not failed: a `*` on a cell where an earlier frame carried a beam head's effect in the same colour.

## Larn — `npm run test:larn`

| Group | What it pins |
| --- | --- |
| `test:larn-boot` | node smoke test: welcome page, `retcont()`, `drawscreen()`, one `parse()` round trip |
| `test:larn-seed` | the gym seed hook: one seed, one game; a different seed, a different game |
| `test:larn-repro` | two gym batches over one seed list play the same games (`src/bot/canonical.ts`) |
| `test:larn-trace` | the bot's keystrokes over five frozen seeds, byte for byte: a refactor that changed a decision fails here |
| `test:larn-persist` | Larn's writable roots survive a reload; a concurrent non-owner stays session-only and cannot reconcile the writer's files out of IndexedDB |
| `test:larn-save-restore` | an explicit S-save is consumed by the next boot, which restores the same dungeon without entering birth |
| `test:larn-autosave` | native checkpoints survive a closed tab and the next boot recovers them through `main.c`'s `++` path, with no S-save |
| `test:larn-map-contract` | the source-pinned map tap: blindness publishes no newly live state; visible trap subtypes share records and Look labels, hidden traps match floor, and pits stay distinct |
| `test:larn-status` | the status tap vs the engine's own screen: scalars, clock, items, no leaked ids |
| `test:larn-savefile` | a `savefile:` line in `.larnopts` cannot move the explicit save off the volume, is refused out loud, and the save it did not redirect really restores |
| `test:larn-gym` | one real game through the headless bot gym: bot, prompts, artifacts; an unknown `--tuning` knob is refused before the game |

## Moria — `npm run test:moria`

`test:moria-build-contract` runs first: it rebuilds Moria, and
`test:moria-play` links its native harness against the object tree that build
leaves in `build/moria/obj`, which a fresh tree does not have.

| Group | What it pins |
| --- | --- |
| `test:moria-build-contract` | what the artifact cannot show afterwards: the clean pinned source and toolchain, the exact compiled sources, seams and link flags, the seed allow-list and bytes, cache invalidation and failed-build publication, then one boot of the freshly published artifact |
| `test:moria-boot` | the canonical splash reaches the blocking bridge |
| `test:moria-play` | real original/roguelike terminal/input trace (`test-moria-native-io.mjs`, run nowhere else) and the real-artifact Worker bridge |
| `test:moria-checkpoint-native` | exact writer rollback/trailer invariance harness |
| `test:moria-map-contract` | sanitizer/cache plus live semantic map |
| `test:moria-persist` | seed/save/score/export/import and failure paths |
| `test:moria-save-restore` | Ctrl-X, reload, exact character/dungeon restore |
| `test:moria-tabs` | a concurrent loser cannot wipe writer data |
| `test:moria-autosave` | an exact turn-tail checkpoint survives a bare tab crash |
| `test:moria-overlay` | the overlay scope: upstream's unbalanced save/restore pair cannot leak and replace the vector view for the session |

The recovery, import and persistence unit tests build checkpoints from one
fixture, `moria-checkpoint-fixtures.ts`: a stock save, a valid payload, the
trailer, the commit and tombstone records, and `CHECKPOINT_DEFECTS`, every
one-defect checkpoint. Runtime recovery and import judge a checkpoint with the
same validator, so both run the whole list.
