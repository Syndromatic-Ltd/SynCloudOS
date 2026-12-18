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

import type { Plugin } from "vite";

/** Legacy esbuild options kept for compatibility. */
export const decoratorEsbuildOptions: { supported: { decorators: boolean } };

/** Adds the Babel parser plugins that read decorators and `accessor` fields. */
export function addDecoratorParserPlugins(babelOptions: { parserOpts?: { plugins?: unknown[] } }): void;

/** Lower TC39 Stage 3 decorators and auto-accessor fields using TypeScript. */
export function lowerStandardDecorators(
  code: string,
  filePath: string,
  options?: { force?: boolean },
): { code: string; map: Record<string, unknown> | null } | null;

/** Standalone Vite / Vitest pre-plugin that lowers TC39 Stage 3 decorators. */
export function standardDecoratorsPlugin(): Plugin;

/** The Vite plugin hooks that make decorators work in Vite 8 and Vitest. */
export function createDecoratorHooks(): {
  config(): Record<string, never>;
  api: { reactBabel(babelOptions: { parserOpts?: { plugins?: unknown[] } }): void };
  transform(code: string, id: string): { code: string; map: Record<string, unknown> | null } | null;
};
