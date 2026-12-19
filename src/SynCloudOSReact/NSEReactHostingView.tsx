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

import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AFXLayerHandle, AFXRenderServer } from "../SynCloudOS/WindowServer";
import { NSECoreView, type NSECoreViewOptions } from "../NSE/Core/NSECoreView";

/**
 * React 19 hosting bridge (`NSHostingView` counterpart).
 * Mounts any existing React 19 component subtree inside a React-free `NSECoreView`'s
 * WindowServer DOM layer element so legacy React SynApps run seamlessly alongside
 * zero-VDOM React-free NSE views.
 */
export class NSEReactHostingView extends NSECoreView {
  #rootView: ReactNode;
  #reactRoot: Root | null = null;

  constructor(rootView: ReactNode, options: NSECoreViewOptions = {}) {
    super({ layoutMode: "flow", ...options });
    this.#rootView = rootView;
  }

  setRootView(rootView: ReactNode): void {
    this.#rootView = rootView;
    this.#reactRoot?.render(rootView);
  }

  override mount(server: AFXRenderServer, parentHandle: AFXLayerHandle | null = null): AFXLayerHandle {
    const handle = super.mount(server, parentHandle);
    server.afterCommit(() => {
      if (this.isDisposed || this.layerHandle !== handle) return;
      const hostElement = this.hostDOMElement;
      if (hostElement && !this.#reactRoot) {
        this.#reactRoot = createRoot(hostElement);
        this.#reactRoot.render(this.#rootView);
      }
    });
    return handle;
  }

  override unmount(): void {
    if (this.#reactRoot) {
      this.#reactRoot.unmount();
      this.#reactRoot = null;
    }
    super.unmount();
  }
}
