import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MORIA_FRAME_BYTES } from "../../../src/modules/moria/protocol";

class StubEl {
  id = ""; className = ""; textContent = ""; style: Record<string, string> = {};
  parentElement: StubEl | null = null; children: StubEl[] = []; classList = { add() {} };
  appendChild(c: StubEl) { c.remove(); c.parentElement = this; this.children.push(c); return c; }
  remove() { this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
}

const els = new Map<string, StubEl>();
let keydown: ((e: KeyboardEvent) => void) | null = null;
const add = vi.fn((type: string, fn: (e: KeyboardEvent) => void) => { if (type === "keydown") keydown = fn; });
const remove = vi.fn((type: string, fn: (e: KeyboardEvent) => void) => {
  if (type === "keydown" && keydown === fn) keydown = null;
});
(globalThis as Record<string, unknown>).document = {
  getElementById: (id: string) => els.get(id) ?? els.set(id, new StubEl()).get(id)!,
  createElement: () => new StubEl(), addEventListener: add, removeEventListener: remove,
} as unknown as Document;

const { TtyView } = await import("../../../src/modules/moria/ui/TtyView");
/** The map's text, each run padded to its width. */
const $map = () => els.get("stage")!.children[0]!.children.map((row) => row.children
  .filter((run) => run.className !== "cursor")
  .map((run) => run.textContent.padEnd(parseInt(/\d+/.exec(run.style.minWidth!)![0]))).join("")).join("\n");
const press = (key: string, extra: Record<string, boolean> = {}) =>
  keydown!({ key, preventDefault: vi.fn(), ...extra } as unknown as KeyboardEvent);

describe("Moria TtyView", () => {
  beforeEach(() => { els.clear(); add.mockClear(); remove.mockClear(); keydown = null; vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  it("uses request context/mode, preserves NUL, and answers an empty poll", async () => {
    const view = new TtyView();
    expect(await view.nextKey(false, "poll", "original")).toBeNull();
    const waiting = view.nextKey(true, "outer-command", "roguelike");
    press("ArrowUp");
    await expect(waiting).resolves.toBe("k".charCodeAt(0));
    const nul = view.nextKey(true, "literal", "original");
    press("@", { ctrlKey: true });
    await expect(nul).resolves.toBe(0);
  });

  it("renders copied frames and notices behind one burst gate", () => {
    const view = new TtyView();
    const cells = new Uint8Array(MORIA_FRAME_BYTES).fill(32);
    cells.set(new TextEncoder().encode("Umoria"));
    view.handle({ name: "frame", cells, x: 0, y: 0 });
    cells[0] = 0x58;
    expect($map()).toBe("");
    vi.advanceTimersByTime(40);
    expect($map()).toContain("Umoria");
    expect($map()).not.toContain("Xmoria");
    view.onNotice("hello");
    expect(els.get("messages")!.children[0]!.textContent).toBe("hello");
  });

  it("stores and removes its key listener on dispose", () => {
    const view = new TtyView();
    const cells = new Uint8Array(MORIA_FRAME_BYTES).fill(32);
    cells[0] = 0x40;
    view.handle({ name: "frame", cells, x: 0, y: 0 });
    expect(add).toHaveBeenCalledOnce();
    view.dispose(); view.dispose();
    vi.runAllTimers();
    expect(remove).toHaveBeenCalledOnce();
    expect(keydown).toBeNull();
    expect($map()).toBe("");
  });
});
