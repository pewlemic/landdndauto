// Scheda del personaggio. Si aggiorna da sola: il server manda la scheda nuova dopo ogni comando.
// Toccando una caratteristica, un tiro salvezza, un'abilità o un incantesimo si fa il tiro in chat.
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Character, CharacterClass, Skill, Spell } from "../../../src/core/types.js";
import { canCast, sheetView } from "../logic";
import { colors, ui } from "../theme";
import { Bar } from "./Bar";

interface Props {
  character: Character;
  cls: CharacterClass | undefined;
  skills: Skill[];
  spells: Spell[];
  /** Esegue un comando in chat (es. "/prova furtivita"). */
  onCommand: (command: string) => void;
  onCast: (spell: Spell) => void;
}

export function CharacterSheet({ character: c, cls, skills, spells, onCommand, onCast }: Props) {
  const v = sheetView(c, cls, skills, spells);
  const hpColor = v.hp.ratio > 0.5 ? colors.green : v.hp.ratio > 0.25 ? colors.gold : colors.red;

  return (
    <View>
      <View style={ui.card}>
        <Text style={[ui.title, { fontSize: 24 }]}>{c.name}</Text>
        <Text style={ui.muted}>
          {cls?.name ?? c.classId} di livello {v.level} · giocato da {c.playerName}
        </Text>
        <View style={[ui.row, { gap: 10, marginTop: 12 }]}>
          <Stat label="CA" value={String(c.armorClass)} />
          <Stat label="Competenza" value={v.proficiency} />
          <Stat label="Iniziativa" value={v.abilities.find((a) => a.id === "DES")!.mod} onPress={() => onCommand("/iniziativa")} />
          {v.spellcasting ? <Stat label="CD incant." value={String(v.spellcasting.dc)} /> : null}
        </View>
        <Text style={ui.label}>Punti ferita</Text>
        <Bar ratio={v.hp.ratio} color={hpColor} label={`${v.hp.current} / ${v.hp.max} PF`} />
        <Text style={ui.label}>Esperienza</Text>
        <Bar
          ratio={v.xp.ratio}
          color={colors.purple}
          label={v.xp.next === null ? `${v.xp.current} PE (livello massimo)` : `${v.xp.current} / ${v.xp.next} PE`}
        />
      </View>

      <View style={ui.card}>
        <Text style={ui.h2}>Caratteristiche</Text>
        <Text style={[ui.muted, { marginBottom: 8 }]}>Tocca per una prova · tocca "TS" per il tiro salvezza</Text>
        <View style={styles.grid}>
          {v.abilities.map((a) => (
            <View key={a.id} style={styles.ability}>
              <Pressable onPress={() => onCommand(`/prova ${a.id}`)} style={({ pressed }) => [styles.abilityTop, pressed && styles.pressed]} accessibilityLabel={`Prova di ${a.name}`}>
                <Text style={styles.abilityId}>{a.id}</Text>
                <Text style={styles.abilityMod}>{a.mod}</Text>
                <Text style={ui.muted}>{a.score}</Text>
              </Pressable>
              <Pressable onPress={() => onCommand(`/ts ${a.id}`)} style={({ pressed }) => [styles.save, a.saveProficient && styles.saveProf, pressed && styles.pressed]} accessibilityLabel={`Tiro salvezza su ${a.name}`}>
                <Text style={[styles.saveText, a.saveProficient && { color: colors.bg }]}>TS {a.save}</Text>
              </Pressable>
            </View>
          ))}
        </View>
      </View>

      {v.spellcasting || v.spells.length ? (
        <View style={ui.card}>
          <Text style={ui.h2}>Incantesimi</Text>
          {v.spellcasting ? <Text style={ui.muted}>Attacco con incantesimo {v.spellcasting.attack} · CD tiro salvezza {v.spellcasting.dc}</Text> : null}
          {v.slots.length ? (
            <View style={[ui.row, { flexWrap: "wrap", gap: 8, marginVertical: 10 }]}>
              {v.slots.map((s) => (
                <View key={s.level} style={styles.slot}>
                  <Text style={ui.muted}>Slot {s.level}°</Text>
                  <Text style={[ui.text, { fontWeight: "700" }]}>{"●".repeat(s.left) || "—"}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {v.spells.map((s) => {
            const ok = canCast(c, s);
            return (
              <Pressable key={s.id} onPress={() => onCast(s)} disabled={!ok} style={({ pressed }) => [styles.spell, !ok && { opacity: 0.4 }, pressed && styles.pressed]}>
                <View style={{ flex: 1 }}>
                  <Text style={[ui.text, { fontWeight: "700" }]}>✨ {s.name}</Text>
                  <Text style={ui.muted} numberOfLines={2}>
                    {s.level === 0 ? "Trucchetto" : `${s.level}° livello`} · {s.range}
                    {s.effectDice ? ` · ${s.effectDice} ${s.effectType === "cura" ? "cura" : "danni"}` : ""}
                  </Text>
                </View>
                <Text style={{ color: colors.gold, fontWeight: "700" }}>Lancia</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={ui.card}>
        <Text style={ui.h2}>Abilità</Text>
        {v.skills.map((s) => (
          <Pressable key={s.id} onPress={() => onCommand(`/prova ${s.id}`)} style={({ pressed }) => [styles.skill, pressed && styles.pressed]} accessibilityLabel={`Prova di ${s.name}`}>
            <Text style={[styles.dot, s.proficient && { color: colors.gold }]}>{s.proficient ? "●" : "○"}</Text>
            <Text style={[ui.text, { flex: 1 }]}>
              {s.name} <Text style={ui.muted}>({s.ability})</Text>
            </Text>
            <Text style={[ui.text, { fontWeight: "700" }]}>{s.mod}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Stat({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [styles.stat, pressed && styles.pressed]}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={ui.muted}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 10 },
  ability: { width: "31%", alignItems: "stretch" },
  abilityTop: {
    backgroundColor: colors.panelAlt,
    borderColor: colors.border,
    borderWidth: 1,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    alignItems: "center",
    paddingVertical: 8,
  },
  abilityId: { color: colors.muted, fontWeight: "700", fontSize: 12 },
  abilityMod: { color: colors.text, fontSize: 24, fontWeight: "800" },
  save: {
    borderColor: colors.border,
    borderWidth: 1,
    borderTopWidth: 0,
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    alignItems: "center",
    paddingVertical: 5,
  },
  saveProf: { backgroundColor: colors.gold, borderColor: colors.gold },
  saveText: { color: colors.text, fontSize: 13, fontWeight: "600" },
  stat: {
    flex: 1,
    alignItems: "center",
    backgroundColor: colors.panelAlt,
    borderRadius: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  statValue: { color: colors.text, fontSize: 20, fontWeight: "800" },
  slot: { backgroundColor: colors.panelAlt, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  spell: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 10,
  },
  skill: { flexDirection: "row", alignItems: "center", paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border, gap: 8 },
  dot: { color: colors.muted, fontSize: 14, width: 16 },
  pressed: { opacity: 0.6 },
});
