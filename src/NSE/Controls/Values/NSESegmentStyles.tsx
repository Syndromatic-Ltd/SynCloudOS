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

/**
 * @internal The cells NSESegmentedControl draws for its texturedRounded
 * segment style, on the markup the Atmo tool art is drawn on: the joined
 * tool-button band, and its radio strip for one-of-many text segments.
 */

import { nseControlHooks } from "../../Theme/contract/hooks";
import { useNSEThemeInteraction } from "../../Theme/contract/useThemeInteraction";
import { useContext, useId, useMemo, useState, type CSSProperties } from "react";
import { NSEMenu } from "../../Menus/NSEMenu";
import { MenuOverlay } from "../../Menus/MenuOverlay";
import { MenuView } from "../../Menus/MenuView";
import { useOptionalOverlayProvider } from "../../Overlays";
import { ActionResponderContext } from "../Core/useNSEControlAction";
import { NSEButton } from "../Buttons/NSEButton";
import { ToolButtonGroup } from "../Buttons/NSEButtonFamilies";
import { sizedControlStyle } from "../Core/nseControlsShared";
import { RadioGroup } from "../Fields/NSEFields";
import type { NSESegmentedControlProps, NSESegmentedItem, NSESegmentedSelection } from "./valueControlTypes";

/**
 * @internal Resolves each segment's action. A segment's own action sends its
 * own actionPayload (none when omitted); the control's shared action sends the
 * control's actionPayload, or the segment's id so the receiver can tell which
 * segment was pressed.
 */
export function useSegmentActions(props: NSESegmentedControlProps): readonly NSESegmentedItem[] {
  const hasActionPayload = Object.prototype.hasOwnProperty.call(props, "actionPayload");
  return useMemo(() => {
    if (props.action === undefined) return props.items;
    return props.items.map((item) => {
      if (item.commandId !== undefined || item.action !== undefined) return item;
      return { ...item, action: props.action, actionPayload: hasActionPayload ? props.actionPayload : item.id };
    });
  }, [props.items, props.action, props.actionPayload, hasActionPayload]);
}

export function selectedSegmentBezelStyle({ height, selectedSegmentBezelColour }: NSESegmentedControlProps): CSSProperties | undefined {
  const instance = selectedSegmentBezelColour === undefined
    ? undefined
    : { "--nse-selected-segment-bezel-colour": selectedSegmentBezelColour } as CSSProperties;
  return sizedControlStyle(instance, height, undefined);
}

function sizeAttribute(props: NSESegmentedControlProps): "small" | "custom" | undefined {
  return props.height !== undefined ? "custom" : props.controlSize === "small" ? "small" : undefined;
}

function itemName(item: NSESegmentedItem): string {
  return item.accessibleLabel ?? (typeof item.label === "string" ? item.label : item.id);
}

function selectOne(props: NSESegmentedControlProps, id: string) {
  if ((props.isEnabled === false) || props.readOnly) return;
  props.onSelectionChange?.({ ...props.selection, selectedIds: new Set([id]) } as NSESegmentedSelection);
}

/** Text segments that track one selection, in the textured radio strip (Atmo's small uppercase tool band). */
function TexturedRadioSegments({ props }: { readonly props: NSESegmentedControlProps }) {
  const theme = useNSEThemeInteraction<HTMLDivElement>(props.isEnabled !== false, true);
  const selected = props.items.find((item) => props.selection.selectedIds.has(item.id))?.id ?? "";
  return (
    <RadioGroup
      {...theme.events}
      {...nseControlHooks({ control: "segmented-control", enabled: props.isEnabled !== false, highlighted: theme.highlighted, hovered: theme.hovered, focused: theme.focused, variants: { "segment-style": "texturedRounded", "control-size": props.controlSize ?? "regular" } })}
      className={["nse-extended-radio-tool-button-group", props.className].filter(Boolean).join(" ")}
      label={props["aria-label"]}
      name={props.name}
      isEnabled={props.isEnabled !== false && !props.readOnly}
      data-size={sizeAttribute(props)}
      data-nse-height={props.height === undefined ? undefined : String(props.height)}
      data-segment-style="texturedRounded"
      data-nse-custom-bezel={props.selectedSegmentBezelColour === undefined ? undefined : "true"}
      style={selectedSegmentBezelStyle(props)}
      options={props.items.map((item) => ({
        value: item.id,
        label: item.label,
        disabled: (item.isEnabled === false),
        command: item.commandId ? { id: item.commandId, payload: { value: item.id } } : undefined,
      }))}
      value={selected}
      onValueChange={(id) => selectOne(props, id)}
    />
  );
}

