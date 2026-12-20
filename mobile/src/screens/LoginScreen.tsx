import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from "react-native";
import { Api, ApiError } from "../api";
import { Button } from "../components/Button";
import { normalizeServerUrl } from "../logic";
import type { SavedSession } from "../storage";
import { colors, ui } from "../theme";

export function LoginScreen({ initialServer, onLogin }: { initialServer: string; onLogin: (s: SavedSession) => void }) {
  const [server, setServer] = useState(initialServer);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"accedi" | "registrati">("accedi");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const serverUrl = normalizeServerUrl(server);
    const api = new Api(serverUrl);
    try {
      const r = mode === "accedi" ? await api.login(name.trim(), password) : await api.register(name.trim(), password);
      onLogin({ serverUrl, token: r.token, user: r.user });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Qualcosa è andato storto");
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={ui.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={{ padding: 24, paddingTop: 60 }} keyboardShouldPersistTaps="handled">
        <Text style={[ui.title, { fontSize: 40, textAlign: "center" }]}>⚔️ Land</Text>
        <Text style={[ui.muted, { textAlign: "center", marginBottom: 28 }]}>Gioco di ruolo in chat</Text>

        <View style={ui.card}>
          <View style={[ui.row, { gap: 8, marginBottom: 6 }]}>
            <Button title="Accedi" variant={mode === "accedi" ? "primary" : "secondary"} onPress={() => setMode("accedi")} style={{ flex: 1 }} />
            <Button
              title="Nuovo account"
              variant={mode === "registrati" ? "primary" : "secondary"}
              onPress={() => setMode("registrati")}
              style={{ flex: 1 }}
            />
          </View>

          <Text style={ui.label}>Nome</Text>
          <TextInput testID="nome" style={ui.input} value={name} onChangeText={setName} autoCapitalize="none" autoCorrect={false} placeholder="es. Giocatore1" placeholderTextColor={colors.muted} />
          <Text style={ui.label}>Password{mode === "registrati" ? " (almeno 8 caratteri)" : ""}</Text>
          <TextInput testID="password" style={ui.input} value={password} onChangeText={setPassword} secureTextEntry onSubmitEditing={submit} />

          {error ? <Text style={ui.error}>{error}</Text> : null}
          <Button testID="entra" title={mode === "accedi" ? "Entra" : "Crea account"} onPress={submit} busy={busy} disabled={!name.trim() || !password} style={{ marginTop: 16 }} />
        </View>

        <View style={ui.card}>
          <Text style={ui.label}>Indirizzo del server</Text>
          <TextInput testID="server" style={ui.input} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <Text style={[ui.muted, { marginTop: 6 }]}>
            È il PC dove gira "npm run server". Di solito l'app lo trova da sola; se non si collega, scrivi l'indirizzo IP del PC, es. http://192.168.1.20:3000
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
