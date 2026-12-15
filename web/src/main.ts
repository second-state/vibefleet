import { mount } from "svelte";
import { get } from "svelte/store";
import "./app.css";
import { init } from "@nimbleterminal/ntwebterm";
import App from "./App.svelte";
import { connection } from "./lib/connection";
import "./lib/tabAlert";
import {
  sessions,
  windows,
  focusPrefix,
  closeWindow,
  zoomController,
  canvasOnly,
  openImageWindow,
  openMdWindow,
  openTextWindow,
  drawerKbd,
  drawerSel,
  drawerOpen,
  filesKbd,
  filesSel,
  filesOpen,
  placementDebug,
} from "./lib/canvas";

// The WASM runtime must be ready before any session constructs a Terminal.
const app = init().then(() => mount(App, {
  target: document.getElementById("app")!,
})).catch((error) => {
  document.getElementById("app")!.textContent = `Terminal initialization failed: ${error}`;
  throw error;
});

// Debug handle for console/eval-driven testing.
(window as any).__vibefleet = {
  connection,
  sessions,
  windows,
  focusPrefix,
  closeWindow,
  zoomController,
  canvasOnly,
  openImageWindow,
  openMdWindow,
  openTextWindow,
  drawerKbd,
  drawerSel,
  drawerOpen,
  filesKbd,
  filesSel,
  filesOpen,
  placementDebug,
};

// Console switch for the placement-search replay:
//   __vibefleet.debugPlacement = true   // replay the search, then open
//   __vibefleet.debugPlacement = false  // normal immediate open (default)
Object.defineProperty((window as any).__vibefleet, "debugPlacement", {
  get: () => get(placementDebug),
  set: (v: boolean) => placementDebug.set(!!v),
});

export default app;
