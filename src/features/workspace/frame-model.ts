import { createContext, useEffect, useState } from "react";

import type { Control } from "@/features/home/actions";
import { connectionStateText } from "@/shared/machines/text";

import type { WorkspaceSession } from "./session";
import { text } from "./text";

/** How much of a route's bottom the bar covers, which its content scrolls clear of. */
export const BarInset = createContext(0);

/**
 * How much of a route's top the header covers. iOS's routes run under the header, so a canvas
 * scrolls under its glass; Android's header sits above them, so this stays 0 there.
 */
export const HeaderInset = createContext(0);

/** How far above the bar the canvas starts to fade. */
const FADE_ABOVE = 24;

/**
 * The fade under the bar, over a canvas: clear `FADE_ABOVE` points above the bar's controls and
 * solid from their top edge down, so a tile's name and Close are gone before they reach the bar.
 * `bar` is the bar's inset, from the screen's bottom to the top of its controls. `solid` is the
 * part of `height`, nearest the bottom, that is opaque.
 */
export function barFade(bar: number): { height: number; solid: number } {
  const height = bar + FADE_ABOVE;
  return { height, solid: bar / height };
}

/** How long a Pane screen takes to cover the canvas as it comes on top: iOS's zoom, Android's push. */
const COVER = 500;

/**
 * Whether the canvas's fades show: over a Tab's canvas, and still while a Pane screen comes in
 * over it, until that screen covers it, so no tile shows under the bar on the way.
 */
export function useCanvasFade({
  view,
  tab,
  zoomed,
}: Pick<WorkspaceSession, "view" | "tab" | "zoomed">): boolean {
  const zooming = zoomed !== null;
  const [covering, setCovering] = useState(false);
  const [was, setWas] = useState(zooming);
  if (was !== zooming) {
    setWas(zooming);
    setCovering(zooming);
  }
  useEffect(() => {
    if (!covering) return;
    const timer = setTimeout(() => setCovering(false), COVER);
    return () => clearTimeout(timer);
  }, [covering]);
  return view.kind === "tabs" && tab !== null && tab.panes.length > 1 && (!zooming || covering);
}

/** The header's two lines. */
export type HeaderText = { title: string; subtitle: string | null };

/**
 * The Workspace over its Machine on the canvas, with the Machine's state while it is not
 * connected; the Pane over its Workspace on a Pane screen; and the split asked for, with what to
 * do next, while it waits for a Pane.
 */
export function headerText({
  view,
  zoomed,
  picking,
}: Pick<WorkspaceSession, "view" | "zoomed" | "picking">): HeaderText {
  if (picking !== null) {
    return {
      title: picking === "right" ? text.splitRight : text.splitDown,
      subtitle: text.tapPaneToSplit,
    };
  }
  if (zoomed !== null) return { title: zoomed.name, subtitle: view.workspace.name };
  const machine = view.machine.name;
  return {
    title: view.workspace.name,
    subtitle: view.kind === "tabs" ? machine : `${machine} · ${connectionStateText(view.state)}`,
  };
}

/** The header's More menu. */
export type MoreMenu = {
  splitRight: Control;
  splitDown: Control;
  /** On a Pane screen of a Tab with another Pane only. */
  closePane: Control | null;
  closeTab: Control;
};

/**
 * Split Right and Split Down split the Pane on screen. On a canvas of several Panes they ask for
 * the Pane to split first. Every action needs the Machine, and none acts on a Tab or Pane whose
 * close is under way.
 */
export function moreMenu({
  view,
  tab,
  zoomed,
  commands,
  split,
  pickSplit,
}: Pick<
  WorkspaceSession,
  "view" | "tab" | "zoomed" | "commands" | "split" | "pickSplit"
>): MoreMenu {
  const usable = view.kind === "tabs" && tab !== null && !commands.closing(tab.id);
  const only = tab?.panes.length === 1 ? tab.panes[0] : null;
  const source = zoomed ?? only;
  const splitTo = (side: "right" | "down"): Control => ({
    onPress: !usable
      ? undefined
      : source !== null
        ? () => split(source, side)
        : () => pickSplit(side),
  });
  return {
    splitRight: splitTo("right"),
    splitDown: splitTo("down"),
    closePane:
      zoomed !== null && tab !== null && tab.panes.length > 1
        ? {
            onPress:
              usable && !commands.closing(zoomed.id)
                ? () => commands.closePane(tab, zoomed)
                : undefined,
          }
        : null,
    closeTab: { onPress: usable ? () => commands.closeTab(tab) : undefined },
  };
}
