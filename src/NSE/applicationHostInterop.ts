/** Internal NSE/host interoperability. Never a package consumer entry or app-authoring API.
 * These forwards preserve the defining modules' symbols, ownership state and metadata registries.
 */
export { NSEApplication, nseApplicationBrand } from "./Application/NSEApplication";
export type { NSEApplicationClass, NSEApplicationContext, NSEOpenWindowOptions } from "./Application/NSEApplication";
export { NSEWindowController, validateNSEWindowControllerClass, nseWindowInternals, nseSetKeyWindowModalPresenter } from "./Application/NSEWindowController";
export type { NSEAnyWindowController, NSEWindowControllerClass, NSEWindowControllerContext, WindowMount } from "./Application/NSEWindowController";
export { validateNSEViewControllerClass, nseAttachView, nseUpdateTraits, nseUpdateViewActivity, nsePopoverPositioning, nsePresentationStyle, nseUpdateSafeArea, nseNotifyVisibilityChange } from "./Application/NSEViewController";
// Safe areas and window chrome obstructions, measured by the framework host.
export { ViewSafeAreaContext, useNSEViewSafeArea } from "./Layout/useNSESafeArea";
export { WindowLayoutContext, useNSEWindowChromeElement } from "./Layout/windowObstructions";
export { useNSEScreenSafeAreaProperties } from "./Layout/screenSafeAreaProperties";
export type { NSEViewController, NSEViewControllerClass } from "./Application/NSEViewController";
export { nseAnimatePresentation, nseIsDismissing } from "./Application/NSEViewController";
export { enterClassApplication, instantiateInOwnerScope, nseDisposeFor, OwnershipScope } from "./Controllers/ownership";
export { attachNSEAuthoringContext } from "./Application/authoringContext";
export { finalizeNSEAuthoringOwner } from "./Application/authoringLifecycle";
export { getNSEObjectOwners } from "./Application/objectLifetime";
export { useObserve } from "./Objects/useObserve";
export { observe, observableVersion, publishObservableChange } from "./Objects/observable";
export type { NSEObservable } from "./Objects/observable";
export { publishNSEActionChange } from "./Controls/Core/actionChanges";
export { nseActionCommandId } from "./Controls/Core/actionCommandId";
export { nseActionRecords, nseActionReferenceName } from "./Controls/Core/actionReference";
export { useNSEControlCommand } from "./Controls/Core/useNSEControlCommand";
export type { ControlRuntimePort } from "./Controls/Core/controlTypes";
export { ActionResponderContext, ActionScopeProvider } from "./Controls/Core/useNSEControlAction";
export { useNSEAnimationEnvironment } from "./Animation/NSEAnimationEnvironment";
export { Presence, PresenceBoundary } from "./Animation/NSEPresentation";
export { useNSEOverlayFocusScope } from "./Overlays/useNSEOverlay";
export { ViewActivityProvider, useNSEViewActivitySource } from "./Application/viewActivityContext";
export { ViewControllerRendererProvider } from "./Application/viewControllerRenderer";

export { LocalisationProvider } from "./Navigation/compactMoreTitle";

// Private window drawing and lifecycle protocols supplied to the application host.
export { WindowTitleSlotContext, WindowTitlebarContent, WindowTitlebarHostContext } from "./Windows/windowTitlebarContext";
export type { WindowTitlebarDocument, WindowTitlebarHost } from "./Windows/windowTitlebarContext";
export { nseWindowPresentedTitle } from "./Application/NSEWindowController";
export type { WindowAlertRequest } from "./Application/NSEWindowController";
export { registerNSEStandaloneViewControllerRenderer } from "./Application/viewControllerRenderer";
export { nseAttachToolbar, nseEndToolbarCustomization, nseToolbarEngine, nseToolbarTabViews } from "./Toolbars/NSEToolbar";
export { ToolbarView } from "./Toolbars/ToolbarView";
export { ToolbarConfigurationSheet } from "./Toolbars/ToolbarConfigurationSheet";
export { NSEPopover } from "./Overlays/NSEPopover";
export { registerNSEOpenPanelHost } from "./FilePanels/openPanelHost";
export type { OpenPanelHost } from "./FilePanels/openPanelHost";
export { PresentedContentProvider } from "./Overlays/useNSEPresentedContent";
export { MenuRuntimeProvider } from "./Menus/menuRuntimeContext";
export { ControllerSheetSurface, WindowAlertContent, OpenPanelSheetSurface } from "./Windows/windowSheetSurfaces";
export { StackSheetSurface, nsePrefersStackSheet, NSE_STACK_SHEET_MAX_WIDTH } from "./Windows/StackSheetSurface";
export { NSEBackGestureCoordinator, dismissOpenNSEMenu, nseBackGestureCoordinator, useNSEBackGesture } from "./Navigation/backGestureCoordinator";

export { nativePresentations } from "./Application/nativePresentation";
export { SystemSurfaceAppearance, ViewAppearanceBoundary, useInPlaceAppearanceProjection, useNSEAppearance, useRelocatedAppearance } from "./Appearance/NSEAppearanceProvider";
export type { NSEAppearance } from "./Appearance/NSEAppearance";
export { isNSEHTMLElement } from "./Focus/domRealm";
export { MountedWindowContext } from "./Application/NSEWindowContext";
export { createReactOwnedNSEMenu } from "./Menus/NSEMenu";
export type { MenuEntryInput } from "./Menus/menuTypes";
export { useMenuLifetime } from "./Menus/useMenuLifetime";
export { ApplicationMenuToolbarButton, WindowApplicationMenuContext } from "./Toolbars/ApplicationMenuToolbarButton";
