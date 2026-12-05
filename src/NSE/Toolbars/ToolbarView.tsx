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
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { SmoothSurfaceRequest } from "../SmoothSurface";
import { getSmoothSurfaceThemeHooks } from "../SmoothSurface/smoothSurface";
import { classes, getControlSmoothSurfaceProps, type CSSVarStyle } from "../Controls/Core/nseControlsShared";
import {
  ChromeBevel,
  ChromeCap,
  ChromeGloss,
  ChromeInnerShadow,
  ChromeSeparator,
  ChromeSplice,
  ChromeSurface,
  type ChromeVisualState,
} from "../Appearance/chromePrimitives";
import { ActionResponderContext } from "../Controls/Core/useNSEControlAction";
import { allocateToolbarItems } from "./toolbarLayout";
import { ToolbarOverflowMenu } from "./ToolbarOverflowMenu";
import type { NSEToolbarController } from "./NSEToolbarController";
import "./nse-toolbars.css";

/**
 * Where the toolbar's overflow menu sits in the responder chain. Both fields
 * default: the overlay ID is generated, and the parent is the nearest responder
 * (in a class application, the view controller whose view renders the toolbar,
 * so its @action methods are reachable). Supply a parent only to target a
 * responder elsewhere; the mount (SCOS.responderId) sits above every view
 * controller and cannot reach their actions.
 */
export interface ToolbarInteraction {
  readonly overflowOverlayId?: string;
  readonly parentResponderId?: string;
  readonly parentScopeId?: string;
}

type ToolbarChildrenProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  readonly composition: "children";
  readonly position?: "top" | "bottom" | "inline";
  readonly grouped?: boolean;
  readonly fadeOnKeyboard?: boolean;
  readonly smoothSurface?: SmoothSurfaceRequest;
  readonly children?: ReactNode;
  readonly controller?: never;
  readonly width?: never;
  readonly interaction?: never;
  readonly direction?: never;
};

type ToolbarConfiguredProps = Omit<HTMLAttributes<HTMLDivElement>, "children" | "role"> & {
  readonly composition: "configured";
  readonly controller: NSEToolbarController;
  /** Layout geometry is supplied by the host/runtime measurement boundary. */
  readonly width: number;
  readonly interaction?: ToolbarInteraction;
  readonly direction?: "ltr" | "rtl";
  /** Item identifiers the window draws in another place, which this row leaves out. */
  readonly drawnElsewhere?: readonly string[];
  readonly children?: never;
  readonly position?: never;
  readonly grouped?: never;
  readonly fadeOnKeyboard?: never;
  readonly smoothSurface?: never;
};

export type ToolbarViewProps = ToolbarChildrenProps | ToolbarConfiguredProps;

function classNames(...values: readonly (string | false | null | undefined)[]): string {
  return values.filter(Boolean).join(" ");
}

/**
 * Configured toolbars project command authority through the preference-backed
 * controller. Child-composed toolbars use the same public component with an
 * explicit composition discriminant and keep their standalone surface behaviour here.
 */
