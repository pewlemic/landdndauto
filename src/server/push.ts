// Notifiche push sul telefono tramite il servizio gratuito di Expo (https://docs.expo.dev/push-notifications/sending-notifications/).
// Funzionano con una "development build" o un'app pubblicata; in Expo Go su Android non arrivano.
// Se il server non raggiunge Expo, l'errore si scrive nel terminale e il gioco continua.
import type { Db } from "../db/database.js";

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/** Chi spedisce davvero le notifiche: nei test lo si sostituisce con uno finto. */
export type PushSender = (tokens: string[], msg: PushMessage) => Promise<{ invalid: string[] }>;

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const TOKEN_PATTERN = /^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,}\]$/;

export function isExpoPushToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export const expoPushSender: PushSender = async (tokens, msg) => {
  if (tokens.length === 0) return { invalid: [] };
  const res = await fetch(EXPO_PUSH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(tokens.map((to) => ({ to, title: msg.title, body: msg.body, data: msg.data, sound: "default", priority: "high" }))),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: { status: string; details?: { error?: string } }[] };
  // I telefoni che hanno disinstallato l'app rispondono "DeviceNotRegistered": quei token si cancellano.
  const invalid = (json.data ?? []).flatMap((t, i) => (t.status === "error" && t.details?.error === "DeviceNotRegistered" ? [tokens[i]!] : []));
  return { invalid };
};

export class PushTokens {
  constructor(private db: Db) {}

  save(userId: number, token: string): void {
    this.db
      .prepare("INSERT INTO push_tokens (token, user_id) VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id")
      .run(token, userId);
  }

  remove(token: string): void {
    this.db.prepare("DELETE FROM push_tokens WHERE token = ?").run(token);
  }

  of(userIds: number[]): string[] {
    if (userIds.length === 0) return [];
    const marks = userIds.map(() => "?").join(",");
    return (this.db.prepare(`SELECT token FROM push_tokens WHERE user_id IN (${marks})`).all(...userIds) as { token: string }[]).map((r) => r.token);
  }
}
