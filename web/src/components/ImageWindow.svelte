<script lang="ts">
  import {
    windows,
    focusPrefix,
    moveWindow,
    snapWindow,
    closeWindow,
    canvasOnly,
    openImageWindow,
  } from "../lib/canvas";
  import { nativePointerDown, stopNative } from "../lib/actions";
  import { connection } from "../lib/connection";
  import { setAppearance, appearance } from "../lib/appearance";
  import { t } from "../lib/i18n";
  import { copyTextToClipboard, showCopiedToast } from "../lib/session";
  import { onDestroy } from "svelte";

  export let path: string; // full file path (without the "img:" key prefix)
  export let zoom = 1;
  /** In-memory image (terminal screenshots): overrides path/url. */
  export let blob: { name: string; url: string } | null = null;
  /** Window key override for blob windows ("blob:..."). */
  export let winKey: string | null = null;

  $: rect = $windows.get(key());
  $: focused = $focusPrefix === key();
  $: name = blob?.name || path.split("/").pop() || path;
  // bust re-fetches from the gateway on ⟳ (screenshots/blob windows have
  // nothing to reload — the ⟳ only shows for file-backed images).
  let bust = 0;
  $: url =
    blob?.url ??
    `${connection.apiBase}/api/file?path=${encodeURIComponent(path)}${bust ? `&t=${bust}` : ""}`;

  function key() {
    return winKey ?? "img:" + path;
  }

  function reload() {
    if (!blob) bust = Date.now();
  }

  // --- ✍ annotate: hand-rolled editor on fabric.js. The fabric canvas IS
  //     the display — the image goes in as a fixed background object sized
  //     to fit the window, annotations are ordinary fabric objects on top,
  //     and 完成 exports the whole canvas back at natural resolution via
  //     toDataURL's multiplier (no separate burning step). File-backed
  //     images are PUT back to the gateway; blob copies stay in-window
  //     (⇩ exports them). ---
  let stageEl: HTMLDivElement; // measured for fit-to-window sizing
  let fabricEl: HTMLCanvasElement;
  let canvas: import("fabric").Canvas | null = null;
  /** The fabric namespace, captured by openAnno — the handlers below run
   *  outside its scope and need it for instanceof checks / constructors. */
  let F: FabricNS | null = null;
  let annotating = false;
  /** Contextual color palette, shown left of the selected annotation
   *  (stage-local coordinates). */
  let annoColorBar: { x: number; y: number } | null = null;
  let annotated: string | null = null;
  let saving = false;
  let tool: "select" | "rect" | "ellipse" | "arrow" | "text" | "crop" = "select";
  /** Annotation colors — screenshot-friendly presets, active one rings. */
  const PALETTE = ["#f43f5e", "#f59e0b", "#22c55e", "#3b82f6", "#ffffff"];
  let ink = PALETTE[0];
  /** Toolbar element + top of the active tool's button — the pop-out ink
   *  column hangs to the toolbar's left, aligned with the active tool. */
  let toolbarEl: HTMLElement | null = null;
  let toolColTop = 0;
  function measureToolCol() {
    requestAnimationFrame(() => {
      const b = toolbarEl?.querySelector(`button[data-tool="${tool}"]`) as HTMLElement | null;
      if (b) toolColTop = b.offsetTop;
    });
  }

  type FabricNS = typeof import("fabric");

  /** The 6%-alpha tint used as shape fill for an ink color. */
  function inkFill(c: string) {
    const n = parseInt(c.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.08)`;
  }

  /** Set the drawing ink; recolors the active annotation so a color tap
   *  doubles as a "recolor selection" action. */
  function setInk(c: string) {
    ink = c;
    const ao = canvas?.getActiveObject();
    if (!ao || !F) return;
    const apply = (o: import("fabric").Object): void => {
      if (o instanceof F.Group || o instanceof F.ActiveSelection) {
        o.getObjects().forEach(apply);
      } else if (o instanceof F.Triangle) {
        o.set({ fill: c });
      } else if (o instanceof F.IText) {
        o.set({ fill: c });
      } else if (o instanceof F.Rect || o instanceof F.Ellipse) {
        o.set({ stroke: c, fill: inkFill(c) });
      } else if ("stroke" in o) {
        o.set({ stroke: c });
      }
      // Changing a child inside a Group does not invalidate the group's
      // render cache — without this the recolor never shows (arrows).
      o.dirty = true;
    };
    apply(ao);
    canvas?.requestRenderAll();
  }

  async function openAnno() {
    if (annotating || saving) return;
    annotating = true; // mounts the stage before the import lands
    try {
      const fabric: FabricNS = await import("fabric");
      F = fabric;
      await new Promise((r) => requestAnimationFrame(r)); // stage measured
      const dw = Math.max(80, Math.min(stageEl.clientWidth, 1600));
      const dh = Math.max(60, Math.min(stageEl.clientHeight, 1200));
      const fcanvas = new fabric.Canvas(fabricEl, {
        width: dw,
        height: dh,
        preserveObjectStacking: true,
        selection: true,
        targetFindTolerance: 4, // grabbing handles that sit on a bbox edge
      });
      canvas = fcanvas;
      const img = await fabric.FabricImage.fromURL(annotated ?? url);
      const s = Math.min(dw / (img.width || dw), dh / (img.height || dh));
      img.set({
        // fabric v7 defaults new objects to CENTER origin — everything in
        // this editor is written with top-left semantics, so pin it.
        originX: "left",
        originY: "top",
        scaleX: s,
        scaleY: s,
        left: (dw - (img.width || dw) * s) / 2,
        top: (dh - (img.height || dh) * s) / 2,
        selectable: false,
        evented: false,
      });
      fcanvas.add(img);
      fcanvas.requestRenderAll();
      pushUndo();
      // A drag on empty canvas sweeps a selection rect that picks up every
      // intersecting object — selectable:false only guards direct clicks,
      // so the background image would join multi-selections and get moved
      // / stretched with them. Rebuild the selection without it.
      const stripBackground = () => {
        const ao = fcanvas.getActiveObject();
        if (!ao || ao.selectable) return; // single object: image can't be it
        const keep = ao.getObjects().filter((o) => o.selectable);
        if (keep.length === ao.getObjects().length) return;
        fcanvas.discardActiveObject();
        if (keep.length === 1) fcanvas.setActiveObject(keep[0]);
        else if (keep.length > 1) fcanvas.setActiveObject(new fabric.ActiveSelection(keep));
        fcanvas.requestRenderAll();
      };
      /** Contextual palette position: a column hanging off the selected
       *  annotation's left edge (canvas coords → stage coords via the
       *  canvas element's offset inside the stage). */
      const updateColorBar = () => {
        if (tool === "crop") {
          annoColorBar = null; // the pending crop region is not an annotation
          return;
        }
        const ao = fcanvas.getActiveObject();
        if (!ao) {
          annoColorBar = null;
          return;
        }
        const br = ao.getBoundingRect();
        annoColorBar = {
          x: Math.max(0, fabricEl.offsetLeft + br.left - 40),
          y: Math.max(0, fabricEl.offsetTop + br.top + br.height / 2 - 66),
        };
      };
      fcanvas.on("selection:created", () => {
        stripBackground();
        updateColorBar();
      });
      fcanvas.on("selection:updated", () => {
        stripBackground();
        updateColorBar();
      });
      fcanvas.on("selection:cleared", () => (annoColorBar = null));
      fcanvas.on("object:modified", (opt) => {
        const o = opt.target;
        // fabric stretches text objects visually when their handles are
        // dragged — convert that into a font-size change instead so glyphs
        // never distort.
        if (o && o instanceof fabric.IText && (o.scaleX !== 1 || o.scaleY !== 1)) {
          const fs = Math.max(8, Math.round(o.fontSize * o.scaleY));
          o.set({ fontSize: fs, scaleX: 1, scaleY: 1 });
          o.initDimensions();
        }
        pushUndo();
        updateColorBar(); // moved / resized → palette follows
      });
      fcanvas.on("editing:exited", () => {
        // Drop text objects that were placed but never got content.
        const t = fcanvas.getActiveObject();
        const empties = fcanvas.getObjects().filter(
          (o) => o instanceof fabric.IText && !String((o as fabric.IText).text).trim(),
        );
        if (empties.length) {
          empties.forEach((o) => fcanvas.remove(o));
          fcanvas.requestRenderAll();
        } else if (!t) pushUndo();
      });
      fcanvas.on("mouse:down", (opt) => onDown(fabric, fcanvas, opt));
      fcanvas.on("mouse:move", (opt) => onMove(fcanvas, opt));
      fcanvas.on("mouse:up", (opt) => onUp(fcanvas, opt));
      // the crop mask hole follows the region as it is dragged / handle-scaled
      fcanvas.on("object:moving", (opt) => {
        if (opt.target === cropRect) updateCropMask();
      });
      fcanvas.on("object:scaling", (opt) => {
        if (opt.target === cropRect) updateCropMask();
      });
      window.addEventListener("keydown", onKey);
    } catch (e) {
      annotating = false;
      showCopiedToast(false, String(e));
    }
  }

  /** Draw gesture state (rect/ellipse/arrow all drag-draw). */
  let drawing: { x0: number; y0: number; obj: import("fabric").Object } | null = null;
  let arrowLine: import("fabric").Line | null = null;
  let arrowHead: import("fabric").Triangle | null = null;
  /** Pending crop region (✂ tool). Confirmed with ✓, dropped on tool switch. */
  let cropRect: import("fabric").Rect | null = null;
  /** A crop happened this session → saving writes a paste copy instead of
   *  overwriting the original file. */
  let cropped = false;
  /** Mask hole (stage-local px): everything outside the pending region is
   *  dimmed via a box-shadow spread from this hole div. */
  let cropMask: { x: number; y: number; w: number; h: number } | null = null;
  /** Re-read the pending region's bounds — getBoundingRect folds in the
   *  handle-driven scaleX/scaleY, which raw width/height misses. */
  function updateCropMask() {
    if (!canvas || !cropRect) {
      cropMask = null;
      return;
    }
    const b = cropRect.getBoundingRect();
    cropMask = {
      x: fabricEl.offsetLeft + b.left,
      y: fabricEl.offsetTop + b.top,
      w: b.width,
      h: b.height,
    };
  }
  /** Click point of the pending text placement (created on mouse:up). */
  let textPoint: { x: number; y: number } | null = null;

  function onDown(
    fabric: FabricNS,
    fcanvas: import("fabric").Canvas,
    opt: { scenePoint?: import("fabric").Point; target?: import("fabric").Object },
  ) {
    if (!canvas || tool === "select") return;
    const p = opt.scenePoint ?? fcanvas.getScenePoint(opt.e);
    if (tool === "text") {
      // Defer creation to mouse:up — an empty IText has ~zero width, so a
      // synchronous create here lets fabric's own mouse:up treat the very
      // same click as "clicked outside the text" and exit the editing we
      // just started.
      textPoint = { x: p.x, y: p.y };
      return;
    }
    if (tool === "rect") {
      drawing = { x0: p.x, y0: p.y, obj: new fabric.Rect({ originX: "left", originY: "top", left: p.x, top: p.y, width: 1, height: 1, stroke: ink, strokeWidth: 2.5, fill: inkFill(ink) }) };
    } else if (tool === "crop") {
      // Pressing on the pending region hands control to fabric (drag body =
      // move it, drag a corner/edge handle = resize); only a press OUTSIDE
      // starts a fresh region.
      if (opt.target === cropRect) return;
      // only one pending region — a fresh drag replaces the previous rect
      if (cropRect) fcanvas.remove(cropRect);
      cropRect = new fabric.Rect({
        originX: "left",
        originY: "top",
        left: p.x,
        top: p.y,
        width: 1,
        height: 1,
        stroke: "#ffffff",
        strokeDashArray: [6, 4],
        strokeWidth: 1.5,
        fill: "rgba(255,255,255,0.05)",
        lockRotation: true,
      });
      drawing = { x0: p.x, y0: p.y, obj: cropRect };
      fcanvas.add(cropRect);
      updateCropMask();
      return;
    } else if (tool === "ellipse") {
      drawing = { x0: p.x, y0: p.y, obj: new fabric.Ellipse({ originX: "left", originY: "top", left: p.x, top: p.y, rx: 1, ry: 1, stroke: ink, strokeWidth: 2.5, fill: inkFill(ink) }) };
    } else {
      arrowLine = new fabric.Line([p.x, p.y, p.x, p.y], { stroke: ink, strokeWidth: 2.5 });
      arrowHead = new fabric.Triangle({ left: p.x, top: p.y, originX: "center", originY: "center", width: 11, height: 13, angle: 0, fill: ink });
      drawing = { x0: p.x, y0: p.y, obj: arrowLine };
      fcanvas.add(arrowLine, arrowHead);
      return;
    }
    fcanvas.add(drawing.obj);
  }

  function onMove(fcanvas: import("fabric").Canvas, opt: { scenePoint?: import("fabric").Point }) {
    if (!drawing) return;
    const p = opt.scenePoint ?? fcanvas.getScenePoint(opt.e);
    const { x0, y0, obj } = drawing;
    if (obj instanceof F!.Rect || obj instanceof F!.Ellipse) {
      obj.set({
        left: Math.min(x0, p.x),
        top: Math.min(y0, p.y),
        width: Math.abs(p.x - x0),
        height: Math.abs(p.y - y0),
      });
      if (obj instanceof F!.Ellipse) {
        obj.set({ rx: Math.abs(p.x - x0) / 2, ry: Math.abs(p.y - y0) / 2 });
      }
      obj.setCoords();
    } else if (arrowLine && arrowHead) {
      arrowLine.set({ x1: x0, y1: y0, x2: p.x, y2: p.y });
      arrowHead.set({
        left: p.x,
        top: p.y,
        angle: (Math.atan2(p.y - y0, p.x - x0) * 180) / Math.PI + 90,
      });
      arrowLine.setCoords();
      arrowHead.setCoords();
    }
    if (tool === "crop") updateCropMask(); // the hole follows the initial drag
    fcanvas.requestRenderAll();
  }

  function onUp(fcanvas: import("fabric").Canvas, _opt: unknown) {
    if (tool === "text" && textPoint) {
      // The click's fabric processing is done by now, so entering editing
      // here is safe (an empty IText has ~zero width and cannot be hit,
      // which is why the creation must not race the click's own up pass).
      const { x, y } = textPoint;
      textPoint = null;
      setTimeout(() => {
        if (!canvas) return;
        const itext = new F!.IText("", {
          originX: "left",
          originY: "top",
          left: x,
          top: y - 9, // visually centers the caret on the click point
          fill: ink,
          fontSize: 16,
        });
        canvas.add(itext);
        canvas.setActiveObject(itext);
        itext.enterEditing();
        // setTool discards the active object — fine for shapes, but it
        // would kick the text out of editing right as it starts. Restore
        // select without discarding.
        tool = "select";
        canvas.selection = true;
      }, 0);
      return;
    }
    if (!drawing) return;
    const { obj } = drawing;
    drawing = null;
    if (tool === "crop") {
      // a stray 1px sweep is not a region; a real one stays so ✓ can apply
      // it (or the user can fine-tune the handles first). Stay in crop mode.
      const b = cropRect?.getBoundingRect();
      if (cropRect && (!b || b.width * b.height < 64)) {
        fcanvas.remove(cropRect);
        cropRect = null;
        cropMask = null;
      } else if (cropRect) {
        // activate right away — fabric only honors handles on the ACTIVE
        // object, so this saves a "select" click before the first resize
        fcanvas.setActiveObject(cropRect);
        annoColorBar = null; // selection:created would offer the ink palette
      }
      fcanvas.requestRenderAll();
      return;
    }
    if (arrowLine && arrowHead) {
      const g = new F!.Group([arrowLine, arrowHead]);
      fcanvas.remove(arrowLine, arrowHead);
      fcanvas.add(g);
      arrowLine = null;
      arrowHead = null;
    } else if ((obj.width ?? 0) * (obj.height ?? 0) < 9) {
      fcanvas.remove(obj); // click without drag → no stray 1px dot
    }
    fcanvas.requestRenderAll();
    pushUndo();
    setTool("select");
  }

  function setTool(t: typeof tool) {
    tool = t;
    if (t !== "select") measureToolCol(); // pop-out ink column follows the tool
    // switching away from ✂ drops the pending region
    if (t !== "crop" && cropRect) {
      canvas?.remove(cropRect);
      cropRect = null;
      cropMask = null;
    }
    if (canvas) {
      canvas.selection = t === "select";
      canvas.discardActiveObject();
      canvas.requestRenderAll();
    }
  }

  let undoStack: string[] = [];
  let restoring = false;
  function pushUndo() {
    if (restoring || !canvas) return;
    undoStack.push(JSON.stringify(canvas.toObject()));
    if (undoStack.length > 30) undoStack.shift();
  }
  async function undoAnno() {
    if (!canvas || restoring || !undoStack.length) return;
    const prev = undoStack.pop()!;
    restoring = true;
    await canvas.loadFromJSON(prev);
    canvas.requestRenderAll();
    restoring = false;
  }

  function deleteSelected() {
    if (!canvas) return;
    if (canvas.getActiveObject() === cropRect) {
      setTool("select"); // deleting the pending region = cancel the crop
      return;
    }
    canvas.getActiveObjects().forEach((o) => canvas!.remove(o));
    canvas.discardActiveObject();
    canvas.requestRenderAll();
    pushUndo();
  }

  function onKey(e: KeyboardEvent) {
    if (!canvas || !annotating) return;
    const active = canvas.getActiveObject();
    if (active instanceof F!.IText && active.isEditing) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (canvas.getActiveObject() === cropRect) {
        setTool("select"); // deleting the pending region = cancel the crop
        return;
      }
      (canvas.getActiveObjects() ?? []).forEach((o) => canvas!.remove(o));
      canvas.discardActiveObject();
      canvas.requestRenderAll();
      pushUndo();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "z") {
      e.preventDefault();
      void undoAnno();
    }
  }

  function closeAnno() {
    window.removeEventListener("keydown", onKey);
    canvas?.destroy();
    canvas = null;
    undoStack = [];
    drawing = null;
    arrowLine = null;
    arrowHead = null;
    cropRect = null;
    cropMask = null;
    cropped = false;
    annoColorBar = null;
    annotating = false;
    tool = "select";
  }

  /** Show the result, then write file-backed images back to the gateway.
   *  Blob windows keep the edited copy in-window (the ⇩ link exports it).
   *  A session that included a crop never overwrites the original file —
   *  the result is saved as a fresh paste-<ts>.png next to it and a new
   *  window is opened on it. */
  async function saveDataUrl(dataUrl: string, forkPaste = false) {
    if (!dataUrl || saving) return;
    saving = true;
    try {
      const bytes = await (await fetch(dataUrl)).arrayBuffer();
      let target = path;
      if (forkPaste) {
        const d = new Date();
        const p2 = (n: number) => String(n).padStart(2, "0");
        const name = `paste-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`;
        const slash = path.lastIndexOf("/");
        target = slash >= 0 ? path.slice(0, slash + 1) + name : name;
      }
      const resp = await fetch(
        `${connection.apiBase}/api/file?path=${encodeURIComponent(target)}`,
        { method: "PUT", body: bytes },
      );
      if (!resp.ok) throw new Error(String(resp.status));
      if (forkPaste) {
        // saved as a new file — open a window showing it; this window
        // returns to the untouched original
        const body = await resp.json().catch(() => null);
        const abs = typeof body?.path === "string" && body.path ? body.path : target;
        openImageWindow(abs);
        annotated = null;
        bust = Date.now();
      } else {
        annotated = null; // the gateway copy is now the edited one
        bust = Date.now();
        showCopiedToast(true, "");
      }
    } catch (e) {
      // Keep the edited version on screen so nothing is lost visually.
      annotated = dataUrl;
      showCopiedToast(false, String(e));
    }
    saving = false;
  }

  /** ✓ with a pending ✂ region: crop the BASE IMAGE to it. Annotations
   *  inside the region are mapped (shifted/scaled) into the new fit so they
   *  stay editable objects — nothing is burned in. Export multiplier is
   *  re-derived from the cropped size via `natural`. */
  function applyCrop() {
    if (!canvas || !F || !cropRect) return;
    canvas.discardActiveObject(); // selection children must be back on canvas
    const img = canvas.getObjects().find(
      (o): o is import("fabric").FabricImage => o instanceof F!.FabricImage && !o.selectable,
    );
    if (!img) return;
    const cw = canvas.getWidth(), ch = canvas.getHeight();
    // intersect the pending rect with the displayed image bounds (scene px;
    // the bounding rect folds in any handle-driven scaling)
    const pending = cropRect.getBoundingRect();
    const ix1 = img.left + (img.width || 0) * img.scaleX;
    const iy1 = img.top + (img.height || 0) * img.scaleY;
    const x0 = Math.max(pending.left, img.left), y0 = Math.max(pending.top, img.top);
    const x1 = Math.min(pending.left + pending.width, ix1);
    const y1 = Math.min(pending.top + pending.height, iy1);
    if (x1 - x0 < 2 || y1 - y0 < 2) {
      canvas.remove(cropRect);
      cropRect = null;
      cropMask = null;
      return;
    }
    // source pixels under that scene rect
    const sx = (x0 - img.left) / img.scaleX, sy = (y0 - img.top) / img.scaleY;
    const sw = (x1 - x0) / img.scaleX, sh = (y1 - y0) / img.scaleY;
    const ow = Math.max(1, Math.round(sw)), oh = Math.max(1, Math.round(sh));
    const out = document.createElement("canvas");
    out.width = ow;
    out.height = oh;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img.getElement() as CanvasImageSource, sx, sy, sw, sh, 0, 0, ow, oh);
    const anchor = { x: img.left, y: img.top };
    const oldScale = img.scaleX;
    canvas.remove(img, cropRect);
    cropRect = null;
    cropMask = null;
    const croppedImg = new F!.FabricImage(out, { originX: "left", originY: "top", selectable: false, evented: false });
    const ns = Math.min(cw / ow, ch / oh);
    croppedImg.set({ scaleX: ns, scaleY: ns, left: (cw - ow * ns) / 2, top: (ch - oh * ns) / 2 });
    canvas.add(croppedImg);
    // back to the BOTTOM of the stack — a fresh add lands on top and would
    // cover every annotation
    canvas.sendObjectToBack(croppedImg);
    // map every annotation into the new fit: uniform map about the old
    // image's top-left. Works for any origin — left/top always refer to the
    // anchor point, and scale is applied about that anchor.
    const k = ns / oldScale;
    for (const o of canvas.getObjects()) {
      if (o === croppedImg) continue;
      o.set({
        left: anchor.x + ((o.left ?? 0) - anchor.x) * k,
        top: anchor.y + ((o.top ?? 0) - anchor.y) * k,
        scaleX: (o.scaleX ?? 1) * k,
        scaleY: (o.scaleY ?? 1) * k,
      });
      o.setCoords();
    }
    natural = { w: ow, h: oh };
    cropped = true; // saving now forks to a paste file, not the original
    canvas.requestRenderAll();
    pushUndo();
    setTool("select");
  }

  async function applyAnno() {
    if (!canvas) return;
    if (tool === "crop" && cropRect) {
      // one ✓ does it all: apply the crop, then fall through to the save
      // below — which forks to a new paste file + window (never the
      // original).
      applyCrop();
    }
    // Export exactly the base image's bounds at its natural resolution —
    // after a crop the canvas is letterboxed, and a whole-canvas export
    // would bake those margins in and squash the aspect.
    const img = canvas.getObjects().find(
      (o): o is import("fabric").FabricImage => o instanceof F!.FabricImage && !o.selectable,
    );
    const dataUrl: string = img
      ? canvas.toDataURL({
          format: "png",
          left: img.left,
          top: img.top,
          width: (img.width || 0) * img.scaleX,
          height: (img.height || 0) * img.scaleY,
          multiplier: 1 / (img.scaleX || 1),
        })
      : canvas.toDataURL({ format: "png", multiplier: natural.w ? natural.w / canvas.getWidth() : 1 });
    const forkPaste = cropped; // closeAnno resets it — capture before
    closeAnno();
    await saveDataUrl(dataUrl, forkPaste);
  }

  onDestroy(() => {
    window.removeEventListener("keydown", onKey);
    canvas?.destroy();
  });

  // --- ☰ menu (set as canvas/term bg, reload) ---
  let bgMenu: { x: number; y: number } | null = null;
  /** Render the menu at body level: fixed positioning inside the transformed
   *  world container would be scaled/offset away from the cursor. */
  function portalToBody(node: HTMLElement) {
    document.body.appendChild(node);
  }
  function toggleBgMenu(e: MouseEvent) {
    if (e.button !== 0) return;
    if (bgMenu) {
      closeBgMenu();
      return;
    }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    bgMenu = {
      x: Math.max(8, Math.min(r.right - 150, window.innerWidth - 170)),
      y: r.bottom + 6,
    };
    // Defer the outside-close listeners: the opening click is still
    // propagating and would close the menu right away otherwise.
    setTimeout(() => {
      document.addEventListener("mousedown", closeBgMenuOnOutside, true);
      document.addEventListener("keydown", closeBgMenuOnEsc, true);
    }, 0);
  }
  function closeBgMenuOnOutside(e: MouseEvent) {
    const t = e.target as HTMLElement;
    // The hamburger button carries data-bg-menu too, so its toggle press
    // isn't eaten by this handler.
    if (!t.closest("[data-bg-menu]")) closeBgMenu();
  }
  function closeBgMenuOnEsc(e: KeyboardEvent) {
    if (e.key === "Escape") closeBgMenu();
  }
  function closeBgMenu() {
    bgMenu = null;
    document.removeEventListener("mousedown", closeBgMenuOnOutside, true);
    document.removeEventListener("keydown", closeBgMenuOnEsc, true);
  }
  onDestroy(closeBgMenu);

  let loaded = false;
  let natural = { w: 0, h: 0 };

  // --- header drag ---
  let drag: { px: number; py: number; x: number; y: number } | null = null;
  function headerDown(e: PointerEvent) {
    if (e.button !== 0) return; // right-drag belongs to the canvas
    if (!rect) return;
    focusPrefix.set(key());
    drag = { px: e.clientX, py: e.clientY, x: rect.x, y: rect.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function headerMove(e: PointerEvent) {
    if (!drag || !rect) return;
    moveWindow(key(), {
      ...rect,
      x: Math.round(drag.x + (e.clientX - drag.px) / zoom),
      y: Math.round(drag.y + (e.clientY - drag.py) / zoom),
    });
  }
  function headerUp() {
    drag = null;
    snapWindow(key(), "move");
  }
</script>

{#if rect}
  <div
    class="absolute flex flex-col overflow-hidden rounded-lg border shadow-2xl {focused
      ? 'border-slate-500'
      : 'border-slate-800 opacity-90'}"
    class:pointer-events-none={$canvasOnly}
    style:left="{rect.x}px"
    style:top="{rect.y}px"
    style:width="{rect.w}px"
    style:height="{rect.h}px"
    use:nativePointerDown={() => focusPrefix.set(key())}
    use:stopNative={["dblclick"]}
    role="presentation"
    data-focused-window={focused ? "1" : undefined}
    data-chrome={$appearance.chrome}
    data-window="1" data-window-key={key()}
  >
    <div
      class="win-head pointer-events-auto flex h-8 shrink-0 cursor-grab select-none items-center gap-2 border-b border-slate-800 bg-[#1f2233] px-2 active:cursor-grabbing"
      role="presentation"
      use:nativePointerDown={headerDown}
      on:pointermove={headerMove}
      on:pointerup={headerUp}
      on:pointercancel={headerUp}
    >
      <span class="shrink-0 text-slate-500">🖼</span>
      <span class="min-w-0 flex-1 truncate text-xs font-medium text-slate-300" title={path}>
        {name}
      </span>
      <button
        class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
        title={$t("annotate")}
        use:stopNative={["pointerdown"]}
        on:mousedown={(e) => e.button === 0 && openAnno()}
      >
        ✎
      </button>
      <button
        class="shrink-0 rounded px-1 text-[10px] text-slate-500 hover:bg-slate-700 hover:text-slate-200"
        title={$t("copyPath")}
        use:stopNative={["pointerdown"]}
        on:mousedown={(e) =>
          e.button === 0 &&
          copyTextToClipboard(path)
            .then(() => showCopiedToast(true, ""))
            .catch((er) => showCopiedToast(false, String(er)))}
      >
        ⧉
      </button>
      {#if !blob}
        <button
          data-bg-menu
          class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
          title={$t("moreActions")}
          use:stopNative={["pointerdown"]}
          on:mousedown={toggleBgMenu}
        >
          ☰
        </button>
      {/if}
      {#if loaded && natural.w > 0}
        <span class="shrink-0 rounded bg-slate-800 px-1 text-[10px] tabular-nums text-slate-400">
          {natural.w}×{natural.h}
        </span>
      {/if}
      <a
        class="shrink-0 rounded px-1 text-xs text-slate-500 hover:text-slate-200"
        title={$t("download")}
        href={url}
        download={name}
        use:stopNative={["pointerdown"]}
      >
        ⇩
      </a>
      <button
        class="shrink-0 rounded px-1.5 text-sm text-slate-500 hover:text-red-400"
        title={$t("closeWin")}
        use:stopNative={["pointerdown", "dblclick"]}
        on:mousedown={(e) => e.button === 0 && closeWindow(key())}
      >
        ×
      </button>
    </div>

    <div class="min-h-0 flex-1 bg-[#101018]">
      <img
        src={url}
        alt={name}
        class="h-full w-full object-contain {annotating ? 'hidden' : ''}"
        on:load={() => (loaded = true)}
        bind:naturalWidth={natural.w}
        bind:naturalHeight={natural.h}
      />
      {#if annotating}
        <!-- Annotate stage: the fabric canvas is the display (image inside
             as a fixed object), sized to fit and centered. Toolbar lives
             BELOW the pane; 完成 exports at natural resolution and saves. -->
        <div
          bind:this={stageEl}
          class="relative flex h-full w-full items-center justify-center"
        >
          <canvas bind:this={fabricEl}></canvas>
          {#if cropMask}
            <!-- Crop mask: the hole sits exactly on the pending region;
                 the huge box-shadow darkens everything around it. Never
                 intercepts events — fabric still owns the canvas. -->
            <div
              class="pointer-events-none absolute z-20"
              style:left="{cropMask.x}px"
              style:top="{cropMask.y}px"
              style:width="{cropMask.w}px"
              style:height="{cropMask.h}px"
              style:box-shadow="0 0 0 99999px rgba(0,0,0,0.55)"
            ></div>
          {/if}
          {#if annoColorBar}
            <!-- Contextual palette: hangs off the selected annotation's
                 left edge, recolors it on tap. -->
            <div
              class="absolute z-30 flex w-9 flex-col items-center gap-1 rounded-lg border border-slate-700 bg-[#1f2233]/95 px-1 py-1.5 shadow-xl"
              style:left="{annoColorBar.x}px"
              style:top="{annoColorBar.y}px"
            >
              {#each PALETTE as pc (pc)}
                <button
                  class="h-4 w-4 rounded-full {ink === pc
                    ? 'ring-2 ring-white/80'
                    : 'opacity-80 hover:opacity-100'}"
                  style:background={pc}
                  title={$t("annoColor")}
                  use:stopNative={["pointerdown"]}
                  on:mousedown|preventDefault={() => setInk(pc)}
                ></button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {#if annotating}
    <!-- Toolbar column hanging off the pane's LEFT border (same world
         coordinates, scales with the canvas like the window does) so it
         never covers the image. -->
    <div
      class="absolute flex w-9 flex-col items-center gap-1 rounded-lg border border-slate-700 bg-[#1f2233]/95 px-1 py-1.5 shadow-xl"
      style:left="{rect.x - 44}px"
      style:top="{rect.y}px"
      bind:this={toolbarEl}
    >
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'select'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title={$t("toolSelect")}
        data-tool="select"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("select")}
      >
        ⭠
      </button>
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'rect'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title="Rectangle"
        data-tool="rect"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("rect")}
      >
        ▭
      </button>
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'ellipse'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title="Ellipse"
        data-tool="ellipse"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("ellipse")}
      >
        ◯
      </button>
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'arrow'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title="Arrow"
        data-tool="arrow"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("arrow")}
      >
        ➚
      </button>
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'text'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title="Text"
        data-tool="text"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("text")}
      >
        T
      </button>
      <button
        class="w-7 rounded py-0.5 text-xs {tool === 'crop'
          ? 'bg-blue-600 text-white'
          : 'bg-slate-700/90 text-slate-200 hover:bg-slate-600'}"
        title="Crop"
        data-tool="crop"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={() => setTool("crop")}
      >
        ⛶
      </button>
      <button
        class="w-7 rounded bg-slate-700/90 py-0.5 text-xs text-slate-200 hover:bg-slate-600"
        title={$t("annoUndo")}
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={undoAnno}
      >
        ↶
      </button>
      <button
        class="w-7 rounded bg-slate-700/90 py-0.5 text-xs text-slate-200 hover:bg-slate-600"
        title={$t("annoDelete")}
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={deleteSelected}
      >
        ⌫
      </button>
      {#if tool !== 'select' && tool !== 'crop'}
        <!-- Ink column: pops out to the toolbar's left the moment a mark
             tool is active, aligned with that tool's button. -->
        <div
          class="absolute right-full mr-1 flex w-9 flex-col items-center gap-1 rounded-lg border border-slate-700 bg-[#1f2233]/95 px-1 py-1.5 shadow-xl"
          style:top="{toolColTop}px"
        >
          {#each PALETTE as cc (cc)}
            <button
              class="h-4 w-4 rounded-full {ink === cc
                ? 'ring-2 ring-white/80'
                : 'opacity-80 hover:opacity-100'}"
              style:background={cc}
              title={$t("annoColor")}
              use:stopNative={["pointerdown"]}
              on:mousedown|preventDefault={() => setInk(cc)}
            ></button>
          {/each}
        </div>
      {/if}
      <div class="my-0.5 h-px w-full bg-slate-700"></div>
      <button
        class="w-7 rounded bg-blue-600 py-0.5 text-xs text-white hover:bg-blue-500"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={applyAnno}
      >
        ✓
      </button>
      <button
        class="w-7 rounded bg-slate-700 py-0.5 text-xs text-slate-200 hover:bg-slate-600"
        use:stopNative={["pointerdown"]}
        on:mousedown|preventDefault={closeAnno}
      >
        ✕
      </button>
    </div>
  {/if}
{/if}

{#if bgMenu}
  <div
    data-bg-menu
    use:portalToBody
    class="fixed z-[60] min-w-[160px] overflow-hidden rounded-md border border-slate-700 bg-[#1f2233] py-1 shadow-2xl"
    style:left="{bgMenu.x}px"
    style:top="{bgMenu.y}px"
  >
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        setAppearance({ canvasBg: path });
      }}
    >
      {$t("setCanvasBg")}
    </button>
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        setAppearance({ termBg: path });
      }}
    >
      {$t("setTermBg")}
    </button>
    <button
      class="block w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-700"
      on:mousedown|preventDefault={() => {
        closeBgMenu();
        reload();
      }}
    >
      {$t("reloadContent")}
    </button>
  </div>
{/if}
