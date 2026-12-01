import { MORIA_COLS, MORIA_FRAME_BYTES, MORIA_ROWS } from "./protocol";

// The side panel; the map fills the same rows to its right.
export const SIDEBAR_COLS = 13;
export const SIDEBAR_TOP = 1;
export const SIDEBAR_ROWS = 22;

export class MoriaGrid {
  cells = new Uint8Array(MORIA_FRAME_BYTES).fill(0x20);
  cursor = { x: 0, y: 0 };

  frame(cells: Uint8Array, x: number, y: number): void {
    if (cells.byteLength !== MORIA_FRAME_BYTES)
      throw new Error(`Moria frame must contain exactly 1,920 bytes, got ${cells.byteLength}`);
    this.cells = Uint8Array.from(cells);
    this.cursor = { x, y };
  }

  /** The frame as rows of one-character cells. */
  rows(): { ch: string }[][] {
    return Array.from({ length: MORIA_ROWS }, (_, y) => Array.from({ length: MORIA_COLS },
      (_, x) => ({ ch: String.fromCharCode(this.cells[y * MORIA_COLS + x]!) })));
  }

  toText(): string {
    const rows: string[] = [];
    for (let y = 0; y < MORIA_ROWS; y++) {
      let row = "";
      for (let x = 0; x < MORIA_COLS; x++)
        row += String.fromCharCode(this.cells[y * MORIA_COLS + x]!);
      rows.push(row);
    }
    return rows.join("\n");
  }
}

