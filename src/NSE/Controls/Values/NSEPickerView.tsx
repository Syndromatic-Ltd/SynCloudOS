/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { AFXSpringAnimation } from "../../../FX/AnimationFX/AFXSpringAnimation";
import { useNSEAnimationEnvironment } from "../../Animation/NSEAnimationEnvironment";
import type { NSEBinding, NSEBindingSnapshot } from "../../Bindings";
import { useNSEControlFeedback } from "../Core/nseControlsShared";
import "./nse-picker-view.css";

const DEFAULT_ROW_HEIGHT = 40;
const DEFAULT_VISIBLE_ROWS = 5;
const DRUM_ROW_DEGREES = 19;
const DRUM_WINDOW = 4;

export interface NSEPickerViewRow {
  readonly id?: string;
  readonly label: ReactNode;
  readonly spokenLabel?: string;
  readonly value?: string | number;
  readonly isEnabled?: boolean;
}

export interface NSEPickerViewComponent {
  readonly id: string;
  /** Accessible name announced for this wheel column (e.g. `"Weight"`, `"Reps"`). */
  readonly label: string;
  /** Optional unit label rendered on the glass lens at the trailing edge of this column (e.g. `"kg"`). */
  readonly unit?: ReactNode;
  readonly rows: readonly (string | NSEPickerViewRow)[];
  readonly width?: number | string;
  readonly alignment?: "leading" | "center" | "trailing";
}

export interface NSEPickerViewHandle {
  selectedRow(inComponent: number): number;
  selectRow(row: number, inComponent: number, animated?: boolean): void;
}

export interface NSEPickerViewDetentEvent {
  readonly component: number;
  readonly row: number;
  readonly kind: "tick" | "land";
}

export interface NSEPickerViewProps {
  readonly components: readonly NSEPickerViewComponent[];
  /** Controlled selected row indices per component. */
  readonly selectedRows?: readonly number[];
  /** Uncontrolled initial selected row indices per component. */
  readonly defaultSelectedRows?: readonly number[];
  /** Two-way binding shorthand for a single-component picker (`components.length === 1`). */
  readonly binding?: NSEBinding<number>;
  /** Called whenever a column's selected row changes. */
  readonly onSelectRow?: (row: number, component: number) => void;
  /** Called with the full array of selected row indices whenever any column changes. */
  readonly onSelectionChange?: (selectedRows: readonly number[]) => void;
  /** Optional callback invoked as rows cross the lens (`"tick"`) or settle (`"land"`). */
  readonly onDetent?: (event: NSEPickerViewDetentEvent) => void;
  /** Height of one row slot in CSS pixels. Defaults to 40. */
  readonly rowHeight?: number;
  /** Number of rows visible vertically in the well. Defaults to 5. */
  readonly visibleRows?: number;
  readonly isEnabled?: boolean;
  readonly "aria-label"?: string;
  readonly className?: string;
  readonly style?: CSSProperties;
}

interface NormalizedRow {
  readonly key: string;
  readonly label: ReactNode;
  readonly spoken: string;
  readonly isEnabled: boolean;
}

function normalizeRows(rows: readonly (string | NSEPickerViewRow)[]): readonly NormalizedRow[] {
  return rows.map((row, index) => {
    if (typeof row === "string") {
      return { key: `${index}:${row}`, label: row, spoken: row, isEnabled: true };
    }
    const spoken = row.spokenLabel
      ?? (typeof row.label === "string" || typeof row.label === "number" ? String(row.label) : row.value !== undefined ? String(row.value) : `Row ${index + 1}`);
    return {
      key: row.id ?? `${index}:${spoken}`,
      label: row.label,
      spoken,
      isEnabled: row.isEnabled !== false,
    };
  });
}

function clampRow(row: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(row)));
}

