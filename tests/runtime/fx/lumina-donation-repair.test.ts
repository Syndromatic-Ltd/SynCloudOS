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

import { describe, expect, it } from "vitest";
import type { LUFXIndexBackend, LUFXIndexBackendMutation } from "../../../src/FX/LuminaFX/LUFXIndexBackend";
import { LUFXSearchableItem, type LUFXSearchableItemJSON } from "../../../src/FX/LuminaFX/LUFXSearchableItem";
import { LuminaEligibilityRegistry } from "../../../src/SynCloudOS/LuminaFX/LuminaEligibility";
import { LuminaIndexService } from "../../../src/SynCloudOS/LuminaFX/LuminaIndexService";
import type { LuminaDonationCheckpoint, LuminaDonationSourceRecord } from "../../../src/SynCloudOS/LuminaFX/LuminaDonationCoordinator";
import { LUFXHostService } from "../../../src/SynCloudOS/LuminaFX/LUFXHostService";
import type { SynCloudOSPolicySubject } from "../../../src/SynCloudOS/ConfigurationProfiles/policyTypes";

const owner = "com.example.notes";
const domain = "notes.entry";

/** A device's two stores: the index, with the durable backend's mutation-replay rules, and the donation
 * checkpoint. Browsers may clear either one without the other. */
function device() {
  const items = new Map<string, LUFXSearchableItemJSON>();
  const mutations = new Map<string, string>();
  const state = { checkpoint: null as LuminaDonationCheckpoint | null, revision: 0, snapshots: 0, mutations: 0 };
  const backend = (): LUFXIndexBackend => ({
    async mutate(mutation: LUFXIndexBackendMutation) {
      const fingerprint = JSON.stringify(mutation);
      const prior = mutations.get(mutation.mutationId);
      if (prior !== undefined && prior !== fingerprint) throw new DOMException("Lumina mutation ID was replayed with a different payload.", "InvalidStateError");
      if (prior === undefined) {
        mutations.set(mutation.mutationId, fingerprint);
        state.mutations += 1; state.revision += 1;
        if (mutation.kind === "upsert") items.set(mutation.item.id, mutation.item);
        else if (mutation.kind === "delete") items.delete(mutation.itemId);
      }
      return { mutationId: mutation.mutationId, checkpoint: { generation: state.revision, revision: state.revision }, replayed: prior !== undefined };
    },
    async snapshot() {
      state.snapshots += 1;
      return { state: "ready" as const, schemaVersion: 1, checkpoint: { generation: state.revision, revision: state.revision }, items: [...items.values()] };
    },
    dispose() {},
  });
  return { items, mutations, state, backend };
}

/** One page load on that device. */
function launch(store: ReturnType<typeof device>, notes: () => Readonly<Record<string, string>>, sequence = 2) {
  const indexes = new LuminaIndexService({ create: () => store.backend() });
  const eligibility = new LuminaEligibilityRegistry(() => 1_000);
  const subject: SynCloudOSPolicySubject = { user: { id: "tester", displayName: "Tester" }, role: "user", capabilities: [], isAuthenticated: true };
  const host = new LUFXHostService({
    runtimeId: "runtime", indexes, eligibility,
    policy: { getCurrentSubject: () => subject, authorise: () => ({ allowed: true }) },
    subscribeState: () => () => {},
    apps: { getApp: () => null },
    routes: { getAppForRoute: () => null, openRoute: () => null },
    presentationSettlements: { get: () => null },
    randomUUID: () => "uuid",
  });
  host.registerDomain({ ownerAppId: owner, domain, destinationAppId: owner, routeName: "notes.entry", resolve: async () => ({ pathname: "/notes" }) });
  const coordinator = host.createDonationCoordinator<string>({
    ownerAppId: owner, domain,
    checkpointStore: { load: () => store.state.checkpoint, save: (checkpoint) => { store.state.checkpoint = structuredClone(checkpoint); } },
    readSource: async () => Object.entries(notes()).map(([id, value]) => ({ id, revision: `r${sequence}`, sequence, value })),
    project: (record: LuminaDonationSourceRecord<string>) => ({
      item: new LUFXSearchableItem({
        id: record.id, domain, contentType: "note", title: record.value, revision: record.revision, visibility: "eligible-donation",
        activation: { version: 1, kind: "named-route", routeName: "notes.entry", parameters: { id: record.id } },
      }),
      eligibility: { eligible: true },
    }),
    now: () => 1_000,
  });
  const search = async (text: string) => (await host.queryOwnedEligible(owner, { text })).results.map(({ item }) => item.id);
  return { host, coordinator, eligibility, search };
}

describe("Lumina donations when the index and its checkpoint part ways", () => {
  it("donates again when the browser has cleared the index but kept the checkpoint", async () => {
    const store = device(), notes = () => ({ a: "Brushed aluminium", b: "Stitched linen" });
    await launch(store, notes).coordinator.reconcile();
    store.items.clear(); store.mutations.clear();
    const next = launch(store, notes);
    await next.coordinator.reconcile();
    expect(await next.search("aluminium")).toEqual(["a"]);
    expect(await next.search("linen")).toEqual(["b"]);
  });

  it("donates again when only the items were lost and their mutations are still recorded", async () => {
    const store = device(), notes = () => ({ a: "Brushed aluminium", b: "Stitched linen" });
    await launch(store, notes).coordinator.reconcile();
    store.items.delete("a");
    const next = launch(store, notes);
    await next.coordinator.reconcile();
    expect(await Promise.all([next.search("aluminium"), next.search("brushed")])).toEqual([["a"], ["a"]]);
  });

  it("replaces an old index when the checkpoint was cleared and the source restarted at the same revision", async () => {
    const store = device();
    await launch(store, () => ({ a: "Old copy" })).coordinator.reconcile();
    store.state.checkpoint = null;
    const next = launch(store, () => ({ a: "New copy" }));
    await expect(next.coordinator.reconcile()).resolves.toMatchObject({ upserted: 1 });
    expect(await next.search("new")).toEqual(["a"]);
    expect(await next.search("old")).toEqual([]);
  });

  it("leaves a matching index alone: no index session at launch and no repair for a query", async () => {
    const store = device(), notes = () => ({ a: "Brushed aluminium" });
    await launch(store, notes).coordinator.reconcile();
    const before = { ...store.state };
    const next = launch(store, notes);
    await next.coordinator.reconcile();
    expect(store.state).toEqual(before);
    expect(await next.search("nothing")).toEqual([]);
    expect(store.state).toMatchObject({ snapshots: before.snapshots + 1, mutations: before.mutations });
  });

  it("tries one repair for an item its source cannot supply, then answers without it", async () => {
    const store = device();
    const next = launch(store, () => ({ a: "Brushed aluminium" }));
    await next.coordinator.reconcile();
    next.host.setEligibility({ ownerAppId: owner, domain, itemId: "ghost", revision: "r1", eligible: true });
    expect(await next.search("aluminium")).toEqual(["a"]);
    const settled = store.state.snapshots;
    expect(await next.search("aluminium")).toEqual(["a"]);
    expect(store.state.snapshots).toBe(settled + 1);
  });
});
