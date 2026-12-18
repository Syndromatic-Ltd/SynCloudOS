/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { deriveNSEThemeContract } from "../../scripts/synware/build-theme-contract.mjs";

const repository = resolve(import.meta.dirname, "../..");

describe("theme contract geometry", () => {
  it("publishes which parts stay inside which, and which parts are layers of their host", () => {
    expect(deriveNSEThemeContract(repository).geometry).toEqual({
      contained: [
        { part: "fill", within: "track" },
        { part: "segment", within: "track" },
        { part: "knob", within: "track", centre: true },
      ],
      layers: ["backdrop", "background", "effects", "shadow", "surface"],
    });
  });
});
