# sprite-maker — Web Design Specification

**Graph node:** `web-spec` · **Date:** 2026-12-25 · **Status:** proposal for orchestrator approval
**Deliverable scope:** this file is the sole deliverable of the `web-spec` node. It specifies the product; it contains no implementation code (JSON schema examples, CLI commands, and a repo tree are normative specification material, not code).

## 0. Alignment with project documents

- **PROJECT.md objective:** "Develop a tool for generating sprites and sprite sheets for mobile-focused games." This spec scopes that objective into a concrete, buildable product (see §1.2 for how the "generate vs. pack" ambiguity is resolved).
- **DECISIONS.md D1 (active):** the tool is delivered as a web GUI (browser-based); the spec must decide the web architecture (frontend stack, where packing runs, file handling); autonomous execution is authorized after this spec. This spec answers D1's open sub-questions: fully client-side processing (§8.1), the React + Vite stack (§8.2), and drag-drop/folder/ZIP file handling (§4).
- D1's revisit clause ("if the spec reveals a hard constraint that makes a web GUI impractical") is **not** triggered: no hard constraint was found. The one genuinely browser-lacking capability — native GPU texture *encoding* (§6.3) — has a documented WASM path (Basis Universal) and is scoped as a post-v1 stretch, not a blocker.

## 1. Scope and non-goals

### 1.1 Product in one sentence

**sprite-maker** is a zero-install, privacy-first browser tool that takes the user's existing sprite art (PNG/JPG/WebP files, whole folders, or ZIP archives) and generates game-ready sprite sheet atlases: trimmed, padded, packed PNG sheets plus engine-compatible JSON metadata, downloadable as a ZIP.

### 1.2 Resolving generate-vs-pack (recommendation)

PROJECT.md says "generating sprites **and** sprite sheets". Two readings exist:

- **(a) Generate sprite art** — procedural or AI sprite generation.
- **(b) Generate sprite sheets** — atlasing/packing existing art into sheets.

**Recommendation: build (b) first — a pack-first product.** Reasons:

1. *Market gap.* Sprite generators are a crowded category; web sprite-sheet packers are thin. Every tool surveyed (§9) validates the pack use case, and the only modern open packer (free-tex-packer) is in maintenance mode.
2. *Browser feasibility.* Packing is pure CPU/JS work with proven MIT libraries (§8.2); generating usable, style-consistent sprite art is not reliably achievable in a focused browser tool and would drag in model hosting and art-direction concerns.
3. *Privacy and zero cost.* Client-side processing (§8.1) means art never leaves the device and hosting is free static hosting.
4. *Future-compatible.* The JSON metadata schema (§6.2) is generation-agnostic: a later generation module can emit frames in the same schema, and the same packer/exporter applies. Generation can be added later as a separate work-package series with no rework.

If the user/orchestrator disagrees, generation becomes open question Q1 (§12) — but the pack core specified below is required under either reading.

### 1.3 Non-goals for v1

- Sprite/animation authoring or editing (Piskel/LibreSprite/Aseprite territory; §9).
- Procedural or AI sprite generation (§1.2).
- Native GPU texture *encoding* (ETC2/ASTC/BC7) in the browser — not realistically possible in v1; see §6.3 and §7.1 for the KTX2/Basis Universal path.
- PSD/TIFF input (decoders are heavy or WASM-only; the PNG family covers the use case — revisit via Q4).
- Server backend, accounts, collaboration, cloud storage, cross-device sync (project save/load is via a JSON file instead; §6.4).
- Animation timelines or frame slicing beyond filename-based frames.

## 2. User journeys

**J1 — First pack (happy path).** Open the app URL → drop a folder of PNGs → sprites appear in the list with thumbnails and dimensions → defaults (trim on, padding 2 px, maxrects, 2048 cap) pack immediately in a Web Worker → preview shows the atlas with frame overlays → click **Export** → pick JSON Hash + PNG → a ZIP downloads containing `atlas.png`, `atlas.json`, `README.md`.

**J2 — Layout iteration.** Change padding / atlas size / rotation / trim in the settings panel → the preview re-packs (debounced ~300 ms, on the worker thread) → occupancy and waste stats update → re-export. Nothing is ever lost; settings persist across reload via localStorage (§6.4).

