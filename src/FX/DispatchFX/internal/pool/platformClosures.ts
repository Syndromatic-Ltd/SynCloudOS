/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Closures the platform itself runs on DispatchFX threads.
 *
 * App closures reach a pool worker as a compiled chunk's export table. A
 * platform chunk is bundled as a worker entry instead, and bundlers drop a
 * worker entry's exports, so it registers its closures when it loads. The
 * registry lives on the worker's global under a registered symbol: the pool
 * worker and the chunk are separate bundles, each with its own copy of this
 * module, and the symbol is what they share.
 */

/** How the pool worker calls a closure: with the captures it was sent. */
export type PlatformDispatchClosure = (...captures: unknown[]) => unknown;

const registryKey = Symbol.for("syncloudos.dfx.platformClosures");

function registry(): Map<string, PlatformDispatchClosure> {
  const host = globalThis as typeof globalThis & { [registryKey]?: Map<string, PlatformDispatchClosure> };
  return (host[registryKey] ??= new Map());
}

/**
 * Called by a platform chunk as it loads. Identifiers are reverse-DNS and unique.
 * Each closure declares its own capture types; its caller sends matching captures.
 */
export function registerPlatformDispatchClosures(closures: Readonly<Record<string, (...captures: never[]) => unknown>>): void {
  const table = registry();
  for (const [id, closure] of Object.entries(closures)) {
    if (!id.startsWith("org.syncloudos.")) throw new TypeError(`Platform closure "${id}" must be in the org.syncloudos namespace.`);
    table.set(id, closure as PlatformDispatchClosure);
  }
}

export function platformDispatchClosure(id: string): PlatformDispatchClosure | undefined {
  return registry().get(id);
}
