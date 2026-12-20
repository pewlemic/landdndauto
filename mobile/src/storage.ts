// Salvataggio dell'accesso sul telefono: SecureStore (cifrato) su Android/iOS, localStorage sul web.
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export interface SavedSession {
  serverUrl: string;
  token: string;
  user: { id: number; name: string };
}

const KEY = "land.session";
const SERVER_KEY = "land.server";

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === "web") return globalThis.localStorage?.getItem(key) ?? null;
  return SecureStore.getItemAsync(key);
}

async function setItem(key: string, value: string | null): Promise<void> {
  if (Platform.OS === "web") {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
    return;
  }
  if (value === null) await SecureStore.deleteItemAsync(key);
  else await SecureStore.setItemAsync(key, value);
}

export async function loadSession(): Promise<SavedSession | null> {
  try {
    const raw = await getItem(KEY);
    return raw ? (JSON.parse(raw) as SavedSession) : null;
  } catch {
    return null;
  }
}

export async function saveSession(s: SavedSession | null): Promise<void> {
  await setItem(KEY, s ? JSON.stringify(s) : null);
  if (s) await setItem(SERVER_KEY, s.serverUrl);
}

/** Ultimo indirizzo del server usato (resta anche dopo l'uscita). */
export async function loadServerUrl(): Promise<string | null> {
  return getItem(SERVER_KEY).catch(() => null);
}
