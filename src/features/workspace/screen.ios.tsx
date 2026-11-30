import { Host } from "@expo/ui";
import { Button, Image, Text, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  background,
  buttonStyle,
  clipShape,
  contentShape,
  disabled,
  font,
  frame,
  glassEffect,
  lineLimit,
  padding,
  shapes,
  strokeBorder,
} from "@expo/ui/swift-ui/modifiers";
import { Link } from "expo-router";
import { use } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Unreachable } from "@/features/home/components/ios/states/unreachable";
import type { SplitSide } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";

import { CANVAS } from "./canvas";
import { CanvasView, splitHalf, type TileProps } from "./components/canvas-view";
import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { BarInset, HeaderInset } from "./frame-model";
import type ScreenContract from "./screen";
import type { WorkspaceSession } from "./session";
import { useTerminalColors } from "./terminal";
import { text } from "./text";

/** The tile's metrics from the mockups. */
const CORNER = 16;
const CLOSE_SIZE = 30;
const CLOSE_INSET = 8;
/** The snapshot text in a tile, a little larger than a Home card's. */
const TILE_SCALE = 1.2;

/**
 * The selected Tab: a Tab of one Pane as its snapshot, filling the space between the bars; a Tab
 * of several as the canvas of their tiles; or the Machine's state while it is not connected.
 */
export default function CanvasScreen({ session }: { session: WorkspaceSession }) {
  const { view, tab } = session;
  const inset = use(BarInset);
  const header = use(HeaderInset);
  if (view.kind === "unreachable") {
    return (
      <Host style={[styles.fill, { marginBottom: inset }]}>
        <Unreachable
          view={{ kind: "unreachable", state: view.state, machine: view.machine }}
          actions={{
            onTryAgain: session.onTryAgain,
            onMachineSettings: session.onMachineSettings,
            onGetDesktop: () => {},
          }}
        />
      </Host>
    );
  }
  if (tab === null) return <View style={styles.fill} />;
  if (tab.panes.length === 1) {
    return (
      <View style={[styles.single, { paddingTop: header + 8, paddingBottom: inset + 8 }]}>
        <Snapshot session={session} paneId={tab.panes[0].id} scale={1.6} />
      </View>
    );
  }
  return (
    <CanvasView
      key={tab.id}
      tab={tab}
      onEmpty={() => session.pickSplit(null)}
      renderTile={(props) => <Tile {...props} session={session} />}
    />
  );
}

/** A Pane's snapshot in a rounded frame, as large as the view it is in. */
function Snapshot({
  session,
  paneId,
  scale,
}: {
  session: WorkspaceSession;
  paneId: string;
  scale: number;
}) {
  const colors = useColors();
  const terminal = useTerminalColors();
  return (
    <Host style={styles.fill} ignoreSafeArea="all">
      <ZStack
        modifiers={[
          frame({ maxWidth: FILL, maxHeight: FILL }),
          background(terminal.background),
          clipShape("roundedRectangle", CORNER),
          strokeBorder({
            content: colors.separator,
            style: { lineWidth: 1 },
            shape: "roundedRectangle",
            cornerRadius: CORNER,
          }),
        ]}
      >
        <PaneSnapshot screen={session.screens[paneId]} terminal={terminal} scale={scale} />
      </ZStack>
    </Host>
  );
}

/**
 * A Pane's tile: its snapshot, with Close at the top right and its name under it. A tap zooms
 * into the Pane's screen; touch and hold for Split Right and Split Down. While a split waits for
 * its Pane, the half the new Pane takes shows over each tile, and a tap splits that Pane.
 */
function Tile({ tile, snapshotHeight, session }: TileProps & { session: WorkspaceSession }) {
  const { pane } = tile;
  const { tab, commands, picking } = session;
  const closing = commands.closing(pane.id);
  const snapshot = (
    <View style={{ width: tile.width, height: snapshotHeight }}>
      <Snapshot session={session} paneId={pane.id} scale={TILE_SCALE} />
    </View>
  );
  const body =
    picking !== null ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={pane.name}
        onPress={() => session.split(pane, picking)}
      >
        {snapshot}
        <SplitOverlay side={picking} width={tile.width} height={snapshotHeight} />
      </Pressable>
    ) : (
      <Link href={session.paneHref(pane)} asChild>
        <Link.Trigger withAppleZoom>
          <Pressable accessibilityRole="button" accessibilityLabel={pane.name}>
            {snapshot}
          </Pressable>
        </Link.Trigger>
        <Link.Menu>
          <Link.MenuAction
            icon="rectangle.split.2x1"
            disabled={closing}
            onPress={() => session.split(pane, "right")}
          >
            {text.splitRight}
          </Link.MenuAction>
          <Link.MenuAction
            icon="rectangle.split.1x2"
            disabled={closing}
            onPress={() => session.split(pane, "down")}
          >
            {text.splitDown}
          </Link.MenuAction>
        </Link.Menu>
      </Link>
    );

  return (
    <View style={styles.fill}>
      {body}
      {picking === null && (
        <Host style={styles.close} ignoreSafeArea="all">
          <Button
            onPress={() => tab && commands.closePane(tab, pane)}
            modifiers={[
              buttonStyle("plain"),
              disabled(closing),
              accessibilityLabel(`${text.closePane}, ${pane.name}`),
            ]}
          >
            <Image
              systemName="xmark"
              modifiers={[
                font({ size: 12, weight: "bold" }),
                frame({ width: CLOSE_SIZE, height: CLOSE_SIZE }),
                glassEffect({ glass: { variant: "regular", interactive: true }, shape: "circle" }),
                contentShape(shapes.circle()),
              ]}
            />
          </Button>
        </Host>
      )}
      {/* The tile already says the name to VoiceOver. */}
      <Host
        style={styles.name}
        ignoreSafeArea="all"
        pointerEvents="none"
        accessibilityElementsHidden
      >
        <Text
          modifiers={[
            font({ textStyle: "subheadline", weight: "medium" }),
            lineLimit(1),
            frame({ maxWidth: FILL, alignment: "leading" }),
            padding({ horizontal: 4 }),
          ]}
        >
          {pane.name}
        </Text>
      </Host>
    </View>
  );
}

/** The half of a tile that Split Right or Split Down gives the new Pane. */
function SplitOverlay({ side, width, height }: { side: SplitSide; width: number; height: number }) {
  const colors = useColors();
  const half = splitHalf(side, width, height);
  const box = { left: half.x, top: half.y, width: half.width, height: half.height };
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.half, box, { backgroundColor: colors.tint }]} />
      <View style={[styles.halfEdge, box, { borderColor: colors.tint }]} />
    </View>
  );
}

const FILL = Number.POSITIVE_INFINITY;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  single: { flex: 1, paddingHorizontal: CANVAS.side },
  close: {
    position: "absolute",
    top: CLOSE_INSET,
    right: CLOSE_INSET,
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
  },
  name: { position: "absolute", left: 0, right: 0, bottom: 0, height: CANVAS.label - 4 },
  half: { position: "absolute", borderRadius: CORNER, opacity: 0.22 },
  halfEdge: { position: "absolute", borderRadius: CORNER, borderWidth: 2 },
});

CanvasScreen satisfies typeof ScreenContract;
