# sprite-maker

Zero-install, privacy-first browser tool that turns your sprite art (PNG/JPG/WebP
files, folders, or ZIP archives) into game-ready sprite sheet atlases: trimmed,
padded, packed PNG sheets plus engine-compatible JSON metadata, downloadable as
a ZIP. All processing happens client-side — your art never leaves the device.

**Full specification:** [`docs/SPEC.md`](docs/SPEC.md)

## Status

Scaffold (WP1) only: Vite + TypeScript + React 18 shell with Vitest, Playwright,
and ESLint wired. Core features (ingest, packing, render/export, GUI) land in
later work packages.

## Getting started

```sh
npm install        # install dependencies
npm run dev        # Vite dev server (http://localhost:5173)
npm run build      # typecheck + production bundle into dist/
npm run preview    # serve dist/ locally
npm run test       # Vitest unit tests
npm run test:watch # Vitest watch mode
npm run test:e2e   # Playwright end-to-end (requires `npx playwright install`)
npm run lint       # ESLint (flat config)
```

## Repository layout

```
docs/       specification
src/app/      React shell (panels, preview canvas, state)
src/components/
src/core/     framework-free core: ingest, trim, pack, render, export, schema
src/workers/  decode/pack web workers + typed message protocol
src/styles/   plain CSS with custom properties
tests/unit/   Vitest specs
tests/e2e/    Playwright specs
public/       static assets
```

## License

MIT (planned; see WP8 shipping node).