function nearestEnabledRow(rows: readonly NormalizedRow[], target: number): number {
  if (!rows.length) return 0;
  const clamped = clampRow(target, rows.length);
  if (rows[clamped]?.isEnabled) return clamped;
  for (let delta = 1; delta < rows.length; delta += 1) {
    if (clamped + delta < rows.length && rows[clamped + delta]?.isEnabled) return clamped + delta;
    if (clamped - delta >= 0 && rows[clamped - delta]?.isEnabled) return clamped - delta;
  }
  return clamped;
}

function rubberBand(distance: number, limit = 1.6): number {
  if (distance <= 0) return 0;
  return limit * (1 - 1 / ((distance * 0.55) / limit + 1));
}

function velocityOf(samples: readonly { t: number; offset: number }[]): number {
  if (samples.length < 2) return 0;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const dt = Math.max(0.008, (last.t - first.t) / 1000);
  return Math.max(-24, Math.min(24, (last.offset - first.offset) / dt));
}

function settleIndex(offset: number, rowsPerSec: number, count: number): number {
  if (count <= 0) return 0;
  // Project brief deceleration (~0.18s) matching a light cylindrical drum.
  const projected = offset + rowsPerSec * 0.18;
  return clampRow(projected, count);
}

function cylinderTransform(offset: number, radius: number): string {
  return `translateZ(${-radius.toFixed(2)}px) rotateX(${(offset * DRUM_ROW_DEGREES).toFixed(3)}deg)`;
}

interface PickerColumnProps {
  readonly componentIndex: number;
  readonly component: NSEPickerViewComponent;
  readonly rows: readonly NormalizedRow[];
  readonly selectedIndex: number;
  readonly rowHeight: number;
  readonly radius: number;
  readonly isEnabled: boolean;
  readonly reducedMotion: boolean;
  readonly onCommitRow: (row: number) => void;
  readonly onDetent?: (event: NSEPickerViewDetentEvent) => void;
  readonly registerController: (index: number, api: { select: (row: number, animated: boolean) => void } | null) => void;
}

