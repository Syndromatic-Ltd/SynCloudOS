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

import { useEffect } from "react";

const occlusionCounts = new WeakMap<Document, number>();

/**
 * Reference-counts fullscreen modal/overlay occluders (System Preferences,
 * system alerts/About dialogs, Chronosphere) on the document root so
 * underlying continuous WebGL/3D effects can pause while covered. This avoids
 * 60fps backdrop-filter re-blurs and mobile GPU tile thrashing.
 */
export function useNSEModalOcclusion(active: boolean, targetDocument?: Document | null): void {
  useEffect(() => {
    if (!active) return;
    const doc = targetDocument ?? (typeof document !== "undefined" ? document : null);
    if (!doc?.documentElement) return;
    const next = (occlusionCounts.get(doc) ?? 0) + 1;
    occlusionCounts.set(doc, next);
    if (next === 1) doc.documentElement.setAttribute("data-nse-modal-open", "true");
    return () => {
      const remaining = Math.max(0, (occlusionCounts.get(doc) ?? 1) - 1);
      if (remaining === 0) {
        occlusionCounts.delete(doc);
        doc.documentElement.removeAttribute("data-nse-modal-open");
      } else {
        occlusionCounts.set(doc, remaining);
      }
    };
  }, [active, targetDocument]);
}
