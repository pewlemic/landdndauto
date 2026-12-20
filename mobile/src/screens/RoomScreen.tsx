// La stanza di gioco: chat in tempo reale, scheda del personaggio e gruppo.
import { useEffect, useMemo, useState } from "react";
import { BackHandler, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Character, CharacterClass, Skill, Spell } from "../../../src/core/types.js";
import type { RoomEvent, User } from "../../../src/shared/chat-types.js";
import type { Api } from "../api";
import { Bar } from "../components/Bar";
import { Button } from "../components/Button";
import { CharacterSheet } from "../components/CharacterSheet";
import { CombatPanel } from "../components/CombatPanel";
import { BottomSheet } from "../components/Sheet";
import { type QuickAction, buildOutgoing, canCast, castCommand, charactersInPlay, eventAuthor, isMyTurn, quickActionsFor, turnName } from "../logic";
import { enablePush } from "../notifications";
import { colors, ui } from "../theme";
import { useRoom } from "../useRoom";

interface Props {
  api: Api;
  token: string;
  user: User;
  roomId: number;
  classes: CharacterClass[];
  skills: Skill[];
  spells: Spell[];
  onBack: () => void;
  onNewCharacter: () => void;
}

type Tab = "chat" | "scheda" | "turni" | "gruppo";

const TAB_LABELS: Record<Tab, string> = { chat: "💬 Chat", scheda: "📜 Scheda", turni: "⚔️ Turni", gruppo: "🛡 Gruppo" };

