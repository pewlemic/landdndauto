// Chiamate HTTP al server di gioco (vedi la tabella "API HTTP" nel README principale).
import type { Character } from "../../src/core/types.js";
import type { ActiveEffect, CombatState, LoginResponse, MeResponse, Member, RoomEvent, RulesResponse } from "../../src/shared/chat-types.js";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RoomState {
  type: "stanza";
  stanza: { id: number; name: string; inviteCode: string | null; ruolo: string };
  membri: Member[];
  personaggi: Character[];
  eventi: RoomEvent[];
  online: number[];
  combattimento: CombatState | null;
  effetti: ActiveEffect[];
}

/** Scelte di creazione: CA, PF e punteggi finali li calcola il server (regole SRD 5.2). */
export interface NewCharacterInput {
  nome: string;
  classe: string;
  background: string;
  /** Punteggi del point buy (8-15, massimo 27 punti). */
  caratteristiche: Record<string, number>;
  /** Aumenti del background: +2/+1 oppure +1/+1/+1. */
  aumenti: Record<string, number>;
  armatura: string | null;
  scudo: boolean;
  abilita: string[];
  maestria: string[];
  incantesimi: string[];
}

export class Api {
  constructor(
    readonly serverUrl: string,
    private token: string | null = null,
  ) {}

  withToken(token: string): Api {
    return new Api(this.serverUrl, token);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.serverUrl + path, {
        method,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, `Server non raggiungibile su ${this.serverUrl}. È acceso? Telefono e PC sono sulla stessa rete Wi-Fi?`);
    }
    const data = (await res.json().catch(() => ({}))) as { errore?: string };
    if (!res.ok) throw new ApiError(res.status, data.errore ?? `Errore ${res.status}`);
    return data as T;
  }

  login(nome: string, password: string) {
    return this.request<LoginResponse>("POST", "/api/accedi", { nome, password });
  }
  register(nome: string, password: string) {
    return this.request<LoginResponse>("POST", "/api/registrati", { nome, password });
  }
  logout() {
    return this.request<{ ok: true }>("POST", "/api/esci");
  }
  me() {
    return this.request<MeResponse>("GET", "/api/io");
  }
  rules() {
    return this.request<RulesResponse>("GET", "/api/regole");
  }
  createCharacter(input: NewCharacterInput) {
    return this.request<Character>("POST", "/api/personaggi", input);
  }
  createRoom(nome: string) {
    return this.request<{ id: number; name: string; inviteCode: string }>("POST", "/api/stanze", { nome });
  }
  joinRoom(codice: string) {
    return this.request<{ id: number; name: string }>("POST", "/api/stanze/entra", { codice: codice.trim().toUpperCase() });
  }
  room(id: number) {
    return this.request<RoomState>("GET", `/api/stanze/${id}`);
  }
  /** Registra il token Expo del telefono per le notifiche push "tocca a te". */
  registerPushToken(token: string) {
    return this.request<{ ok: true }>("POST", "/api/notifiche", { token });
  }
  leaveRoom(roomId: number) {
    return this.request<{ ok: true }>("POST", `/api/stanze/${roomId}/lascia`);
  }
}
