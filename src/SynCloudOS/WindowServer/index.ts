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

export {
  AFXLayerHandleAllocator,
  type AFXLayerHandle,
  type AFXRenderCommand,
  type AFXTransaction,
} from "./AFXLayerHandleAllocator";
export {
  AFXRenderServer,
  createAFXRenderServer,
  type AFXRenderServerBackendKind,
  type AFXRenderServerOptions,
} from "./AFXRenderServer";
export { AFXDOMRenderer, type AFXDOMRendererMetrics } from "./DOM/AFXDOMRenderer";
export { AFXDOMLayerPool, type AFXDOMLayerPoolStats } from "./DOM/AFXDOMLayerPool";
export { applyAFXDOMEffect, type AFXDOMEffectState } from "./DOM/AFXDOMFallbackEffects";
export { AFXWebGPURenderer } from "./WebGPU/AFXWebGPURenderer";
export {
  BrowserEventRouter,
  type BrowserRoutedEvent,
  type BrowserRoutedEventKind,
  type BrowserRoutedEventListener,
} from "./Input/BrowserEventRouter";
export {
  NSEAccessibilityHost,
  type NSEAccessibilityNodeDescriptor,
} from "./Accessibility/NSEAccessibilityHost";
