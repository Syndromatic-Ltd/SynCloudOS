/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import type { AFXLayer } from "../../FX/AnimationFX/AFXLayer";
import type { AFXShapeLayer } from "../../FX/AnimationFX/AFXShapeLayer";
import type { AFXGradientLayer } from "../../FX/AnimationFX/AFXGradientLayer";
import type { AFXTextLayer } from "../../FX/AnimationFX/AFXTextLayer";
import type { AFXReplicatorLayer } from "../../FX/AnimationFX/AFXReplicatorLayer";
import type { AFXEmitterLayer } from "../../FX/AnimationFX/AFXEmitterLayer";
import type { AFXTiledLayer } from "../../FX/AnimationFX/AFXTiledLayer";
import type { AFXRenderer, AFXRendererOptions } from "../../FX/AnimationFX/AFXRenderer";
/**
 * The GPU API a renderer draws with. WebGL is the default and supports every
 * layer feature, including IFXShader filters and groups. WebGPU is opt-in for
 * scenes made only of image, video and particle quads (a video wall); a canvas
 * cannot change API once drawn to, so a scene that later adds a filter fails.
 */
export type AnimationRendererBackend = "webgl" | "webgpu";
export interface AnimationLayerKinds { layer: AFXLayer; shape: AFXShapeLayer; gradient: AFXGradientLayer; text: AFXTextLayer; replicator: AFXReplicatorLayer; emitter: AFXEmitterLayer; tiled: AFXTiledLayer; }
/** GPU storage a host renderer holds, reported for runtime resource
 * accounting. Byte counts are estimates from allocated dimensions. */
export interface AnimationRendererResidency {
  /** active: sampled by the current scene or the render target; idle: pooled for reuse. */
  measure(): Iterable<{ readonly key: unknown; readonly bytes: number; readonly state: "active" | "idle" }>;
  /** Releases up to `targetBytes` of idle storage; returns the bytes released. */
  releaseIdle(targetBytes: number): number;
}
export interface AnimationLayerHost {
  /** CSS-owned roots keep their element's layout and measure its bounds instead. */
  bind<K extends keyof AnimationLayerKinds>(kind: K, target: object, signal: AbortSignal,
    options?: Readonly<{ layout: "css" }>): AnimationLayerKinds[K];
  /** CSS layout preserves authored canvas sizing; `residency` reports GPU storage once acquired. */
  createRenderer(target: object, options: Pick<AFXRendererOptions, "maximumQuads" | "onRenderError"> & Readonly<{ layout?: "css"; backend?: AnimationRendererBackend }>, signal: AbortSignal,
    residency?: (report: AnimationRendererResidency) => void): AFXRenderer;
}
