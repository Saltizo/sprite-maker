# sprite-maker

**A client-side sprite sheet atlas packer for mobile games.** Drop in your
sprite art (PNG/JPEG/WebP/BMP/GIF/SVG files, whole folders, or ZIP archives)
and get game-ready atlas sheets back: trimmed, padded, packed PNGs plus
TexturePacker-compatible JSON metadata, downloadable as a ZIP.

Everything runs in your browser — **your art never leaves your device** (no
server, no upload, no account). It is a static site, so it works from any
static host; the reference deployment is [GitHub Pages](https://saltizo.github.io/sprite-maker/).

![sprite-maker three-pane UI with a packed atlas](docs/screenshots/ui-packed.png)

## Features

- **Three packing layouts** — grid, shelf, and MaxRects (via
  [maxrects-packer](https://github.com/soimy/maxrects-packer)), behind one
  deterministic packer API.
- **Mobile-safe multi-bin atlases** — size presets 1024 / 2048 / 4096 / 8192
  plus a custom max side; multi-bin packing computes the fewest bins that fit
  the whole set (2048 and below are mobile-safe defaults).
- **Trim** — fully transparent borders are detected and removed, with
  `spriteSourceSize` / `sourceSize` / `trimmed` recorded in the JSON; an
  optional "keep original size" variant keeps trimmed frames centred at their
  original dimensions.
- **Padding & extrude** — padding (default 2 px) and optional extrude/bleed
  (0–4 px) stop edge-colour bleed under bilinear sampling and mipmaps.
- **Rotation** — optional 90° CW rotation during packing (default off for
  engine compatibility).
- **Scale** — global 0.25×–4× output scale with a nearest-neighbour toggle for
  pixel art; `meta.scale` records the factor.
- **Output formats** — PNG (RGBA8888, default) or WebP; JSON metadata as Hash,
  Array, or both. Multi-bin exports emit one JSON per atlas.
- **Engine presets** — Phaser 3, PixiJS, TexturePacker JSON Array: a preset
  selects the JSON format default and the wiring snippet that ships in the
  ZIP's generated `README.md`.
- **ZIP export** — `atlas-*.png`, `atlas-*.json` (+ `atlas-array.json` when
  selected) and a generated README with per-engine load snippets.
- **Project save/load** — settings + file list round-trip as a JSON document
  (names only, never pixels); settings also autosave to localStorage.
- **Deterministic** — same inputs + same settings ⇒ byte-identical atlas and
  JSON (golden-file tested).
- **Responsive & worker-driven** — decoding and packing run in Web Workers so
  the UI stays interactive; below ~900 px width the three panes stack
  vertically and settings collapse into a drawer for mobile browsers.

## Usage

1. Open the app.
2. **Import** your sprites — drag & drop files or folders anywhere in the
   window, or use the Import button (files / folder / ZIP). Corrupt or
   non-image files get an error badge but never abort the batch.
3. Watch the live preview: the atlas re-packs automatically (debounced) as you
   change settings in the right pane; the stats readout shows atlas name,
   dimensions, sprite count, occupancy %, and estimated raw memory.
4. Optionally pick an **engine preset** in the top bar — it sets the JSON
   format default (you can still override it in Settings → Output).
5. Click **Export ZIP** — the atlas pair(s) plus a wiring README download as
   `sprite-maker-atlas.zip`.

**Save project** / **Load project** make a session portable as a JSON file;
**Overlays** toggles frame outlines and labels in the preview.

## Development

Requires Node.js `^20.19.0 || >=22.12.0` (Vite 8) and npm.

```sh
npm install          # install dependencies
npm run dev          # Vite dev server (http://localhost:5173)
npm run build        # typecheck + production bundle into dist/
npm run preview      # serve dist/ locally to verify the production build
npm run test         # Vitest unit tests
npm run test:watch   # Vitest watch mode
npm run test:e2e     # Playwright end-to-end (needs `npx playwright install chromium`)
npm run lint         # ESLint (flat config)
```

Repository layout:

```
docs/                specification (SPEC.md) + screenshots
src/app/             React shell: panels, preview canvas, state, services
src/components/      UI components
src/core/            framework-free core: ingest, trim, pack, render, export
src/workers/         decode/pack web workers + typed message protocol
src/styles/          plain CSS with custom properties
tests/unit/          Vitest specs (+ golden fixtures for determinism)
tests/e2e/           Playwright specs (chromium)
tests/screenshots/   one-shot docs screenshot capture (node tests/screenshots/capture.mjs)
public/              static assets + e2e fixtures
```

## Engine wiring

Every export ZIP carries a generated `README.md` with the snippet for the
selected preset. The same snippets, for reference:

### Phaser 3

The Phaser 3 preset selects the JSON Hash schema. Load the atlas pair with the
built-in Phaser 3 loader, then address frames by name:

```js
this.load.atlas('atlas', 'atlas-1.png', 'atlas-1.json');
// later, in a scene:
this.add.sprite(400, 300, 'atlas', 'hero_idle_0');
```

### PixiJS

PixiJS auto-detects the TexturePacker JSON atlas format via `Assets.load`
(JSON Hash schema):

```js
import { Assets, Sprite } from 'pixi.js';

const atlas = await Assets.load('atlas-1.json');
const sprite = new Sprite(atlas.textures['hero_idle_0']);
```

### TexturePacker JSON Array

The TexturePacker preset ships the **JSON Array** schema
(TexturePacker-compatible). Each entry is one sprite:

- `frame`: `{ x, y, w, h }` rectangle in the atlas image (`w`/`h` are
  pre-rotation dimensions).
- `rotated`: `true` when stored 90° CW — the atlas footprint is then
  `frame.h` wide by `frame.w` tall.
- `trimmed`, `spriteSourceSize`, `sourceSize`: trim offset, trimmed size and
  original size (TexturePacker semantics).
- `filename`: the original source file name.

Any engine with a TexturePacker JSON Array importer consumes this as-is;
otherwise map the fields directly in a few lines of loader glue.

## Roadmap

Post-v1 stretch items, explicitly deferred (SPEC §11 WP8):

- **UPNG optimise** — deferred (smaller PNG output via UPNG compression).
- **BasisU/KTX2** — deferred (GPU texture compression spike).

## License

[MIT](LICENSE) © 2026 Saltizo.