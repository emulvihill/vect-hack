// What page translation needs of the term panels (issue #23): runs cut at the
// term's columns, only worded runs translatable, and a run's text written only
// when it changes, so a translator's rewrite survives redraws.
import { describe, expect, it } from "vitest";
import { segmentRow, TermPanel, type Seg } from "../../../src/ui/hud/termPanel";

class El {
  className = "";
  textContent = "";
  translate = true;
  style: Record<string, string> = {};
  parent: El | null = null;
  children: El[] = [];
  appendChild(c: El) { c.remove(); c.parent = this; this.children.push(c); return c; }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
}
(globalThis as { document?: unknown }).document = { createElement: () => new El() };

const cells = (text: string, rgb?: number) => [...text].map((ch) => ({ ch, rgb }));
const segs = (text: string, translate?: boolean) => segmentRow(cells(text), 0, text.length, translate);
const runs = (segments: Seg[]) => segments.map((s) => [s.parts.map((p) => p.text).join(""), s.translate]);

describe("segmentRow", () => {
  it("cuts columns at two or more blanks, widths summing to the region", () => {
    const row = segs("  Strength      18/50   ");
    expect(runs(row)).toEqual([["", false], ["Strength", true], ["18/50", false]]);
    expect(row.map((s) => s.width)).toEqual([2, 14, 8]);
  });

  it("keeps menu letters and key ranges out of the translatable text", () => {
    expect(runs(segs("a) a Short Sword"))).toEqual([["a)", false], ["a Short Sword", true]]);
    expect(runs(segs("Pick a-d to choose"))).toEqual([["Pick", true], ["a-d", false], ["to choose", true]]);
  });

  it("translates no run without a word", () => {
    expect(runs(segs("STR:  18  2.5 lb  #.@"))).toEqual([["STR:", false], ["18", false], ["2.5 lb", false], ["#.@", false]]);
  });

  it("cuts a box rule and a key in brackets off the words beside them", () => {
    expect(runs(segs("| Use a staff (u) |")))
      .toEqual([["|", false], ["Use a staff", true], ["(u)", false], ["|", false]]);
    expect(runs(segs("--- press space ---"))).toEqual([["---", false], ["press space", true], ["---", false]]);
  });

  it("does not split at two blanks after a sentence end", () => {
    expect(runs(segs("You see a door.  It is locked."))).toEqual([["You see a door.  It is locked.", true]]);
  });

  it("makes a colour change inside a run a part, not a run", () => {
    const row = segmentRow([...cells("a "), ...cells("red", 0xff0000), ...cells(" rose")], 0, 10);
    expect(row).toHaveLength(1);
    expect(row[0]!.parts.map((p) => p.rgb)).toEqual([undefined, 0xff0000, undefined]);
  });

  it("makes every run untranslatable when asked", () => {
    expect(runs(segs("You see a door.  Strength", false))).toEqual([["You see a door.  Strength", false]]);
  });
});

describe("TermPanel.write", () => {
  const panel = () => {
    const root = new El();
    return { root, panel: new TermPanel(root as unknown as HTMLElement), runs: () => root.children[0]!.children };
  };
  // A translator rewrites each run in place; a redraw must leave it be.
  const translate = (els: El[]) => els.forEach((el) => (el.textContent = `fr:${el.textContent}`));

  it("rewrites only the runs whose text changed", () => {
    const { panel: p, runs: els } = panel();
    p.write([segs("Strength      18")]);
    const before = [...els()];
    translate(before);
    p.write([segs("Strength      18")]);
    expect(els().every((el, i) => el === before[i]) && els().length === 2).toBe(true);
    expect(els().map((el) => el.textContent)).toEqual(["fr:Strength", "fr:18"]);
    p.write([segs("Strength      19")]);
    expect(els().map((el) => el.textContent)).toEqual(["fr:Strength", "19"]);
  });

  it("restyles a colour or width change without rewriting the text", () => {
    const { panel: p, runs: els } = panel();
    p.write([segs("Strength")]);
    translate(els());
    p.write([segmentRow(cells("Strength", 0xff0000), 0, 8)]);
    expect(els()[0]!.style.color).toBe("#ff0000");
    p.write([[{ ...segmentRow(cells("Strength", 0xff0000), 0, 8)[0]!, width: 12 }]]);
    expect(els()[0]!.style.minWidth).toContain("12ch");
    expect(els()[0]!.textContent).toBe("fr:Strength");
  });

  it("moves the cursor and drops it outside the panel", () => {
    const { root, panel: p } = panel();
    const rows = [segs("Strength"), segs("Wisdom  ")];
    const cursorRow = () => root.children.findIndex((row) => row.children.some((c) => c.className === "cursor"));
    p.write(rows, 2, 0);
    expect(cursorRow()).toBe(0);
    p.write(rows, 3, 1);
    expect(cursorRow()).toBe(1);
    p.write(rows, 8, 1);
    expect(cursorRow()).toBe(-1);
  });
});
