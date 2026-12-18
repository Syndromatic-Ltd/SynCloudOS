/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as cssTree from "css-tree";
import { describe, expect, it } from "vitest";
import { atmoPaintCSS } from "../fixtures/atmoStylesheets";

const resources = resolve(import.meta.dirname, "../../src/Themes/Atmo.scostheme/Contents/Resources");
const structure = resolve(import.meta.dirname, "../../src/NSE/Windows/stack-sheet.css");

/** Every declaration Atmo gives light rules whose selector ends at `part` of a stack sheet. */
function declarationsFor(css: string, part: string): Map<string, string> {
  const found = new Map<string, string>();
  cssTree.walk(cssTree.parse(css), {
    visit: "Rule",
    enter(rule) {
      const selector = cssTree.generate(rule.prelude);
      if (!selector.includes('[data-nse-style="stack"]') || !selector.split(",").some((one) => one.trim().endsWith(part))) return;
      if (selector.includes("dark")) return;
      cssTree.walk(rule.block, {
        visit: "Declaration",
        enter(declaration) { found.set(declaration.property, cssTree.generate(declaration.value)); },
      });
    },
  });
  return found;
}

describe("Atmo stack-sheet grabber", () => {
  it("paints the 3D louvred tab instead of a flat pill", () => {
    const paint = declarationsFor(atmoPaintCSS(), '[data-nse-part="indicator"]');
    expect(paint.get("background-image") ?? paint.get("background")).toContain("grabber-tab.svg");
    expect(paint.get("inline-size")).toBe("36px");
    expect(paint.get("block-size")).toBe("14.65px");
    expect(paint.get("margin-block-start")).toBe("-0.5px");
    expect(paint.get("filter")).toBe("drop-shadow(0 1px 0 rgb(255 255 255/0.85))");
    expect(paint.has("opacity")).toBe(false);
    expect([...paint.values()].join(" ")).not.toContain("currentColor");
  });

  it("hangs the tab from the sheet's top edge", () => {
    const handle = declarationsFor(atmoPaintCSS(), '[data-nse-part="handle"]');
    expect(handle.get("align-items")).toBe("flex-start");
    expect(handle.get("padding-block-start")).toBe("0");
  });

  it("ships the tab's own vectors: a black body and three shaded slats", () => {
    const file = resolve(resources, "chrome/sheet/grabber-tab.svg");
    expect(existsSync(file)).toBe(true);
    const svg = readFileSync(file, "utf8");
    expect(svg).toContain('viewBox="3 1 86 35"');
    expect(svg).toContain('d="M10.19 1H81.81C85.781 1 89 4.223 89 8.2V36H3V8.2C3 4.223 6.219 1 10.19 1Z"');
    expect(svg.match(/<path d="M5\.055 /g)).toHaveLength(3);
    expect(svg.match(/flood-opacity="0\.75"/g)).toHaveLength(2);
  });

  it("leaves colour and imagery to the theme", () => {
    const css = readFileSync(structure, "utf8");
    const grabber = css.slice(css.indexOf(".nse-stack-sheet-grabber"), css.indexOf("}", css.indexOf(".nse-stack-sheet-grabber")));
    expect(grabber).not.toMatch(/background|opacity|color|border-radius/);
  });
});
