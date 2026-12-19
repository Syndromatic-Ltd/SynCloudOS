/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DFXTime } from "../DFXTime";
import { DFXWallTime } from "../DFXWallTime";
import { clientError, maximumNanoseconds } from "./time";

interface Timer {
  deadline: DFXTime | DFXWallTime;
  leeway: number;
  strict: boolean;
  fire: () => void;
}
interface TimerGroup {
  timers: Timer[];
  start: number;
  end: number;
  strict: boolean;
  handle: ReturnType<typeof setTimeout> | null;
}
const timers = new Set<Timer>();
const groups = new Set<TimerGroup>();
const timerToGroup = new Map<Timer, TimerGroup>();
const maximumHostDelay = 2_147_483_647;
let firing = false;

/** Subtract in the clock's actual representation before converting to milliseconds. */
export function remainingNanoseconds(deadline: DFXTime | DFXWallTime): number {
  if (deadline instanceof DFXTime)
    return deadline.uptimeNanoseconds === maximumNanoseconds ? Infinity : deadline.uptimeNanoseconds - DFXTime.now().uptimeNanoseconds;
  if (deadline instanceof DFXWallTime) {
    if (deadline.rawValue === DFXWallTime.distantFuture.rawValue) return Infinity;
    // Wall raw values are unsigned negative epochs, so their order is reversed.
    return Number(DFXWallTime.now().rawValue - deadline.rawValue);
  }
  return clientError("invalid dispatch deadline");
}

function disarmGroup(group: TimerGroup): void {
  if (group.handle !== null) {
    clearTimeout(group.handle);
    group.handle = null;
  }
}

function armGroup(group: TimerGroup, delayMs: number): void {
  disarmGroup(group);
  group.handle = setTimeout(
    () => {
      group.handle = null;
      groups.delete(group);
      firing = true;
      const snapshot = group.timers.slice();
      group.timers.length = 0;
      try {
        for (let i = 0; i < snapshot.length; i++) {
          const timer = snapshot[i]!;
          timerToGroup.delete(timer);
          if (timers.has(timer) && remainingNanoseconds(timer.deadline) <= 0) {
            timers.delete(timer);
            timer.fire();
          }
        }
      } finally {
        firing = false;
        // Re-arm any remaining or newly-scheduled timers not yet assigned to a group.
        for (const timer of timers) {
          if (!timerToGroup.has(timer)) insertIntoGroups(timer);
        }
      }
    },
    Math.min(maximumHostDelay, Math.max(0, delayMs)),
  );
}

/** Inserts a single timer incrementally into an overlapping non-strict group or creates a new group — O(G) instead of cancelling & rebuilding all host timers. */
function insertIntoGroups(timer: Timer): void {
  const remaining = remainingNanoseconds(timer.deadline);
  if (!Number.isFinite(remaining)) return;
  const now = performance.now();
  const due = Math.max(0, remaining / 1e6);
  const start = now + due;
  const end = start + (timer.strict ? 0 : timer.leeway / 1e6);
  if (!timer.strict) {
    for (const group of groups) {
      if (!group.strict && start <= group.end && end >= group.start) {
        group.timers.push(timer);
        timerToGroup.set(timer, group);
        const prevStart = group.start;
        if (start > group.start) group.start = start;
        if (end < group.end) group.end = end;
        if (group.start !== prevStart || group.handle === null) {
          armGroup(group, Math.max(0, group.start - now));
        }
        return;
      }
    }
  }
  const group: TimerGroup = { timers: [timer], start, end, strict: timer.strict, handle: null };
  groups.add(group);
  timerToGroup.set(timer, group);
  armGroup(group, due);
}

/** Internal timer registration; cancellation is idempotent. Infinite deadlines never arm. */
export function scheduleTimer(deadline: DFXTime | DFXWallTime, leeway: number, strict: boolean, fire: () => void): () => void {
  if (remainingNanoseconds(deadline) === Infinity) return () => {};
  const timer: Timer = { deadline, leeway, strict, fire };
  timers.add(timer);
  if (!firing) insertIntoGroups(timer);
  return () => {
    if (!timers.delete(timer)) return;
    const group = timerToGroup.get(timer);
    if (!group) return;
    timerToGroup.delete(timer);
    const idx = group.timers.indexOf(timer);
    if (idx >= 0) group.timers.splice(idx, 1);
    if (group.timers.length === 0) {
      disarmGroup(group);
      groups.delete(group);
    }
  };
}