function PickerColumn({
  componentIndex,
  component,
  rows,
  selectedIndex,
  rowHeight,
  radius,
  isEnabled,
  reducedMotion,
  onCommitRow,
  onDetent,
  registerController,
}: PickerColumnProps) {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const cylinderRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(selectedIndex);
  const frameRef = useRef<number | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startOffset: number; samples: { t: number; offset: number }[] } | null>(null);
  const wheelCarryRef = useRef(0);
  const lastTickMsRef = useRef(Number.NEGATIVE_INFINITY);
  const [windowCentre, setWindowCentre] = useState(selectedIndex);
  const { triggerNSEControlHaptic } = useNSEControlFeedback();

  const stopMotion = useCallback(() => {
    if (frameRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const emitDetent = useCallback((row: number, kind: "tick" | "land") => {
    const now = performance.now();
    if (kind === "tick" && now - lastTickMsRef.current < 28) return;
    lastTickMsRef.current = now;
    onDetent?.({ component: componentIndex, row, kind });
    void triggerNSEControlHaptic(kind === "tick" ? "selection" : "soft");
  }, [componentIndex, onDetent, triggerNSEControlHaptic]);

  const applyOffset = useCallback((nextOffset: number, triggerTick: boolean) => {
    offsetRef.current = nextOffset;
    if (cylinderRef.current) {
      cylinderRef.current.style.transform = cylinderTransform(nextOffset, radius);
    }
    const nextCentre = clampRow(nextOffset, rows.length);
    setWindowCentre(prev => {
      if (prev !== nextCentre) {
        if (triggerTick) emitDetent(nextCentre, "tick");
        return nextCentre;
      }
      return prev;
    });
  }, [emitDetent, radius, rows.length]);

  const settleTo = useCallback((targetRaw: number, rowsPerSec: number, animated: boolean) => {
    stopMotion();
    const target = nearestEnabledRow(rows, targetRaw);
    if (target !== selectedIndex) {
      onCommitRow(target);
    }
    const from = offsetRef.current;
    const distance = Math.abs(target - from);
    if (!animated || reducedMotion || (distance < 0.001 && Math.abs(rowsPerSec) < 0.05) || typeof requestAnimationFrame !== "function") {
      applyOffset(target, false);
      return;
    }
    const outOfRange = from < 0 || from > rows.length - 1;
    const direction = target >= from ? 1 : -1;
    // AFXSpringAnimation.initialVelocity is progress per second towards `to`.
    const progressVelocity = distance > 0.01
      ? Math.max(-16, Math.min(16, (rowsPerSec * direction) / distance))
      : 0;
    const spring = new AFXSpringAnimation({
      targetId: `nse-picker.${component.id}`,
      keyPath: "opacity",
      from,
      to: target,
      initialVelocity: progressVelocity,
      perceptualDuration: outOfRange ? 0.36 : 0.45,
      bounce: 0,
    });
    const started = performance.now();
    const settleAfter = Math.max(0.16, Math.min(0.85, spring.settlingDuration));
    const step = (now: number) => {
      const t = (now - started) / 1000;
      if (t >= settleAfter) {
        frameRef.current = null;
        applyOffset(target, false);
        emitDetent(target, "land");
        return;
      }
      const sample = spring.sample(t);
      applyOffset(typeof sample === "number" ? sample : target, true);
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [applyOffset, component.id, emitDetent, onCommitRow, reducedMotion, rows, selectedIndex, stopMotion]);

  // Keep drum aligned when controlled selectedIndex changes externally.
  useEffect(() => {
    if (dragRef.current) return;
    if (Math.abs(offsetRef.current - selectedIndex) > 0.01) {
      applyOffset(selectedIndex, false);
    }
  }, [applyOffset, selectedIndex]);

  useEffect(() => {
    registerController(componentIndex, {
      select: (row: number, animated: boolean) => settleTo(row, 0, animated),
    });
    return () => {
      stopMotion();
      registerController(componentIndex, null);
    };
  }, [componentIndex, registerController, settleTo, stopMotion]);

  // Prevent touch scroll containers (like stack sheets) from stealing vertical drum drags.
  useEffect(() => {
    const el = wheelRef.current;
    if (!el) return undefined;
    const blockTouchScroll = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
    };
    el.addEventListener("touchmove", blockTouchScroll, { passive: false });
    return () => el.removeEventListener("touchmove", blockTouchScroll);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isEnabled || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.stopPropagation();
    stopMotion();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startOffset: offsetRef.current,
      samples: [{ t: event.timeStamp || performance.now(), offset: offsetRef.current }],
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    let next = drag.startOffset - (event.clientY - drag.startY) / rowHeight;
    const max = Math.max(0, rows.length - 1);
    if (next < 0) next = -rubberBand(-next);
    else if (next > max) next = max + rubberBand(next - max);
    applyOffset(next, true);
    drag.samples.push({ t: event.timeStamp || performance.now(), offset: next });
    if (drag.samples.length > 6) drag.samples.shift();
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const moved = Math.abs(event.clientY - drag.startY);
    if (moved < 4) {
      const rect = event.currentTarget.getBoundingClientRect();
      const fromLens = event.clientY - (rect.top + rect.height / 2);
      if (Math.abs(fromLens) > rowHeight / 2) {
        settleTo(selectedIndex + Math.round(fromLens / rowHeight), 0, true);
      } else {
        settleTo(selectedIndex, 0, true);
      }
      return;
    }
    const velocity = velocityOf(drag.samples);
    settleTo(settleIndex(offsetRef.current, velocity, rows.length), velocity, true);
  };

  const onPointerCancel = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    settleTo(Math.round(offsetRef.current), 0, true);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isEnabled || !rows.length) return;
    let delta: number | null = null;
    let absolute: number | null = null;
    if (event.key === "ArrowUp") delta = -1;
    else if (event.key === "ArrowDown") delta = 1;
    else if (event.key === "PageUp") delta = -5;
    else if (event.key === "PageDown") delta = 5;
    else if (event.key === "Home") absolute = 0;
    else if (event.key === "End") absolute = rows.length - 1;
    else return;
    event.preventDefault();
    const target = absolute !== null ? absolute : selectedIndex + delta!;
    settleTo(target, 0, true);
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!isEnabled || !rows.length) return;
    event.preventDefault();
    wheelCarryRef.current += event.deltaMode === 1 ? event.deltaY * rowHeight : event.deltaY;
    const step = Math.trunc(wheelCarryRef.current / rowHeight);
    if (step === 0) return;
    wheelCarryRef.current -= step * rowHeight;
    settleTo(selectedIndex + step, 0, true);
  };

  const visible: ReactNode[] = [];
  const start = Math.max(0, windowCentre - DRUM_WINDOW);
  const end = Math.min(rows.length - 1, windowCentre + DRUM_WINDOW);
  for (let i = start; i <= end; i += 1) {
    const row = rows[i]!;
    visible.push(
      <div
        key={row.key}
        className="nse-picker-view-row"
        data-nse-part="row"
        data-nse-selected={i === selectedIndex ? "" : undefined}
        data-nse-enabled={row.isEnabled ? undefined : "false"}
        style={{ transform: `rotateX(${-i * DRUM_ROW_DEGREES}deg) translateZ(${radius.toFixed(2)}px)` }}
      >
        {row.label}
      </div>,
    );
  }

  const currentRow = rows[selectedIndex];
  const columnStyle: CSSProperties | undefined = component.width !== undefined
    ? { flex: `0 0 ${typeof component.width === "number" ? `${component.width}px` : component.width}` }
    : undefined;

  return (
    <div
      className="nse-picker-view-column"
      data-nse-part="column"
      data-column-id={component.id}
      data-alignment={component.alignment ?? "center"}
      style={columnStyle}
    >
      <div
        ref={wheelRef}
        className="nse-picker-view-wheel"
        data-nse-part="wheel"
        role="spinbutton"
        tabIndex={isEnabled ? 0 : -1}
        aria-label={component.label}
        aria-disabled={!isEnabled || undefined}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, rows.length - 1)}
        aria-valuenow={selectedIndex}
        aria-valuetext={currentRow?.spoken ?? ""}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
        onWheel={onWheel}
      >
        <div className="nse-picker-view-fade">
          <div
            ref={cylinderRef}
            className="nse-picker-view-cylinder"
            style={{ transform: cylinderTransform(offsetRef.current, radius) }}
          >
            {visible}
          </div>
        </div>
      </div>
      {component.unit !== undefined && component.unit !== null ? (
        <span className="nse-picker-view-unit" data-nse-part="label" aria-hidden="true">
          {component.unit}
        </span>
      ) : null}
    </div>
  );
}

