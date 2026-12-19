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

let nextObjectId = 1;

/** React-free AppKit/Foundation base object (`NSObject`). */
export class NSEObject {
  readonly objectId: number = nextObjectId++;
  #disposed = false;

  get isDisposed(): boolean {
    return this.#disposed;
  }

  dispose(): void {
    this.#disposed = true;
  }
}

export type NSEResponderActionHandler = (sender: unknown, payload?: unknown) => boolean | void;

/**
 * React-free AppKit responder (`NSResponder`): owns next-responder chain routing,
 * action dispatch, and first-responder lifecycle without any React dependency.
 */
export class NSEResponder extends NSEObject {
  nextResponder: NSEResponder | null = null;
  readonly #actions = new Map<string, NSEResponderActionHandler>();

  get acceptsFirstResponder(): boolean {
    return false;
  }

  becomeFirstResponder(): boolean {
    return this.acceptsFirstResponder;
  }

  resignFirstResponder(): boolean {
    return true;
  }

  registerAction(selector: string, handler: NSEResponderActionHandler): () => void {
    this.#actions.set(selector, handler);
    return () => {
      if (this.#actions.get(selector) === handler) this.#actions.delete(selector);
    };
  }

  respondsToAction(selector: string): boolean {
    return this.#actions.has(selector);
  }

  /** Walk the responder chain starting at `this` until a responder handles `selector`. */
  tryToPerform(selector: string, sender: unknown = this, payload?: unknown): boolean {
    let cursor: NSEResponder | null = this;
    let guard = 0;
    while (cursor && guard++ < 256) {
      const handler = cursor.#actions.get(selector);
      if (handler) {
        const result = handler(sender, payload);
        if (result !== false) return true;
      }
      cursor = cursor.nextResponder;
    }
    return false;
  }

  override dispose(): void {
    this.#actions.clear();
    this.nextResponder = null;
    super.dispose();
  }
}
