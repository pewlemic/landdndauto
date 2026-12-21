// Collegamento in tempo reale a una stanza (WebSocket), con riconnessione automatica.
// Alla riconnessione chiede solo gli eventi successivi all'ultimo già ricevuto.
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { Character } from "../../src/core/types.js";
import type { ActiveEffect, ClientMessageShape, CombatState, Member, RoomEvent, ServerMessage } from "../../src/shared/chat-types.js";
import { changesMembers, lastEventId, mergeEvents, newClientId, webSocketUrl } from "./logic";
import type { Api } from "./api";
import { showLocalNotice } from "./notifications";

export type ConnectionState = "connessione" | "online" | "offline";

export interface RoomInfo {
  id: number;
  name: string;
  inviteCode: string | null;
  ruolo: "master" | "giocatore";
  /** null = aperta; chiusa = si legge ma non si scrive. */
  closedAt: string | null;
}

export interface RoomData {
  info: RoomInfo | null;
  members: Member[];
  characters: Map<number, Character>;
  events: RoomEvent[];
  online: number[];
  typing: number[];
  connection: ConnectionState;
  /** Ultimo errore mandato dal server (es. comando sbagliato). */
  error: string | null;
  /** Invii non ancora confermati dal server. */
  pending: { clientId: string; text: string }[];
  combat: CombatState | null;
  effects: ActiveEffect[];
  /** Ultimo "tocca a te" o promemoria del timer, da mostrare in alto. */
  notice: { title: string; body: string; at: number } | null;
  /** true = non fai più parte della stanza. */
  left: boolean;
}

const EMPTY: RoomData = {
  info: null,
  members: [],
  characters: new Map(),
  events: [],
  online: [],
  typing: [],
  connection: "connessione",
  error: null,
  pending: [],
  combat: null,
  effects: [],
  notice: null,
  left: false,
};

