import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

const localTerminal = fileURLToPath(
  new URL("../../ntwebterm/dist/ntwebterm.js", import.meta.url),
);

// Release builds always resolve the locked package, even beside a local fork.
export default defineConfig(({ mode }) => ({
  resolve: {
    alias: mode === "nt-local" || (mode === "development" && existsSync(localTerminal))
      ? { "@nimbleterminal/ntwebterm": localTerminal }
      : {},
  },
  plugins: [tailwindcss(), svelte()],
  // The vendored webm-writer files in src/lib/vendor/webmwriter are
  // CommonJS — include them in the CJS→ESM conversion (by default only
  // node_modules gets converted).
  build: {
    commonjsOptions: {
      include: [/node_modules/, /src\/lib\/vendor/],
    },
  },
}));
