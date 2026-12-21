// Tipi dei dati che server e app si scambiano (HTTP e WebSocket).
// Solo tipi, nessuna dipendenza da database o rete: li importano sia il server sia l'app mobile.
import type { Armor } from "../core/equipment.js";
import type { Background, Character, CharacterClass, Skill, Spell } from "../core/types.js";
import type { AccountRole, Permission } from "./permissions.js";

export type { AccountRole, Permission };

/** Ruolo dentro una stanza (diverso dal livello dell'account). */
export type Role = "master" | "giocatore";
export type EventKind = "messaggio" | "narrazione" | "comando" | "sistema";

export interface User {
  id: number;
  name: string;
  /** Livello dell'account: giocatore, master, moderatore, admin. */
  role: AccountRole;
  /** Permessi effettivi (livello più eccezioni): l'app li usa per mostrare o nascondere le funzioni. */
  permissions: Permission[];
}

/** Account come lo vede lo staff (GET /api/admin/utenti). */
export interface AccountSummary extends User {
  /** Eccezioni al livello: true = concesso in più, false = tolto. */
  overrides: Partial<Record<Permission, boolean>>;
  /** null = attivo. until null = a tempo indeterminato. */
  suspended: { until: string | null; reason: string | null } | null;
  createdAt: string;
}

export interface AccountLogEntry {
  id: number;
  actorName: string | null;
  targetId: number | null;
  targetName: string | null;
  /** Stanza interessata, per le azioni sulle stanze (chiusura, giocatore allontanato...). */
  roomId: number | null;
  roomName: string | null;
  action: string;
  detail: string;
  createdAt: string;
}

// ---------- Pannelli di gestione (master e admin) ----------

/** Scheda del bestiario: un mostro o un PNG pronto da schierare. */
export interface MonsterTemplate {
  id: number;
  kind: "mostro" | "png";
  name: string;
  /** Formula dei PF (tirata a ogni schieramento), es. "2d8+2", oppure un numero. */
  hp: string | null;
  armorClass: number | null;
  initBonus: number;
  notes: string;
  /** false = scheda di base (SRD), uguale per tutti i master: si copia ma non si modifica. */
  mine: boolean;
}

/** Stanza come la vedono il pannello del master e quello dell'admin. */
export interface ManagedRoom {
  id: number;
  name: string;
  inviteCode: string;
  /** null = aperta; altrimenti data di chiusura (la stanza si legge ma non ci si scrive). */
  closedAt: string | null;
  masterId: number | null;
  masterName: string | null;
  players: number;
  /** Stato del combattimento aperto, se c'è. */
  combat: "preparazione" | "attivo" | null;
  /** Ultimo evento scritto nella stanza (UTC, formato SQLite). */
  lastActivity: string | null;
  createdAt: string;
}

/** Numeri del gioco per il pannello dell'admin. */
export interface AdminStats {
  accounts: number;
  byRole: Record<AccountRole, number>;
  suspended: number;
  characters: number;
  rooms: { open: number; closed: number };
  combats: number;
  /** Messaggi e comandi scritti nelle ultime 24 ore. */
  eventsLastDay: number;
  /** Account che hanno scritto almeno una volta nelle ultime 24 ore. */
  activeLastDay: number;
}

export interface Member {
  userId: number;
  userName: string;
  role: Role;
  /** Livello dell'account (per il distintivo Master/Moderatore/Admin accanto al nome). */
  accountRole: AccountRole;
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

// ---------- Combattimento ed effetti ----------

export interface ActiveEffect {
  id: number;
  name: string;
  /** Personaggio colpito dall'effetto, oppure partecipante al combattimento (per i mostri). */
  characterId: number | null;
  combatantId: number | null;
  targetName: string;
  concentration: boolean;
  casterCharacterId: number | null;
  casterName: string | null;
  /** Round che restano (null = finché non viene tolto). */
  roundsLeft: number | null;
  /** Descrizione delle conseguenze automatiche, se è una condizione nota. */
  rules: string | null;
}

export interface Combatant {
  id: number;
  name: string;
  characterId: number | null;
  initiative: number;
  bonus: number;
  /** PF e CA dei mostri: li vede solo il master (per i personaggi stanno nella scheda). */
  hp: number | null;
  maxHp: number | null;
  armorClass: number | null;
  /** Stato di salute visibile a tutti, es. "ferito" (solo per i mostri). */
  health: string | null;
  deathSaves: { successes: number; failures: number };
  /** null = in gioco; altrimenti fuori dai turni. */
  out: "sconfitto" | "morto" | "stabile" | null;
}

export interface CombatState {
  id: number;
  status: "preparazione" | "attivo";
  round: number;
  /** Partecipante di turno (id di Combatant). */
  turnOf: number | null;
  /** Utente che deve agire ora (giocatore del personaggio, o il master per i mostri). */
  turnUserId: number | null;
  /** Partecipanti già in ordine di iniziativa. */
  order: Combatant[];
  timer: { seconds: number; autoSkip: boolean; deadline: string | null } | null;
}

/** Messaggi che il server manda sul WebSocket. */
export type ServerMessage =
  | { type: "benvenuto"; utente: User }
  /** Il livello o i permessi dell'account sono cambiati. */
  | { type: "account"; utente: User }
  | {
      type: "stanza";
      stanza: { id: number; name: string; inviteCode: string | null; ruolo: string; closedAt: string | null };
      membri: Member[];
      personaggi: Character[];
      eventi: RoomEvent[];
      online: number[];
      combattimento: CombatState | null;
      effetti: ActiveEffect[];
    }
  | { type: "combattimento"; stanza: number; combattimento: CombatState | null; effetti: ActiveEffect[] }
  /** "Tocca a te", promemoria del timer: l'app la mostra come notifica. */
  | { type: "notifica"; stanza: number; titolo: string; testo: string }
  | { type: "evento"; evento: RoomEvent }
  | { type: "personaggio"; stanza: number; personaggio: Character }
  | { type: "presenza"; stanza: number; online: number[] }
  /** Non fai più parte della stanza (il master ti ha allontanato, o l'admin ha cambiato master). */
  | { type: "uscito"; stanza: number; messaggio: string }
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
  /** null = aperta. */
  closedAt: string | null;
}

export interface MeResponse {
  utente: User;
  stanze: MyRoom[];
  /** Il personaggio dell'account (uno solo), o null se va ancora creato. */
  personaggio: Character | null;
}

export interface RulesResponse {
  classi: CharacterClass[];
  abilita: Skill[];
  incantesimi: Spell[];
  background: Background[];
  armature: Armor[];
  bonusScudo: number;
  pointBuy: { punti: number; min: number; max: number; costi: Record<number, number> };
}
