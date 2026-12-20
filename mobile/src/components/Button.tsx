import { ActivityIndicator, Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";
import { colors } from "../theme";

interface Props {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger" | "chip";
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function Button({ title, onPress, variant = "primary", disabled, busy, style, testID }: Props) {
  const off = disabled || busy;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [styles.base, styles[variant], off && styles.off, pressed && styles.pressed, style]}
    >
      {busy ? (
        <ActivityIndicator color={variant === "primary" ? colors.bg : colors.gold} />
      ) : (
        <Text style={[styles.text, variant === "primary" ? styles.textPrimary : null, variant === "chip" ? styles.textChip : null]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: colors.gold },
  secondary: { backgroundColor: colors.panelAlt, borderWidth: 1, borderColor: colors.border },
  danger: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.red },
  chip: {
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  text: { color: colors.text, fontSize: 15, fontWeight: "600" },
  textPrimary: { color: colors.bg },
  textChip: { fontSize: 14 },
});