function ConfiguredToolbar({
  controller,
  width,
  interaction: requestedInteraction,
  direction = "ltr",
  drawnElsewhere,
  className,
  onKeyDown,
  ...htmlAttributes
}: ToolbarConfiguredProps) {
  const nearestResponderId = useContext(ActionResponderContext);
  const generatedOverlayId = `nse-toolbar-overflow:${useId()}`;
  const interaction = {
    overflowOverlayId: requestedInteraction?.overflowOverlayId ?? generatedOverlayId,
    parentResponderId: requestedInteraction?.parentResponderId ?? nearestResponderId ?? "",
    parentScopeId: requestedInteraction?.parentScopeId,
  };
  if (!interaction.overflowOverlayId.trim()) throw new TypeError("NSE toolbars require a stable overflow overlay ID.");
  if (!interaction.parentResponderId.trim()) {
    throw new TypeError("NSE toolbars need a parent responder: render the toolbar inside a view controller or responder scope, or pass interaction.parentResponderId.");
  }
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller]);
  const snapshot = useSyncExternalStore(subscribe, () => controller.snapshot, () => controller.snapshot);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const initialRefreshStarted = useRef(false);
  const initialRefreshController = useRef(controller);
  if (initialRefreshController.current !== controller) {
    initialRefreshController.current = controller;
    initialRefreshStarted.current = false;
  }
  const items = useMemo(() => drawnElsewhere?.length ? snapshot.items.filter(item => !drawnElsewhere.includes(item.id)) : snapshot.items,
    [drawnElsewhere, snapshot.items]);
  const layout = useMemo(() => allocateToolbarItems(items, width, {
    displayMode: snapshot.displayMode,
    sizeMode: snapshot.sizeMode,
    direction,
  }), [direction, items, snapshot.displayMode, snapshot.sizeMode, width]);
  // Do not establish a Tab stop from the disabled pre-validation projection.
  // Once command authority has published a generation, the first usable command (or the
  // overflow branch) becomes the initial roving item.
  const rovingReady = snapshot.generation > 0 && !snapshot.validating && snapshot.diagnostic === null;
  const focusableIds = useMemo(() => Object.freeze(rovingReady ? [
    ...layout.entries.filter((entry) => entry.item.kind === "command" && entry.item.enabled).map((entry) => entry.instanceId),
    ...(layout.overflowRequired ? ["overflow"] : []),
  ] : []), [layout.entries, layout.overflowRequired, rovingReady]);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [pressedItemId, setPressedItemId] = useState<string | null>(null);
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const resolvedActiveItemId = focusableIds.includes(activeItemId ?? "")
    ? activeItemId
    : focusableIds[0] ?? null;

  useEffect(() => {
    if (initialRefreshStarted.current || snapshot.validating || snapshot.generation !== 0) return;
    initialRefreshStarted.current = true;
    void controller.refresh();
  }, [controller, snapshot.generation, snapshot.validating]);
  useEffect(() => {
    setActiveItemId((current) => focusableIds.includes(current ?? "") ? current : focusableIds[0] ?? null);
  }, [focusableIds]);

  const moveFocus = (currentId: string, delta: -1 | 1) => {
    const current = focusableIds.indexOf(currentId);
    if (current < 0 || focusableIds.length === 0) return;
    const next = focusableIds[(current + delta + focusableIds.length) % focusableIds.length]!;
    setActiveItemId(next);
    itemRefs.current.get(next)?.focus({ preventScroll: true });
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.getModifierState("AltGraph")) return;
    const target = event.target as { closest?: (selector: string) => HTMLButtonElement | null } | null;
    const toolbarTarget = target?.closest?.("button[data-nse-toolbar-item-id]") ?? null;
    const currentId = toolbarTarget?.dataset.nseToolbarItemId;
    if (!currentId || focusableIds.length === 0) return;
    const forward = direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const backward = direction === "rtl" ? "ArrowRight" : "ArrowLeft";
    if (event.key === forward) {
      event.preventDefault();
      moveFocus(currentId, 1);
    } else if (event.key === backward) {
      event.preventDefault();
      moveFocus(currentId, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      const first = focusableIds[0]!;
      setActiveItemId(first);
      itemRefs.current.get(first)?.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      const last = focusableIds[focusableIds.length - 1]!;
      setActiveItemId(last);
      itemRefs.current.get(last)?.focus({ preventScroll: true });
    }
  };


  const toolbarChromeState: ChromeVisualState = snapshot.diagnostic ? "disabled" : "normal";

  return (
    <div
      {...htmlAttributes}
      className={classNames("nse-toolbar", className)}
      role="toolbar"
      dir={direction}
      data-nse-control="toolbar"
      data-nse-part="background"
      data-state={snapshot.validating ? "loading" : snapshot.diagnostic ? "error" : "ready"}

      data-nse-toolbar-owner={controller.configuration.owner.kind}
      data-nse-toolbar-identifier={controller.configuration.identifier}
      data-nse-toolbar-display-mode={snapshot.displayMode}
      data-nse-toolbar-size-mode={snapshot.sizeMode}
      data-nse-toolbar-validating={snapshot.validating ? "true" : undefined}
      data-nse-toolbar-overflow={layout.overflowRequired ? "true" : undefined}
      data-nse-toolbar-clipped={layout.clipped ? "true" : undefined}
      onKeyDown={handleKeyDown}
    >
      <ChromeSurface  state={toolbarChromeState} />
      <ChromeBevel  state={toolbarChromeState} />
      <ChromeGloss  state={toolbarChromeState} />
      <ChromeInnerShadow  state={toolbarChromeState} />
      {snapshot.items.some(item => item.kind === "separator" && item.tracksSidebar) ? <span hidden data-window-sidebar-tracking-item="" /> : null}
      {snapshot.diagnostic === "validation-failed" ? (
        <p
          role="status"
          className="nse-toolbar-validation-status"
          data-nse-part="validation-status"
          data-state="error"

        >
          Toolbar commands are temporarily unavailable.
        </p>
      ) : null}
      {layout.entries.map((entry) => {
        const item = entry.item;
        const geometry = { inlineSize: `${entry.allocatedWidth}px` };
        if (item.kind === "space" || item.kind === "flexible-space") {
          return <span key={entry.instanceId} className="nse-toolbar-space" style={geometry} aria-hidden="true" data-nse-part={item.kind}  />;
        }
        if (item.kind === "separator") {

          return <span key={entry.instanceId} className="nse-toolbar-separator" style={geometry} aria-hidden="true" data-nse-part="separator" ><ChromeSeparator  state="normal" /></span>;
        }
        if (item.kind === "custom") {

          return (
            <span key={entry.instanceId} className="nse-toolbar-custom" style={geometry} role="group" aria-label={item.label} data-nse-control="toolbar-item" data-nse-part="custom" data-state="ready" data-nse-toolbar-item-id={entry.instanceId} data-nse-toolbar-labelled={item.showsLabel && snapshot.displayMode !== "icon-only" ? "true" : undefined} data-nse-style={item.showsLabel && snapshot.displayMode !== "icon-only" ? "labelled" : undefined} >
              <ChromeSurface  state="normal" />
              <ChromeBevel  state="normal" />
              <ChromeGloss  state="normal" />
              {item.showsLabel && snapshot.displayMode !== "icon-only" ? <>
                <span data-nse-part="content" className="nse-toolbar-custom-view">{item.render()}</span>
                <span data-nse-part="title" className="nse-toolbar-item-label" aria-hidden="true">{item.label}</span>
              </> : item.render()}
            </span>
          );
        }
        const tint = item.bordered ? item.backgroundTintColour : undefined;
        const intrinsicLabelOnly = snapshot.displayMode === "label-only" && item.minimumWidth === undefined && item.idealWidth === undefined;
        // The allocation is the whole slot, including its inline margins; label-only items without explicit widths size intrinsically (#6).
        const itemStyle: CSSVarStyle = {
          inlineSize: intrinsicLabelOnly
            ? "max-content"
            : `calc(${entry.allocatedWidth}px - 2 * var(--nse-toolbar-item-inline-margin, 0px))`,
          ...(intrinsicLabelOnly ? { minInlineSize: "max-content", paddingInline: "10px" } : {}),
          ...(tint === undefined ? {} : { "--nse-background-tint-colour": tint }),
        };
        const itemAppearanceState: ChromeVisualState = !item.enabled
          ? "disabled"
          : item.checked === "on" || item.checked === "mixed"
            ? "selected"
            : pressedItemId === entry.instanceId
              ? "pressed"
              : focusedItemId === entry.instanceId
                ? "focused"
                : hoveredItemId === entry.instanceId
                  ? "hover"
                  : "normal";

        return (
          <button
            key={entry.instanceId}
            ref={(element) => {
              if (element) itemRefs.current.set(entry.instanceId, element);
              else itemRefs.current.delete(entry.instanceId);
            }}
            type="button"
            className="nse-toolbar-item"
            style={itemStyle}
            data-nse-control="toolbar-item"
            data-nse-state={item.checked} data-nse-enabled={item.enabled ? undefined : "false"} data-nse-selected={item.checked !== "off" ? "" : undefined}
            data-nse-highlighted={pressedItemId === entry.instanceId ? "" : undefined} data-nse-hovered={hoveredItemId === entry.instanceId ? "" : undefined} data-nse-focused={focusedItemId === entry.instanceId ? "" : undefined}
            data-nse-toolbar-item-id={entry.instanceId}
            data-nse-toolbar-command={item.commandId}
            data-nse-toolbar-state={item.checked}
            data-nse-toolbar-bordered={item.bordered ? undefined : "false"} data-nse-style={item.bordered ? undefined : "borderless"}
            data-nse-part="item"
            data-nse-background-tint={tint === undefined ? undefined : "true"}
            data-state={!item.enabled ? "disabled" : item.checked === "on" || item.checked === "mixed" ? "selected" : "normal"}

            aria-label={item.label}
            aria-pressed={item.checked === "mixed" ? "mixed" : item.checked === "on"}
            aria-disabled={!item.enabled || undefined}
            disabled={!item.enabled}
            tabIndex={resolvedActiveItemId === entry.instanceId ? 0 : -1}
            title={item.disabledReason}
            onFocus={() => {
              setActiveItemId(entry.instanceId);
              setFocusedItemId(entry.instanceId);
            }}
            onBlur={() => setFocusedItemId((current) => current === entry.instanceId ? null : current)}
            onPointerEnter={() => setHoveredItemId(entry.instanceId)}
            onPointerLeave={() => setHoveredItemId((current) => current === entry.instanceId ? null : current)}
            onPointerDown={(event) => {
              // A pointer-operated toolbar acts on the editor's first responder.
              // Moving focus into the toolbar would invalidate its command tuple
              // between pointer-down and click (and lose the text selection).
              if (event.button === 0) event.preventDefault();
              setPressedItemId(entry.instanceId);
            }}
            onPointerUp={() => setPressedItemId((current) => current === entry.instanceId ? null : current)}
            onPointerCancel={() => setPressedItemId((current) => current === entry.instanceId ? null : current)}
            onClick={async () => {
              // Focus and document state can change since the toolbar was
              // drawn. Acquire a current presentation before activation;
              // dispatch still fences the exact validated authority tuple.
              const validation = await controller.refresh();
              if (validation.status === "published") await controller.dispatch(entry.instanceId);
            }}
          >
            <ChromeSurface  state={itemAppearanceState} />
            <ChromeBevel  state={itemAppearanceState} />
            <ChromeCap  state={itemAppearanceState} />
            <ChromeSplice  state={itemAppearanceState} />
            <ChromeGloss  state={itemAppearanceState} />
            <ChromeInnerShadow  state={itemAppearanceState} />
            {snapshot.displayMode !== "label-only" ? <span data-nse-part="image" className="nse-toolbar-item-icon" aria-hidden="true">{item.icon}</span> : null}
            {snapshot.displayMode !== "icon-only" ? <span data-nse-part="title" className="nse-toolbar-item-label">{item.label}</span> : null}
          </button>
        );
      })}
      {layout.overflowRequired ? (
        <ToolbarOverflowMenu
          controller={controller}
          entries={layout.overflowEntries}
          overlayId={interaction.overflowOverlayId}
          parentResponderId={interaction.parentResponderId}
          parentScopeId={interaction.parentScopeId}
          tabIndex={resolvedActiveItemId === "overflow" ? 0 : -1}
          onFocus={() => setActiveItemId("overflow")}
          triggerRef={(element) => {
            if (element) itemRefs.current.set("overflow", element);
            else itemRefs.current.delete("overflow");
          }}
        />
      ) : null}
    </div>
  );
}
function ChildrenToolbar({
  composition: _composition,
  position = "bottom",
  grouped = false,
  fadeOnKeyboard = false,
  smoothSurface = false,
  className = "",
  children,
  style,
  ...props
}: ToolbarChildrenProps) {
  const [keyboardUp, setKeyboardUp] = useState(false);

  useEffect(() => {
    if (!fadeOnKeyboard || typeof document === "undefined") {
      setKeyboardUp(false);
      return;
    }
    let pendingFrame: number | null = null;
    const cancelPendingFrame = () => {
      if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
    };
    const onFocusIn = (event: FocusEvent) => {
      cancelPendingFrame();
      if (isKeyboardField(event.target as Element)) setKeyboardUp(true);
    };
    const onFocusOut = () => {
      cancelPendingFrame();
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = null;
        setKeyboardUp(isKeyboardField(document.activeElement));
      });
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      cancelPendingFrame();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [fadeOnKeyboard]);

  const surfaceProps = getControlSmoothSurfaceProps(smoothSurface, className, style);

  return (
    <div
      className={classes("nse-control-toolbar", surfaceProps.className)}
      {...getSmoothSurfaceThemeHooks(smoothSurface)}
      data-nse-control="toolbar" data-nse-part="background" data-nse-position={position} data-nse-style={grouped ? "grouped" : undefined}
      data-nse-presentation={keyboardUp ? "keyboard" : undefined}
      data-position={position}
      data-grouped={grouped ? "true" : "false"}
      data-fade-on-keyboard={fadeOnKeyboard ? "true" : undefined}
      role="toolbar"
      style={surfaceProps.style}
      {...props}
    >
      {children}
    </div>
  );
}

