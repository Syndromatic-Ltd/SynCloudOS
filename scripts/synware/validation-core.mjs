/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import ts from "typescript";
import { assertExpectedDefaultExport, parseManifest } from "./manifest-source.mjs";
export { parseManifest } from "./manifest-source.mjs";
import {
  deriveSynWareManifest,
  isIntegrationFileName,
  isPreferencePaneFolderName,
  isWidgetFolderName,
} from "./project-derivation.mjs";
import { normalizeBundleIdentifier } from "../../src/SynCloudOS/Identity/bundleIdentifier.mjs";




/** The icon files an application folder supplies, as the resource paths a manifest names. */
function applicationResourceUrls(resourcesDirectory) {
  const urls = {};
  if (!existsSync(resourcesDirectory)) return urls;
  for (const entry of readdirSync(resourcesDirectory, { withFileTypes: true })) {
    if (entry.isFile() && /^AppIcon\.(?:svg|png)$/iu.test(entry.name)) urls[`./Resources/${entry.name}`] = entry.name;
  }
  return urls;
}

/** The complete manifest a folder derives, before any schema validation. */
export function deriveManifestForFolder(target) {
  const infoPath = resolve(target, "Contents/Info.ts");
  if (!existsSync(infoPath)) throw new TypeError(`${basename(resolve(target))}/Contents/Info.ts is required.`);
  return deriveSynWareManifest({
    folderName: basename(resolve(target)),
    info: parseManifest(infoPath),
    resourceUrls: applicationResourceUrls(resolve(target, "Contents/Resources")),
  });
}

/** Removed Webspring helpers, and the classes that replace them. lookup_sdk answers with the same table. */
export const retiredWebspringNames = Object.freeze({
  defineWebspring: Object.freeze({ replacements: Object.freeze(["WSApplication", "createWebspring"]), message: "defineWebspring was removed: declare the shell in Info.ts and default-export a WSApplication subclass from index.tsx, or call createWebspring({ info, application })." }),
  defineWidget: Object.freeze({ replacements: Object.freeze(["WSWidget"]), message: "defineWidget was removed: default-export a WSWidget subclass." }),
  definePreferencePane: Object.freeze({ replacements: Object.freeze(["NSEPreferencePane"]), message: "definePreferencePane was removed: default-export an NSEPreferencePane subclass." }),
  WebspringBoardView: Object.freeze({ replacements: Object.freeze(["WSBoardViewController"]), message: "WebspringBoardView was removed: the Board is WSBoardViewController, the default launcher." }),
  WebspringViewProps: Object.freeze({ replacements: Object.freeze(["WSLauncherViewController"]), message: "WebspringViewProps was removed: a custom launcher subclasses WSLauncherViewController." }),
});

/** Findings for each removed Webspring helper a source file still names. */
export function retiredWebspringNameFindings(path) {
  const text = readFileSync(path, "utf8");
  const findings = [];
  for (const [name, { message }] of Object.entries(retiredWebspringNames)) {
    const index = text.search(new RegExp(`\\b${name}\\b`, "u"));
    if (index !== -1) findings.push({ file: path, line: text.slice(0, index).split("\n").length, rule: "synware.retired", message });
  }
  return findings;
}

const expectedDefaultExport = {
  application: "a React component or an NSEApplication subclass",
  preferencePane: "an NSEPreferencePane subclass",
  widget: "a WSWidget subclass",
  integration: "defineIntegration(...)",
};

/** Which folder kind a path declares, from its name alone. */
export function folderKind(target) {
  const name = basename(resolve(target));
  if (name.endsWith(".app")) return "application";
  if (isPreferencePaneFolderName(name)) return "preferencePane";
  if (isWidgetFolderName(name)) return "widget";
  if (isIntegrationFileName(name)) return "integration";
  return null;
}

