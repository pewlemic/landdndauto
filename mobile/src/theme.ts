// Colori e stili comuni: tema "pergamena e lanterna" scuro, leggibile anche al buio.
import { StyleSheet } from "react-native";

export const colors = {
  bg: "#17120f",
  panel: "#241c17",
  panelAlt: "#2f251e",
  border: "#45362b",
  text: "#f1e6d2",
  muted: "#a8977f",
  gold: "#d9a648",
  goldDark: "#8a6522",
  red: "#c0463c",
  green: "#5f9e5a",
  blue: "#5b8fc9",
  purple: "#9a7bd1",
};

export const ui = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  title: { color: colors.gold, fontSize: 26, fontWeight: "700" },
  h2: { color: colors.gold, fontSize: 17, fontWeight: "700", marginBottom: 8 },
  text: { color: colors.text, fontSize: 15 },
  muted: { color: colors.muted, fontSize: 13 },
  card: {
    backgroundColor: colors.panel,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
  },
  input: {
    backgroundColor: colors.panelAlt,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  label: { color: colors.muted, fontSize: 13, marginBottom: 4, marginTop: 10 },
  error: { color: colors.red, fontSize: 14, marginTop: 8 },
  row: { flexDirection: "row", alignItems: "center" },
});
