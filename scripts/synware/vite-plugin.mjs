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
 * This program is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import { discoverThemeBundles } from "./theme-bundles.mjs";
import { builtInThemeCSS } from "./built-in-theme-css.mjs";
import { optimiseBundleStylesheets, selectorPerformance } from "./selector-performance.mjs";
import { resolveHookMirrorJSX } from "./hook-mirror-jsx.mjs";
import { referencedThemeIdentifiers, themeModuleSource, themeStylesheet } from "./theme-loading.mjs";
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  readFileSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { loadConfigFromFile, parseAst } from "vite";
import { composeSourceMaps, convertDispatchClosures, findNonWorkerSafeGlobals } from "./dispatch/closureConversion.mjs";
import { captureFontDeclaration, fontDeclarationCSS } from "../../src/NSE/Typography/fontDeclaration.mjs";
import { installedApplicationBuild } from "./pwa-plugin.mjs";
import { bundlePaths } from "./bundle-paths.mjs";
import { createApplicationToolchain } from "./application-toolchain.mjs";
import { createScosAppModuleSource } from "../../src/SynCloudOS/AppSDK/scos/appModuleSource.mjs";
import { createFXAppModuleSource, isFXFamily } from "../../src/SynCloudOS/AppSDK/fx/fxAppModuleSource.mjs";
import { assertExpectedDefaultExport, parseManifest } from "./manifest-source.mjs";
import validateManifest from "../../src/SynCloudOS/AppSDK/manifest/synappManifestValidator.generated.mjs";
import { normalizeBundleIdentifier } from "../../src/SynCloudOS/Identity/bundleIdentifier.mjs";
import {
  assertUniqueBundleIdentifiers,
  deriveSynWareManifest,
  integrationIdFromFileName,
  isIntegrationFileName,
  isPreferencePaneFolderName,
  isWidgetFolderName,
  parseApplicationSelection,
} from "./project-derivation.mjs";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  posix,
} from "node:path";

const themesModuleId = "virtual:syncloudos/themes";
const resolvedThemesModuleId = "\0" + themesModuleId;
const themeStylePrefix = "virtual:syncloudos/theme-style/";
const projectModuleId = "virtual:syncloudos/project";
const appModulePrefix = "virtual:syncloudos/app/";
const fxRuntimeModuleId = "virtual:syncloudos/fx-runtime";
const fxRuntimePath = fileURLToPath(new URL("../../src/SynCloudOS/AppSDK/fx/runtime.ts", import.meta.url));
const dispatchSendableModuleId = "virtual:syncloudos/dispatch-sendable";
const resolvedDispatchSendableModuleId = `\0${dispatchSendableModuleId}`;
const dispatchWorkerSuffix = "/dispatch-worker";
const dispatchWorkerPlaceholderPrefix = "__SYNCLOUDOS_DFX_WORKER_CHUNK__";
const dispatchWorkerPlaceholderSuffix = "__";
const resolvedProjectModuleId = `\0${projectModuleId}`;
const browserModuleId = "virtual:syncloudos/browser";
const resolvedBrowserModuleId = `\0${browserModuleId}`;
const typographyModuleId = "virtual:syncloudos/typography";
const resolvedTypographyModuleId = `\0${typographyModuleId}`;
const defaultAppsDirectory = "src/SynWare";
const defaultPreferencesDirectory = "src/Preferences";
const defaultWidgetsDirectory = "src/Widgets";
const defaultIntegrationsDirectory = "src/Integrations";
const defaultWebspringEntry = "src/Webspring/Contents/index.tsx";
const emptyShellResources = Object.freeze({ files: Object.freeze([]), resourceUrls: Object.freeze([]), localeResources: Object.freeze([]), fontResourceUrls: Object.freeze([]) });
// The identity a project without Webspring files mounts under, as browserRuntime.tsx does.
const neutralWebspringInfo = '{ bundleIdentifier: "org.syncloudos.webspring", displayName: "SynCloudOS", version: "1.0.0", branding: { name: { key: "site.name", fallback: "SynCloudOS" } } }';
import { selectProjectBundles } from "./project-derivation.mjs";
const derivationModulePath = fileURLToPath(new URL("./project-derivation.mjs", import.meta.url));
const fontExtensions = new Set([".otf", ".ttf", ".woff", ".woff2"]);
const ignoredResourceExtensions = new Set([".md", ".txt", ".mts", ".cts", ".gitattributes", ".ds_store"]);
const sourceExtensions = new Set([
  ".cjs",
  ".css",
  ".js",
  ".jsx",
  ".mjs",
  ".ts",
  ".tsx",
]);
const packedAssetMime = Object.freeze({
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
});

function slash(value) {
  return value.replaceAll("\\", "/");
}

function caseKey(value) {
  return slash(value).toLowerCase();
}

function displayPath(value) {
  return slash(resolve(value));
}

function isPathInside(root, candidate) {
  const relativePath = relative(resolve(root), resolve(candidate));
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function assertNoSymlink(path, label) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    throw new Error(`SynCloudOS could not inspect ${label} at ${displayPath(path)}.`, { cause: error });
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`SynCloudOS Vite discovery rejects symbolic links in ${label}: ${displayPath(path)}.`);
  }
  return stat;
}

function assertDirectory(path, label) {
  const stat = assertNoSymlink(path, label);
  if (!stat.isDirectory()) throw new Error(`SynCloudOS expected ${label} to be a directory: ${displayPath(path)}.`);
  return realpathSync(path);
}

function assertFile(path, label, containingRoot) {
  const stat = assertNoSymlink(path, label);
  if (!stat.isFile()) throw new Error(`SynCloudOS expected ${label} to be a file: ${displayPath(path)}.`);
  const rootReal = realpathSync(containingRoot);
  const fileReal = realpathSync(path);
  if (!isPathInside(rootReal, fileReal)) {
    throw new Error(`SynCloudOS rejected a path escape from ${displayPath(containingRoot)}: ${displayPath(path)}.`);
  }
  return fileReal;
}

function readEntries(directory, label) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name, "en"));
  } catch (error) {
    throw new Error(`SynCloudOS could not enumerate ${label} at ${displayPath(directory)}.`, { cause: error });
  }
}

function assertUniqueCaseInsensitive(values, label) {
  const seen = new Map();
  for (const value of values) {
    const key = caseKey(value);
    const previous = seen.get(key);
    if (previous !== undefined) {
      throw new Error(`SynCloudOS found a case collision in ${label}: ${previous} and ${value}.`);
    }
    seen.set(key, value);
  }
}

/** Every folder kind fails the build when its entry has no default export. */
function assertDefaultExport(path, label, expected) {
  try { assertExpectedDefaultExport(path, expected.match(/^(define\w+)\(/u)?.[1] ?? null, expected); }
  catch (cause) { throw new TypeError(`SynCloudOS expected ${label} to default-export ${expected}: ${cause.message}`, { cause }); }
}

function collectFiles(directory, label) {
  if (!existsSync(directory)) return [];
  assertDirectory(directory, label);
  const files = [];

  const visit = (currentDirectory) => {
    const entries = readEntries(currentDirectory, label);
    assertUniqueCaseInsensitive(entries.map((entry) => entry.name), label);
    for (const entry of entries) {
      const path = resolve(currentDirectory, entry.name);
      const stat = assertNoSymlink(path, `${label} entry`);
      if (stat.isDirectory()) {
        visit(path);
      } else if (stat.isFile()) {
        files.push(path);
      } else {
        throw new Error(`SynCloudOS expected ${label} to contain only files and directories: ${displayPath(path)}.`);
      }
    }
  };

  visit(directory);
  return files.sort((left, right) => {
    const leftRelative = slash(relative(directory, left));
    const rightRelative = slash(relative(directory, right));
    return leftRelative.localeCompare(rightRelative, "en");
  });
}

function relativeResourcePath(resourcesDirectory, file, label) {
  const value = slash(relative(resourcesDirectory, file));
  const segments = value.split("/");
  if (!value || value.startsWith("../") || value === ".." || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`SynCloudOS rejected a resource path escape in ${label}: ${displayPath(file)}.`);
  }
  return value;
}

function addResourceEntry(entries, key, file, label) {
  const collisionKey = caseKey(key);
  const previous = entries.seen.get(collisionKey);
  if (previous !== undefined) {
    throw new Error(`SynCloudOS found a duplicate or case-colliding resource key in ${label}: ${previous} and ${key}.`);
  }
  entries.seen.set(collisionKey, key);
  entries.values.push({ key, file });
}