export function RoomScreen({ api, token, user, roomId, classes, skills, spells, onBack, onNewCharacter }: Props) {
  const room = useRoom(api, token, roomId);
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>("chat");
  const [text, setText] = useState("");
  const [targetId, setTargetId] = useState<number | null>(null);
  const [spellPicker, setSpellPicker] = useState(false);
  const [spellTarget, setSpellTarget] = useState<string | null>(null);
  const [numberAsk, setNumberAsk] = useState<QuickAction | null>(null);
  const [amount, setAmount] = useState("");
  const [myCharacters, setMyCharacters] = useState<Character[] | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<string | null>(null);

  const isMaster = room.info?.ruolo === "master";
  const me = room.members.find((m) => m.userId === user.id);
  const inPlay = useMemo(() => charactersInPlay(room.members, room.characters), [room.members, room.characters]);
  const myCharacter = me?.characterId ? room.characters.get(me.characterId) : undefined;
  // Il master agisce sul personaggio scelto come bersaglio; il giocatore sul proprio.
  const target = isMaster ? inPlay.find((c) => c.id === targetId) ?? null : null;
  const activeCharacter = isMaster ? (target ?? inPlay[0] ?? null) : myCharacter ?? null;
  const needsCharacter = room.info !== null && !isMaster && !myCharacter;

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack]);

  // L'avviso "tocca a te" resta in alto qualche secondo.
  useEffect(() => {
    if (!room.notice) return;
    const t = setTimeout(room.clearNotice, 7000);
    return () => clearTimeout(t);
  }, [room.notice, room.clearNotice]);

  useEffect(() => {
    if (needsCharacter && myCharacters === null) api.me().then((r) => setMyCharacters(r.personaggi)).catch(() => setMyCharacters([]));
  }, [needsCharacter, myCharacters, api]);

  /** Invia un comando o un messaggio; il master lo indirizza al personaggio bersaglio. */
  function sendCommand(command: string, as: Character | null = target) {
    const out = buildOutgoing(command, room.info?.ruolo === "master" ? "master" : "giocatore", isMaster ? as?.name ?? null : null);
    return room.write(out);
  }

  function submit() {
    if (!text.trim()) return;
    if (sendCommand(text)) setText("");
  }

  function quick(a: QuickAction) {
    if (a.command === null) return openSpells();
    if (a.askNumber) {
      setAmount("");
      return setNumberAsk(a);
    }
    sendCommand(a.command);
  }

  function openSpells() {
    setSpellTarget(null);
    setSpellPicker(true);
  }

  function cast(spell: Spell, from: Character | null) {
    sendCommand(castCommand(spell, spellTarget), from);
    setSpellPicker(false);
  }

  const castingCharacter = isMaster ? target : myCharacter ?? null;
  const castable = castingCharacter
    ? castingCharacter.knownSpells.map((id) => spells.find((s) => s.id === id)).filter((s): s is Spell => s !== undefined)
    : [];
  const typingNames = room.typing
    .filter((id) => id !== user.id)
    .map((id) => room.members.find((m) => m.userId === id))
    .map((m) => m?.characterName ?? m?.userName)
    .filter(Boolean);
  const reversed = useMemo(() => [...room.events].reverse(), [room.events]);

  return (
    <KeyboardAvoidingView style={[ui.screen, { paddingTop: insets.top }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      {/* Intestazione */}
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Indietro">
          <Text style={{ color: colors.gold, fontSize: 28, paddingRight: 10 }}>‹</Text>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={[ui.text, { fontSize: 18, fontWeight: "700" }]} numberOfLines={1}>
            {room.info?.name ?? "Caricamento..."}
          </Text>
          <Text style={ui.muted}>
            <Text style={{ color: room.connection === "online" ? colors.green : room.connection === "offline" ? colors.red : colors.gold }}>●</Text>{" "}
            {room.connection === "online" ? `${room.online.length} online` : room.connection === "offline" ? "offline, riprovo..." : "connessione..."}
            {isMaster ? " · sei il master" : myCharacter ? ` · giochi ${myCharacter.name}` : ""}
          </Text>
        </View>
      </View>
      <View style={styles.tabs}>
        {(["chat", "scheda", "turni", "gruppo"] as Tab[]).map((t) => (
          <Pressable key={t} onPress={() => setTab(t)} style={[styles.tab, tab === t && styles.tabOn]} accessibilityRole="tab">
            <Text style={[styles.tabText, tab === t && { color: colors.bg }]} numberOfLines={1}>
              {TAB_LABELS[t]}
            </Text>
          </Pressable>
        ))}
      </View>

      {room.notice ? (
        <Pressable onPress={() => { room.clearNotice(); setTab("turni"); }} style={styles.notice} accessibilityRole="alert">
          <Text style={{ color: colors.bg, fontWeight: "800" }}>{room.notice.title}</Text>
          <Text style={{ color: colors.bg }}>{room.notice.body}</Text>
        </Pressable>
      ) : turnName(room.combat) && tab !== "turni" ? (
        <Pressable onPress={() => setTab("turni")} style={[styles.turnStrip, isMyTurn(room.combat, user.id) && styles.turnStripMine]}>
          <Text style={{ color: isMyTurn(room.combat, user.id) ? colors.bg : colors.text, fontWeight: "700" }}>
            ⚔️ Round {room.combat!.round} · {isMyTurn(room.combat, user.id) ? "tocca a te!" : `tocca a ${turnName(room.combat)}`}
          </Text>
        </Pressable>
      ) : null}

      {needsCharacter ? (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <View style={ui.card}>
            <Text style={ui.h2}>Con quale personaggio giochi?</Text>
            {myCharacters === null ? <Text style={ui.muted}>Caricamento...</Text> : null}
            {myCharacters?.length === 0 ? <Text style={[ui.muted, { marginBottom: 10 }]}>Non hai ancora personaggi.</Text> : null}
            {myCharacters?.map((c) => (
              <Button
                key={c.id}
                title={`${c.name} · ${classes.find((k) => k.id === c.classId)?.name ?? c.classId} liv. ${c.level}`}
                variant="secondary"
                style={{ marginBottom: 8 }}
                onPress={() =>
                  api
                    .chooseCharacter(roomId, c.id)
                    .then(room.refreshMembers)
                    .catch((e: Error) => setChooseError(e.message))
                }
              />
            ))}
            {chooseError ? <Text style={ui.error}>{chooseError}</Text> : null}
            <Button title="+ Crea un personaggio" onPress={onNewCharacter} style={{ marginTop: 6 }} />
          </View>
        </ScrollView>
      ) : tab === "chat" ? (
        <View style={{ flex: 1 }}>
          <FlatList
            testID="chat"
            data={reversed}
            inverted
            keyExtractor={(e) => String(e.id)}
            renderItem={({ item }) => <EventBubble event={item} mine={item.userId === user.id} />}
            contentContainerStyle={{ padding: 12 }}
            ListHeaderComponent={
              <>
                {room.pending.map((p) => (
                  <Text key={p.clientId} style={[ui.muted, { textAlign: "right", marginVertical: 4 }]}>
                    ⏳ {p.text}
                  </Text>
                ))}
                {typingNames.length ? <Text style={[ui.muted, { fontStyle: "italic" }]}>{typingNames.join(", ")} sta scrivendo...</Text> : null}
              </>
            }
          />

          {room.error ? (
            <Pressable onPress={room.clearError} style={styles.errorBar}>
              <Text style={{ color: colors.text }}>⚠️ {room.error}</Text>
            </Pressable>
          ) : null}

          {isMaster && inPlay.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
              <Text style={[ui.muted, { alignSelf: "center" }]}>Bersaglio:</Text>
              <Button title="nessuno" variant="chip" onPress={() => setTargetId(null)} style={targetId === null ? styles.chipOn : undefined} />
              {inPlay.map((c) => (
                <Button key={c.id} title={c.name} variant="chip" onPress={() => setTargetId(c.id)} style={targetId === c.id ? styles.chipOn : undefined} />
              ))}
            </ScrollView>
          ) : null}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
            {quickActionsFor(isMaster ? "master" : "giocatore").map((a) => (
              <Button
                key={a.label}
                title={a.label}
                variant="chip"
                onPress={() => quick(a)}
                disabled={isMaster && !target && a.command !== "/segreto 1d20" && a.command !== "/tira 1d20"}
              />
            ))}
          </ScrollView>

          <View style={[styles.composer, { paddingBottom: 8 + insets.bottom }]}>
            <TextInput
              testID="messaggio"
              style={[ui.input, { flex: 1, maxHeight: 110 }]}
              value={text}
              onChangeText={(t) => {
                setText(t);
                room.notifyTyping();
              }}
              placeholder={isMaster ? (target ? `Narra, o /comando per ${target.name}` : "Narra la scena...") : "Parla, o scrivi /aiuto"}
              placeholderTextColor={colors.muted}
              multiline
              onSubmitEditing={submit}
              blurOnSubmit={false}
            />
            <Button testID="invia" title="➤" onPress={submit} disabled={!text.trim()} style={{ paddingHorizontal: 14 }} />
          </View>
        </View>
      ) : tab === "scheda" ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 + insets.bottom }}>
          {isMaster && inPlay.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.stripContent, { paddingHorizontal: 0, marginBottom: 12 }]}>
              {inPlay.map((c) => (
                <Button key={c.id} title={c.name} variant="chip" onPress={() => setTargetId(c.id)} style={activeCharacter?.id === c.id ? styles.chipOn : undefined} />
              ))}
            </ScrollView>
          ) : null}
          <LastResult events={room.events} characterId={activeCharacter?.id ?? null} />
          {activeCharacter ? (
            <CharacterSheet
              character={activeCharacter}
              cls={classes.find((k) => k.id === activeCharacter.classId)}
              skills={skills}
              spells={spells}
              onCommand={(cmd) => sendCommand(cmd, activeCharacter)}
              onCast={(s) => {
                if (isMaster) setTargetId(activeCharacter.id);
                if (s.effectType === "cura" || s.saveAbility) {
                  // Serve un bersaglio: apriamo la scelta con questo incantesimo in evidenza.
                  setSpellTarget(null);
                  setSpellPicker(true);
                } else {
                  sendCommand(castCommand(s), activeCharacter);
                }
              }}
            />
          ) : (
            <Text style={ui.muted}>{isMaster ? "Nessun giocatore ha ancora scelto un personaggio." : "Scegli un personaggio per vedere la scheda."}</Text>
          )}
        </ScrollView>
      ) : tab === "turni" ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 + insets.bottom }}>
          <CombatPanel
            combat={room.combat}
            effects={room.effects}
            characters={room.characters}
            userId={user.id}
            isMaster={isMaster}
            send={(cmd) => room.write(cmd)}
            pushStatus={pushStatus}
            onEnablePush={() => enablePush(api).then(setPushStatus).catch(() => setPushStatus("Non sono riuscito ad attivare le notifiche."))}
          />
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          {room.info?.inviteCode ? (
            <View style={ui.card}>
              <Text style={ui.h2}>Codice d'invito</Text>
              <Text selectable style={{ color: colors.gold, fontSize: 32, fontWeight: "800", letterSpacing: 4 }}>
                {room.info.inviteCode}
              </Text>
              <Text style={ui.muted}>Mandalo ai giocatori: lo scrivono in "Entra con un codice".</Text>
            </View>
          ) : null}
          {room.members.map((m) => {
            const c = m.characterId ? room.characters.get(m.characterId) : undefined;
            const online = room.online.includes(m.userId);
            return (
              <View key={m.userId} style={ui.card}>
                <View style={[ui.row, { justifyContent: "space-between" }]}>
                  <Text style={[ui.text, { fontWeight: "700" }]}>
                    <Text style={{ color: online ? colors.green : colors.muted }}>●</Text> {c?.name ?? m.userName}
                  </Text>
                  <Text style={{ color: m.role === "master" ? colors.gold : colors.muted }}>{m.role === "master" ? "Master" : m.userName}</Text>
                </View>
                {c ? (
                  <View style={{ marginTop: 8 }}>
                    <Text style={[ui.muted, { marginBottom: 4 }]}>
                      {classes.find((k) => k.id === c.classId)?.name} liv. {c.level} · CA {c.armorClass}
                    </Text>
                    <Bar ratio={c.currentHp / Math.max(1, c.maxHp)} color={c.currentHp * 2 > c.maxHp ? colors.green : colors.red} label={`${c.currentHp} / ${c.maxHp} PF`} />
                  </View>
                ) : m.role === "giocatore" ? (
                  <Text style={ui.muted}>Non ha ancora scelto il personaggio</Text>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      )}

      {/* Scelta dell'incantesimo */}
      <BottomSheet visible={spellPicker} title={castingCharacter ? `Incantesimi di ${castingCharacter.name}` : "Incantesimi"} onClose={() => setSpellPicker(false)}>
        {!castingCharacter ? <Text style={ui.muted}>{isMaster ? "Scegli prima un bersaglio: è lui a lanciare." : "Nessun personaggio."}</Text> : null}
        {castingCharacter && castable.length === 0 ? <Text style={ui.muted}>Questo personaggio non conosce incantesimi.</Text> : null}
        {castable.length ? (
          <>
            <Text style={ui.label}>Su chi? (per cure e incantesimi con tiro salvezza)</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.stripContent, { paddingHorizontal: 0 }]}>
              <Button title="nessuno / nemico" variant="chip" onPress={() => setSpellTarget(null)} style={spellTarget === null ? styles.chipOn : undefined} />
              {inPlay.map((c) => (
                <Button key={c.id} title={c.name} variant="chip" onPress={() => setSpellTarget(c.name)} style={spellTarget === c.name ? styles.chipOn : undefined} />
              ))}
            </ScrollView>
          </>
        ) : null}
        <ScrollView style={{ marginTop: 8 }}>
          {castable.map((s) => {
            const ok = castingCharacter ? canCast(castingCharacter, s) : false;
            return (
              <Pressable key={s.id} disabled={!ok} onPress={() => cast(s, castingCharacter)} style={({ pressed }) => [styles.spellRow, !ok && { opacity: 0.4 }, pressed && { opacity: 0.6 }]}>
                <Text style={[ui.text, { fontWeight: "700" }]}>
                  ✨ {s.name} <Text style={ui.muted}>{s.level === 0 ? "trucchetto" : `${s.level}° liv.`}</Text>
                </Text>
                <Text style={ui.muted} numberOfLines={2}>
                  {s.description}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </BottomSheet>

      {/* Numero per danni, cure e PE */}
      <BottomSheet visible={numberAsk !== null} title={numberAsk?.askNumber ?? ""} onClose={() => setNumberAsk(null)}>
        <View style={[ui.row, { gap: 8 }]}>
          <TextInput style={[ui.input, { flex: 1 }]} value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9]/g, ""))} keyboardType="number-pad" autoFocus placeholder="es. 7" placeholderTextColor={colors.muted} />
          <Button
            title="Invia"
            disabled={!amount}
            onPress={() => {
              if (numberAsk?.command) sendCommand(`${numberAsk.command} ${amount}`);
              setNumberAsk(null);
            }}
          />
        </View>
      </BottomSheet>
    </KeyboardAvoidingView>
  );
}

