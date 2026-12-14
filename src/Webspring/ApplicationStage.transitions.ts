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

import { useMemo, type CSSProperties } from "react";
import {
  AnimationDefaults,
  nseTransformStyle,
  useNSEAnimationEnvironment,
  type PresentationEnter,
  type PresentationSpec,
  type PresentationTrack,
  type TransformComponents,
} from "../NSE/Animation";
import type { AFXAnimationTiming } from "../FX/AnimationFX/animationTypes";

export type ApplicationStageRole = "incoming" | "outgoing" | null;

/** One stage element's AnimationFX presentation. The element's style is the
 * model value for `state`; `enter` presents a state change and `exit` plays
 * before the stage removes the element. */
export interface ApplicationStagePartMotion {
  readonly state: string;
  readonly style: CSSProperties;
  readonly enter: PresentationEnter;
  readonly exit: PresentationSpec | null;
}

export interface ApplicationStageMotion {
  /** The app view frame: its fade, and its slide during a MultiSwitch. */
  readonly root: ApplicationStagePartMotion;
  /** The window surface: the launch zoom, and its plane during a MultiSwitch. */
  readonly surface: ApplicationStagePartMotion;
  readonly navigationBack: PresentationSpec | null;
  readonly navigationTitle: PresentationSpec | null;
}

export interface ApplicationStageMotionInput {
  readonly reducedMotion: boolean;
  readonly role: ApplicationStageRole;
  /** Mounted and painted, but not yet presented. */
  readonly staged: boolean;
  /** The app launches from Webspring: the zoom waits for the launch choreography. */
  readonly launching: boolean;
  /** How a launch zoom follows the launcher's own choreography. */
  readonly launchZoom?: Readonly<{ delay: number; duration: number; easing: keyof typeof AnimationDefaults.easing }>;
  readonly presentationMotion?: "host" | "content";
}

const { standard: material, decelerate } = AnimationDefaults.easing;
const reducedFade = AnimationDefaults.durationSeconds.reducedFade;
const bezier = (x1: number, y1: number, x2: number, y2: number): AFXAnimationTiming =>
  Object.freeze({ kind: "cubic-bezier", x1, y1, x2, y2 });
const closeShrinkEase = bezier(0.22, 0.72, 0.32, 1);
const multiSwitchEase = bezier(0.55, 0.06, 0.18, 1);
const multiSwitchSettleEase = bezier(0.33, 0.01, 0.22, 1);
// The outgoing plane trails the incoming one, so the incoming app slides over it.
const multiSwitchTrailEase = bezier(0.6, 0.02, 0.5, 1);
// Framer's default tween for a value without a transition, and its default
// ease for a tween given only a duration.
const framerDefaultEase = bezier(0.25, 0.1, 0.35, 1);
const framerTween = "ease-in-out";
const multiSwitchDuration = 0.72;

const opacityTrack = (values: readonly number[], keyTimes?: readonly number[]): PresentationTrack =>
  Object.freeze({ keyPath: "opacity", values: Object.freeze(values), ...(keyTimes ? { keyTimes: Object.freeze(keyTimes) } : {}) });
const transformTrack = (values: readonly TransformComponents[], options: Partial<Pick<Extract<PresentationTrack, { keyPath: "transform" }>, "keyTimes" | "unit" | "timingFunctions">> = {}): PresentationTrack =>
  Object.freeze({ keyPath: "transform", values: Object.freeze(values), ...options });
const spec = (duration: number, timing: AFXAnimationTiming, tracks: readonly PresentationTrack[], delay = 0): PresentationSpec =>
  Object.freeze({ duration, timing, tracks: Object.freeze(tracks), ...(delay > 0 ? { delay } : {}) });
const fade = (from: number, to: number, duration: number, timing: AFXAnimationTiming, delay = 0) =>
  spec(duration, timing, [opacityTrack([from, to])], delay);
/** Presents only a fresh element (mount, launch from staging, or re-entry). */
const onPresentation = (presentation: PresentationSpec) =>
  (previous: string | null) => previous === null || previous === "staged" ? presentation : null;
const onMount = (presentation: PresentationSpec) =>
  (previous: string | null) => previous === null ? presentation : null;

// The outgoing MultiSwitch plane recedes and leans well inward while its CSS
// scrim overlay dims it on the compositor (avoiding filter: brightness(), which
// corrupts 3D tiles on mobile Skia GPUs); the incoming plane settles forward
// from a mirrored lean. Sinking early keeps the incoming plane in front.
const outgoingKeyTimes = [0, 0.4, 1];
const outgoingPoses: readonly TransformComponents[] = [
  { scale: 0.96, z: -40, rotateY: 4 },
  { scale: 0.8, z: -380, rotateY: 30 },
  { scale: 0.78, z: -480, rotateY: 40 },
];
const outgoingOpacity = [1, 1, 0.94];
const outgoingSurface = spec(multiSwitchDuration, framerTween, [
  opacityTrack(outgoingOpacity, outgoingKeyTimes),
  transformTrack(outgoingPoses, { keyTimes: outgoingKeyTimes }),
]);
const outgoingSurfaceStyle: CSSProperties = Object.freeze({
  opacity: outgoingOpacity.at(-1),
  transform: nseTransformStyle(outgoingPoses.at(-1)!),
});
const incomingSurface = spec(multiSwitchDuration, framerTween, [transformTrack([
  { scale: 0.84, z: -300, rotateY: -34 },
  { scale: 0.86, z: -160, rotateY: -18 },
  {},
], { keyTimes: [0, 0.5, 1], timingFunctions: [framerTween, multiSwitchSettleEase] })]);
const outgoingRootPose: TransformComponents = { x: -72 };
const outgoingRoot = spec(multiSwitchDuration, multiSwitchTrailEase, [transformTrack([{}, outgoingRootPose], { unit: "vw" })]);
const incomingRoot = spec(multiSwitchDuration, multiSwitchEase, [transformTrack([{ x: 118 }, {}], { unit: "vw" })]);