function scanResources(resourcesDirectory, label) {
  const resourceUrls = { values: [], seen: new Map() };
  const localeResources = { values: [], seen: new Map() };
  const fontResourceUrls = { values: [], seen: new Map() };
  const files = collectFiles(resourcesDirectory, label);
  const pathKeys = new Map();

  for (const file of files) {
    const relativePath = relativeResourcePath(resourcesDirectory, file, label);
    const pathCollisionKey = caseKey(relativePath);
    const previousPath = pathKeys.get(pathCollisionKey);
    if (previousPath !== undefined) {
      throw new Error(`SynCloudOS found a duplicate or case-colliding resource path in ${label}: ${previousPath} and ${relativePath}.`);
    }
    pathKeys.set(pathCollisionKey, relativePath);

    const segments = relativePath.split("/");
    const extension = extname(relativePath).toLowerCase();
    const isLocalisedString = segments.length >= 3
      && /^(?:localised|localized)$/iu.test(segments[0])
      && /\.locale$/iu.test(segments[1])
      && extension === ".strings";
    const baseName = segments[segments.length - 1].toLowerCase();
    if (isLocalisedString) {
      addResourceEntry(localeResources, segments.slice(1).join("/"), file, `${label} locale resources`);
    } else if (fontExtensions.has(extension)) {
      addResourceEntry(fontResourceUrls, `./Resources/${relativePath}`, file, `${label} font resources`);
    } else if (!sourceExtensions.has(extension) && !ignoredResourceExtensions.has(extension) && !ignoredResourceExtensions.has(baseName)) {
      addResourceEntry(resourceUrls, `./Resources/${relativePath}`, file, `${label} resources`);
    }
  }

  return Object.freeze({
    resourceUrls: Object.freeze(resourceUrls.values),
    localeResources: Object.freeze(localeResources.values),
    fontResourceUrls: Object.freeze(fontResourceUrls.values),
    files: Object.freeze(files),
  });
}

function toViteFileImport(path) {
  const normalized = slash(resolve(path));
  return `/@fs/${normalized}`;
}

function quote(value) {
  return JSON.stringify(value);
}

function renderMap(entries, variableNames) {
  if (entries.length === 0) return "Object.freeze({})";
  return `Object.freeze({\n${entries.map(({ key }, index) => `    ${quote(key)}: ${variableNames[index]},`).join("\n")}\n  })`;
}

/** Locale files group by their `.locale` folder: `{ "Base.locale": { "Localisable.strings": source } }`, the shape LocaleServices registers. */
function renderLocaleResourceMap(entries, variableNames) {
  if (entries.length === 0) return "Object.freeze({})";
  const folders = new Map();
  entries.forEach(({ key }, index) => {
    const separator = key.indexOf("/");
    const folderName = separator === -1 ? key : key.slice(0, separator);
    const fileName = separator === -1 ? "" : key.slice(separator + 1);
    const files = folders.get(folderName) ?? [];
    files.push(`      ${quote(fileName)}: ${variableNames[index]},`);
    folders.set(folderName, files);
  });
  const rendered = [...folders].map(([folderName, files]) => `    ${quote(folderName)}: Object.freeze({\n${files.join("\n")}\n    }),`);
  return `Object.freeze({\n${rendered.join("\n")}\n  })`;
}

/** Lazy per-locale loader so non-Base `.locale/*.strings` files stay out of the main entry chunk until requested. */
function renderLocaleResourceLoader(entries) {
  if (entries.length === 0) return "undefined";
  const folders = new Map();
  for (const { key, file } of entries) {
    const separator = key.indexOf("/");
    const folderName = separator === -1 ? key : key.slice(0, separator);
    const fileName = separator === -1 ? "" : key.slice(separator + 1);
    const files = folders.get(folderName) ?? [];
    files.push(`        [${quote(fileName)}, () => import(${quote(`${toViteFileImport(file)}?raw`)})],`);
    folders.set(folderName, files);
  }
  const folderEntries = [...folders].map(([folderName, files]) => `      ${quote(folderName)}: [\n${files.join("\n")}\n      ],`);
  return `async (activeLocale) => {
      const requested = String(activeLocale || "").toLowerCase();
      const language = requested.split(/[-_]/)[0];
      const byFolder = {\n${folderEntries.join("\n")}\n      };
      const matched = {};
      const jobs = [];
      for (const [folderName, files] of Object.entries(byFolder)) {
        const tag = folderName.slice(0, -".locale".length).toLowerCase();
        const tagLang = tag.split(/[-_]/)[0];
        if (tag === requested || (language && (tag === language || tagLang === language))) {
          const loaded = {};
          matched[folderName] = loaded;
          for (const [fileName, load] of files) {
            jobs.push(load().then((mod) => { loaded[fileName] = mod.default; }));
          }
        }
      }
      if (jobs.length === 0) return {};
      await Promise.all(jobs);
      return matched;
    }`;
}

function isBaseLocaleEntry(entry) {
  return /^base\.locale\//iu.test(entry.key);
}

function renderSourceList(entries) {
  return `Object.freeze([${entries.map((entry) => quote(entry)).join(", ")}])`;
}

function generateProjectModule(discovery, { isBuild = false, development = true } = {}) {
  const imports = [];
  const body = [];
  const bundleExpressions = [];
  let importIndex = 0;

  const addUrlImports = (entries, query, prefix) => entries.map((entry) => {
    const variableName = `${prefix}${importIndex++}`;
    imports.push(`import ${variableName} from ${quote(`${toViteFileImport(entry.file)}?${query}`)};`);
    return variableName;
  });
  const addModuleImport = (path, prefix) => {
    const variableName = `${prefix}${importIndex++}`;
    imports.push(`import * as ${variableName} from ${quote(toViteFileImport(path))};`);
    return variableName;
  };

  imports.push(`import { selectProjectBundles, selectProjectIntegrations } from ${quote(toViteFileImport(derivationModulePath))};`);
  imports.push('import { WSApplication, capturePreferencePaneClass, captureWSWidgetClass, createIntegrationContribution, createWebspring, integrationOwners, isWSApplicationClass, withDiscoveredWebspringItems } from "@syndromatic/syncloudos/webspring";');

  // During production builds, filter bundles at build time so excluded apps (and their multi-MB assets)
  // never enter Rollup's module graph or dist/assets/.
  const emittedBundles = isBuild
    ? selectProjectBundles(discovery.bundles, { applications: discovery.applications, development })
    : discovery.bundles;

  emittedBundles.forEach((bundle) => {
    const resourceVariables = addUrlImports(bundle.resources.resourceUrls, "url", "resource");
    const baseLocaleEntries = bundle.resources.localeResources.filter(isBaseLocaleEntry);
    const lazyLocaleEntries = bundle.resources.localeResources.filter((entry) => !isBaseLocaleEntry(entry));
    const localeVariables = addUrlImports(baseLocaleEntries, "raw", "locale");
    const fontVariables = addUrlImports(bundle.resources.fontResourceUrls, "url", "font");
    const resourceUrls = renderMap(bundle.resources.resourceUrls, resourceVariables);
    const loaderLine = lazyLocaleEntries.length > 0
      ? `\n    localeResourceLoader: ${renderLocaleResourceLoader(lazyLocaleEntries)},`
      : "";
    bundleExpressions.push(`  Object.freeze({
    manifest: Object.freeze(${quote(bundle.manifest)}),
    modulePath: ${quote(bundle.modulePath)},
    loadModule: () => import(${quote(toViteFileImport(bundle.entryPath))}),
    resourceUrls: ${resourceUrls},
    localeResources: ${renderLocaleResourceMap(baseLocaleEntries, localeVariables)},${loaderLine}
    fontResourceUrls: ${renderMap(bundle.resources.fontResourceUrls, fontVariables)},
  })`);
  });

  const preferenceSources = discovery.preferences.map((pane) => {
    const variableName = addModuleImport(pane.entryPath, "preference");
    return `  { path: ${quote(pane.sourcePath)}, definition: ${variableName}.default }`;
  });
  const widgetSources = discovery.widgets.map((widget) => {
    const variableName = addModuleImport(widget.entryPath, "widget");
    return `  { path: ${quote(widget.sourcePath)}, definition: ${variableName}.default }`;
  });
  const integrationSources = discovery.integrations.map((integration) => {
    const variableName = addModuleImport(integration.entryPath, "integration");
    return `  { path: ${quote(integration.sourcePath)}, id: ${quote(integration.id)}, definition: ${variableName}.default, owners: integrationOwners(${variableName}.default, ${quote(integration.sourcePath)}) }`;
  });

  let shellExpression = "null";
  let shellResourcesExpression = "Object.freeze({ resourceUrls: Object.freeze({}), localeResources: Object.freeze({}), fontResourceUrls: Object.freeze({}) })";
  if (discovery.shell && discovery.shell.infoPath === null) {
    shellExpression = `createWebspring({ info: ${neutralWebspringInfo} })`;
  } else if (discovery.shell) {
    imports.push(`import * as shellInfo from ${quote(toViteFileImport(discovery.shell.infoPath))};`);
    let application = "WSApplication";
    if (discovery.shell.entryPath !== null) {
      imports.push(`import * as shellModule from ${quote(toViteFileImport(discovery.shell.entryPath))};`);
      body.push(`if (!isWSApplicationClass(shellModule.default)) throw new TypeError(${quote(`${discovery.shell.sourcePath} must default-export a WSApplication subclass.`)});`);
      application = "shellModule.default";
    }
    const resourceVariables = addUrlImports(discovery.shell.resources.resourceUrls, "url", "shellResource");
    const localeVariables = addUrlImports(discovery.shell.resources.localeResources, "raw", "shellLocale");
    const fontVariables = addUrlImports(discovery.shell.resources.fontResourceUrls, "url", "shellFont");
    shellExpression = `createWebspring({ info: shellInfo.default, application: ${application} })`;
    shellResourcesExpression = `Object.freeze({\n  resourceUrls: ${renderMap(discovery.shell.resources.resourceUrls, resourceVariables)},\n  localeResources: ${renderLocaleResourceMap(discovery.shell.resources.localeResources, localeVariables)},\n  fontResourceUrls: ${renderMap(discovery.shell.resources.fontResourceUrls, fontVariables)},\n})`;
  }

  body.push(`export const shellResources = ${shellResourcesExpression};`);
  body.push(`const definedPreferences = [\n${preferenceSources.join(",\n")}\n];`);
  body.push(`export const preferences = Object.freeze(definedPreferences.map(({ path, definition }) => {
  try { return capturePreferencePaneClass(definition); }
  catch (error) { throw new TypeError(\`\${path} must default-export an NSEPreferencePane subclass: \${error instanceof Error ? error.message : String(error)}\`); }
}).sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)));`);
  body.push(`const definedWidgets = [\n${widgetSources.join(",\n")}\n];`);
  body.push(`export const widgets = Object.freeze(definedWidgets.map(({ path, definition }) => {
  try { return captureWSWidgetClass(definition); }
  catch (error) { throw new TypeError(\`\${path} must default-export a WSWidget subclass: \${error instanceof Error ? error.message : String(error)}\`); }
}).sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)));`);
  body.push(`const shellDefinition = ${shellExpression};`);
  body.push("export const webspring = shellDefinition === null ? null : withDiscoveredWebspringItems(shellDefinition, { preferences, widgets });");
  body.push(`const allBundles = Object.freeze([\n${bundleExpressions.join(",\n")}\n]);`);
  if (isBuild) {
    body.push("export const bundles = allBundles;");
  } else {
    body.push("const applications = " + (discovery.applications === null ? "null" : renderSourceList(discovery.applications)) + ";");
    body.push("export const bundles = selectProjectBundles(allBundles, { applications, development: import.meta.env.DEV });");
  }
  body.push(`const definedIntegrations = [\n${integrationSources.join(",\n")}\n];`);
  body.push("export const contributions = Object.freeze(selectProjectIntegrations(definedIntegrations, bundles.map(bundle => bundle.manifest.bundleIdentifier)).map(({ id, path, definition }) => createIntegrationContribution(definition, { id, source: path }, bundles)));");

  return `${imports.join("\n")}\n\n${body.join("\n")}\n`;
}

