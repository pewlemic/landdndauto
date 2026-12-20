// Pannelli di gestione: il pannello del master (le sue stanze, i giocatori, il bestiario)
// e il pannello dell'admin (tutte le stanze, statistiche). Ogni azione controlla i permessi qui,
// sul server: pagina web e app mostrano solo i tasti.
import { transaction } from "../db/database.js";
import { NotFoundError } from "../db/repository.js";
import type { AdminStats, ManagedRoom, MonsterTemplate } from "../shared/chat-types.js";
import { ACCOUNT_ROLES, type AccountRole } from "../shared/permissions.js";
import { newInviteCode } from "./auth.js";
import type { ChatService } from "./chat.js";
import { ForbiddenError } from "./errors.js";
import type { User } from "./rooms.js";

type Row = Record<string, unknown>;

export interface TemplateInput {
  kind: "mostro" | "png";
  name: string;
  hp: string | null;
  armorClass: number | null;
  initBonus: number;
  notes: string;
}

/** PF: un numero o una formula di dadi semplice, es. "7", "2d8+2", "3d6-1". */
export const HP_PATTERN = /^(\d{1,3}|\d{1,2}d\d{1,3}([+-]\d{1,3})?)$/i;
/** Parole che il comando /mostro leggerebbe come opzioni: vietate nel nome per non confondere. */
const RESERVED_WORD = /^(x\d+|[+-]\d+|pf|hp|ca)$/i;

export class ManagementService {
  constructor(
    private chat: ChatService,
    private now: () => number = Date.now,
  ) {}

  private get db() {
    return this.chat.rooms.db;
  }
  private get accounts() {
    return this.chat.accounts;
  }

  // ---------- Chi può gestire una stanza ----------

  /**
   * Il master della stanza (con il permesso del pannello) oppure chi gestisce tutte le stanze (admin).
   */
  requireRoomManager(user: User, roomId: number): { asAdmin: boolean } {
    const room = this.chat.rooms.getRoom(roomId);
    const me = this.chat.rooms.member(room.id, user.id);
    if (me?.role === "master" && this.accounts.can(user.id, "pannello.master")) return { asAdmin: false };
    if (this.accounts.can(user.id, "stanze.gestisci")) return { asAdmin: true };
    throw new ForbiddenError("Puoi gestire solo le stanze di cui sei il master");
  }

  // ---------- Elenchi delle stanze ----------

  /** Le stanze di cui l'utente è master. */
  myRooms(user: User): ManagedRoom[] {
    this.accounts.require(user.id, "pannello.master");
    return this.roomRows("WHERE r.id IN (SELECT room_id FROM room_members WHERE user_id = ?1 AND role = 'master')", user.id);
  }

  /** Tutte le stanze (pannello admin). */
  allRooms(user: User): ManagedRoom[] {
    this.accounts.require(user.id, "stanze.gestisci");
    return this.roomRows("WHERE ?1 IS NULL", null);
  }

  room(roomId: number): ManagedRoom {
    const [r] = this.roomRows("WHERE r.id = ?1", roomId);
    if (!r) throw new NotFoundError(`Stanza non trovata: ${roomId}`);
    return r;
  }

