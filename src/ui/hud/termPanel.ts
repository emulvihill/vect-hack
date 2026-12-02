// A region of an 80x24 terminal as DOM that page translation can rewrite: one
// flex row per term row, one block per column-aligned run of text. A run is
// written only when its text changes, so a translated run survives redraws,
// and it is held to its slot: a longer translation ends in an ellipsis.

interface Part { text: string; rgb?: number }
/** One run: its text by colour, and `width` cells with the blanks that follow. */
export interface Seg { parts: Part[]; width: number; translate: boolean }

interface TermCell { ch: string; rgb?: number }
export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Cuts cells [from, to) into runs at gaps of two or more blanks (a sentence
 * end may have two), after a menu letter such as `a)`, around a key such as
 * `a-d` or `(d)`, and around a word made only of box or map characters (`|`,
 * `---`, `#..`). Only a run with a word in it is translatable, and a short
 * all-capitals one (`STR:`, `ESC`) is not a word; `translate: false` (map
 * cells) keeps the cells as one run, as drawn.
 */
export function segmentRow(row: readonly TermCell[], from: number, to: number, translate = true): Seg[] {
  // cells [a, b) by colour; a blank takes the colour before it
  const colours = (a: number, b: number) => {
    const parts: Part[] = [];
    for (let i = a; i < b; i++) {
      const { ch, rgb } = row[i]!;
      const last = parts.at(-1);
      if (last && (ch === " " || last.rgb === rgb)) last.text += ch;
      else parts.push({ text: ch, rgb });
    }
    return parts;
  };
  if (!translate) return [{ parts: colours(from, to), width: to - from, translate: false }];
  const blank = (i: number) => i < to && row[i]!.ch === " ";
  const keys = new Set<number>();
  for (const m of row.map((c) => c.ch[0]).join("").matchAll(/\b\w-\w\b|\(\w\)/g))
    for (let i = 0; i < 3; i++) keys.add(m.index + i);
  const segs: Seg[] = [];
  let x = from;
  while (blank(x)) x++;
  if (x > from) segs.push({ parts: [], width: x - from, translate: false });
  while (x < to) {
    const start = x;
    const solid = (i: number) => i < to && !blank(i) && keys.has(i) === keys.has(start);
    // the word that ends or starts at `i` is box or map characters only
    const rule = (i: number, step: number) => {
      for (; i >= start && solid(i); i += step) if (!"|+-=_#*.:%~^".includes(row[i]!.ch)) return false;
      return true;
    };
    for (;;) {
      while (solid(x)) x++;
      const menuLetter = x - start === 2 && row[x - 1]!.ch === ")";
      if (!blank(x) || menuLetter) break;
      // one blank between words, or two after the end of a sentence
      const gap = solid(x + 1) ? 1 : /[.!?]/.test(row[x - 1]!.ch) && blank(x + 1) && solid(x + 2) ? 2 : 0;
      if (!gap || rule(x - 1, -1) || rule(x + gap, 1)) break;
      x += gap;
    }
    const parts = colours(start, x);
    while (blank(x)) x++;
    segs.push({
      parts, width: x - start,
      translate: !keys.has(start) && /[A-Za-z][a-z]{2}|[A-Z]{5}/.test(parts.map((p) => p.text).join("")),
    });
  }
  return segs;
}

/** Whole rows as runs; the cells inside `map` are glyphs, never translated. */
export function segmentGrid(cells: readonly (readonly TermCell[])[], map?: Rect): Seg[][] {
  return cells.map((row, y) => {
    if (!map || y < map.y || y >= map.y + map.h) return segmentRow(row, 0, row.length);
    const end = map.x + map.w;
    return [...segmentRow(row, 0, map.x), ...segmentRow(row, map.x, end, false), ...segmentRow(row, end, row.length)];
  });
}

const css = (rgb: number | undefined) => rgb === undefined ? "" : `#${rgb.toString(16).padStart(6, "0")}`;

interface Run { el: HTMLElement; key: string; translate: boolean; rgb?: number; width: number; gap: boolean }
interface Row { el: HTMLElement; runs: Run[] }

export class TermPanel {
  private readonly rows: Row[] = [];
  private cursor: HTMLElement | null = null;
  private cursorAt = "";

  constructor(private readonly el: HTMLElement) {}

  /** `cx`, `cy`: the cursor in this panel's cells; outside the panel hides it. */
  write(rows: readonly Seg[][], cx = -1, cy = -1): void {
    rows.forEach((segs, y) => {
      let row = this.rows[y];
      if (!row) {
        row = this.rows[y] = { el: document.createElement("div"), runs: [] };
        row.el.className = "trow";
        this.el.appendChild(row.el);
      }
      segs.forEach((seg, i) => {
        let run = row.runs[i];
        if (!run) {
          run = row.runs[i] = { el: document.createElement("div"), key: "", translate: true, width: 0, gap: false };
          row.el.appendChild(run.el);
        }
        const { parts } = seg;
        // One colour is the run's own style, so a menu highlight moving rewrites no text.
        const mixed = parts.length > 1;
        const key = mixed ? JSON.stringify(parts) : parts[0]?.text ?? "";
        if (key !== run.key || seg.translate !== run.translate) {
          run.key = key;
          run.el.translate = run.translate = seg.translate;
          run.el.textContent = mixed ? "" : key;
          if (mixed) for (const part of parts) {
            const span = document.createElement("span");
            span.textContent = part.text;
            span.style.color = css(part.rgb);
            run.el.appendChild(span);
          }
        }
        const rgb = mixed ? undefined : parts[0]?.rgb;
        if (rgb !== run.rgb) run.el.style.color = css(run.rgb = rgb);
        // #status caps --run-max at its own width, so a long run wraps on a phone
        if (seg.width !== run.width) {
          run.width = seg.width;
          run.el.style.minWidth = `min(${seg.width}ch, var(--run-max, ${seg.width}ch))`;
          run.el.style.maxWidth = `${seg.width}ch`;
        }
        // a run with blanks after it keeps one when its translation outgrows the slot
        const gap = parts.reduce((n, part) => n + part.text.length, 0) < seg.width;
        if (gap !== run.gap) run.el.style.paddingRight = (run.gap = gap) ? "1ch" : "";
      });
      while (row.runs.length > segs.length) row.runs.pop()!.el.remove();
    });
    while (this.rows.length > rows.length) {
      this.rows.pop()!.el.remove();
      this.cursorAt = "gone"; // the cursor may have left with its row
    }

    const row = this.rows[cy];
    const at = row && cx >= 0 && cx < row.runs.reduce((n, run) => n + run.width, 0) ? `${cx},${cy}` : "";
    if (at === this.cursorAt) return;
    this.cursorAt = at;
    if (!at) { this.cursor?.remove(); return; }
    this.cursor ??= Object.assign(document.createElement("i"), { className: "cursor" });
    this.cursor.style.left = `${cx}ch`;
    row!.el.appendChild(this.cursor);
  }
}
