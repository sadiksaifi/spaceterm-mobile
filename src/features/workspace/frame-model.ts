import { createContext } from "react";

import type { Control } from "@/features/home/actions";
import type { Pane } from "@/shared/machines/model";
import { connectionStateText } from "@/shared/machines/text";

import type { WorkspaceSession } from "./session";
import { text } from "./text";

/** How much of a route's bottom the bar covers, which its content scrolls clear of. */
export const BarInset = createContext(0);

/**
 * Android: the height of the page under the top app bar, which a Pane's live terminal fills. A
 * tile, its page made smaller, stretches its rows as the terminal's would on it.
 */
export const PageHeight = createContext(0);

/**
 * How much of a route's top the header covers. iOS's routes run under the header, so a canvas
 * scrolls under its glass; Android's header sits above them, so this stays 0 there.
 */
export const HeaderInset = createContext(0);

/**
 * The header's inset on iOS, from the safe area the frame's own provider reports, `own`, and the
 * one around it, `status`. The provider starts with the safe area around it and learns its own,
 * with the header in it, some frames into the screen's way in. Until then the header counts as
 * `lastBar`, the system bar's height under the status bar as measured last, so the routes are
 * laid out in their place from the first frame.
 */
export function headerInset(status: number, own: number, lastBar: number) {
  return own > status ? { inset: own, bar: own - status } : { inset: status + lastBar, bar: null };
}

/** What the header's More menu does to a Pane's live terminal. */
export type TerminalControls = {
  /** Whether it shows a live Terminal Session, which takes what is typed. */
  live: boolean;
  /** Whether the pasteboard has text to paste. */
  pasteable: boolean;
  paste: () => void;
  find: () => void;
  /** Terminal Find while it is open on Android, where its field is the top app bar's. */
  finding: TerminalFinding | null;
};

/** Terminal Find, open, with what it found and what the top app bar's field and buttons do. */
export type TerminalFinding = {
  matches: number;
  /** The current match's place among them, from 1, once a step selected one. */
  current?: number;
  query: (query: string) => void;
  step: (step: "next" | "previous") => void;
  close: () => void;
};

/** Tells the header of the live terminal of a Pane, `null` once it goes. */
export const LiveTerminals = createContext<
  (paneId: string, controls: TerminalControls | null) => void
>(() => {});

/** The header's two lines. */
export type HeaderText = { title: string; subtitle: string | null };

/**
 * The Workspace over its Machine on the canvas, with the Machine's state while it is not
 * connected; the Pane over its Workspace on a Pane screen; and the split asked for, with what to
 * do next, while it waits for a Pane. A Workspace its Machine has yet to list has no name, so the
 * Machine is named over its state. A Workspace picked in the Workspaces sheet is named once its
 * content starts in: until then the header says what it said, `headerLeft`.
 */
export function headerText({
  view,
  named,
  picking,
  headerLeft = null,
}: Pick<WorkspaceSession, "view" | "named" | "picking"> & {
  headerLeft?: HeaderText | null;
}): HeaderText {
  if (headerLeft !== null) return headerLeft;
  if (picking !== null) {
    return {
      title: picking === "right" ? text.splitRight : text.splitDown,
      subtitle: text.tapPaneToSplit,
    };
  }
  if (named !== null) return { title: named.name, subtitle: view.workspace.name };
  const machine = view.machine.name;
  if (view.kind === "unreachable" && view.workspace.name === "") {
    return { title: machine, subtitle: connectionStateText(view.state) };
  }
  return {
    title: view.workspace.name,
    subtitle: view.kind === "tabs" ? machine : `${machine} · ${connectionStateText(view.state)}`,
  };
}

/** The header's More menu. */
export type MoreMenu = {
  /** Paste and Find, for the live terminal on the whole page only. */
  paste: Control | null;
  find: Control | null;
  splitRight: Control;
  splitDown: Control;
  /** On a Pane screen of a Tab with another Pane only. */
  closePane: Control | null;
  closeTab: Control;
};

/**
 * Close Pane for `pane` of the selected Tab, as the More menu closes it, absent while it cannot be
 * asked for. The Tab's last Pane closes the Tab, or asks to Kill Workspace.
 */
export function closePaneAction(
  { view, tab, commands }: Pick<WorkspaceSession, "view" | "tab" | "commands">,
  pane: Pane,
): (() => void) | undefined {
  const usable =
    view.kind === "tabs" &&
    tab !== null &&
    tab.panes.some((each) => each.id === pane.id) &&
    !commands.closing(tab.id) &&
    !commands.closing(pane.id);
  return usable ? () => commands.closePane(tab, pane) : undefined;
}

/**
 * Split Right and Split Down split the Pane on screen, while it can be split. On a canvas of
 * several Panes they ask for the Pane to split first. Every action needs the Machine, and none
 * acts on a Tab or Pane whose close is under way. Paste and Find act on `terminal`, the live
 * terminal on the whole page, while its Terminal Session is live; Paste needs text to paste too.
 */
export function moreMenu(
  {
    view,
    tab,
    only,
    zoomed,
    commands,
    canSplit,
    split,
    pickSplit,
  }: Pick<
    WorkspaceSession,
    "view" | "tab" | "only" | "zoomed" | "commands" | "canSplit" | "split" | "pickSplit"
  >,
  terminal: TerminalControls | null = null,
): MoreMenu {
  const usable = view.kind === "tabs" && tab !== null && !commands.closing(tab.id);
  const source = zoomed ?? only;
  const splitTo = (side: "right" | "down"): Control => ({
    onPress:
      source !== null
        ? canSplit(source)
          ? () => split(source, side)
          : undefined
        : usable
          ? () => pickSplit(side)
          : undefined,
  });
  return {
    paste: terminal && {
      onPress: terminal.live && terminal.pasteable ? terminal.paste : undefined,
    },
    find: terminal && { onPress: terminal.live ? terminal.find : undefined },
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
