import { Text } from "react-native";
import { type AccountRole, ROLE_LABELS } from "../../../src/shared/permissions.js";

const COLORS: Record<AccountRole, string> = {
  giocatore: "#45362b",
  master: "#2f6f4f",
  moderatore: "#2f5f8f",
  admin: "#8f2f3f",
};

/** Distintivo del livello dell'account (Giocatore, Master, Moderatore, Admin). */
export function RoleBadge({ role, hidePlayer = false }: { role: AccountRole; hidePlayer?: boolean }) {
  if (hidePlayer && role === "giocatore") return null;
  return (
    <Text
      testID={`livello-${role}`}
      style={{
        backgroundColor: COLORS[role],
        color: "#fff",
        fontSize: 11,
        fontWeight: "800",
        paddingHorizontal: 7,
        paddingVertical: 1,
        borderRadius: 8,
        overflow: "hidden",
        alignSelf: "flex-start",
      }}
    >
      {ROLE_LABELS[role]}
    </Text>
  );
}
