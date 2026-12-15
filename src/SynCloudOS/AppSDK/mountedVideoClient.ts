/*
 * SynWare SDK
 * Copyright Â© 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type {
  VFXCaptureKind,
  VFXCaptureSession,
  VFXDecoderSession,
  VFXEncoderSession,
  VFXFrameProcessorSession,
  VFXVideoClient,
} from "../../FX/VideoFX/VFXCaptureSession";
import type { VFXPresentationCoordinator } from "../../FX/VideoFX/VFXPresentation";
import type { AppVideoClient, AppVideoPlaybackPresentationRequest } from "./appClientTypes";
import type { AppPlaybackPresentationLease } from "./playbackPresentationTypes";
import type { MountedPlaybackSource } from "./mountedPlaybackPresentation";
import type { AudioGraphHostService, VideoCaptureService, PrivacyApplicationPort } from "../HostServices/AppSDKHostServiceTypes";
import { AVPresentationCoordinator } from "../HostServices/AppSDKHostVideoPresentation";
import { createMountedResourceScope, type MountedResourceAccounting } from "../HostServices/mountedResourceScope";
import { normalizeVFXDecoderConfig } from "../../FX/VideoFX/VFXCodecCapabilities";

export interface MountedVideoResourceLimits {
  readonly maximumDecoderSessions?: number;
  /** Sum of configured width Ã— height Ã— four, not a claim about native heap use. */
  readonly maximumConfiguredFrameBytes?: number;
}

export type MountedVideoCapability = "video.capture.camera" | "video.capture.display" | "video.capture.element";

function capabilityFor(kind: VFXCaptureKind): MountedVideoCapability {
  return kind === "camera" ? "video.capture.camera" : "video.capture.display";
}

function securityError(message: string): DOMException {
  return new DOMException(message, "SecurityError");
}

