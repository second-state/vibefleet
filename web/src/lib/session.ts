/**
 * One terminal window: a raw WebSocket to vibefleet's `/term/<sid>`.
 *
 * The socket carries pure terminal bytes — vibefleet attaches
 * `herdr terminal attach` for us and herdr repaints the full screen on
 * connect/resize, so there is no baseline protocol; bytes are simply appended
 * to xterm in order. Input goes back as binary frames; resize is a small
 * text frame.
 */

import { Terminal, FitAddon } from "@nimbleterminal/ntwebterm";
import { get, writable, type Writable } from "svelte/store";
import { loadTerminalFonts, SYSTEM_FONT_FAMILY, TERM_FONT_FAMILY, TERM_FONT_SIZE, TERM_PRESETS } from "./theme";
import { appearance, getAppearance } from "./appearance";
import { stickyMods, applyModsToTyped } from "./mods";
import { t } from "./i18n";

const SYNC_DEBOUNCE_MS = 200;

export type SessionStatus = "connecting" | "live" | "ended" | "error";

/** Small transient toast at the top of the screen. */
export function showToast(text: string, ok = true) {
  const old = document.getElementById("vibefleet-copied-toast");
  old?.remove();
  const el = document.createElement("div");
  el.id = "vibefleet-copied-toast";
  el.textContent = text;
  el.style.cssText =
    "position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:9999;" +
    `background:${ok ? "#1f2233" : "#7f1d1d"};color:${ok ? "#cbd5e1" : "#fecaca"};` +
    "border:1px solid #334155;border-radius:8px;" +
    "padding:6px 14px;font-size:12px;box-shadow:0 6px 24px rgba(0,0,0,.45);" +
    "opacity:0;transition:opacity .15s";
  document.body.appendChild(el);
  requestAnimationFrame(() => (el.style.opacity = "1"));
  setTimeout(() => {
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 200);
  }, ok ? 1100 : 2600);
}

/** Small toast reporting the copy-on-selection outcome. */
export function showCopiedToast(ok: boolean, msg: string) {
  showToast(ok ? get(t)("copiedToast") : `${get(t)("copyFailed")}: ${msg}`, ok);
}

/** Copy text to the clipboard: async clipboard API with the legacy
 *  execCommand fallback (insecure http contexts have no clipboard API). */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) throw new Error("execCommand copy returned false");
}

export class TerminalSession {
  readonly prefix: string; // kept for compatibility: the herdr terminal id
  readonly term: Terminal;
  readonly fitAddon: FitAddon;

  readonly status: Writable<SessionStatus> = writable("connecting");
  /** Current terminal grid size, mirrored from the last fit/sync. */
  readonly size: Writable<{ cols: number; rows: number }> = writable({ cols: 80, rows: 24 });

  /** True while the program is on the alternate screen (vim, less, TUI
   *  agents…) — DECSET 1049/1047/47 seen on the stream. Drives the header
   *  alt-screen marker. */
  readonly altScreen: Writable<boolean> = writable(false);
  private set_status(v: SessionStatus) { this.statusValue = v; this.status.set(v); }

  private ws: WebSocket | null = null;
  private gatewayUrl: string;
  private attached = false;
  private ready = false;
  private unsubscribeAppearance?: () => void;
  private closed = false;
  /** Mouseup listener for copy-on-selection; removed in close(). */
  #copyOnMouseUp: () => void = () => {};
  private cols = 80;
  private rows = 24;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  /** Input typed while the socket was connecting; flushed on open. */
  #pendingInput: string[] = [];

  /** Current stream status as a plain value (mirror of the store). */
  private statusValue: SessionStatus = "connecting";

