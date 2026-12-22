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

import { createPortal } from "react-dom";
import { createContext, useCallback, useContext, useId, useMemo, useState, useSyncExternalStore, type PropsWithChildren } from "react";
import { NSEMenuBar, createApplicationMenuModel, nseMenuModel, orderMenuEntries, type MenuSection } from "../../NSE/NSE";
import { ActionResponderContext, ApplicationMenuToolbarButton, WindowApplicationMenuContext, createReactOwnedNSEMenu, useMenuLifetime, useObserve, type MenuEntryInput, type NSEApplication } from "../../NSE/applicationHostInterop";
import { SynWareRuntimeContext, createApplicationMenuStore, useApplicationMenuSnapshot, useRuntimeNSEMenuPort } from "../../SynCloudOSReact";
import type { SynCloudOSRuntime } from "../Runtime/runtimeInstanceTypes";
import { useSynWareContext } from "../AppSDK/SynWareContext";
import { installedApplicationMenuSections } from "./installedApplicationMenus";
import { applicationMenuLabels, ApplicationMenuOverlayHost } from "./applicationMenuPresentation";

export const WindowApplicationMenuHostContext = createContext<SynCloudOSRuntime | null>(null);

export function WindowApplicationMenu({ app, destination, buttonDestination, hasApplicationMenuToolbarItem = false, children }: PropsWithChildren<{
  readonly app: NSEApplication;
  readonly destination?: HTMLElement | null;
  /** The title bar's trailing end, where a compact window puts its application menu button. */
  readonly buttonDestination?: HTMLElement | null;
  /** Whether the window's toolbar already exposes an `NSEToolbarItem.applicationMenu(...)` button. */
  readonly hasApplicationMenuToolbarItem?: boolean;
}>) {
  useObserve(app);
  const runtime = useContext(SynWareRuntimeContext);
  const context = useSynWareContext();
  const kernel = useContext(WindowApplicationMenuHostContext);
  const responder = useContext(ActionResponderContext) ?? runtime?.responderId ?? "";
  const port = useRuntimeNSEMenuPort();
  const login = useSyncExternalStore(kernel?.store.subscribe ?? noSubscribe,
    () => kernel?.store.getSnapshot().loginServices ?? null, () => null);
  const hasSignIn = useSyncExternalStore(kernel?.commands.subscribe ?? noSubscribe,
    () => kernel?.commands.inspect().registrations.some(item => item.commandId === "session.requestSignIn") ?? false, () => false);
  const isKeyWindow = useSyncExternalStore(runtime?.windows.subscribe ?? noSubscribe,
    () => runtime?.windows.getSnapshot().current?.isKey ?? true, () => true);
  const presentation = useSyncExternalStore(context?.presentation.subscribe ?? noSubscribe,
    () => context?.presentation.getSnapshot() ?? null, () => null);
  const appId = runtime?.app.bundleIdentifier ?? "";
  const name = runtime?.app.displayName ?? "";
  const preferencesCommand = `${appId.toLowerCase()}.showPreferences`;
  const appPreferencesLabel = useSyncExternalStore(
    kernel?.commands.subscribe ?? noSubscribe,
    () => {
      if (!kernel) return null;
      const registered = kernel.commands.inspect().registrations.some(item => item.commandId === preferencesCommand);
      if (!registered) return null;
      const declaration = kernel.commands.getDeclarations().find(item => item.id === preferencesCommand);
      const declaredTitle = declaration?.title;
      let resolved: string | undefined;
      if (typeof declaredTitle === "string") {
        resolved = declaredTitle;
      } else if (typeof declaredTitle === "function") {
        try {
          const produced = (declaredTitle as (context: unknown) => unknown)({ runtime: kernel, payload: undefined, responderId: responder || undefined });
          resolved = typeof produced === "string" ? produced : (produced as { readonly fallback?: string } | null)?.fallback;
        } catch {
          resolved = undefined;
        }
      } else if (declaredTitle && typeof declaredTitle === "object" && "fallback" in declaredTitle) {
        resolved = declaredTitle.fallback;
      }
      const trimmed = resolved?.trim();
      if (!trimmed || trimmed === "showPreferences" || trimmed === "Show Preferences") return "Preferences…";
      return trimmed;
    },
    () => null,
  );
  const mainMenu = app.mainMenu;
  const [store] = useState(createApplicationMenuStore);
  const state = useApplicationMenuSnapshot(store);
  const instance = useId();
  const compact = presentation?.horizontalSizeClass === "compact";
  // A menu bar is a desktop control. A compact window never draws one: its menus join the application menu, and a
  // window with no trigger of its own gets the toolbar item's button.
  const foldMainMenuIntoSheet = Boolean(mainMenu) && compact;
  const [ownTriggers, setOwnTriggers] = useState(0);
  const registerTrigger = useCallback(() => {
    setOwnTriggers(count => count + 1);
    return () => setOwnTriggers(count => count - 1);
  }, []);
  const needsButton = foldMainMenuIntoSheet && !hasApplicationMenuToolbarItem && ownTriggers === 0;
  const model = useMemo(() => {
    const labels = applicationMenuLabels(name, (_key, fallback, values) => fallback.replace("{app}", String(values?.app ?? name)));
    const createPayload = runtime?.commands.createPayload;
    const entries: MenuEntryInput[] = [
      { kind: "separator", id: "quit-divider" },
      { kind: "command", id: "quit", commandId: "application.quit", payload: createPayload?.("appId", appId), labelOverride: `Quit ${name}` },
    ];
    const dock = kernel ? null : app.delegate?.applicationDockMenu?.(app);
    const extensions: MenuSection[] = [
      ...(kernel ? installedApplicationMenuSections(kernel, appId, app) : dock ? [{ id: "dock-menu", beforeId: "preferences", entries: dock.model.entries }] : []),
      ...(foldMainMenuIntoSheet && mainMenu ? [{ id: "main-menu", beforeId: "quit", entries: [
        { kind: "separator" as const, id: "main-menu-divider" },
        ...mainMenu.model.entries,
      ] }] : []),
      ...(hasSignIn && !login?.isAuthorised ? [{ id: "sign-in", entries: [
        { kind: "command" as const, id: "sign-in", commandId: "session.requestSignIn", labelOverride: "Sign In" },
      ] }] : []),
      { id: "quit", entries, weight: 100 },
    ];
    return createApplicationMenuModel({ appId, labels, appPreferences: appPreferencesLabel ? { commandId: preferencesCommand, label: appPreferencesLabel } : undefined, includeLogOut: hasSignIn && Boolean(login?.isAuthorised), extensions, createPayload });
  }, [app, appId, appPreferencesLabel, foldMainMenuIntoSheet, hasSignIn, kernel, login?.isAuthorised, mainMenu, name, preferencesCommand, runtime]);
  const menu = useMemo(() => createReactOwnedNSEMenu({ ownerSignal: port.signal, runtime: port, [nseMenuModel]: model }), [model, port]);
  const composed = useMemo(() => {
    if (!mainMenu || foldMainMenuIntoSheet) return null;
    const applicationItem: MenuEntryInput = { kind: "submenu", id: "nse-application", label: name,
      entries: orderMenuEntries(model.entries, model.sections) };
    return createReactOwnedNSEMenu({ ownerSignal: port.signal, runtime: port, [nseMenuModel]: {
      id: `window-menu-bar:${instance}`, label: name, entries: [applicationItem, ...mainMenu.model.entries],
    } });
  }, [foldMainMenuIntoSheet, instance, mainMenu, model, name, port]);
  useMenuLifetime(menu);
  const barMenus = useMemo(() => composed ? [composed] : [], [composed]);
  useMenuLifetime(barMenus);
  const activate = useCallback((anchor: HTMLElement) => {
    store.setAnchor(anchor);
    const opening = !store.getSnapshot().open;
    store.setOpen(opening);
  }, [store]);
  const value = useMemo(() => ({ label: `${name} Menu`, open: state.open, activate, setAnchor: store.setAnchor, toggle: store.toggle, registerTrigger }), [activate, name, registerTrigger, state.open, store]);
  return <WindowApplicationMenuContext.Provider value={value}>
    {children}
    {responder ? <ApplicationMenuOverlayHost menuStore={store} model={model} controller={menu}
      overlay={{ id: `window-application-menu:${instance}`, parentResponderId: responder }} anchorTitle={name} /> : null}
    {destination && composed && isKeyWindow && responder ? createPortal(
      <NSEMenuBar menu={composed} overlay={{ parentResponderId: responder }} />, destination) : null}
    {buttonDestination && needsButton ? createPortal(<ApplicationMenuToolbarButton glyph="gear" />, buttonDestination) : null}
  </WindowApplicationMenuContext.Provider>;
}

const noSubscribe = () => () => {};