/** The repository CLI, the installed developer MCP and the Vite plugin share this derivation. */
export function createSynWareValidator({ schema, allowedImports, dependencies = {} }) {
  const validateManifest = new Ajv2020({allErrors:true,strict:false}).compile(schema);
  const permitted = new Set([
    ...allowedImports,
    "virtual:syncloudos/themes",
    "virtual:syncloudos/typography",
  ]);
  function validateImports(path) {
    const text = readFileSync(path, "utf8");
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const external = source.statements.filter(ts.isImportDeclaration).map(statement => statement.moduleSpecifier.text).filter(value => !value.startsWith("."));
    const unsupported = external.filter(value => {
      if (permitted.has(value)) return false;
      const name = value.startsWith("@") ? value.split("/").slice(0,2).join("/") : value.split("/")[0];
      return !["react","react-dom","framer-motion"].includes(name) || !dependencies[name];
    });
    if (unsupported.length) throw new TypeError(`The entry imports unsupported package(s): ${unsupported.join(", ")}.`);
    if (/\.\.\/.*src\//u.test(text) || /[A-Za-z]:\\/u.test(text)) throw new TypeError("The entry must not include source-tree or absolute local paths.");
  }
  function entryFor(target, kind) {
    if (kind === "application") return resolve(target, "Contents/index.tsx");
    if (kind === "integration") return target;
    return resolve(target, "index.tsx");
  }
  function validate(target) {
    const resolvedTarget = resolve(target);
    const kind = folderKind(resolvedTarget);
    const findings = [];
    if (kind === null) {
      findings.push({file:resolvedTarget,line:1,rule:"synware.structure",message:"A SynCloudOS project folder name ends in .app, .prefPane, .widget or .integration.ts."});
      return {directory:resolvedTarget,kind,bundleIdentifier:null,manifest:null,ok:false,error:findings.map(finding => finding.message).join("; "),findings};
    }
    const entryPath = entryFor(resolvedTarget, kind);
    if (!existsSync(entryPath)) findings.push({file:entryPath,line:1,rule:"synware.structure",message:"Required SynCloudOS file is missing."});
    let manifest = null;
    if (kind === "application") {
      try {
        manifest = deriveManifestForFolder(resolvedTarget);
        if (!validateManifest(manifest)) for (const error of validateManifest.errors ?? []) findings.push({file:resolve(resolvedTarget,"Contents/Info.ts"),line:1,rule:"synware.manifest",message:(error.instancePath || "/") + " " + error.message});
      } catch (error) {
        findings.push({file:resolve(resolvedTarget,"Contents/Info.ts"),line:1,rule:"synware.manifest",message:error.message});
      }
    }
    if (existsSync(entryPath)) {
      findings.push(...retiredWebspringNameFindings(entryPath));
      try { validateImports(entryPath); }
      catch (error) { findings.push({file:entryPath,line:1,rule:"synware.imports",message:error.message}); }
      try {
        assertExpectedDefaultExport(entryPath, kind === "integration" ? "defineIntegration" : null, expectedDefaultExport[kind]);
      } catch (error) {
        findings.push({file:entryPath,line:1,rule:"synware.structure",message:error.message});
      }
    }
    return {directory:resolvedTarget,kind,bundleIdentifier:manifest?.bundleIdentifier ?? null,manifest,ok:findings.length === 0,error:findings.map(finding => finding.message).join("; ") || null,findings};
  }
  return {validate,validateDirectory:validate,validateImports};
}

/** Cross-folder identity checks shared by CLI and developer MCP. */
export function rejectDuplicateBundleIdentifiers(results) {
  const seen = new Map();
  for (const result of results) {
    if (!result.bundleIdentifier) continue;
    const key = normalizeBundleIdentifier(result.bundleIdentifier);
    const previous = seen.get(key);
    if (previous) {
      const message = `Duplicate bundleIdentifier ${result.bundleIdentifier}: ${previous.directory} and ${result.directory}.`;
      for (const duplicate of [previous, result]) {
        duplicate.ok = false;
        duplicate.findings.push({file:resolve(duplicate.directory,"Contents/Info.ts"),line:1,rule:"synware.manifest",message});
        duplicate.error = duplicate.findings.map(finding => finding.message).join("; ");
      }
    } else seen.set(key, result);
  }
  return results;
}

/** Every project folder a directory contains, by kind. */
export function discoverProjectFolders(directory) {
  const resolvedDirectory = resolve(directory);
  if (!existsSync(resolvedDirectory)) return [];
  return readdirSync(resolvedDirectory, { withFileTypes: true })
    .filter((entry) => (entry.isDirectory() || entry.isFile() && isIntegrationFileName(entry.name)) && folderKind(entry.name) !== null)
    .map((entry) => resolve(resolvedDirectory, entry.name))
    .sort((left, right) => left.localeCompare(right));
}