export function createMountedVideoClient(
  service: VideoCaptureService,
  mountSignal: AbortSignal,
  permissions: () => readonly string[],
  authorise: (capability: MountedVideoCapability) => boolean,
  appId?: string,
  capability: object = Object.freeze({}),
  audioGraphs?: AudioGraphHostService,
  audioCapability?: object,
  limits: MountedVideoResourceLimits = {},
  accounting?: MountedResourceAccounting,
  presentPlayback?: (source: MountedPlaybackSource, request: AppVideoPlaybackPresentationRequest, signal?: AbortSignal) => AppPlaybackPresentationLease,
  privacyForKind?: (kind: VFXCaptureKind) => PrivacyApplicationPort,
): AppVideoClient {
  const presentationSources = new WeakMap<VFXPresentationCoordinator, MountedPlaybackSource>();
  const registerPresentation = (coordinator: AVPresentationCoordinator) => {
    presentationSources.set(coordinator, Object.freeze({
      get state() {
        try { return coordinator.playbackState; }
        catch { return "released" as const; } // an ended timebase cannot own native presentation
      },
      // A looping coordinator does not establish a finite OS track position.
      duration: null, currentTime: 0, rate: 1,
      allowedActions: Object.freeze(["play", "pause"] as const),
      subscribe: (listener: () => void) => coordinator.subscribePlayback(listener),
    }));
    return coordinator;
  };
  // Host admission accounts for configured pixel workload independently of
  // stream count. Many small previews must not cost the same as as many 4K
  // streams. Consumers still own and bound their retained output windows.
  // The defaults are this device's decode capacity, not one machine's. It is
  // read at the first decoder, after the platform's hardware probe has had
  // its chance to refine the estimate.
  let decoderScopeInstance: ReturnType<typeof createMountedResourceScope> | null = null;
  const decoderScope = () => {
    if (decoderScopeInstance) return decoderScopeInstance;
    const capacity = service.decodeCapacity();
    return decoderScopeInstance = createMountedResourceScope(mountSignal, {
      maxResources: limits.maximumDecoderSessions ?? capacity.sessions,
      budgets: { sessions: limits.maximumDecoderSessions ?? capacity.sessions,
        bytes: limits.maximumConfiguredFrameBytes ?? capacity.configuredBytes },
    });
  };
  // Configured decoder pixel workload is also the mount's active
  // video-frame residency in runtime.resources; it is never reclaimable.
  const configuredDecoders = new Set<{ bytes: number }>();
  if (accounting && !mountSignal.aborted) {
    const unregister = accounting.register({
      id: `mount:${accounting.owner}:video-decoders`,
      kind: "video-frame",
      owner: accounting.owner,
      *measure() {
        for (const decoder of configuredDecoders)
          if (decoder.bytes > 0) yield { key: decoder, bytes: decoder.bytes, state: "active" as const };
      },
    });
    mountSignal.addEventListener("abort", unregister, { once: true });
  }
  const scope = createMountedResourceScope(mountSignal, {
    maxResources: 4,
    budgets: { sessions: 4 },
  });
  // Keep the existing four A/V session limit. Media-only presentation has its
  // own matching coordinator budget so independently clocked video streams can
  // coexist with the decoder budget without consuming decoder leases.
  const mediaPresentationScope = createMountedResourceScope(mountSignal, {
    maxResources: 4,
    budgets: { sessions: 4 },
  });
  const allowed = (kind: VFXCaptureKind): boolean => {
    const required = capabilityFor(kind);
    try { privacyForKind?.(kind).assertRequestAllowed(); } catch { return false; }
    return permissions().includes(required) && authorise(required);
  };
  const requireCapability = (kind: VFXCaptureKind) => {
    const required = capabilityFor(kind);
    if (!permissions().includes(required))
      throw securityError(`SynWare capability ${required} must be declared.`);
    if (!authorise(required))
      throw securityError(`Privacy authorisation denied SynWare capability ${required}.`);
  };

  return Object.freeze({
    present(coordinator: VFXPresentationCoordinator, request: AppVideoPlaybackPresentationRequest, signal?: AbortSignal) {
      mountSignal.throwIfAborted(); signal?.throwIfAborted();
      const source = presentationSources.get(coordinator);
      if (!source || source.state === "released") throw securityError("Playback presentation requires this mount's live video coordinator.");
      if (!presentPlayback) throw new DOMException("Video playback presentation is unavailable.", "NotSupportedError");
      return presentPlayback(source, request, signal);
    },
    queryDecoder(
      input: Parameters<VFXVideoClient["queryDecoder"]>[0],
      signal: Parameters<VFXVideoClient["queryDecoder"]>[1],
    ) {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return service.queryDecoder(input, signal);
    },
    decodeCapacity() {
      mountSignal.throwIfAborted();
      return service.decodeCapacity();
    },
    subscribeDecodeCapacity(listener: () => void) {
      mountSignal.throwIfAborted();
      const unsubscribe = service.subscribeDecodeCapacity(listener);
      mountSignal.addEventListener("abort", unsubscribe, { once: true });
      return unsubscribe;
    },
    createDecoder(
      options: Parameters<VFXVideoClient["createDecoder"]>[0],
      signal: Parameters<VFXVideoClient["createDecoder"]>[1],
    ): VFXDecoderSession {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return decoderScope().acquire(signal, (lease, release) => {
        const pixelReservation = decoderScope().reserve();
        const decoder = service.createDecoder(options, { signal: lease, appId });
        let disposed = false;
        let configuredBytes = 0;
        const residency = { bytes: 0 };
        configuredDecoders.add(residency);
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          configuredDecoders.delete(residency);
          try { decoder.dispose(); } finally { pixelReservation.release(); release(); }
        };
        lease.addEventListener("abort", dispose, { once: true });
        return Object.freeze<VFXDecoderSession>({
          get state() { return decoder.state; },
          get generation() { return decoder.generation; },
          get pendingOutputCount() { return decoder.pendingOutputCount; },
          configure(input) {
            lease.throwIfAborted();
            const config = normalizeVFXDecoderConfig(input);
            const bytes = config.codedWidth * config.codedHeight * 4;
            pixelReservation.resize({ bytes });
            try { decoder.configure(config); configuredBytes = bytes; residency.bytes = bytes; }
            catch (error) { pixelReservation.resize({ bytes: configuredBytes }); throw error; }
          },
          decode: (chunk) => decoder.decode(chunk),
          flush: () => decoder.flush(),
          reset() {
            decoder.reset();
            pixelReservation.resize({ bytes: 0 });
            configuredBytes = 0;
            residency.bytes = 0;
          },
          dispose,
        });
      }, (decoder) => decoder.dispose(), { sessions: 1 });
    },
    queryEncoder(
      input: Parameters<VFXVideoClient["queryEncoder"]>[0],
      signal: Parameters<VFXVideoClient["queryEncoder"]>[1],
    ) {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return service.queryEncoder(input, signal);
    },
    createEncoder(
      options: Parameters<VFXVideoClient["createEncoder"]>[0],
      signal: Parameters<VFXVideoClient["createEncoder"]>[1],
    ): VFXEncoderSession {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return scope.acquire(signal, (lease, release) => {
        const encoder = service.createEncoder(options, { signal: lease, appId });
        let disposed = false;
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          try { encoder.dispose(); } finally { release(); }
        };
        lease.addEventListener("abort", dispose, { once: true });
        return Object.freeze<VFXEncoderSession>({
          get state() { return encoder.state; },
          get generation() { return encoder.generation; },
          get pendingOutputCount() { return encoder.pendingOutputCount; },
          configure: (input) => encoder.configure(input),
          encode: (frame, frameOptions) => encoder.encode(frame, frameOptions),
          flush: () => encoder.flush(),
          reset: () => encoder.reset(),
          dispose,
        });
      }, (encoder) => encoder.dispose(), { sessions: 1 });
    },
    createFrameProcessor(
      options: Parameters<VFXVideoClient["createFrameProcessor"]>[0],
      signal: Parameters<VFXVideoClient["createFrameProcessor"]>[1],
    ): VFXFrameProcessorSession {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return scope.acquire(signal, (lease, release) => {
        const processor = service.createFrameProcessor(options, { signal: lease, appId });
        let disposed = false;
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          try { processor.dispose(); } finally { release(); }
        };
        lease.addEventListener("abort", dispose, { once: true });
        return Object.freeze<VFXFrameProcessorSession>({
          process: (frame, graph, processOptions) => processor.process(frame, graph, processOptions),
          processTiled: (frame, graph, processOptions) => processor.processTiled(frame, graph, processOptions),
          draw: (frame, draw, drawOptions) => processor.draw(frame, draw, drawOptions),
          drawText: (frame, line, textOptions) => processor.drawText(frame, line, textOptions),
          dispose,
        });
      }, processor => processor.dispose(), { sessions: 1 });
    },
    createPresentationCoordinator(
      options: Parameters<VFXVideoClient["createPresentationCoordinator"]>[0],
      signal: Parameters<VFXVideoClient["createPresentationCoordinator"]>[1],
    ): VFXPresentationCoordinator {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      if (options.mode === "media") {
        return mediaPresentationScope.acquire(signal, (lease, release) => {
          const coordinator = new AVPresentationCoordinator({
            mode: "media", timebase: options.timebase,
            toleranceSeconds: options.toleranceSeconds,
            maximumQueuedFrames: options.maximumQueuedFrames,
            present: options.present,
          });
          const rawDispose = coordinator.dispose.bind(coordinator);
          let disposed = false;
          const dispose = () => {
            if (disposed) return;
            disposed = true;
            try { rawDispose(); } finally { release(); }
          };
          Object.defineProperty(coordinator, "dispose", { configurable: true, value: dispose });
          lease.addEventListener("abort", dispose, { once: true });
          return registerPresentation(coordinator);
        }, coordinator => coordinator.dispose(), { sessions: 1 });
      }
      if (!audioGraphs) throw new DOMException("A/V synchronization host is unavailable.", "NotSupportedError");
      if (!audioCapability) throw new DOMException("The mounted audio timeline capability is unavailable.", "NotSupportedError");
      return scope.acquire(signal, (lease, release) => {
        const transport = audioGraphs.createTimelineTransport(options.audioEngine, { capability: audioCapability, appId, players: options.audioPlayers, signal: lease });
        let bridge: ReturnType<AudioGraphHostService["createMediaClockBridge"]>;
        let coordinator: AVPresentationCoordinator;
        try {
          bridge = audioGraphs.createMediaClockBridge(options.audioEngine, options.timebase);
          try { coordinator = new AVPresentationCoordinator({
            timebase: options.timebase,
            audioBridge: bridge,
            audioTransport: transport,
            toleranceSeconds: options.toleranceSeconds,
            maximumQueuedFrames: options.maximumQueuedFrames,
            present: options.present,
          }); } catch (error) { bridge.dispose(); throw error; }
        } catch (error) { transport.dispose(); throw error; }
        const rawDispose = coordinator.dispose.bind(coordinator);
        let disposed = false;
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          try { rawDispose(); } finally { try { bridge.dispose(); } finally { release(); } }
        };
        Object.defineProperty(coordinator, "dispose", { configurable: true, value: dispose });
        lease.addEventListener("abort", dispose, { once: true });
        return registerPresentation(coordinator);
      }, coordinator => coordinator.dispose(), { sessions: 1 });
    },

    createCaptureSession(signal?: AbortSignal): VFXCaptureSession {
      mountSignal.throwIfAborted();
      signal?.throwIfAborted();
      return scope.acquire(signal, (lease, release) => {
        const session = service.createSession({
          signal: lease,
          appId,
          capability,
          reauthorise: allowed,
          reauthoriseElement: () => !lease.aborted && allowed("display") && permissions().includes("video.capture.element") && authorise("video.capture.element"),
        });
        let disposed = false;
        const privacyBindings = new Map<VFXCaptureKind, () => void>();
        let requestedKind: VFXCaptureKind | null = null;
        const unsubscribePrivacy = session.subscribe(() => {
          const kind = session.kind ?? requestedKind;
          if (disposed || !kind) return;
          if (session.state === "denied") privacyForKind?.(kind).observe("denied");
          else if (session.state === "active") privacyForKind?.(kind).observe("granted");
        });
        const bindPrivacy = (kind: VFXCaptureKind) => {
          const privacy = privacyForKind?.(kind);
          privacy?.assertRequestAllowed();
          if (privacy && !privacyBindings.has(kind)) privacyBindings.set(kind, privacy.bindResource(dispose));
          return privacy;
        };
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          unsubscribePrivacy();
          for (const unbind of privacyBindings.values()) unbind();
          privacyBindings.clear();
          try { session.dispose(); } finally { release(); }
        };
        lease.addEventListener("abort", dispose, { once: true });
        return Object.freeze<VFXCaptureSession>({
          get state() { return session.state; },
          get kind() { return session.kind; },
          get settings() { return session.settings; },
          get capabilities() { return session.capabilities; },
          async getAuthorizationStatus(kind = "camera") {
            if (disposed || lease.aborted) return "unavailable";
            if (!permissions().includes(capabilityFor(kind))) return "denied";
            const privacy = privacyForKind?.(kind);
            return privacy ? privacy.getAuthorizationStatus(() => session.getAuthorizationStatus(kind)) : session.getAuthorizationStatus(kind);
          },
          enumerateDevices: () => session.enumerateDevices(),
          async requestCamera(request) {
            requireCapability("camera");
            requestedKind = "camera";
            const privacy = bindPrivacy("camera");
            return privacy ? privacy.request(signal => session.requestCamera({ ...request, signal }), { signal: request?.signal, dispose }) : session.requestCamera(request);
          },
          async requestDisplay(request) {
            requireCapability("display");
            requestedKind = "display";
            const privacy = bindPrivacy("display");
            return privacy ? privacy.request(signal => session.requestDisplay({ ...request, signal }), { signal: request?.signal, dispose }) : session.requestDisplay(request);
          },
          async setContentFilter(filter, signal) {
            lease.throwIfAborted();
            signal?.throwIfAborted();
            requireCapability("display");
            if (!permissions().includes("video.capture.element") || !authorise("video.capture.element"))
              throw securityError("SynWare capability video.capture.element must be declared and authorised.");
            if (!session.setContentFilter) throw new DOMException("Element capture is unavailable.", "NotSupportedError");
            await session.setContentFilter(filter, signal);
            lease.throwIfAborted();
            requireCapability("display");
            if (!permissions().includes("video.capture.element") || !authorise("video.capture.element")) {
              dispose();
              throw securityError("SynWare capability video.capture.element was revoked.");
            }
          },
          suspend: () => session.suspend(),
          resume: async () => {
            const kind = session.kind;
            if (kind) requireCapability(kind);
            await session.resume();
          },
          subscribe: (listener) => session.subscribe(listener),
          dispose,
        });
      }, (session) => session.dispose(), { sessions: 1 });
    },
  });
}
