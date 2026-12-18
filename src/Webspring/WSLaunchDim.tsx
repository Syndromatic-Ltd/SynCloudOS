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

import { useRef } from "react";
import { AnimationDefaults, Presence, useNSEPresentation, type PresentationSpec } from "../NSE/Animation";

/** The launch dim's resting opacity (its model value) and the AnimationFX
 * presentations that bring it in over the Board or Dial and take it away. */
export interface WebspringLaunchDimMotion {
  readonly opacity: number;
  readonly enter: PresentationSpec;
  readonly exit: PresentationSpec;
}

const fade = (from: number, to: number, duration: number, timing: PresentationSpec["timing"], delay = 0): PresentationSpec =>
  Object.freeze({
    duration,
    timing,
    ...(delay > 0 ? { delay } : {}),
    tracks: Object.freeze([Object.freeze({ keyPath: "opacity" as const, values: Object.freeze([from, to]) })]),
  });

const dim = (
  opacity: number,
  enterDuration: number,
  exitDuration: number,
  enterTiming: PresentationSpec["timing"],
  exitTiming: PresentationSpec["timing"],
  exitDelay = 0,
): WebspringLaunchDimMotion =>
  Object.freeze({
    opacity,
    enter: fade(0, opacity, enterDuration, enterTiming),
    exit: fade(opacity, 0, exitDuration, exitTiming, exitDelay),
  });

const undimCurve: PresentationSpec["timing"] = Object.freeze({ kind: "cubic-bezier", x1: 0.25, y1: 0, x2: 0.45, y2: 1 });
// Hold the dimmed backdrop briefly as the closing app clears the viewport edges,
// then smoothly undim as the launcher icons fly back into place.
const standard = dim(0.94, 0.42, 0.46, "ease-out", undimCurve, 0.14);
const reduced = dim(0.76, AnimationDefaults.durationSeconds.reducedFade, AnimationDefaults.durationSeconds.reducedFade, "ease-in-out", "ease-in-out");

export function resolveWebspringLaunchDimMotion(reducedMotion: boolean): WebspringLaunchDimMotion {
  return reducedMotion ? reduced : standard;
}

function LaunchDim({ motion }: { motion: WebspringLaunchDimMotion }) {
  const dimRef = useRef<HTMLDivElement>(null);
  useNSEPresentation(dimRef, motion);
  // As with a Core Animation layer, the element holds its model value and the
  // presentation animates over it; nothing is left applied once it settles.
  return <div ref={dimRef} data-nse-part="backdrop" data-nse-role="launch" className="webspring-launch-dim" aria-hidden="true" style={{ opacity: motion.opacity }} />;
}

/** Dims the launcher while an application launches, fading out as it leaves. */
export function WSLaunchDim({ visible, motion }: { visible: boolean; motion: WebspringLaunchDimMotion }) {
  return <Presence>{visible ? <LaunchDim motion={motion} /> : null}</Presence>;
}
