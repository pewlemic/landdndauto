// Tipi dei dati che server e app si scambiano (HTTP e WebSocket).
// Solo tipi, nessuna dipendenza da database o rete: li importano sia il server sia l'app mobile.
import type { Character, CharacterClass, Skill, Spell } from "../core/types.js";

export type Role = "master" | "giocatore";
export type EventKind = "messaggio" | "narrazione" | "comando" | "sistema";

export interface User {
  id: number;
  name: string;
}

export interface Member {
  userId: number;
  userName: string;
  role: Role;
  characterId: number | null;
  characterName: string | null;
}

export interface RoomEvent {
  id: number;
  roomId: number;
  userId: number | null;
  userName: string | null;
  characterId: number | null;
  characterName: string | null;
  kind: EventKind;
  input: string | null;
  text: string;
  /** null = visibile a tutti; altrimenti solo a quell'utente e al master. */
  visibleTo: number | null;
  clientId: string | null;
  createdAt: string;
}

/** Messaggi che il server manda sul WebSocket. */
export type ServerMessage =
  | { type: "benvenuto"; utente: User }
  | {
      type: "stanza";
      stanza: { id: number; name: string; inviteCode: string | null; ruolo: string };
      membri: Member[];
      personaggi: Character[];
      eventi: RoomEvent[];
      online: number[];
    }
  | { type: "evento"; evento: RoomEvent }
  | { type: "personaggio"; stanza: number; personaggio: Character }
  | { type: "presenza"; stanza: number; online: number[] }
  | { type: "scrivendo"; stanza: number; utente: number }
  | { type: "inviato"; clientId: string; evento: number; nuovo: boolean }
  | { type: "errore"; messaggio: string; clientId?: string }
  | { type: "pong" };

/** Messaggi che il client manda sul WebSocket (il server li valida con Zod in protocol.ts). */
export type ClientMessageShape =
  | { type: "entra"; stanza: number; dopo?: number }
  | { type: "esci"; stanza: number }
  | { type: "scrivi"; stanza: number; testo: string; clientId?: string }
  | { type: "scrivendo"; stanza: number }
  | { type: "ping" };

// ---------- Risposte HTTP ----------

export interface LoginResponse {
  user: User;
  token: string;
}

/** Stanza come la vede l'utente in GET /api/io (inviteCode solo per il master). */
export interface MyRoom {
  id: number;
  name: string;
  inviteCode: string | null;
  createdBy: number;
  createdAt: string;
  role: Role;
}

export interface MeResponse {
  utente: User;
  stanze: MyRoom[];
  personaggi: Character[];
}

export interface RulesResponse {
  classi: CharacterClass[];
  abilita: Skill[];
  incantesimi: Spell[];
}