  constructor(prefix: string, gatewayUrl: string) {
    this.prefix = prefix;
    this.gatewayUrl = gatewayUrl.replace(/\/ws\/?$/i, ""); // base for /term/
    this.term = new Terminal({
      fontFamily: getAppearance().terminalFont === "system" ? SYSTEM_FONT_FAMILY : TERM_FONT_FAMILY,
      fontSize: TERM_FONT_SIZE,
      theme: this.#resolvedTheme(),
      renderer: "auto",
      allowTransparency: true,
      cursorBlink: true,
      scrollback: 2000,
    });
    // Shift+drag select → clipboard once on mouse release (xterm core has no
    // copy-on-selection option), with a small toast reporting the outcome.
    // navigator.clipboard only exists in secure contexts (https/localhost);
    // on http:// LAN access, fall back to the legacy execCommand path, which
    // works inside a user gesture.
    this.#copyOnMouseUp = () => {
      const sel = this.term.getSelection();
      if (!sel) return;
      copyTextToClipboard(sel)
        .then(() => showCopiedToast(true, ""))
        .catch((e) => showCopiedToast(false, String(e)));
    };
    document.addEventListener("mouseup", this.#copyOnMouseUp);

    this.fitAddon = new FitAddon();
    this.term.loadAddon(this.fitAddon);
    this.term.onData((data) => this.#onData(data));
    this.term.buffer.onBufferChange((buffer) => {
      this.altScreen.set(buffer.type === "alternate");
    });
    // Plain PageUp / PageDown share the wheel's #page entry: on the main
    // screen they scroll xterm's own scrollback instead of being forwarded.
    // Checked at keydown time — the buffer check reads xterm's live state,
    // so a program switching buffers is picked up instantly.
    this.term.attachCustomKeyEventHandler((ev) => {
      // ntwebterm returns true for handled keys (opposite of xterm.js).
      if (ev.type !== "keydown") return false;
      const up = ev.key === "PageUp" ? true : ev.key === "PageDown" ? false : null;
      if (up === null || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return false;
      this.page(up);
      return true;
    });
  }

  /** Attach the terminal to a DOM element and open the stream. `deferred`
   *  (restored-from-layout windows): render the terminal but stay
   *  disconnected — status lands on "ended", whose mask reconnects. */
  async attach(el: HTMLElement, deferred = false) {
    if (this.attached || this.closed) return;
    this.attached = true;
    try {
      if (getAppearance().terminalFont !== "system") await loadTerminalFonts();
      if (this.closed) return;
      await this.term.open(el);
    } catch (error) {
      if (!this.closed) {
        console.error("ntwebterm open failed", error);
        this.set_status("ended");
      }
      return;
    }
    if (this.closed) return;
    this.ready = true;
    let currentTheme: string | undefined;
    this.unsubscribeAppearance = appearance.subscribe(({ theme, terminalFont }) => {
      if (currentTheme !== theme) {
        currentTheme = theme;
        this.term.options.theme = this.#resolvedTheme();
      }
      const family = terminalFont === "system" ? SYSTEM_FONT_FAMILY : TERM_FONT_FAMILY;
      if (this.term.options.fontFamily !== family) void this.#switchFont(family);
    });
    this.fit();
    if (deferred) {
      this.set_status("ended"); // shows the click-to-reconnect mask
      return;
    }
    this.#open();
  }

  #open(reconnecting = false) {
    // The header's debounced size can lag behind the actual terminal grid.
    const { cols, rows } = this.term;
    const ws = new WebSocket(
      `${this.gatewayUrl}/term/${encodeURIComponent(this.prefix)}?cols=${cols}&rows=${rows}`,
    );
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.set_status("live");
      // Fresh attach: the repaint that follows is plain screen content, so
      // any alt-screen state from a previous connection no longer applies.
      // A program still on the alt screen re-sends its own DECSET.
      this.altScreen.set(false);
      this.fit();
      const { renderer, cols: currentCols, rows: currentRows } = this.term;
      if (reconnecting && renderer) {
        // A backgrounded browser can reset the canvas transform. fit() skips
        // unchanged grids, so restore the backing store before the PTY repaint.
        try {
          renderer.resize(currentCols, currentRows);
          renderer.invalidate();
        } catch (error) {
          // GPU recovery may still be in progress. Do not block queued input.
          console.warn("Terminal renderer reset failed", error);
        }
      }
      this.cols = currentCols;
      this.rows = currentRows;
      this.size.set({ cols: currentCols, rows: currentRows });
      // A fit during CONNECTING may have updated the header but not the PTY.
      if (reconnecting || currentCols !== cols || currentRows !== rows) {
        ws.send(JSON.stringify({ cols: currentCols, rows: currentRows }));
      }
      // Flush input typed while the socket was connecting.
      if (this.#pendingInput.length) {
        const blob = this.#pendingInput.join("");
        this.#pendingInput = [];
        this.#sendInput(blob);
      }
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.term.write(new Uint8Array(ev.data));
      }
      // Text frames carry no stream data (attach failures just close below).
    };
    ws.onclose = () => {
      // A lost gateway and a closed pane both land here; the ⟳ in the window
      // header (reopen) is the way back — no automatic retries.
      if (this.statusValue !== "error") this.set_status("ended");
    };
    ws.onerror = () => this.set_status("error");
  }

  /** Fit the terminal to its container; notifies the gateway on change. */
  fit() {
    if (!this.ready) return;
    try {
      this.fitAddon.fit();
    } catch {
      /* container not measurable */
    }
    this.#syncSoon();
  }

  #syncSoon() {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      const { cols, rows } = this.term;
      if (cols === this.cols && rows === this.rows) return;
      this.cols = cols;
      this.rows = rows;
      this.size.set({ cols, rows });
      // onopen reconciles any grid change during the handshake.
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ cols, rows }));
      }
    }, SYNC_DEBOUNCE_MS);
  }

  /** Send raw bytes (keyboard input / keybar), bypassing xterm's onData. */
  sendRaw(data: string) {
    this.#sendInput(data);
  }

  async #switchFont(family: string) {
    if (family === TERM_FONT_FAMILY) {
      await loadTerminalFonts();
      // The pane may have closed or switched back during the download.
      if (this.closed || getAppearance().terminalFont === "system") return;
    }
    this.term.options.fontFamily = family;
    this.fit();
  }

  /** TermWindow paints the entire background, including the fit margins.
   *  Keep the canvas transparent so the opacity slider works live. */
  #resolvedTheme() {
    const a = getAppearance();
    const preset = TERM_PRESETS[a.theme] ?? TERM_PRESETS["tokyo-night"];
    return { ...preset.theme, background: "#00000000" };
  }

  /** Scroll the pane via PageUp/PageDown (reaches the running app). */
  scroll(up: boolean) {
    this.#sendInput(up ? "\x1b[5~" : "\x1b[6~");
  }

  /** PageUp/PageDown semantics shared by the keyboard and the wheel: on the
   *  alternate screen forward the sequence (the program owns paging); on
   *  the main screen nothing behind the pane may act on it (hc has no
   *  pager), so scroll xterm's own scrollback half a page instead. */
  page(up: boolean) {
    if (this.term.buffer.active.type === "alternate") {
      this.#sendInput(up ? "\x1b[5~" : "\x1b[6~");
    } else {
      this.term.scrollLines((up ? -1 : 1) * Math.round((this.term.rows - 1) / 2));
    }
  }

  /** Scroll by n lines via arrow keys (n > 0 = down, n < 0 = up). */
  scrollLines(n: number) {
    const count = Math.min(Math.abs(Math.round(n)), 10);
    if (count === 0) return;
    this.#sendInput((n < 0 ? "\x1b[A" : "\x1b[B").repeat(count));
  }

  /** Tear down: close the socket (the gateway kills its attach). */
  close() {
    this.closed = true;
    this.unsubscribeAppearance?.();
    this.ready = false;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    document.removeEventListener("mouseup", this.#copyOnMouseUp);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.term.dispose();
  }

  /** Re-open the terminal stream after a disconnect (fresh attach). */
  reopen() {
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.set_status("connecting");
    this.fit();
    this.#open(true);
  }

  /** Apply held modifiers to each input until toggled off. */
  #onData(data: string) {
    const m = get(stickyMods);
    if (m.ctrl || m.alt || m.shift) {
      this.#sendInput(applyModsToTyped(data, m));
    } else {
      this.#sendInput(data);
    }
  }

  #sendInput(data: string) {
    // If the normal buffer is scrolled back, any real input should return to
    // the live prompt first. Alternate-screen programs (vim, less, etc.) own
    // their viewport and must keep receiving input without this adjustment.
    const buffer = this.term.buffer.active;
    if (buffer.type === "normal" && buffer.viewportY > 0) {
      this.term.scrollToBottom();
    }
    if (this.ws?.readyState !== WebSocket.OPEN) {
      // Still connecting: queue so nothing typed during a reconnect is lost.
      if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
        this.#pendingInput.push(data);
        if (this.#pendingInput.length > 64) this.#pendingInput.shift();
      }
      return;
    }
    this.ws.send(new TextEncoder().encode(data));
  }
}
