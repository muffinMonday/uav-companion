import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { htmlComponents } from './scripts/html-components.js';

// Relative base so the build works from any static host path (e.g. GitHub Pages project sites).
// Two pages: the app, and the motor diagnostics lab (read-only; its code is only active when VITE_PREFLIGHT_DIAGNOSTICS=1).
// The Phase 3 bench lab and the user-facing /motor-diagnostics/ workspace exist in the build ONLY when VITE_BENCH_PHASE3=1 (default: absent from dist).
// The same flag shows or hides the dashboard card, so it is the single kill switch.
const benchInput = process.env.VITE_BENCH_PHASE3 === '1' ? { motorBenchLab: resolve(import.meta.dirname, 'tools/motor-bench-lab/index.html'), motorDiagnostics: resolve(import.meta.dirname, 'motor-diagnostics/index.html') } : {};

// Trip Funds (the /trip-funds/ window and its Party Members section) exists in the build ONLY when VITE_TRIP_FUNDS=1. It is not one of the approved production
// flags of the deployment configuration, so a production build never contains it until the owner approves the rollout (docs/backlogs/completed/trip-funds/TRIP_FUNDS_BACKLOG.md).
const fundsInput = process.env.VITE_TRIP_FUNDS === '1' ? { tripFunds: resolve(import.meta.dirname, 'trip-funds/index.html') } : {};

export default defineConfig({
  base: './',
  plugins: [htmlComponents()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        preflightLab: resolve(import.meta.dirname, 'tools/preflight-spike/index.html'),
        ...benchInput,
        ...fundsInput,
      },
    },
  },
});