function EventBubble({ event: e, mine }: { event: RoomEvent; mine: boolean }) {
  if (e.kind === "sistema") return <Text style={styles.system}>— {e.text} —</Text>;
  const secret = e.visibleTo !== null;
  return (
    <View style={[styles.bubble, mine && styles.mine, e.kind === "narrazione" && styles.narration, e.kind === "comando" && styles.command]}>
      <Text style={[styles.author, e.kind === "narrazione" && { color: colors.gold }]}>
        {eventAuthor(e)}
        {secret ? "  🤫 privato" : ""}
      </Text>
      {e.kind === "comando" && e.input ? <Text style={styles.input}>{e.input}</Text> : null}
      <Text style={[ui.text, e.kind === "narrazione" && { fontStyle: "italic" }]}>
        {e.kind === "comando" ? "🎲 " : ""}
        {e.text}
      </Text>
    </View>
  );
}

/** Ultimo risultato di un comando del personaggio, mostrato in cima alla scheda. */
function LastResult({ events, characterId }: { events: RoomEvent[]; characterId: number | null }) {
  if (characterId === null) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "comando" && e.characterId === characterId) {
      return (
        <View style={[ui.card, { borderColor: colors.gold }]}>
          <Text style={ui.muted}>Ultimo tiro · {e.input}</Text>
          <Text style={[ui.text, { marginTop: 4 }]}>🎲 {e.text}</Text>
        </View>
      );
    }
  }
  return null;
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border },
  tabs: { flexDirection: "row", gap: 6, padding: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  tab: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center", backgroundColor: colors.panel },
  tabOn: { backgroundColor: colors.gold },
  tabText: { color: colors.text, fontWeight: "600", fontSize: 13 },
  notice: { backgroundColor: colors.gold, paddingVertical: 8, paddingHorizontal: 14 },
  turnStrip: { backgroundColor: colors.panelAlt, paddingVertical: 6, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: colors.border },
  turnStripMine: { backgroundColor: colors.gold },
  bubble: {
    backgroundColor: colors.panel,
    borderRadius: 12,
    padding: 10,
    marginVertical: 4,
    maxWidth: "88%",
    alignSelf: "flex-start",
    borderWidth: 1,
    borderColor: colors.border,
  },
  mine: { alignSelf: "flex-end", backgroundColor: "#33291f" },
  narration: { maxWidth: "100%", alignSelf: "stretch", borderColor: colors.goldDark, backgroundColor: "#211a12" },
  command: { borderLeftWidth: 4, borderLeftColor: colors.purple },
  author: { color: colors.blue, fontWeight: "700", fontSize: 13, marginBottom: 2 },
  input: { color: colors.muted, fontSize: 12, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), marginBottom: 2 },
  system: { color: colors.muted, textAlign: "center", fontSize: 12, marginVertical: 6 },
  errorBar: { backgroundColor: "#4a1f1b", padding: 10, marginHorizontal: 10, borderRadius: 8 },
  strip: { flexGrow: 0, borderTopWidth: 1, borderTopColor: colors.border },
  stripContent: { gap: 6, paddingHorizontal: 10, paddingVertical: 7 },
  chipOn: { backgroundColor: colors.goldDark, borderColor: colors.gold },
  composer: { flexDirection: "row", gap: 8, paddingHorizontal: 10, paddingTop: 8, alignItems: "flex-end", borderTopWidth: 1, borderTopColor: colors.border },
  spellRow: { paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.border },
});
