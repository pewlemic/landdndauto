import { useCallback, useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import type { CharacterClass } from "../../../src/core/types.js";
import type { MeResponse, User } from "../../../src/shared/chat-types.js";
import { type Api, ApiError } from "../api";
import { hasPermission } from "../../../src/shared/permissions.js";
import { Button } from "../components/Button";
import { RoleBadge } from "../components/RoleBadge";
import { colors, ui } from "../theme";

interface Props {
  api: Api;
  classes: CharacterClass[];
  onOpenRoom: (id: number) => void;
  onNewCharacter: () => void;
  /** Apre il pannello del master o quello dello staff. */
  onOpenPanel: (user: User, panel: "master" | "staff") => void;
  onLogout: () => void;
}

export function RoomsScreen({ api, classes, onOpenRoom, onNewCharacter, onOpenPanel, onLogout }: Props) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState("");
  const [roomName, setRoomName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setMe(await api.me());
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onLogout();
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api, onLogout]);

  useEffect(() => {
    load();
  }, [load]);

  async function action(key: string, fn: () => Promise<{ id: number }>) {
    setBusy(key);
    setError(null);
    try {
      const room = await fn();
      onOpenRoom(room.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const className = (id: string) => classes.find((c) => c.id === id)?.name ?? id;

  return (
    <ScrollView
      style={ui.screen}
      contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.gold} />}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[ui.row, { justifyContent: "space-between", marginBottom: 16 }]}>
        <View>
          <Text style={ui.title}>Le tue stanze</Text>
          <View style={[ui.row, { gap: 6 }]}>
            <Text style={ui.muted}>
              Ciao {me?.utente.name ?? ""}
              {me?.personaggio ? ` · giochi ${me.personaggio.name}` : ""}
            </Text>
            {me ? <RoleBadge role={me.utente.role} /> : null}
          </View>
        </View>
        <Button title="Esci" variant="secondary" onPress={onLogout} />
      </View>

      {error ? <Text style={[ui.error, { marginBottom: 12 }]}>{error}</Text> : null}

      {me && (hasPermission(me.utente, "pannello.master") || hasPermission(me.utente, "utenti.vedi")) ? (
        <View style={[ui.row, { gap: 8, marginBottom: 12 }]}>
          {hasPermission(me.utente, "pannello.master") ? (
            <Button testID="pannello-master" title="🎲 Pannello master" variant="secondary" style={{ flex: 1 }} onPress={() => onOpenPanel(me.utente, "master")} />
          ) : null}
          {hasPermission(me.utente, "utenti.vedi") ? (
            <Button testID="pannello-staff" title="🛡️ Staff" variant="secondary" style={{ flex: 1 }} onPress={() => onOpenPanel(me.utente, "staff")} />
          ) : null}
        </View>
      ) : null}

      {me && me.stanze.length === 0 ? <Text style={[ui.muted, { marginBottom: 12 }]}>Non sei ancora in nessuna stanza: entra con un codice o creane una.</Text> : null}
      {me?.stanze.map((r) => (
        <Pressable key={r.id} testID={`stanza-${r.id}`} onPress={() => onOpenRoom(r.id)} style={({ pressed }) => [ui.card, pressed && { opacity: 0.7 }]}>
          <View style={[ui.row, { justifyContent: "space-between" }]}>
            <Text style={[ui.text, { fontSize: 18, fontWeight: "700" }]}>🏰 {r.name}{r.closedAt ? " 🔒" : ""}</Text>
            <Text style={{ color: r.role === "master" ? colors.gold : colors.blue, fontWeight: "700" }}>{r.role === "master" ? "Master" : "Giocatore"}</Text>
          </View>
          {r.inviteCode ? <Text style={[ui.muted, { marginTop: 4 }]}>Codice d'invito: {r.inviteCode}</Text> : null}
        </Pressable>
      ))}

      <View style={ui.card}>
        <Text style={ui.h2}>Entra con un codice</Text>
        <View style={[ui.row, { gap: 8 }]}>
          <TextInput testID="codice" style={[ui.input, { flex: 1 }]} value={code} onChangeText={setCode} autoCapitalize="characters" placeholder="es. K7PQ2M" placeholderTextColor={colors.muted} />
          <Button title="Entra" onPress={() => action("join", () => api.joinRoom(code))} disabled={code.trim().length < 4} busy={busy === "join"} />
        </View>
      </View>

      {hasPermission(me?.utente, "stanze.crea") ? (
      <View style={ui.card}>
        <Text style={ui.h2}>Crea una stanza (sarai il master)</Text>
        <View style={[ui.row, { gap: 8 }]}>
          <TextInput style={[ui.input, { flex: 1 }]} value={roomName} onChangeText={setRoomName} placeholder="Nome della stanza" placeholderTextColor={colors.muted} />
          <Button title="Crea" onPress={() => action("create", () => api.createRoom(roomName.trim()))} disabled={!roomName.trim()} busy={busy === "create"} />
        </View>
      </View>
      ) : null}

      <View style={ui.card}>
        <Text style={ui.h2}>Il tuo personaggio</Text>
        {me && !me.personaggio ? (
          <>
            <Text style={[ui.muted, { marginBottom: 8 }]}>Non hai ancora un personaggio: ti serve per entrare nelle stanze come giocatore.</Text>
            <Button title="+ Crea il tuo personaggio" onPress={onNewCharacter} />
          </>
        ) : null}
        {me?.personaggio ? (
          <Text style={ui.text}>
            🧙 {me.personaggio.name} · {className(me.personaggio.classId)} liv. {me.personaggio.level} · PF {me.personaggio.currentHp}/{me.personaggio.maxHp}
          </Text>
        ) : null}
      </View>
    </ScrollView>
  );
}
