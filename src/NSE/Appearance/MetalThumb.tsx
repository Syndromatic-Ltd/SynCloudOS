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

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type CSSProperties,
  type PropsWithChildren,
} from "react";
import { useNSEAppearance } from "./useNSEAppearance";
import {
  staticNSEMaterialLight,
  type MaterialLightingPort,
} from "./NSEMaterialLighting";
import "./metal-thumb.css";
export type NSEThumbMaterial = "standard" | "metal";
const LightingContext = createContext<MaterialLightingPort | null>(null);
export function MaterialLightingProvider({
  value,
  children,
}: PropsWithChildren<{ value: MaterialLightingPort | null }>) {
  return (
    <LightingContext.Provider value={value}>
      {children}
    </LightingContext.Provider>
  );
}
export function MetalThumb({ disabled = false }: { disabled?: boolean }) {
  const lighting = useContext(LightingContext),
    appearance = useNSEAppearance();
  const active =
    !disabled &&
    appearance.theme.presentation.materialLighting === "on" &&
    appearance.contrast !== "forced";
  const thumbRef = useRef<HTMLSpanElement>(null);
  const initialLight = active && lighting ? lighting.getSnapshot() : staticNSEMaterialLight;

  // Imperatively drive --nse-metal-angle and data-lighting at 60 Hz with ZERO React re-renders!
  useEffect(() => {
    const el = thumbRef.current;
    if (!el) return;
    const apply = () => {
      const light = active && lighting ? lighting.getSnapshot() : staticNSEMaterialLight;
      el.dataset.lighting = light.active ? "reactive" : "static";
      el.style.setProperty("--nse-metal-angle", `${light.angle}rad`);
    };
    apply();
    if (!active || !lighting) return undefined;
    return lighting.subscribe(apply);
  }, [active, lighting]);

  return (
    <span
      ref={thumbRef}
      className="nse-metal-thumb"
      data-nse-part="decoration"
      data-nse-material="metal"
      aria-hidden="true"
      data-lighting={initialLight.active ? "reactive" : "static"}
      style={{ "--nse-metal-angle": initialLight.angle + "rad" } as CSSProperties}
    >
      <span data-nse-part="highlight" />
      <span data-nse-part="image" />
      <span data-nse-part="border" />
    </span>
  );
}
