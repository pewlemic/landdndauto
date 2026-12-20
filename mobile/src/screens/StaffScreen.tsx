// Pannello staff nell'app (moderatori e admin): riepilogo, account, tutte le stanze, registro.
// Versione essenziale della pagina web: i permessi singoli si cambiano dalla pagina.
import { useCallback, useEffect, useState } from "react";
import { Alert, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import type { AccountLogEntry, AccountSummary, AdminStats, ManagedRoom, User } from "../../../src/shared/chat-types.js";
import { type Permission, ROLE_LABELS, hasPermission } from "../../../src/shared/permissions.js";
import { type Api, ApiError } from "../api";
import { Button } from "../components/Button";
import { RoleBadge } from "../components/RoleBadge";
import { BottomSheet } from "../components/Sheet";
import { assignableRoles, canActOn, logLine, roomStatus, shortDate } from "../logic";
import { colors, ui } from "../theme";

type Tab = "riepilogo" | "account" | "stanze" | "registro";
const TABS: { id: Tab; label: string; perm: Permission }[] = [
  { id: "riepilogo", label: "📊 Riepilogo", perm: "pannello.admin" },
  { id: "account", label: "👥 Account", perm: "utenti.vedi" },
  { id: "stanze", label: "🏰 Stanze", perm: "stanze.gestisci" },
  { id: "registro", label: "📜 Registro", perm: "utenti.vedi" },
];

interface Props {
  api: Api;
  user: User;
  /** Apre una stanza nel pannello del master (per gestirla da admin). */
  onManageRoom: (id: number) => void;
  onBack: () => void;
}

export function StaffScreen({ api, user, onManageRoom, onBack }: Props) {
  const tabs = TABS.filter((t) => hasPermission(user, t.perm));
  const [tab, setTab] = useState<Tab>(tabs[0]?.id ?? "account");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [rooms, setRooms] = useState<ManagedRoom[]>([]);
  const [log, setLog] = useState<AccountLogEntry[]>([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<AccountSummary | null>(null);
  const [suspending, setSuspending] = useState<AccountSummary | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "riepilogo") setStats(await api.stats());
      if (tab === "account") setAccounts(await api.accounts());
      if (tab === "stanze") setRooms(await api.allRooms());
      if (tab === "registro") setLog(await api.staffLog());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onBack();
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api, tab, onBack]);

  useEffect(() => {
    load();
  }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    load();
  }

  const shown = accounts.filter((a) => a.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <View style={ui.screen}>
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.gold} />}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[ui.row, { justifyContent: "space-between", marginBottom: 12 }]}>
          <Text style={ui.title}>🛡️ Staff</Text>
          <Button title="Indietro" variant="secondary" onPress={onBack} />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 12 }}>
          {tabs.map((t) => (
            <Button key={t.id} title={t.label} variant="chip" onPress={() => setTab(t.id)} style={t.id === tab ? { borderColor: colors.gold } : undefined} />
          ))}
        </ScrollView>
        {error ? <Text style={[ui.error, { marginBottom: 8 }]}>{error}</Text> : null}

        {tab === "riepilogo" && stats ? (
          <View style={[ui.row, { flexWrap: "wrap", gap: 8 }]}>
            {[
              [stats.accounts, `account · ${stats.byRole.giocatore} giocatori, ${stats.byRole.master} master, ${stats.byRole.moderatore} moderatori, ${stats.byRole.admin} admin`],
              [stats.suspended, "account sospesi"],
              [stats.characters, "personaggi"],
              [stats.rooms.open, `stanze aperte (${stats.rooms.closed} chiuse)`],
              [stats.combats, "combattimenti in corso"],
              [stats.eventsLastDay, "messaggi e comandi nelle ultime 24 ore"],
              [stats.activeLastDay, "account attivi nelle ultime 24 ore"],
            ].map(([n, label]) => (
              <View key={String(label)} style={[ui.card, { width: "47%", marginBottom: 0 }]}>
                <Text style={[ui.title, { fontSize: 24 }]}>{n}</Text>
                <Text style={ui.muted}>{label}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {tab === "account" ? (
          <>
            <TextInput style={[ui.input, { marginBottom: 10 }]} value={search} onChangeText={setSearch} placeholder="Cerca per nome" placeholderTextColor={colors.muted} />
            {shown.map((a) => {
              const mine = canActOn(user, a);
              return (
                <View key={a.id} style={ui.card}>
                  <View style={[ui.row, { justifyContent: "space-between" }]}>
                    <Text style={[ui.text, { fontWeight: "700" }]}>{a.name}</Text>
                    <RoleBadge role={a.role} />
                  </View>
                  <Text style={[ui.muted, a.suspended && { color: colors.red }]}>
                    {a.suspended
                      ? `Sospeso ${a.suspended.until ? `fino al ${shortDate(a.suspended.until)}` : "a tempo indeterminato"}${a.suspended.reason ? `: ${a.suspended.reason}` : ""}`
                      : `Attivo · dal ${shortDate(a.createdAt)}`}
                  </Text>
                  {mine ? (
                    <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]}>
                      {hasPermission(user, "utenti.ruoli") ? <Button title="Livello…" variant="chip" onPress={() => setEditing(a)} /> : null}
                      {hasPermission(user, "utenti.sospendi") ? (
                        a.suspended ? (
                          <Button title="Riattiva" variant="chip" onPress={() => act(() => api.reactivate(a.id))} />
                        ) : (
                          <Button title="Sospendi…" variant="chip" onPress={() => setSuspending(a)} />
                        )
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </>
        ) : null}

        {tab === "stanze"
          ? rooms.map((r) => (
              <View key={r.id} style={ui.card}>
                <Text style={[ui.text, { fontWeight: "700" }]}>🏰 {r.name}</Text>
                <Text style={ui.muted}>
                  Master {r.masterName ?? "nessuno"} · {roomStatus(r)}
                </Text>
                <Text style={ui.muted}>
                  Codice {r.inviteCode} · ultima attività {shortDate(r.lastActivity)}
                </Text>
                <View style={[ui.row, { flexWrap: "wrap", gap: 6, marginTop: 8 }]}>
                  <Button title="Gestisci" variant="chip" onPress={() => onManageRoom(r.id)} />
                  {r.closedAt ? (
                    <Button title="🔓 Riapri" variant="chip" onPress={() => act(() => api.roomAction(r.id, "riapri"))} />
                  ) : (
                    <Button
                      title="🔒 Chiudi"
                      variant="chip"
                      onPress={() =>
                        Alert.alert(`Chiudere "${r.name}"?`, "Si potrà leggere ma non scrivere, finché non la riapri.", [
                          { text: "Annulla", style: "cancel" },
                          { text: "Chiudi", style: "destructive", onPress: () => act(() => api.roomAction(r.id, "chiudi")) },
                        ])
                      }
                    />
                  )}
                </View>
              </View>
            ))
          : null}

        {tab === "registro" ? (
          <View style={ui.card}>
            {log.length === 0 ? <Text style={ui.muted}>Ancora nessuna azione.</Text> : null}
            {log.map((e) => (
              <Text key={e.id} style={[ui.muted, { marginBottom: 6 }]}>
                {logLine(e)}
              </Text>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <BottomSheet visible={!!editing} title={`Livello di ${editing?.name ?? ""}`} onClose={() => setEditing(null)}>
        <View style={{ gap: 8 }}>
          {assignableRoles(user.role).map((r) => (
            <Button
              key={r}
              title={ROLE_LABELS[r] + (editing?.role === r ? "  ✓" : "")}
              variant={editing?.role === r ? "primary" : "secondary"}
              onPress={() => {
                const id = editing!.id;
                setEditing(null);
                act(() => api.setRole(id, r));
              }}
            />
          ))}
        </View>
      </BottomSheet>

      <SuspendSheet
        account={suspending}
        onClose={() => setSuspending(null)}
        onConfirm={(giorni, motivo) => {
          const id = suspending!.id;
          setSuspending(null);
          act(() => api.suspend(id, giorni, motivo));
        }}
      />
    </View>
  );
}

function SuspendSheet({ account, onClose, onConfirm }: { account: AccountSummary | null; onClose: () => void; onConfirm: (days: number | null, reason: string | null) => void }) {
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");
  useEffect(() => {
    setDays("7");
    setReason("");
  }, [account]);
  return (
    <BottomSheet visible={!!account} title={`Sospendere ${account?.name ?? ""}?`} onClose={onClose}>
      <Text style={ui.label}>Giorni (vuoto = a tempo indeterminato)</Text>
      <TextInput style={ui.input} value={days} onChangeText={(t) => setDays(t.replace(/[^0-9]/g, ""))} keyboardType="number-pad" placeholderTextColor={colors.muted} />
      <Text style={ui.label}>Motivo (facoltativo)</Text>
      <TextInput style={ui.input} value={reason} onChangeText={setReason} placeholderTextColor={colors.muted} />
      <Button title="Sospendi" variant="danger" style={{ marginTop: 14 }} onPress={() => onConfirm(days ? Number(days) : null, reason.trim() || null)} />
    </BottomSheet>
  );
}
