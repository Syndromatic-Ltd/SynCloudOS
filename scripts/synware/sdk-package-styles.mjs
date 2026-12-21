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
import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";

const normalise = (value) => value.replaceAll("\\", "/");
const specifier = (from, to) => {
  const path = posix.relative(posix.dirname(from), to);
  return path.startsWith(".") ? path : `./${path}`;
};

function parseSvgColor(raw) {
  const s = raw.trim().toLowerCase();
  if (s === "white") return [255, 255, 255, 1];
  if (s === "black") return [0, 0, 0, 1];
  if (s === "transparent") return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3})$/u.exec(s);
  if (m) {
    const h = m[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
  }
  m = /^#([0-9a-f]{6})$/u.exec(s);
  if (m) {
    const h = m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  m = /^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/u.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), 1];
  m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/u.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return null;
}

function parseSvgStop(tag) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  let m;
  while ((m = attrRe.exec(tag)) !== null) {
    const key = m[1].toLowerCase();
    attrs[key] = m[2] ?? m[3] ?? "";
  }
  for (const key of Object.keys(attrs)) {
    if (key !== "offset" && key !== "stop-color" && key !== "stop-opacity") return null;
  }
  if (attrs.offset === undefined || attrs["stop-color"] === undefined) return null;
  const offStr = attrs.offset.trim();
  const offset = offStr.endsWith("%") ? parseFloat(offStr) / 100 : parseFloat(offStr);
  if (!Number.isFinite(offset)) return null;
  const rgba = parseSvgColor(attrs["stop-color"]);
  if (!rgba) return null;
  let opacity = rgba[3];
  if (attrs["stop-opacity"] !== undefined) {
    const op = parseFloat(attrs["stop-opacity"]);
    if (!Number.isFinite(op)) return null;
    opacity *= op;
  }
  return { tag, offset, r: rgba[0], g: rgba[1], b: rgba[2], a: opacity * 255 };
}

/**
 * Bit-safe Douglas-Peucker gradient stop simplification (max error <= 1.0/255 in RGBA).
 * Keeps 100% pure vector SVGs visually indistinguishable while eliminating thousands of
 * redundant collinear/duplicate <stop> Blink DOM nodes (e.g. 20 identical white stops in a row).
 */
export function simplifySvgGradientStops(svg) {
  if (!svg.includes("<stop")) return svg;
  return svg.replace(
    /(<(?:linearGradient|radialGradient)\b[^>]*>)([\s\S]*?)(<\/(?:linearGradient|radialGradient)>)/gu,
    (full, open, inner, close) => {
      const trimmed = inner.trim();
      if (!trimmed) return full;
      const stopRe = /<stop\b[^>]*\/>/gu;
      const tags = [];
      let cursor = 0;
      let m;
      while ((m = stopRe.exec(trimmed)) !== null) {
        if (trimmed.slice(cursor, m.index).trim().length > 0) return full;
        tags.push(m[0]);
        cursor = m.index + m[0].length;
      }
      if (trimmed.slice(cursor).trim().length > 0 || tags.length <= 2) return full;
      const stops = [];
      for (const tag of tags) {
        const parsed = parseSvgStop(tag);
        if (!parsed) return full;
        stops.push(parsed);
      }
      const keep = new Uint8Array(stops.length);
      keep[0] = 1;
      keep[stops.length - 1] = 1;
      // Always preserve hard discontinuities (duplicate offsets) exactly.
      for (let i = 1; i < stops.length; i++) {
        if (Math.abs(stops[i].offset - stops[i - 1].offset) < 1e-6) {
          keep[i - 1] = 1;
          keep[i] = 1;
        }
      }
      const TOLERANCE = 1.0; // <= 1 LSB of 8-bit sRGB/alpha channel
      const simplifySpan = (lo, hi) => {
        if (hi <= lo + 1) return;
        const a = stops[lo];
        const b = stops[hi];
        const span = b.offset - a.offset;
        let maxErr = -1;
        let worst = -1;
        for (let i = lo + 1; i < hi; i++) {
          const p = stops[i];
          const t = span > 1e-9 ? (p.offset - a.offset) / span : 0;
          const er = Math.abs(p.r - (a.r + (b.r - a.r) * t));
          const eg = Math.abs(p.g - (a.g + (b.g - a.g) * t));
          const eb = Math.abs(p.b - (a.b + (b.b - a.b) * t));
          const ea = Math.abs(p.a - (a.a + (b.a - a.a) * t));
          const err = Math.max(er, eg, eb, ea);
          if (err > maxErr) {
            maxErr = err;
            worst = i;
          }
        }
        if (maxErr > TOLERANCE && worst > lo) {
          keep[worst] = 1;
          simplifySpan(lo, worst);
          simplifySpan(worst, hi);
        }
      };
      // Simplify between already-pinned hard-step anchors.
      let segStart = 0;
      for (let i = 1; i < stops.length; i++) {
        if (keep[i]) {
          simplifySpan(segStart, i);
          segStart = i;
        }
      }
      let out = "";
      for (let i = 0; i < stops.length; i++) {
        if (keep[i]) out += stops[i].tag;
      }
      return `${open}${out}${close}`;
    },
  );
}

