import { defaultClientConditions, defaultServerConditions, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
// The default import, not a named one: a JSON module has only a default export
// per spec, and Vite's native config loader — the default in a coming major —
// refuses the named form outright.
import manifest from './package.json' with { type: 'json' }

// Tauri serves the frontend from a fixed port and expects a static build in dist/.
export default defineConfig({
  plugins: [
    react(),
    // The opening screen is markup in `index.html`, which `define` does not
    // reach, and it states the version.
    {
      name: 'version-in-the-page',
      transformIndexHtml: (html) => html.replaceAll('%APP_VERSION%', manifest.version),
    },
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    // The editor package from its source rather than its build: its manifest
    // names the source under this condition (see tsconfig.json).
    conditions: ['scheda-source', ...defaultClientConditions],
  },
  // The same for code Vite runs outside a page — the test runner's modules.
  ssr: {
    resolve: { conditions: ['scheda-source', ...defaultServerConditions] },
  },
  clearScreen: false,
  build: {
    // The chunks past the default 500 kB are mermaid's layout engines (elk,
    // cytoscape), reached only through the dynamic import in
    // `editor/mermaid.ts` when a diagram is first drawn in reading mode. They
    // are never part of starting the window, which is what the warning is
    // about; the startup path is held by `check:layout` and the startup log.
    chunkSizeWarningLimit: 1600,
    // Two pages: the window, and the quick-note window a system-wide key
    // brings up. The second shares nothing with the first's startup path —
    // it is its own entry so the window's first frame never waits on it.
    rollupOptions: {
      input: {
        // `index`, the name the single-page build gave the window's chunk:
        // `check:layout` finds the first chunk the page loads by it.
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        quick: fileURLToPath(new URL('./quick.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
})
