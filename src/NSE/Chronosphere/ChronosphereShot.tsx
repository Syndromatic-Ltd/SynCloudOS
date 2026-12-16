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

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { isNSEViewCopy, mountNSEViewCopy, type NSEViewCopy } from "../Graphics/copyNSEView";

/** A captured surface: a picture's URL, or a still copy of the live view (copyNSEView). */
export type ChronosphereShot = string | NSEViewCopy;

/** The background that draws a picture shot; a copy draws itself with {@link ChronosphereShotCopy}. */
export function chronosphereShotBackground(shot: ChronosphereShot | null | undefined): CSSProperties {
  return typeof shot === "string" ? { backgroundImage: `url("${shot}")` } : {};
}

/** A copied view, filling its positioned parent. Renders nothing for a picture shot. */
export function ChronosphereShotCopy({ shot }: { readonly shot: ChronosphereShot | null | undefined }) {
  const host = useRef<HTMLSpanElement>(null);
  const copy = isNSEViewCopy(shot) ? shot : null;
  useLayoutEffect(() => {
    if (!copy || !host.current) return;
    return mountNSEViewCopy(host.current, copy);
  }, [copy]);
  if (!copy) return null;
  return <span ref={host} aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", borderRadius: "inherit" }} />;
}
