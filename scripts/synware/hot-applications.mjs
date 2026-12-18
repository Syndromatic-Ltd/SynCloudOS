/*
 * SynCloudOS
 * Copyright Â© 2026 Syndromatic Ltd. All rights reserved.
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

/**
 * Hot reload for application modules (dev server only).
 *
 * A module that default-exports a class is made a hot-reload boundary: this
 * transform appends a call that registers the module's classes with the
 * runtime, together with a signature of each class's fields. The runtime
 * (`src/SynCloudOS/AppHosting/applicationHotReload.ts`) compares signatures between
 * two versions of the module: equal means live instances take the new class's
 * methods; different means that application relaunches.
 *
 * The signature covers what a method swap cannot repair: field declarations
 * and initialisers (static and instance, with their decorators), the
 * constructor, the `extends` clause and class decorators. A class with private
 * members (`#field`, `#method`) or a static block signs its whole source,
 * because the brand of a `#field` belongs to the class that declared it.
 */

import { createHash } from "node:crypto";
import ts from "typescript";

const runtimeSpecifier = "@syndromatic/syncloudos/sdk";
const boundaryExport = "NSEApplicationHotBoundary";
const sourceFilePattern = /\.(?:[cm]?[jt]sx?)$/u;

function parseModule(code) {
  const sf = ts.createSourceFile("module.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) return null;
  return sf;
}

const hash = (value) => createHash("sha1").update(value).digest("hex").slice(0, 16);

function hasModifier(node, kind) {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods?.some(mod => mod.kind === kind));
}

function decoratorsOf(node) {
  return ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
}

function superClassOf(node) {
  const clause = node.heritageClauses?.find(item => item.token === ts.SyntaxKind.ExtendsKeyword);
  return clause?.types?.[0]?.expression ?? null;
}

function sourceOf(sf, code, node) {
  return node ? code.slice(node.getStart(sf), node.getEnd()) : "";
}

function memberKey(sf, code, member) {
  if (!member.name) return "";
  if (ts.isComputedPropertyName(member.name)) return `[${sourceOf(sf, code, member.name.expression)}]`;
  return sourceOf(sf, code, member.name);
}

/** What a method swap cannot repair, as text. Methods are deliberately absent. */
function ownShape(sf, code, node) {
  const superExpr = superClassOf(node);
  const classDecorators = decoratorsOf(node);
  const parts = [`extends ${sourceOf(sf, code, superExpr)}`, ...classDecorators.map((decorator) => `@${sourceOf(sf, code, decorator.expression)}`)];
  const dependencies = [superExpr, ...classDecorators.map(decorator => decorator.expression)];
  let unswappable = false;
  for (const member of node.members) {
    if (member.name && ts.isPrivateIdentifier(member.name)) {
      unswappable = true;
      continue;
    }
    if (ts.isClassStaticBlockDeclaration(member)) {
      unswappable = true;
      continue;
    }
    const isStatic = hasModifier(member, ts.SyntaxKind.StaticKeyword);
    const memberDecorators = decoratorsOf(member);
    if (ts.isPropertyDeclaration(member)) {
      const isAccessor = hasModifier(member, ts.SyntaxKind.AccessorKeyword);
      parts.push(`${isStatic ? "static " : ""}${isAccessor ? "accessor " : ""}${memberDecorators.map((decorator) => `@${sourceOf(sf, code, decorator.expression)}`).join(" ")} ${memberKey(sf, code, member)} = ${sourceOf(sf, code, member.initializer)}`);
      dependencies.push(member.initializer, ...memberDecorators.map(decorator => decorator.expression));
    } else if (ts.isConstructorDeclaration(member)) {
      parts.push(sourceOf(sf, code, member));
      dependencies.push(member);
    } else if (ts.isMethodDeclaration(member)) {
      if (isStatic && memberKey(sf, code, member) === "viewDependencies") {
        parts.push(sourceOf(sf, code, member));
        dependencies.push(member);
      } else if (memberDecorators.length) {
        // Lifetimes and declaration options cannot be repaired by swapping the method body.
        parts.push(`${isStatic ? "static " : ""}method ${memberKey(sf, code, member)} ${memberDecorators.map(decorator => `@${sourceOf(sf, code, decorator.expression)}`).join(" ")}`);
        dependencies.push(...memberDecorators.map(decorator => decorator.expression));
      }
    } else if ((ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) && memberDecorators.length) {
      parts.push(`${isStatic ? "static " : ""}accessor ${memberKey(sf, code, member)} ${memberDecorators.map(decorator => `@${sourceOf(sf, code, decorator.expression)}`).join(" ")}`);
      dependencies.push(...memberDecorators.map(decorator => decorator.expression));
    }
  }
  return { text: parts.join("\n"), unswappable, dependencies };
}

/** Resource initializers may refer to a descriptor/helper declared beside the class. */
function resourceBindingText(sf, code, nodes, bindings) {
  const found = new Set();
  const scan = node => {
    if (!node) return;
    if (ts.isIdentifier(node) && bindings.has(node.text) && !found.has(node.text)) {
      found.add(node.text);
      scan(bindings.get(node.text));
    }
    ts.forEachChild(node, scan);
  };
  nodes.forEach(scan);
  return [...found].sort().map(name => `${name}: ${sourceOf(sf, code, bindings.get(name))}`).join("\n");
}

