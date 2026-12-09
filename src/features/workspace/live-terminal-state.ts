import { use, useCallback, useEffect, useState, type RefObject } from "react";

import type { TerminalFind, TerminalHandle, TerminalState } from "@/modules/terminal";

import { LiveTerminals, type TerminalControls } from "./frame-model";
import { coverDue, NO_WATCH, terminalCover, typedUnsent, watched } from "./terminal-state";

/** The live terminals the routes show, by Pane, as they tell the header through `LiveTerminals`. */
export function useLiveTerminals() {
  const [terminals, setTerminals] = useState<ReadonlyMap<string, TerminalControls>>(
    () => new Map(),
  );
  const register = useCallback((paneId: string, controls: TerminalControls | null) => {
    setTerminals((last) => {
      const next = new Map(last);
      if (controls === null) next.delete(paneId);
      else next.set(paneId, controls);
      return next;
    });
  }, []);
  return [terminals, register] as const;
}

/**
 * Gives the header's More menu Paste and Find on the terminal of `paneId`, `terminal`, with what
 * they need: whether its Terminal Session is live and the pasteboard has text. On Android, the
 * header shows Find while it is open, with what it found.
 */
export function useMenuControls(paneId: string, terminal: RefObject<TerminalHandle | null>) {
  const register = use(LiveTerminals);
  const [live, setLive] = useState({ pane: paneId, live: false });
  const [pasteable, setPasteable] = useState(false);
  // Each Pane gets a terminal view of its own, which starts with no upload and tells only of
  // changes, so the view showing another Pane starts this over.
  const [uploading, setUploading] = useState({ pane: paneId, uploading: false });
  if (uploading.pane !== paneId) setUploading({ pane: paneId, uploading: false });
  const isUploading = uploading.pane === paneId && uploading.uploading;
  const [find, setFind] = useState<{ pane: string; find: TerminalFind }>({
    pane: paneId,
    find: { open: false },
  });
  const isLive = live.pane === paneId && live.live;
  const found = find.pane === paneId && find.find.open ? find.find : null;
  const matches = found?.matches ?? null;
  const current = found?.current;
  useEffect(() => {
    register(paneId, {
      live: isLive,
      pasteable,
      paste: () => void terminal.current?.paste(),
      find: () => void terminal.current?.find(),
      finding:
        matches === null
          ? null
          : {
              matches,
              current,
              query: (query) => void terminal.current?.findQuery(query),
              step: (step) => void terminal.current?.findStep(step),
              close: () => void terminal.current?.closeFind(),
            },
      cancelUpload: isUploading ? () => void terminal.current?.cancelUpload() : null,
    });
    return () => register(paneId, null);
  }, [register, paneId, isLive, pasteable, terminal, matches, current, isUploading]);
  return {
    cancelUpload: isUploading ? () => void terminal.current?.cancelUpload() : null,
    onState: ({ nativeEvent }: { nativeEvent: TerminalState }) =>
      setLive({ pane: paneId, live: nativeEvent.state === "live" }),
    onPasteboard: ({ nativeEvent }: { nativeEvent: { text: boolean } }) =>
      setPasteable(nativeEvent.text),
    onFind: ({ nativeEvent }: { nativeEvent: TerminalFind }) =>
      setFind({ pane: paneId, find: nativeEvent }),
    onUpload: ({ nativeEvent }: { nativeEvent: { uploading: boolean } }) =>
      setUploading({ pane: paneId, uploading: nativeEvent.uploading }),
  };
}

/** What covers the terminal of `paneId` now, and the terminal's events that change it. */
export function useTerminalCover(paneId: string) {
  const [watch, setWatch] = useState({ pane: paneId, watch: NO_WATCH });
  const [now, setNow] = useState(0);
  const current = watch.pane === paneId ? watch.watch : NO_WATCH;
  const due = coverDue(current, now);
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due]);
  return {
    shown: terminalCover(current, now),
    onState: ({ nativeEvent }: { nativeEvent: TerminalState }) => {
      const at = Date.now();
      setNow(at);
      setWatch((last) => ({
        pane: paneId,
        watch: watched(last.pane === paneId ? last.watch : NO_WATCH, nativeEvent, at),
      }));
    },
    onUnsent: () =>
      setWatch((last) =>
        last.pane === paneId ? { ...last, watch: typedUnsent(last.watch) } : last,
      ),
  };
}