/** Textured segments with images: the joined tool-button band. */
function TexturedSegments({ props }: { readonly props: NSESegmentedControlProps }) {
  const theme = useNSEThemeInteraction<HTMLDivElement>(props.isEnabled !== false, true);
  const { mode, selectedIds } = props.selection;
  const select = (id: string) => {
    if ((props.isEnabled === false) || props.readOnly) return;
    const ids = new Set(selectedIds);
    if (mode === "momentary") { ids.clear(); ids.add(id); }
    else if (mode === "select-one") { ids.clear(); ids.add(id); }
    else if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    props.onSelectionChange?.({ ...props.selection, selectedIds: ids } as NSESegmentedSelection);
  };
  const items = useSegmentActions(props);
  return (
    <ToolButtonGroup
      data-nse-part="content"
      {...theme.events}
      {...nseControlHooks({ control: "segmented-control", enabled: props.isEnabled !== false, highlighted: theme.highlighted, hovered: theme.hovered, focused: theme.focused, variants: { "segment-style": "texturedRounded", "control-size": props.controlSize ?? "regular" } })}
      label={props["aria-label"]}
      controlSize={props.controlSize}
      height={props.height}
      className={props.className}
      data-nse-custom-bezel={props.selectedSegmentBezelColour === undefined ? undefined : "true"}
      style={selectedSegmentBezelStyle(props)}
      data-segment-style="texturedRounded"
    >
      {items.map((item) => {
        if (item.menu instanceof NSEMenu) return <MenuSegment key={item.id} item={item} menu={item.menu} props={props} />;
        return (
          <NSEButton
            key={item.id}
            bezelStyle="texturedRounded"
            controlSize={props.controlSize}
            buttonType={mode === "momentary" ? "momentaryPushIn" : "pushOnPushOff"}
            title={item.image ? itemName(item) : item.label}
            image={item.image}
            imagePosition={item.image ? "imageOnly" : undefined}
            toolTip={item.toolTip}
            state={mode !== "momentary" && selectedIds.has(item.id) ? "on" : "off"}
            isEnabled={!((props.isEnabled === false) || props.readOnly || (item.isEnabled === false))}
            action={item.action}
            actionPayload={item.actionPayload}
            haptic={props.haptic}
            onClick={() => select(item.id)}
            style={item.width === undefined ? undefined : { boxSizing: "border-box", inlineSize: item.width, minInlineSize: item.width }}
          />
        );
      })}
    </ToolButtonGroup>
  );
}

/** A textured segment with a command menu (setMenu(_:forSegment:)): a pull-down that keeps its place in the group. */
function MenuSegment({ item, menu, props }: { readonly item: NSESegmentedItem; readonly menu: NSEMenu; readonly props: NSESegmentedControlProps }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const provider = useOptionalOverlayProvider();
  const nearestResponderId = useContext(ActionResponderContext);
  const baseId = `nse-segment-menu:${useId().replace(/:/g, "")}`;
  const parentResponderId = props.parentResponderId ?? nearestResponderId ?? provider?.defaultParentResponderId;
  if (!provider || !parentResponderId) throw new Error("A segment with a command menu needs an overlay host and a parent responder.");
  const disabled = (props.isEnabled === false) || props.readOnly || (item.isEnabled === false);
  return (
    <>
      <NSEButton
        ref={setAnchor}
        id={`${baseId}-button`}
        bezelStyle="texturedRounded"
        controlSize={props.controlSize}
        title={item.image ? itemName(item) : item.label}
        image={item.image}
        imagePosition={item.image ? "imageOnly" : undefined}
        toolTip={item.toolTip}
        isHighlighted={open}
        isEnabled={!disabled}
        haptic={props.haptic ?? "soft"}
        aria-haspopup="menu"
        data-nse-expanded={String(open)} aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        style={item.width === undefined ? undefined : { boxSizing: "border-box", inlineSize: item.width, minInlineSize: item.width }}
      />
      <MenuOverlay overlay={{ id: `${baseId}:overlay`, parentResponderId }} controller={menu} open={open} anchor={anchor} labelledBy={`${baseId}-button`} onOpenChange={setOpen}>
        <MenuView model={menu.model} controller={menu} open={open} labelledBy={`${baseId}-button`} onOpenChange={setOpen} initialFocus="first" />
      </MenuOverlay>
    </>
  );
}

/** @internal Textured segments; capsule segments are the rounded markup in their own type. */
export function TexturedSegmentCells(props: NSESegmentedControlProps) {
  if (props.selection.mode === "select-one" && props.items.every((item) => item.image === undefined)) {
    return <TexturedRadioSegments props={props} />;
  }
  return <TexturedSegments props={props} />;
}
