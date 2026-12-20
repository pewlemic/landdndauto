// Dopo l'accesso: il personaggio dell'account (uno solo) da confermare prima di entrare nel gioco.
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { abilityModifier, formatModifier } from "../../../src/core/rules.js";
import { ABILITIES, type Character } from "../../../src/core/types.js";
import type { RulesResponse } from "../../../src/shared/chat-types.js";
import { Button } from "../components/Button";
import { colors, ui } from "../theme";

interface Props {
  character: Character;
  rules: RulesResponse;
  userName: string;
  onEnter: () => void;
  onLogout: () => void;
}

export function CharacterScreen({ character: c, rules, userName, onEnter, onLogout }: Props) {
  const cls = rules.classi.find((k) => k.id === c.classId);
  const skillNames = c.skillProficiencies.map((id) => rules.abilita.find((s) => s.id === id)?.name ?? id);
  const spellNames = c.knownSpells.map((id) => rules.incantesimi.find((s) => s.id === id)?.name ?? id);

  return (
    <ScrollView style={ui.screen} contentContainerStyle={{ padding: 16, paddingTop: 40, paddingBottom: 40 }}>
      <Text style={[ui.muted, { textAlign: "center" }]}>Ciao {userName}, questo è il tuo personaggio</Text>
      <View style={[ui.card, { marginTop: 16 }]}>
        <Text style={[ui.title, { textAlign: "center" }]}>🧙 {c.name}</Text>
        <Text style={[ui.text, { textAlign: "center", marginTop: 4 }]}>
          {cls?.name ?? c.classId} di livello {c.level} · {c.xp} PE
        </Text>
        <Text style={[ui.muted, { textAlign: "center", marginTop: 4 }]}>
          PF {c.currentHp}/{c.maxHp} · CA {c.armorClass}
        </Text>
        <View style={styles.stats}>
          {ABILITIES.map((a) => (
            <View key={a} style={styles.stat}>
              <Text style={ui.muted}>{a}</Text>
              <Text style={styles.score}>{c.abilities[a]}</Text>
              <Text style={ui.muted}>{formatModifier(abilityModifier(c.abilities[a]))}</Text>
            </View>
          ))}
        </View>
        <Text style={ui.muted}>Abilità: {skillNames.join(", ") || "nessuna"}</Text>
        {spellNames.length ? <Text style={[ui.muted, { marginTop: 4 }]}>Incantesimi: {spellNames.join(", ")}</Text> : null}
      </View>
      <Button testID="entra-nel-gioco" title="Entra nel gioco" onPress={onEnter} />
      <Button title="Esci dall'account" variant="secondary" onPress={onLogout} style={{ marginTop: 12 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: "row", justifyContent: "space-between", marginVertical: 14, gap: 4 },
  stat: { flex: 1, alignItems: "center", borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingVertical: 6 },
  score: { color: colors.text, fontSize: 18, fontWeight: "800" },
});