function normaliseOptions(options) {
  if (options === undefined) return Object.freeze({});
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("synCloudOS options must be an object when provided.");
  }
  for (const key of ["appsDirectory", "preferencesDirectory", "widgetsDirectory", "integrationsDirectory", "webspringEntry", "themesDirectory"]) {
    const value = options[key];
    if (value === undefined) continue;
    if ((key === "webspringEntry" || key === "themesDirectory") && value === false) continue;
    if (typeof value !== "string") throw new TypeError(`synCloudOS options.${key} must be a string when provided.`);
    if (value.length === 0) throw new TypeError(`synCloudOS options.${key} must not be empty.`);
  }
  if (options.typography !== undefined && (typeof options.typography !== "string" || !options.typography)) throw new TypeError("synCloudOS options.typography must name a declaration module.");
  const applications = parseApplicationSelection(options.applications, "options.applications");
  return Object.freeze({
    appsDirectory: options.appsDirectory,
    preferencesDirectory: options.preferencesDirectory,
    widgetsDirectory: options.widgetsDirectory,
    integrationsDirectory: options.integrationsDirectory,
    webspringEntry: options.webspringEntry,
    typography: options.typography,
    themesDirectory: options.themesDirectory,
    applications,
  });
}


/** Direct child folders of one kind: `Billing.prefPane`, `Latest.widget`. */
function kindFolders(directory, matches, label, entryName, expected, options) {
  if (directory === null) return [];
  if (!existsSync(directory)) return [];
  assertDirectory(directory, label);
  const folders = [];
  for (const entry of readEntries(directory, label)) {
    if (!matches(entry.name)) continue;
    const path = resolve(directory, entry.name);
    const stat = assertNoSymlink(path, `${label} entry`);
    if (!stat.isDirectory()) throw new Error(`SynCloudOS expected ${label} entries to be directories: ${displayPath(path)}.`);
    const entryPath = resolve(path, entryName);
    assertFile(entryPath, `${entry.name} entry`, path);
    assertDefaultExport(entryPath, `${label}/${entry.name}/${entryName}`, expected);
    folders.push(Object.freeze({
      name: entry.name,
      entryPath,
      sourcePath: slash(relative(options.root, entryPath)),
    }));
  }
  return folders;
}

