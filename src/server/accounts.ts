// Livelli di account, permessi singoli e sospensioni. Ogni controllo legge il database:
// un cambio di livello vale dalla richiesta successiva, senza dover rifare l'accesso.
import { type Db, transaction } from "../db/database.js";
import { NotFoundError } from "../db/repository.js";
import type { AccountLogEntry, AccountSummary, User } from "../shared/chat-types.js";
import {
  type AccountRole,
  PERMISSIONS,
  type Permission,
  ROLE_LABELS,
  effectivePermissions,
  isAccountRole,
  isPermission,
  roleRank,
} from "../shared/permissions.js";
import { ForbiddenError } from "./errors.js";

type Row = Record<string, unknown>;

/** Valore di suspended_until per una sospensione senza scadenza. */
export const FOREVER = "9999-12-31T00:00:00.000Z";

export interface Suspension {
  until: string;
  reason: string | null;
}

/** Legge l'utente con il suo livello e i permessi effettivi. */
export function loadUser(db: Db, id: number): User | null {
  const r = db.prepare("SELECT id, name, role FROM users WHERE id = ?").get(id) as Row | undefined;
  if (!r) return null;
  const role = isAccountRole(r.role) ? r.role : "giocatore";
  return { id: r.id as number, name: r.name as string, role, permissions: effectivePermissions(role, overridesOf(db, id)) };
}

function overridesOf(db: Db, userId: number): Partial<Record<Permission, boolean>> {
  const rows = db.prepare("SELECT permission, granted FROM user_permissions WHERE user_id = ?").all(userId) as Row[];
  const out: Partial<Record<Permission, boolean>> = {};
  for (const r of rows) if (isPermission(r.permission)) out[r.permission] = r.granted === 1;
  return out;
}

/** La sospensione in corso, o null se l'account è attivo (una sospensione scaduta non conta più). */
export function activeSuspension(db: Db, userId: number, now: number): Suspension | null {
  const r = db.prepare("SELECT suspended_until, suspended_reason FROM users WHERE id = ?").get(userId) as Row | undefined;
  const until = r?.suspended_until as string | null | undefined;
  if (!until || until <= new Date(now).toISOString()) return null;
  return { until, reason: (r!.suspended_reason as string | null) ?? null };
}

export function describeSuspension(s: Suspension): string {
  const when = s.until === FOREVER ? "a tempo indeterminato" : `fino al ${formatDate(s.until)}`;
  return `Account sospeso ${when}${s.reason ? `: ${s.reason}` : ""}`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "short" });
}

export class AccountService {
  constructor(
    readonly db: Db,
    private now: () => number = Date.now,
  ) {}

  /** L'utente aggiornato dal database (livello e permessi di adesso). */
  get(userId: number): User {
    const u = loadUser(this.db, userId);
    if (!u) throw new NotFoundError(`Account non trovato: ${userId}`);
    return u;
  }

  can(userId: number, permission: Permission): boolean {
    return this.get(userId).permissions.includes(permission);
  }

  /** Lancia ForbiddenError se l'utente non ha il permesso. */
  require(userId: number, permission: Permission): User {
    const u = this.get(userId);
    if (!u.permissions.includes(permission)) {
      throw new ForbiddenError(`Il tuo account non può farlo (serve il permesso "${PERMISSIONS[permission]}")`);
    }
    return u;
  }

  suspension(userId: number): Suspension | null {
    return activeSuspension(this.db, userId, this.now());
  }

  // ---------- Elenco per lo staff ----------

  list(actorId: number): AccountSummary[] {
    this.require(actorId, "utenti.vedi");
    const rows = this.db.prepare("SELECT id FROM users ORDER BY id").all() as Row[];
    return rows.map((r) => this.summary(r.id as number));
  }

  summary(userId: number): AccountSummary {
    const u = this.get(userId);
    const r = this.db.prepare("SELECT created_at FROM users WHERE id = ?").get(userId) as Row;
    const s = this.suspension(userId);
    return {
      ...u,
      overrides: overridesOf(this.db, userId),
      suspended: s ? { until: s.until === FOREVER ? null : s.until, reason: s.reason } : null,
      createdAt: r.created_at as string,
    };
  }

  /** Registro dello staff, il più recente prima. Filtri facoltativi: un account, una stanza. */
  log(actorId: number, targetId?: number, opts: { roomId?: number } = {}): AccountLogEntry[] {
    this.require(actorId, "utenti.vedi");
    return this.logEntries({ targetId, roomId: opts.roomId });
  }

