/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */

/** Pointer velocity in units per second. */
export interface NSEVelocity {
  readonly x: number;
  readonly y: number;
}

const capacity = 20, windowMs = 100, restMs = 40;
const still: NSEVelocity = Object.freeze({ x: 0, y: 0 });

/**
 * Estimates release velocity from recent pointer samples with an ordinary least-squares line fit.
 * Keeps at most 20 samples and only fits those within 100 ms of the newest one.
 */
export class NSEVelocityTracker {
  readonly #time = new Float64Array(capacity);
  readonly #x = new Float64Array(capacity);
  readonly #y = new Float64Array(capacity);
  #start = 0;
  #count = 0;

  get sampleCount(): number { return this.#count; }

  /** Records a position at `timeMs` (milliseconds, any monotonic clock). */
  addSample(timeMs: number, x: number, y: number): void {
    if (!Number.isFinite(timeMs) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const index = (this.#start + this.#count) % capacity;
    this.#time[index] = timeMs;
    this.#x[index] = x;
    this.#y[index] = y;
    if (this.#count < capacity) this.#count++;
    else this.#start = (this.#start + 1) % capacity;
  }

  reset(): void {
    this.#start = 0;
    this.#count = 0;
  }

  /** Velocity at `nowMs`, or zero when there are too few samples or the pointer has rested for 40 ms. */
  velocity(nowMs: number): NSEVelocity {
    if (this.#count < 2) return still;
    const newestIndex = (this.#start + this.#count - 1) % capacity;
    const newest = this.#time[newestIndex]!;
    if (nowMs - newest >= restMs) return still;
    let n = 0, sumT = 0, sumX = 0, sumY = 0, sumTT = 0, sumTX = 0, sumTY = 0;
    for (let i = this.#count - 1; i >= 0; i--) {
      const index = (this.#start + i) % capacity;
      const age = newest - this.#time[index]!;
      if (age > windowMs) break;
      const t = -age / 1000, x = this.#x[index]!, y = this.#y[index]!;
      n++; sumT += t; sumX += x; sumY += y; sumTT += t * t; sumTX += t * x; sumTY += t * y;
    }
    if (n < 2) return still;
    const denominator = n * sumTT - sumT * sumT;
    if (!(Math.abs(denominator) > 1e-12)) return still;
    return { x: (n * sumTX - sumT * sumX) / denominator, y: (n * sumTY - sumT * sumY) / denominator };
  }
}
