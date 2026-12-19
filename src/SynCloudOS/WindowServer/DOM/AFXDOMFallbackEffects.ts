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

export interface AFXDOMEffectState {
  backdropFilter: string;
  filter: string;
  pausedBackdrop: boolean;
}

/**
 * Applies DOM fallback visual effects (backdrop blur, filter, squircle corners)
 * while automatically pausing expensive background `backdrop-filter` passes during
 * active fullscreen/window transitions to prevent GPU readback stalls.
 */
export function applyAFXDOMEffect(
  style: CSSStyleDeclaration,
  state: AFXDOMEffectState,
  backdropFilter: string | null | undefined,
  filter: string | null | undefined,
  inTransition = false,
): void {
  const effectiveBackdrop = inTransition ? "none" : (backdropFilter ?? "");
  if (effectiveBackdrop !== state.backdropFilter) {
    state.backdropFilter = effectiveBackdrop;
    style.backdropFilter = effectiveBackdrop;
    style.setProperty("-webkit-backdrop-filter", effectiveBackdrop);
  }
  state.pausedBackdrop = inTransition && Boolean(backdropFilter && backdropFilter !== "none");

  const effectiveFilter = filter ?? "";
  if (effectiveFilter !== state.filter) {
    state.filter = effectiveFilter;
    style.filter = effectiveFilter;
  }
}