function rewriteFrameworkAssetUrls(source, sourcePath, publicDirectory) {
  if (!source.includes("/assets/")) return source;
  return source.replace(/url\(\s*(["']?)(\/assets\/[^"'()]+)\1\s*\)/gu, (match, quote, rawUrl) => {
    const hashIndex = rawUrl.indexOf("#");
    const withoutHash = hashIndex < 0 ? rawUrl : rawUrl.slice(0, hashIndex);
    const hash = hashIndex < 0 ? "" : rawUrl.slice(hashIndex);
    const queryIndex = withoutHash.indexOf("?");
    const pathname = queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex);
    const query = queryIndex < 0 ? "" : withoutHash.slice(queryIndex + 1);
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      throw new TypeError(`SDK stylesheet ${sourcePath} contains an invalid framework asset URL: ${rawUrl}`);
    }
    const assetPath = resolve(publicDirectory, `.${decoded}`);
    if (assetPath !== publicDirectory && !assetPath.startsWith(`${publicDirectory}${sep}`)) {
      throw new TypeError(`SDK stylesheet ${sourcePath} escapes the framework public directory: ${rawUrl}`);
    }
    if (!existsSync(assetPath)) {
      throw new TypeError(`SDK stylesheet ${sourcePath} references a missing framework asset: ${rawUrl}`);
    }
    let moduleRelative = normalise(relative(dirname(sourcePath), assetPath));
    if (!moduleRelative.startsWith(".")) moduleRelative = `./${moduleRelative}`;
    const delimiter = quote || '"';
    const suffix = `?no-inline${query ? `&${query}` : ""}${hash}`;
    return `url(${delimiter}${moduleRelative}${suffix}${delimiter})`;
  });
}

export function sdkNeutralStyleModuleSource(stylesheetPath, entryPath) {
  const source = readFileSync(stylesheetPath, "utf8");
  const importPattern = /^\s*@import\s+["']([^"']+)["']\s*;\s*$/gmu;
  const imports = [...source.matchAll(importPattern)];
  const residual = source
    .replace(importPattern, "")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .trim();
  if (residual.length > 0) {
    throw new TypeError(`SDK neutral stylesheet ${stylesheetPath} must contain only comments and @import rules.`);
  }
  if (imports.length === 0) throw new TypeError(`SDK neutral stylesheet ${stylesheetPath} contains no imports.`);
  return `${imports.map((match) => {
    const specifierText = match[1];
    if (!specifierText.startsWith(".")) {
      throw new TypeError(`SDK neutral stylesheet ${stylesheetPath} contains a non-relative import: ${specifierText}`);
    }
    const imported = resolve(dirname(stylesheetPath), specifierText);
    if (!existsSync(imported)) throw new TypeError(`SDK neutral stylesheet import does not exist: ${imported}`);
    let moduleRelative = normalise(relative(dirname(entryPath), imported));
    if (!moduleRelative.startsWith(".")) moduleRelative = `./${moduleRelative}`;
    return `import ${JSON.stringify(moduleRelative)};`;
  }).join("\n")}\n`;
}

