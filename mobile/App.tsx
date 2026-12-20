// App mobile di Land: accesso, stanze, chat di gioco in tempo reale e scheda del personaggio.
import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { RulesResponse } from "../src/shared/chat-types.js";
import { Api } from "./src/api";
import { defaultServerUrl } from "./src/logic";
import { setupNotifications } from "./src/notifications";
import { LoginScreen } from "./src/screens/LoginScreen";
import { NewCharacterScreen } from "./src/screens/NewCharacterScreen";
import { RoomScreen } from "./src/screens/RoomScreen";
import { RoomsScreen } from "./src/screens/RoomsScreen";
import { type SavedSession, loadServerUrl, loadSession, saveSession } from "./src/storage";
import { colors, ui } from "./src/theme";

type Screen = { name: "stanze" } | { name: "stanza"; id: number } | { name: "nuovo-personaggio"; back: Screen };

/** Indirizzo proposto: sul web lo stesso host della pagina, con Expo Go il PC che serve l'app. */
function guessServer(): string {
  if (Platform.OS === "web" && typeof location !== "undefined") return defaultServerUrl(location.hostname);
  return defaultServerUrl(Constants.expoConfig?.hostUri);
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<SavedSession | null>(null);
  const [server, setServer] = useState(guessServer());
  const [screen, setScreen] = useState<Screen>({ name: "stanze" });
  const [rules, setRules] = useState<RulesResponse | null>(null);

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

  const login = useCallback((s: SavedSession) => {
    saveSession(s);
    setServer(s.serverUrl);
    setSession(s);
    setScreen({ name: "stanze" });
  }, []);

  const logout = useCallback(() => {
    api?.logout().catch(() => {});
    saveSession(null);
    setSession(null);
    setRules(null);
  }, [api]);

  const toRooms = useCallback(() => setScreen({ name: "stanze" }), []);

  let content;
  if (!ready) {
    content = <ActivityIndicator style={{ flex: 1 }} color={colors.gold} />;
  } else if (!session || !api) {
    content = <LoginScreen initialServer={server} onLogin={login} />;
  } else if (!rules) {
    content = (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <ActivityIndicator color={colors.gold} />
        <Text style={[ui.muted, { marginTop: 12, textAlign: "center" }]}>Collegamento a {session.serverUrl}...</Text>
        <Text style={[ui.muted, { marginTop: 24, color: colors.gold }]} onPress={logout}>
          Cambia server o account
        </Text>
      </View>
    );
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
        onNewCharacter={() => setScreen({ name: "nuovo-personaggio", back: screen })}
      />
    );
  } else if (screen.name === "nuovo-personaggio") {
    const back = screen.back;
    content = <NewCharacterScreen api={api} rules={rules} onDone={() => setScreen(back)} onCancel={() => setScreen(back)} />;
  } else {
    content = (
      <RoomsScreen
        api={api}
        classes={rules.classi}
        onOpenRoom={(id) => setScreen({ name: "stanza", id })}
        onNewCharacter={() => setScreen({ name: "nuovo-personaggio", back: { name: "stanze" } })}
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
