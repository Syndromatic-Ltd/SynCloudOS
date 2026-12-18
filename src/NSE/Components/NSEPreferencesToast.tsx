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

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./nsePreferencesToast.css";
import { Presence, useNSEAnimationEnvironment, useNSEPresentation, useNSEPresenceExiting } from "../Animation";
import {
  resolveNSEPreferencesTransitions,
  type PreferencesPaneDirection,
  type PreferencesTransitions,
} from "./NSEPreferencesToast.transitions";
import { GroupedRow } from "../Controls/Selection/GroupedRow";
import { FocusScope, resolveNSEFocusReturnTarget } from "../Focus";
import { NSEWindowController } from "../Application/NSEWindowController";
import { NSETitlebarAccessoryViewController } from "../Application/NSETitlebarAccessoryViewController";
import { WindowTitlebarContent } from "../Windows/windowTitlebarContext";
import { NSEImage } from "../Controls/Images/NSEImageResource";
import { ControlImage } from "../Controls/Images/NSEControlImage";
import { NSEButton } from "../Controls/Buttons/NSEButton";
import { projectNSEAppearance, useNSEAppearance } from "../Appearance";
import { useIsSystemSurfaceAppearance } from "../Appearance/NSEAppearanceProvider";
import { useNSEModalOcclusion } from "../Overlays/modalOcclusion";

/**
 * Preferences, as a panel that glides up from the lower screen and settles in
 * the centre of a desk that dims and blurs behind it.
 *
 * Navigation is a push stack rather than a split view: the list slides out to
 * the left and the chosen pane comes in from the right, with a back control in
 * the header, which is what a panel this narrow wants.
 * Its panel owns a preference-style title bar. Atmo supplies its plate and typography.
 */

export interface PreferencesToastPane {
  id: string;
  label: ReactNode;
  /** Artwork beside the label on the list row. */
  icon?: ReactNode;
  /** Secondary line on the list row — usually the current value. */
  meta?: ReactNode;
  /**
   * A control shown on the ROOT list row, before the chevron — a master switch
   * for what the pane contains. Clicks inside it never navigate.
   */
  accessory?: ReactNode;
  render: () => ReactNode;
}

export interface PreferencesToastProps {
  open: boolean;
  /** Runtime hosts can provide a stable logical scope identity. */
  focusScopeId?: string;
  title: ReactNode;
  panes: PreferencesToastPane[];
  /** Open straight onto this pane instead of the root list. */
  initialPane?: string;
  /** Accessible name for the circular back control. */
  backLabel: string;
  /** Appearance is projected onto the portal so each runtime keeps its theme. */
  appearance?: "auto" | "light" | "dark";
  resolvedMode?: "light" | "dark";
  runtimeOwner?: string;
  onClose: () => void;
}

type PaneDirection = PreferencesPaneDirection;

/** The way the pane stack last moved. A context rather than a prop, so a title
 * or pane already leaving takes its exit from the navigation that removed it
 * (as Framer Motion's AnimatePresence `custom` did). */
const PaneDirectionContext = createContext<PaneDirection>("forward");

function usePreferencesTransitions(): PreferencesTransitions {
  return resolveNSEPreferencesTransitions(useNSEAnimationEnvironment().reducedMotion);
}

/** The desk's dim and blur, its own element so they ramp without dragging the
 * panel's opacity along. */
function PreferencesVeil() {
  const ref = useRef<HTMLDivElement>(null);
  useNSEPresentation(ref, usePreferencesTransitions().veil);
  return <div ref={ref} data-nse-control="panel" data-nse-part="backdrop" data-nse-style="preferences" className="nse-prefs-veil" aria-hidden="true" />;
}

