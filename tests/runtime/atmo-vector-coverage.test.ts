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

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ATMO_INTERACTIVE_VECTOR_TOKENS } from "../../src/NSE/Appearance/NSEAppearanceProvider";
import { atmoCSS } from "../fixtures/atmoStylesheets";

/** Guards the committed Atmo vector material and accessible paint fallbacks. */
describe("Atmo vector coverage", () => {
  const readVectorCss = atmoCSS;

  it("never lets a raster Atmo sprite into atmo-vector.css itself", () => {
    const css = readVectorCss();
    // Strip comments first — section headers legitimately name the sprites they
    // replaced, and matching those would make this assertion unpassable.
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const leaks = [...code.matchAll(/url\(\s*["']?(\/assets\/nse\/atmo\/[^"')]+)/g)].map((m) => m[1]);
    expect(leaks).toEqual([]);
  });

  it("keeps NSETabBar's tall grouped-toolbutton variant on its three canonical atomic layers", () => {
    const css = readVectorCss();
    const generatedBlock = css.slice(
      css.indexOf("/* Atmo tall tab material. */"),
      css.indexOf("/* End tall tab material. */"),
    );

    for (const segment of ["first", "middle", "last", "only"]) {
      for (const state of ["up", "down", "sel", "seldown", "dis"]) {
        for (const piece of ["start", "body", "end"]) {
          expect(css).toContain(`--nse-atmo-svg-nse-tab-atmo-${segment}-${state}-${piece}: url("./chrome/tab-bar/${segment}-${state}-${piece}.webp");`);
        }
      }
    }
    // Geometry metadata is shared by horizontal groups and independent rail items.
    expect(generatedBlock).not.toMatch(/:(?:first|last|only)-child/);
    expect(generatedBlock).toContain("border-image-source: none;");
    expect(generatedBlock).not.toMatch(/border-image(?:-source)?:\s*(?:var\(|url\()/i);
    expect(generatedBlock).toContain("filter: none;");
    expect(generatedBlock).toContain(
      "background-image: var(--nse-tab-chrome-start), var(--nse-tab-chrome-end), var(--nse-tab-chrome-body);",
    );
    expect(generatedBlock).toContain("background-origin: border-box;");
    expect(generatedBlock).toContain("background-clip: border-box;");
    expect(generatedBlock).toContain("inset-inline-end: -0.5px;");
    expect(generatedBlock).not.toMatch(/padding-(?:left|right):\s*var\(--nse-tab-chrome-(?:start|end)-width\)/);
    // The caps scale with the bar: half its height, and the 72px source join in proportion.
    expect(generatedBlock).toContain("--nse-tab-chrome-outer-cap: calc(var(--nse-tab-chrome-cap-diameter, 72px) / 2);");
    expect(generatedBlock).toContain("--nse-tab-chrome-join: calc(var(--nse-tab-chrome-cap-diameter, 72px) * 1.714286 / 72);");
    expect(generatedBlock).toContain("--nse-tab-chrome-elevation: 0 12px 16px rgba(0, 0, 0, 0.48);");
    expect(generatedBlock).toContain("-webkit-backdrop-filter: blur(6px) saturate(1.25);");
    expect(generatedBlock).toContain("backdrop-filter: blur(6px) saturate(1.25);");
    for (const state of ["up", "down", "sel", "seldown", "dis"]) {
      expect(generatedBlock).toMatch(new RegExp(
        `\\[data-nse-position="first"\\]:dir\\(rtl\\)[^{]*\\{[\\s\\S]*?--nse-tab-chrome-start: var\\(--nse-atmo-svg-nse-tab-atmo-last-${state}-end\\);[\\s\\S]*?--nse-tab-chrome-body: var\\(--nse-atmo-svg-nse-tab-atmo-last-${state}-body\\);[\\s\\S]*?--nse-tab-chrome-end: var\\(--nse-atmo-svg-nse-tab-atmo-last-${state}-start\\);`,
      ));
      expect(generatedBlock).toMatch(new RegExp(
        `\\[data-nse-position="last"\\]:dir\\(rtl\\)[^{]*\\{[\\s\\S]*?--nse-tab-chrome-start: var\\(--nse-atmo-svg-nse-tab-atmo-first-${state}-end\\);[\\s\\S]*?--nse-tab-chrome-body: var\\(--nse-atmo-svg-nse-tab-atmo-first-${state}-body\\);[\\s\\S]*?--nse-tab-chrome-end: var\\(--nse-atmo-svg-nse-tab-atmo-first-${state}-start\\);`,
      ));
    }

    // The shared toolbar recipe is a separately-owned 50px control contract,
    // pre-rasterized to 3x Retina WebPs (153x150) to avoid SVG filter document overhead.
    const controlsDir = path.join(process.cwd(), "src/Themes/Atmo.scostheme/Contents/Resources/chrome/controls");
    for (const segment of ["first", "middle", "last", "only"] as const) {
      for (const state of ["up", "down", "sel", "seldown", "dis"] as const) {
        expect(css).toContain(`--nse-atmo-svg-gt-${segment}-${state}: url("./chrome/controls/gt-${segment}-${state}.webp");`);
        const buf = readFileSync(path.join(controlsDir, `gt-${segment}-${state}.webp`));
        expect(buf.toString("ascii", 0, 4)).toBe("RIFF");
        expect(buf.toString("ascii", 8, 12)).toBe("WEBP");
      }
    }

    // The tab-only variant preserves the shared dark gt control's caption
    // paint rather than inheriting the unrelated light-radio tab-label token.
    expect(css).toContain(
      '[data-nse-control-size="large"]>[data-nse-part="cell"]:where([data-nse-role="tab"])',
    );
    expect(css).toContain('>[data-nse-part="title"]:where([data-nse-role="tab"] *) {\n  color: inherit;\n}');
  });

  it("provides 3x Retina WebP tall tab chrome pieces without bloating Blink with 600-stop SVG documents", () => {
    const css = readVectorCss();
    const tabBarDir = path.join(process.cwd(), "src/Themes/Atmo.scostheme/Contents/Resources/chrome/tab-bar");
    for (const segment of ["first", "middle", "last", "only"] as const) {
      for (const state of ["up", "down", "sel", "seldown", "dis"] as const) {
        for (const piece of ["start", "body", "end"] as const) {
          const match = css.match(new RegExp(`--nse-atmo-svg-nse-tab-atmo-${segment}-${state}-${piece}: url\\("\\./chrome/tab-bar/${segment}-${state}-${piece}\\.webp"\\);`));
          expect(match, `missing tall tab webp for ${segment}.${state}.${piece}`).not.toBeNull();
          const buf = readFileSync(path.join(tabBarDir, `${segment}-${state}-${piece}.webp`));
          expect(buf.toString("ascii", 0, 4)).toBe("RIFF");
          expect(buf.toString("ascii", 8, 12)).toBe("WEBP");
        }
      }
    }
  });

  it("warms interactive Atmo state vectors off-DOM without root :has() or ::before SVG document bombs", () => {
    const css = readVectorCss();
    const defined = [...new Set([...css.matchAll(/(--nse-atmo-svg-[\w-]+):\s*url\(/gu)].map((match) => match[1]))];
    expect(defined.length).toBeGreaterThan(0);
    // Root appearance providers must never attach :has(...) warmers or 87-SVG ::before documents
    // (which inflated mobile Blink DOMs to 38k+ nodes and 5s+ RecalcStyleDuration).
    expect(css).not.toMatch(/:scope:where\(\[data-nse-role="appearance-provider"\]\):has\(/u);
    expect(css).not.toMatch(/:scope:where\(\[data-nse-role="appearance-provider"\]\)::before\s*\{/u);
    // Every interactive transition state (down, sel, seldown, focus) must be covered by the idle prefetcher.
    const interactiveDefined = defined.filter((token) => /-(?:down|sel|seldown|focus)(?:-(?:start|body|end))?$/u.test(token));
    expect([...ATMO_INTERACTIVE_VECTOR_TOKENS].sort()).toEqual([...interactiveDefined].sort());
    expect(new Set(ATMO_INTERACTIVE_VECTOR_TOKENS).size).toBe(ATMO_INTERACTIVE_VECTOR_TOKENS.length);
  });
  it("keeps blur and deep elevation on the inert shared layer with accessibility fallbacks", () => {
    const navigationPaint = readFileSync(path.join(process.cwd(), "src/Themes/Atmo.scostheme/Contents/Resources/atmo.controls.css"), "utf8");
    const target = '[data-nse-part="header"]:where([data-nse-control="tab-view"][data-nse-style="navigation"] > [data-nse-part="viewport"] > *)::before';
    const paintFor = (query: string) => navigationPaint.split(`@media (${query}) {`).slice(1)
      .map(block => block.slice(0, block.indexOf("\n}"))).find(block => block.includes(target));

    expect(paintFor("prefers-reduced-transparency: reduce")).toContain("-webkit-backdrop-filter: none !important");
    expect(paintFor("prefers-reduced-transparency: reduce")).toContain("backdrop-filter: none !important");
    expect(paintFor("forced-colors: active")).toContain("box-shadow: none !important");
    expect(paintFor("forced-colors: active")).toContain("backdrop-filter: none !important");

  });

});