**J3 — Engine integration.** Choose an engine preset (Phaser 3, PixiJS, "TexturePacker JSON Array") → export → open the ZIP README, which contains per-engine load snippets → load the atlas into the engine.

**J4 — Large sets / mobile-safe multi-bin.** 500 sprites with target "mobile-safe 2048" → the tool packs into the fewest 2048×2048 bins that fit everything (maxrects-packer multi-bin strategy) → the ZIP contains `atlas-1.png`/`.json` … `atlas-N.png`/`.json`.

**J5 — Re-import and tune.** Re-open the app, drop the same folder again or import a saved project JSON → previous settings are restored → adjust → re-export.

**J6 — Failure paths.** A corrupt or non-image file gets an error badge in the sprite list; packing continues with the valid files. An image over the per-file cap is flagged with a message. Approaching browser memory limits shows a warning banner and suggests a smaller atlas or multi-bin. An empty import shows a self-explaining drop zone.

## 3. GUI layout

Desktop-first three-pane layout; below ~900 px width the panes stack vertically and settings collapse into a drawer.

- **Top bar.** App name · **Import** button · engine preset selector · **Export ZIP** primary button.
- **Left pane — Sprites.** Drop zone (accepts file and folder drags); virtualized list rows: thumbnail, name (with folder prefix), source size, trimmed size, include/exclude toggle; select-all/none; per-file status (ok / error / trimmed).
- **Center pane — Atlas preview.** Canvas with zoom/pan (wheel + drag); frame outlines + labels toggle; hovering a frame highlights the source sprite and vice versa; stats readout: atlas dimensions, sprite count, occupancy %, estimated raw memory; packing progress bar driven by worker messages.
- **Right pane — Settings.**
  - Layout: grid | shelf | maxrects (§5.1)
  - Atlas: size presets 1024 / 2048 / 4096 / 8192 + custom max side; multi-bin on/off
  - Spacing: padding px (default 2); extrude/bleed px (default 0)
  - Trim: on/off; "keep original size" variant
  - Rotation: allow 90° CW (default off)
  - Scale: 0.25×–4× with nearest-neighbour toggle for pixel art
  - Output: PNG (default) / WebP; JSON Hash / Array / both (§6.2); ZIP contents
- **Status bar.** Last action, warnings/errors, determinism note ("same inputs → same output").

Accessibility: every control keyboard-reachable with visible focus; ARIA labels on canvas controls and the list; the preview also exposes a text summary (dimensions/count) for screen readers.

## 4. Inputs

- **Acquisition (three redundant paths):**
  1. Drag & drop files or folders onto the window (`DataTransfer.items` + `webkitGetAsEntry` recursion for folders).
  2. Folder picker via the File System Access API `showDirectoryPicker()` where available — Chrome/Edge 86+ only; **not** in Firefox or Safari (Chrome docs, ref 9) — so it is an enhancement, never the only path.
  3. Classic `<input type="file" multiple>` plus `webkitdirectory` as the universal fallback.
- **Accepted formats (v1):** PNG, JPEG, WebP, BMP, GIF (first frame), SVG (rasterized at intrinsic or user-specified size). PSD/TIFF out of scope (§1.3).
- **Decoding:** `createImageBitmap` inside a Web Worker — Baseline "widely available" (caniuse); Safari iOS < 15 unsupported → fallback path decodes via `Image` + `canvas.drawImage` on the main thread in chunks.
- **ZIP import:** JSZip (dual MIT/GPLv3; we use the MIT grant) unpacks nested image archives before the same pipeline.
- **Naming:** filename stem = frame name, sanitized and de-duplicated with numeric suffixes on collision; subfolder paths become name prefixes (`enemies/slime_0`) so engine lookups stay stable.
- **Validation and limits:** decode errors, zero-size images, and non-image files are per-file errors and never abort the batch. Per-file cap: default 8192 px per side (configurable). Total-pixel budget warning before packing large sets.

## 5. Sheet-layout options

### 5.1 Layout modes

