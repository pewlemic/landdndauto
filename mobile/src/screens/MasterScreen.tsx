// Pannello del master nell'app: le sue stanze (codice d'invito, giocatori, combattimento) e il bestiario.
// L'admin ci arriva anche per le stanze degli altri (dal pannello staff). I comandi di gioco
// (PE, danni, avanti...) passano dalla chat come se il master li scrivesse: restano nella cronologia.
import { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import type { CharacterClass } from "../../../src/core/types.js";
import type { ManagedRoom, MonsterTemplate, User } from "../../../src/shared/chat-types.js";
import { hasPermission } from "../../../src/shared/permissions.js";
import { type Api, ApiError, type ManagedRoomDetail, type TemplateInput } from "../api";
import { Bar } from "../components/Bar";
import { Button } from "../components/Button";
import { BottomSheet } from "../components/Sheet";
import { formatModifier, logLine, panelCommand, roomStatus, shortDate } from "../logic";
import { colors, ui } from "../theme";

interface Props {
  api: Api;
  user: User;
  classes: CharacterClass[];
  /** Stanza da aprire subito (l'admin arriva qui dal pannello staff). */
  initialRoom?: number | null;
  onOpenRoom: (id: number) => void;
  onBack: () => void;
}

/** Cosa chiede la finestra in basso: un numero, un testo, o una scheda del bestiario. */
type Ask =
  | { kind: "numero"; title: string; run: (n: number) => Promise<unknown> }
  | { kind: "testo"; title: string; initial?: string; run: (t: string) => Promise<unknown> }
  | { kind: "scheda"; template: MonsterTemplate | null };

const EMPTY_TEMPLATE: TemplateInput = { tipo: "mostro", nome: "", pf: null, ca: null, iniziativa: 0, note: "" };

export function MasterScreen({ api, user, classes, initialRoom, onOpenRoom, onBack }: Props) {
  const [rooms, setRooms] = useState<ManagedRoom[]>([]);
  const [selected, setSelected] = useState<number | null>(initialRoom ?? null);
  const [detail, setDetail] = useState<ManagedRoomDetail | null>(null);
  const [templates, setTemplates] = useState<MonsterTemplate[]>([]);
  const [count, setCount] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const isMasterPanel = hasPermission(user, "pannello.master");

  const loadDetail = useCallback(
    async (id: number) => {
      try {
        setDetail(await api.masterRoom(id));
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [api],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [mine, tpl] = isMasterPanel ? await Promise.all([api.masterRooms(), api.templates()]) : [[], []];
      setRooms(mine);
      setTemplates(tpl);
      const id = selected ?? mine[0]?.id ?? null;
      setSelected(id);
      if (id) await loadDetail(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onBack();
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api, isMasterPanel, selected, loadDetail, onBack]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // PF, turni e giocatori cambiano mentre si gioca: aggiorna da solo ogni 5 secondi.
  useEffect(() => {
    if (!selected) return;
    const t = setInterval(() => loadDetail(selected), 5000);
    return () => clearInterval(t);
  }, [selected, loadDetail]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    if (selected) await loadDetail(selected);
    if (isMasterPanel) api.masterRooms().then(setRooms).catch(() => {});
  }

  const confirm = (title: string, message: string, run: () => Promise<unknown>) =>
    Alert.alert(title, message, [
      { text: "Annulla", style: "cancel" },
      { text: "Conferma", style: "destructive", onPress: () => act(run) },
    ]);

  const room = detail?.stanza;
  const iAmMaster = !!detail?.membri.some((m) => m.userId === user.id && m.role === "master");
  const canPlay = iAmMaster && !room?.closedAt;
  const say = (testo: string) => act(() => api.say(room!.id, testo));
  const className = (id: string) => classes.find((c) => c.id === id)?.name ?? id;
  const list = room && !rooms.some((r) => r.id === room.id) ? [...rooms, room] : rooms;

  return (
    <View style={ui.screen}>
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.gold} />}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[ui.row, { justifyContent: "space-between", marginBottom: 12 }]}>
          <Text style={ui.title}>🎲 Pannello master</Text>
          <Button title="Indietro" variant="secondary" onPress={onBack} />
        </View>
        {error ? <Text style={[ui.error, { marginBottom: 8 }]}>{error}</Text> : null}

        {list.length === 0 && !loading ? <Text style={ui.muted}>Non sei master di nessuna stanza: aprine una dall'elenco delle stanze.</Text> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 12 }}>
          {list.map((r) => (
            <Pressable
              key={r.id}
              testID={`pannello-stanza-${r.id}`}
              onPress={() => {
                setSelected(r.id);
                loadDetail(r.id);
              }}
              style={[ui.card, { marginBottom: 0, minWidth: 160, borderColor: r.id === selected ? colors.gold : colors.border }]}
            >
              <Text style={[ui.text, { fontWeight: "700" }]}>🏰 {r.name}</Text>
              <Text style={ui.muted}>{roomStatus(r)}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {room && detail ? (
          <>
            <View style={ui.card}>
              <Text style={ui.h2}>
                {room.name}
                {room.closedAt ? "  🔒" : ""}
              </Text>
              <Text style={ui.text}>
                Codice d'invito: <Text style={{ color: colors.gold, fontWeight: "800" }}>{room.inviteCode}</Text>
              </Text>
              <Text style={ui.muted}>
                Master: {room.masterName ?? "nessuno"} · ultima attività {shortDate(room.lastActivity)}
              </Text>
              <View style={[ui.row, { flexWrap: "wrap", gap: 8, marginTop: 10 }]}>
                <Button title="🔄 Nuovo codice" variant="chip" onPress={() => confirm("Nuovo codice", "Il codice vecchio smetterà di funzionare. Chi è già dentro resta.", () => api.roomAction(room.id, "codice"))} />
                <Button
                  title="✏️ Rinomina"
                  variant="chip"
                  onPress={() => setAsk({ kind: "testo", title: "Nuovo nome della stanza", initial: room.name, run: (nome) => api.roomAction(room.id, "rinomina", { nome }) })}
                />
                {room.closedAt ? (
                  <Button title="🔓 Riapri" variant="chip" onPress={() => act(() => api.roomAction(room.id, "riapri"))} />
                ) : (
                  <Button title="🔒 Chiudi" variant="chip" onPress={() => confirm("Chiudere la stanza?", "Il combattimento finisce e nessuno potrà più scrivere finché non la riapri.", () => api.roomAction(room.id, "chiudi"))} />
                )}
                {iAmMaster ? <Button title="💬 Apri la chat" variant="chip" onPress={() => onOpenRoom(room.id)} /> : null}
              </View>
            </View>

            <Text style={ui.h2}>Giocatori</Text>
            {detail.membri.filter((m) => m.role !== "master").length === 0 ? (
              <Text style={[ui.muted, { marginBottom: 12 }]}>Ancora nessun giocatore: dagli il codice d'invito.</Text>
            ) : null}
            {detail.membri
              .filter((m) => m.role !== "master")
              .map((m) => {
                const p = detail.personaggi.find((c) => c.id === m.characterId);
                return (
                  <View key={m.userId} style={ui.card}>
                    <Text style={[ui.text, { fontWeight: "700" }]}>
                      {p ? `${p.name} · ${className(p.classId)} liv. ${p.level}` : "senza personaggio"}
                    </Text>
                    <Text style={[ui.muted, { marginBottom: 6 }]}>
                      {m.userName}
                      {p ? ` · CA ${p.armorClass} · ${p.xp} PE` : ""}
                    </Text>
                    {p ? <Bar ratio={p.maxHp ? p.currentHp / p.maxHp : 0} color={colors.green} label={`${p.currentHp}/${p.maxHp} PF`} /> : null}
                    <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]}>
                      {p && canPlay ? (
                        <>
                          <Button title="⭐ PE" variant="chip" onPress={() => setAsk({ kind: "numero", title: `PE a ${p.name}`, run: (n) => api.say(room.id, panelCommand("pe", p.name, n)) })} />
                          <Button title="💥 Danni" variant="chip" onPress={() => setAsk({ kind: "numero", title: `Danni a ${p.name}`, run: (n) => api.say(room.id, panelCommand("danni", p.name, n)) })} />
                          <Button title="💚 Cura" variant="chip" onPress={() => setAsk({ kind: "numero", title: `Cura a ${p.name}`, run: (n) => api.say(room.id, panelCommand("cura", p.name, n)) })} />
                        </>
                      ) : null}
                      <Button
                        title="🚪 Allontana"
                        variant="chip"
                        onPress={() =>
                          setAsk({ kind: "testo", title: `Allontanare ${m.userName}? Motivo (facoltativo)`, run: (motivo) => api.roomAction(room.id, "espelli", { utente: m.userId, motivo: motivo || null }) })
                        }
                      />
                    </View>
                  </View>
                );
              })}

            <Text style={ui.h2}>Combattimento</Text>
            <View style={ui.card}>
              {!detail.combattimento ? (
                <Text style={ui.muted}>Nessun combattimento: schiera qualcosa dal bestiario, poi premi Inizia.</Text>
              ) : (
                <>
                  <Text style={[ui.text, { fontWeight: "700", marginBottom: 6 }]}>
                    {detail.combattimento.status === "attivo" ? `Round ${detail.combattimento.round}` : "In preparazione"}
                  </Text>
                  {detail.combattimento.order.map((x) => {
                    const p = x.characterId ? detail.personaggi.find((c) => c.id === x.characterId) : null;
                    const hp = p ? `${p.currentHp}/${p.maxHp} PF` : x.hp != null ? `${x.hp}/${x.maxHp} PF` : "";
                    return (
                      <View key={x.id} style={[ui.row, { justifyContent: "space-between", paddingVertical: 3 }]}>
                        <Text style={[ui.text, x.id === detail.combattimento!.turnOf && { color: colors.gold, fontWeight: "700" }, x.out && { opacity: 0.5 }]}>
                          {x.initiative} {x.id === detail.combattimento!.turnOf ? "▶ " : ""}
                          {x.characterId ? "" : "👹 "}
                          {x.name}
                          {hp ? ` · ${hp}` : ""}
                          {x.out ? ` · ${x.out}` : ""}
                        </Text>
                        {!x.characterId && canPlay && !x.out ? (
                          <View style={[ui.row, { gap: 4 }]}>
                            <Button title="💥" variant="chip" onPress={() => setAsk({ kind: "numero", title: `Danni a ${x.name}`, run: (n) => api.say(room.id, panelCommand("danni", x.name, n)) })} />
                            <Button title="💚" variant="chip" onPress={() => setAsk({ kind: "numero", title: `Cura a ${x.name}`, run: (n) => api.say(room.id, panelCommand("cura", x.name, n)) })} />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </>
              )}
              {canPlay ? (
                <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 10 }]}>
                  {detail.combattimento?.status === "attivo" ? <Button title="⏭ Avanti" variant="chip" onPress={() => say("/avanti")} /> : <Button title="⚔️ Inizia" variant="chip" onPress={() => say("/combattimento")} />}
                  {detail.combattimento ? <Button title="🏁 Termina" variant="chip" onPress={() => confirm("Terminare il combattimento?", "", () => api.say(room.id, "/termina"))} /> : null}
                </View>
              ) : !iAmMaster ? (
                <Text style={[ui.muted, { marginTop: 8 }]}>Solo il master della stanza può dare comandi di gioco.</Text>
              ) : null}
            </View>

            <Text style={ui.h2}>Registro della stanza</Text>
            <View style={ui.card}>
              {detail.registro.length === 0 ? <Text style={ui.muted}>Ancora nessuna azione.</Text> : null}
              {detail.registro.slice(0, 20).map((e) => (
                <Text key={e.id} style={[ui.muted, { marginBottom: 4 }]}>
                  {logLine(e)}
                </Text>
              ))}
            </View>
          </>
        ) : null}

        {isMasterPanel ? (
          <>
            <View style={[ui.row, { justifyContent: "space-between", marginTop: 8 }]}>
              <Text style={ui.h2}>📖 Bestiario</Text>
              <Button title="+ Nuova scheda" variant="chip" onPress={() => setAsk({ kind: "scheda", template: null })} />
            </View>
            {room && !room.closedAt ? (
              <View style={[ui.row, { gap: 6, marginBottom: 10 }]}>
                <Text style={ui.muted}>Quanti schierarne in {room.name}:</Text>
                {[1, 2, 3, 4, 6].map((n) => (
                  <Button key={n} title={`x${n}`} variant="chip" onPress={() => setCount(n)} style={n === count ? { borderColor: colors.gold } : undefined} />
                ))}
              </View>
            ) : null}
            {templates.map((t) => (
              <View key={t.id} style={ui.card}>
                <Text style={[ui.text, { fontWeight: "700" }]}>
                  {t.kind === "png" ? "🧑" : "👹"} {t.name}
                  {t.mine ? "" : "  · SRD"}
                </Text>
                <Text style={ui.muted}>
                  PF {t.hp ?? "—"} · CA {t.armorClass ?? "—"} · iniziativa {formatModifier(t.initBonus)}
                </Text>
                {t.notes ? <Text style={[ui.muted, { marginTop: 2 }]}>{t.notes}</Text> : null}
                <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]}>
                  {room && !room.closedAt ? (
                    <Button title={`⚔️ Schiera x${count}`} variant="chip" onPress={() => act(() => api.roomAction(room.id, "schiera", { scheda: t.id, quanti: count }))} />
                  ) : null}
                  {t.kind === "png" && canPlay ? (
                    <Button title="🗣️ Fai parlare" variant="chip" onPress={() => setAsk({ kind: "testo", title: `Cosa dice ${t.name}?`, run: (x) => api.say(room!.id, `🗣️ ${t.name}: «${x}»`) })} />
                  ) : null}
                  {t.mine ? (
                    <>
                      <Button title="✏️" variant="chip" onPress={() => setAsk({ kind: "scheda", template: t })} />
                      <Button title="🗑" variant="chip" onPress={() => confirm(`Cancellare ${t.name}?`, "La scheda sparisce dal bestiario.", () => api.deleteTemplate(t.id).then(() => api.templates().then(setTemplates)))} />
                    </>
                  ) : (
                    <Button title="Copia" variant="chip" onPress={() => setAsk({ kind: "scheda", template: { ...t, id: 0, name: `${t.name} capo`, mine: false } })} />
                  )}
                </View>
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>

      <AskSheet
        ask={ask}
        onClose={() => setAsk(null)}
        onDone={async (fn) => {
          setAsk(null);
          await act(fn);
          if (isMasterPanel) setTemplates(await api.templates());
        }}
        api={api}
      />
    </View>
  );
}

function AskSheet({ ask, onClose, onDone, api }: { ask: Ask | null; onClose: () => void; onDone: (fn: () => Promise<unknown>) => void; api: Api }) {
  const [text, setText] = useState("");
  const [tpl, setTpl] = useState<TemplateInput>(EMPTY_TEMPLATE);
  useEffect(() => {
    if (ask?.kind === "testo") setText(ask.initial ?? "");
    else setText("");
    if (ask?.kind === "scheda") {
      const t = ask.template;
      setTpl(t ? { tipo: t.kind, nome: t.name, pf: t.hp, ca: t.armorClass, iniziativa: t.initBonus, note: t.notes } : EMPTY_TEMPLATE);
    }
  }, [ask]);
  if (!ask) return null;

  if (ask.kind === "scheda") {
    const editing = ask.template?.mine ? ask.template.id : undefined;
    const field = (label: string, value: string, set: (v: string) => void, numeric = false) => (
      <>
        <Text style={ui.label}>{label}</Text>
        <TextInput style={ui.input} value={value} onChangeText={set} keyboardType={numeric ? "numbers-and-punctuation" : "default"} placeholderTextColor={colors.muted} />
      </>
    );
    return (
      <BottomSheet visible title={editing ? "Modifica scheda" : "Nuova scheda"} onClose={onClose}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View style={[ui.row, { gap: 8 }]}>
            <Button title="👹 Mostro" variant="chip" onPress={() => setTpl({ ...tpl, tipo: "mostro" })} style={tpl.tipo === "mostro" ? { borderColor: colors.gold } : undefined} />
            <Button title="🧑 PNG" variant="chip" onPress={() => setTpl({ ...tpl, tipo: "png" })} style={tpl.tipo === "png" ? { borderColor: colors.gold } : undefined} />
          </View>
          {field("Nome", tpl.nome, (nome) => setTpl({ ...tpl, nome }))}
          {field("PF (numero o formula, es. 2d8+2)", tpl.pf ?? "", (pf) => setTpl({ ...tpl, pf: pf.trim() || null }))}
          {field("CA", tpl.ca == null ? "" : String(tpl.ca), (v) => setTpl({ ...tpl, ca: v ? Number(v) || null : null }), true)}
          {field("Bonus di iniziativa", String(tpl.iniziativa), (v) => setTpl({ ...tpl, iniziativa: Number(v) || 0 }), true)}
          {field("Note", tpl.note, (note) => setTpl({ ...tpl, note }))}
          <Button title="Salva" style={{ marginTop: 14 }} disabled={tpl.nome.trim().length < 2} onPress={() => onDone(() => api.saveTemplate(tpl, editing))} />
        </ScrollView>
      </BottomSheet>
    );
  }

  const numeric = ask.kind === "numero";
  return (
    <BottomSheet visible title={ask.title} onClose={onClose}>
      <View style={[ui.row, { gap: 8 }]}>
        <TextInput
          style={[ui.input, { flex: 1 }]}
          value={text}
          onChangeText={(t) => setText(numeric ? t.replace(/[^0-9]/g, "") : t)}
          keyboardType={numeric ? "number-pad" : "default"}
          autoFocus
          placeholderTextColor={colors.muted}
        />
        <Button
          title="OK"
          disabled={numeric && !text}
          onPress={() => onDone(() => (ask.kind === "numero" ? ask.run(Number(text)) : ask.run(text.trim())))}
        />
      </View>
    </BottomSheet>
  );
}
