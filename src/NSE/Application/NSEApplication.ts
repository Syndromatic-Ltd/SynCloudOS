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

import { NSEDockTile } from "./NSEDockTile";
import type { BGTaskScheduler, UNUserNotificationCenter, UNRemoteNotificationRegistration } from "../../SynCloudOS/nseRuntimeContracts";
import type { SynWareMigration } from "../../SynCloudOS/nseRuntimeContracts";
import type { SynWareRouteGraph } from "../../SynCloudOS/nseRuntimeContracts";
import type { SynCloudOSLifecycleDisposalReason } from "../../SynCloudOS/nseRuntimeContracts";
import { nseDisposeFor, type OwnedObject, type NSEOwner } from "../Controllers/ownership";
import { NSEObject } from "../Objects/NSEObject";
import { publishObservableChange } from "../Objects/observable";
import type { NSEMenu } from "../Menus/NSEMenu";
import type { NSEAppearance } from "../Appearance/NSEAppearance";
import { assertFrameworkConstructedApplication, ObjectLifetime } from "./objectLifetime";
import { ownNSEFactory, type Disposable, type SynchronousDisposable } from "./ownedFactory";
import type { NSEAnyWindowController, NSEWindowController, NSEWindowControllerClass } from "./NSEWindowController";
import type { AppBounds, AppOwnedWindowSnapshot } from "../../SynCloudOS/nseRuntimeContracts";
import type { NSEViewController, NSEViewControllerClass } from "./NSEViewController";

/** What `openWindow` accepts. */
export interface NSEOpenWindowOptions {
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly documentId?: string;
  readonly restorationKey?: string;
  readonly mobilePolicy?: AppOwnedWindowSnapshot["mobilePolicy"];
  readonly styleMask?: readonly import("./NSEWindowController").NSEWindowStyle[];
  readonly collectionBehavior?: readonly import("./NSEWindowController").NSEWindowCollectionBehavior[];
  readonly titleVisibility?: import("./NSEWindowController").NSEWindowTitleVisibility;
  readonly titlebarAppearsTransparent?: boolean;
  /** Explicit bounds, or placement using width/height and the current work area. */
  readonly preferredBounds?: AppBounds | "centred" | "cascaded";
}

/** What the framework hands an application it constructs. */
export interface NSEApplicationContext {
  readonly appId: string;
  windows(): readonly NSEWindowController<NSEApplication>[];
  backgroundTaskScheduler?(): BGTaskScheduler;
  userNotificationCenter?(): UNUserNotificationCenter & UNRemoteNotificationRegistration;
  setBadgeLabel?(label: string): void;
  openWindow(Controller: NSEWindowControllerClass, options: NSEOpenWindowOptions): Promise<NSEWindowController<NSEApplication>>;
}

/** NSApplicationDelegate's incoming URL and Dock menu methods. */
export interface NSEApplicationDelegate {
  applicationOpen?(application: NSEApplication, urls: readonly URL[], context?: { readonly sharedItems?: { readonly title?: string; readonly text?: string; readonly url?: string; readonly files: readonly File[] }; readonly shortcutItemType?: string }): void | Promise<void>;
  applicationDockMenu?(application: NSEApplication): NSEMenu | null;
}

/** An application class, as the framework instantiates it. */
export interface NSEApplicationClass<TApplication extends NSEApplication = NSEApplication> {
  new (): TApplication;
  readonly mainWindow?: NSEWindowControllerClass;
  readonly mainViewController?: NSEViewControllerClass & (new () => NSEViewController<unknown>);
  readonly windowControllers?: Readonly<Record<string, NSEWindowControllerClass>>;
  readonly routes?: SynWareRouteGraph;
  readonly migrations?: readonly SynWareMigration[];
}

/**
 * The application: one instance per launched application, created by the
 * framework (never with `new`). Override the lifecycle methods you need; the
 * kernel calls them around the launch, activation, suspension and close of
 * the application.
 *
 * ```ts
 * export default class NotesApp extends NSEApplication {
 *   static mainWindow = NotesWindowController;
 *   readonly notes = new NSEArrayController<Note>({ id: "notes", getId: (note) => note.id });
 *   hasUnsavedChanges = false;
 *   async applicationWillFinishLaunching() { this.notes.setContent(await load()); }
 *   applicationShouldTerminate() { return !this.hasUnsavedChanges; }
 * }
 * ```
 *
 * Everything the application constructs while it is being created (field
 * initialisers, the constructor) is owned by it and disposed when the
 * application closes.
 */
export class NSEApplication extends NSEObject implements NSEOwner, OwnedObject {
  /** The window controller the framework opens for the application's window. */
  static mainWindow?: NSEWindowControllerClass;
  /** A standard main window whose root is this view controller class. */
  static mainViewController?: NSEViewControllerClass & (new () => NSEViewController<unknown>);
  /** Stable names used to recreate secondary window controllers after a reload. */
  static windowControllers?: Readonly<Record<string, NSEWindowControllerClass>>;
  /** Routes the application serves, declared as a route graph. */
  static routes?: SynWareRouteGraph;
  /** Versioned migrations of the application's persisted state. */
  static migrations?: readonly SynWareMigration[];