  private roomRows(where: string, param: number | null): ManagedRoom[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, mu.id AS master_id, mu.name AS master_name,
           (SELECT count(*) FROM room_members p WHERE p.room_id = r.id AND p.role = 'giocatore') AS players,
           (SELECT status FROM combats c WHERE c.room_id = r.id AND c.status <> 'finito') AS combat,
           (SELECT max(created_at) FROM room_events e WHERE e.room_id = r.id) AS last_activity
         FROM rooms r
         LEFT JOIN room_members mm ON mm.room_id = r.id AND mm.role = 'master'
         LEFT JOIN users mu ON mu.id = mm.user_id
         ${where} ORDER BY r.closed_at IS NOT NULL, r.id`,
      )
      .all(param) as Row[];
    return rows.map((r) => ({
      id: r.id as number,
      name: r.name as string,
      inviteCode: r.invite_code as string,
      closedAt: (r.closed_at as string | null) ?? null,
      masterId: (r.master_id as number | null) ?? null,
      masterName: (r.master_name as string | null) ?? null,
      players: r.players as number,
      combat: (r.combat as ManagedRoom["combat"]) ?? null,
      lastActivity: (r.last_activity as string | null) ?? null,
      createdAt: r.created_at as string,
    }));
  }

  // ---------- Azioni sulle stanze ----------

  rename(user: User, roomId: number, name: string): ManagedRoom {
    this.requireRoomManager(user, roomId);
    const clean = name.trim();
    if (clean.length < 2 || clean.length > 60) throw new ForbiddenError("Il nome della stanza deve avere da 2 a 60 caratteri");
    const old = this.chat.rooms.getRoom(roomId).name;
    if (old === clean) return this.room(roomId);
    transaction(this.db, () => {
      this.db.prepare("UPDATE rooms SET name = ? WHERE id = ?").run(clean, roomId);
      this.accounts.record(user.id, null, "stanza", `rinominata: "${old}" → "${clean}"`, roomId);
    });
    this.chat.announce(roomId, `La stanza ora si chiama "${clean}"`);
    return this.room(roomId);
  }

  /** Nuovo codice d'invito: quello vecchio smette di funzionare (chi è già dentro resta). */
  newInviteCode(user: User, roomId: number): ManagedRoom {
    this.requireRoomManager(user, roomId);
    transaction(this.db, () => {
      let code = newInviteCode();
      while (this.db.prepare("SELECT 1 FROM rooms WHERE invite_code = ?").get(code)) code = newInviteCode();
      this.db.prepare("UPDATE rooms SET invite_code = ? WHERE id = ?").run(code, roomId);
      this.accounts.record(user.id, null, "stanza", "nuovo codice d'invito", roomId);
    });
    return this.room(roomId);
  }

  /** Chiude la stanza: resta leggibile, ma nessuno può più scriverci né entrarci. Il combattimento finisce. */
  close(user: User, roomId: number): ManagedRoom {
    this.requireRoomManager(user, roomId);
    const room = this.chat.rooms.getRoom(roomId);
    if (room.closedAt) return this.room(roomId);
    if (this.chat.combat.openCombat(roomId)) this.chat.announce(roomId, this.chat.combat.end(roomId));
    this.chat.announce(roomId, `🔒 ${user.name} ha chiuso la stanza`);
    transaction(this.db, () => {
      this.db.prepare("UPDATE rooms SET closed_at = ? WHERE id = ?").run(new Date(this.now()).toISOString(), roomId);
      this.accounts.record(user.id, null, "stanza", "chiusa", roomId);
    });
    return this.room(roomId);
  }

  reopen(user: User, roomId: number): ManagedRoom {
    this.requireRoomManager(user, roomId);
    if (!this.chat.rooms.getRoom(roomId).closedAt) return this.room(roomId);
    transaction(this.db, () => {
      this.db.prepare("UPDATE rooms SET closed_at = NULL WHERE id = ?").run(roomId);
      this.accounts.record(user.id, null, "stanza", "riaperta", roomId);
    });
    this.chat.announce(roomId, `🔓 ${user.name} ha riaperto la stanza`);
    return this.room(roomId);
  }

  /** Allontana un giocatore dalla stanza: il suo personaggio esce con lui (potrà rientrare solo con un nuovo invito). */
  kick(user: User, roomId: number, targetId: number, reason: string | null): ManagedRoom {
    this.requireRoomManager(user, roomId);
    const target = this.chat.rooms.member(roomId, targetId);
    if (!target) throw new NotFoundError("Questo account non è nella stanza");
    if (target.role === "master") throw new ForbiddenError("Il master non si può allontanare: l'admin può cambiare il master");
    const why = reason?.trim() || null;
    const combatLines = target.characterId ? this.chat.combat.removeCharacter(roomId, target.characterId) : [];
    transaction(this.db, () => {
      this.chat.rooms.removeMember(roomId, targetId);
      this.accounts.record(user.id, targetId, "stanza", `allontanato dalla stanza${why ? `: ${why}` : ""}`, roomId);
    });
    this.chat.announce(roomId, [`${target.userName} è stato allontanato dalla stanza${why ? `: ${why}` : ""}`, ...combatLines].join("\n"));
    return this.room(roomId);
  }

  /** L'admin passa la stanza a un altro master. Il vecchio master esce dalla stanza. */
  transfer(user: User, roomId: number, newMasterId: number): ManagedRoom {
    this.accounts.require(user.id, "stanze.gestisci");
    const target = this.accounts.get(newMasterId);
    if (!target.permissions.includes("stanze.crea")) {
      throw new ForbiddenError(`${target.name} non può fare il master: prima dagli il livello Master`);
    }
    const old = this.chat.rooms.members(roomId).find((m) => m.role === "master");
    if (old?.userId === newMasterId) return this.room(roomId);
    const wasPlayer = this.chat.rooms.member(roomId, newMasterId);
    if (wasPlayer?.characterId) this.chat.combat.removeCharacter(roomId, wasPlayer.characterId);
    transaction(this.db, () => {
      if (old) this.chat.rooms.removeMember(roomId, old.userId);
      // Se era un giocatore della stanza, il suo personaggio esce dal gioco: il master non ne ha uno.
      this.db
        .prepare(
          `INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'master')
           ON CONFLICT(room_id, user_id) DO UPDATE SET role = 'master', character_id = NULL`,
        )
        .run(roomId, newMasterId);
      this.accounts.record(user.id, newMasterId, "stanza", `nuovo master (prima: ${old?.userName ?? "nessuno"})`, roomId);
    });
    this.chat.announce(roomId, `👑 ${target.name} è il nuovo master della stanza`);
    return this.room(roomId);
  }

  // ---------- Bestiario ----------

  /** Schede di base (SRD) più quelle del master. */
  templates(user: User): MonsterTemplate[] {
    this.accounts.require(user.id, "pannello.master");
    const rows = this.db
      .prepare("SELECT * FROM monster_templates WHERE owner_id IS NULL OR owner_id = ? ORDER BY owner_id IS NULL, kind, name")
      .all(user.id) as Row[];
    return rows.map((r) => toTemplate(r, user.id));
  }

  private template(user: User, id: number): MonsterTemplate {
    const r = this.db.prepare("SELECT * FROM monster_templates WHERE id = ?").get(id) as Row | undefined;
    if (!r || (r.owner_id !== null && r.owner_id !== user.id)) throw new NotFoundError(`Scheda non trovata: ${id}`);
    return toTemplate(r, user.id);
  }

  saveTemplate(user: User, input: TemplateInput, id?: number): MonsterTemplate {
    this.accounts.require(user.id, "pannello.master");
    const t = checkTemplate(input);
    if (id !== undefined) {
      if (!this.template(user, id).mine) throw new ForbiddenError("Le schede di base non si modificano: fanne una copia");
      this.db
        .prepare("UPDATE monster_templates SET kind = ?, name = ?, hp = ?, armor_class = ?, init_bonus = ?, notes = ? WHERE id = ?")
        .run(t.kind, t.name, t.hp, t.armorClass, t.initBonus, t.notes, id);
      return this.template(user, id);
    }
    const count = this.db.prepare("SELECT count(*) AS n FROM monster_templates WHERE owner_id = ?").get(user.id) as Row;
    if ((count.n as number) >= 300) throw new ForbiddenError("Hai già 300 schede nel bestiario: cancellane qualcuna");
    const res = this.db
      .prepare("INSERT INTO monster_templates (owner_id, kind, name, hp, armor_class, init_bonus, notes) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(user.id, t.kind, t.name, t.hp, t.armorClass, t.initBonus, t.notes);
    return this.template(user, Number(res.lastInsertRowid));
  }

  deleteTemplate(user: User, id: number): void {
    this.accounts.require(user.id, "pannello.master");
    if (!this.template(user, id).mine) throw new ForbiddenError("Le schede di base non si cancellano");
    this.db.prepare("DELETE FROM monster_templates WHERE id = ?").run(id);
  }

  /** Schiera la scheda nel combattimento della stanza (lo prepara se non c'è). */
  deploy(user: User, templateId: number, roomId: number, count: number) {
    this.accounts.require(user.id, "pannello.master");
    const t = this.template(user, templateId);
    this.requireRoomManager(user, roomId);
    return this.chat.deployMonsters(user.id, roomId, { name: t.name, count, bonus: t.initBonus, hp: t.hp, armorClass: t.armorClass });
  }

  // ---------- Statistiche (admin) ----------

  stats(user: User): AdminStats {
    this.accounts.require(user.id, "pannello.admin");
    const n = (sql: string, ...params: (string | number)[]) => (this.db.prepare(sql).get(...params) as { n: number }).n;
    const byRole = Object.fromEntries(ACCOUNT_ROLES.map((r) => [r, 0])) as Record<AccountRole, number>;
    for (const r of this.db.prepare("SELECT role, count(*) AS n FROM users GROUP BY role").all() as Row[]) {
      if ((r.role as string) in byRole) byRole[r.role as AccountRole] = r.n as number;
    }
    // room_events.created_at è in UTC nel formato di SQLite ("AAAA-MM-GG HH:MM:SS").
    const dayAgo = new Date(this.now() - 86_400_000).toISOString().replace("T", " ").slice(0, 19);
    return {
      accounts: n("SELECT count(*) AS n FROM users"),
      byRole,
      suspended: n("SELECT count(*) AS n FROM users WHERE suspended_until > ?", new Date(this.now()).toISOString()),
      characters: n("SELECT count(*) AS n FROM characters WHERE owner_user_id IS NOT NULL"),
      rooms: {
        open: n("SELECT count(*) AS n FROM rooms WHERE closed_at IS NULL"),
        closed: n("SELECT count(*) AS n FROM rooms WHERE closed_at IS NOT NULL"),
      },
      combats: n("SELECT count(*) AS n FROM combats WHERE status <> 'finito'"),
      eventsLastDay: n("SELECT count(*) AS n FROM room_events WHERE user_id IS NOT NULL AND created_at >= ?", dayAgo),
      activeLastDay: n("SELECT count(DISTINCT user_id) AS n FROM room_events WHERE user_id IS NOT NULL AND created_at >= ?", dayAgo),
    };
  }
}

/** Controlla e ripulisce una scheda del bestiario. */
export function checkTemplate(input: TemplateInput): TemplateInput {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 30) throw new ForbiddenError("Il nome deve avere da 2 a 30 caratteri");
  if (name.startsWith("@") || name.split(" ").some((w) => RESERVED_WORD.test(w))) {
    throw new ForbiddenError(`Nel nome non usare parole come "x2", "+1", "pf" o "ca": confonderebbero il comando /mostro`);
  }
  // Un numero finale lo aggiunge il gioco quando ne schieri più di uno ("Goblin 1", "Goblin 2").
  if (/\s\d+$/.test(name)) throw new ForbiddenError("Il nome non deve finire con un numero: lo aggiunge il gioco");
  const hp = input.hp?.trim().replace(/\s+/g, "") || null;
  if (hp !== null && !HP_PATTERN.test(hp)) throw new ForbiddenError(`PF non validi: "${hp}" (scrivi un numero o una formula, es. 2d8+2)`);
  return { kind: input.kind, name, hp, armorClass: input.armorClass, initBonus: input.initBonus, notes: input.notes.trim() };
}

function toTemplate(r: Row, userId: number): MonsterTemplate {
  return {
    id: r.id as number,
    kind: r.kind as MonsterTemplate["kind"],
    name: r.name as string,
    hp: (r.hp as string | null) ?? null,
    armorClass: (r.armor_class as number | null) ?? null,
    initBonus: r.init_bonus as number,
    notes: r.notes as string,
    mine: r.owner_id === userId,
  };
}
