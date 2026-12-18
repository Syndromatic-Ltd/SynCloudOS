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

import ts from "typescript";

/**
 * Standard (TC39 Stage 3) decorators in the Vite 8 toolchain.
 *
 * TypeScript compiles `@action`, `@observes`, and `@observable accessor`
 * natively without `experimentalDecorators`. Vite 8's OXC transformer does not
 * yet lower TC39 Stage 3 decorators or `accessor` fields, so SynCloudOS lowers
 * decorated modules cleanly in a pre-transform pass using TypeScript's
 * compiler API before OXC / `@vitejs/plugin-react` / Vitest see them.
 */

const scriptFilePattern = /\.(?:[cm]?[jt]sx?)$/u;
const decoratorSyntaxHint = /@[A-Za-z_$]|\baccessor\s+[A-Za-z_$#[]/u;

/** Legacy esbuild options kept for compatibility with external Vite 7 configs. */
export const decoratorEsbuildOptions = { supported: { decorators: false } };

const parserPlugins = Object.freeze(["decorators", "decoratorAutoAccessors"]);

/**
 * Adds the Babel parser plugins that read decorators and `accessor` fields.
 * Has the shape of `@vitejs/plugin-react`'s `api.reactBabel` hook for
 * Babel-based React plugins.
 */
export function addDecoratorParserPlugins(babelOptions) {
  babelOptions.parserOpts ??= {};
  babelOptions.parserOpts.plugins ??= [];
  const plugins = babelOptions.parserOpts.plugins;
  for (const name of parserPlugins) {
    const present = plugins.some((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === name);
    if (!present) plugins.push(name);
  }
}

function hasStandardDecoratorsOrAccessors(code, filePath) {
  if (!decoratorSyntaxHint.test(code)) return false;
  const isJsx = /\.[jt]sx$/u.test(filePath);
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    false,
    isJsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0) {
      found = true;
      return;
    }
    if (ts.isPropertyDeclaration(node) && ts.canHaveModifiers(node)) {
      const mods = ts.getModifiers(node);
      if (mods?.some(mod => mod.kind === ts.SyntaxKind.AccessorKeyword)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * Lower TC39 Stage 3 decorators and auto-accessor fields using TypeScript's
 * compiler API while preserving JSX for downstream React/Fast Refresh plugins.
 * Returns null if the module contains no decorators or `accessor` fields.
 */
export function lowerStandardDecorators(code, filePath, options = {}) {
  const cleanPath = filePath.split("?")[0];
  if (!scriptFilePattern.test(cleanPath)) return null;
  if (!options.force && !hasStandardDecoratorsOrAccessors(code, cleanPath)) return null;
  const isJsx = /\.[cm]?[jt]sx$/u.test(cleanPath);
  const result = ts.transpileModule(code, {
    fileName: cleanPath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: isJsx ? ts.JsxEmit.Preserve : ts.JsxEmit.None,
      experimentalDecorators: false,
      useDefineForClassFields: true,
      sourceMap: true,
      inlineSources: true,
    },
  });
  const stripped = result.outputText.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*$/u, "");
  const map = result.sourceMapText ? JSON.parse(result.sourceMapText) : null;
  if (map) map.sources = [cleanPath];
  return { code: stripped, map };
}

/** Standalone Vite / Vitest pre-plugin that lowers TC39 Stage 3 decorators. */
export function standardDecoratorsPlugin() {
  return {
    name: "syncloudos:standard-decorators",
    enforce: "pre",
    transform(code, id) {
      const cleanId = id.split("?")[0];
      if (cleanId.startsWith("\0") || cleanId.includes("/node_modules/") || cleanId.includes("\\node_modules\\")) {
        return null;
      }
      return lowerStandardDecorators(code, cleanId);
    },
  };
}

/** The Vite plugin hooks that make standard decorators work in Vite 8 and Vitest. */
export function createDecoratorHooks() {
  return {
    config() {
      return {};
    },
    api: { reactBabel: addDecoratorParserPlugins },
    transform(code, id) {
      const cleanId = id.split("?")[0];
      if (cleanId.startsWith("\0") || cleanId.includes("/node_modules/") || cleanId.includes("\\node_modules\\")) {
        return null;
      }
      return lowerStandardDecorators(code, cleanId);
    },
  };
}
