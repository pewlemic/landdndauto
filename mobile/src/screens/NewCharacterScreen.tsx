// Creazione del personaggio dell'account (uno solo per account), di 1° livello, con le regole dell'SRD 5.2:
// point buy da 27 punti (8-15), aumenti del background, abilità, armatura e incantesimi della classe.
// L'app mostra i numeri in anteprima; il server ricontrolla tutto e calcola CA e PF.
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { canRaise, finalScores, pointBuyRemaining, spellPicks, startingArmorOptions } from "../../../src/core/creation.js";
import { armorClass, armorFormula } from "../../../src/core/equipment.js";
import { abilityModifier, formatModifier, maxHitPoints, POINT_BUY_BUDGET, POINT_BUY_MIN, STANDARD_ARRAY } from "../../../src/core/rules.js";
import { ABILITIES, ABILITY_NAMES, type Ability, type AbilityScores, type Character, type Spell } from "../../../src/core/types.js";
import type { RulesResponse } from "../../../src/shared/chat-types.js";
import type { Api } from "../api";
import { Button } from "../components/Button";
import { assignScores, defaultBonuses, toggleLimited } from "../logic";
import { colors, ui } from "../theme";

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
  const [bgId, setBgId] = useState(rules.background[0]?.id ?? "");
  const cls = rules.classi.find((c) => c.id === classId);
  const bg = rules.background.find((b) => b.id === bgId);
  const [scores, setScores] = useState<AbilityScores>(() => assignScores(STANDARD_ARRAY, rules.classi[0]?.primaryAbility ?? "FOR"));
  const [bonuses, setBonuses] = useState<Partial<Record<Ability, number>>>(() =>
    rules.classi[0] && rules.background[0] ? defaultBonuses(rules.classi[0], rules.background[0]) : {},
  );
  const armors = useMemo(() => (cls ? startingArmorOptions(cls, rules.armature) : []), [cls, rules.armature]);
  const [armorId, setArmorId] = useState<string | null>(() => (rules.classi[0] ? startingArmorOptions(rules.classi[0], rules.armature)[0]?.id ?? null : null));
  const [shield, setShield] = useState(false);
  const [skills, setSkills] = useState<string[]>([]);
  const [expertise, setExpertise] = useState<string[]>([]);
  const [spells, setSpells] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const picks = useMemo(() => (cls ? spellPicks(cls, rules.incantesimi) : null), [cls, rules.incantesimi]);
  const final = finalScores(scores, bonuses);
  const left = pointBuyRemaining(scores) ?? 0;
  const armor = rules.armature.find((a) => a.id === armorId) ?? null;
  const canShield = cls?.armorTraining.includes("scudo") ?? false;
  const owned = [...(bg?.skills ?? []), ...skills];
  const skillName = (id: string) => rules.abilita.find((s) => s.id === id)?.name ?? id;

  function pickClass(id: string) {
    const c = rules.classi.find((k) => k.id === id);
    setClassId(id);
    setSkills([]);
    setExpertise([]);
    setSpells([]);
    if (!c) return;
    setScores(assignScores(STANDARD_ARRAY, c.primaryAbility));
    if (bg) setBonuses(defaultBonuses(c, bg));
    setArmorId(startingArmorOptions(c, rules.armature)[0]?.id ?? null);
    setShield(c.id === "chierico" || c.id === "paladino");
  }

  function pickBackground(id: string) {
    const b = rules.background.find((k) => k.id === id);
    setBgId(id);
    setSkills((l) => l.filter((s) => !b?.skills.includes(s)));
    setExpertise([]);
    if (b && cls) setBonuses(defaultBonuses(cls, b));
  }

  function bump(a: Ability, delta: number) {
    if (delta > 0 && !canRaise(scores, a)) return;
    if (delta < 0 && scores[a] <= POINT_BUY_MIN) return;
    setScores((s) => ({ ...s, [a]: s[a] + delta }));
  }

  /** Tocca una caratteristica del background: gira tra +2, +1 e nulla. */
  function cycleBonus(a: Ability) {
    setBonuses((b) => {
      const next = { ...b, [a]: ((b[a] ?? 0) + 2) % 3 } as Partial<Record<Ability, number>>;
      if (next[a] === 0) delete next[a];
      return next;
    });
  }

  function toggleSpell(s: Spell) {
    if (!picks) return;
    const max = s.level === 0 ? picks.cantrips : picks.level1;
    const sameLevel = spells.filter((id) => rules.incantesimi.find((x) => x.id === id)?.level === s.level);
    if (spells.includes(s.id)) setSpells(spells.filter((x) => x !== s.id));
    else if (sameLevel.length < max) setSpells([...spells, s.id]);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const c = await api.createCharacter({
        nome: name.trim(), classe: classId, background: bgId, caratteristiche: scores, aumenti: bonuses,
        armatura: armorId, scudo: canShield && shield, abilita: skills, maestria: expertise, incantesimi: spells,
      });
      onDone(c);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const bonusValues = Object.values(bonuses).sort().join(",");
  const bonusOk = bonusValues === "1,2" || bonusValues === "1,1,1";
  const countLevel = (lvl: number) => spells.filter((id) => rules.incantesimi.find((x) => x.id === id)?.level === lvl).length;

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
            Dado vita d{cls.hitDie} · caratteristica principale {ABILITY_NAMES[cls.primaryAbility]} · tiri salvezza {cls.savingThrows.join(", ")} · armature{" "}
            {cls.armorTraining.length ? cls.armorTraining.join(", ") : "nessuna"}
            {cls.spellcastingAbility ? ` · lancia incantesimi con ${cls.spellcastingAbility}` : ""}
          </Text>
        ) : null}
        <Text style={ui.label}>Background</Text>
        <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
          {rules.background.map((b) => (
            <Button key={b.id} title={b.name} variant="chip" onPress={() => pickBackground(b.id)} style={b.id === bgId ? styles.on : undefined} />
          ))}
        </View>
        {bg ? (
          <Text style={[ui.muted, { marginTop: 8 }]}>
            Abilità {bg.skills.map(skillName).join(", ")} · talento {bg.feat} · {bg.tool}
          </Text>
        ) : null}
      </View>

      <View style={ui.card}>
        <View style={[ui.row, { justifyContent: "space-between" }]}>
          <Text style={[ui.h2, { marginBottom: 0 }]}>Caratteristiche</Text>
          <Text style={[styles.points, left === 0 && { color: colors.gold }]}>
            Punti: {left}/{POINT_BUY_BUDGET}
          </Text>
        </View>
        <Text style={[ui.muted, { marginVertical: 6 }]}>Ogni caratteristica va da 8 a 15. Tocca il bonus per spostare gli aumenti del background (+2/+1 oppure +1/+1/+1).</Text>
        {ABILITIES.map((a) => {
          const fromBg = bg?.abilities.includes(a) ?? false;
          return (
            <View key={a} style={styles.abRow}>
              <Text style={[ui.text, { flex: 1 }]}>{ABILITY_NAMES[a]}</Text>
              <Pressable onPress={() => bump(a, -1)} style={styles.step} accessibilityLabel={`Diminuisci ${ABILITY_NAMES[a]}`}>
                <Text style={styles.stepText}>−</Text>
              </Pressable>
              <Text style={styles.score}>{scores[a]}</Text>
              <Pressable onPress={() => bump(a, 1)} style={[styles.step, !canRaise(scores, a) && { opacity: 0.35 }]} accessibilityLabel={`Aumenta ${ABILITY_NAMES[a]}`}>
                <Text style={styles.stepText}>+</Text>
              </Pressable>
              <Pressable onPress={() => fromBg && cycleBonus(a)} disabled={!fromBg} style={[styles.bonus, fromBg && styles.bonusOn]} accessibilityLabel={`Aumento del background su ${ABILITY_NAMES[a]}`}>
                <Text style={ui.muted}>{fromBg ? `+${bonuses[a] ?? 0}` : ""}</Text>
              </Pressable>
              <Text style={[ui.text, { width: 58, textAlign: "right" }]}>
                {final[a]} ({formatModifier(abilityModifier(final[a]))})
              </Text>
            </View>
          );
        })}
        <View style={[ui.row, { gap: 6, marginTop: 6 }]}>
          <Button title="Schiera standard" variant="chip" onPress={() => cls && setScores(assignScores(STANDARD_ARRAY, cls.primaryAbility))} />
          <Button title="Azzera" variant="chip" onPress={() => setScores(assignScores([8, 8, 8, 8, 8, 8], "FOR"))} />
        </View>
        {!bonusOk ? <Text style={[ui.error, { marginTop: 6 }]}>Aumenti del background: +2 e +1, oppure +1 a tutte e tre.</Text> : null}
      </View>

      {cls ? (
        <View style={ui.card}>
          <Text style={ui.h2}>Armatura</Text>
          <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
            {armors.map((a) => (
              <Button key={a.id} title={`${a.name} (${armorFormula(a)})`} variant="chip" onPress={() => setArmorId(a.id)} style={armorId === a.id ? styles.on : undefined} />
            ))}
            <Button title="Nessuna (10 + DES)" variant="chip" onPress={() => setArmorId(null)} style={armorId === null ? styles.on : undefined} />
            {canShield ? <Button title="🛡 Scudo +2" variant="chip" onPress={() => setShield((s) => !s)} style={shield ? styles.on : undefined} /> : null}
          </View>
          <Text style={[ui.text, { marginTop: 10 }]}>
            CA {armorClass(final.DES, armor, canShield && shield)} · PF {maxHitPoints(cls, 1, final.COS)} · Iniziativa {formatModifier(abilityModifier(final.DES))} · Competenza +2
          </Text>
          <Text style={ui.muted}>Tiri salvezza competenti: {cls.savingThrows.map((a) => `${a} ${formatModifier(abilityModifier(final[a]) + 2)}`).join(", ")}</Text>
          {armor && armor.strength > final.FOR ? <Text style={ui.muted}>⚠️ {armor.name} richiede FOR {armor.strength}: velocità −3 m</Text> : null}
        </View>
      ) : null}

      {cls ? (
        <View style={ui.card}>
          <Text style={ui.h2}>
            Abilità ({skills.length}/{cls.skillCount})
          </Text>
          <Text style={[ui.muted, { marginBottom: 6 }]}>Dal background: {bg?.skills.map(skillName).join(", ")}</Text>
          <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
            {cls.skillChoices
              .filter((id) => !bg?.skills.includes(id))
              .map((id) => (
                <Button
                  key={id}
                  title={skillName(id)}
                  variant="chip"
                  onPress={() => {
                    setSkills((l) => toggleLimited(l, id, cls.skillCount));
                    setExpertise((l) => l.filter((x) => x !== id));
                  }}
                  style={skills.includes(id) ? styles.on : undefined}
                />
              ))}
          </View>
        </View>
      ) : null}

      {cls && cls.expertiseAtLevel1 > 0 ? (
        <View style={ui.card}>
          <Text style={ui.h2}>
            Maestria ({expertise.length}/{cls.expertiseAtLevel1})
          </Text>
          <Text style={[ui.muted, { marginBottom: 6 }]}>Raddoppia il bonus di competenza in queste abilità.</Text>
          <View style={[ui.row, { flexWrap: "wrap", gap: 6 }]}>
            {owned.map((id) => (
              <Button key={id} title={skillName(id)} variant="chip" onPress={() => setExpertise((l) => toggleLimited(l, id, cls.expertiseAtLevel1))} style={expertise.includes(id) ? styles.on : undefined} />
            ))}
          </View>
        </View>
      ) : null}

      {picks && picks.cantrips + picks.level1 > 0 ? (
        <View style={ui.card}>
          <Text style={ui.h2}>Incantesimi</Text>
          {[
            { lvl: 0, label: "Trucchetti", list: picks.cantripList, max: picks.cantrips },
            { lvl: 1, label: "1° livello preparati", list: picks.level1List, max: picks.level1 },
          ]
            .filter((g) => g.max > 0)
            .map((g) => (
              <View key={g.lvl}>
                <Text style={[ui.label, { marginBottom: 6 }]}>
                  {g.label} ({countLevel(g.lvl)}/{g.max})
                </Text>
                {g.list.map((s) => (
                  <Pressable key={s.id} onPress={() => toggleSpell(s)} style={[styles.spell, spells.includes(s.id) && { borderColor: colors.gold }]}>
                    <Text style={[ui.text, { fontWeight: "700" }]}>
                      {spells.includes(s.id) ? "☑" : "☐"} {s.name}
                    </Text>
                    <Text style={ui.muted} numberOfLines={2}>
                      {s.description}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ))}
        </View>
      ) : null}

      {error ? <Text style={[ui.error, { marginBottom: 10 }]}>{error}</Text> : null}
      <Button testID="crea-personaggio" title="Crea il personaggio" onPress={save} busy={busy} disabled={!name.trim() || !cls || !bg || !bonusOk} />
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
  abRow: { flexDirection: "row", alignItems: "center", paddingVertical: 5, gap: 6 },
  step: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.panelAlt, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  stepText: { color: colors.gold, fontSize: 20, fontWeight: "700" },
  score: { color: colors.text, fontSize: 18, fontWeight: "800", width: 28, textAlign: "center" },
  bonus: { width: 36, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  bonusOn: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panelAlt },
  points: { color: colors.text, fontWeight: "800" },
  spell: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, marginBottom: 8 },
});