function discover(root, options, buildOptions = {}) {
  const appsDirectory = resolve(root, options.appsDirectory ?? defaultAppsDirectory);
  if (existsSync(appsDirectory)) assertDirectory(appsDirectory, "the SynWare apps directory");
  const bundles = bundlePaths(root, options.appsDirectory ?? defaultAppsDirectory).map((appRoot) => {
    const name = posix.basename(slash(appRoot));
    assertDirectory(appRoot, `the ${name} app bundle`);
    const contentsDirectory = resolve(appRoot, "Contents");
    assertDirectory(contentsDirectory, `${name} Contents`);
    const infoPath = resolve(contentsDirectory, "Info.ts");
    const entryPath = resolve(contentsDirectory, "index.tsx");
    assertFile(infoPath, `${name}/Contents/Info.ts (required)`, appRoot);
    assertFile(entryPath, `${name} entry`, appRoot);
    assertDefaultExport(entryPath, `${name}/Contents/index.tsx`, "a React component or an NSEApplication subclass");
    const resourcesDirectory = resolve(contentsDirectory, "Resources");
    const resources = scanResources(resourcesDirectory, `${name} Resources`);
    const appRelative = slash(relative(appsDirectory, entryPath));
    const info = parseManifest(infoPath);
    const manifest = deriveSynWareManifest({ folderName: name, info, resourceUrls: Object.fromEntries(resources.resourceUrls.map(({ key, file }) => [key, file])) });
    if (!validateManifest(manifest)) throw new TypeError(`${name}/Contents/Info.ts resolves to an invalid manifest: ${validateManifest.errors.map(error => `${error.instancePath || "/"} ${error.message}`).join("; ")}`);
    return Object.freeze({
      name,
      bundleIdentifier: manifest.bundleIdentifier,
      manifest,
      infoPath,
      entryPath,
      modulePath: `./${appRelative}`,
      resources,
    });
  }).sort((left, right) => left.modulePath.localeCompare(right.modulePath, "en"));
  assertUniqueBundleIdentifiers(bundles);

  const preferences = kindFolders(
    options.preferencesDirectory === false ? null : resolve(root, options.preferencesDirectory ?? defaultPreferencesDirectory),
    isPreferencePaneFolderName,
    "the SynWare preference panes directory",
    "index.tsx",
    "an NSEPreferencePane subclass",
    { root },
  );
  const widgets = kindFolders(
    options.widgetsDirectory === false ? null : resolve(root, options.widgetsDirectory ?? defaultWidgetsDirectory),
    isWidgetFolderName,
    "the SynWare widgets directory",
    "index.tsx",
    "a WSWidget subclass",
    { root },
  );

  const integrationsDirectory = options.integrationsDirectory === false
    ? null
    : resolve(root, options.integrationsDirectory ?? defaultIntegrationsDirectory);
  const integrations = [];
  if (integrationsDirectory !== null && existsSync(integrationsDirectory)) {
    assertDirectory(integrationsDirectory, "the SynWare integrations directory");
    for (const entry of readEntries(integrationsDirectory, "the SynWare integrations directory")) {
      if (!isIntegrationFileName(entry.name)) continue;
      const path = resolve(integrationsDirectory, entry.name);
      assertFile(path, `${entry.name} integration`, integrationsDirectory);
      assertDefaultExport(path, `Integrations/${entry.name}`, "defineIntegration(...)");
      integrations.push(Object.freeze({
        name: entry.name,
        entryPath: path,
        sourcePath: slash(relative(root, path)),
        id: integrationIdFromFileName(entry.name),
      }));
    }
  }

  const watchRoots = [
    appsDirectory,
    root,
    ...bundles.flatMap((bundle) => [dirname(bundle.entryPath), dirname(dirname(bundle.entryPath))]),
    ...preferences.flatMap((pane) => [dirname(pane.entryPath), dirname(dirname(pane.entryPath))]),
    ...widgets.flatMap((widget) => [dirname(widget.entryPath), dirname(dirname(widget.entryPath))]),
    ...(integrationsDirectory === null ? [] : [integrationsDirectory]),
  ];
  let shell = null;
  if (options.webspringEntry !== false) {
    const shellEntry = resolve(root, options.webspringEntry ?? defaultWebspringEntry);
    const shellContents = dirname(shellEntry);
    const infoPath = resolve(shellContents, "Info.ts");
    const hasEntry = existsSync(shellEntry);
    const hasInfo = existsSync(infoPath);
    // Neither file still mounts the base WSApplication under the neutral identity.
    shell = Object.freeze({ entryPath: null, infoPath: null, sourcePath: null, resources: emptyShellResources });
    if (hasEntry || hasInfo) {
      assertDirectory(shellContents, "the Webspring shell Contents directory");
      if (!hasInfo) throw new TypeError(`SynCloudOS expected ${slash(relative(root, infoPath))} beside the Webspring shell entry ${slash(relative(root, shellEntry))}.`);
      assertFile(infoPath, "the Webspring Info.ts", shellContents);
      if (hasEntry) {
        assertFile(shellEntry, "the Webspring shell entry", shellContents);
        assertDefaultExport(shellEntry, "the Webspring shell entry", "a WSApplication subclass");
      }
      const shellResourcesDirectory = resolve(shellContents, "Resources");
      const resources = scanResources(shellResourcesDirectory, "Webspring shell Resources");
      shell = Object.freeze({
        entryPath: hasEntry ? shellEntry : null,
        infoPath,
        sourcePath: hasEntry ? slash(relative(root, shellEntry)) : null,
        resources,
      });
      watchRoots.push(shellContents, shellResourcesDirectory);
    } else if (existsSync(shellContents)) {
      watchRoots.push(shellContents);
    }
  }

  const envApplications = parseApplicationSelection(process.env.SYNCLOUDOS_APPLICATIONS, "SYNCLOUDOS_APPLICATIONS");
  const applications = options.applications ?? envApplications ?? null;

  const watchPaths = [
    ...watchRoots,
    ...bundles.flatMap((bundle) => [bundle.entryPath, ...(bundle.infoPath === null ? [] : [bundle.infoPath]), ...bundle.resources.files]),
    ...preferences.flatMap((pane) => [pane.entryPath]),
    ...widgets.flatMap((widget) => [widget.entryPath]),
    ...integrations.map((integration) => integration.entryPath),
    ...(shell ? [...[shell.entryPath, shell.infoPath].filter(Boolean), ...shell.resources.files] : []),
  ];
  const uniqueWatchRoots = [...new Set(watchRoots.map(displayPath))];
  const uniqueWatchPaths = [...new Set(watchPaths.map(displayPath))];
  assertUniqueCaseInsensitive(uniqueWatchRoots, "discovery watch roots");
  assertUniqueCaseInsensitive(uniqueWatchPaths, "discovery watch paths");
  const discovery = {
    applications,
    bundles,
    preferences,
    widgets,
    integrations,
    shell,
    watchRoots: Object.freeze(uniqueWatchRoots),
    watchPaths: Object.freeze(uniqueWatchPaths),
  };
  return Object.freeze({ ...discovery, code: generateProjectModule(discovery, buildOptions) });
}

function isWatchedFile(file, watchRoots) {
  return watchRoots.some((root) => isPathInside(root, file));
}

/**
 * The discovery the plugin, the static validator and the developer MCP share:
 * folders in, complete manifest bundles and contributions out.
 */
export function discoverSynWareProject(root, options = {}) {
  return discover(resolve(root), normaliseOptions(options));
}

function deploymentBasePath(base) {
  if (typeof base !== "string" || !base || base === "./") return "";
  try {
    const pathname = new URL(base, "http://syncloudos.invalid").pathname.replace(/\/+$/u, "");
    return pathname === "/" ? "" : pathname;
  } catch {
    return "";
  }
}

function mountPackedSdkAssets(devServer, root, base, cacheDir) {
  const assetRoot = resolve(root, "node_modules/@syndromatic/syncloudos/assets");
  if (!existsSync(assetRoot)) return;
  const serveAsset = (request, response, next) => {
    let name;
    try {
      name = decodeURIComponent((request.url ?? "").split("?")[0]).replace(/^\/+/, "");
    } catch {
      return next();
    }
    if (!name || name.includes("/") || name.includes("\\")) return next();
    const extension = extname(name).toLowerCase();
    const mime = packedAssetMime[extension];
    if (!mime) return next();
    const path = resolve(assetRoot, name);
    if (!isPathInside(assetRoot, path) || !existsSync(path)) return next();
    response.setHeader("Content-Type", mime);
    createReadStream(path).pipe(response);
  };
  // Optimized modules live in <cacheDir>/deps and keep their ../assets URLs.
  // Use Vite's resolved location, including /@fs/ for caches outside the root.
  const cacheRoot = resolve(root, cacheDir ?? "node_modules/.vite");
  const cacheUrl = isPathInside(root, cacheRoot)
    ? `/${slash(relative(root, cacheRoot))}`
    : `/@fs/${slash(cacheRoot)}`;
  const optimizedAssetPath = `${cacheUrl.replace(/\/$/u, "")}/assets`;
  const basePath = deploymentBasePath(base);
  // A top-level entry (chronosphere.js) is optimized into deps/ itself and keeps its assets/ URLs.
  const optimizedEntryAssetPath = `${cacheUrl.replace(/\/$/u, "")}/deps/assets`;
  const mountPaths = new Set([optimizedAssetPath, `${basePath}${optimizedAssetPath}`, optimizedEntryAssetPath, `${basePath}${optimizedEntryAssetPath}`]);
  for (const mountPath of mountPaths) devServer.middlewares.use(mountPath, serveAsset);
}

/**
 * Vite serves pre-bundled dependencies as immutable files, keyed by a hash of the
 * lockfile and the config. Replacing the installed SDK without a lockfile change
 * (a local tarball unpacked in place, a linked checkout rebuilt) keeps that key,
 * so a browser can combine cached and new SDK chunks: two copies of each React
 * context, and crashes such as "NSEMenuBar requires an NSEOverlayProvider".
 * Folding this SDK build into the key gives every build new URLs. In a source
 * checkout there is no built SDK beside this file, and the key is left alone.
 */
let pluginSdkBuild;
/** @internal Exported for tests. A fingerprint of the built SDK in `directory`, or null when it holds no built SDK. */
export function sdkBuildFingerprint(directory) {
  const chunks = resolve(directory, "chunks");
  if (!existsSync(resolve(directory, "package.json")) || !existsSync(chunks)) return null;
  const hash = createHash("sha256");
  hash.update(readFileSync(resolve(directory, "package.json")));
  // Chunk names carry their content hashes; entry files are hashed by content.
  for (const name of readdirSync(chunks).sort()) hash.update(`chunk:${name}\n`);
  for (const name of readdirSync(directory).filter(name => /\.(?:js|mjs)$/u.test(name)).sort()) hash.update(`entry:${name}\n`).update(readFileSync(resolve(directory, name)));
  return hash.digest("hex").slice(0, 16);
}

const publishedStylesheetPackage = "@syndromatic/syncloudos/";
const publishedStylesheetPrefix = "\0virtual:syncloudos/stylesheet/";
const publishedStylesheets = new Map();

/**
 * A published stylesheet is a list of imports of shared files, and two entries may list the same file.
 * Returns the files it lists, or null when this is not such a stylesheet (the framework's own source tree has none).
 */
function publishedStylesheetFiles(id) {
  if (!id.startsWith(publishedStylesheetPackage) || !id.endsWith("/styles.css")) return null;
  if (publishedStylesheets.has(id)) return publishedStylesheets.get(id);
  const file = fileURLToPath(new URL(`./${id.slice(publishedStylesheetPackage.length)}`, import.meta.url));
  let files = null;
  if (existsSync(file)) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/u).filter(line => line.trim());
    const imports = lines.map(line => /^@import "([^"]+\.css)";$/u.exec(line.trim())?.[1]);
    if (imports.length > 0 && imports.every(Boolean)) files = imports.map(specifier => slash(resolve(dirname(file), specifier)));
  }
  publishedStylesheets.set(id, files);
  return files;
}

