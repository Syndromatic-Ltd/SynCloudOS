// @vitest-environment jsdom
/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React, { createRef } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GroupedRow,
  GroupedRows,
  NSEArrayController,
  NSEButton,
  NSEImageView,
  NSELevelIndicator,
  NSEOutlineView,
  NSEPickerView,
  NSESegmentedControl,
  NSEStepper,
  NSETableView,
  NSETreeController,
  nseUnowned,
  type NSEPickerViewHandle,
} from "../../src/NSE/sdkPackageEntry";

afterEach(() => {
  cleanup();
});

describe("Phase 4 Beta 3 controls regressions", () => {
  it("#21 NSEPickerView supports multi-component rows, keyboard selection, and imperative handle", () => {
    const ref = createRef<NSEPickerViewHandle>();
    const onSelectRow = vi.fn();
    const { getAllByRole } = render(
      <NSEPickerView
        ref={ref}
        aria-label="Weight"
        defaultSelectedRows={[1, 0]}
        onSelectRow={onSelectRow}
        components={[
          { id: "kg", label: "Kilograms", rows: ["60", "65", "70", "75"], unit: "kg" },
          { id: "frac", label: "Fraction", rows: [".0", ".5"] },
        ]}
      />,
    );
    expect(ref.current?.selectedRow(0)).toBe(1);
    expect(ref.current?.selectedRow(1)).toBe(0);

    const spinbuttons = getAllByRole("spinbutton");
    expect(spinbuttons).toHaveLength(2);
    expect(spinbuttons[0]?.getAttribute("aria-valuetext")).toBe("65");

    fireEvent.keyDown(spinbuttons[0]!, { key: "ArrowDown" });
    expect(onSelectRow).toHaveBeenCalledWith(2, 0);
    expect(ref.current?.selectedRow(0)).toBe(2);

    fireEvent.keyDown(spinbuttons[1]!, { key: "End" });
    expect(onSelectRow).toHaveBeenCalledWith(1, 1);
    expect(ref.current?.selectedRow(1)).toBe(1);
  });

  it("#38 GroupedRow and GroupedRows are public and support expandable footer sections", () => {
    const onToggle = vi.fn();
    const { getByText, queryByText, rerender } = render(
      <GroupedRows title="Preferences" expanded={false} onToggle={onToggle} footer="Stored locally">
        <GroupedRow leading="Units" trailing="kg" />
      </GroupedRows>,
    );
    expect(queryByText("Units")).toBeNull();
    fireEvent.click(getByText("Preferences"));
    expect(onToggle).toHaveBeenCalledWith(true);
    rerender(
      <GroupedRows title="Preferences" expanded={true} onToggle={onToggle} footer="Stored locally">
        <GroupedRow leading="Units" trailing="kg" />
      </GroupedRows>,
    );
    expect(getByText("Units")).toBeTruthy();
    expect(getByText("Stored locally")).toBeTruthy();
  });

  it("#39/#41 NSEOutlineView supports drawsBackground={false} and content-sized viewportBlockSize", () => {
    interface Node { id: string; title: string; children?: Node[]; }
    const roots: Node[] = [{ id: "g1", title: "Push", children: [{ id: "e1", title: "Bench Press" }] }];
    const controller = new NSETreeController<Node, string>({
      id: "p4-outline",
      owner: nseUnowned,
      content: roots,
      getId: (item) => item.id,
      getChildren: (item) => item.children ?? [],
      withChildren: (item, children) => ({ ...item, children: [...children] }),
    });
    controller.expand("g1");
    const { container } = render(
      <NSEOutlineView
        aria-label="Workouts"
        controller={controller}
        labelForItem={(item) => item.title}
        selectionHighlightStyle="sourceList"
        drawsBackground={false}
        viewportBlockSize="content"
        delegate={{
          isGroupItem: (_id, item) => Boolean(item.children?.length),
        }}
      />,
    );
    const root = container.querySelector('[data-nse-control="outline-view"][role="tree"]') as HTMLElement;
    expect(root.getAttribute("data-nse-draws-background")).toBe("false");
    expect(root.style.overflow).toBe("visible");
    expect(root.textContent).toContain("Bench Press");
    controller.dispose();
  });

  it("#26 NSETableView supports rowMenu, trailingSwipeActions, and reorderable onMove", () => {
    const onDelete = vi.fn();
    const onMove = vi.fn();
    const items = [
      { id: "a", name: "Squat" },
      { id: "b", name: "Deadlift" },
    ];
    const controller = new NSEArrayController({
      id: "p4-table",
      owner: nseUnowned,
      content: items,
      getId: (row) => row.id,
    });
    const { container, getAllByRole, getByLabelText } = render(
      <NSETableView
        aria-label="Exercises"
        adapter={{ controller, idForItem: (row) => row.id, labelForItem: (row) => row.name }}
        viewportBlockSize="content"
        columns={[{ id: "name", title: "Exercise", value: (row) => row.name, width: { min: 80, ideal: 160, max: 300 } }]}
        rowMenu={(row) => [{ id: "del", title: `Delete ${row.name}`, onSelect: () => onDelete(row.id) }]}
        trailingSwipeActions={(row) => [{ id: "rm", title: "Remove", role: "destructive", onTrigger: () => onDelete(row.id) }]}
        reorderable
        onMove={onMove}
      />,
    );
    expect(container.querySelectorAll('[data-nse-part="row-menu"]')).toHaveLength(2);

    // Row menu click
    const menuTrigger = getAllByRole("button", { name: "Row Actions" })[0]!;
    fireEvent.click(menuTrigger);
    fireEvent.click(within(container).getByText("Delete Squat"));
    expect(onDelete).toHaveBeenCalledWith("a");

    // Trailing swipe action reveal on left swipe
    const firstRow = container.querySelector('[role="row"][data-nse-part="row"]') as HTMLElement;
    fireEvent.pointerDown(firstRow, { pointerId: 1, clientX: 200, clientY: 16 });
    fireEvent.pointerUp(firstRow, { pointerId: 1, clientX: 120, clientY: 16 });
    expect(container.querySelectorAll('[data-nse-part="swipe-actions"]')).toHaveLength(1);
    fireEvent.click(within(container).getByText("Remove"));
    expect(onDelete).toHaveBeenCalledTimes(2);

    // Reorderable keyboard Alt+ArrowDown reports onMove(0, 1)
    const grid = getByLabelText("Exercises");
    fireEvent.click(firstRow);
    fireEvent.keyDown(grid, { key: "ArrowDown", altKey: true });
    expect(onMove).toHaveBeenCalledWith(0, 1);

    controller.dispose();
  });

  it("#5 NSEImageView defaults controls to false", () => {
    const { container } = render(<NSEImageView src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Pixel" />);
    expect(container.querySelector('[data-nse-part="accessory"]')).toBeNull();
  });

  it("#12 NSELevelIndicator publishes --nse-level-segments in discrete mode", () => {
    const { container } = render(
      <NSELevelIndicator mode="discrete" value={4} minimum={0} maximum={5} warningValue={5} aria-label="Goal" />,
    );
    const meter = container.querySelector("meter") as HTMLElement;
    expect(meter.getAttribute("data-nse-type")).toBe("discrete");
    expect(meter.style.getPropertyValue("--nse-level-segments")).toBe("5");
  });

  it("#13 NSESegmentedControl forwards controlSize to texturedRounded child buttons", () => {
    const { container } = render(
      <NSESegmentedControl
        aria-label="Filters"
        segmentStyle="texturedRounded"
        controlSize="small"
        items={[
          { id: "a", label: "All" },
          { id: "b", label: "Mine" },
        ]}
        selection={{ mode: "select-any", selectedIds: new Set(["a"]) }}
        onSelectionChange={() => undefined}
      />,
    );
    const buttons = Array.from(container.querySelectorAll('[data-nse-control="button"]'));
    expect(buttons).toHaveLength(2);
    for (const btn of buttons) {
      expect(btn.getAttribute("data-nse-control-size")).toBe("small");
    }
  });

  it("#18 NSEStepper supports controlSize=\"large\" horizontal orientation with − | + controls", () => {
    const onValueChange = vi.fn();
    const { container } = render(
      <NSEStepper
        aria-label="Reps"
        controlSize="large"
        value={5}
        minimum={0}
        maximum={10}
        step={1}
        onValueChange={onValueChange}
      />,
    );
    const root = container.querySelector('[data-nse-control="stepper"]') as HTMLElement;
    expect(root.getAttribute("data-nse-control-size")).toBe("large");
    expect(root.getAttribute("data-nse-orientation")).toBe("horizontal");
    const buttons = Array.from(root.querySelectorAll("button"));
    expect(buttons.map(b => b.getAttribute("data-nse-part"))).toEqual(["decrement", "increment"]);
    fireEvent.click(buttons[1]!);
    expect(onValueChange).toHaveBeenCalledWith(6, "commit");
    fireEvent.click(buttons[0]!);
    expect(onValueChange).toHaveBeenCalledWith(4, "commit");
  });

  it("#28/#36 NSEButton supports alignment, isBordered={false}, and bezelStyle=\"inline\"", () => {
    const { container } = render(
      <>
        <NSEButton title="Skip" alignment="justified" image={<span>▸</span>} imagePosition="imageTrailing" />
        <NSEButton title="Strip" isBordered={false} />
        <NSEButton title="Inline" bezelStyle="inline" />
      </>,
    );
    const buttons = Array.from(container.querySelectorAll('[data-nse-control="button"]'));
    expect(buttons[0]?.getAttribute("data-nse-alignment")).toBe("justified");
    expect(buttons[1]?.getAttribute("data-nse-bordered")).toBe("false");
    expect(buttons[2]?.getAttribute("data-nse-bezel-style")).toBe("inline");
  });
});
