<script lang="ts">
  import { tick } from "svelte";
  import { discovery } from "../lib/discovery";
  import { openWindow, focusPrefix, windows, drawerOpen, drawerKbd, drawerSel, drawerRows } from "../lib/canvas";
  import { writable } from "svelte/store";
  import { connection } from "../lib/connection";
  import { statusColor, statusTextCls, type Instance } from "../lib/discovery";
  import { t } from "../lib/i18n";
  import { appearance, surfaceStyle, setAppearance } from "../lib/appearance";

  const list = discovery.list;
  const connState = connection.state;
  const workspaces = connection.workspaces;

  /** Per-workspace collapse state; a store so the template stays reactive. */
  const expandedStore = writable<Record<string, boolean>>({});
  let creatingWorkspace = false;
  let creatingPane: string | null = null;

  const toggle = (id: string) =>
    expandedStore.update((m) => ({ ...m, [id]: m[id] === false }));

  type Group = { id: string; label: string; number: number; panes: Instance[] };

  $: groups = buildGroups($workspaces, $list);
  $: orphans = $list.filter((p) => !groups.some((g) => g.id === p.workspace_id));

  /** Flat row order (matches the rendered rows) for keyboard navigation. */
  $: drawerRows.set([
    ...groups.flatMap((g) => g.panes.map((p) => p.sid)),
    ...orphans.map((o) => o.sid),
  ]);
  // Keyboard selection auto-expands the group containing it.
  $: if ($drawerKbd && $drawerSel) {
    const g = groups.find((gr) => gr.panes.some((p) => p.sid === $drawerSel));
    if (g && $expandedStore[g.id] === false) {
      expandedStore.update((m) => ({ ...m, [g.id]: true }));
    }
  }
  // …and scrolls itself into view.
  $: if ($drawerKbd && $drawerSel) {
    tick().then(() => {
      document
        .querySelector(`[data-row="${$drawerSel}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  }

  function buildGroups(
    wss: { id: string; label: string; number: number }[],
    panes: Instance[],
  ): Group[] {
    return wss.map((w) => ({
      id: w.id,
      label: w.label || `workspace ${w.number}`,
      number: w.number,
      panes: panes.filter((p) => p.workspace_id === w.id),
    }));
  }

  /** New-workspace flow: the + button first reveals a name input; Enter/✓
   *  creates it (empty = "web"), Esc/× cancels. */
  let showWsInput = false;
  let wsName = "";
  let wsInputEl: HTMLInputElement | undefined;

  function createWorkspace() {
    if (creatingWorkspace || $connState !== "connected") return;
    showWsInput = true;
    wsName = "";
    tick().then(() => wsInputEl?.focus());
  }

  function confirmWorkspace() {
    if (creatingWorkspace) return;
    const label = wsName.trim() || "web";
    showWsInput = false;
    creatingWorkspace = true;
    connection.createWorkspace(label, undefined, (sid) => {
      creatingWorkspace = false;
      expandedStore.update((m) => ({ ...m, [sid]: true }));
      openWindow(sid);
    });
    setTimeout(() => (creatingWorkspace = false), 5000);
  }

  function cancelWorkspace() {
    showWsInput = false;
    wsName = "";
  }

  function createPane(groupId: string) {
    if (creatingPane || $connState !== "connected") return;
    creatingPane = groupId;
    expandedStore.update((m) => ({ ...m, [groupId]: true }));
    connection.createPane(groupId, undefined, (sid) => {
      creatingPane = null;
      openWindow(sid);
    });
    setTimeout(() => (creatingPane === groupId && (creatingPane = null)), 5000);
  }

  function killPane(e: { stopPropagation(): void }, paneId: string) {
    e.stopPropagation();
    connection.killPane(paneId);
  }
</script>

{#if $drawerOpen}
  {#if $appearance.sessionsCentered}
    <!-- dim backdrop: click it to close the centered drawer -->
    <div
      class="fixed inset-0 z-[60] bg-black/50"
      role="presentation"
      on:mousedown={() => drawerOpen.set(false)}
    ></div>
  {/if}
  <div
    class="flex flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900/95 shadow-2xl backdrop-blur {$appearance
      .sessionsCentered
      ? 'fixed left-1/2 top-1/2 z-[70] max-h-[82vh] w-[min(92vw,30rem)] -translate-x-1/2 -translate-y-1/2'
      : 'absolute bottom-2 right-2 top-14 z-10 w-72 max-w-[calc(100vw-1rem)]'}"
    style={surfaceStyle($appearance.chrome, $appearance.termBgOpacity ?? 100)}
  >
    <div class="flex items-center justify-between border-b border-slate-800 px-3 py-2">
      <span class="text-xs font-semibold text-slate-300">{$t("sessions")}</span>
      <div class="flex items-center gap-1">
        <span class="text-xs text-slate-500">{$t("wsPanes", { ws: $workspaces.length, pane: $list.length })}</span>
        <button
          class="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          title={$t($appearance.sessionsCentered ? "dockMenu" : "centerMenu")}
          on:click={() => setAppearance({ sessionsCentered: !$appearance.sessionsCentered })}
        >
          {#if $appearance.sessionsCentered}
            <svg
              width="13" height="13" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" stroke-width="2" stroke-linecap="round"
            >
              <path d="M9 3H5a2 2 0 0 0-2 2v4M15 3h4a2 2 0 0 1 2 2v4M9 21H5a2 2 0 0 1-2-2v-4M15 21h4a2 2 0 0 0 2-2v-4" />
            </svg>
          {:else}
            <svg
              width="13" height="13" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" stroke-width="2" stroke-linecap="round"
            >
              <path d="M15 3h6v6M21 3l-9 9M9 21H3v-6M3 21l9-9" />
            </svg>
          {/if}
        </button>
      </div>
    </div>
    <div class="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      <!-- workspace → pane tree -->
      {#each groups as g (g.id)}
        <div class="mb-0.5">
          <!-- workspace header -->
          <div
            class="group flex w-full items-center gap-1 rounded-lg px-1 py-1 text-xs text-slate-400 hover:bg-slate-800/70"
          >
            <button
              class="flex min-w-0 flex-1 items-center gap-1 text-left"
              on:click={() => toggle(g.id)}
              title={$t("toggleCollapse")}
            >
              <span class="w-3 shrink-0 text-slate-500">{$expandedStore[g.id] !== false ? "▾" : "▸"}</span>
              <span class="min-w-0 flex-1 truncate font-semibold text-slate-300">{g.label}</span>
              <span class="shrink-0 text-[10px] text-slate-600">{g.panes.length}</span>
            </button>
            <button
              class="shrink-0 rounded px-1 text-sm text-slate-500 hover:bg-slate-700 hover:text-slate-200 disabled:opacity-40"
              disabled={$connState !== "connected" || creatingPane === g.id}
              title={$t("newPaneHere")}
              on:click={() => createPane(g.id)}
            >
              {creatingPane === g.id ? "…" : "+"}
            </button>
          </div>
          <!-- panes -->
          {#if $expandedStore[g.id] !== false}
            <div class="ml-3 flex flex-col gap-0.5 border-l border-slate-800 pl-1">
              {#each g.panes as p (p.sid)}
                <button
                  data-row={p.sid}
                  class="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm {$drawerKbd && $drawerSel === p.sid
                    ? 'bg-blue-500/30 ring-1 ring-blue-400/60'
                    : $focusPrefix === p.sid
                      ? "bg-blue-500/10 text-slate-100"
                      : $windows.has(p.sid)
                        ? "text-slate-300 hover:bg-slate-800"
                        : "text-slate-400 hover:bg-slate-800"}"
                  on:click={() => openWindow(p.sid)}
                >
                  <span class="h-1.5 w-1.5 shrink-0 rounded-full {statusColor(p.state)}"></span>
                  <span class="min-w-0 flex-1 truncate">{p.title || p.pane_id}</span>
                  {#if $windows.has(p.sid)}
                    <span class="shrink-0 text-[9px] text-slate-600">{$t("onCanvas")}</span>
                  {/if}
                  {#if p.state}
                    <span class="shrink-0 text-[9px] {statusTextCls(p.state)}">
                      {p.state}
                    </span>
                  {/if}
                  <span
                    class="shrink-0 rounded px-0.5 text-[10px] text-slate-600 hover:bg-red-900/60 hover:text-red-300"
                    title={$t("closePane")}
                    role="button"
                    tabindex="0"
                    on:click|stopPropagation={(e) => killPane(e, p.pane_id)}
                    on:keydown={(e) => e.key === 'Enter' && killPane(e, p.pane_id)}
                  >
                    ×
                  </span>
                </button>
              {:else}
                <p class="px-1.5 py-0.5 text-[10px] text-slate-600">{$t("emptyWorkspace")}</p>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        {#if $connState !== "connected"}
          <p class="px-2 py-4 text-center text-xs text-slate-500">{$t("notConnected")}</p>
        {/if}
      {/each}

      <!-- orphan panes (workspace list not arrived yet) -->
      {#if orphans.length > 0}
        <div class="mb-0.5 mt-1">
          <div class="flex w-full items-center gap-1 rounded-lg px-1 py-1 text-xs text-slate-400">
            <span class="w-3 shrink-0 text-slate-500">▾</span>
            <span class="min-w-0 flex-1 font-semibold text-slate-300">{$t("others")}</span>
            <span class="shrink-0 text-[10px] text-slate-600">{orphans.length}</span>
          </div>
          <div class="ml-3 flex flex-col gap-0.5 border-l border-slate-800 pl-1">
            {#each orphans as p (p.sid)}
              <button
                data-row={p.sid}
                class="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm {$drawerKbd && $drawerSel === p.sid
                  ? 'bg-blue-500/30 ring-1 ring-blue-400/60'
                  : 'text-slate-400 hover:bg-slate-800'}"
                on:click={() => openWindow(p.sid)}
              >
                <span class="h-1.5 w-1.5 shrink-0 rounded-full {statusColor(p.state)}"></span>
                <span class="min-w-0 flex-1 truncate">{p.title || p.pane_id}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- new workspace: name input first -->
      {#if showWsInput}
        <div
          class="mt-1 flex items-center gap-1 rounded-lg border border-slate-600 bg-[#1a1b26] px-2 py-1"
        >
          <input
            bind:this={wsInputEl}
            bind:value={wsName}
            placeholder={$t("newWorkspaceName")}
            maxlength={32}
            class="min-w-0 flex-1 bg-transparent text-sm text-slate-200 outline-none"
            on:keydown={(e) => {
              if (e.key === "Enter") confirmWorkspace();
              else if (e.key === "Escape") cancelWorkspace();
            }}
          />
          <button
            class="shrink-0 rounded px-1 text-sm text-slate-300 hover:bg-slate-700 hover:text-green-300"
            title={$t("connect")}
            on:click|stopPropagation={confirmWorkspace}
          >
            ✓
          </button>
          <button
            class="shrink-0 rounded px-1 text-sm text-slate-300 hover:bg-slate-700 hover:text-red-300"
            title={$t("dismiss")}
            on:click|stopPropagation={cancelWorkspace}
          >
            ×
          </button>
        </div>
      {:else}
        <button
          class="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-600 px-2 py-1.5 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          disabled={$connState !== "connected" || creatingWorkspace}
          title={$t("newWorkspaceTitle")}
          on:click={createWorkspace}
        >
          <span class="text-base leading-none">+</span>
          {creatingWorkspace ? $t("creating") : $t("newWorkspace")}
        </button>
      {/if}
    </div>
  </div>
{/if}
