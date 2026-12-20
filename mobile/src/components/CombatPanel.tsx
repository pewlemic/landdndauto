// Scheda "Turni": ordine di iniziativa, chi deve agire, timer, effetti e tasti del combattimento.
import { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { Character } from "../../../src/core/types.js";
import type { ActiveEffect, CombatState } from "../../../src/shared/chat-types.js";
import { combatRows, effectLabel, effectsOutsideCombat, isMyTurn, timeLeft } from "../logic";
import { colors, ui } from "../theme";
import { Bar } from "./Bar";
import { Button } from "./Button";

interface Props {
  combat: CombatState | null;
  effects: ActiveEffect[];
  characters: Map<number, Character>;
  userId: number;
  isMaster: boolean;
  /** Invia un comando così com'è (senza "@Nome" davanti). */
  send: (command: string) => void;
  pushStatus: string | null;
  onEnablePush: () => void;
}

export function CombatPanel({ combat, effects, characters, userId, isMaster, send, pushStatus, onEnablePush }: Props) {
  const now = useNow(combat?.timer?.deadline ? 1000 : null);
  const [monster, setMonster] = useState("");
  const myTurn = isMyTurn(combat, userId);
  const outside = effectsOutsideCombat(combat, effects);

  return (
    <View>
      {!combat ? (
        <View style={ui.card}>
          <Text style={ui.h2}>Nessun combattimento</Text>
          <Text style={ui.muted}>
            {isMaster
              ? "Aggiungi i mostri qui sotto, poi tocca Inizia: l'iniziativa di tutti si tira da sola."
              : "Quando il master inizia un combattimento qui vedi l'ordine dei turni e ti avviso quando tocca a te."}
          </Text>
        </View>
      ) : (
        <View style={[ui.card, myTurn && { borderColor: colors.gold }]}>
          <View style={[ui.row, { justifyContent: "space-between", marginBottom: 8 }]}>
            <Text style={ui.h2}>{combat.status === "attivo" ? `Round ${combat.round}` : "In preparazione"}</Text>
            {combat.status === "attivo" && combat.timer?.deadline ? (
              <Text style={{ color: colors.gold, fontVariant: ["tabular-nums"], fontWeight: "700" }}>⏱ {timeLeft(combat.timer.deadline, now)}</Text>
            ) : null}
          </View>
          {myTurn ? <Text style={styles.myTurn}>⚔️ Tocca a te!</Text> : null}
          {combatRows(combat, characters, effects).map((r) => (
            <View key={r.id} style={[styles.row, r.isTurn && styles.rowNow, r.out !== null && { opacity: 0.45 }]}>
              <View style={[ui.row, { gap: 8 }]}>
                <Text style={styles.init}>{r.initiative}</Text>
                <Text style={[ui.text, { flex: 1, fontWeight: r.isTurn ? "800" : "500" }]} numberOfLines={1}>
                  {r.isTurn ? "▶ " : ""}
                  {r.monster ? "👹 " : ""}
                  {r.name}
                  {r.out ? ` · ${r.out}` : ""}
                </Text>
                {r.death ? <Text style={{ color: colors.red }}>{r.death}</Text> : null}
                {r.hpText && r.ratio === null ? <Text style={ui.muted}>{r.hpText}</Text> : null}
              </View>
              {r.ratio !== null ? (
                <View style={{ marginTop: 4, marginLeft: 30 }}>
                  <Bar ratio={r.ratio} color={r.ratio > 0.5 ? colors.green : colors.red} label={r.hpText ?? ""} />
                </View>
              ) : null}
              {r.effects.length ? <EffectTags effects={r.effects} /> : null}
            </View>
          ))}
          <View style={[ui.row, { gap: 8, marginTop: 10, flexWrap: "wrap" }]}>
            {isMaster && combat.status === "attivo" ? <Button title="⏭ Avanti" onPress={() => send("/avanti")} /> : null}
            {isMaster && combat.status !== "attivo" ? <Button title="⚔️ Inizia" onPress={() => send("/combattimento")} /> : null}
            {!isMaster && myTurn ? <Button title="✅ Fine turno" onPress={() => send("/fine")} /> : null}
            {isMaster ? <Button title="🏁 Termina" variant="danger" onPress={() => send("/termina")} /> : null}
          </View>
        </View>
      )}

      {isMaster ? (
        <View style={ui.card}>
          <Text style={ui.h2}>Mostri e timer</Text>
          <Text style={[ui.muted, { marginBottom: 6 }]}>Es. "Goblin x3 +2 pf 2d6 ca 15": nome, quanti, bonus di iniziativa, PF (anche a dadi) e CA.</Text>
          <View style={[ui.row, { gap: 8 }]}>
            <TextInput
              style={[ui.input, { flex: 1, minWidth: 0 }]}
              value={monster}
              onChangeText={setMonster}
              placeholder="Goblin x2 +2 pf 7 ca 15"
              placeholderTextColor={colors.muted}
            />
            <Button
              title="+ Aggiungi"
              style={{ paddingHorizontal: 12 }}
              disabled={!monster.trim()}
              onPress={() => {
                send(`/mostro ${monster.trim()}`);
                setMonster("");
              }}
            />
          </View>
          <View style={[ui.row, { gap: 6, marginTop: 10, flexWrap: "wrap" }]}>
            <Text style={[ui.muted, { alignSelf: "center" }]}>Timer del turno:</Text>
            {["2m", "10m", "1h", "12h"].map((t) => (
              <Button key={t} title={t} variant="chip" onPress={() => send(`/timer ${t}`)} />
            ))}
            <Button title="off" variant="chip" onPress={() => send("/timer off")} />
          </View>
        </View>
      ) : null}

      <View style={ui.card}>
        <Text style={ui.h2}>Effetti fuori dal combattimento</Text>
        {outside.length === 0 ? <Text style={ui.muted}>Nessuno. In chat: /effetto avvelenato 3 round @Nome</Text> : null}
        {outside.map((e) => (
          <Text key={e.id} style={[ui.text, { marginBottom: 4 }]}>
            {e.targetName}: <Text style={{ color: colors.gold }}>{effectLabel(e)}</Text>
            {e.rules ? <Text style={ui.muted}> · {e.rules}</Text> : null}
          </Text>
        ))}
      </View>

      <View style={ui.card}>
        <Text style={ui.h2}>Avvisi</Text>
        <Text style={[ui.muted, { marginBottom: 8 }]}>{pushStatus ?? "Ti avviso con una vibrazione e una notifica quando tocca a te."}</Text>
        <Button title="🔔 Attiva le notifiche" variant="secondary" onPress={onEnablePush} />
      </View>
    </View>
  );
}

function EffectTags({ effects }: { effects: ActiveEffect[] }) {
  return (
    <View style={[ui.row, { flexWrap: "wrap", gap: 4, marginTop: 4, marginLeft: 30 }]}>
      {effects.map((e) => (
        <View key={e.id} style={[styles.tag, e.concentration && { borderColor: colors.purple }]}>
          <Text style={{ color: colors.text, fontSize: 12 }}>{effectLabel(e)}</Text>
        </View>
      ))}
    </View>
  );
}

/** Ora corrente che si aggiorna ogni `everyMs` (per il conto alla rovescia del timer). */
function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!everyMs) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

const styles = StyleSheet.create({
  row: { paddingVertical: 6, paddingHorizontal: 6, borderRadius: 8 },
  rowNow: { backgroundColor: colors.panelAlt, borderWidth: 1, borderColor: colors.gold },
  init: { color: colors.gold, fontWeight: "800", width: 22, textAlign: "right" },
  tag: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 1, backgroundColor: colors.panelAlt },
  myTurn: { color: colors.bg, backgroundColor: colors.gold, fontWeight: "800", textAlign: "center", borderRadius: 8, paddingVertical: 6, marginBottom: 8 },
});
