// Creazione del personaggio dell'account (uno solo per account), di 1° livello, con le regole condivise (schiera standard o 4d6).
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { abilityModifier, formatModifier, maxHitPoints, rollAbilityScores, STANDARD_ARRAY } from "../../../src/core/rules.js";
import { ABILITIES, ABILITY_NAMES, type Ability, type AbilityScores, type Character } from "../../../src/core/types.js";
import type { RulesResponse } from "../../../src/shared/chat-types.js";
import type { Api } from "../api";
import { Button } from "../components/Button";
import { assignScores, spellChoices, toggleLimited } from "../logic";
import { colors, ui } from "../theme";

/** Quanti incantesimi sceglie un incantatore al 1° livello (semplificato). */
const SPELLS_AT_LEVEL_1 = 4;

interface Props {
  api: Api;
  rules: RulesResponse;
  onDone: (c: Character) => void;
  /** Torna indietro senza creare (dalla lista stanze). */
  onCancel?: () => void;
  /** Entra senza personaggio: serve a chi fa solo il master. */
  onSkip?: () => void;
  onLogout?: () => void;
}

export function NewCharacterScreen({ api, rules, onDone, onCancel, onSkip, onLogout }: Props) {
  const [name, setName] = useState("");
  const [classId, setClassId] = useState(rules.classi[0]?.id ?? "");
  const cls = rules.classi.find((c) => c.id === classId);
  const [scores, setScores] = useState<AbilityScores>(() => assignScores(STANDARD_ARRAY, rules.classi[0]?.primaryAbility ?? "FOR"));
  const [ac, setAc] = useState("12");
  const [skills, setSkills] = useState<string[]>([]);
  const [spells, setSpells] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const availableSpells = useMemo(() => (cls ? spellChoices(cls, rules.incantesimi) : []), [cls, rules.incantesimi]);

  function pickClass(id: string) {
    const c = rules.classi.find((k) => k.id === id);
    setClassId(id);
    setSkills([]);
    setSpells([]);
    if (c) setScores(assignScores(STANDARD_ARRAY, c.primaryAbility));
  }

  function bump(a: Ability, delta: number) {
    setScores((s) => ({ ...s, [a]: Math.max(3, Math.min(18, s[a] + delta)) }));
  }

  function rollDice() {
    // Tira 4d6 tieni i 3 migliori, e mette i risultati più alti sulla caratteristica principale.
    setScores(assignScores(rollAbilityScores(), cls?.primaryAbility ?? "FOR"));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const c = await api.createCharacter({ nome: name.trim(), classe: classId, caratteristiche: scores, classeArmatura: Number(ac) || 10, abilita: skills, incantesimi: spells });
      onDone(c);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={ui.screen} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <View style={[ui.row, { justifyContent: "space-between", marginBottom: 12 }]}>
        <Text style={ui.title}>Crea il tuo personaggio</Text>
        {onCancel ? <Button title="Annulla" variant="secondary" onPress={onCancel} /> : null}
        {onLogout ? <Button title="Esci" variant="secondary" onPress={onLogout} /> : null}
      </View>
      <Text style={[ui.muted, { marginBottom: 12 }]}>
        Ogni account ha un solo personaggio: sarà lui a muoversi e vivere nel mondo di Land. Sceglilo con cura.
      </Text>

      <View style={ui.card}>
        <Text style={ui.label}>Nome</Text>
        <TextInput testID="nome-personaggio" style={ui.input} value={name} onChangeText={setName} placeholder="es. Thalia" placeholderTextColor={colors.muted} />
        <Text style={ui.label}>Classe</Text>
        <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
          {rules.classi.map((c) => (
            <Button key={c.id} title={c.name} variant="chip" onPress={() => pickClass(c.id)} style={c.id === classId ? styles.on : undefined} />
          ))}
        </View>
        {cls ? (
          <Text style={[ui.muted, { marginTop: 8 }]}>
            Dado vita d{cls.hitDie} · caratteristica principale {ABILITY_NAMES[cls.primaryAbility]} · tiri salvezza {cls.savingThrows.join(", ")}
            {cls.spellcastingAbility ? ` · lancia incantesimi con ${cls.spellcastingAbility}` : ""}
          </Text>
        ) : null}
      </View>

      <View style={ui.card}>
        <View style={[ui.row, { justifyContent: "space-between" }]}>
          <Text style={[ui.h2, { marginBottom: 0 }]}>Caratteristiche</Text>
          <Button title="🎲 Tira 4d6" variant="chip" onPress={rollDice} />
        </View>
        {ABILITIES.map((a) => (
          <View key={a} style={styles.abRow}>
            <Text style={[ui.text, { flex: 1 }]}>{ABILITY_NAMES[a]}</Text>
            <Pressable onPress={() => bump(a, -1)} style={styles.step} accessibilityLabel={`Diminuisci ${ABILITY_NAMES[a]}`}>
              <Text style={styles.stepText}>−</Text>
            </Pressable>
            <Text style={styles.score}>{scores[a]}</Text>
            <Pressable onPress={() => bump(a, 1)} style={styles.step} accessibilityLabel={`Aumenta ${ABILITY_NAMES[a]}`}>
              <Text style={styles.stepText}>+</Text>
            </Pressable>
            <Text style={[ui.muted, { width: 34, textAlign: "right" }]}>{formatModifier(abilityModifier(scores[a]))}</Text>
          </View>
        ))}
        {cls ? <Text style={[ui.muted, { marginTop: 8 }]}>Punti ferita al 1° livello: {maxHitPoints(cls, 1, scores.COS)}</Text> : null}
        <Text style={ui.label}>Classe armatura</Text>
        <TextInput style={[ui.input, { width: 90 }]} value={ac} onChangeText={(t) => setAc(t.replace(/[^0-9]/g, ""))} keyboardType="number-pad" />
      </View>

      {cls ? (
        <View style={ui.card}>
          <Text style={ui.h2}>
            Abilità ({skills.length}/{cls.skillCount})
          </Text>
          <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
            {cls.skillChoices.map((id) => {
              const sk = rules.abilita.find((s) => s.id === id);
              return <Button key={id} title={sk?.name ?? id} variant="chip" onPress={() => setSkills((l) => toggleLimited(l, id, cls.skillCount))} style={skills.includes(id) ? styles.on : undefined} />;
            })}
          </View>
        </View>
      ) : null}

      {availableSpells.length ? (
        <View style={ui.card}>
          <Text style={ui.h2}>
            Incantesimi ({spells.length}/{SPELLS_AT_LEVEL_1})
          </Text>
          {availableSpells.map((s) => (
            <Pressable key={s.id} onPress={() => setSpells((l) => toggleLimited(l, s.id, SPELLS_AT_LEVEL_1))} style={[styles.spell, spells.includes(s.id) && { borderColor: colors.gold }]}>
              <Text style={[ui.text, { fontWeight: "700" }]}>
                {spells.includes(s.id) ? "☑" : "☐"} {s.name} <Text style={ui.muted}>{s.level === 0 ? "trucchetto" : `${s.level}° liv.`}</Text>
              </Text>
              <Text style={ui.muted} numberOfLines={2}>
                {s.description}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {error ? <Text style={[ui.error, { marginBottom: 10 }]}>{error}</Text> : null}
      <Button testID="crea-personaggio" title="Crea il personaggio" onPress={save} busy={busy} disabled={!name.trim() || !cls} />
      {onSkip ? (
        <Text style={[ui.muted, { marginTop: 18, textAlign: "center" }]}>
          Fai solo il master?{" "}
          <Text style={{ color: colors.gold }} onPress={onSkip}>
            Continua senza personaggio
          </Text>
        </Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  on: { backgroundColor: colors.goldDark, borderColor: colors.gold },
  abRow: { flexDirection: "row", alignItems: "center", paddingVertical: 6, gap: 8 },
  step: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.panelAlt, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  stepText: { color: colors.gold, fontSize: 20, fontWeight: "700" },
  score: { color: colors.text, fontSize: 18, fontWeight: "800", width: 30, textAlign: "center" },
  spell: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, marginBottom: 8 },
});
