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

import { NSEData, type NSEDataConvertible } from "../../Foundation/NSEData";
import type { SynCloudOSRuntimeEnvironment } from "../Runtime/runtimeInstanceTypes";
import { DocumentSchemaError } from "./DocumentErrors";

export type DocumentLocation =
  | { readonly kind: "memory"; readonly namespace: string; readonly key: string }
  | { readonly kind: "indexed-db"; readonly database: string; readonly store: string; readonly key: string }
  | { readonly kind: "document-store"; readonly documentId: string }
  | { readonly kind: "remote"; readonly url: string };

export interface DocumentVersion {
  readonly id: string;
  readonly sequence: number;
  readonly savedAt: string;
  readonly etag: string;
}

export interface DocumentRecord<TSerialized = unknown> {
  readonly location: DocumentLocation;
  readonly typeId: string;
  readonly schemaVersion: number;
  readonly content: TSerialized;
  readonly version: DocumentVersion;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface DocumentCreationContext {
  readonly typeId: string;
}

export interface DocumentReadContext {
  readonly typeId: string;
  readonly schemaVersion: number;
}

export interface DocumentWriteContext {
  readonly typeId: string;
  readonly schemaVersion: number;
}

export type DocumentMigration = (value: never) => unknown;

export interface DocumentType<TModel, TSerialized = TModel> {
  readonly id: string;
  readonly displayName: string;
  readonly schemaVersion: number;
  readonly extensions: readonly string[];
  readonly mimeTypes: readonly string[];
  readonly creatingApplicationId?: string;
  readonly openingApplicationIds?: readonly string[];
  readonly capabilities: {
    readonly versions: boolean;
    readonly conflicts: boolean;
  };
  readonly requiredAdapterCapabilities?: readonly (
    | "versions"
    | "delete"
    | "watch"
    | "offline"
    | "atomicConditionalWrite"
  )[];
  readonly autosave:
    | "disabled"
    | "immediate"
    | { readonly mode: "debounced"; readonly delayMs: number };
  create(context: DocumentCreationContext): TModel;
  read(serialized: TSerialized, context: DocumentReadContext): TModel;
  /** NSDocument.read(from:ofType:): decodes an incoming file without assuming an encoding. */
  readFromData?(data: NSEData, context: DocumentReadContext): TModel | Promise<TModel>;
  write(model: TModel, context: DocumentWriteContext): TSerialized;
  validate(serialized: unknown): serialized is TSerialized;
  /** Optional authored-content policy for models containing synchronization metadata.
   * Callbacks are synchronous and pure; inputs are immutable. captureContent must
   * return a JSON value (or fingerprint) which compares by canonical JSON identity.
   * restoreContent merges historical authored content with current non-undoable
   * metadata, returning a valid model with the historical content identity.
   */
  readonly history?: {
    captureContent(model: Readonly<TModel>): unknown;
    restoreContent(historical: Readonly<TModel>, current: Readonly<TModel>): TModel;
  };
  readonly migrations?: Readonly<Record<number, DocumentMigration>>;
}

export interface DocumentTypeRegistration {
  dispose(): void;
}

export interface DocumentTypeAdmission {
  readonly type: DocumentType<unknown, unknown>;
  readonly generation: number;
}

/** Opaque runtime-owned reference to one mounted document generation.  The
 * lease is intentionally not a document close authority: observer/undo leases
 * only keep the document reachable while an owner lease represents the mount
 * that created or opened it. */
export interface DocumentReferenceLease {
  readonly documentId: string;
  readonly applicationId: string;
  readonly kind: "owner" | "observer";
  readonly generation: number;
}

export type DocumentState =
  | "loading"
  | "clean"
  | "dirty"
  | "saving"
  | "conflicted"
  | "read-only"
  | "deleted"
  | "closing"
  | "closed";

export interface DocumentWindowAssociation {
  readonly windowControllerId: string;
  readonly role: "primary" | "secondary" | "inspector";
}

export type DocumentCloseReason =
  | "user"
  | "window-control"
  | "window-command"
  | "parent-close"
  | "application-quit"
  | "session-replacement"
  | "runtime-dispose";

export interface DocumentCloseReviewRequest {
  readonly documentId: string;
  readonly displayName: string;
  readonly reason: DocumentCloseReason;
  readonly hasRecoverableAutosave: boolean;
  readonly signal?: AbortSignal;
}

export type DocumentCloseReviewDecision = "save" | "discard" | "cancel";

export interface DocumentCloseReviewer {
  review(request: DocumentCloseReviewRequest): Promise<DocumentCloseReviewDecision>;
}

export interface DocumentConflict<TModel> {
  readonly base: DocumentRecord<unknown> | null;
  readonly localModel: TModel;
  readonly remote: DocumentRecord<unknown> | null;
  readonly remoteState?: "deleted" | "read-only";
  readonly detectedAt: string;
}

export type DocumentConflictResolution<TModel> =
  | { readonly kind: "use-local"; readonly expectedRemoteVersion: DocumentVersion }
  | { readonly kind: "use-remote" }
  | { readonly kind: "recreate" }
  | {
      readonly kind: "merge";
      readonly model: TModel;
      readonly expectedRemoteVersion: DocumentVersion;
    };

export interface DocumentConflictReviewRequest {
  readonly documentId: string;
  readonly displayName: string;
  readonly conflict: DocumentConflict<unknown>;
  readonly availableDecisions: readonly ("use-local" | "use-remote" | "recreate" | "merge" | "cancel")[];
}

export type DocumentConflictReviewDecision<TModel = unknown> =
  | { readonly kind: "use-local"; readonly expectedRemoteVersion: DocumentVersion }
  | { readonly kind: "use-remote" }
  | { readonly kind: "recreate" }
  | { readonly kind: "merge"; readonly model: TModel; readonly expectedRemoteVersion: DocumentVersion }
  | { readonly kind: "cancel" };

export interface DocumentConflictReviewer {
  review(request: DocumentConflictReviewRequest): Promise<DocumentConflictReviewDecision>;
}

export type DocumentRuntimeEnvironment = Pick<
  SynCloudOSRuntimeEnvironment,
  "now" | "randomUUID" | "setTimeout" | "clearTimeout"
>;

export interface SaveDocumentOptions {
  readonly reason: "explicit" | "autosave" | "close" | "conflict-resolution";
  readonly signal?: AbortSignal;
}

/** Exact runtime-local authority for one application membership mutation. */
export interface ApplicationSessionMutationTicket {
  readonly applicationId: string;
  readonly epoch: number;
  readonly token: string;
}

/** Exact runtime-local lease which freezes one application's document/window membership. */
export interface ApplicationSessionCloseLease {
  readonly applicationId: string;
  readonly epoch: number;
  readonly token: string;
}

export interface NewDocumentRequest<TModel> {
  readonly documentId?: string;
  readonly typeId: string;
  readonly location?: DocumentLocation;
  readonly applicationId?: string;
  readonly initialModel?: TModel;
  readonly activate?: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Kernel-owned semantic role of a document. Only the projection creation
 * path may mint `"projection"`; every other construction path yields
 * `"standard"`. The marker is immutable for the life of the document and is
 * never accepted from restoration input, snapshots, or caller requests.
 */
export type DocumentKind = "standard" | "projection";

/**
 * Creation request for a read-only, non-dirty projection document. There is
 * deliberately no location (projections are never saved) and no kind field
 * (the path itself is the declaration).
 */
export interface NewProjectionDocumentRequest<TModel> {
  readonly documentId?: string;
  readonly typeId: string;
  readonly applicationId?: string;
  readonly initialModel: TModel;
  readonly activate?: boolean;
  readonly signal?: AbortSignal;
}

export interface OpenDocumentContentsRequest {
  readonly typeId: string;
  readonly withContentsOf: Blob;
  readonly applicationId: string;
  readonly activate?: boolean;
  readonly signal?: AbortSignal;
}

export interface OpenDocumentRequest {
  readonly documentId?: string;
  readonly typeId: string;
  readonly location: DocumentLocation;
  readonly applicationId?: string;
  readonly activate?: boolean;
  readonly signal?: AbortSignal;
}

export type DocumentImportSource =
  | { readonly kind: "text"; readonly text: string; readonly mediaType: string }
  | { readonly kind: "bytes"; readonly bytes: NSEDataConvertible; readonly mediaType: string };

export interface ImportDocumentRequest<TSerialized> {
  readonly typeId: string;
  readonly source: DocumentImportSource;
  readonly decode: (
    source: DocumentImportSource,
    context: DocumentReadContext,
  ) => TSerialized | Promise<TSerialized>;
  readonly destination: DocumentLocation;
  readonly applicationId?: string;
  readonly activate?: boolean;
  readonly signal?: AbortSignal;
}

export type DocumentDestinationConflictPolicy =
  | { readonly kind: "fail-if-exists" }
  | { readonly kind: "replace"; readonly expectedVersion: DocumentVersion };

export interface SaveAsDocumentRequest {
  readonly documentId: string;
  readonly destination: DocumentLocation;
  readonly conflict?: DocumentDestinationConflictPolicy;
  readonly signal?: AbortSignal;
}

export interface SaveAsDocumentResult {
  readonly documentId: string;
  readonly previousLocation: DocumentLocation | null;
  readonly location: DocumentLocation;
  readonly version: DocumentVersion;
}

export interface MoveDocumentRequest extends SaveAsDocumentRequest {
  readonly expectedSourceVersion: DocumentVersion;
}

export type MoveDocumentResult =
  | (SaveAsDocumentResult & { readonly outcome: "moved" })
  | (SaveAsDocumentResult & {
      readonly outcome: "copied-source-retained";
      readonly sourceRemovalError: import("./DocumentErrors").DocumentError;
    });

export interface RecentDocument {
  readonly id: string;
  readonly typeId: string;
  readonly location: DocumentLocation;
  readonly lastOpenedAt: string;
}

export type DocumentCloseResult =
  | { readonly outcome: "closed"; readonly documentId: string }
  | { readonly outcome: "cancelled"; readonly documentId: string }
  | { readonly outcome: "refused"; readonly documentId: string; readonly reason: DocumentCloseRefusalReason };

export type DocumentCloseRefusalReason = "presentation-coordinator-unavailable" | "storage-transaction-unavailable" | "editing-refused" | "editing-revoked";

export type DocumentClosePreparation =
  | { readonly status: "cancelled"; readonly documentId: string }
  | { readonly status: "refused"; readonly documentId: string; readonly reason: DocumentCloseRefusalReason }
  | {
      readonly status: "ready";
      readonly token: string;
      readonly documentId: string;
      readonly reason: DocumentCloseReason;
      readonly dirtyRevision: number;
      readonly decision: "clean" | "save" | "discard";
      readonly saveTarget:
        | { readonly kind: "current-location" }
        | { readonly kind: "save-as"; readonly destination: DocumentLocation; readonly conflict?: DocumentDestinationConflictPolicy }
        | null;
    };

export interface DocumentPresentationCloseRequest {
  readonly documentId: string;
  readonly associations: readonly DocumentWindowAssociation[];
  readonly reason: DocumentCloseReason;
  readonly signal?: AbortSignal;
}

export type DocumentPresentationClosePreparation =
  | { readonly status: "cancelled"; readonly reason: string }
  | { readonly status: "ready"; readonly token: string; readonly documentId: string; readonly associationIds: readonly string[] };

export interface DocumentPresentationCloseSetRequest {
  readonly documents: readonly {
    readonly documentId: string;
    readonly associations: readonly DocumentWindowAssociation[];
  }[];
  /** Optional complete presentation roots selected by the presentation owner.
   * This lets an application close reserve non-document ancestors together
   * with the selected document presentations. */
  readonly presentationRootIds?: readonly string[];
  readonly reason: DocumentCloseReason;
  readonly signal?: AbortSignal;
}

export type DocumentPresentationCloseSetPreparation =
  | { readonly status: "cancelled"; readonly reason: string }
  | {
      readonly status: "ready";
      readonly token: string;
      readonly documentIds: readonly string[];
      readonly associationIdsByDocument: Readonly<Record<string, readonly string[]>>;
    };

export type DocumentCloseSetPreparation =
  | { readonly status: "cancelled"; readonly documentId: string }
  | { readonly status: "refused"; readonly documentId: string; readonly reason: DocumentCloseRefusalReason }
  | {
      readonly status: "ready";
      readonly token: string;
      readonly documentIds: readonly string[];
      readonly reason: DocumentCloseReason;
    };

export type CloseAllDocumentsResult =
  | { readonly outcome: "closed"; readonly closedDocumentIds: readonly string[] }
  | {
      readonly outcome: "cancelled";
      readonly cancelledDocumentId: string;
      readonly closedDocumentIds: readonly string[];
      readonly remainingDocumentIds: readonly string[];
    }
  | {
      readonly outcome: "refused";
      readonly refusedDocumentId: string;
      readonly reason: DocumentCloseRefusalReason;
      readonly closedDocumentIds: readonly [];
      readonly remainingDocumentIds: readonly string[];
    };

export interface DocumentCloseReviewerRegistration { dispose(): void }
export interface DocumentConflictReviewerRegistration { dispose(): void }
export interface DocumentSaveDestinationProviderRegistration { dispose(): void }
export interface DocumentPresentationCloseCoordinatorRegistration { dispose(): void }

export interface DocumentSaveDestinationProvider {
  chooseDestination(request: {
    readonly documentId: string;
    readonly displayName: string;
    readonly currentLocation: DocumentLocation | null;
    readonly reason: "save" | "save-as" | "move";
    readonly signal?: AbortSignal;
  }): Promise<{ readonly destination: DocumentLocation; readonly conflict?: DocumentDestinationConflictPolicy } | null>;
}

function requireNonEmpty(value: string, field: string): string {
  if (!value.trim()) throw new TypeError(`${field} must not be empty.`);
  return value;
}

export function canonicalDocumentLocation(location: DocumentLocation): string {
  switch (location.kind) {
    case "memory":
      return JSON.stringify(["memory", requireNonEmpty(location.namespace, "namespace"), requireNonEmpty(location.key, "key")]);
    case "indexed-db":
      return JSON.stringify([
        "indexed-db",
        requireNonEmpty(location.database, "database"),
        requireNonEmpty(location.store, "store"),
        requireNonEmpty(location.key, "key"),
      ]);
    case "document-store":
      return JSON.stringify(["document-store", requireNonEmpty(location.documentId, "documentId")]);
    case "remote": {
      const url = new URL(location.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new TypeError("Remote document locations require an HTTP(S) URL.");
      }
      url.hash = "";
      return JSON.stringify(["remote", url.href]);
    }
  }
}

export function documentVersionsEqual(
  left: DocumentVersion | null,
  right: DocumentVersion | null,
): boolean {
  return left === right || Boolean(
    left && right && left.id === right.id && left.sequence === right.sequence &&
    left.savedAt === right.savedAt && left.etag === right.etag,
  );
}

export interface DocumentValueLimits {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxBytes?: number;
}

const defaultDocumentValueLimits = Object.freeze({ maxDepth: 64, maxNodes: 100_000, maxBytes: 4 * 1024 * 1024 });
const sharedDocumentTextEncoder = new TextEncoder();

interface VerifiedDocNodeMeta {
  readonly nodes: number;
  readonly height: number;
  readonly bytes: number;
}
const verifiedDocumentNodes = new WeakMap<object, VerifiedDocNodeMeta>();

function jsonDocStringByteLength(text: string): number {
  let bytes = 2;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || (code >= 0x08 && code <= 0x0d && code !== 0x0b)) bytes += 2;
    else if (code < 0x20) bytes += 6;
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i += 1; } else bytes += 6;
    } else if (code >= 0xd800 && code <= 0xdfff) bytes += 6;
    else bytes += 3;
  }
  return bytes;
}