const dispatchWorkerSafeEntriesUrl = new URL("../../src/FX/DispatchFX/internal/workerSafeEntries.json", import.meta.url);
let cachedDispatchWorkerSafeEntries = null;

function readDispatchWorkerSafeEntries() {
  if (!cachedDispatchWorkerSafeEntries) {
    cachedDispatchWorkerSafeEntries = JSON.parse(readFileSync(dispatchWorkerSafeEntriesUrl, "utf8"));
  }
  return cachedDispatchWorkerSafeEntries;
}

function createDispatchSendableSource() {
  return `const dfxSendableSymbol = Symbol.for("syncloudos.dfx.sendable");
const dfxContinuationSymbol = Symbol.for("syncloudos.dfx.continuation");
export function __dfxSendable(fn, id, getCaptures, continuations) {
  Object.defineProperty(fn, dfxSendableSymbol, {
    value: { id, getCaptures, continuations },
    configurable: true,
    enumerable: false,
    writable: true,
  });
  return fn;
}
export function __dfxContinuation(id, fn) {
  const handle = { id, fn };
  Object.defineProperty(handle, dfxContinuationSymbol, { value: true, enumerable: false });
  return handle;
}
`;
}

const scriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const scriptExtensionSet = new Set(scriptExtensions);

function transpileScriptWithTs(rawCode, filePath, options = {}) {
  const ext = extname(filePath).toLowerCase();
  const isJsx = ext === ".tsx" || ext === ".jsx";
  let jsxEmit = ts.JsxEmit.None;
  if (isJsx) {
    if (options.jsx === "preserve") jsxEmit = ts.JsxEmit.Preserve;
    else jsxEmit = options.jsxDev ? ts.JsxEmit.ReactJSXDev : ts.JsxEmit.ReactJSX;
  }
  const out = ts.transpileModule(rawCode, {
    fileName: filePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: jsxEmit,
      jsxImportSource: options.jsxImportSource ?? "react",
      experimentalDecorators: false,
      useDefineForClassFields: true,
      sourceMap: Boolean(options.sourceMap),
      inlineSources: Boolean(options.sourceMap),
    },
  });
  const code = out.outputText.replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*$/u, "");
  const map = options.sourceMap && out.sourceMapText ? JSON.parse(out.sourceMapText) : null;
  if (map) map.sources = [filePath];
  return { code, map };
}

