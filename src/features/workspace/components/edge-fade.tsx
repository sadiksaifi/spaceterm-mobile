import { StyleSheet, View } from "react-native";

/**
 * The scroll edge treatment under a bar that floats over scrolling content: the content fades
 * into `color`, a `#rrggbb` background, toward `edge` over `height`. It is solid over the part
 * nearest the edge, where content would sit under the bar's controls or the system's.
 */
export function EdgeFade({
  edge,
  height,
  color,
  solid = 0.4,
}: {
  edge: "top" | "bottom";
  height: number;
  color: string;
  /** How much of `height`, nearest the edge, is solid. */
  solid?: number;
}) {
  const clear = `${color.slice(0, 7)}00`;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.fade,
        edge === "top" ? { top: 0 } : { bottom: 0 },
        {
          height,
          backgroundImage: `linear-gradient(to ${edge}, ${clear} 0%, ${color} ${Math.round(
            (1 - solid) * 100,
          )}%)`,
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  fade: { position: "absolute", left: 0, right: 0 },
});
