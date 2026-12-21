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

import { synWareSdkEntries, synWarePackageName } from "./scripts/synware/sdk-entries.mjs";
import { standardDecoratorsPlugin } from "./scripts/synware/decorators.mjs";
import { hookMirrorJSX } from "./scripts/synware/hook-mirror-jsx.mjs";
import { configDefaults, defineConfig } from "vitest/config";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";

/** Tests that install the packed SDK into a consumer; they need `npm run sdk:build` first and run in `npm run test:packaging`. */
export const packagingTests = [
  "tests/runtime/**/*-packed.test.ts",
  "tests/runtime/**/*-packed-consumer.test.ts",
  "tests/runtime/fx/packed-*.test.ts",
  "tests/runtime/fx/app-attribution-dev.test.ts",
  "tests/runtime/fx/dispatch-sendable-e2e.test.ts",
  "tests/runtime/fx/installed-browser-consumer.test.ts",
  "tests/runtime/fx/package-boundary.test.ts",
  "tests/runtime/fx/package-resources.test.ts",
  "tests/runtime/synapp-sdk-package.test.ts",
  "tests/runtime/synware-public-api-boundary-guard.test.ts",
];

/** Vitest suites that launch real Playwright browsers (Chromium/WebKit) or Vite servers; run via `npm run test:browser-unit`. */
export const browserUnitTests = [
  "tests/nse/**/*.browser.test.ts",
  "tests/runtime/**/*-browser.test.ts",
  "tests/runtime/document-output-print.test.ts",
  "tests/runtime/developer-mcp-{act,android,ios,observe,rules,scenarios,sessions,trace}.test.ts",
  "tests/runtime/fx/dispatch-pool-worker.test.ts",
];

/** Wall-clock performance benchmarks; run via `npm run test:perf` so shared-CPU load does not gate unit tests. */
export const perfTests = [
  "tests/performance/**/*.test.{ts,tsx}",
  "tests/runtime/selector-performance.test.ts",
];

/** Repo-wide static source/AST/boundary audits; run via `npm run test:static` so unit loops stay fast. */
export const staticAuditTests = [
  "tests/runtime/**/*boundar*.test.ts",
  "tests/runtime/**/*-counterparts.test.ts",
  "tests/runtime/**/*-guard.test.ts",
  "tests/runtime/**/*-hygiene.test.ts",
  "tests/runtime/**/*public-types.test.ts",
  "tests/runtime/error-catalogue.test.ts",
  "tests/runtime/framework-theme-neutrality.test.ts",
  "tests/runtime/heritage-inspector-source.test.ts",
  "tests/runtime/idiom-errors.test.ts",
  "tests/runtime/theme-bundles.test.ts",
  "tests/runtime/atmo-theme-bundle.test.ts",
  "tests/runtime/transient-window-surface-naming.test.ts",
];

/** Back-compat export alias for staticAuditTests. */
export const heavyTests = staticAuditTests;

const unitTests = [
  "tests/nse/**/*.test.{ts,tsx}",
  "tests/integration/**/*.test.{ts,tsx}",
  "tests/runtime/**/*.test.{ts,tsx}",
  "src/FX/DispatchFX/__tests__/**/*.test.ts",
  "tests/decoupling/**/*.test.{ts,tsx}",
];

const shared = {
  // Standard decorators (`@action`, `@observable accessor`) are lowered via TypeScript before OXC/Node;
  // tests also render through the same mirroring JSX runtime the SynWare plugin gives a project.
  plugins: [standardDecoratorsPlugin(), hookMirrorJSX()],
  resolve: {
    alias: [
      ...Object.entries(synWareSdkEntries).map(([entry, source]) => ({ find: new RegExp("^" + synWarePackageName + (entry === "index" ? "" : "/" + entry) + "$"), replacement: resolve(import.meta.dirname, source) })),
      { find: "@syndromatic/syncloudos/nse/styles.css", replacement: resolve(import.meta.dirname, "src/NSE/public/styles.css") },
    ],
  },
  define: {
    "import.meta.env.DEV": "true"
  },
};
const sharedTest = { clearMocks: true, environment: "node" as const, setupFiles: ["tests/setup/runtimeEnvironment.ts"] };

// Measured on 32 cores: a quarter for the heavy project keeps its deadlines, and three quarters for the rest is past the knee.
export const heavyWorkers = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 4)));
export const unitWorkers = Math.max(2, Math.floor(availableParallelism() * 0.75));

export const packagingWorkers = process.env.CI ? 2 : Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

export function syncloudosTestConfig(suite: "unit" | "packaging" | "browser" | "perf" | "static") {
  if (suite === "packaging") return defineConfig({ ...shared, test: { ...sharedTest, include: packagingTests, maxWorkers: packagingWorkers } });
  if (suite === "browser") return defineConfig({ ...shared, test: { ...sharedTest, include: browserUnitTests, exclude: [...configDefaults.exclude, ...packagingTests], maxWorkers: heavyWorkers, testTimeout: 60_000 } });
  if (suite === "perf") return defineConfig({ ...shared, test: { ...sharedTest, include: perfTests, exclude: [...configDefaults.exclude, ...packagingTests], maxWorkers: heavyWorkers, testTimeout: 30_000 } });
  if (suite === "static") return defineConfig({ ...shared, test: { ...sharedTest, include: staticAuditTests, exclude: [...configDefaults.exclude, ...packagingTests], maxWorkers: heavyWorkers, testTimeout: 90_000 } });
  // Default `npm test` runs pure behavioral unit/jsdom tests with zero browser launches, zero perf timers, and zero repo-wide AST scanners.
  const excludedFromDefault = [...configDefaults.exclude, ...packagingTests, ...browserUnitTests, ...perfTests, ...staticAuditTests];
  return defineConfig({
    ...shared,
    test: {
      ...sharedTest,
      include: unitTests,
      exclude: excludedFromDefault,
      maxWorkers: unitWorkers,
      testTimeout: 30_000,
    },
  });
}

export default syncloudosTestConfig("unit");