  /** Il registro senza controllo dei permessi (lo usa anche il pannello del master per le sue stanze). */
  logEntries(f: { targetId?: number; roomId?: number }): AccountLogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT l.*, a.name AS actor_name, t.name AS target_name, r.name AS room_name FROM account_log l
         LEFT JOIN users a ON a.id = l.actor_id LEFT JOIN users t ON t.id = l.target_id
         LEFT JOIN rooms r ON r.id = l.room_id
         WHERE (?1 IS NULL OR l.target_id = ?1) AND (?2 IS NULL OR l.room_id = ?2) ORDER BY l.id DESC LIMIT 200`,
      )
      .all(f.targetId ?? null, f.roomId ?? null) as Row[];
    return rows.map((r) => ({
      id: r.id as number,
      actorName: (r.actor_name as string | null) ?? null,
      targetId: (r.target_id as number | null) ?? null,
      targetName: (r.target_name as string | null) ?? null,
      roomId: (r.room_id as number | null) ?? null,
      roomName: (r.room_name as string | null) ?? null,
      action: r.action as string,
      detail: r.detail as string,
      createdAt: r.created_at as string,
    }));
  }

  // ---------- Azioni dello staff ----------

  /** Cambia il livello di un account. `actorId` null = dalla riga di comando (npm run admin). */
  setRole(actorId: number | null, targetId: number, role: AccountRole): AccountSummary {
    if (!isAccountRole(role)) throw new ForbiddenError(`Livello sconosciuto: ${role}`);
    const target = this.get(targetId);
    if (actorId !== null) {
      const actor = this.require(actorId, "utenti.ruoli");
      this.checkOver(actor, target);
      if (actor.role !== "admin" && roleRank(role) >= roleRank(actor.role)) {
        throw new ForbiddenError("Puoi assegnare solo livelli inferiori al tuo");
      }
    }
    if (target.role === role) return this.summary(targetId);
    transaction(this.db, () => {
      this.db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, targetId);
      this.record(actorId, targetId, "ruolo", `${ROLE_LABELS[target.role]} → ${ROLE_LABELS[role]}`);
    });
    return this.summary(targetId);
  }

  /** Concede (true) o toglie (false) un permesso a un account, oppure torna al livello (null). */
  setPermission(actorId: number, targetId: number, permission: Permission, granted: boolean | null): AccountSummary {
    if (!isPermission(permission)) throw new ForbiddenError(`Permesso sconosciuto: ${permission}`);
    const actor = this.require(actorId, "utenti.ruoli");
    this.checkOver(actor, this.get(targetId));
    transaction(this.db, () => {
      if (granted === null) {
        this.db.prepare("DELETE FROM user_permissions WHERE user_id = ? AND permission = ?").run(targetId, permission);
      } else {
        this.db
          .prepare(
            "INSERT INTO user_permissions (user_id, permission, granted) VALUES (?, ?, ?) " +
              "ON CONFLICT(user_id, permission) DO UPDATE SET granted = excluded.granted",
          )
          .run(targetId, permission, granted ? 1 : 0);
      }
      const what = granted === null ? "come da livello" : granted ? "concesso" : "tolto";
      this.record(actorId, targetId, "permesso", `${permission}: ${what}`);
    });
    return this.summary(targetId);
  }

  /** Sospende l'account per `days` giorni (null = a tempo indeterminato) e lo scollega ovunque. */
  suspend(actorId: number, targetId: number, opts: { days: number | null; reason?: string | null }): AccountSummary {
    const actor = this.require(actorId, "utenti.sospendi");
    this.checkOver(actor, this.get(targetId));
    const until = opts.days === null ? FOREVER : new Date(this.now() + opts.days * 86_400_000).toISOString();
    const reason = opts.reason?.trim() || null;
    transaction(this.db, () => {
      this.db.prepare("UPDATE users SET suspended_until = ?, suspended_reason = ? WHERE id = ?").run(until, reason, targetId);
      this.db.prepare("DELETE FROM auth_tokens WHERE user_id = ?").run(targetId);
      const span = opts.days === null ? "a tempo indeterminato" : `per ${opts.days} giorni`;
      this.record(actorId, targetId, "sospensione", `${span}${reason ? `: ${reason}` : ""}`);
    });
    return this.summary(targetId);
  }

  reactivate(actorId: number, targetId: number): AccountSummary {
    const actor = this.require(actorId, "utenti.sospendi");
    this.checkOver(actor, this.get(targetId));
    transaction(this.db, () => {
      this.db.prepare("UPDATE users SET suspended_until = NULL, suspended_reason = NULL WHERE id = ?").run(targetId);
      this.record(actorId, targetId, "riattivazione", "account riattivato");
    });
    return this.summary(targetId);
  }

  /**
   * Si agisce solo su account di livello più basso del proprio, e mai su sé stessi.
   * L'admin può agire anche sugli altri admin: così non ci si blocca, e resta sempre almeno un admin (chi agisce).
   */
  private checkOver(actor: User, target: User) {
    if (actor.id === target.id) throw new ForbiddenError("Non puoi cambiare il tuo stesso account");
    if (actor.role !== "admin" && roleRank(target.role) >= roleRank(actor.role)) {
      throw new ForbiddenError(`Non puoi agire su un account di livello ${ROLE_LABELS[target.role]}`);
    }
  }

  /** Scrive una riga nel registro dello staff. */
  record(actorId: number | null, targetId: number | null, action: string, detail: string, roomId: number | null = null) {
    this.db
      .prepare("INSERT INTO account_log (actor_id, target_id, action, detail, room_id) VALUES (?, ?, ?, ?, ?)")
      .run(actorId, targetId, action, detail, roomId);
  }
}