const cssImportPattern = /(?:^|[;\n])\s*import\s*["'][^"']+\.css["']/u;

/**
 * Chunks Node loads when it imports an SDK entry: every chunk statically
 * reachable from a code entry. Theme entries are the only entries that
 * select styles by import, so they are excluded; dynamic imports are browser
 * load boundaries and are not followed.
 */
export function sdkNodeLoadableChunks(output, themeEntryFiles) {
  const loadable = new Set();
  const pending = Object.values(output)
    .filter((chunk) => chunk.type === "chunk" && chunk.isEntry && !themeEntryFiles.has(chunk.fileName))
    .map((chunk) => chunk.fileName);
  while (pending.length) {
    const fileName = pending.pop();
    const chunk = output[fileName];
    if (loadable.has(fileName) || chunk?.type !== "chunk") continue;
    loadable.add(fileName);
    pending.push(...chunk.imports);
  }
  return loadable;
}

/** Fail the build when Node could reach a stylesheet import from a code entry. */
export function assertSdkNodeLoadableChunksImportNoCss(output, themeEntryFiles) {
  const offenders = [...sdkNodeLoadableChunks(output, themeEntryFiles)]
    .filter((fileName) => cssImportPattern.test(output[fileName].code));
  if (offenders.length) {
    throw new Error(`SDK chunks reachable from Node-loadable entries must not import CSS: ${offenders.sort().join(", ")}.`);
  }
}

