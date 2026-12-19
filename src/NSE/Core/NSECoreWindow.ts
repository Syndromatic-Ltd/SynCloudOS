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

import type { AFXRenderServer } from "../../SynCloudOS/WindowServer";
import { NSEObject, NSEResponder } from "./NSEObject";
import { NSECoreView, type NSECoreRect } from "./NSECoreView";

export interface NSEAppInfoDefinition {
  readonly bundleIdentifier: string;
  readonly displayName: string;
  readonly version: string;
  readonly principalClass?: string;
}

/** Pure-TS app metadata helper (Beta 4 `defineAppInfo`). */
export function defineAppInfo<const T extends NSEAppInfoDefinition>(info: T): Readonly<T> {
  return Object.freeze({ ...info });
}

/** React-free `NSBundle` resource/metadata container (`main` and `inMemory`). */
export class NSEBundle extends NSEObject {
  static #mainBundle: NSEBundle | null = null;
  readonly info: Readonly<NSEAppInfoDefinition>;
  readonly #resources: ReadonlyMap<string, string | Uint8Array>;

  constructor(info: NSEAppInfoDefinition, resources: ReadonlyMap<string, string | Uint8Array> = new Map()) {
    super();
    this.info = defineAppInfo(info);
    this.#resources = resources;
  }

  static get main(): NSEBundle | null {
    return NSEBundle.#mainBundle;
  }

  static setMain(bundle: NSEBundle | null): void {
    NSEBundle.#mainBundle = bundle;
  }

  static inMemory(info: NSEAppInfoDefinition, resources: Readonly<Record<string, string | Uint8Array>> = {}): NSEBundle {
    return new NSEBundle(info, new Map(Object.entries(resources)));
  }

  resource(name: string): string | Uint8Array | undefined {
    return this.#resources.get(name);
  }
}

/** React-free AppKit `NSViewController` counterpart. */
export class NSECoreViewController extends NSEResponder {
  #view: NSECoreView | null = null;
  readonly #children: NSECoreViewController[] = [];

  get view(): NSECoreView {
    if (!this.#view) {
      this.#view = this.loadView();
      this.#view.nextResponder = this;
      this.viewDidLoad();
    }
    return this.#view;
  }

  loadView(): NSECoreView {
    return new NSECoreView({ layoutMode: "positioned" });
  }

  viewDidLoad(): void {}

  addChild(child: NSECoreViewController): void {
    this.#children.push(child);
    child.nextResponder = this;
  }

  override dispose(): void {
    for (const child of this.#children.splice(0)) child.dispose();
    this.#view?.dispose();
    this.#view = null;
    super.dispose();
  }
}

/** React-free AppKit `NSWindow` counterpart backed by a WindowServer `AFXRenderServer`. */
export class NSECoreWindow extends NSEResponder {
  readonly contentView: NSECoreView;
  title: string;
  #server: AFXRenderServer | null = null;
  #firstResponder: NSEResponder | null = null;
  #contentViewController: NSECoreViewController | null = null;
  #visible = false;

  constructor(options: { readonly title?: string; readonly frame?: Partial<NSECoreRect> } = {}) {
    super();
    this.title = options.title ?? "";
    this.contentView = new NSECoreView({
      tag: "section",
      role: "region",
      layoutMode: "positioned",
      frame: options.frame,
    });
    this.contentView.nextResponder = this;
  }

  get isVisible(): boolean {
    return this.#visible;
  }

  get firstResponder(): NSEResponder | null {
    return this.#firstResponder;
  }

  makeFirstResponder(responder: NSEResponder | null): boolean {
    if (this.#firstResponder === responder) return true;
    if (this.#firstResponder && !this.#firstResponder.resignFirstResponder()) return false;
    if (responder && !responder.becomeFirstResponder()) return false;
    this.#firstResponder = responder;
    return true;
  }

  setContentViewController(controller: NSECoreViewController | null): void {
    if (this.#contentViewController) {
      this.#contentViewController.view.removeFromSuperview();
      this.#contentViewController.nextResponder = null;
    }
    this.#contentViewController = controller;
    if (controller) {
      controller.nextResponder = this;
      this.contentView.addSubview(controller.view);
    }
  }

  makeKeyAndOrderFront(server: AFXRenderServer): void {
    this.#server = server;
    this.#visible = true;
    this.contentView.mount(server, null);
  }

  orderOut(): void {
    this.#visible = false;
    this.contentView.unmount();
    this.#server = null;
  }

  override dispose(): void {
    this.orderOut();
    this.#contentViewController?.dispose();
    this.contentView.dispose();
    super.dispose();
  }
}

/** React-free AppKit `NSApplication` + `NSEApplicationMain` entry point. */
export class NSECoreApplication extends NSEResponder {
  readonly bundle: NSEBundle;
  readonly windows: NSECoreWindow[] = [];
  readonly #server: AFXRenderServer;

  constructor(bundle: NSEBundle, server: AFXRenderServer) {
    super();
    this.bundle = bundle;
    this.#server = server;
  }

  addWindow(window: NSECoreWindow): void {
    window.nextResponder = this;
    this.windows.push(window);
    window.makeKeyAndOrderFront(this.#server);
  }

  override dispose(): void {
    for (const win of this.windows.splice(0)) win.dispose();
    super.dispose();
  }
}

export function NSEApplicationMain(
  bundle: NSEBundle,
  server: AFXRenderServer,
  configure?: (app: NSECoreApplication) => void,
): NSECoreApplication {
  NSEBundle.setMain(bundle);
  const app = new NSECoreApplication(bundle, server);
  configure?.(app);
  return app;
}