  delegate: NSEApplicationDelegate | null = null;
  readonly dockTile = new NSEDockTile(label => {
    if (this.isDisposed) throw new DOMException("The application has closed.", "AbortError");
    if (!this.#context.setBadgeLabel) throw new DOMException("The host has no Dock badge service.", "NotSupportedError");
    this.#context.setBadgeLabel(label);
  });
  get backgroundTaskScheduler(): BGTaskScheduler {
    if (!this.#context.backgroundTaskScheduler) throw new DOMException("BackgroundTasks is unavailable.", "NotSupportedError");
    return this.#context.backgroundTaskScheduler();
  }
  get userNotificationCenter(): UNUserNotificationCenter {
    if (!this.#context.userNotificationCenter) throw new DOMException("UserNotifications is unavailable.", "NotSupportedError");
    return this.#context.userNotificationCenter();
  }
  registerForRemoteNotifications(): Promise<PushSubscriptionJSON> {
    if (!this.#context.userNotificationCenter) return Promise.reject(new DOMException("Remote notifications are unavailable.", "NotSupportedError"));
    return this.#context.userNotificationCenter().registerForRemoteNotifications();
  }
  unregisterForRemoteNotifications(): Promise<void> {
    if (!this.#context.userNotificationCenter) return Promise.reject(new DOMException("Remote notifications are unavailable.", "NotSupportedError"));
    return this.#context.userNotificationCenter().unregisterForRemoteNotifications();
  }
  readonly #lifetime: ObjectLifetime;

  /**
   * NSApplication.mainMenu: the menus across the application's menu bar, one
   * per item's submenu, drawn by `NSEMenuBar`. Setting it is how an application
   * opts in to a menu bar; most SynWare has none, so it starts null.
   */
  get mainMenu(): NSEMenu | null {
    return this.#mainMenu;
  }

  set mainMenu(menu: NSEMenu | null) {
    if (menu === this.#mainMenu) return;
    this.#mainMenu = menu;
    publishObservableChange(this);
  }

  #mainMenu: NSEMenu | null = null;

  /** NSApplication.appearance: the default appearance of the application's windows and presented surfaces. */
  get appearance(): NSEAppearance | null {
    return this.#appearance;
  }

  set appearance(value: NSEAppearance | null) {
    if (value === this.#appearance) return;
    this.#appearance = value;
    publishObservableChange(this);
  }

  #appearance: NSEAppearance | null = null;

  constructor() {
    super();
    this.#lifetime = new ObjectLifetime(this, "NSEApplication", new.target.name || "NSEApplication", {});
    assertFrameworkConstructedApplication(this.#lifetime, new.target.name);
  }

  /** The application's identifier, from its manifest. */
  get id(): string {
    return this.#context.appId;
  }

  /** The application's open windows, oldest first. */
  get windows(): readonly NSEWindowController<NSEApplication>[] {
    return this.#context.windows();
  }

  /** Aborts when the application closes; controllers created for it adopt it. */
  get ownerSignal(): AbortSignal {
    return this.#lifetime.scope.signal;
  }

  get isDisposed(): boolean {
    return this.#lifetime.isDisposed;
  }

  /** Constructs and owns a disposable synchronously, including after await. */
  own<T extends Disposable>(factory: (signal: AbortSignal) => SynchronousDisposable<T>): T {
    return ownNSEFactory(this, factory);
  }

  /** Why the application was disposed, or `undefined` while it is running. */
  get disposalReason(): SynCloudOSLifecycleDisposalReason | undefined {
    return this.#lifetime.reason;
  }

  /** Calls `listener` once, after the application is disposed. */
  onDispose(listener: (reason: SynCloudOSLifecycleDisposalReason) => void): () => void {
    return this.#lifetime.onDispose(listener);
  }

  /**
   * Opens another window of the application, showing `Controller`'s view.
   * Resolves with the window controller once the window is open.
   */
  openWindow<TController extends NSEAnyWindowController>(
    Controller: NSEWindowControllerClass<TController>,
    options: NSEOpenWindowOptions = {},
  ): Promise<TController> {
    return this.#context.openWindow(Controller, options) as Promise<TController>;
  }

  /**
   * The kernel is launching the application; no window exists yet. Awaited before the main window
   * opens, so do asynchronous setup that the windows read (documents, sessions, loaded content) here.
   */
  applicationWillFinishLaunching(): void | Promise<void> {}
  /**
   * The application launched. Runs after the launch commits, when the main window is already open
   * and may have rendered, so a window must not depend on work started here. A failure is reported
   * but does not undo the launch.
   */
  applicationDidFinishLaunching(): void | Promise<void> {}
  /** The application became the active application. */
  applicationDidBecomeActive(): void | Promise<void> {}
  /** Another application is about to become active, or this one is being suspended. */
  applicationWillResignActive(): void | Promise<void> {}
  /**
   * Asked before the application closes. Return `false` (or a promise of it)
   * to keep it open; the close then reports as cancelled. The close
   * operation's timeout applies (`lifecycleHookTimeoutMs`, 5 seconds unless
   * the host raises it).
   */
  applicationShouldTerminate(): boolean | Promise<boolean> { return true; }
  /** The application is closing and nothing can stop it now. */
  applicationWillTerminate(): void | Promise<void> {}
  /** Runs after the application is disposed, before the controllers it owns are. */
  protected didDispose(): void {}

  /**
   * Handles a background task the host scheduled for this application, when
   * implemented.
   */
  handleBackgroundTask?(taskId: string, context: { readonly signal: AbortSignal }): void | Promise<void>;

  /** @internal Disposal entry used by the application session; records `reason`. */
  [nseDisposeFor](reason: SynCloudOSLifecycleDisposalReason): void {
    this.#lifetime.dispose(reason, () => { this.didDispose(); });
  }

  get #context(): NSEApplicationContext {
    return this.#lifetime.context as NSEApplicationContext;
  }
}

/**
 * Cross-realm prototype brand identifying `NSEApplication` subclasses even if a
 * lazily imported application module resolves a distinct module instance during
 * development reloads.
 */
export const nseApplicationBrand = Symbol.for("syncloudos.NSEApplication.prototype");
Object.defineProperty(NSEApplication.prototype, nseApplicationBrand, { value: true });