function isKeyboardField(node: Element | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (node.isContentEditable) return true;
  if (node.tagName === "TEXTAREA") return true;
  if (node.tagName === "INPUT") {
    const type = (node as HTMLInputElement).type;
    return !["button", "submit", "reset", "checkbox", "radio", "range", "file", "color", "image"].includes(type);
  }
  return false;
}

/**
 * Every toolbar chooses its ownership model explicitly. The configured branch
 * must not receive child-composition props, and the child branch must not
 * receive command authority props that it could accidentally ignore.
 */
/** @internal Draws a toolbar: a window's configured toolbar, or a row of joined tool controls. */
export function ToolbarView(props: ToolbarViewProps) {
  const rawProps = props as Record<string, unknown>;
  if (rawProps.composition !== "children" && rawProps.composition !== "configured") {
    throw new TypeError("NSE toolbar composition must be 'children' or 'configured'.");
  }
  if (props.composition === "children") {
    if (rawProps.controller !== undefined || rawProps.width !== undefined || rawProps.interaction !== undefined || rawProps.direction !== undefined) {
      throw new TypeError("NSE child toolbars cannot receive configured toolbar props.");
    }
    return <ChildrenToolbar {...props} />;
  }
  if (rawProps.children !== undefined && rawProps.children !== null) {
    throw new TypeError("NSE configured toolbars cannot receive children.");
  }
  if (rawProps.position !== undefined || rawProps.grouped !== undefined || rawProps.fadeOnKeyboard !== undefined || rawProps.smoothSurface !== undefined) {
    throw new TypeError("NSE configured toolbars cannot receive child-composition props.");
  }
  return <ConfiguredToolbar {...props} />;
}
