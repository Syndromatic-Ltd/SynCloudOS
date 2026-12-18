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

import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { nseControlHooks, Badge, LoadingSpinner } from "../NSE/NSE";
import { useNSEThemeInteraction } from "../NSE/hostComposition";
import { LayoutView, useNSEAnimationEnvironment, useNSEPresentation, type LayoutTransitionTiming } from "../NSE/Animation";
import { normalizeBundleIdentifier } from "../SynCloudOS/Identity/bundleIdentifier.mjs";
import { getKeyboardReorderIndex } from "../SynCloudOS/SynCloudOS";
import { WSFolderTileView } from "./WSFolderTileView";
import { WSIconArtwork } from "./WSIconArtwork";
import { WSIconEffect } from "./WSIconEffect";
import { useWSLauncher, WSLauncherPlumbingContext, type WSLauncherPlumbing, type WSLauncherViewController } from "./WSLauncherViewController";
import { resolveWebspringIconPresentation, webspringIconExitDuration, webspringIconSprings, type WebspringIconState, type WSRadialExit } from "./Webspring.transitions";
import type { WSApp, WSFolderItem, WSItem } from "./webspringTypes";

const REORDER_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

export interface WSIconViewProps {
  readonly item?: WSItem;
  readonly app?: WSApp;
  readonly folder?: WSFolderItem;
  /** Index in its container, for drag and keyboard order. */
  readonly index: number;
  /** Columns for ArrowUp and ArrowDown. Defaults to 4. */
  readonly columns?: number;
  /** Where the icon flies as an app opens; icons without one stay put. */
  readonly radialExit?: WSRadialExit;
  /** How the icon moves to a new slot; `null` moves it at once. Defaults to the reorder spring. */
  readonly layoutTransition?: LayoutTransitionTiming | null;
  readonly showLabel?: boolean;
  /** Replaces the icon's `webspring-board-icon` class. */
  readonly className?: string;
  readonly style?: CSSProperties;
  /** Hover or focus reached the icon. Defaults to `previewApp(itemId)`. */
  readonly onHoverStart?: (itemId: string) => void;
  /** Hover or focus left the icon. Defaults to `previewApp(null)`. */
  readonly onHoverEnd?: (itemId: string, event: WSIconHoverEndEvent) => void;
  /** Draws the shell's icon effect while the icon is hovered, focused or selected. */
  readonly iconEffect?: boolean;
  /** Draws an app's artwork with its glow, as `WSIconArtwork`. */
  readonly glowArtwork?: boolean;
  /** An app under a dragged app shows the folder well a drop would make. */
  readonly dropWell?: boolean;
  /** In edit mode, sets `data-jiggle` and this icon's phase for the launcher's jiggle animation. */
  readonly jiggle?: boolean;
  /** `false` leaves the entrance, launch and return to the launcher's own motion. Defaults to `true`. */
  readonly choreography?: boolean;
  /** A folder shows a spinner while one of its apps opens or launches. */
  readonly folderSpinner?: boolean;
}

/** What ended a hover: the pointer leaving, or focus moving away. */
export type WSIconHoverEndEvent = FocusEvent<HTMLButtonElement> | PointerEvent<HTMLButtonElement>;

/** One of eight jiggle phases, so neighbouring icons never move in step. */
function jiggleStyle(index: number): CSSProperties {
  const phase = index % 8;
  return {
    ["--webspring-jiggle-direction" as string]: phase % 2 === 0 ? 1 : -1,
    ["--webspring-jiggle-travel" as string]: 0.42 + (phase % 3) * 0.12,
    animationDuration: `${Math.round((0.3 + phase * 0.012) * 1000)}ms`,
    animationDelay: `${Math.round(phase * 0.018 * 1000)}ms`,
  };
}

/** The empty folder a drop onto `app` would make, drawn as its rising well. */
function pendingFolder(app: WSApp): WSFolderItem {
  return { kind: "folder", id: `${app.bundleIdentifier}:pending-folder`, title: app.displayName, apps: [], badgeCount: 0 };
}