/** A header title, passing through the other one as the stack moves. */
function PaneTitle({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useNSEPresentation(ref, usePreferencesTransitions().title(useContext(PaneDirectionContext)));
  return <span ref={ref} data-nse-part="title" className="nse-prefs-title">{children}</span>;
}

/** A pane, pushed in and popped out as the stack moves. */
function PaneSlide({ children }: { children: ReactNode }) {
  const exiting = useNSEPresenceExiting();
  const ref = useRef<HTMLDivElement>(null);
  useNSEPresentation(ref, usePreferencesTransitions().pane(useContext(PaneDirectionContext)));
  return <div ref={ref} data-nse-part="content" data-nse-role="preference-pane" className="nse-prefs-pane" inert={exiting || undefined} aria-hidden={exiting || undefined}>{children}</div>;
}

function BackSlot({ children }: { children: ReactNode }) {
  const exiting = useNSEPresenceExiting();
  const ref = useRef<HTMLSpanElement>(null);
  useNSEPresentation(ref, usePreferencesTransitions().back);
  return <span ref={ref} data-nse-part="leading" className="nse-prefs-back-slot" inert={exiting || undefined} aria-hidden={exiting || undefined}>{children}</span>;
}

/** The panel's body, at the height of the pane it shows, springing between
 * heights as panes swap or change size. */
function PreferencesBody({ height, children }: { height: number | null; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { resize } = usePreferencesTransitions();
  useNSEPresentation(ref, {
    state: height === null ? "auto" : String(height),
    // The first measurement simply sets the height.
    enter: (previous) => previous === null || previous === "auto" || height === null ? null : {
      duration: resize.duration, timing: resize.timing,
      tracks: [{ keyPath: "height", values: [Number(previous), height] }],
    },
  });
  return <div ref={ref} data-nse-part="content" data-nse-role="preference-body" className="nse-prefs-body" style={{ height: height ?? "auto" }}>{children}</div>;
}

/** The panel itself, gliding up from the lower screen. */
function PreferencesPanel({ panelRef, ...attributes }: HTMLAttributes<HTMLDivElement> & { panelRef: RefObject<HTMLDivElement | null> }) {
  useNSEPresentation(panelRef, usePreferencesTransitions().toast);
  return <div ref={panelRef} {...attributes} />;
}


class PreferencesBackAccessory extends NSETitlebarAccessoryViewController {
  content: ReactNode = null;
  constructor(owner: NSEWindowController) { super({ owner }); this.layoutAttribute = "leading"; }
  static override view = ({ controller }: { controller: PreferencesBackAccessory }) => <>{controller.content}</>;
}

/** The panel owns its window chrome and its Back accessory for the panel's lifetime. */
function PreferencesTitlebar({ title, titleView, leading }: { title: ReactNode; titleView: ReactNode; leading: ReactNode }) {
  const [panel, setPanel] = useState<NSEWindowController | null>(null);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const panel = new NSEWindowController({ ownerSignal: lifetime.signal });
    panel.window.toolbarStyle = "preference";
    panel.window.addTitlebarAccessoryViewController(new PreferencesBackAccessory(panel));
    setPanel(panel);
    return () => lifetime.abort();
  }, []);
  useLayoutEffect(() => {
    if (panel && !panel.isDisposed) panel.window.title = typeof title === "string" ? title : "";
  }, [panel, title]);
  // Layout effects install the panel before paint, including StrictMode's mount replay.
  if (!panel || panel.isDisposed) return null;
  const back = panel.window.titlebarAccessoryViewControllers[0] as PreferencesBackAccessory;
  back.content = leading;
  return <WindowTitlebarContent toolbarStyle={panel.window.toolbarStyle} title={titleView}
    leading={<PreferencesBackAccessory.view controller={back} />} className="nse-prefs-header" />;
}

