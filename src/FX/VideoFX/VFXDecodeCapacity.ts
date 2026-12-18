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

/**
 * What this device can decode in real time, for every app sharing it.
 *
 * Like VideoToolbox's hardware session limits, the platform owns the number,
 * not each app: an app sizes its working set from this snapshot instead of a
 * constant measured on one machine. The first estimate comes from the device
 * (cores, memory, form factor, hardware decode for the codec); it is then
 * corrected from what the decoders actually deliver while saturated, and from
 * decoders the device refuses to provide.
 */
export interface VFXDecodeCapacity {
  /** Concurrent decoder sessions this device sustains across all apps. */
  readonly sessions: number;
  /** Aggregate real-time decode throughput in coded pixels per second. */
  readonly pixelsPerSecond: number;
  /** Configured frame memory decoders may hold across all apps, in bytes. */
  readonly configuredBytes: number;
  /** Coarse class, for policies that only need a size. */
  readonly tier: "constrained" | "standard" | "high";
  /** Whether the common video codecs decode in hardware; null until known. */
  readonly hardwareDecode: boolean | null;
  /** True once live measurements have corrected the device estimate. */
  readonly measured: boolean;
}

/** Device facts a platform adapter reports. Unknown values are null. */
export interface VFXDecodeDeviceProfile {
  readonly logicalCores: number | null;
  /** Approximate device memory in GiB (browsers cap this, e.g. at 8). */
  readonly memoryGiB: number | null;
  /** Phone or tablet class hardware: big.LITTLE cores, shared thermals. */
  readonly mobile: boolean;
  /** Resolves whether VP9 1080p decodes in hardware, or null if unknown. */
  readonly hardwareDecode?: () => Promise<boolean | null>;
}

/** Software decode per logical core, measured on the reference workstation
 * (32 threads delivered about 770 megapixels per second of VP8/VP9). */
const SOFTWARE_PIXELS_PER_CORE = { desktop: 24e6, mobile: 8e6 } as const;
/** Fixed-function decoders: conservative shares of what one block sustains. */
const HARDWARE_PIXELS_PER_SECOND = { desktop: 1.2e9, mobile: 4e8 } as const;
/** Android and iOS expose a small pool of hardware decoder instances. */
const MOBILE_HARDWARE_SESSIONS = 12;
const MOBILE_SOFTWARE_SESSIONS = 6;
const MAXIMUM_SESSIONS = 256;
const MiB = 1024 * 1024;

export function estimateVFXDecodeCapacity(
  profile: VFXDecodeDeviceProfile,
  hardwareDecode: boolean | null = null,
): VFXDecodeCapacity {
  const form = profile.mobile ? "mobile" : "desktop";
  const cores = Math.max(1, Math.min(256, Math.floor(profile.logicalCores ?? (profile.mobile ? 8 : 4))));
  const memory = profile.memoryGiB ?? (profile.mobile ? 4 : 8);
  const software = cores * SOFTWARE_PIXELS_PER_CORE[form];
  const pixelsPerSecond = hardwareDecode ? Math.max(software, HARDWARE_PIXELS_PER_SECOND[form]) : software;
  // Little memory halves the session pool: every session holds reference frames.
  const memoryScale = memory <= 2 ? .25 : memory <= 4 ? .5 : 1;
  const sessions = profile.mobile
    ? Math.max(2, Math.round((hardwareDecode ? MOBILE_HARDWARE_SESSIONS : MOBILE_SOFTWARE_SESSIONS) * memoryScale))
    : Math.max(8, Math.min(MAXIMUM_SESSIONS, Math.round(cores * 6 * memoryScale)));
  const configuredBytes = Math.round(Math.min(192 * MiB, Math.max(32 * MiB, memory * (profile.mobile ? 12 : 24) * MiB)));
  const tier = profile.mobile || cores <= 4 || memory <= 2 ? "constrained"
    : cores >= 16 && memory >= 8 ? "high" : "standard";
  return Object.freeze({ sessions, pixelsPerSecond, configuredBytes, tier, hardwareDecode, measured: false });
}

const WINDOW_MS = 2_000;
/** A window counts as saturated when this share of it had a decode backlog. */
const SATURATED_SHARE = .9;