/** Where an icon is in the entrance and launch choreography. Only icons with an exit take part in a launch. */
function iconState(launcher: WSLauncherViewController, exit: WSRadialExit | undefined): WebspringIconState {
  if (exit) {
    // Wait until the staged app is ready to present ("launching") before scattering
    // Board icons, matching the Dial so slow loads never leave an empty screen.
    if (launcher.launchPhase === "launching") return "launching";
    if (launcher.launchPhase === "covered") return "covered";
    if (launcher.launchPhase === "returning") return "returning";
  }
  return launcher.entrancePhase ?? "ready";
}

/** The artwork of an icon whose launcher moves it: no presentation of its own. */
function StillArtwork({ children }: { readonly children: ReactNode }) {
  return <span data-nse-part="image" className="webspring-board-icon-artwork">{children}</span>;
}

/** The artwork wrapper: choreographed, or still when the launcher moves its icons itself. */
function Artwork({ choreography, ...props }: Parameters<typeof IconArtwork>[0] & { readonly choreography: boolean }) {
  return choreography ? <IconArtwork {...props} /> : <StillArtwork>{props.children}</StillArtwork>;
}

/** An icon's artwork, carried through the entrance and the launch: out past the viewer as an app opens, and back on return. */
function IconArtwork({ index, total, state, exit, children }: {
  readonly index: number;
  readonly total: number;
  readonly state: WebspringIconState;
  readonly exit: WSRadialExit | undefined;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const { reducedMotion } = useNSEAnimationEnvironment();
  const presentation = resolveWebspringIconPresentation({
    reducedMotion, state, index, total, radialExit: exit,
    exitDuration: webspringIconExitDuration, exitStagger: 0,
  });
  useNSEPresentation(ref, presentation);
  return <span ref={ref} data-nse-part="image" className="webspring-board-icon-artwork" style={presentation.style}>{children}</span>;
}

/** Press, long-press and keyboard handling shared by app and folder icons. */
function useIconInteraction(
  launcher: WSLauncherViewController,
  plumbing: WSLauncherPlumbing,
  itemId: string,
  title: string,
  disabled: boolean,
  index: number,
  containerIds: readonly string[],
  columns: number,
  hover: Pick<WSIconViewProps, "onHoverStart" | "onHoverEnd">,
) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [focusedVisible, setFocusedVisible] = useState(false);
  const launcherVisible = launcher.launchPhase !== "covered"
    && (!launcher.activeAppId || launcher.launchPhase === "launching" || launcher.launchPhase === "staging");
  useEffect(() => {
    if (!launcherVisible) {
      setHovered(false);
      setFocused(false);
      setFocusedVisible(false);
      launcher.previewApp(null);
    }
  }, [launcher, launcherVisible]);
  const cancelLongPress = useRef<(() => void) | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const clearTimer = useCallback(() => {
    cancelLongPress.current?.();
    cancelLongPress.current = null;
  }, []);
  useEffect(() => clearTimer, [clearTimer]);
  const editing = launcher.isEditing;

  const beginHover = () => {
    if (hover.onHoverStart) hover.onHoverStart(itemId);
    else launcher.previewApp(itemId);
  };
  const endHover = (event: WSIconHoverEndEvent) => {
    if (hover.onHoverEnd) hover.onHoverEnd(itemId, event);
    else launcher.previewApp(null);
  };

  return {
    editing,
    hovered,
    focused,
    focusedVisible,
    dragging: launcher.draggingItemId === itemId,
    dataProps: { "data-webspring-item-id": itemId, "data-order-index": index },
    hoverEvents: {
      onPointerEnter(event: PointerEvent<HTMLButtonElement>) {
        if (event.pointerType === "touch") return;
        setHovered(true);
        beginHover();
      },
      onPointerLeave(event: PointerEvent<HTMLButtonElement>) {
        if (event.pointerType === "touch") return;
        setHovered(false);
        endHover(event);
      },
    },
    onFocusChange(focus: boolean, event: FocusEvent<HTMLButtonElement>) {
      setFocused(focus);
      let visibleFocus = false;
      if (focus) {
        try { visibleFocus = event.currentTarget.matches(":focus-visible") || !event.currentTarget.matches(":focus"); }
        catch { visibleFocus = true; }
      }
      setFocusedVisible(visibleFocus);
      if (focus) {
        if (visibleFocus) beginHover();
      } else {
        endHover(event);
      }
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (event.key === "Escape" && editing) {
        event.preventDefault();
        launcher.finishEditing(true);
        return;
      }
      if (!editing || !REORDER_KEYS.includes(event.key)) return;
      event.preventDefault();
      const targetIndex = getKeyboardReorderIndex(containerIds, itemId, event.key, columns);
      if (launcher.moveItemByKeyboard(itemId, event.key, columns)) plumbing.announceMove(title, targetIndex);
    },
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button > 0 || event.isPrimary === false || disabled) return;
      pressStart.current = { x: event.clientX, y: event.clientY };
      if (editing) {
        plumbing.beginDrag(itemId);
        plumbing.beginPointerDrag(itemId, event.pointerId);
        return;
      }
      cancelLongPress.current = plumbing.scheduleLongPress(itemId, () => {
        plumbing.beginPointerDrag(itemId, event.pointerId);
      });
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const start = pressStart.current;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) clearTimer();
    },
    onPointerEnd() { pressStart.current = null; clearTimer(); },
  };
}