const modelOpacity = (style: CSSProperties) => typeof style.opacity === "number" ? style.opacity : 1;

/** The stage's presentations for one app view in one role. Timings match the
 * Framer definitions they replace. */
const defaultLaunchZoom = Object.freeze({ delay: 0.42, duration: 0.52, easing: "decelerate" as const });

export function resolveApplicationStageMotion({ reducedMotion, role, staged, launching, launchZoom = defaultLaunchZoom, presentationMotion = "host" }: ApplicationStageMotionInput): ApplicationStageMotion {
  if (presentationMotion === "content") {
    const part: ApplicationStagePartMotion = { state: staged ? "staged" : "presented", style: staged ? { opacity: 0 } : {}, enter: null, exit: null };
    return { root: { ...part, state: staged ? "staged" : role ?? "presented" }, surface: part, navigationBack: null, navigationTitle: null };
  }
  const root = ((): Omit<ApplicationStagePartMotion, "exit"> => {
    if (role === "incoming") return {
      state: "incoming", style: {},
      enter: onMount(reducedMotion ? fade(0, 1, 0.14, material) : incomingRoot),
    };
    if (role === "outgoing") return reducedMotion
      ? { state: "outgoing", style: { opacity: 0 }, enter: fade(1, 0, reducedFade, material) }
      : { state: "outgoing", style: { transform: nseTransformStyle(outgoingRootPose, "vw") }, enter: outgoingRoot };
    if (staged) return { state: "staged", style: { opacity: 0 }, enter: null };
    return { state: "presented", style: {}, enter: onPresentation(fade(0, 1, 0.3, framerDefaultEase)) };
  })();
  const rootOpacity = modelOpacity(root.style);

  const surface = ((): Omit<ApplicationStagePartMotion, "exit"> => {
    if (role === "incoming") return {
      state: "incoming", style: {},
      enter: onMount(reducedMotion ? fade(0, 1, 0.14, material) : incomingSurface),
    };
    if (role === "outgoing") return reducedMotion
      ? { state: "outgoing", style: { opacity: 0 }, enter: fade(1, 0, reducedFade, material) }
      : { state: "outgoing", style: outgoingSurfaceStyle, enter: outgoingSurface };
    if (staged) return {
      state: "staged",
      style: reducedMotion ? { opacity: 0 } : { opacity: 0, transform: nseTransformStyle({ scale: 0.04 }) },
      enter: null,
    };
    // A launch from Webspring waits for the launch choreography before zooming.
    const delay = launching ? launchZoom.delay : 0;
    const duration = launching ? launchZoom.duration : defaultLaunchZoom.duration;
    const easing = launching ? AnimationDefaults.easing[launchZoom.easing] : decelerate;
    return {
      state: "presented", style: {},
      enter: onPresentation(reducedMotion
        ? fade(0, 1, 0.14, framerTween, delay)
        : spec(duration, easing, [opacityTrack([0, 1]), transformTrack([{ scale: 0.04 }, {}])], delay)),
    };
  })();
  const surfaceOpacity = modelOpacity(surface.style);
  const surfaceScale = role === null && staged && !reducedMotion ? 0.04 : 1;

  const switching = role !== null;
  return {
    root: {
      ...root,
      exit: switching
        ? fade(rootOpacity, 0, 0.08, "linear")
        // Keep the root container opaque while the surface shrinks so the two
        // opacity tracks never multiply and fade the closing app prematurely.
        : reducedMotion
          ? fade(rootOpacity, 0, 0.08, framerTween)
          : spec(0.44, "linear", [opacityTrack([rootOpacity, rootOpacity, 0], [0, 0.9, 1])]),
    },
    surface: {
      ...surface,
      exit: switching
        ? fade(surfaceOpacity, 0, 0.01, "linear")
        : reducedMotion
          ? fade(surfaceOpacity, 0, 0.08, framerTween)
          // Pull away from the viewport edges immediately so the dimmed launcher
          // is revealed around the shrinking window before the window fades out.
          : spec(0.44, closeShrinkEase, [
              opacityTrack([surfaceOpacity, surfaceOpacity, 0, 0], [0, 0.22 / 0.44, 0.42 / 0.44, 1]),
              transformTrack([{ scale: surfaceScale }, { scale: 0 }]),
            ]),
    },
    navigationBack: reducedMotion ? null : spec(0.18, material, [opacityTrack([0, 1]), transformTrack([{ x: -8 }, {}])]),
    navigationTitle: reducedMotion ? null : spec(0.18, material, [opacityTrack([0, 1]), transformTrack([{ x: 8 }, {}])]),
  };
}

export function useApplicationStageMotion(input: Omit<ApplicationStageMotionInput, "reducedMotion">): ApplicationStageMotion {
  const { reducedMotion } = useNSEAnimationEnvironment();
  const { role, staged, launching, launchZoom, presentationMotion } = input;
  return useMemo(
    () => resolveApplicationStageMotion({ reducedMotion, role, staged, launching, launchZoom, presentationMotion }),
    [launching, launchZoom, reducedMotion, role, staged, presentationMotion],
  );
}