function isRegularFile(candidate) {
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveRelativeScriptModule(importerFile, specifier) {
  const cleanSpec = specifier.split(/[?#]/u)[0];
  const explicitExt = extname(cleanSpec).toLowerCase();
  const base = resolve(dirname(importerFile), cleanSpec);
  if (explicitExt) {
    return scriptExtensionSet.has(explicitExt) && isRegularFile(base) ? base : null;
  }
  const candidates = [
    ...scriptExtensions.map(ext => `${base}${ext}`),
    ...scriptExtensions.map(ext => resolve(base, `index${ext}`)),
  ];
  return candidates.find(isRegularFile) ?? null;
}

function collectDynamicImportSpecifiers(ast) {
  const specifiers = [];
  let hasDynamicNonLiteral = false;
  const walk = node => {
    if (!node || typeof node !== "object") return;
    if (node.type === "ImportExpression") {
      if (node.source?.type === "Literal" && typeof node.source.value === "string") {
        specifiers.push(node.source.value);
      } else {
        hasDynamicNonLiteral = true;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "start" || key === "end" || key === "type") continue;
      const val = node[key];
      if (Array.isArray(val)) for (const item of val) walk(item);
      else if (val && typeof val.type === "string") walk(val);
    }
  };
  walk(ast);
  return { specifiers, hasDynamicNonLiteral };
}

/** @internal Exported for tests. Classify whether a module specifier and its transitive relative graph are worker-safe. */
export function createWorkerSafeClassifier(importerFile) {
  const entries = readDispatchWorkerSafeEntries();
  return function isWorkerSafe(specifier, importedNames = [], visited = new Set()) {
    const blocked = entries.unsafeExports?.[specifier];
    const hasBlockedImport = Array.isArray(blocked) && importedNames.some(name => blocked.includes(name));
    if (entries.safeEntries.includes(specifier)) return !hasBlockedImport;
    if (entries.safeSubpaths.some(prefix => specifier === prefix || specifier.startsWith(`${prefix}/`))) {
      return !hasBlockedImport;
    }
    if (specifier.startsWith("@syndromatic/syncloudos/")) return false;
    if (specifier.startsWith(".")) {
      const target = resolveRelativeScriptModule(importerFile, specifier);
      if (!target) return false;
      if (visited.has(target)) return true;
      visited.add(target);
      const raw = readFileSync(target, "utf8");
      let stripped;
      try {
        stripped = transpileScriptWithTs(raw, target, { jsxDev: false }).code;
      } catch {
        return false;
      }
      let ast;
      try {
        ast = parseAst(stripped);
      } catch {
        return false;
      }
      if (findNonWorkerSafeGlobals(ast).length > 0) return false;

      const classifyChild = createWorkerSafeClassifier(target);
      for (const stmt of ast.body) {
        if (stmt.type === "ImportDeclaration") {
          const names = stmt.specifiers.map(spec =>
            spec.type === "ImportDefaultSpecifier" ? "default"
              : spec.type === "ImportNamespaceSpecifier" ? "*"
                : (spec.imported?.name ?? spec.imported?.value),
          );
          if (!classifyChild(stmt.source.value, names, visited)) return false;
        } else if (stmt.type === "ExportNamedDeclaration" && stmt.source) {
          const names = stmt.specifiers.map(spec => spec.local?.name ?? spec.local?.value);
          if (!classifyChild(stmt.source.value, names, visited)) return false;
        } else if (stmt.type === "ExportAllDeclaration" && stmt.source) {
          if (!classifyChild(stmt.source.value, ["*"], visited)) return false;
        }
      }
      const dynamic = collectDynamicImportSpecifiers(ast);
      if (dynamic.hasDynamicNonLiteral) return false;
      for (const dep of dynamic.specifiers) {
        if (!classifyChild(dep, ["*"], visited)) return false;
      }
      return true;
    }
    return false;
  };
}

export function synCloudOS(options) {
  const pluginOptions = normaliseOptions(options);
  let resolvedConfig = { root: resolve(process.cwd()) };
  let discovery = null;
  let installationBuild = null;
  let server = null;
  let watcherCleanup = null;
  let themeBundles = [];
  let selectedThemes = new Set();
  let typography = null;
  let typographyAssets = new Map();
  let typographyAssetPaths = new Map();
  const appVirtualModules = new Set();

  const refreshTypography = async () => {
    if (!pluginOptions.typography) return;
    const entry = resolve(resolvedConfig.root, pluginOptions.typography);
    assertFile(entry, "typography declaration", resolvedConfig.root);
    const loaded = await loadConfigFromFile({ command: resolvedConfig.command ?? "serve", mode: resolvedConfig.mode ?? "development" }, entry, resolvedConfig.root);
    if (!loaded) throw new TypeError("Unable to load the typography declaration.");
    const declaration = captureFontDeclaration(loaded.config);
    const resources = Object.entries(declaration.resources).map(([id, path]) => {
      const file = resolve(dirname(entry), path); assertFile(file, `font resource ${id}`, dirname(entry));
      return { id, path, file };
    });
    typography = { entry, declaration, resources, watchPaths: [...loaded.dependencies.map(displayPath), displayPath(entry), ...resources.map(resource => displayPath(resource.file))] };
    server?.watcher.add(typography.watchPaths);
  };

  const typographyCode = () => {
    if (!typography) return "export const fontDeclaration = undefined; export const fontResourceUrls = Object.freeze({});";
    return `import fontDeclaration from ${quote(toViteFileImport(typography.entry))};\n` +
      typography.resources.map((resource, index) => `import font${index} from ${quote(`${toViteFileImport(resource.file)}?url`)};`).join("\n") +
      `\nexport { fontDeclaration };\nexport const fontResourceUrls = Object.freeze({${typography.resources.map((resource, index) => `${quote(resource.path)}:font${index}`).join(",")}});`;
  };

  let themeCompileError = null;

  const isThemePath = (file) => {
    if (!file) return false;
    const themesRoot = pluginOptions.themesDirectory === false ? null : resolve(resolvedConfig.root, pluginOptions.themesDirectory ?? "src/Themes");
    if (themesRoot && isPathInside(themesRoot, file)) return true;
    if (themeBundles.some(bundle => isPathInside(bundle.bundlePath, file))) return true;
    return /\.scostheme(?:[\\/]|$)/iu.test(file);
  };

  const refresh = () => {
    const isBuild = resolvedConfig?.command === "build";
    const development = resolvedConfig?.mode === "development";
    discovery = discover(resolvedConfig.root, pluginOptions, { isBuild, development });
    const systemThemes = pluginOptions.themesDirectory === false
      ? []
      : discoverThemeBundles(resolve(resolvedConfig.root, pluginOptions.themesDirectory ?? "src/Themes"));
    const appThemes = discovery.bundles.flatMap(bundle => discoverThemeBundles(resolve(dirname(bundle.entryPath), "Resources"), { kind: "app" }));
    const identifiers = new Set(["com.syndromatic.atmo", ...systemThemes.map(bundle => bundle.theme.bundleIdentifier)]);
    for (const bundle of appThemes) {
      const { bundleIdentifier } = bundle.theme;
      if (identifiers.has(bundleIdentifier)) throw new TypeError(bundle.infoPath + ": Duplicate theme identifier " + bundleIdentifier + ".");
      identifiers.add(bundleIdentifier);
    }
    themeBundles = [...systemThemes, ...appThemes];
    selectedThemes = referencedThemeIdentifiers(resolvedConfig.root, themeBundles);
    themeCompileError = null;
    installationBuild = null;
    return discovery;
  };

  const installedBuild = () => installationBuild ??= installedApplicationBuild(resolvedConfig, discovery ?? refresh());

  const addWatchFiles = (context, paths) => {
    if (typeof context?.addWatchFile !== "function") return;
    for (const path of paths) context.addWatchFile(path);
  };

  const invalidateVirtualModule = () => {
    for (const id of [resolvedProjectModuleId, resolvedTypographyModuleId, resolvedThemesModuleId, ...themeBundles.map(bundle => "\0" + themeStylePrefix + bundle.theme.bundleIdentifier + ".css"), ...appVirtualModules]) {
      const moduleNode = server?.moduleGraph?.getModuleById(id);
      if (moduleNode) server.moduleGraph.invalidateModule(moduleNode);
    }
    server?.ws?.send({ type: "full-reload", path: projectModuleId });
  };

  const sendWatcherError = (error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (server?.config?.logger?.error) {
      server.config.logger.error(`[syncloudos] ${message}`, { error: error instanceof Error ? error : undefined });
    } else {
      console.error(`[syncloudos] ${message}`);
    }
    server?.ws?.send({
      type: "error",
      err: {
        message,
        stack: error instanceof Error ? error.stack : undefined,
        plugin: "syncloudos",
      },
    });
  };

  const refreshFromWatcher = (file) => {
    const current = discovery ?? refresh();
    if (!isWatchedFile(file, current.watchRoots) && !isThemePath(file) && !(isPathInside(resolvedConfig.root, file) && /\.(?:tsx?|jsx?|mjs|mts)$/u.test(file))) return false;
    try {
      const next = refresh();
      server?.watcher.add(next.watchPaths);
      server?.watcher.add(themeBundles.flatMap(bundle => bundle.files));
      invalidateVirtualModule();
    } catch (error) {
      if (isThemePath(file)) themeCompileError = error;
      for (const id of [resolvedThemesModuleId, ...themeBundles.map(bundle => "\0" + themeStylePrefix + bundle.theme.bundleIdentifier + ".css")]) {
        const moduleNode = server?.moduleGraph?.getModuleById(id);
        if (moduleNode) server.moduleGraph.invalidateModule(moduleNode);
      }
      sendWatcherError(error);
    }
    return true;
  };

  // Standard decorators and hot reload of application modules (scripts/synware/application-toolchain.mjs).
  const toolchain = createApplicationToolchain();
  const extractedDispatchClosures = new Map();
  const transformedDispatchFiles = new Set();
  const dispatchWorkerVersions = new Map();
  const dispatchWorkerEmitRefs = new Map();

  const findOwningBundle = (current, filePath) =>
    current.bundles.find(bundle => isPathInside(dirname(dirname(bundle.entryPath)), filePath));

  const collectBundleSourceFiles = (directory, out = []) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "__tests__") continue;
      const fullPath = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) collectBundleSourceFiles(fullPath, out);
      else if (/\.(?:[cm]?[jt]sx?)$/u.test(entry.name)) out.push(fullPath);
    }
    return out;
  };

  const resolveDispatchClosureImports = (closures, importerFile) =>
    closures.map(closure => ({
      ...closure,
      imports: closure.imports.map(imp => ({
        ...imp,
        specifier: imp.specifier.startsWith(".") ? slash(resolve(dirname(importerFile), imp.specifier)) : imp.specifier,
      })),
    }));

  const transpileForDispatch = (rawCode, cleanPath) => {
    if (!/\.(?:[cm]?tsx?|jsx)$/u.test(cleanPath)) return { code: rawCode, map: null };
    const oxcJsx = typeof resolvedConfig?.oxc === "object" && resolvedConfig.oxc && typeof resolvedConfig.oxc.jsx === "object"
      ? resolvedConfig.oxc.jsx
      : {};
    const jsxDev =
      typeof oxcJsx?.development === "boolean"
        ? oxcJsx.development
        : (resolvedConfig?.command === "serve" && resolvedConfig?.mode !== "production");
    return transpileScriptWithTs(rawCode, cleanPath, {
      jsx: resolvedConfig?.oxc && typeof resolvedConfig.oxc === "object" && resolvedConfig.oxc.jsx === "preserve" ? "preserve" : "automatic",
      jsxDev,
      jsxImportSource: oxcJsx?.importSource ?? "react",
      sourceMap: true,
    });
  };

  const extractDispatchClosures = (pluginContext, rawCode, cleanId, owningBundle, emitWarnings = true) => {
    if (!owningBundle) return null;
    transformedDispatchFiles.add(cleanId);
    if (!/fx\/dispatch|DispatchFX/u.test(rawCode)) {
      extractedDispatchClosures.delete(cleanId);
      return null;
    }
    const lowered = transpileForDispatch(rawCode, cleanId);
    const closureIdPrefix = slash(relative(dirname(dirname(owningBundle.entryPath)), cleanId));
    const result = convertDispatchClosures(lowered.code, cleanId, {
      closureIdPrefix,
      parse: typeof pluginContext?.parse === "function" ? src => pluginContext.parse(src) : undefined,
      strict: Boolean(pluginOptions.dispatch?.strict),
      isWorkerSafe: createWorkerSafeClassifier(cleanId),
      runtimeSpecifier: dispatchSendableModuleId,
    });
    if (emitWarnings) {
      for (const diagnostic of result.diagnostics) {
        const message = `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} DispatchFX closure not sendable: ${diagnostic.reason}`;
        console.warn(message);
        if (typeof pluginContext?.warn === "function") pluginContext.warn(message);
      }
    }
    if (result.closures.length > 0) {
      extractedDispatchClosures.set(cleanId, {
        bundleIdentifier: normalizeBundleIdentifier(owningBundle.bundleIdentifier),
        closures: resolveDispatchClosureImports(result.closures, cleanId),
      });
      return {
        ...result,
        map: lowered.map ? composeSourceMaps(lowered.map, result.map) : result.map,
      };
    }
    extractedDispatchClosures.delete(cleanId);
    return null;
  };

  const ensureBundleClosuresExtracted = (pluginContext, normalizedBundle) => {
    const current = discovery ?? refresh();
    const owningBundle = current.bundles.find(bundle => normalizeBundleIdentifier(bundle.bundleIdentifier) === normalizedBundle);
    if (!owningBundle) return;
    const bundleRoot = dirname(dirname(owningBundle.entryPath));
    for (const filePath of collectBundleSourceFiles(bundleRoot)) {
      const cleanPath = displayPath(filePath);
      if (transformedDispatchFiles.has(cleanPath)) continue;
      extractDispatchClosures(pluginContext, readFileSync(filePath, "utf8"), cleanPath, owningBundle, false);
    }
  };

  const createDispatchWorkerModuleSource = (pluginContext, normalizedBundle) => {
    if (resolvedConfig.command === "build") ensureBundleClosuresExtracted(pluginContext, normalizedBundle);
    const importLines = [];
    const importBindings = new Map();
    let importSeq = 0;
    const bindImport = (imp) => {
      const key = `${imp.specifier}\0${imp.imported}`;
      let alias = importBindings.get(key);
      if (!alias) {
        alias = `__dfxImp_${importSeq++}`;
        importBindings.set(key, alias);
        if (imp.imported === "*") importLines.push(`import * as ${alias} from ${quote(imp.specifier)};`);
        else if (imp.imported === "default") importLines.push(`import ${alias} from ${quote(imp.specifier)};`);
        else importLines.push(`import { ${imp.imported} as ${alias} } from ${quote(imp.specifier)};`);
      }
      return alias;
    };
    const entries = [];
    for (const item of extractedDispatchClosures.values()) {
      if (item.bundleIdentifier !== normalizedBundle) continue;
      for (const closure of item.closures) {
        const localNames = [];
        const boundAliases = [];
        const seenLocals = new Set();
        for (const imp of closure.imports) {
          if (seenLocals.has(imp.local)) continue;
          seenLocals.add(imp.local);
          localNames.push(imp.local);
          boundAliases.push(bindImport(imp));
        }
        const constLines = closure.constants.map(c => `const ${c.local} = ${c.initSource};`).join(" ");
        entries.push(`${quote(closure.closureId)}: ((${localNames.join(", ")}) => { ${constLines} return (${closure.body}); })(${boundAliases.join(", ")})`);
      }
    }
    return `${importLines.join("\n")}\nexport const __dfxClosures = Object.freeze({\n  ${entries.join(",\n  ")}\n});\n`;
  };

  const createDispatchWorkerRegistrySnippet = (pluginContext, normalizedBundle) => {
    if (resolvedConfig.command === "build") {
      if (!dispatchWorkerEmitRefs.has(normalizedBundle)) {
        const refId = pluginContext.emitFile({
          type: "chunk",
          id: `\0${appModulePrefix}${normalizedBundle}${dispatchWorkerSuffix}`,
          preserveSignature: "strict",
        });
        dispatchWorkerEmitRefs.set(normalizedBundle, refId);
      }
      const placeholder = `${dispatchWorkerPlaceholderPrefix}${normalizedBundle}${dispatchWorkerPlaceholderSuffix}`;
      return `\nconst __dfxReg = (globalThis[Symbol.for("syncloudos.dfx.workerChunks")] ??= new Map());\n__dfxReg.set(${quote(normalizedBundle)}, new URL(${quote(placeholder)}, import.meta.url).href);\n`;
    }
    const basePath = deploymentBasePath(resolvedConfig.base);
    const workerIdPath = `${basePath}@id/__x00__${appModulePrefix}${normalizedBundle}${dispatchWorkerSuffix}`;
    const initialVersion = dispatchWorkerVersions.get(normalizedBundle) ?? 0;
    return `\nconst __dfxReg = (globalThis[Symbol.for("syncloudos.dfx.workerChunks")] ??= new Map());\nconst __dfxAppKey = ${quote(normalizedBundle)};\nconst __dfxSetChunk = (ver) => {\n  const base = new URL(${quote(workerIdPath)}, typeof location !== "undefined" ? location.href : import.meta.url).href;\n  __dfxReg.set(__dfxAppKey, ver > 0 ? \`\${base}?v=\${ver}\` : base);\n};\n__dfxSetChunk(${initialVersion});\nif (import.meta.hot) {\n  import.meta.hot.on("syncloudos:dispatch-worker-updated", (payload) => {\n    if (payload && payload.normalizedBundle === __dfxAppKey) __dfxSetChunk(payload.version);\n  });\n}\n`;
  };

  return {
    name: "syncloudos:project",
    enforce: "pre",
    config(config, env) {
      // Explicit includes override exclusions; remove only SDK entries before Vite merges arrays.
      if (config.optimizeDeps?.include) {
        const isSDK = id => id === "@syndromatic/syncloudos" || id.startsWith("@syndromatic/syncloudos/");
        const removed = config.optimizeDeps.include.filter(isSDK);
        config.optimizeDeps.include = config.optimizeDeps.include.filter(id => !isSDK(id));
        if (removed.length) console.warn(`[syncloudos] Removed ${removed.join(", ")} from optimizeDeps.include. The SDK must stay out of dependency pre-bundling so FX classes and app sessions share one module graph.`);
      }
      const toolchainConfig = toolchain.config(config, env);
      pluginSdkBuild ??= sdkBuildFingerprint(fileURLToPath(new URL(".", import.meta.url)));
      const build = pluginSdkBuild;
      return {
        ...toolchainConfig,
        css: { postcss: { plugins: [builtInThemeCSS(), selectorPerformance()] } },
        optimizeDeps: {
          // Vite matches subpaths too: classes, private attribution and mounted sessions must share one graph.
          exclude: ["@syndromatic/syncloudos"],
          // These are the CommonJS React peer entries imported by the emitted SDK.
          include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime"],
          ...(build ? { rolldownOptions: { transform: { define: { __SYNCLOUDOS_SDK_BUILD__: JSON.stringify(build) } } } } : {}),
        },
      };
    },
    api: toolchain.api,
    async transform(code, id) {
      const hotResult = await toolchain.transform.call(this, code, id);
      const hotCode = (typeof hotResult === "string" ? hotResult : hotResult?.code) ?? code;
      const hotMap = typeof hotResult === "object" && hotResult?.map ? hotResult.map : null;
      const cleanId = id.split("?")[0];
      if (cleanId.startsWith("\0") || !/\.(?:[cm]?[jt]sx?)$/u.test(cleanId) || cleanId.includes("/node_modules/") || cleanId.includes("\\node_modules\\")) {
        return hotResult;
      }
      const current = discovery ?? refresh();
      const owningBundle = findOwningBundle(current, cleanId);
      const result = extractDispatchClosures(this, hotCode, cleanId, owningBundle, true);
      if (result) return { code: result.code, map: hotMap ? composeSourceMaps(hotMap, result.map) : result.map };
      return hotResult;
    },

    async configResolved(config) {
      resolvedConfig = config;
      refresh();
      await refreshTypography();
    },

    async buildStart() {
      dispatchWorkerEmitRefs.clear();
      const current = refresh();
      addWatchFiles(this, current.watchPaths);
      addWatchFiles(this, themeBundles.flatMap(bundle => bundle.files));
      if (typography) {
        addWatchFiles(this, typography.watchPaths);
        if (resolvedConfig.command === "build") {
          typographyAssetPaths = new Map();
          typographyAssets = new Map(typography.resources.map(resource => [resource.id, this.emitFile({ type:"asset", name:resource.file.split(/[\\/]/u).at(-1), source:readFileSync(resource.file) })]));
        }
      }
    },

    resolveId(id, importer) {
      const mirroringRuntime = resolveHookMirrorJSX(id, importer);
      if (mirroringRuntime) return mirroringRuntime;
      if (id === dispatchSendableModuleId) return resolvedDispatchSendableModuleId;
      // Use the same canonical path and dependency version query as relative SDK imports.
      if (id === fxRuntimeModuleId) return this.resolve(displayPath(fxRuntimePath), importer, { skipSelf: true });
      // Imported from script, a published stylesheet becomes imports of its files, so a file two entries share loads once.
      if (importer && !/\.(?:css|scss|sass|less|styl)(?:\?|$)/u.test(importer) && publishedStylesheetFiles(id)) return `${publishedStylesheetPrefix}${id}.js`;
      if (id === themesModuleId || id.startsWith(themeStylePrefix)) return "\0" + id;
      if (id === browserModuleId) return resolvedBrowserModuleId;
      if (id === "@syndromatic/syncloudos/browser" && importer !== resolvedBrowserModuleId) return resolvedBrowserModuleId;
      if (id.startsWith(`\0${appModulePrefix}`)) return id;
      if (id.startsWith(appModulePrefix)) { const resolved = `\0${id}`; appVirtualModules.add(resolved); return resolved; }
      const fxFamily = id.startsWith("@syndromatic/syncloudos/fx/") ? id.slice("@syndromatic/syncloudos/fx/".length) : null;
      if ((id === "@syndromatic/syncloudos" || (fxFamily && isFXFamily(fxFamily))) && importer && !importer.startsWith("\0")) {
        const bundle = findOwningBundle(discovery ?? refresh(), importer.split("?")[0]);
        if (bundle) {
          const resolved = `\0${appModulePrefix}${normalizeBundleIdentifier(bundle.bundleIdentifier)}${fxFamily ? `/fx/${fxFamily}` : ""}`;
          appVirtualModules.add(resolved); return resolved;
        }
      }
      return id === projectModuleId ? resolvedProjectModuleId : id === typographyModuleId ? resolvedTypographyModuleId : null;
    },

    load(id) {
      if (id.startsWith(publishedStylesheetPrefix)) {
        return publishedStylesheetFiles(id.slice(publishedStylesheetPrefix.length, -3)).map(file => `import ${JSON.stringify(file)};`).join("\n") + "\n";
      }
      if (id === resolvedDispatchSendableModuleId) return createDispatchSendableSource();
      if (id === resolvedThemesModuleId) {
        if (themeCompileError) throw themeCompileError;
        return themeModuleSource(themeBundles, selectedThemes, toViteFileImport, themeStylePrefix);
      }
      if (id.startsWith("\0" + themeStylePrefix)) {
        if (themeCompileError) throw themeCompileError;
        const bundleIdentifier = id.slice(themeStylePrefix.length + 1, -4);
        const bundle = themeBundles.find(bundle => bundle.theme.bundleIdentifier === bundleIdentifier);
        if (!bundle) throw new Error("Unknown theme: " + bundleIdentifier);
        return themeStylesheet(bundle, toViteFileImport);
      }
      const cleanVirtual = id.split("?")[0];
      if (cleanVirtual.startsWith(`\0${appModulePrefix}`)) {
        const app = cleanVirtual.slice(appModulePrefix.length + 1);
        if (app.endsWith(dispatchWorkerSuffix)) {
          return createDispatchWorkerModuleSource(this, app.slice(0, -dispatchWorkerSuffix.length));
        }
        const separator = app.indexOf("/fx/");
        if (separator < 0) return createScosAppModuleSource(app);
        const normalizedBundle = app.slice(0, separator);
        const family = app.slice(separator + 4);
        const source = createFXAppModuleSource(normalizedBundle, family, fxRuntimeModuleId);
        return family === "dispatch" ? `${source}${createDispatchWorkerRegistrySnippet(this, normalizedBundle)}` : source;
      }
      if (id === resolvedBrowserModuleId) return 'export * from "@syndromatic/syncloudos/browser";\nimport { mountSynCloudOS as mount } from "@syndromatic/syncloudos/browser";\nimport * as project from "virtual:syncloudos/project";\nexport function mountSynCloudOS(options) { return mount({ developmentBuild: import.meta.env.DEV, ...options, composition: options.composition ?? project }); }';
      if (id === resolvedTypographyModuleId) return typographyCode();
      if (id !== resolvedProjectModuleId) return null;
      return (discovery ?? refresh()).code;
    },

    configureServer(devServer) {
      watcherCleanup?.();
      server = devServer;
      devServer.middlewares.use((request, response, next) => installedBuild().middleware(request, response, next));
      mountPackedSdkAssets(devServer, resolvedConfig.root, resolvedConfig.base, resolvedConfig.cacheDir);
      const current = discovery ?? refresh();
      devServer.watcher.add(current.watchPaths);
      if (pluginOptions.themesDirectory !== false) devServer.watcher.add(resolve(resolvedConfig.root, pluginOptions.themesDirectory ?? "src/Themes"));
      devServer.watcher.add(themeBundles.flatMap(bundle => bundle.files));
      if (typography) devServer.watcher.add(typography.watchPaths);
      const watcher = devServer.watcher;
      const eventNames = ["add", "addDir", "unlink", "unlinkDir"];
      const listeners = eventNames.map((eventName) => {
        const listener = (file) => { refreshFromWatcher(file); };
        watcher.on(eventName, listener);
        return [eventName, listener];
      });
      let closed = false;
      watcherCleanup = () => {
        if (closed) return;
        closed = true;
        if (typeof watcher.off === "function") {
          for (const [eventName, listener] of listeners) watcher.off(eventName, listener);
        }
        watcherCleanup = null;
      };
      watcher.once?.("close", watcherCleanup);
      devServer.httpServer?.once("close", watcherCleanup);
    },

    async handleHotUpdate(context) {
      const current = discovery ?? refresh();
      const cleanFile = displayPath(context.file);
      const owningBundle = findOwningBundle(current, cleanFile);
      if (owningBundle && /\.(?:[cm]?[jt]sx?)$/u.test(cleanFile)) {
        const normalizedBundle = normalizeBundleIdentifier(owningBundle.bundleIdentifier);
        const previousSnapshot = JSON.stringify(extractedDispatchClosures.get(cleanFile) ?? null);
        if (existsSync(context.file)) {
          const updatedRaw = typeof context.read === "function" ? await context.read() : readFileSync(context.file, "utf8");
          extractDispatchClosures(null, updatedRaw, cleanFile, owningBundle, false);
        } else {
          extractedDispatchClosures.delete(cleanFile);
        }
        const nextSnapshot = JSON.stringify(extractedDispatchClosures.get(cleanFile) ?? null);
        if (nextSnapshot !== previousSnapshot) {
          const version = (dispatchWorkerVersions.get(normalizedBundle) ?? 0) + 1;
          dispatchWorkerVersions.set(normalizedBundle, version);
          const workerVirtualId = `\0${appModulePrefix}${normalizedBundle}${dispatchWorkerSuffix}`;
          const workerNode = server?.moduleGraph?.getModuleById(workerVirtualId);
          if (workerNode) server.moduleGraph.invalidateModule(workerNode);
          server?.ws?.send({ type: "custom", event: "syncloudos:dispatch-worker-updated", data: { normalizedBundle, version } });
        }
      }
      // An application module takes its own update; the project is unchanged.
      if (toolchain.acceptsHotUpdate(context)) return undefined;
      if (typography?.watchPaths.some(path => caseKey(path) === caseKey(cleanFile))) {
        await refreshTypography(); invalidateVirtualModule(); return [];
      }
      const themeUpdate = isThemePath(context.file);
      if (!themeUpdate && !isWatchedFile(context.file, current.watchRoots)) return undefined;
      try {
        const next = refresh();
        server?.watcher.add(next.watchPaths);
        server?.watcher.add(themeBundles.flatMap(bundle => bundle.files));
        invalidateVirtualModule();
      } catch (error) {
        if (themeUpdate) themeCompileError = error;
        for (const id of [resolvedThemesModuleId, ...themeBundles.map(bundle => "\0" + themeStylePrefix + bundle.theme.bundleIdentifier + ".css")]) {
          const moduleNode = server?.moduleGraph?.getModuleById(id);
          if (moduleNode) server.moduleGraph.invalidateModule(moduleNode);
        }
        sendWatcherError(error);
      }
      return [];
    },

    renderStart() {
      typographyAssetPaths = new Map([...typographyAssets].map(([id, reference]) => [id, this.getFileName(reference)]));
    },
    renderChunk(code, chunk) {
      if (dispatchWorkerEmitRefs.size === 0 || !code.includes(dispatchWorkerPlaceholderPrefix)) return null;
      let rewritten = code;
      for (const [normalizedBundle, refId] of dispatchWorkerEmitRefs) {
        const token = `${dispatchWorkerPlaceholderPrefix}${normalizedBundle}${dispatchWorkerPlaceholderSuffix}`;
        if (!rewritten.includes(token)) continue;
        const emittedFile = this.getFileName(refId);
        const rel = posix.relative(posix.dirname(chunk.fileName), emittedFile);
        rewritten = rewritten.replaceAll(token, rel.startsWith(".") ? rel : `./${rel}`);
      }
      return rewritten === code ? null : { code: rewritten, map: null };
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        optimiseBundleStylesheets(bundle);
        installedBuild().emit(this, bundle);
        // Output names belong to this output's emitter, not buildStart's emitter.
        // Resolve them before Vite applies its post HTML transforms.
        typographyAssetPaths = new Map([...typographyAssets].map(([id, reference]) => [id, this.getFileName(reference)]));
      },
    },

    transformIndexHtml: {
      order: "post",
      handler(_html, context = {}) {
        const installationTags = installedBuild().tags(context.path);
        if (!typography) return installationTags;
        const base = resolvedConfig.base ?? "/";
        const urls = Object.fromEntries(typography.resources.map(resource => {
          const path = resolvedConfig.command === "build" ? typographyAssetPaths.get(resource.id) : slash(relative(resolvedConfig.root, resource.file)).split("/").map(encodeURIComponent).join("/");
          if (base === "./" || base === "") {
            const htmlPath = context.path ?? "/index.html";
            const directory = htmlPath.endsWith("/") ? htmlPath : posix.dirname(htmlPath);
            const relativePath = posix.relative(directory, `/${path}`);
            return [resource.id, relativePath.startsWith(".") ? relativePath : `./${relativePath}`];
          }
          return [resource.id, `${base.endsWith("/") ? base : `${base}/`}${path}`];
        }));
        return [
          ...installationTags,
          ...typography.declaration.preloadResources.map(id => ({ tag:"link", attrs:{rel:"preload", as:"font", href:urls[id], type:packedAssetMime[extname(typography.declaration.resources[id]).toLowerCase()], crossorigin:"anonymous"}, injectTo:"head-prepend" })),
          { tag:"style", attrs:{"data-syncloudos-typography":""}, children:fontDeclarationCSS(typography.declaration, urls), injectTo:"head-prepend" },
        ];
      },
    },
  };
}