/**
 * The Webspring icon view, after SpringBoard's: an app or a folder on a launcher. It launches,
 * opens folders, enters edit mode on a long press, and drags and reorders.
 */
export function WSIconView(props: WSIconViewProps) {
  const launcher = useWSLauncher();
  const plumbing = useContext(WSLauncherPlumbingContext);
  if (!plumbing) throw new TypeError("WSIconView must be used inside a WSLauncherRootView.");
  const given = [props.item, props.app, props.folder].filter((value) => value !== undefined).length;
  if (given !== 1) throw new TypeError("WSIconView takes exactly one of item, app or folder.");
  const folder = props.folder ?? (props.item?.kind === "folder" ? props.item : undefined);
  const app = props.app ?? (props.item?.kind === "app" ? props.item.app : undefined);
  return folder
    ? <FolderIcon {...props} launcher={launcher} plumbing={plumbing} folder={folder} />
    : <AppIcon {...props} launcher={launcher} plumbing={plumbing} app={app!} />;
}

interface IconProps extends WSIconViewProps {
  readonly launcher: WSLauncherViewController;
  readonly plumbing: WSLauncherPlumbing;
}

function useReorderMotion(layoutTransition: LayoutTransitionTiming | null | undefined) {
  const { reducedMotion } = useNSEAnimationEnvironment();
  if (layoutTransition !== undefined) return layoutTransition;
  return reducedMotion ? null : webspringIconSprings.reorder;
}