/** Preserve per-module CSS ownership after Vite extracts library styles. */
export function sdkPackageStyles({ themeNames, publicStyleEntries = {}, frameworkPublicDirectory = undefined }) {
  let publicDirectory;
  return {
    name: "synware-sdk-package-styles",
    enforce: "pre",
    configResolved(config) {
      const configuredPublicDirectory = frameworkPublicDirectory ?? config.publicDir;
      if (typeof configuredPublicDirectory !== "string" || configuredPublicDirectory.length === 0) {
        throw new TypeError("SynWare SDK packaging requires an explicit framework public directory.");
      }
      publicDirectory = resolve(configuredPublicDirectory);
    },
    transform(source, id) {
      const sourcePath = id.split("?", 1)[0];
      if (!sourcePath.endsWith(".css")) return null;
      let rewritten = rewriteFrameworkAssetUrls(source, sourcePath, publicDirectory);
      // Theme vectors are paint resources, not stylesheet text. Keeping them
      // separate lets browsers fetch only the control states actually painted.
      rewritten = rewritten.replace(/url\(\s*(["'])(data:image\/svg\+xml(?:;charset=utf-8)?,[\s\S]*?)\1\s*\)/gu,
        (_match, _quote, dataUrl) => {
          const svg = simplifySvgGradientStops(decodeURIComponent(dataUrl.slice(dataUrl.indexOf(",") + 1)));
          const reference = this.emitFile({ type: "asset", name: "nse-vector.svg", source: svg });
          // Preserve this boundary through the consuming application's build too.
          return `url("__VITE_ASSET__${reference}__?no-inline")`;
        });
      // Keep relative .svg paint assets out of downstream consumer data-URI inlining too
      // (Vite 8's CSS URL rewriter corrupts internal SVG url(#id) fragments when inlined).
      rewritten = rewritten.replace(/url\(\s*(["']?)(\.[^"')?#]+\.svg)(\?[^"')#]*)?(#[^"')]*)?\1\s*\)/giu,
        (match, quote, pathname, query = "", hash = "") => {
          if (/(?:^|[?&])no-inline(?:=|&|$)/u.test(query)) return match;
          const delimiter = quote || '"';
          const suffix = query ? `${query}&no-inline` : "?no-inline";
          return `url(${delimiter}${pathname}${suffix}${hash}${delimiter})`;
        });
      return rewritten === source ? null : { code: rewritten, map: null };
    },
    generateBundle(_options, output) {
      const cssFor = (fileName, visited = new Set()) => {
        if (visited.has(fileName)) return [];
        visited.add(fileName);
        const chunk = output[fileName];
        if (chunk?.type !== "chunk") return [];
        return [...new Set([
          ...chunk.imports.flatMap((dependency) => cssFor(dependency, visited)),
          ...(chunk.viteMetadata?.importedCss ?? []),
        ])];
      };
      const published = new Set();
      const publishStyles = (fileName, dependencies) => {
        const styles = [...new Set(dependencies)];
        if (styles.length === 0) throw new Error(`SDK stylesheet ${fileName} has no emitted inputs.`);
        if (output[fileName]) throw new Error(`SDK stylesheet collision at ${fileName}.`);
        for (const style of styles) published.add(style);
        this.emitFile({ type: "asset", fileName, source: styles.map((dependency) =>
          `@import ${JSON.stringify(specifier(fileName, dependency))};`).join("\n") + "\n" });
      };
      const prependStyleImports = (chunk, styles) => {
        if (!styles.length) return;
        chunk.code = styles.map(css =>
          `import ${JSON.stringify(specifier(chunk.fileName, css))};`).join("\n") + "\n" + chunk.code;
        if (chunk.map) {
          chunk.map.mappings = ";".repeat(styles.length) + chunk.map.mappings;
          const mapAsset = output[`${chunk.fileName}.map`];
          if (mapAsset?.type === "asset") mapAsset.source = chunk.map.toString();
        }
      };
      const neutral = cssFor("nse/styles.js");
      if (neutral.length === 0) throw new Error("Expected the neutral NSE style entry to own emitted CSS.");
      // Extract inline SVG vectors and large base64 raster textures out of flattened
      // SDK stylesheets (including @import-ed theme CSS that Vite resolves internally)
      // into deduplicated external assets with ?no-inline so browsers only fetch and
      // decode states that are actually painted, and never inflate StyleEngine RAM.
      const emittedDataAssets = new Map();
      const emittedSvgByBody = new Map();
      const emitDeduplicated = (prefix, extension, payload) => {
        const hash = createHash("sha256").update(payload).digest("hex").slice(0, 10);
        const fileName = `assets/${prefix}-${hash}.${extension}`;
        if (!emittedDataAssets.has(fileName) && !output[fileName]) {
          this.emitFile({ type: "asset", fileName, source: payload });
          emittedDataAssets.set(fileName, true);
        }
        return fileName;
      };
      // Deduplicate 3-slice SVGs that share an identical inner body and preserveAspectRatio='none',
      // differing only in root viewBox, using standard #svgView(viewBox(...);preserveAspectRatio(none)).
      const emitSvgWithViewBoxDedup = (rawSvg) => {
        const svg = simplifySvgGradientStops(rawSvg);
        if (svg.length > 2048) {
          const m = /^<svg\b([^>]*)>([\s\S]*)$/u.exec(svg);
          if (m) {
            const header = m[1];
            const body = m[2];
            const vb = /\bviewBox\s*=\s*(?:"([^"]+)"|'([^']+)')/u.exec(header);
            const par = /\bpreserveAspectRatio\s*=\s*(?:"none"|'none')/iu.test(header);
            if (vb && par) {
              const viewBoxRaw = (vb[1] ?? vb[2] ?? "").trim();
              const nums = viewBoxRaw.split(/[\s,]+/u).map(Number);
              if (nums.length === 4 && nums.every(Number.isFinite)) {
                const bodyHash = createHash("sha256").update(body).digest("hex").slice(0, 10);
                let fileName = emittedSvgByBody.get(bodyHash);
                if (!fileName) {
                  fileName = `assets/nse-vector-${bodyHash}.svg`;
                  if (!emittedDataAssets.has(fileName) && !output[fileName]) {
                    this.emitFile({ type: "asset", fileName, source: svg });
                    emittedDataAssets.set(fileName, true);
                  }
                  emittedSvgByBody.set(bodyHash, fileName);
                }
                return { fileName, fragment: `#svgView(viewBox(${nums.join(",")});preserveAspectRatio(none))` };
              }
            }
          }
        }
        return { fileName: emitDeduplicated("nse-vector", "svg", svg), fragment: "" };
      };
      for (const asset of Object.values(output)) {
        if (asset.type !== "asset" || !asset.fileName.endsWith(".css")) continue;
        const text = typeof asset.source === "string" ? asset.source : Buffer.from(asset.source).toString("utf8");
        let rewritten = text.replace(
          /url\(\s*(["'])(data:image\/svg\+xml(?:;charset=utf-8)?(?:;base64)?,[\s\S]*?)\1\s*\)/giu,
          (match, _quote, dataUrl) => {
            const comma = dataUrl.indexOf(",");
            if (comma < 0) return match;
            const header = dataUrl.slice(0, comma).toLowerCase();
            const raw = dataUrl.slice(comma + 1);
            let svg;
            try {
              svg = header.includes(";base64")
                ? Buffer.from(raw, "base64").toString("utf8")
                : decodeURIComponent(raw);
            } catch {
              svg = raw;
            }
            const { fileName, fragment } = emitSvgWithViewBoxDedup(svg);
            return `url(${JSON.stringify(`${specifier(asset.fileName, fileName)}?no-inline${fragment}`)})`;
          },
        );
        rewritten = rewritten.replace(
          /url\(\s*(["']?)data:image\/(webp|png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)\1\s*\)/giu,
          (match, _quote, subtype, base64) => {
            if (base64.length < 2048) return match;
            const bytes = Buffer.from(base64, "base64");
            const ext = subtype.toLowerCase() === "jpeg" ? "jpg" : subtype.toLowerCase();
            const fileName = emitDeduplicated("nse-texture", ext, bytes);
            return `url(${JSON.stringify(`${specifier(asset.fileName, fileName)}?no-inline`)})`;
          },
        );
        // Preserve ?no-inline on emitted relative SVG assets inside packaged CSS
        // so consuming Vite 8 builds do not inline SVGs and break internal url(#id) fragments.
        rewritten = rewritten.replace(
          /url\(\s*(["']?)(\.[^"')?#]+\.svg)(\?[^"')#]*)?(#[^"')]*)?\1\s*\)/giu,
          (match, quote, pathname, query = "", hash = "") => {
            if (/(?:^|[?&])no-inline(?:=|&|$)/u.test(query)) return match;
            const delimiter = quote || '"';
            const suffix = query ? `${query}&no-inline` : "?no-inline";
            return `url(${delimiter}${pathname}${suffix}${hash}${delimiter})`;
          },
        );
        if (rewritten !== text) asset.source = rewritten;
      }
      publishStyles("nse/styles.css", neutral);
      delete output["nse/styles.js"];
      for (const [fileName, entryName] of Object.entries(publicStyleEntries)) {
        publishStyles(fileName, cssFor(`${entryName}.js`));
      }
      const themeEntryFiles = new Set(themeNames.map((name) => `${name}.js`));
      for (const name of themeNames) {
        const entryFile = `${name}.js`;
        const styles = cssFor(entryFile);
        publishStyles(`${name}/styles.css`, styles);
        const chunk = output[entryFile];
        if (chunk?.type !== "chunk") throw new Error(`SDK theme entry ${entryFile} was not emitted.`);
        // Importing a theme selects its styles, including those of shared chunks.
        prependStyleImports(chunk, styles);
      }
      // Vite library builds extract CSS without retaining its JS import.
      // Node loads code entries and their static graph, so that CSS reaches
      // browsers only through the published stylesheets. Chunks behind a
      // dynamic import (the Webspring shell App) load only in browsers and keep
      // owning their CSS, so it is fetched when the shell is mounted.
      const nodeLoadable = sdkNodeLoadableChunks(output, themeEntryFiles);
      for (const chunk of Object.values(output)) {
        if (chunk.type !== "chunk" || themeEntryFiles.has(chunk.fileName)) continue;
        const styles = [...(chunk.viteMetadata?.importedCss ?? [])];
        if (!nodeLoadable.has(chunk.fileName)) {
          prependStyleImports(chunk, styles);
          continue;
        }
        const unpublished = styles.filter((style) => !published.has(style));
        if (unpublished.length) {
          throw new Error(`SDK chunk ${chunk.fileName} is Node-loadable but its CSS is in no published stylesheet: ${unpublished.join(", ")}.`);
        }
      }
      assertSdkNodeLoadableChunksImportNoCss(output, themeEntryFiles);
    },
  };
}
