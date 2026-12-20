import { StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

/** Barra di avanzamento (PF, PE) con etichetta. */
export function Bar({ ratio, color, label }: { ratio: number; color: string; label: string }) {
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${Math.round(ratio * 100)}%`, backgroundColor: color }]} />
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    justifyContent: "center",
  },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0 },
  label: { color: colors.text, fontSize: 13, fontWeight: "700", textAlign: "center" },
});
