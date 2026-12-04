/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { createFXAppModuleSource } from "../../src/SynCloudOS/AppSDK/fx/fxAppModuleSource.mjs";
import type { AppPasteboard } from "../../src/SynCloudOS/AppSDK/appClientTypes";
import type { PasteboardRepresentation, PasteboardRepresentationInput } from "../../src/SynCloudOS/Pasteboard/pasteboardTypes";

describe("Beta 3 Phase 1 regressions (#43, #47)", () => {
  it("generates bound app FX module for haptics without export-star crashes (#47)", () => {
    const source = createFXAppModuleSource("com.example.demo", "haptics", "virtual:syncloudos/fx-runtime");
    expect(source).toContain("export const HFXHapticPattern = bound.HFXHapticPattern;");
    expect(source).toContain("export const HFXHapticParameterCurve = bound.HFXHapticParameterCurve;");
    expect(source).toContain("export const HFXHapticEngine = bound.HFXHapticEngine;");
    expect(source).toContain("export const HFXHapticPatternCodec = bound.HFXHapticPatternCodec;");
    expect(source).toContain("export const HFXHapticAdvancedPatternPlayer = bound.HFXHapticAdvancedPatternPlayer;");
  });

  it("types AppPasteboard.write/read/readFirst strictly with PasteboardRepresentation (#43)", () => {
    // Compile-time type checks enforced by tsc & vitest
    type WriteParam = Parameters<AppPasteboard["write"]>[0];
    type ReadReturn = Awaited<ReturnType<AppPasteboard["read"]>>;
    type ReadFirstReturn = Awaited<ReturnType<AppPasteboard["readFirst"]>>;

    const validInput: WriteParam = [{ type: "text/plain", value: "hello" }];
    const assertAssignableInput: readonly PasteboardRepresentationInput[] = validInput;
    expect(assertAssignableInput[0]).toEqual({ type: "text/plain", value: "hello" });

    // @ts-expect-error raw strings must be rejected by AppPasteboard.write
    const invalidInput: WriteParam = ["plain string"];
    void invalidInput;

    const assertRead: (rows: ReadReturn) => readonly PasteboardRepresentation[] = rows => rows;
    const assertReadFirst: (row: ReadFirstReturn) => PasteboardRepresentation | null = row => row;
    expect(assertRead([])).toEqual([]);
    expect(assertReadFirst(null)).toBeNull();
  });
});