| Mode | Algorithm | Best for | Notes |
|---|---|---|---|
| grid | uniform cells sized to the largest sprite + padding | tilesets, uniform frames; Adobe Animate-style grid export precedent | fastest, worst density on varied sizes |
| shelf | first-fit-decreasing by height; rows of equal height | frames of similar height | good middle ground, deterministic |
| maxrects | MaxRects via `maxrects-packer` (MIT, zero runtime deps) | dense packing of varied sprites | supports `allowRotation`; **multi-bin**: given maxWidth×maxHeight it computes the fewest bins that fit all sprites — the browser-friendly strategy (no giant single atlas) |

All three sit behind one deterministic internal packer API (§5.6). `potpack` (ISC, permissive) is an acceptable alternative rectangle-packing implementation if a licensing review prefers it.

### 5.2 Padding
Pixel gap between sprites on the sheet; default 2 px, minimum recommended 1 px. Purpose: prevent bilinear/mipmap sampling from bleeding colours across sprite edges. Interacts with extrude (§5.5).

### 5.3 Trim
Detect and remove fully transparent (alpha = 0) border pixels; the JSON records the trim (`spriteSourceSize`, `sourceSize`, `trimmed`). Option "keep original size": keep trimmed pixels centred at original dimensions for engines/pipelines that expect untrimmed source sizes.

### 5.4 Rotation
Optional 90° CW rotation during packing (maxrects `allowRotation`). The JSON reports `rotated` plus pre-rotation dimensions. Default **off** for engine compatibility (some importers mishandle rotated frames); density gain on varied sprites is the reason to offer it.

### 5.5 Extrude (bleed)
Optionally duplicate each sprite's outermost pixel ring into the padding region (0–4 px, default 0). Removes edge-colour bleed at low mip levels where padding alone is insufficient.

### 5.6 Determinism and scale
- Same input order + same settings ⇒ byte-identical atlas PNG and JSON (golden-file tested in CI).
- Global output scale 0.25×–4× applied at pack time; `imageSmoothingEnabled = false` option for pixel-art nearest-neighbour; JSON `meta.scale` records the factor.
- Alignment: top-left within each cell/rect in v1 (bottom-left rigging alignment is a noted future addition).

## 6. Outputs

### 6.1 Atlas image
- **PNG, RGBA8888** via the browser-native encoder (`OffscreenCanvas.convertToBlob({type:"image/png"})`, `canvas.toBlob` fallback). Lossless, universally supported, the safe default.
- **WebP** as an optional secondary output (smaller files; supported in all current major browsers including Safari ≥ 14).
- Optional later optimisation pass with UPNG.js (MIT per bundled license notices; verify `LICENSE` at adoption) for quantisation where alpha allows — v1.1 stretch.

### 6.2 JSON metadata (engine compatibility)
Two TexturePacker-compatible schemas, selectable individually or both. Field semantics follow TexturePacker's documented format (ref 1): `frame` = rectangle in the atlas; `sourceSize` = original sprite size; `spriteSourceSize` = trim offset and trimmed size; `rotated`; `trimmed`.

JSON Hash (Phaser 3 default atlas; PixiJS loader):

```json
{
  "frames": {
    "hero_idle_0": {
      "frame": { "x": 2, "y": 2, "w": 64, "h": 62 },
      "rotated": false,
      "trimmed": true,
      "spriteSourceSize": { "x": 0, "y": 1, "w": 64, "h": 62 },
      "sourceSize": { "w": 64, "h": 64 }
    }
  },
  "meta": {
    "app": "sprite-maker",
    "version": "1",
    "image": "atlas.png",
    "format": "RGBA8888",
    "size": { "w": 1024, "h": 1024 },
    "scale": 1
  }
}
```

JSON Array (TexturePacker JSON Array variant):

```json
[
  {
    "frame": { "x": 2, "y": 2, "w": 64, "h": 62 },
    "rotated": false,
    "trimmed": true,
    "spriteSourceSize": { "x": 0, "y": 1, "w": 64, "h": 62 },
    "sourceSize": { "w": 64, "h": 64 },
    "filename": "hero_idle_0.png"
  }
]
```

