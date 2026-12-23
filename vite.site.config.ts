import { defineConfig } from 'vite';

// Builds the playground as a static site for GitHub Pages.
export default defineConfig({
  base: './',
  build: { target: 'es2022', outDir: 'site', emptyOutDir: true },
});
