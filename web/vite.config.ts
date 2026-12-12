import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  // relative asset paths, so the page works from any folder, such as a GitHub Pages project site
  base: './',
  resolve: {
    // use the core library's source, so the page needs no separate build of it
    alias: { 'vpx-obj-core': fileURLToPath(new URL('../packages/core/src/index.ts', import.meta.url)) },
  },
  worker: { format: 'es' },
  // three.js alone is over 500 kB
  build: { chunkSizeWarningLimit: 800 },
});
