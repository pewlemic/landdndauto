// Accesso ai dati di utenti, stanze, membri ed eventi della chat.
import { type Db, transaction } from "../db/database.js";
import { NotFoundError } from "../db/repository.js";
import type { EventKind, Member, Role, RoomEvent, User } from "../shared/chat-types.js";
import { isAccountRole } from "../shared/permissions.js";
import { activeSuspension, describeSuspension, loadUser } from "./accounts.js";
import { hashPassword, hashToken, newInviteCode, newToken, verifyPassword } from "./auth.js";
import { AuthError, ForbiddenError } from "./errors.js";

export type { EventKind, Member, Role, RoomEvent, User };

type Row = Record<string, unknown>;

export interface Room {
  id: number;
  name: string;
  inviteCode: string;
  createdBy: number;
  createdAt: string;
  /** null = aperta; chiusa = si legge ma non si scrive. */
  closedAt: string | null;
}

export type NewEvent = Pick<RoomEvent, "roomId" | "kind" | "text"> &
  Partial<Pick<RoomEvent, "userId" | "characterId" | "input" | "visibleTo" | "clientId">>;

export { AuthError, ForbiddenError };

export const NAME_PATTERN = /^[\p{L}\p{N} _'.-]{2,32}$/u;

export class RoomRepository {
  constructor(
    readonly db: Db,
    /** Orologio (ms) per le sospensioni a tempo, sostituibile nei test. */
    private now: () => number = Date.now,
  ) {}

  // ---------- Utenti e accesso ----------

  register(name: string, password: string): { user: User; token: string } {
    const clean = name.trim();
    if (!NAME_PATTERN.test(clean)) throw new AuthError("Il nome deve avere da 2 a 32 lettere, numeri o spazi");
    if (password.length < 8) throw new AuthError("La password deve avere almeno 8 caratteri");
    if (this.db.prepare("SELECT 1 FROM users WHERE name = ?").get(clean)) {
      throw new AuthError(`Il nome ${clean} è già usato`);
    }
    // I nuovi account partono come giocatore: livelli più alti li assegna un admin.
    const res = this.db.prepare("INSERT INTO users (name, password_hash) VALUES (?, ?)").run(clean, hashPassword(password));
    const user = this.getUser(Number(res.lastInsertRowid));
    return { user, token: this.issueToken(user.id) };
  }

  login(name: string, password: string): { user: User; token: string } {
    const r = this.db.prepare("SELECT * FROM users WHERE name = ?").get(name.trim()) as Row | undefined;
    if (!r || !verifyPassword(password, r.password_hash as string)) throw new AuthError("Nome o password errati");
    const suspended = activeSuspension(this.db, r.id as number, this.now());
    if (suspended) throw new ForbiddenError(describeSuspension(suspended));
    return { user: this.getUser(r.id as number), token: this.issueToken(r.id as number) };
  }

  logout(token: string): void {
    this.db.prepare("DELETE FROM auth_tokens WHERE token_hash = ?").run(hashToken(token));
  }

  userForToken(token: string | null | undefined): User | null {
    if (!token) return null;
    const r = this.db.prepare("SELECT user_id FROM auth_tokens WHERE token_hash = ?").get(hashToken(token)) as Row | undefined;
    if (!r) return null;
    const userId = r.user_id as number;
    // Un account sospeso non può usare nemmeno i token vecchi.
    if (activeSuspension(this.db, userId, this.now())) return null;
    return loadUser(this.db, userId);
  }

  getUser(id: number): User {
    const u = loadUser(this.db, id);
    if (!u) throw new NotFoundError(`Utente non trovato: ${id}`);
    return u;
  }

  /** L'utente con quel nome (senza badare a maiuscole), se esiste. */
  findUserByName(name: string): User | undefined {
    const r = this.db.prepare("SELECT id FROM users WHERE name = ?").get(name.trim()) as Row | undefined;
    return r ? this.getUser(r.id as number) : undefined;
  }

  private issueToken(userId: number): string {
    const token = newToken();
    this.db.prepare("INSERT INTO auth_tokens (token_hash, user_id) VALUES (?, ?)").run(hashToken(token), userId);
    return token;
  }

  // ---------- Il personaggio dell'utente (uno solo per account) ----------

  /** Assegna il personaggio all'utente. Ogni account ha al massimo un personaggio. */
  setCharacterOwner(characterId: number, userId: number): void {
    const mine = this.characterOf(userId);
    if (mine !== null && mine !== characterId) throw new ForbiddenError("Hai già un personaggio: ogni account ne ha uno solo");
    this.db.prepare("UPDATE characters SET owner_user_id = ? WHERE id = ?").run(userId, characterId);
  }

  characterOwner(characterId: number): number | null {
    const r = this.db.prepare("SELECT owner_user_id FROM characters WHERE id = ?").get(characterId) as Row | undefined;
    if (!r) throw new NotFoundError(`Personaggio non trovato: ${characterId}`);
    return (r.owner_user_id as number | null) ?? null;
  }

  /** L'id del personaggio dell'utente, o null se non l'ha ancora creato. */
  characterOf(userId: number): number | null {
    const r = this.db.prepare("SELECT id FROM characters WHERE owner_user_id = ?").get(userId) as Row | undefined;
    return r ? (r.id as number) : null;
  }

  /** La stanza in cui il personaggio sta giocando adesso, se c'è. */
  roomOfCharacter(characterId: number): Room | undefined {
    const r = this.db
      .prepare("SELECT r.* FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE m.character_id = ?")
      .get(characterId) as Row | undefined;
    return r ? toRoom(r) : undefined;
  }

  // ---------- Stanze ----------

  createRoom(name: string, masterId: number): Room {
    const clean = name.trim();
    if (clean.length < 2 || clean.length > 60) throw new ForbiddenError("Il nome della stanza deve avere da 2 a 60 caratteri");
    return transaction(this.db, () => {
      let code = newInviteCode();
      while (this.db.prepare("SELECT 1 FROM rooms WHERE invite_code = ?").get(code)) code = newInviteCode();
      const res = this.db
        .prepare("INSERT INTO rooms (name, invite_code, created_by) VALUES (?, ?, ?)")
        .run(clean, code, masterId);
      const roomId = Number(res.lastInsertRowid);
      this.db.prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'master')").run(roomId, masterId);
      return this.getRoom(roomId);
    });
  }

  getRoom(id: number): Room {
    const r = this.db.prepare("SELECT * FROM rooms WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new NotFoundError(`Stanza non trovata: ${id}`);
    return toRoom(r);
  }

  findRoomByCode(code: string): Room | undefined {
    const r = this.db.prepare("SELECT * FROM rooms WHERE invite_code = ?").get(code.trim().toUpperCase()) as Row | undefined;
    return r ? toRoom(r) : undefined;
  }

  roomsOf(userId: number): (Room & { role: Role })[] {
    const rows = this.db
      .prepare(
        "SELECT r.*, m.role FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE m.user_id = ? ORDER BY r.id",
      )
      .all(userId) as Row[];
    return rows.map((r) => ({ ...toRoom(r), role: r.role as Role }));
  }

  addPlayer(roomId: number, userId: number): Member {
    this.db
      .prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'giocatore') ON CONFLICT DO NOTHING")
      .run(roomId, userId);
    return this.member(roomId, userId)!;
  }

  removeMember(roomId: number, userId: number): void {
    this.db.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").run(roomId, userId);
  }

  setMemberCharacter(roomId: number, userId: number, characterId: number | null): void {
    if (characterId !== null) {
      const other = this.db
        .prepare("SELECT room_id FROM room_members WHERE character_id = ? AND NOT (room_id = ? AND user_id = ?)")
        .get(characterId, roomId, userId) as Row | undefined;
      if (other) throw new ForbiddenError("Questo personaggio sta già giocando in un'altra stanza");
    }
    this.db
      .prepare("UPDATE room_members SET character_id = ? WHERE room_id = ? AND user_id = ?")
      .run(characterId, roomId, userId);
  }

  member(roomId: number, userId: number): Member | undefined {
    const r = this.db
      .prepare(`${MEMBER_SELECT} WHERE m.room_id = ? AND m.user_id = ?`)
      .get(roomId, userId) as Row | undefined;
    return r ? toMember(r) : undefined;
  }

  members(roomId: number): Member[] {
    return (this.db.prepare(`${MEMBER_SELECT} WHERE m.room_id = ? ORDER BY m.role DESC, m.joined_at`).all(roomId) as Row[]).map(
      toMember,
    );
  }

  /** Il membro della stanza che gioca il personaggio con quel nome. */
  memberByCharacterName(roomId: number, name: string): Member | undefined {
    const r = this.db
      .prepare(`${MEMBER_SELECT} WHERE m.room_id = ? AND lower(c.name) = lower(?)`)
      .get(roomId, name.trim()) as Row | undefined;
    return r ? toMember(r) : undefined;
  }

  // ---------- Eventi ----------

  addEvent(e: NewEvent): RoomEvent {
    const res = this.db
      .prepare(
        `INSERT INTO room_events (room_id, user_id, character_id, kind, input, text, visible_to, client_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(e.roomId, e.userId ?? null, e.characterId ?? null, e.kind, e.input ?? null, e.text, e.visibleTo ?? null, e.clientId ?? null);
    return this.getEvent(Number(res.lastInsertRowid));
  }

  getEvent(id: number): RoomEvent {
    const r = this.db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(id) as Row | undefined;
    if (!r) throw new NotFoundError(`Evento non trovato: ${id}`);
    return toEvent(r);
  }

  /** L'evento già registrato per questo invio del client (per non rieseguire un comando ripetuto). */
  eventByClientId(roomId: number, userId: number, clientId: string): RoomEvent | undefined {
    const r = this.db
      .prepare(`${EVENT_SELECT} WHERE e.room_id = ? AND e.user_id = ? AND e.client_id = ?`)
      .get(roomId, userId, clientId) as Row | undefined;
    return r ? toEvent(r) : undefined;
  }

  /**
   * Eventi visibili a un utente: tutti se è il master, altrimenti quelli pubblici e i suoi privati.
   * Con `afterId` restituisce solo i successivi (risincronizzazione dopo una disconnessione).
   */
  eventsFor(roomId: number, userId: number, opts: { afterId?: number; limit?: number } = {}): RoomEvent[] {
    const isMaster = this.member(roomId, userId)?.role === "master";
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           ${EVENT_SELECT}
           WHERE e.room_id = ?1 AND e.id > ?2 AND (?3 OR e.visible_to IS NULL OR e.visible_to = ?4)
           ORDER BY e.id ${opts.afterId !== undefined ? "ASC" : "DESC"} LIMIT ?5
         ) ORDER BY id`,
      )
      .all(roomId, opts.afterId ?? 0, isMaster ? 1 : 0, userId, limit) as Row[];
    return rows.map(toEvent);
  }
}