/**
 * First-class AppKit/UIKit-style multi-component 3D wheel picker (`UIPickerView` / `NSDatePicker` wheel) (#21).
 * Renders cylindrical rotating wheels inside an Atmo-themed recessed housing with a translucent
 * selection lens, spring-physics drag & flick snapping, wheel/keyboard support, and HapticsFX detents.
 */
export const NSEPickerView = forwardRef<NSEPickerViewHandle, NSEPickerViewProps>(function NSEPickerView(
  {
    components,
    selectedRows,
    defaultSelectedRows,
    binding,
    onSelectRow,
    onSelectionChange,
    onDetent,
    rowHeight = DEFAULT_ROW_HEIGHT,
    visibleRows = DEFAULT_VISIBLE_ROWS,
    isEnabled = true,
    "aria-label": ariaLabel = "Picker",
    className,
    style,
  },
  ref,
) {
  const { reducedMotion } = useNSEAnimationEnvironment();
  const bindingSnapshot = useSyncExternalStore<NSEBindingSnapshot<number> | null>(
    useCallback((listener) => (binding ? binding.subscribe(listener) : () => undefined), [binding]),
    useCallback(() => (binding ? binding.getSnapshot() : null), [binding]),
    useCallback(() => (binding ? binding.getSnapshot() : null), [binding]),
  );
  const boundValue = bindingSnapshot && bindingSnapshot.value.kind === "value" ? bindingSnapshot.value.value : undefined;
  const normalizedComponents = components.map(component => ({
    component,
    rows: normalizeRows(component.rows),
  }));

  const [internalSelected, setInternalSelected] = useState<number[]>(() =>
    normalizedComponents.map((entry, idx) =>
      nearestEnabledRow(entry.rows, defaultSelectedRows?.[idx] ?? selectedRows?.[idx] ?? (idx === 0 ? boundValue ?? 0 : 0)),
    ),
  );

  const resolvedSelected = normalizedComponents.map((entry, idx) => {
    const raw = binding && idx === 0 && boundValue !== undefined
      ? boundValue
      : selectedRows !== undefined
        ? (selectedRows[idx] ?? 0)
        : (internalSelected[idx] ?? 0);
    return clampRow(raw, entry.rows.length);
  });

  const resolvedRef = useRef(resolvedSelected);
  resolvedRef.current = resolvedSelected;

  const columnControllersRef = useRef<Array<{ select: (row: number, animated: boolean) => void } | null>>([]);
  const registerController = useCallback((index: number, api: { select: (row: number, animated: boolean) => void } | null) => {
    columnControllersRef.current[index] = api;
  }, []);

  const commitRow = useCallback((componentIndex: number, nextRow: number) => {
    const nextAll = resolvedRef.current.map((current, idx) => (idx === componentIndex ? nextRow : current));
    if (selectedRows === undefined && !binding) {
      setInternalSelected(nextAll);
    }
    if (binding && componentIndex === 0) {
      void binding.beginEditing().commit(nextRow);
    }
    onSelectRow?.(nextRow, componentIndex);
    onSelectionChange?.(nextAll);
  }, [binding, onSelectRow, onSelectionChange, selectedRows]);

  useImperativeHandle(ref, () => ({
    selectedRow(inComponent: number): number {
      return resolvedRef.current[inComponent] ?? 0;
    },
    selectRow(row: number, inComponent: number, animated = true): void {
      const entry = normalizedComponents[inComponent];
      if (!entry) return;
      const target = nearestEnabledRow(entry.rows, row);
      const api = columnControllersRef.current[inComponent];
      if (api) api.select(target, animated);
      else commitRow(inComponent, target);
    },
  }), [commitRow, normalizedComponents]);

  const radius = rowHeight / (2 * Math.tan(((DRUM_ROW_DEGREES / 2) * Math.PI) / 180));
  const totalHeight = Math.round(rowHeight * Math.max(3, visibleRows));

  return (
    <div
      className={["nse-picker-view", className].filter(Boolean).join(" ")}
      role="group"
      aria-label={ariaLabel}
      data-nse-control="picker-view"
      data-nse-part="background"
      data-nse-enabled={isEnabled ? undefined : "false"}
      style={{
        "--nse-picker-row-height": `${rowHeight}px`,
        "--nse-picker-height": `${totalHeight}px`,
        ...style,
      } as CSSProperties}
    >
      <div className="nse-picker-view-well" data-nse-part="well">
        {normalizedComponents.map((entry, idx) => (
          <Fragment key={entry.component.id}>
            {idx > 0 ? <span className="nse-picker-view-separator" data-nse-part="separator" aria-hidden="true" /> : null}
            <PickerColumn
              componentIndex={idx}
              component={entry.component}
              rows={entry.rows}
              selectedIndex={resolvedSelected[idx] ?? 0}
              rowHeight={rowHeight}
              radius={radius}
              isEnabled={isEnabled}
              reducedMotion={reducedMotion}
              onCommitRow={(row) => commitRow(idx, row)}
              onDetent={onDetent}
              registerController={registerController}
            />
          </Fragment>
        ))}
        <span className="nse-picker-view-shade" data-nse-part="effects" aria-hidden="true" />
        <span className="nse-picker-view-lens" data-nse-part="lens" aria-hidden="true" />
      </div>
    </div>
  );
});
