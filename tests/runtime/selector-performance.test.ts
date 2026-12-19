import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import * as cssTree from "css-tree";
import { optimiseBundleStylesheets, optimiseSelectors, specificity } from "../../scripts/synware/selector-performance.mjs";
import { transform } from "lightningcss";
import { scopeThemeCSS } from "../../scripts/synware/theme-loading.mjs";

const selectors = (css: string) => {
  const out: string[] = [];
  cssTree.walk(cssTree.parse(css), { visit: "Rule", enter(rule) { if (rule.prelude.type === "SelectorList") for (const s of rule.prelude.children) out.push(cssTree.generate(s)); } });
  return out;
};
const weight = (selector: string) => specificity(cssTree.parse(selector, { context: "selector" })).join(",");

// Both whole-bundle tests read one rewrite of each Atmo stylesheet; rewriting the bundle takes seconds.
let atmoRewrites: { file: string; source: string; output?: string; error?: unknown }[] | undefined;
const rewriteAtmo = () => atmoRewrites ??= (() => {
  const resources = resolve(import.meta.dirname, "../../src/Themes/Atmo.scostheme/Contents/Resources");
  return readdirSync(resources).filter((name) => name.endsWith(".css")).map((file) => {
    const source = readFileSync(resolve(resources, file), "utf8");
    try { return { file, source, output: optimiseSelectors(source) }; } catch (error) { return { file, source, error }; }
  });
})();

