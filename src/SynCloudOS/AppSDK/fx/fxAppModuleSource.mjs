import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const families = Object.freeze({
  dispatch: "DispatchFX", animation: "AnimationFX", graphics: "GraphicsFX", image: "ImageFX", text: "TextFX",
  audio: "AudioFX", haptics: "HapticsFX", motion: "MotionFX", media: "MediaFX", video: "VideoFX",
  midi: "MIDIFX", location: "LocationFX", lumina: "LuminaFX", compression: "CompressionFX",
  network: "NetworkFX", crypto: "CryptoFX", bluetooth: "BluetoothFX", nfc: "NFCFX",
  speech: "SpeechFX", contacts: "ContactsFX", pass: "PassFX", xr: "XRFX",
});
const entryRoot = new URL("../../../FX/", import.meta.url);
const entryName = "public.ts";

export function isFXFamily(family) { return Object.hasOwn(families, family); }

function resolveRelativeTarget(fromUrl, specifier) {
  const bare = specifier.replace(/\.[cm]?js$/u, "");
  const suffix = entryName.endsWith(".d.ts") ? ".d.ts" : ".ts";
  const candidates = [
    new URL(`${bare}${suffix}`, fromUrl),
    new URL(`${bare}/index${suffix}`, fromUrl),
  ];
  for (const candidate of candidates) {
    if (existsSync(fileURLToPath(candidate))) return candidate;
  }
  return null;
}

function collectRuntimeExportNames(moduleUrl, visited = new Set()) {
  const key = moduleUrl.href;
  if (visited.has(key)) return [];
  visited.add(key);
  const source = ts.createSourceFile(fileURLToPath(moduleUrl), readFileSync(moduleUrl, "utf8"), ts.ScriptTarget.Latest, true);
  const names = [];
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly) continue;
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const item of node.exportClause.elements) if (!item.isTypeOnly) names.push(item.name.text);
        continue;
      }
      if (!node.exportClause && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".")) {
        const target = resolveRelativeTarget(moduleUrl, node.moduleSpecifier.text);
        if (target) names.push(...collectRuntimeExportNames(target, visited));
        continue;
      }
      throw new Error(`FX entry ${fileURLToPath(moduleUrl)} contains an unsupported export declaration.`);
    }
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    if (!modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if ((ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) {
      names.push(node.name.text);
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) names.push(decl.name.text);
      }
    }
  }
  return [...new Set(names)];
}

/** Collect runtime value exports from an FX public entry (explicit named re-exports or relative export-star). */
export function createFXAppModuleSource(appID, family, runtimeImport) {
  if (!isFXFamily(family)) throw new Error(`Unknown FX family: ${family}`);
  const path = new URL(`${families[family]}/${entryName}`, entryRoot);
  const names = collectRuntimeExportNames(path);
  const specifier = JSON.stringify(`@syndromatic/syncloudos/fx/${family}`);
  return `export * from ${specifier};\nimport * as family from ${specifier};\nimport { bindFXFamily } from ${JSON.stringify(runtimeImport)};\nconst bound = bindFXFamily(family, ${JSON.stringify(appID)});\n${names.map(name => `export const ${name} = bound.${name};`).join("\n")}\n`;
}
