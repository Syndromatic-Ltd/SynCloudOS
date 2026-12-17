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

/** The longest page drawing waits for the document's animations to finish. */
const PRESENTATION_SETTLE_LIMIT_MS = 1500;

function finiteAndRunning(animation: Animation): boolean {
  if (animation.playState !== "running") return false;
  const end = Number(animation.effect?.getComputedTiming().endTime);
  return Number.isFinite(end);
}

/**
 * Resolves once no finite animation is running anywhere in the document, such as a
 * launch zoom or a book's cover swing. Rasterising a page holds the main thread, so
 * it waits for these rather than costing them frames. Never waits past the limit.
 */
export async function presentationSettled(document: Document, signal?: AbortSignal): Promise<void> {
  if (typeof document.getAnimations !== "function") return;
  const deadline = performance.now() + PRESENTATION_SETTLE_LIMIT_MS;
  for (;;) {
    signal?.throwIfAborted();
    const busy = document.getAnimations().filter(finiteAndRunning);
    const remaining = deadline - performance.now();
    if (!busy.length || remaining <= 0) return;
    await Promise.race([
      Promise.all(busy.map((animation) => animation.finished.catch(() => undefined))),
      new Promise<void>((done) => setTimeout(done, remaining)),
    ]);
    // One frame for animations that start as others end, as a delayed zoom does.
    await new Promise<void>((done) => setTimeout(done, 16));
  }
}
