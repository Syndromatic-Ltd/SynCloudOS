// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createAFXRenderServer } from "../../src/SynCloudOS/WindowServer";

describe("WindowServer AFXRenderServer and AFXDOMRenderer", () => {
  it("batches monotonic AFXTransactions with dirty-bit skipping, pooled nodes, direct Text.nodeValue and 2-phase flush", () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const server = createAFXRenderServer({ backend: "dom", rootElement: root });

    const h1 = server.allocateLayer();
    const h2 = server.allocateLayer();
    server.beginTransaction();
    server.enqueue({ kind: "create-layer", handle: h1, tag: "div", layoutMode: "positioned" });
    server.enqueue({ kind: "reparent-layer", handle: h1, parent: null });
    server.enqueue({ kind: "update-geometry", handle: h1, width: 320, height: 240, zIndex: 1 });
    server.enqueue({ kind: "update-appearance", handle: h1, opacity: 1, cornerRadius: 12, cornerCurve: "continuous" });
    server.enqueue({ kind: "create-layer", handle: h2, tag: "span", layoutMode: "flow" });
    server.enqueue({ kind: "reparent-layer", handle: h2, parent: h1 });
    server.enqueue({ kind: "update-text", handle: h2, text: "Hello WindowServer" });
    const tx1 = server.commitTransaction(16);
    expect(tx1?.txSeq).toBe(1);

    const el1 = server.dom!.getElement(h1)!;
    const el2 = server.dom!.getElement(h2)!;
    expect(el1.style.contain).toBe("layout style paint");
    expect(el1.style.willChange).toBe("");
    const textNode = el2.firstChild as Text;
    expect(textNode.nodeType).toBe(Node.TEXT_NODE);
    expect(textNode.nodeValue).toBe("Hello WindowServer");

    // Mutate text: same Text node instance must be mutated in-place.
    server.enqueue({ kind: "update-text", handle: h2, text: "Updated In Place" });
    expect(el2.firstChild).toBe(textNode);
    expect(textNode.nodeValue).toBe("Updated In Place");

    // Redundant style updates must be skipped by dirty-bit shadow state.
    const beforeWrites = server.dom!.metrics().styleWrites;
    server.beginTransaction();
    server.enqueue({ kind: "update-geometry", handle: h1, width: 320, height: 240, zIndex: 1 });
    server.enqueue({ kind: "update-appearance", handle: h1, opacity: 1, cornerRadius: 12, cornerCurve: "continuous" });
    server.enqueue({ kind: "update-text", handle: h2, text: "Updated In Place" });
    const tx2 = server.commitTransaction(32);
    expect(tx2?.txSeq).toBe(3);
    expect(server.dom!.metrics().styleWrites).toBe(beforeWrites);
    expect(server.dom!.metrics().skippedStyleWrites).toBeGreaterThanOrEqual(7);

    // 2-phase measure -> mutate ordering guarantee.
    const order: string[] = [];
    server.dom!.enqueueMutate(() => order.push("mutate-1"));
    server.dom!.enqueueMeasure(() => order.push("measure-1"));
    server.dom!.enqueueMutate(() => order.push("mutate-2"));
    server.dom!.enqueueMeasure(() => order.push("measure-2"));
    server.flushFrame();
    expect(order).toEqual(["measure-1", "measure-2", "mutate-1", "mutate-2"]);

    // Backdrop filter pauses during transition and restores on settle.
    server.enqueue({ kind: "update-effect", handle: h1, backdropFilter: "blur(16px)", inTransition: true });
    expect(el1.style.backdropFilter).toBe("none");
    server.enqueue({ kind: "update-effect", handle: h1, backdropFilter: "blur(16px)", inTransition: false });
    expect(el1.style.backdropFilter).toBe("blur(16px)");

    // Destroy returns element to pool and next create reuses it.
    server.enqueue({ kind: "destroy-layer", handle: h2 });
    server.releaseLayer(h2);
    const h3 = server.allocateLayer();
    server.enqueue({ kind: "create-layer", handle: h3, tag: "span", layoutMode: "flow" });
    expect(server.dom!.metrics().pool.reused).toBeGreaterThanOrEqual(1);

    server.dispose();
    root.remove();
  });

  it("supports switching the exact same AFXTransaction protocol onto the WebGPU backend", () => {
    const server = createAFXRenderServer({ backend: "webgpu" });
    const h = server.allocateLayer();
    server.beginTransaction();
    server.enqueue({ kind: "create-layer", handle: h });
    server.enqueue({ kind: "update-transform", handle: h, transform: [10, 20, 0], animating: true });
    const tx = server.commitTransaction(16);
    expect(tx?.txSeq).toBe(1);
    expect(server.webgpu!.metrics().committedTransactions).toBe(1);
    expect(server.webgpu!.metrics().appliedCommands).toBe(2);
    server.dispose();
  });
});