function AppIcon({ launcher, plumbing, app, index, columns = 4, radialExit, layoutTransition, showLabel = true, className, style, onHoverStart, onHoverEnd, iconEffect, glowArtwork, dropWell, jiggle, choreography = true }: IconProps & { readonly app: WSApp }) {
  const appId = normalizeBundleIdentifier(app.bundleIdentifier);
  const folderMembers = launcher.folders.openFolder?.apps;
  const inOpenFolder = folderMembers?.some((member) => normalizeBundleIdentifier(member.bundleIdentifier) === appId) ?? false;
  const containerIds = inOpenFolder ? folderMembers!.map((member) => normalizeBundleIdentifier(member.bundleIdentifier)) : launcher.items.map((item) => item.id);
  const disabled = app.state === "disabled";
  const drawing = useNSEThemeInteraction<HTMLButtonElement>(!disabled, true);
  const interaction = useIconInteraction(launcher, plumbing, appId, app.displayName, disabled, index, containerIds, columns, { onHoverStart, onHoverEnd });
  const reorderMotion = useReorderMotion(layoutTransition);
  const { reducedMotion } = useNSEAnimationEnvironment();
  const loading = normalizeBundleIdentifier(launcher.openingAppId) === appId || app.state === "loading" || app.state === "launching" || normalizeBundleIdentifier(launcher.launchingAppId) === appId;
  const { editing, dragging } = interaction;
  const dropTarget = normalizeBundleIdentifier(launcher.folders.dropTargetId) === appId;
  const launcherVisible = launcher.launchPhase !== "covered"
    && (!launcher.activeAppId || launcher.launchPhase === "launching" || launcher.launchPhase === "staging");
  const effectActive = launcherVisible && (interaction.hovered || interaction.focusedVisible) && !editing && !disabled;
  const jiggles = Boolean(jiggle) && editing && !reducedMotion;

  // A slot springs to wherever an update lays it out; the dragged icon follows the pointer's proxy, so its slot moves at once.
  return <LayoutView className="webspring-board-slot" layoutTransition={dragging ? null : reorderMotion} layoutKey={coveredLayoutKey(launcherVisible, launcher.launchPhase)}><button
    type="button"
    {...drawing.events} {...nseControlHooks({ control: "app-icon", enabled: !disabled, highlighted: drawing.highlighted, hovered: drawing.hovered, focused: drawing.focused, selected: editing && dragging, variants: { type: "application" } })} data-nse-part="content"
    className={className ?? "webspring-board-icon"} style={jiggles ? { ...style, ...jiggleStyle(index) } : style} data-nse-style={editing ? "editing" : undefined} data-nse-state={dragging ? "dragging" : undefined}
    data-jiggle={jiggles ? "true" : undefined}
    {...interaction.dataProps}
    {...interaction.hoverEvents}
    aria-label={editing ? `Move ${app.displayName}` : `Open ${app.displayName}`}
    aria-pressed={editing ? dragging : undefined}
    disabled={disabled}
    aria-description={disabled ? app.disabledReason : undefined}
    title={disabled ? app.disabledReason : undefined}
    onFocus={(event) => { launcher.prefetchApp(app.bundleIdentifier, true); interaction.onFocusChange(true, event); }}
    onBlur={(event) => { launcher.prefetchApp(app.bundleIdentifier, false); interaction.onFocusChange(false, event); }}
    onPointerDown={interaction.onPointerDown}
    onPointerMove={interaction.onPointerMove}
    onPointerUp={interaction.onPointerEnd}
    onPointerCancel={interaction.onPointerEnd}
    onLostPointerCapture={interaction.onPointerEnd}
    onKeyDown={interaction.onKeyDown}
    onClick={() => { if (!disabled && !editing) plumbing.openApp(app); }}
  >
    <Artwork choreography={choreography} index={index} total={launcher.items.length} state={iconState(launcher, radialExit)} exit={radialExit}>
      <span data-nse-part="bezel" className="webspring-board-icon-well" data-nse-state={loading ? "loading" : undefined} data-nse-highlighted={dropTarget ? "" : undefined}>
        {iconEffect ? <WSIconEffect active={effectActive} className="webspring-icon-effect" /> : null}
        {dropWell && dropTarget ? <WSFolderTileView folder={pendingFolder(app)} dropTarget className="webspring-drop-well" /> : null}
        {!app.iconUrl ? <span aria-hidden="true">{app.displayName.slice(0, 1)}</span>
          : glowArtwork ? <WSIconArtwork src={app.iconUrl} />
          : <img data-nse-part="image" src={app.iconUrl} alt="" aria-hidden="true" draggable={false} />}
        {loading ? <LoadingSpinner label={`Loading ${app.displayName}`} variant="dark" /> : null}
        <Badge count={app.badgeCount} label={app.badgeLabel} />
      </span>
      {showLabel ? <span data-nse-part="title" className="webspring-board-icon-label">{app.displayName}</span> : null}
    </Artwork>
  </button></LayoutView>;
}

/** An app zooming in or covering the board stops its slots laying out, as SpringBoard
 * does under a full-screen app: a constant key stops each slot measuring itself,
 * which forced a page restyle on every board update behind the app. */