Multi-bin exports emit **one JSON per atlas** (`atlas-1.json` … with `meta.image` pointing at the matching PNG) — mirrors TexturePacker multi-pack behaviour and keeps each JSON self-contained.

### 6.3 Compression / GPU texture path
v1 ships PNG (and optional WebP). It does **not** encode ETC2/ASTC/BC7 in the browser: no browser API encodes these formats, and native encoders are outside the web sandbox (see §7.1). The supported future path is **KTX2 / Basis Universal**: `basis_universal` (Apache-2.0) ships a WASM encoder plus transcoder (~1 MB WASM noted in its docs), and KTX2 + transcode-at-load is the established browser pattern (three.js `KTX2Loader`, Babylon.js). Tracked as a post-v1 stretch spike (§11 WP8+), not a v1 acceptance blocker.

### 6.4 ZIP bundle and project persistence
- **ZIP (JSZip):** `atlas-*.png`, `atlas-*.json` (+ `atlas-array.json` when selected), and a generated `README.md` with per-engine wiring notes.
- **Project JSON:** save/load the full settings + file list (names only, not pixels) so a session is portable; settings also autosave to localStorage. No server storage (privacy + zero ops, §8.1).

## 7. Mobile constraints and texture realities

### 7.1 Format landscape
- **ETC2** is mandatory on OpenGL ES 3.0+ hardware — effectively every Android device in use today.
- **ASTC (LDR)** is the preferred modern target where supported: modern iOS devices (per Apple's Metal feature tables) and many modern Android devices.
- **BC7** is the desktop/DirectX target.
- In-browser, WebGPU's `texture-compression-etc2/astc/bc` features let apps *sample* precompressed textures but support is uneven, and they do not author new compressed textures (D. McCurdy, "Choosing texture formats for WebGL and WebGPU applications", Feb 2024 — ref 8). Hence §6.3: export PNG now, KTX2/BasisU later.

### 7.2 Maximum texture sizes
- WebGL `MAX_TEXTURE_SIZE` is device-dependent: commonly 4096 on mobile (older devices 2048), 8192–16384 on desktop.
- WebGPU caps the *reported* `maxTextureDimension2D` at **8192** with a required minimum of **4096** (W3C WebGPU spec limits table; MDN notes browsers still report 8192 even where the GPU supports 16384).
- Guidance baked into presets: **1024/2048 = mobile-safe defaults**, **4096 = modern mobile/desktop**, **8192 = labelled desktop-only**; multi-bin packing keeps every sheet within the chosen cap.

### 7.3 Power-of-two
Not required on GLES3/WebGL2/WebGPU for non-mipping use; an optional POT-snap setting exists for legacy engines/tools. Default: no POT requirement.

### 7.4 Mipmaps and seams
Padding ≥ 1 px plus optional extrude (§5.2/§5.5) prevents edge bleed when engines generate mipmaps; per-engine notes ship in the ZIP README.

### 7.5 Device pixel densities
Mobile devices render at @2x/@3x. Recommended workflow: author at 1× logical size and let the engine scale, or export a `scale: 2` variant (§5.6); `meta.scale` communicates the factor. The tool does not auto-pick DPR — that is engine policy, and pretending otherwise would bake in assumptions.

### 7.6 Bundle size and runtime budget (mobile browsers)
- Initial JS target ≤ 300 KB gzipped (React + app shell); packer/ZIP libs code-split and lazy-loaded.
- Packing and decoding run in workers; OffscreenCanvas is feature-detected (Safari ≥ 16.4 per caniuse) with a chunked main-thread fallback that yields to rAF so the UI stays responsive.
- Memory: a 4096² RGBA atlas is 64 MB raw; the preview renders downscaled; warn beyond thresholds.

## 8. Architecture decision

### 8.1 Client vs server vs hybrid → **Decision: fully client-side SPA**

| Option | Verdict | Why |
|---|---|---|
| Client-side SPA | **Chosen** | Art never leaves the device (privacy as a structural property, not a policy); zero hosting/ops cost — static hosting only; no install friction (a URL is the whole distribution, matching D1); performance is sufficient (packing is light CPU work; decoding via `createImageBitmap`; large composites off-loaded to workers). |
| Server backend | Rejected for v1 | Adds cost, auth, abuse surface, and a privacy regression (user art uploaded) for capabilities the browser lacks that BasisU-WASM will later cover client-side. |
| Hybrid | Rejected for v1 | Only worth it for 16k+ mega-atlases or native compression — both post-v1 concerns (§6.3). |

Documented honest limits, surfaced in-app: no native-format encoding (§6.3), browser memory ceilings (§7.6), no cross-device sync (§6.4).

### 8.2 Tech stack (concrete, with rationale)

| Layer | Choice | Rationale |
|---|---|---|
| Build tool | **Vite + TypeScript** | Fast dev server, first-class Web Worker support, trivial static production build. |
| UI | **React 18** | Chosen over Svelte/Preact: largest ecosystem and contributor/agent familiarity; the app is settings-panel-heavy rather than animation-heavy, so React's model fits. Preact remains a drop-in size optimisation if bundle pressure appears (§7.6). |
| State | React context + `useReducer` | App-scale state; no external store needed in v1. |
| Styling | Plain CSS with custom properties | No UI kit; keeps the dependency surface minimal and the bundle small. |
| Tests | **Vitest + Playwright** | Unit tests for trim/packer/schema/determinism; E2E for the import→pack→export flow. Mirrors the modernised Piskel test stack (Vite/Vitest/Playwright), de-risking the choice. |
| Packing | **maxrects-packer** (MIT, zero runtime deps) + own grid/shelf packers | Battle-tested MaxRects with multi-bin support (used by free-tex-packer-core); own deterministic grid/shelf for uniform cases. |
| ZIP | **JSZip** (MIT-or-GPLv3 dual; use MIT) | Mature browser ZIP for import and export. |
| PNG optimise (v1.1) | UPNG.js (MIT per bundled notices) | Optional quantisation pass. |
| Decode | `createImageBitmap` in worker | Baseline widely available (caniuse); `Image`+canvas fallback for old Safari. |
| Offscreen work | OffscreenCanvas in worker, feature-detected | Safari ≥ 16.4 (caniuse); chunked main-thread fallback. |
| Folder import | `showDirectoryPicker` where available | Chrome/Edge 86+ only (Chrome docs); drag-drop + `webkitdirectory` are the universal paths. |

### 8.3 Module boundaries (also the CLI/API answer)
- `core/` — framework-free TypeScript: ingest, trim, pack, atlas-render, export, schema. Deliberately DOM-free where possible so a future **CLI** can reuse it (the free-tex-packer-core precedent: one core, multiple hosts). No CLI in v1; the web GUI is the only surface (D1).
- `workers/` — decode-worker and pack-worker with a typed `postMessage` protocol using transferables (`ImageBitmap`, `ArrayBuffer`).
- `app/` — React shell consuming core via workers.

### 8.4 How it runs (summary; commands in §10)
A static site: `npm run dev` for development; `npm run build` produces `dist/`, deployable to any static host (GitHub Pages is the reference target). All processing happens in the user's browser.

## 9. Tool survey and build-vs-extend recommendation

| Tool | What it is | License / status | Verdict for sprite-maker |
|---|---|---|---|
| **TexturePacker** (CodeAndWeb) | Proprietary desktop + CLI + Docker; free "Essential" tier is **non-commercial only**; 7-day full trial; paid 1-year/lifetime licenses. Inputs PNG/JPG/PSD/SVG/BMP/TIFF; outputs include JSON Hash + JSON Array; 48+ engine exporters. | Proprietary | **Do not extend** (closed source, commercial licensing). **Match its JSON Array/Hash output** for engine compatibility — that is the compatibility target users expect. |
| **free-tex-packer** (odrick) | MIT; ~1.3k stars. Electron app + web build + `-core`/`-cli` npm ecosystem; rotation, trimming, multipacking, ZIP input, sheet splitting, JSON/XML/CSS/pixi.js/Godot/Phaser/cocos2d exports; built on maxrects-packer. | MIT but **maintenance mode** — repo states: "I no longer have time to improve this app. Only critical bugs will be fixed." | **Study, don't extend.** Its architecture (TS core, maxrects-based, multiple exporter formats) is the proven blueprint; the codebase is Electron-era and the UI dated; upstream is stalled. |
| **Piskel** | Pure-JS/HTML/CSS sprite **editor** (not a packer); ~13.1k stars; recently modernised (Vite, Vitest, Playwright, jszip). | Apache-2.0 | Category mismatch, but validates browser pixel-tool feasibility and the test-stack choice. |
| **LibreSprite** | Desktop sprite/animation editor; GPL fork of Aseprite's last GPL2 commit (Aug 2016). | GPL; reported GPL-2 vs GPL-3 inconsistently (open question Q2) | Category mismatch (editor). Not a source to copy. |
| **ShoeBox** (renderhjs) | Free Adobe AIR desktop app; sprite packer + texture ripper (connected-component extraction). | Effectively dormant; depends on the discontinued Adobe AIR runtime | Dead end as a base. Its "texture ripper" idea is noted as a possible future feature. |
| **Adobe Animate** | Authoring tool with built-in sprite-sheet export (grid PNG + JSON). | Proprietary | Precedent only: confirms grid-PNG + JSON is an expected engine workflow. |
| **Online web packers** (spritesheetgenerator.online, ilovesprites.com, codeshack.io, spritesheetmaker.com, pixeltool.io.vn, …) | Multiple browser packers, several emitting TexturePacker-compatible JSON Array/Hash; none uploads user art (per their claims). | Various/unknown | Market validation for a web packer niche; none combines full settings + live preview + multi-bin + ZIP export. That gap is the product. |

**Build-vs-extend recommendation: build a new open-source (MIT) app**, reusing proven components — `maxrects-packer` (MIT), JSZip (MIT), UPNG.js (MIT), optionally potpack (ISC) — while matching TexturePacker's JSON Array/Hash output formats. Extending free-tex-packer is rejected: maintenance-mode upstream, Electron desktop lineage, and a modern Vite/TypeScript/React/worker architecture is cheap to build fresh given the small feature surface.

## 10. Repo layout, run and test

```
sprite-maker/
  docs/
    SPEC.md              # this document
  src/
    app/                 # React shell: panels, preview canvas, state
    components/
    core/                # ingest, trim, pack, render, export, schema (framework-free)
    workers/             # decode-worker, pack-worker + typed message protocol
    styles/
  tests/
    unit/                # Vitest specs + golden fixtures (determinism)
    e2e/                 # Playwright specs (import -> pack -> export)
  public/
  index.html
  package.json
  vite.config.ts
  tsconfig.json
  playwright.config.ts
```

Commands (npm scripts):

```
npm install          # install dependencies
npm run dev          # Vite dev server (http://localhost:5173)
npm run build        # typecheck + production bundle into dist/
npm run preview      # serve dist/ locally to verify the production build
npm run test         # Vitest unit run (trim, packers, schema, determinism)
npm run test:watch   # Vitest watch mode
npm run test:e2e     # Playwright end-to-end (chromium, firefox, webkit)
npm run lint         # ESLint (flat config)
```

CI (stretch, in WP1): GitHub Actions runs build + unit + E2E on pull requests; deploys `dist/` to GitHub Pages on main.

## 11. Work package decomposition

| WP | Title | Deliverables | Depends on | Size |
|---|---|---|---|---|
| WP1 | Scaffold | Vite+TS+React repo per §10; Vitest/Playwright/ESLint wired; CI skeleton; README stub | — | S |
| WP2 | Ingest & decode | Drag-drop/folder/file/ZIP acquisition; worker `createImageBitmap` decode + fallback; trim algorithm; naming/dedupe; per-file errors | WP1 | M |
| WP3 | Packing core | Deterministic grid/shelf/maxrects packers behind one API; padding/extrude/rotation/scale; multi-bin; golden + property tests; perf budget (1k sprites packed < 1 s on a mid laptop) | WP1 (parallel with WP2) | L |
| WP4 | Render & export | OffscreenCanvas atlas composite in worker; PNG encode; JSON Hash/Array writers; ZIP assembly + README generator; project JSON save/load | WP2, WP3 | M |
| WP5 | GUI shell | Three-pane layout per §3; virtualized sprite list; preview canvas zoom/pan/overlay; settings panel; debounced live re-pack; a11y pass | WP4 | L |
| WP6 | Export UX & presets | Engine presets (Phaser/PixiJS/TexturePacker-Array); output format choices; ZIP contents options; download flow; empty/error states | WP5 | M |
| WP7 | Robustness & perf | Large-set handling (memory warnings, chunking); OffscreenCanvas fallback path; mobile-browser sanity pass; determinism fixtures in CI | WP5, WP6 | M |
| WP8 | Ship | README with engine-wiring snippets; GitHub Pages deploy; screenshots. Stretch: UPNG optimise toggle; basis_universal KTX2 export spike | WP7 | S |

v1 acceptance gate: WP1–WP7 complete plus the WP8 docs/deploy items. WP8 stretches (UPNG, BasisU) are explicitly optional.

## 12. Open questions

1. **Generation scope:** does the user later want procedural/AI sprite *generation* in this product? Recommendation: keep out of v1 (§1.2); the schema and packer are generation-agnostic, so it can be added as its own series.
2. **LibreSprite license lineage:** sources report GPL-2 vs GPL-3 inconsistently. Irrelevant to our build (we copy nothing) but should be recorded accurately if cited publicly.
3. **Rotation default:** the spec defaults rotation off for engine compatibility — confirm with target engine users.
4. **PSD/TIFF input demand:** out of v1; revisit if users ask (WASM parsers exist).
5. **WebP atlas output priority:** nice-to-have vs PNG-only simplicity.
6. **BasisU/KTX2 stretch timing:** post-v1 spike — confirm appetite.
7. **Project persistence:** v1 is export/import project JSON + localStorage settings; IndexedDB autosave deferred — confirm.
8. **i18n:** English-only v1 assumed.

## 13. References (evidence)

All fetched/verified 2026-12-25 unless noted.

1. TexturePacker documentation & licensing — codeandweb.com/texturepacker/documentation (inputs, JSON Hash/Array, exporters, Essential/trial/licensing).
2. free-tex-packer — github.com/odrick/free-tex-packer (MIT; maintenance-mode notice quoted in §9; web build odrick.github.io/free-tex-packer; core/cli ecosystem).
3. Piskel — github.com/piskelapp/piskel (Apache-2.0; editor; Vite/Vitest/Playwright stack).
4. LibreSprite — github.com/libresprite/libresprite (Aseprite GPL2-commit fork; desktop editor).
5. ShoeBox — renderhjs.net/shoebox (Adobe AIR packer/ripper; dormant).
6. Adobe Animate sprite-sheet export — helpx.adobe.com/animate/desktop/workspace-and-workflow/create-sprite-sheet.html.
7. maxrects-packer — github.com/soimy/maxrects-packer (MIT; zero deps; multi-bin). potpack — github.com/mapbox/potpack (ISC per indexopensource.com listing).
8. D. McCurdy, "Choosing texture formats for WebGL and WebGPU applications" — donmccurdy.com/2024/02/11/web-texture-formats/ (Feb 2024).
9. File System Access API browser support — developer.chrome.com/docs/capabilities/web-apis/file-system-access (Chrome/Edge 86+; Firefox/Safari unsupported).
10. WebGPU specification limits table (maxTextureDimension2D: maximum 8192, required minimum 4096) — w3.org/TR/webgpu; MDN GPUSupportedLimits — developer.mozilla.org/en-US/docs/Web/API/GPUSupportedLimits.
11. basis_universal — github.com/BinomialLLC/basis_universal (Apache-2.0; WASM encoder/transcoder; KTX2).
12. caniuse — createimagebitmap (Baseline widely available; Safari iOS < 15 unsupported), offscreencanvas (Safari ≥ 16.4).
13. JSZip license (MIT-or-GPLv3 dual) — github.com/Stuk/jszip LICENSE.markdown; UPNG.js MIT per bundled license notices (e.g. privacynotes.app/licenses citing Hopding/upng "MIT License Copyright (c) 2017"); verify LICENSE files at adoption.
