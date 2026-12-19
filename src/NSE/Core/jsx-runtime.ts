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

import { NSECoreControl, NSECoreView, type NSECoreRect, type NSECoreViewOptions } from "./NSECoreView";

export type NSEJSXChild = NSECoreView | string | number | boolean | null | undefined | readonly NSEJSXChild[];

export interface NSEJSXProps {
  readonly className?: string;
  readonly role?: string;
  readonly layoutMode?: "flow" | "positioned";
  readonly frame?: Partial<NSECoreRect>;
  readonly opacity?: number;
  readonly hidden?: boolean;
  readonly backgroundColour?: string;
  readonly cornerRadius?: number;
  readonly cornerCurve?: "circular" | "continuous";
  readonly clipsToBounds?: boolean;
  readonly transform?: string | readonly [number, number, number];
  readonly actionSelector?: string;
  readonly children?: NSEJSXChild;
}

export const Fragment = Symbol.for("syncloudos.nse.fragment");

type NSEJSXType =
  | string
  | typeof Fragment
  | (new (options?: NSECoreViewOptions) => NSECoreView)
  | ((props: NSEJSXProps) => NSECoreView | NSECoreView[]);

function appendChildren(parent: NSECoreView, child: NSEJSXChild): void {
  if (child === null || child === undefined || typeof child === "boolean") return;
  if (Array.isArray(child)) {
    for (let i = 0; i < child.length; i += 1) appendChildren(parent, child[i]);
    return;
  }
  if (typeof child === "string" || typeof child === "number") {
    parent.setText(String(child));
    return;
  }
  if (child instanceof NSECoreView) {
    parent.addSubview(child);
  }
}

/**
 * Zero-VDOM JSX runtime for React-free NSE views (`@syndromatic/syncloudos/nse/jsx-runtime`).
 * Instantiates layer-backed `NSECoreView` / `NSECoreControl` nodes directly with zero
 * virtual-DOM tree allocation, zero Fiber reconciliation, and direct `AFXRenderServer` submission.
 */
export function jsx(type: NSEJSXType, props: NSEJSXProps = {}): NSECoreView | NSECoreView[] {
  if (type === Fragment) {
    const out: NSECoreView[] = [];
    const collect = (child: NSEJSXChild) => {
      if (child instanceof NSECoreView) out.push(child);
      else if (Array.isArray(child)) for (let i = 0; i < child.length; i += 1) collect(child[i]);
    };
    collect(props.children);
    return out;
  }

  let view: NSECoreView;
  if (typeof type === "string") {
    view = props.actionSelector
      ? new NSECoreControl({ tag: type, className: props.className, role: props.role, layoutMode: props.layoutMode ?? "flow", frame: props.frame })
      : new NSECoreView({ tag: type, className: props.className, role: props.role, layoutMode: props.layoutMode ?? "flow", frame: props.frame });
  } else if (type.prototype instanceof NSECoreView || type === NSECoreView) {
    const Ctor = type as new (options?: NSECoreViewOptions) => NSECoreView;
    view = new Ctor({ className: props.className, role: props.role, layoutMode: props.layoutMode, frame: props.frame });
  } else {
    return (type as (p: NSEJSXProps) => NSECoreView | NSECoreView[])(props);
  }

  if (props.opacity !== undefined) view.setOpacity(props.opacity);
  if (props.hidden !== undefined) view.setHidden(props.hidden);
  if (props.backgroundColour !== undefined) view.setBackgroundColour(props.backgroundColour);
  if (props.cornerRadius !== undefined) view.setCornerRadius(props.cornerRadius, props.cornerCurve);
  if (props.clipsToBounds !== undefined) view.setClipsToBounds(props.clipsToBounds);
  if (props.transform !== undefined) view.setTransform(props.transform);
  if (props.actionSelector !== undefined && view instanceof NSECoreControl) {
    view.actionSelector = props.actionSelector;
  }
  appendChildren(view, props.children);
  return view;
}

export const jsxs = jsx;
export const jsxDEV = jsx;