export function PreferencesToast({ open, focusScopeId, title, panes, initialPane, backLabel, appearance, resolvedMode, runtimeOwner, onClose }: PreferencesToastProps) {
  const inheritedAppearance = useNSEAppearance();
  const systemSurface = useIsSystemSurfaceAppearance();
  const requestedAppearance = appearance ?? inheritedAppearance.requestedColourScheme;
  const projectedMode = resolvedMode ?? inheritedAppearance.resolvedColourScheme;
  const appearanceProjection = projectNSEAppearance({
    ...inheritedAppearance,
    requestedColourScheme: requestedAppearance,
    resolvedColourScheme: projectedMode,
  });
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [direction, setDirection] = useState<PaneDirection>("forward");
  useNSEModalOcclusion(open);

  // The panel grows and shrinks to the pane it is showing, the way a System
  // Preferences window does.
  //
  // The height is DRIVEN rather than left to the content, because the two panes
  // overlap during a swap and an auto height would track whichever is taller
  // instead of where it is heading.
  //
  // What is measured is the pane's CONTENT wrapper, never the pane itself: the
  // pane is stretched to the animated height, so measuring it would feed its own
  // output back in as its next input.
  //
  // A ResizeObserver rather than a measure-on-swap, because a pane also changes
  // height in place — turning the notifications master switch off adds a line of
  // explanation under the list.
  const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);

  // Only ever remembers a node, never forgets one. React hands the outgoing
  // pane's ref callback a null AFTER the incoming pane has already registered,
  // so honouring that null would drop the live node and leave the panel
  // measuring something no longer in the document.
  const trackContent = useCallback((node: HTMLDivElement | null) => {
    if (node) setContentNode(node);
  }, []);

  useLayoutEffect(() => {
    if (!contentNode) return;
    const measure = () => {
      // A detached node reports offsetHeight 0. Reading one is what collapsed
      // the panel to its header and never recovered: the observer outlived the
      // element it was watching.
      if (contentNode.isConnected) setBodyHeight(contentNode.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(contentNode);
    return () => observer.disconnect();
  }, [contentNode]);

  const goToPane = useCallback((id: string | null) => {
    // Keep keyboard ownership on the stable dialog before its outgoing pane
    // unmounts. Otherwise focus can fall to the page and Escape stops reaching it.
    if (dialogRef.current?.contains(document.activeElement)) dialogRef.current.focus({ preventScroll: true });
    setDirection(id === null ? "back" : "forward");
    setActiveId(id);
  }, []);

  // Opening lands wherever the CALLER asked for, not wherever the panel was
  // last left. Nothing resets on close: the panel is still on screen playing its
  // exit, and swapping its contents mid-flight would show the wrong pane sliding
  // away. The presence's onExitComplete does the reset instead.
  useEffect(() => {
    if (!open) return;
    setDirection("forward");
    setActiveId(initialPane ?? null);
  }, [initialPane, open]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = resolveNSEFocusReturnTarget(document.activeElement);
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      restoreFocusRef.current?.focus({ preventScroll: true });
      restoreFocusRef.current = null;
    };
  }, [open]);

  if (typeof document === "undefined") return null;

  const active = panes.find((pane) => pane.id === activeId) ?? null;

  // Mounted whether or not it is open: returning null on close would unmount the
  // panel on the same frame the flag flips, and the exit would never play.
  return createPortal(
    <Presence onExitComplete={() => setActiveId(null)}>
      {open ? (
        <FocusScope options={{ scopeId: focusScopeId ?? "nse-preferences-toast", kind: "modal", modal: true, trapFocus: true, asChild: true }}>
          <div
            className="nse-prefs-backdrop"
            {...appearanceProjection}
            data-nse-system-surface={systemSurface ? "" : undefined}
            data-nse-control="panel" data-nse-part="surface" data-nse-style="preferences"
            data-appearance={requestedAppearance}
            data-mode={projectedMode}
            data-nse-colour-scheme-resolved={projectedMode}
            data-syncloudos-runtime-owner={runtimeOwner}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) onClose();
            }}
          >
          <PreferencesVeil />
          <PreferencesPanel
            panelRef={dialogRef}
            data-nse-control="panel" data-nse-part="background" data-nse-style="preferences" className="nse-prefs-toast"
            role="dialog"
            aria-modal="true"
            aria-label={typeof (active?.label ?? title) === "string" ? (active?.label ?? title) as string : undefined}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              if (activeId) goToPane(null);
              else onClose();
            }}
          >
            <PaneDirectionContext.Provider value={direction}>
            {/* No data-corners="all": only the TOP two corners are round, and they
                carry the same radius as the panel's own bottom two, so the header
                reads as the cap of one shape rather than a rounded box stacked on
                another. */}
            <PreferencesTitlebar
              title={active ? active.label : title}
              titleView={(
                // Clipped and relatively positioned so the two titles can pass
                // through each other without either escaping the plate or
                // changing the header's height while it happens.
                <span data-nse-part="header" className="nse-prefs-title-clip">
                  <Presence initial={false}>
                    <PaneTitle key={active ? active.id : "__root"}>
                      {active ? active.label : title}
                    </PaneTitle>
                  </Presence>
                </span>
              )}
              leading={(
                <Presence initial={false}>
                  {active ? (
                    <BackSlot key="back">
                      <NSEButton
                        bezelStyle="texturedRounded"
                        title={backLabel}
                        image={NSEImage.named(NSEImage.goBackTemplateName)}
                        imagePosition="imageOnly"
                        data-nse-role="back"
                        className="nse-prefs-back"
                        onClick={() => goToPane(null)}
                      />
                    </BackSlot>
                  ) : null}
                </Presence>
              )}
            />
            <PreferencesBody height={bodyHeight}>
              {/* No mode="wait": the two panes cross at the same time, stacked
                  in one grid cell. Waiting made the swap a two-beat — content
                  changed, THEN the box resized — and doubled how long the whole
                  move took. */}
              <div data-nse-part="content" className="nse-prefs-panes">
                <Presence initial={false}>
                <PaneSlide key={active ? active.id : "__list"}>
                  <div data-nse-part="content" className="nse-prefs-pane-content" ref={trackContent}>
                  {active ? active.render() : (
                    <div data-nse-part="content" data-nse-role="preference-list" className="nse-prefs-list">
                      {panes.map((pane) => (
                        <GroupedRow
                          key={pane.id}
                          leading={pane.icon}
                          meta={pane.meta}
                          trailing={(
                            <span data-nse-part="trailing" className="nse-prefs-row-tail">
                              {pane.accessory ? (
                                // The switch is a control in its own right, not
                                // part of the row's hit area — tapping it must
                                // not also push the pane it belongs to.
                                <span
                                  data-nse-part="accessory" className="nse-prefs-row-accessory"
                                  onClick={(event) => event.stopPropagation()}
                                  onMouseDown={(event) => event.stopPropagation()}
                                >
                                  {pane.accessory}
                                </span>
                              ) : null}
                              <span data-nse-part="disclosure" className="nse-prefs-chevron" aria-hidden="true"><ControlImage image={NSEImage.named(NSEImage.goForwardTemplateName)} /></span>
                            </span>
                          )}
                          onClick={() => goToPane(pane.id)}
                        >
                          {/* Native keyboard activation bubbles through the same row action.
                              Accessories remain siblings, never children of this button. */}
                          <button type="button" data-nse-part="cell" data-nse-role="preference-link" className="nse-prefs-pane-link">{pane.label}</button>
                        </GroupedRow>
                      ))}
                    </div>
                  )}
                  </div>
                </PaneSlide>
                </Presence>
              </div>
            </PreferencesBody>
            </PaneDirectionContext.Provider>
          </PreferencesPanel>
          </div>
        </FocusScope>
      ) : null}
    </Presence>,
    document.body
  );
}