describe("selector performance rewriting", () => {
  it("files a root twin under its own hook instead of under nothing", () => {
    const out = optimiseSelectors(':scope:is([data-nse-control="tab-view"]) [data-nse-role="tabpanel"] { color: red }');
    expect(selectors(out)).toEqual(['.nse\\:control\\=tab-view:scope .nse\\:role\\=tabpanel']);
    expect(weight(selectors(out)[0])).toBe(weight(':scope:is([data-nse-control="tab-view"]) [data-nse-role="tabpanel"]'));
  });

  it("rewrites pseudo-element root twins cleanly without leaving pseudo-elements inside :is()", () => {
    const out = optimiseSelectors(':where(:scope):is([data-nse-part="toolbar"]::after) { color: red }');
    expect(selectors(out)).toEqual(['.nse\\:part\\=toolbar:where(:scope)::after']);
    expect(weight(selectors(out)[0])).toBe(weight(':where(:scope):is([data-nse-part="toolbar"]::after)'));
    const outOutside = optimiseSelectors(':where(:scope):is([data-nse-control="icon-well"])::before { color: red }');
    expect(selectors(outOutside)).toEqual(['.nse\\:control\\=icon-well:where(:scope)::before']);
    expect(weight(selectors(outOutside)[0])).toBe(weight(':where(:scope):is([data-nse-control="icon-well"])::before'));
  });

  it("splits an unindexed :is() into branches padded to the list's specificity", () => {
    const original = ':where(:scope) :is([data-nse-part="a"], .b.c)';
    const out = selectors(optimiseSelectors(`${original} { color: red }`));
    expect(out).toHaveLength(2);
    for (const branch of out) expect(weight(branch)).toBe(weight(original));
  });

  it("keeps :where() branches weightless", () => {
    const out = selectors(optimiseSelectors(':where(:scope) :where([data-nse-part="a"], [data-nse-part="b"]) { color: red }'));
    expect(out).toEqual([':where(:scope) :where(.nse\\:part\\=a)', ':where(:scope) :where(.nse\\:part\\=b)']);
  });

  it("puts indexable tests first but never moves anything past a pseudo-element", () => {
    expect(selectors(optimiseSelectors(':hover[data-a="1"]::before { color: red }'))).toEqual(['[data-a="1"]:hover::before']);
    expect(selectors(optimiseSelectors(".a::-webkit-scrollbar-thumb:hover { color: red }"))).toEqual([".a::-webkit-scrollbar-thumb:hover"]);
  });

  it("never splits away a :scope or & that @scope would otherwise imply", () => {
    expect(selectors(optimiseSelectors(":where(:scope) :is(:scope, .x) { color: red }"))).toEqual([":where(:scope) :is(:scope,.x)"]);
    expect(optimiseSelectors(".p { &:hover.q { color: red } }")).toBe(".p { &:hover.q { color: red } }");
  });

  it("leaves everything but rewritten selectors byte for byte", () => {
    const source = `/* keep */\n.a { --x: url("data:image/svg+xml,%3Csvg%20a='1'%3E"); }\n:scope:is(.b) .c{color:red}\n`;
    const out = optimiseSelectors(source);
    expect(out).toContain(`/* keep */\n.a { --x: url("data:image/svg+xml,%3Csvg%20a='1'%3E"); }\n`);
    expect(out).toContain(".b:scope .c{color:red}");
  });

  it("is idempotent", () => {
    const source = ':scope:is([data-nse-control="x"]) :is([data-nse-part="a"], [data-nse-part="b"]):hover { color: red }';
    const once = optimiseSelectors(source);
    expect(optimiseSelectors(once)).toBe(once);
  });

  it("rewrites the whole Atmo bundle without changing any selector's specificity", () => {
    // optimiseSelectors throws if a rewrite would change a selector's specificity.
    for (const { file, error } of rewriteAtmo()) expect(error, file).toBeUndefined();
  }, 120_000);

  it("gives third-party themes the same treatment", () => {
    const css = scopeThemeCSS('[data-nse-control="button"] [data-nse-part="bezel"] { background: white; }', "com.example.paper");
    expect(css).not.toContain(":scope:is(");
    // The author wrote attributes; the engine is handed classes it can index.
    expect(css).toContain(".nse\\:control\\=button");
    expect(css).toContain(".nse\\:part\\=bezel");
    expect(css).not.toContain('[data-nse-part="bezel"]');
  });

  it("rewrites contract hook selectors to their mirror classes at the same weight", () => {
    const original = '[data-nse-control="button"][data-nse-hovered] [data-nse-part="bezel"]:not([data-nse-enabled="false"])';
    const out = selectors(optimiseSelectors(`${original} { color: red }`));
    expect(out).toEqual(['.nse\\:control\\=button.nse\\:hovered .nse\\:part\\=bezel:not(.nse\\:enabled\\=false)']);
    expect(weight(out[0])).toBe(weight(original));
  });

  it("keeps the attribute form where a class cannot say the same thing", () => {
    // Values that are not class tokens, other operators, case flags and data-carrying attributes.
    for (const kept of ['[data-nse-key-equivalent=" "]', '[data-nse-style=""]', '[data-nse-style~="a"]', '[data-nse-style^="a"]', '[data-nse-style="a"i]', '[data-nse-toolbar-item-id="x"]', '[data-state="on"]']) {
      expect(selectors(optimiseSelectors(`${kept} { color: red }`)), kept).toEqual([kept]);
    }
  });

  it("splits a nested list so each branch can be filed under its own class", () => {
    // Chrome files `:where(.a)` under .a, but `:where(:is(.a, .b))` under nothing.
    const original = ".p > :where(:is(.a, .b))::after";
    const out = selectors(optimiseSelectors(`${original} { color: red }`));
    expect(out).toEqual([".p>:where(.a)::after", ".p>:where(.b)::after"]);
    for (const selector of out) expect(weight(selector)).toBe(weight(original));
  });

  it("keeps the weight of a nested :is() list when it splits", () => {
    const original = ".p > :is(:is(.a, .b.c)):hover";
    const out = selectors(optimiseSelectors(`${original} { color: red }`));
    expect(out).toHaveLength(2);
    expect(out[1]).toBe(".p>.b.c:hover");
    for (const selector of out) expect(weight(selector)).toBe(weight(original));
  });

  it("drops the weight of :is() inside :where(), and of :where() inside :is()", () => {
    for (const original of [".p > :first-child:where(:is(.a, .b))", ".p > :first-child:is(:where(.a, .b))"]) {
      const out = selectors(optimiseSelectors(`${original} { color: red }`));
      expect(out, original).toEqual([".p>:where(.a):first-child", ".p>:where(.b):first-child"]);
      for (const selector of out) expect(weight(selector)).toBe(weight(original));
    }
  });

  it("does not split a nested list whose branches cross a combinator or name the scope", () => {
    // A branch with a combinator is not a compound, and a branch naming :scope cannot be moved.
    for (const kept of [".p > :where(:is(.a > .b, .c))", ".p > :where(:is(:scope, .c))"]) {
      const out = selectors(optimiseSelectors(`${kept} { color: red }`));
      expect(out, kept).toHaveLength(1);
      expect(weight(out[0])).toBe(weight(kept));
    }
  });

  it("unwraps a whole selector written as one :is(), so its subject can be filed", () => {
    // Nesting and @scope lowering write `:is(A > B)`, which Chrome tests against every element.
    for (const [original, expected] of [
      [":is(:scope .a > .b)", [":scope .a>.b"]],
      ['.p :is(.t > [data-layer="top"]:is(:lang(ar), :lang(he)))', null],
      ['.p:is(.t > [data-layer="top"]:is(:lang(ar), :lang(he)))', null],
      [':is(.t > [data-layer="top"]:is(:lang(ar), :lang(he)))', ['.t>[data-layer="top"]:is(:lang(ar),:lang(he))']],
    ] as const) {
      const out = selectors(optimiseSelectors(`${original} { color: red }`));
      if (expected) expect(out, original).toEqual(expected);
      for (const selector of out) expect(weight(selector), original).toBe(weight(original));
    }
  });

  it("splits a whole-selector :is() list into branches padded to its weight", () => {
    const original = ":is(.p .q, .r > .s.t)";
    const out = selectors(optimiseSelectors(`${original} { color: red }`));
    expect(out).toHaveLength(2);
    expect(out[1]).toBe(".r>.s.t");
    for (const selector of out) expect(weight(selector)).toBe(weight(original));
    // A branch that cannot be padded to exactly the list's weight leaves the list whole.
    expect(selectors(optimiseSelectors(":is(.p .q, #r > .s) { color: red }"))).toHaveLength(1);
  });

  it("keeps a whole-selector :where() weightless while filing its subject", () => {
    const original = ":where(.p > .q .r)";
    expect(selectors(optimiseSelectors(`${original} { color: red }`))).toEqual([":where(.p)>:where(.q) :where(.r)"]);
  });

  it("files the selectors a minifier writes when it lowers nesting and :dir() for older browsers", () => {
    // Vite minifies after PostCSS, so the shapes Lightning CSS writes reach the browser unless rewritten again.
    const source = ".t > .layer:dir(rtl) { color: red } .bar, .rail { &:has(> .slot) { color: blue } }";
    const lowered = transform({ filename: "a.css", code: Buffer.from(source), minify: true, targets: { chrome: 100 << 16, safari: 15 << 16 } }).code.toString();
    expect(lowered).toMatch(/(^|[},]):is\(/u);
    const bundle: Record<string, { type: string; fileName: string; source: string | Uint8Array }> = {
      "a.css": { type: "asset", fileName: "a.css", source: lowered },
      "a.js": { type: "chunk", fileName: "a.js", source: ":is(.x) {}" },
    };
    optimiseBundleStylesheets(bundle);
    const out = String(bundle["a.css"].source);
    for (const selector of selectors(out)) expect(selector, out).not.toMatch(/^:is\(/u);
    const weights = (css: string) => selectors(css).map(weight).sort();
    expect(new Set(weights(out))).toEqual(new Set(weights(lowered)));
    expect(bundle["a.js"].source).toBe(":is(.x) {}");
  });

  it("leaves almost no contract hook in the Atmo bundle as an attribute selector", () => {
    let before = 0, after = 0;
    for (const { file, source, output, error } of rewriteAtmo()) {
      expect(error, file).toBeUndefined();
      before += source.match(/\[data-nse-(?:control|part)[=\]]/gu)?.length ?? 0;
      after += output!.match(/\[data-nse-(?:control|part)[=\]]/gu)?.length ?? 0;
    }
    expect(before).toBeGreaterThan(10_000);
    expect(after).toBeLessThan(before / 100);
  }, 120_000);
});