function failDocumentValue(typeId: string, message: string): never {
  throw new DocumentSchemaError(typeId, message);
}

function canonicalizeAndFreezeDocumentValue<T>(
  value: T,
  typeId = "document.value",
  limits: DocumentValueLimits = {},
): T {
  const maxDepth = limits.maxDepth ?? defaultDocumentValueLimits.maxDepth;
  const maxNodes = limits.maxNodes ?? defaultDocumentValueLimits.maxNodes;
  const maxBytes = limits.maxBytes ?? defaultDocumentValueLimits.maxBytes;
  if (value !== null && typeof value === "object") {
    const rootMeta = verifiedDocumentNodes.get(value as object);
    if (rootMeta && rootMeta.nodes <= maxNodes && rootMeta.height <= maxDepth && rootMeta.bytes <= maxBytes) {
      return value;
    }
  }
  const seen = new Set<object>();
  let totalNodes = 0;
  let totalBytes = 0;
  const visit = (candidate: unknown, depth: number): { value: unknown; nodes: number; height: number; bytes: number } => {
    if (depth > maxDepth) failDocumentValue(typeId, `Document value exceeds the ${maxDepth} level depth limit.`);
    if (candidate === null || typeof candidate === "string" || typeof candidate === "boolean") {
      totalNodes += 1;
      if (totalNodes > maxNodes) failDocumentValue(typeId, `Document value exceeds the ${maxNodes} node limit.`);
      const bytes = candidate === null ? 4 : typeof candidate === "boolean" ? (candidate ? 4 : 5) : jsonDocStringByteLength(candidate);
      totalBytes += bytes;
      if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
      return { value: candidate, nodes: 1, height: 0, bytes };
    }
    if (typeof candidate === "number") {
      if (!Number.isFinite(candidate)) failDocumentValue(typeId, "Document numbers must be finite.");
      if (Object.is(candidate, -0)) failDocumentValue(typeId, "Document numbers must not use negative zero.");
      totalNodes += 1;
      if (totalNodes > maxNodes) failDocumentValue(typeId, `Document value exceeds the ${maxNodes} node limit.`);
      const bytes = String(candidate).length;
      totalBytes += bytes;
      if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
      return { value: candidate, nodes: 1, height: 0, bytes };
    }
    if (typeof candidate !== "object") failDocumentValue(typeId, "Document values must contain only JSON data.");
    const cached = verifiedDocumentNodes.get(candidate);
    if (cached) {
      totalNodes += cached.nodes;
      if (totalNodes > maxNodes) failDocumentValue(typeId, `Document value exceeds the ${maxNodes} node limit.`);
      if (depth + cached.height > maxDepth) failDocumentValue(typeId, `Document value exceeds the ${maxDepth} level depth limit.`);
      totalBytes += cached.bytes;
      if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
      return { value: candidate, nodes: cached.nodes, height: cached.height, bytes: cached.bytes };
    }
    totalNodes += 1;
    if (totalNodes > maxNodes) failDocumentValue(typeId, `Document value exceeds the ${maxNodes} node limit.`);
    if (seen.has(candidate)) failDocumentValue(typeId, "Document values must be acyclic.");
    seen.add(candidate);
    let result: object;
    let subNodes = 1;
    let maxChildHeight = 0;
    let subBytes = 2;
    totalBytes += 2;
    if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
    if (Array.isArray(candidate)) {
      if (candidate.length > maxNodes) {
        failDocumentValue(typeId, `Document array exceeds the ${maxNodes} element limit.`);
      }
      const len = candidate.length;
      const entries = new Array<unknown>(len);
      for (let index = 0; index < len; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(candidate, String(index));
        if (!descriptor) failDocumentValue(typeId, "Document arrays must not be sparse.");
        if (!("value" in descriptor) || !descriptor.enumerable) {
          failDocumentValue(typeId, "Document arrays must use enumerable data properties.");
        }
        if (index > 0) {
          subBytes += 1;
          totalBytes += 1;
          if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
        }
        const child = visit(descriptor.value, depth + 1);
        entries[index] = child.value;
        subNodes += child.nodes;
        if (child.height + 1 > maxChildHeight) maxChildHeight = child.height + 1;
        subBytes += child.bytes;
      }
      const ownKeys = Reflect.ownKeys(candidate);
      if (ownKeys.length !== len + 1) {
        for (const key of ownKeys) {
          if (key === "length") continue;
          if (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= len) {
            failDocumentValue(typeId, "Document arrays must contain only indexed JSON elements.");
          }
        }
      }
      result = Object.freeze(entries);
    } else {
      const prototype = Object.getPrototypeOf(candidate);
      if (prototype !== Object.prototype && prototype !== null) {
        failDocumentValue(typeId, "Document values must use plain JSON objects; Map, Set, Date, Blob and class instances are unsupported.");
      }
      const descriptors = Object.getOwnPropertyDescriptors(candidate);
      const keys = Reflect.ownKeys(candidate);
      if (keys.some((key) => typeof key !== "string")) {
        failDocumentValue(typeId, "Document objects must not contain symbol properties.");
      }
      const sortedKeys = (keys as string[]).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
      const out: Record<string, unknown> = {};
      for (let i = 0; i < sortedKeys.length; i += 1) {
        const key = sortedKeys[i]!;
        const descriptor = descriptors[key]!;
        if (!("value" in descriptor) || !descriptor.enumerable) {
          failDocumentValue(typeId, "Document values must use enumerable data properties, not accessors.");
        }
        const keyOverhead = jsonDocStringByteLength(key) + 1 + (i > 0 ? 1 : 0);
        subBytes += keyOverhead;
        totalBytes += keyOverhead;
        if (totalBytes > maxBytes) failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
        const child = visit(descriptor.value, depth + 1);
        out[key] = child.value;
        subNodes += child.nodes;
        if (child.height + 1 > maxChildHeight) maxChildHeight = child.height + 1;
        subBytes += child.bytes;
      }
      result = Object.freeze(out);
    }
    seen.delete(candidate);
    verifiedDocumentNodes.set(result, { nodes: subNodes, height: maxChildHeight, bytes: subBytes });
    return { value: result, nodes: subNodes, height: maxChildHeight, bytes: subBytes };
  };
  return visit(value, 0).value as T;
}

export function canonicalDocumentJson(
  value: unknown,
  typeId = "document.value",
  limits: DocumentValueLimits = {},
): string {
  const maxBytes = limits.maxBytes ?? defaultDocumentValueLimits.maxBytes;
  const frozen = canonicalizeAndFreezeDocumentValue(value, typeId, limits);
  const json = JSON.stringify(frozen);
  if (sharedDocumentTextEncoder.encode(json).byteLength > maxBytes) {
    failDocumentValue(typeId, `Document value exceeds the ${maxBytes} byte limit.`);
  }
  return json;
}

export function immutableDocumentValue<T>(value: T, typeId = "document.value"): T {
  return canonicalizeAndFreezeDocumentValue(value, typeId);
}
