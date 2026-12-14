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

/** SynCloudOS shell composition surface. This is not a SynWare package entry. */
export {
  MaterialLighting,
  staticNSEMaterialLight,
} from "./Appearance/NSEMaterialLighting";
export type {
  MaterialLight,
  MaterialLightingPort,
} from "./Appearance/NSEMaterialLighting";
export { MaterialLightingProvider } from "./Appearance/MetalThumb";
export {
  FeedbackProvider,
  useNSEFeedback,
} from "./Feedback";
export { resolveNSEFocusReturnTarget, isWithinNSEFocusOrigin } from "./Focus/focusOrigin";
export { isNSEDOMNode, isNSEDOMElement, isNSEHTMLElement } from "./Focus/domRealm";
export { PresentingDocumentContext } from "./Overlays/presentingDocument";
export { useNSEModalOcclusion } from "./Overlays/modalOcclusion";

export { AlertSurface } from "./Components/NSEAlertSurface";

export { AlertBackdrop } from "./SystemUI";
export { FocusScope } from "./Focus";
export { NSEPopover } from "./Overlays/NSEPopover";
export { NSEPopup } from "./Overlays/NSEPopup";

// Window chrome and transient surfaces are drawn by NSE for framework hosts.
export { WindowTitlebarHostContext } from "./Windows/windowTitlebarContext";
export type { WindowTitlebarDocument, WindowTitlebarHost } from "./Windows/windowTitlebarContext";
export { PopoverFrame } from "./Overlays/NSEPopoverFrame";
export { applyNSEPopoverPosition, computeNSEPopoverPosition, nsePopoverEdgePlacement, nsePopoverReference } from "./Overlays/popoverPosition";
export type { NSEPopoverPosition } from "./Overlays/popoverPosition";
export { nsePopoverSpringEasing, useNSEPopoverSurface } from "./Overlays/useNSEPopoverSurface";
export { WindowSurfaceBridgeProvider } from "./Overlays/NSEWindowSurfaceBridge";
export type { WindowSurfaceRequest } from "./Overlays/NSEWindowSurfaceBridge";
export { logicalPlacementToFloatingPlacement } from "./Overlays/computeOverlayPosition";
export { registerNSEHapticFeedbackEngine } from "./Feedback/NSEHapticFeedbackManager";
export { ViewDrawingEnvironmentContext } from "./Views/NSEViewDrawingEnvironment";
// Window layout and safe areas for framework chrome, and the theme hooks system surfaces publish.
export { WindowLayoutContext, WindowLayoutModel, useNSEContentLayoutProperties } from "./Layout/windowObstructions";
export { SafeAreaMeasurementProvider, useNSEViewSafeArea } from "./Layout/useNSESafeArea";
export { useNSEDeferredDisposal } from "./interactionLifecycle";
export { createReactOwnedNSEMenu } from "./Menus/NSEMenu";
export { useMenuLifetime } from "./Menus/useMenuLifetime";
export { nseStateHooks } from "./Theme/contract/hooks";
export { useNSEThemeInteraction } from "./Theme/contract/useThemeInteraction";
export type { NSETheme } from "./Theme/NSETheme";
// System surfaces and relocated windows carry their appearance through these host-only parts.
export { RelocatedAppearance, SystemSurfaceAppearance, ViewAppearanceBoundary, useInPlaceAppearanceProjection, useNSEAppearance, useRelocatedAppearance } from "./Appearance/NSEAppearanceProvider";
export { popoverAppearance, type PopoverAppearanceMetadata } from "./Overlays/popoverAppearanceMetadata";
export { isSystemWindowSurface } from "./Overlays/systemWindowSurface";
export { setNSEHook } from "./Theme/contract/hookMirrorDOM";
export type { NSEAppTheme } from "./Theme/NSEAppTheme";
export type { ViewDrawingEnvironment } from "./Views/NSEViewDrawingEnvironment";

export { WindowTitlebarControls } from "./Windows/WindowTitlebarControls";
// The application stage draws the shared window titlebar for windowless apps.
export { WindowTitlebarView } from "./Windows/WindowTitlebarView";
export { TitlebarGlyphButton } from "./Windows/TitlebarGlyphButton";
export type { WindowTitlebarSlots } from "./Windows/windowTitlebarContext";
export { nseTopBarGlyphs } from "./Windows/Chrome/topBarAssets";
export { useNSEBackGesture } from "./Navigation/backGestureCoordinator";

// Application lifetime and ownership primitives shared with Webspring's WSApplication host.
export { ObjectLifetime, assertFrameworkConstructedApplication } from "./Application/objectLifetime";
export { ownNSEFactory, type Disposable, type SynchronousDisposable } from "./Application/ownedFactory";
export {
  OwnershipScope,
  instantiateInOwnerScope,
  nseDisposeFor,
  type NSEOwner,
  type OwnedObject,
} from "./Controllers/ownership";