export function useRoom(api: Api, token: string, roomId: number) {
  const [data, setData] = useState<RoomData>(EMPTY);
  const wsRef = useRef<WebSocket | null>(null);
  const lastIdRef = useRef(0);
  const retryRef = useRef(0);
  const closedRef = useRef(false);
  const typingTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const lastTypingSent = useRef(0);

  const patch = useCallback((fn: (d: RoomData) => Partial<RoomData>) => setData((d) => ({ ...d, ...fn(d) })), []);

  const send = useCallback((msg: ClientMessageShape) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  // Ricarica membri e personaggi via HTTP (quando qualcuno entra o cambia personaggio).
  const refreshMembers = useCallback(() => {
    api
      .room(roomId)
      .then((s) =>
        patch((d) => {
          const characters = new Map(d.characters);
          for (const p of s.personaggi) characters.set(p.id, p);
          return { members: s.membri, characters };
        }),
      )
      .catch(() => {});
  }, [api, roomId, patch]);

  const onMessage = useCallback(
    (m: ServerMessage) => {
      switch (m.type) {
        case "stanza": {
          if (m.stanza.id !== roomId) return;
          lastIdRef.current = Math.max(lastIdRef.current, lastEventId(m.eventi));
          return patch((d) => ({
            info: { ...m.stanza, ruolo: m.stanza.ruolo === "master" ? "master" : "giocatore" },
            members: m.membri,
            characters: new Map(m.personaggi.map((p) => [p.id, p])),
            events: mergeEvents(d.events, m.eventi),
            online: m.online,
            combat: m.combattimento,
            effects: m.effetti,
          }));
        }
        case "combattimento":
          if (m.stanza !== roomId) return;
          return patch(() => ({ combat: m.combattimento, effects: m.effetti }));
        case "notifica":
          if (m.stanza !== roomId) return;
          showLocalNotice(m.titolo, m.testo);
          return patch(() => ({ notice: { title: m.titolo, body: m.testo, at: Date.now() } }));
        case "evento": {
          if (m.evento.roomId !== roomId) return;
          lastIdRef.current = Math.max(lastIdRef.current, m.evento.id);
          if (changesMembers(m.evento)) refreshMembers();
          return patch((d) => ({
            events: mergeEvents(d.events, [m.evento]),
            pending: d.pending.filter((p) => p.clientId !== m.evento.clientId),
          }));
        }
        case "personaggio":
          if (m.stanza !== roomId) return;
          return patch((d) => {
            const characters = new Map(d.characters);
            characters.set(m.personaggio.id, m.personaggio);
            return { characters };
          });
        case "presenza":
          if (m.stanza !== roomId) return;
          return patch(() => ({ online: m.online }));
        case "scrivendo": {
          if (m.stanza !== roomId) return;
          const timers = typingTimers.current;
          clearTimeout(timers.get(m.utente));
          timers.set(
            m.utente,
            setTimeout(() => {
              timers.delete(m.utente);
              patch((d) => ({ typing: d.typing.filter((u) => u !== m.utente) }));
            }, 4000),
          );
          return patch((d) => ({ typing: d.typing.includes(m.utente) ? d.typing : [...d.typing, m.utente] }));
        }
        case "uscito":
          // Il master ti ha allontanato (o non sei più il master): la stanza si chiude da sola.
          if (m.stanza !== roomId) return;
          return patch(() => ({ error: m.messaggio, left: true }));
        case "inviato":
          return patch((d) => ({ pending: d.pending.filter((p) => p.clientId !== m.clientId) }));
        case "errore":
          return patch((d) => ({
            error: m.messaggio,
            pending: m.clientId ? d.pending.filter((p) => p.clientId !== m.clientId) : d.pending,
          }));
        default:
          return;
      }
    },
    [roomId, patch, refreshMembers],
  );

  const connect = useCallback(() => {
    if (closedRef.current) return;
    wsRef.current?.close();
    patch(() => ({ connection: "connessione" }));
    const ws = new WebSocket(webSocketUrl(api.serverUrl, token));
    wsRef.current = ws;
    ws.onopen = () => {
      retryRef.current = 0;
      patch(() => ({ connection: "online" }));
      const dopo = lastIdRef.current;
      ws.send(JSON.stringify({ type: "entra", stanza: roomId, ...(dopo ? { dopo } : {}) }));
    };
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(String(e.data)) as ServerMessage);
      } catch {
        // messaggio illeggibile: lo ignoriamo
      }
    };
    ws.onclose = (e) => {
      if (wsRef.current !== ws) return;
      patch(() => ({ connection: "offline" }));
      if (closedRef.current) return;
      // 4003 = account sospeso dallo staff: inutile riprovare.
      if (e.code === 4003) return patch(() => ({ error: "Il tuo account è stato sospeso" }));
      // Riprova con attese crescenti: 1 s, 2 s, 4 s... fino a 15 s.
      const wait = Math.min(15000, 1000 * 2 ** retryRef.current++);
      setTimeout(connect, wait);
    };
  }, [api, token, roomId, onMessage, patch]);

  useEffect(() => {
    closedRef.current = false;
    connect();
    // Quando l'app torna in primo piano, se la connessione è caduta riprova subito.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && wsRef.current?.readyState !== WebSocket.OPEN) {
        retryRef.current = 0;
        connect();
      }
    });
    const ping = setInterval(() => send({ type: "ping" }), 25000);
    return () => {
      closedRef.current = true;
      sub.remove();
      clearInterval(ping);
      for (const t of typingTimers.current.values()) clearTimeout(t);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "esci", stanza: roomId }));
      ws?.close();
    };
  }, [connect, send, roomId]);

  /** Invia un messaggio o un comando. Restituisce false se non c'è connessione. */
  const write = useCallback(
    (text: string): boolean => {
      const clientId = newClientId();
      const ok = send({ type: "scrivi", stanza: roomId, testo: text, clientId });
      if (ok) patch((d) => ({ pending: [...d.pending, { clientId, text }], error: null }));
      else patch(() => ({ error: "Non sei connesso: riprovo a collegarmi..." }));
      return ok;
    },
    [send, roomId, patch],
  );

  const notifyTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingSent.current > 2500) {
      lastTypingSent.current = now;
      send({ type: "scrivendo", stanza: roomId });
    }
  }, [send, roomId]);

  const clearError = useCallback(() => patch(() => ({ error: null })), [patch]);
  const clearNotice = useCallback(() => patch(() => ({ notice: null })), [patch]);

  return { ...data, write, notifyTyping, clearError, clearNotice, refreshMembers };
}