function coveredLayoutKey(launcherVisible: boolean, launchPhase: WSLauncherViewController["launchPhase"]): string | undefined {
  return launcherVisible && launchPhase !== "launching" ? undefined : "covered";
}

function FolderIcon({ launcher, plumbing, folder, index, columns = 4, radialExit, layoutTransition, showLabel = true, className, style, onHoverStart, onHoverEnd, iconEffect, jiggle, choreography = true, folderSpinner }: IconProps & { readonly folder: WSFolderItem }) {
  const interaction = useIconInteraction(launcher, plumbing, folder.id, folder.title, false, index, launcher.items.map((item) => item.id), columns, { onHoverStart, onHoverEnd });
  const reorderMotion = useReorderMotion(layoutTransition);
  const { reducedMotion } = useNSEAnimationEnvironment();
  const { editing, dragging } = interaction;
  const launcherVisible = launcher.launchPhase !== "covered"
    && (!launcher.activeAppId || launcher.launchPhase === "launching" || launcher.launchPhase === "staging");
  // A folder lights up while it is actively hovered or keyboard-focused on a visible launcher.
  const effectActive = launcherVisible && (interaction.hovered || interaction.focusedVisible) && !editing;
  const jiggles = Boolean(jiggle) && editing && !reducedMotion;
  const open = launcher.folders.openFolder?.id === folder.id;
  const drawing = useNSEThemeInteraction<HTMLButtonElement>(true, true);
  const launchingIds = [launcher.openingAppId, launcher.launchingAppId].filter(Boolean).map(normalizeBundleIdentifier);
  const loading = Boolean(folderSpinner) && folder.apps.some((app) => launchingIds.includes(normalizeBundleIdentifier(app.bundleIdentifier)));

  return <LayoutView className="webspring-board-slot" layoutTransition={dragging ? null : reorderMotion} layoutKey={coveredLayoutKey(launcherVisible, launcher.launchPhase)}><button
    type="button"
    {...drawing.events} {...nseControlHooks({ control: "app-icon", highlighted: drawing.highlighted, hovered: drawing.hovered, focused: drawing.focused, selected: open || dragging, variants: { type: "folder" } })} data-nse-part="content"
    className={`${className ?? "webspring-board-icon"} is-folder`} style={jiggles ? { ...style, ...jiggleStyle(index) } : style} data-nse-style={editing ? "editing" : undefined} data-nse-state={dragging ? "dragging" : undefined}
    data-jiggle={jiggles ? "true" : undefined}
    {...interaction.dataProps}
    {...interaction.hoverEvents}
    aria-label={editing ? `Move folder ${folder.title}` : `Open folder ${folder.title}`}
    aria-pressed={editing ? dragging : undefined}
    aria-haspopup="dialog"
    aria-expanded={open}
    onFocus={(event) => interaction.onFocusChange(true, event)}
    onBlur={(event) => interaction.onFocusChange(false, event)}
    onPointerDown={interaction.onPointerDown}
    onPointerMove={interaction.onPointerMove}
    onPointerUp={interaction.onPointerEnd}
    onPointerCancel={interaction.onPointerEnd}
    onLostPointerCapture={interaction.onPointerEnd}
    onKeyDown={interaction.onKeyDown}
    onClick={(event) => { if (!editing) plumbing.openFolder(folder, event.currentTarget); }}
  >
    <Artwork choreography={choreography} index={index} total={launcher.items.length} state={iconState(launcher, radialExit)} exit={radialExit}>
      <span data-nse-part="bezel" className="webspring-board-icon-well" data-nse-state={loading ? "loading" : undefined}>
        {iconEffect ? <WSIconEffect active={effectActive} className="webspring-icon-effect" /> : null}
        <WSFolderTileView folder={folder} dropTarget={launcher.folders.dropTargetId === folder.id} />
        {loading ? <LoadingSpinner label={`Loading ${folder.title}`} variant="dark" /> : null}
        <Badge count={folder.badgeCount} />
      </span>
      {showLabel ? <span data-nse-part="title" className="webspring-board-icon-label">{folder.title}</span> : null}
    </Artwork>
  </button></LayoutView>;
}
