import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  // Relative base so the build works from any static-host subpath (GitHub Pages).
  base: './',
  plugins: [react()],
  optimizeDeps: {
    // The app shell doesn't import the pack graph, so the dev scanner never
    // sees it; pre-bundle so the pack worker (loaded via `new Worker` in dev)
    // resolves a stable dep URL instead of triggering on-demand re-optimisation.
    include: ['maxrects-packer'],
  },
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{ts,tsx}'],
  },
});