/** Un evento è visibile a un utente se è pubblico, è destinato a lui, o lui è il master. */
export function canSee(event: RoomEvent, userId: number, role: Role): boolean {
  return event.visibleTo === null || event.visibleTo === userId || role === "master";
}

const MEMBER_SELECT = `
  SELECT m.user_id, u.name AS user_name, u.role AS account_role, m.role, m.character_id, c.name AS character_name
  FROM room_members m JOIN users u ON u.id = m.user_id LEFT JOIN characters c ON c.id = m.character_id`;

const EVENT_SELECT = `
  SELECT e.*, u.name AS user_name, c.name AS character_name
  FROM room_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN characters c ON c.id = e.character_id`;

function toRoom(r: Row): Room {
  return {
    id: r.id as number,
    name: r.name as string,
    inviteCode: r.invite_code as string,
    createdBy: r.created_by as number,
    createdAt: r.created_at as string,
    closedAt: (r.closed_at as string | null) ?? null,
  };
}

function toMember(r: Row): Member {
  return {
    userId: r.user_id as number,
    userName: r.user_name as string,
    role: r.role as Role,
    accountRole: isAccountRole(r.account_role) ? r.account_role : "giocatore",
    characterId: (r.character_id as number | null) ?? null,
    characterName: (r.character_name as string | null) ?? null,
  };
}

function toEvent(r: Row): RoomEvent {
  return {
    id: r.id as number,
    roomId: r.room_id as number,
    userId: (r.user_id as number | null) ?? null,
    userName: (r.user_name as string | null) ?? null,
    characterId: (r.character_id as number | null) ?? null,
    characterName: (r.character_name as string | null) ?? null,
    kind: r.kind as EventKind,
    input: (r.input as string | null) ?? null,
    text: r.text as string,
    visibleTo: (r.visible_to as number | null) ?? null,
    clientId: (r.client_id as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}