/**
 * Keeps the platform's capacity honest. Throughput is only learned while the
 * decoders are saturated (work was queued the whole window): then what they
 * delivered is what the device can do. A refused decoder lowers the session
 * pool below the number that was live when it was refused.
 */
export class VFXDecodeCapacityTracker {
  #estimate: VFXDecodeCapacity;
  #current: VFXDecodeCapacity;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  #windowStart = 0;
  #windowPixels = 0;
  #backlogSince: number | null = null;
  #backlogMs = 0;

  constructor(profile: VFXDecodeDeviceProfile, now: () => number = () => globalThis.performance?.now() ?? Date.now()) {
    this.#now = now;
    this.#estimate = estimateVFXDecodeCapacity(profile);
    this.#current = this.#estimate;
    this.#windowStart = now();
    const probe = profile.hardwareDecode;
    if (probe) void probe().then((hardware) => {
      if (hardware === null) return;
      const refined = estimateVFXDecodeCapacity(profile, hardware);
      this.#estimate = refined;
      // Learned limits stay: hardware support raises only the device ceiling.
      this.#publish(this.#current.measured
        ? Object.freeze({ ...this.#current, hardwareDecode: hardware,
          pixelsPerSecond: Math.min(this.#current.pixelsPerSecond, refined.pixelsPerSecond),
          sessions: Math.min(this.#current.sessions, refined.sessions) })
        : refined);
    }, () => undefined);
  }

  snapshot(): VFXDecodeCapacity { return this.#current; }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /** Whether work is queued behind any decoder. Call when that changes. */
  setBacklogged(backlogged: boolean): void {
    const now = this.#now();
    if (backlogged && this.#backlogSince === null) this.#backlogSince = now;
    else if (!backlogged && this.#backlogSince !== null) {
      this.#backlogMs += now - this.#backlogSince;
      this.#backlogSince = null;
    }
    this.#roll(now);
  }

  /** One decoded frame of `pixels` coded pixels reached its consumer. */
  recordOutput(pixels: number): void {
    if (!(pixels > 0)) return;
    this.#windowPixels += pixels;
    this.#roll(this.#now());
  }

  /** The device refused or lost a decoder while `liveSessions` were open. */
  recordResourceFailure(liveSessions: number): void {
    const sessions = Math.max(1, Math.min(this.#current.sessions, Math.floor(liveSessions) - 1));
    if (sessions === this.#current.sessions) return;
    this.#publish(Object.freeze({ ...this.#current, sessions, measured: true }));
  }

  #roll(now: number): void {
    const elapsed = now - this.#windowStart;
    if (elapsed < WINDOW_MS) return;
    const backlog = this.#backlogMs + (this.#backlogSince === null ? 0 : now - Math.max(this.#backlogSince, this.#windowStart));
    const delivered = this.#windowPixels * 1000 / elapsed;
    this.#windowStart = now;
    this.#windowPixels = 0;
    this.#backlogMs = 0;
    if (this.#backlogSince !== null) this.#backlogSince = now;
    const current = this.#current.pixelsPerSecond;
    let next = current;
    if (backlog >= elapsed * SATURATED_SHARE && delivered > 0) {
      // Saturated: the delivered rate is the device's rate. Move most of the way.
      next = current + (delivered - current) * .5;
    } else if (delivered > current) {
      // Delivered more than believed without even saturating: believe it.
      next = delivered;
    }
    next = Math.min(this.#estimate.pixelsPerSecond * 2, Math.max(this.#estimate.pixelsPerSecond * .1, next));
    if (Math.abs(next - current) < current * .05) return;
    this.#publish(Object.freeze({ ...this.#current, pixelsPerSecond: next, measured: true }));
  }

  #publish(next: VFXDecodeCapacity): void {
    this.#current = next;
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch { /* a listener cannot break the platform */ }
    }
  }
}

/** Decoder errors that mean the device ran out of decoders, not bad media. */
export function isVFXDecoderResourceFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "QuotaExceededError") return true;
  // Chrome reports an exhausted MediaCodec pool as a generic decode or
  // operation failure; corrupt media is caught earlier by the demuxer checks.
  return (error.name === "EncodingError" || error.name === "OperationError" || error.name === "NotSupportedError")
    && !/codec.*unsupported|unsupported codec/i.test(error.message);
}
