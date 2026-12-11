/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. AGPL-3.0-or-later. */

import { springParameters } from "./AFXTimingFunction";

/** Perceptual spring tuning: settles in roughly `perceptualDuration` seconds; `bounce` 0 is critical, negative is over-damped. */
export interface AFXSpringValuePerceptualParameters {
  readonly perceptualDuration?: number;
  readonly bounce?: number;
}

/** Physical spring tuning. Cannot be combined with the perceptual pair. */
export interface AFXSpringValuePhysicalParameters {
  readonly mass: number;
  readonly stiffness: number;
  readonly damping: number;
}

interface AFXSpringValueCommonOptions {
  readonly value?: number;
  readonly target?: number;
  readonly velocity?: number;
  /** Displacement below which the spring may come to rest. Default 0.001. */
  readonly restDelta?: number;
  /** Speed, in units per second, below which the spring may come to rest. Default 0.01. */
  readonly restVelocity?: number;
}

export type AFXSpringValueOptions = AFXSpringValueCommonOptions &
  (
    | (AFXSpringValuePerceptualParameters & { readonly mass?: never; readonly stiffness?: never; readonly damping?: never })
    | (AFXSpringValuePhysicalParameters & { readonly perceptualDuration?: never; readonly bounce?: never })
  );

const minimumDuration = 0.07, maximumDuration = 10, regimeTolerance = 1e-6;

function finite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RangeError(`AFXSpringValue: ${name} must be a finite number.`);
  return value;
}

function checkPerceptual(perceptualDuration: number, bounce: number): void {
  finite("perceptualDuration", perceptualDuration);
  finite("bounce", bounce);
  if (perceptualDuration < minimumDuration || perceptualDuration > maximumDuration)
    throw new RangeError(`AFXSpringValue: perceptualDuration must be between ${minimumDuration} and ${maximumDuration} seconds.`);
  if (!(bounce > -1 && bounce < 1)) throw new RangeError("AFXSpringValue: bounce must be strictly between -1 and 1.");
}

/**
 * A single animated number driven by an analytically solved damped spring.
 * Each `step` advances the closed-form solution, so the trajectory is identical at any frame rate.
 */
export class AFXSpringValue {
  #value: number;
  #target: number;
  #velocity: number;
  #mass = 1;
  #stiffness = 0;
  #damping = 0;
  #perceptualDuration: number | undefined;
  #bounce: number | undefined;
  readonly restDelta: number;
  readonly restVelocity: number;

  constructor(options: AFXSpringValueOptions = {}) {
    const physical = options.mass !== undefined || options.stiffness !== undefined || options.damping !== undefined;
    const perceptual = options.perceptualDuration !== undefined || options.bounce !== undefined;
    if (physical && perceptual)
      throw new TypeError("AFXSpringValue: pass either perceptualDuration/bounce or mass/stiffness/damping, not both.");
    this.#value = finite("value", options.value ?? 0);
    this.#target = finite("target", options.target ?? this.#value);
    this.#velocity = finite("velocity", options.velocity ?? 0);
    this.restDelta = finite("restDelta", options.restDelta ?? 0.001);
    this.restVelocity = finite("restVelocity", options.restVelocity ?? 0.01);
    if (this.restDelta < 0 || this.restVelocity < 0) throw new RangeError("AFXSpringValue: rest thresholds must not be negative.");
    if (physical) {
      const { mass, stiffness, damping } = options as AFXSpringValuePhysicalParameters;
      if (mass === undefined || stiffness === undefined || damping === undefined)
        throw new TypeError("AFXSpringValue: mass, stiffness and damping must be given together.");
      if (!(finite("mass", mass) > 0) || !(finite("stiffness", stiffness) > 0) || !(finite("damping", damping) > 0))
        throw new RangeError("AFXSpringValue: mass, stiffness and damping must be positive.");
      this.#mass = mass;
      this.#stiffness = stiffness;
      this.#damping = damping;
    } else {
      this.setParameters({ perceptualDuration: options.perceptualDuration ?? 0.5, bounce: options.bounce ?? 0 });
    }
  }

