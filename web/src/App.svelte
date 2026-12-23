<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import { fly } from "svelte/transition";
  import { cubicOut } from "svelte/easing";
  import ConnectBar from "./components/ConnectBar.svelte";
  import Canvas from "./components/Canvas.svelte";
  let headerSize: DOMRectReadOnly | undefined;
  import SessionDrawer from "./components/SessionDrawer.svelte";
  import FileDrawer from "./components/FileDrawer.svelte";
  import Keybar from "./components/Keybar.svelte";
  import Splash from "./components/Splash.svelte";
  import {
    canvasOnly,
    windows,
    focusPrefix,
    getSession,
    centerCameraOn,
    drawerKbd,
    drawerSel,
    drawerRows,
    drawerOpen,
    openWindow,
    filesKbd,
    filesOpen,
    filesDir,
    openImageWindow,
    centerAnchorPane,
    splashDone,
    settingsOpen,
  } from "./lib/canvas";
  import { connection } from "./lib/connection";
  import { showToast } from "./lib/session";
  import { t } from "./lib/i18n";

  // Two-finger TAP anywhere toggles canvas mode: quick (≤350ms) and still
  // (≤12px per finger). A pinch moves — it cancels the tap instead of
  // flipping the mode.
  //
  // In canvas mode the arrow keys focus the nearest window in that direction
  // (falling back to centering the focused window when no neighbor exists).
  const capabilities = connection.capabilities;
  $: if (!$capabilities.terminal) {
    drawerOpen.set(false);
    drawerKbd.set(false);
  }
  $: if (!$capabilities.files) {
    filesOpen.set(false);
    filesKbd.set(false);
  }

  onMount(() => {
    let down: { t: number; pts: Map<number, number[]> } | null = null;
    const MAX_MS = 350;
    const MAX_MOVE = 12;

    /** Exiting canvas mode: give browser focus back to the terminal that was
     *  focused before, so typing works immediately. 50ms: a freshly opened
     *  window (drawer Enter) needs a beat to finish mounting. */
    function refocusFocusedTerm() {
      const prefix = get(focusPrefix);
      const s = prefix ? getSession(prefix) : undefined;
      setTimeout(() => s?.term.textarea?.focus(), 50);
    }
    function toggleCanvasMode() {
      canvasOnly.update((v) => !v);
      if (get(canvasOnly)) {
        // entering: focus the canvas fabric itself — it "wakes" to receive
        // keys (arrows pan) and the terminal textarea releases focus
        (document.querySelector("[data-canvas-fabric]") as HTMLElement | null)?.focus();
      } else {
        refocusFocusedTerm();
      }
    }

    const onPanKey = (e: KeyboardEvent) => {
      // Ctrl+B anywhere toggles canvas mode.
      if (
        e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey &&
        (e.key === "b" || e.key === "B")
      ) {
        e.preventDefault(); // don't leak ^B into the focused terminal
        toggleCanvasMode();
        return;
      }
      // Enter with a disconnected focused pane → reconnect it (same as the
      // ⟳ button / the click-to-reconnect mask). Normal mode only; in canvas
      // mode Enter keeps its "leave canvas mode" meaning.
      if (e.key === "Enter" && !get(canvasOnly)) {
        const prefix = get(focusPrefix);
        const s = prefix ? getSession(prefix) : null;
        if (s) {
          const st = get(s.status);
          if (st === "ended" || st === "error") {
            e.preventDefault();
            s.reopen();
            return;
          }
        }
      }
      if (!get(canvasOnly)) return;
      // Typing in a field (menu inputs, gateway URL) must never trigger the
      // single-letter shortcuts — a path like ".mp4" contains an m.
      const tgt = e.target as HTMLElement | null;
      if (
        tgt &&
        (tgt.tagName === "INPUT" ||
          tgt.tagName === "TEXTAREA" ||
          tgt.tagName === "SELECT" ||
          tgt.isContentEditable)
      ) {
        return;
      }
      // Enter in canvas mode → back to normal (terminals operable again).
      if (e.key === "Enter" && !get(drawerKbd)) {
        e.preventDefault();
        canvasOnly.set(false);
        refocusFocusedTerm();
        return;
      }
      // e → sessions drawer cycle: closed → open+focused → closed.
      if ($capabilities.terminal && (e.key === "e" || e.key === "E")) {
        e.preventDefault();
        if (get(drawerKbd)) {
          drawerKbd.set(false);
          drawerOpen.set(false);
        } else {
          drawerOpen.set(true);
          drawerKbd.set(true);
          filesKbd.set(false);
          filesOpen.set(false); // drawers are mutually exclusive
          const rows = get(drawerRows);
          if (!get(drawerSel) || !rows.includes(get(drawerSel)!)) {
            drawerSel.set(rows[0] ?? null);
          }
        }
        return;
      }
      // f → files drawer cycle: closed → open+focused → closed.
      if ($capabilities.files && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        if (get(filesKbd)) {
          filesKbd.set(false);
          filesOpen.set(false);
        } else {
          filesOpen.set(true);
          filesKbd.set(true);
          drawerKbd.set(false);
          drawerOpen.set(false); // drawers are mutually exclusive
        }
        return;
      }
      // m → settings menu toggle (opens in its remembered form).
      if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        settingsOpen.update((v) => !v);
        return;
      }
      // files drawer keyboard mode: Escape exits focus mode (drawer stays).
      if (e.key === "Escape" && get(filesKbd)) {
        filesKbd.set(false);
        e.preventDefault();
        return;
      }
      // files drawer keyboard mode: its own listener owns the keys
      if (get(filesKbd) && get(filesOpen)) return;
      // drawer keyboard mode: j/k/arrows navigate, Enter opens.
      if (get(drawerKbd) && get(drawerOpen)) {
        const rows = get(drawerRows);
        const idx = rows.indexOf(get(drawerSel) ?? "");
        const move = (d: number) => {
          if (!rows.length) return;
          drawerSel.set(rows[Math.min(rows.length - 1, Math.max(0, (idx === -1 ? 0 : idx) + d))]);
        };
        if (e.key === "ArrowDown" || e.key === "j") {
          e.preventDefault();
          move(1);
          return;
        }
        if (e.key === "ArrowUp" || e.key === "k") {
          e.preventDefault();
          move(-1);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const sel = get(drawerSel);
          // attach onto the canvas; session (drawer kbd) mode persists so
          // more sessions can be attached without leaving the drawer
          if (sel) openWindow(sel);
          return;
        }
        if (e.key === "Escape") {
          drawerKbd.set(false);
          e.preventDefault();
          return;
        }
      }
      const dir: "left" | "right" | "up" | "down" | null =
        e.key === "ArrowLeft" || e.key === "h" ? "left"
        : e.key === "ArrowRight" || e.key === "l" ? "right"
        : e.key === "ArrowUp" || e.key === "k" ? "up"
        : e.key === "ArrowDown" || e.key === "j" ? "down"
        : null;
      if (!dir) return;
      e.preventDefault();
      const wins = get(windows);
      let cur = get(focusPrefix);
      let c = cur ? wins.get(cur) : undefined;
      if (!c) {
        // Nothing focused yet (fresh load, canvas just opened): anchor on the
        // pane at the viewport center and focus it, so the first arrow press
        // already works.
        const anchor = centerAnchorPane();
        if (!anchor) return;
        cur = anchor.prefix;
        c = anchor.rect;
        focusPrefix.set(cur);
      }
      let bestKey: string | null = null;
      let bestScore = Infinity;
      for (const [key, r] of wins) {
        if (key === cur) continue;
        // primary = the gap between the facing EDGES along the direction of
        // travel (candidate near edge − current far edge). Measuring from the
        // candidate's center would penalize wide panes whose center is pushed
        // far away, letting an overlapping pane "behind" the edge win.
        const primary =
          dir === "left" ? c.x - (r.x + r.w)
          : dir === "right" ? r.x - (c.x + c.w)
          : dir === "up" ? c.y - (r.y + r.h)
          : r.y - (c.y + c.h);
        const perpGap = dir === "left" || dir === "right"
          ? Math.max(0, Math.max(c.y, r.y) - Math.min(c.y + c.h, r.y + r.h))
          : Math.max(0, Math.max(c.x, r.x) - Math.min(c.x + c.w, r.x + r.w));
        if (primary < -40) continue; // mostly behind us — not a neighbor
        const score = Math.max(primary, 0) + perpGap * 2 + (Math.abs(primary) + Math.abs(perpGap)) * 0.1;
        if (score < bestScore) {
          bestScore = score;
          bestKey = key;
        }
      }
      if (bestKey) {
        focusPrefix.set(bestKey);
        // center the newly focused window so focus is always visible
        centerCameraOn(wins.get(bestKey)!);
        return;
      }
      // no neighbor in that direction: center the focused window
      centerCameraOn(c);
    };
    document.addEventListener("keydown", onPanKey, { capture: true });

    const start = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        // preventDefault keeps the browser from claiming the tap (otherwise
        // it sends touchcancel and we never see the touchend)
        e.preventDefault();
        down = { t: Date.now(), pts: new Map([...e.touches].map((t) => [t.identifier, [t.clientX, t.clientY]])) };
      } else {
        down = null; // one finger, or 3+ — not a two-finger tap
      }
    };
    const move = (e: TouchEvent) => {
      if (!down) return;
      for (const t of e.touches) {
        const p = down.pts.get(t.identifier);
        if (p && Math.hypot(t.clientX - p[0], t.clientY - p[1]) > MAX_MOVE) {
          down = null; // moving: it's a pinch/pan, not a tap
          return;
        }
      }
    };
    const end = (e: TouchEvent) => {
      if (!down) return;
      if (e.touches.length > 0) return; // one finger lifted, the other still down
      const tapped = Date.now() - down.t < MAX_MS;
      down = null;
      if (tapped) {
        e.preventDefault(); // suppress the synthetic click on whatever was tapped
        toggleCanvasMode();
      }
    };
    document.addEventListener("touchstart", start, { capture: true, passive: false });
    document.addEventListener("touchmove", move, { capture: true });
    document.addEventListener("touchend", end, { capture: true, passive: false });
    document.addEventListener("touchcancel", () => (down = null), { capture: true });

    // Pasted images go to the file drawer's current dir and open on the
    // canvas. Text pastes are left alone — terminals handle those.
    const onPaste = (e: ClipboardEvent) => {
      if (!$capabilities.files) return;
      const imgItem = [...(e.clipboardData?.items ?? [])].find((i) =>
        i.type.startsWith("image/"),
      );
      if (!imgItem) return; // text or nothing: not ours
      e.preventDefault();
      const file = imgItem.getAsFile();
      if (!file) return;
      const ext = imgItem.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, "0");
      const name = `paste-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.${ext}`;
      const dir = get(filesDir);
      const target = dir ? (dir.endsWith("/") ? dir + name : `${dir}/${name}`) : name;
      fetch(`${connection.apiBase}/api/file?path=${encodeURIComponent(target)}`, {
        method: "PUT",
        body: file,
      })
        .then(async (r) => {
          const body = await r.json();
          if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
          // The gateway echoes the resolved ABSOLUTE path — use it so the
          // image window (and its copy-path button) shows the real location.
          const abs = typeof body?.path === "string" && body.path ? body.path : target;
          showToast(get(t)("pasteToast", { p: abs }));
          openImageWindow(abs);
        })
        .catch((err) => showToast(String(err), false));
    };
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("keydown", onPanKey, { capture: true });
      document.removeEventListener("touchstart", start, { capture: true });
      document.removeEventListener("touchmove", move, { capture: true });
      document.removeEventListener("touchend", end, { capture: true });
      document.removeEventListener("paste", onPaste);
    };
  });
</script>

<!-- Safe-area padding keeps content out of notches and the home indicator
     when launched fullscreen from a home-screen icon; zero in a normal
     browser tab. The canvas fills the whole padded box and the header floats
     over it, so glass frosts windows sliding underneath. -->
<div
  class="fixed inset-0 text-slate-200 select-none"
  style:padding="env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)"
>
  <div class="relative h-full">
    <Canvas headerHeight={headerSize?.height ?? 0} />
    {#if $capabilities.terminal}<SessionDrawer />{/if}
    {#if $capabilities.files}<FileDrawer />{/if}
    <!-- Keybar floats just below the focused terminal window (fixed, so the
         canvas never scales it). -->
    <Keybar />
  </div>
  <!-- Header slides down once the splash has cleared (or right away when
       no splash is set) — the canvas shows before it by design. -->
  {#if $splashDone}
    <div
      class="absolute inset-x-0 top-0 z-30"
      bind:contentRect={headerSize}
      style:padding-top="env(safe-area-inset-top)"
      transition:fly={{ y: -64, duration: 450, delay: 80, easing: cubicOut }}
    >
      <ConnectBar />
    </div>
  {/if}
  <!-- Splash animation over everything while it plays (once per load) -->
  <Splash />
</div>
