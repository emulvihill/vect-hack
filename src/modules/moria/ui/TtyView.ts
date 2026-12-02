import { KeyQueue } from "../../../backplane/keyQueue";
import { appendMessage } from "../../../ui/hud/messageLog";
import { segmentGrid, TermPanel } from "../../../ui/hud/termPanel";
import { MoriaGrid, SIDEBAR_COLS, SIDEBAR_ROWS, SIDEBAR_TOP } from "../grid";
import { mapKey } from "../keys";
import { OVERLAY } from "../mapRecords";
import { MORIA_COLS, type MoriaEvent, type MoriaInputContext, type MoriaKeyMode } from "../protocol";
import type { MoriaHandler } from "../session";

const FRAME_FALLBACK_MS = 32;
// The map's cells are glyphs: never translated.
const MAP = { x: SIDEBAR_COLS, y: SIDEBAR_TOP, w: MORIA_COLS - SIDEBAR_COLS, h: SIDEBAR_ROWS };

export class TtyView implements MoriaHandler {
  private grid = new MoriaGrid();
  private keys = new KeyQueue<number>();
  private pending = false;
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private context: MoriaInputContext = "literal";
  private mode: MoriaKeyMode = "original";
  private readonly panel: TermPanel;
  private overlay = true;
  private readonly keydown = (event: KeyboardEvent) => this.onKey(event);

  constructor() {
    const stage = document.getElementById("stage")!;
    stage.classList.add("text-mode");
    const $map = document.createElement("div");
    $map.id = "map";
    this.panel = new TermPanel($map);
    stage.appendChild($map);
    document.addEventListener("keydown", this.keydown);
  }

  handle(ev: MoriaEvent): void {
    if (ev.name === "frame") this.grid.frame(ev.cells, ev.x, ev.y);
    if (ev.name === "state") this.overlay = ev.state.overlay !== OVERLAY.NONE;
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
      this.panel.write(segmentGrid(this.grid.rows(), this.overlay ? undefined : MAP), cursor.x, cursor.y);
    };
    this.timer = setTimeout(render, FRAME_FALLBACK_MS);
    if (typeof requestAnimationFrame === "function") this.frame = requestAnimationFrame(render);
  }
}