/**
 * The signature of each top-level class, keyed by binding name. A class's
 * signature includes that of its superclass when the superclass is declared in
 * the same module, since a field change there changes every subclass instance.
 */
function classSignatures(sf, code, classes, bindings) {
  const signatures = new Map();
  const visit = (name, active) => {
    if (signatures.has(name)) return signatures.get(name);
    const node = classes.get(name);
    const shape = ownShape(sf, code, node);
    const superExpr = superClassOf(node);
    const superName = superExpr && ts.isIdentifier(superExpr) ? superExpr.text : null;
    const inherited = superName && classes.has(superName) && !active.has(superName) ? visit(superName, new Set([...active, name])) : "";
    const signature = hash(`${shape.unswappable ? sourceOf(sf, code, node) : shape.text}\n${resourceBindingText(sf, code, shape.dependencies, bindings)}\n${inherited}`);
    signatures.set(name, signature);
    return signature;
  };
  for (const name of classes.keys()) visit(name, new Set());
  return signatures;
}

/**
 * Reads an application module: its default-exported class, every named
 * top-level class and their signatures. Returns null when the module does not
 * default-export a class that extends something.
 */
export function analyseApplicationModule(code) {
  if (!/export\s+default\s/u.test(code) || !/\bclass\b/u.test(code)) return null;
  const sf = parseModule(code);
  if (!sf) return null;
  const classes = new Map();
  const bindings = new Map();
  for (const statement of sf.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      classes.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const variable of statement.declarationList.declarations) {
        if (ts.isIdentifier(variable.name) && variable.initializer) {
          bindings.set(variable.name.text, variable.initializer);
        }
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      bindings.set(statement.name.text, statement);
    }
  }
  let defaultClass = null;
  const exportedClasses = new Set();
  for (const statement of sf.statements) {
    if (ts.isClassDeclaration(statement) && statement.name && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) defaultClass = statement.name.text;
      else exportedClasses.add(statement.name.text);
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      if (ts.isIdentifier(statement.expression) && classes.has(statement.expression.text)) {
        defaultClass = statement.expression.text;
      }
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const specifier of statement.exportClause.elements) {
        const local = specifier.propertyName ?? specifier.name;
        if (classes.has(local.text)) exportedClasses.add(specifier.name.text);
      }
    }
  }
  if (!defaultClass || !superClassOf(classes.get(defaultClass))) return null;
  const signatures = classSignatures(sf, code, classes, bindings);
  return { defaultClass, classes: [...classes.keys()], signatures, ignoredExports: ["default", ...exportedClasses] };
}

/** The code appended to an application module. */
function hotRegistrationCode(id, analysis) {
  const classEntries = analysis.classes.map((name) => `${JSON.stringify(name)}: ${name}`).join(", ");
  const signatureEntries = analysis.classes.map((name) => `${JSON.stringify(name)}: ${JSON.stringify(analysis.signatures.get(name))}`).join(", ");
  return `
import { registerApplicationHotModule as __nseRegisterApplicationHotModule, acceptApplicationHotUpdate as __nseAcceptApplicationHotUpdate } from ${JSON.stringify(runtimeSpecifier)};
__nseRegisterApplicationHotModule(import.meta.hot, { id: ${JSON.stringify(id)}, defaultClass: ${JSON.stringify(analysis.defaultClass)}, classes: { ${classEntries} }, signatures: { ${signatureEntries} }, ignoredExports: ${JSON.stringify(analysis.ignoredExports)}, refreshHost: globalThis });
/** Marks the module as a React Fast Refresh boundary: the classes it exports are not components, this export is. */
export function ${boundaryExport}() { return null; }
if (import.meta.hot) {
  import.meta.hot.accept((next) => __nseAcceptApplicationHotUpdate(import.meta.hot, next));
}
`;
}

/**
 * The hooks the Vite plugin adds for application hot reload: a transform that
 * registers application modules, and the test `handleHotUpdate` uses to leave
 * an application module's own update alone instead of reloading the page.
 */
export function createApplicationHotReload() {
  const hotModules = new Set();
  return {
    transform(code, id) {
      const file = id.split("?")[0];
      if (this.environment?.mode !== "dev" || this.environment.config?.consumer === "server") return null;
      if (!sourceFilePattern.test(file) || file.includes("/node_modules/") || file.includes("\\node_modules\\")) return null;
      hotModules.delete(file);
      const analysis = analyseApplicationModule(code);
      if (!analysis) return null;
      hotModules.add(file);
      return { code: code + hotRegistrationCode(file, analysis), map: null };
    },
    /** True when every module an update touches is an application module that takes its own update. */
    acceptsHotUpdate(context) {
      const modules = context?.modules ?? [];
      return modules.length > 0 && modules.every((module) => typeof module.file === "string" && hotModules.has(module.file));
    },
  };
}