  get value(): number { return this.#value; }
  get target(): number { return this.#target; }
  /** Units per second. */
  get velocity(): number { return this.#velocity; }
  get perceptualDuration(): number | undefined { return this.#perceptualDuration; }
  get bounce(): number | undefined { return this.#bounce; }
  get mass(): number { return this.#mass; }
  get stiffness(): number { return this.#stiffness; }
  get damping(): number { return this.#damping; }
  /** True when the value sits on the target with no velocity. */
  get atRest(): boolean { return this.#value === this.#target && this.#velocity === 0; }

  /** Moves the rest point; the current value and velocity carry over. */
  setTarget(target: number): void {
    this.#target = finite("target", target);
  }

  /** Places the value directly, with an optional velocity in units per second. */
  setValue(value: number, velocity = 0): void {
    this.#value = finite("value", value);
    this.#velocity = finite("velocity", velocity);
  }

  /** Retunes the spring with the perceptual pair; omitted fields keep their current value. */
  setParameters(parameters: AFXSpringValuePerceptualParameters): void {
    const perceptualDuration = parameters.perceptualDuration ?? this.#perceptualDuration ?? 0.5;
    const bounce = parameters.bounce ?? this.#bounce ?? 0;
    checkPerceptual(perceptualDuration, bounce);
    const { mass, stiffness, damping } = springParameters(perceptualDuration, bounce);
    this.#perceptualDuration = perceptualDuration;
    this.#bounce = bounce;
    this.#mass = mass;
    this.#stiffness = stiffness;
    this.#damping = damping;
  }

  /** Jumps to the target and stops. */
  settle(): void {
    this.#value = this.#target;
    this.#velocity = 0;
  }

  /** Advances by `seconds`. Returns true while the spring is still moving. */
  step(seconds: number): boolean {
    if (!(finite("seconds", seconds) >= 0)) throw new RangeError("AFXSpringValue: step duration must not be negative.");
    if (this.atRest) return false;
    if (seconds > 0) {
      const [x, v] = this.#solve(this.#value - this.#target, this.#velocity, seconds);
      this.#value = this.#target + x;
      this.#velocity = v;
    }
    if (Math.abs(this.#value - this.#target) < this.restDelta && Math.abs(this.#velocity) < this.restVelocity) {
      this.settle();
      return false;
    }
    return true;
  }

  /** Displacement and velocity after `t` seconds from displacement `x0` and velocity `v0`. */
  #solve(x0: number, v0: number, t: number): readonly [number, number] {
    const omega = Math.sqrt(this.#stiffness / this.#mass);
    const decay = this.#damping / (2 * this.#mass);
    const ratio = decay / omega;
    if (ratio < 1 - regimeTolerance) {
      const frequency = Math.sqrt(omega * omega - decay * decay);
      const envelope = Math.exp(-decay * t), cos = Math.cos(frequency * t), sin = Math.sin(frequency * t);
      const b = (v0 + decay * x0) / frequency;
      return [
        envelope * (x0 * cos + b * sin),
        envelope * (v0 * cos - ((decay * v0 + omega * omega * x0) / frequency) * sin),
      ];
    }
    if (ratio > 1 + regimeTolerance) {
      const root = Math.sqrt(decay * decay - omega * omega);
      const r1 = -decay + root, r2 = -decay - root;
      const c1 = (v0 - r2 * x0) / (r1 - r2), c2 = x0 - c1;
      const e1 = Math.exp(r1 * t), e2 = Math.exp(r2 * t);
      return [c1 * e1 + c2 * e2, r1 * c1 * e1 + r2 * c2 * e2];
    }
    const envelope = Math.exp(-omega * t), slope = v0 + omega * x0;
    return [(x0 + slope * t) * envelope, (v0 - omega * slope * t) * envelope];
  }
}
