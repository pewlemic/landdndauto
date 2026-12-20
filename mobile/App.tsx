// App mobile di Land. Percorso: account (accesso o registrazione) → il tuo personaggio
// (lo crei se non c'è, altrimenti lo confermi) → stanze → chat di gioco in tempo reale.
import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { MeResponse, RulesResponse } from "../src/shared/chat-types.js";
import { hasPermission } from "../src/shared/permissions.js";
import { Api } from "./src/api";
import { defaultServerUrl } from "./src/logic";
import { setupNotifications } from "./src/notifications";
import { CharacterScreen } from "./src/screens/CharacterScreen";
import { LoginScreen } from "./src/screens/LoginScreen";
import { MasterScreen } from "./src/screens/MasterScreen";
import { NewCharacterScreen } from "./src/screens/NewCharacterScreen";
import { RoomScreen } from "./src/screens/RoomScreen";
import { RoomsScreen } from "./src/screens/RoomsScreen";
import { StaffScreen } from "./src/screens/StaffScreen";
import { type SavedSession, loadServerUrl, loadSession, saveSession } from "./src/storage";
import { colors, ui } from "./src/theme";

type Screen =
  | { name: "personaggio" } // conferma (o creazione) del personaggio prima di entrare
  | { name: "stanze" }
  | { name: "stanza"; id: number }
  | { name: "nuovo-personaggio" }
  | { name: "master"; room?: number } // pannello del master (anche l'admin per le stanze degli altri)
  | { name: "staff" }; // pannello staff: moderatori e admin

/** Indirizzo proposto: sul web lo stesso host della pagina, con Expo Go il PC che serve l'app. */
function guessServer(): string {
  if (Platform.OS === "web" && typeof location !== "undefined") return defaultServerUrl(location.hostname);
  return defaultServerUrl(Constants.expoConfig?.hostUri);
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<SavedSession | null>(null);
  const [server, setServer] = useState(guessServer());
  const [screen, setScreen] = useState<Screen>({ name: "personaggio" });
  const [rules, setRules] = useState<RulesResponse | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);

  useEffect(() => {
    setupNotifications();
    Promise.all([loadSession(), loadServerUrl()]).then(([s, url]) => {
      if (s) setSession(s);
      if (url) setServer(url);
      setReady(true);
    });
  }, []);

  const api = useMemo(() => (session ? new Api(session.serverUrl, session.token) : null), [session]);

  // Classi, abilità e incantesimi: servono a scheda e creazione del personaggio.
  useEffect(() => {
    if (api && !rules) api.rules().then(setRules).catch(() => {});
  }, [api, rules]);

  // Chi sono e qual è il mio personaggio (uno solo per account).
  const logoutRef = useCallback(() => {
    saveSession(null);
    setSession(null);
    setRules(null);
    setMe(null);
  }, []);
  useEffect(() => {
    if (!api || me) return;
    api
      .me()
      .then(setMe)
      .catch((e: { status?: number }) => {
        if (e.status === 401) logoutRef(); // token scaduto o database ricreato
      });
  }, [api, me, logoutRef]);

  const login = useCallback((s: SavedSession) => {
    saveSession(s);
    setServer(s.serverUrl);
    setSession(s);
    setMe(null);
    setScreen({ name: "personaggio" });
  }, []);

  const logout = useCallback(() => {
    api?.logout().catch(() => {});
    logoutRef();
  }, [api, logoutRef]);

  const toRooms = useCallback(() => setScreen({ name: "stanze" }), []);

  let content;
  if (!ready) {
    content = <ActivityIndicator style={{ flex: 1 }} color={colors.gold} />;
  } else if (!session || !api) {
    content = <LoginScreen initialServer={server} onLogin={login} />;
  } else if (!rules || !me) {
    content = (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <ActivityIndicator color={colors.gold} />
        <Text style={[ui.muted, { marginTop: 12, textAlign: "center" }]}>Collegamento a {session.serverUrl}...</Text>
        <Text style={[ui.muted, { marginTop: 24, color: colors.gold }]} onPress={logout}>
          Cambia server o account
        </Text>
      </View>
    );
  } else if (screen.name === "personaggio" && !me.personaggio) {
    // Primo accesso: si crea il personaggio dell'account prima di entrare.
    content = (
      <NewCharacterScreen
        api={api}
        rules={rules}
        onDone={(c) => setMe({ ...me, personaggio: c })}
        onSkip={hasPermission(me.utente, "stanze.crea") ? toRooms : undefined}
        onLogout={logout}
      />
    );
  } else if (screen.name === "personaggio" && me.personaggio) {
    content = <CharacterScreen character={me.personaggio} rules={rules} userName={me.utente.name} onEnter={toRooms} onLogout={logout} />;
  } else if (screen.name === "stanza") {
    content = (
      <RoomScreen
        key={screen.id}
        api={api}
        token={session.token}
        user={session.user}
        roomId={screen.id}
        classes={rules.classi}
        skills={rules.abilita}
        spells={rules.incantesimi}
        onBack={toRooms}
      />
    );
  } else if (screen.name === "nuovo-personaggio") {
    content = (
      <NewCharacterScreen
        api={api}
        rules={rules}
        onDone={(c) => {
          setMe({ ...me, personaggio: c });
          setScreen({ name: "personaggio" });
        }}
        onCancel={toRooms}
      />
    );
  } else if (screen.name === "master") {
    content = (
      <MasterScreen
        key={screen.room ?? 0}
        api={api}
        user={me.utente}
        classes={rules.classi}
        initialRoom={screen.room}
        onOpenRoom={(id) => setScreen({ name: "stanza", id })}
        onBack={toRooms}
      />
    );
  } else if (screen.name === "staff") {
    content = <StaffScreen api={api} user={me.utente} onManageRoom={(id) => setScreen({ name: "master", room: id })} onBack={toRooms} />;
  } else {
    content = (
      <RoomsScreen
        api={api}
        classes={rules.classi}
        onOpenRoom={(id) => setScreen({ name: "stanza", id })}
        onNewCharacter={() => setScreen({ name: "nuovo-personaggio" })}
        onOpenPanel={(fresh, name) => {
          setMe({ ...me, utente: fresh }); // livello e permessi appena letti dal server
          setScreen(name === "master" ? { name: "master" } : { name: "staff" });
        }}
        onLogout={logout}
      />
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      {screen.name === "stanza" && session && rules ? (
        <View style={ui.screen}>{content}</View>
      ) : (
        <SafeAreaView style={ui.screen}>{content}</SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}
