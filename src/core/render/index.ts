/**
 * Atlas rendering public API (SPEC §6): pure extrude ring duplication,
 * the seam-based compositor, the shared pack pipeline, real platform
 * deps, and the chunked main-thread fallback.
 */

export { extrudeRgba } from './extrude';
export { renderAtlas } from './composite';
export {
  detectOffscreenCanvas,
  domRenderDeps,
  offscreenRenderDeps,
} from './deps';
export { frameYield, packOnMainThread, type MainThreadPackOptions } from './main-thread';
export {
  imageExtension,
  rgbaFromImageSource,
  runPackPipeline,
} from './pipeline';
export type {
  PipelineAtlasResult,
  PipelineOptions,
  PipelineResult,
  PipelineSpriteInput,
  PipelineSpriteResult,
} from './pipeline';
export type {
  RenderAtlasOptions,
  RenderCanvas,
  RenderContext2D,
  RenderDeps,
  RenderImageData,
  RenderImageFormat,
  RenderedAtlas,
} from './types';