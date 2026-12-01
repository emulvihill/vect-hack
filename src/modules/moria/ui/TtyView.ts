import { KeyQueue } from "../../../backplane/keyQueue";
import { appendMessage } from "../../../ui/hud/messageLog";
import { segmentRow, TermPanel } from "../../../ui/hud/termPanel";
import { MoriaGrid, SIDEBAR_COLS, SIDEBAR_ROWS, SIDEBAR_TOP } from "../grid";
import { mapKey } from "../keys";
import { OVERLAY } from "../mapRecords";
import type { MoriaEvent, MoriaInputContext, MoriaKeyMode } from "../protocol";
import type { MoriaHandler } from "../session";

const FRAME_FALLBACK_MS = 32;

export class TtyView implements MoriaHandler {
  private grid = new MoriaGrid();
  private keys = new KeyQueue<number>();
  private pending = false;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private context: MoriaInputContext = "literal";
  private mode: MoriaKeyMode = "original";
  private $map: HTMLElement;
  private readonly panel: TermPanel;
  private mapShown = false;
  private readonly keydown = (event: KeyboardEvent) => this.onKey(event);

  constructor() {
    const stage = document.getElementById("stage")!;
    stage.classList.add("text-mode");
    this.$map = document.createElement("div");
    this.$map.id = "map";
    this.panel = new TermPanel(this.$map);
    stage.appendChild(this.$map);
    document.addEventListener("keydown", this.keydown);
  }

  handle(ev: MoriaEvent): void {
    if (ev.name === "frame") this.grid.frame(ev.cells, ev.x, ev.y);
    if (ev.name === "state") this.mapShown = ev.state.overlay === OVERLAY.NONE;
    this.scheduleRender();
  }

  onNotice(text: string): void {
    const messages = document.getElementById("messages");
    if (messages) appendMessage(messages, text);
  }

  async nextKey(
    wait: boolean,
    context: MoriaInputContext,
    mode: MoriaKeyMode,
  ): Promise<number | null> {
    this.context = context;
    this.mode = mode;
    try {
      return await this.keys.next(wait);
    } finally {
      this.context = "literal";
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    document.removeEventListener("keydown", this.keydown);
    // The listener above was the only thing that could ever push, so a wait
    // parked on nextKey would never settle (vect-hack-a8r).
    this.keys.cancel();
    if (this.frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.pending = false;
  }

  private onKey(event: KeyboardEvent): void {
    const key = mapKey(event, this.context, this.mode);
    if (key === null) return;
    event.preventDefault();
    this.keys.push(key);
  }

  private scheduleRender(): void {
    if (this.pending || this.disposed) return;
    this.pending = true;
    const render = () => {
      if (!this.pending || this.disposed) return;
      this.pending = false;
      clearTimeout(this.timer);
      if (this.frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
      this.frame = 0;
      const { cursor } = this.grid;
      // Map cells are glyphs: never translated.
      this.panel.write(this.grid.rows().map((row, y) =>
        !this.mapShown || y < SIDEBAR_TOP || y >= SIDEBAR_TOP + SIDEBAR_ROWS
          ? segmentRow(row, 0, row.length)
          : [...segmentRow(row, 0, SIDEBAR_COLS), ...segmentRow(row, SIDEBAR_COLS, row.length, false)]), cursor.x, cursor.y);
    };
    this.timer = setTimeout(render, FRAME_FALLBACK_MS);
    if (typeof requestAnimationFrame === "function") this.frame = requestAnimationFrame(render);
  }
}
