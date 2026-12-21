// Automazioni del combattimento: iniziativa automatica, ordine dei turni, round,
// timer del turno con promemoria, mostri del master, effetti a durata (condizioni,
// concentrazione, potenziamenti) e tiri salvezza contro la morte.
// Tutto è salvato nel database: se il server si riavvia il combattimento riprende da dove era.
import {
  applyDeathSave,
  concentrationDc,
  effectId,
  effectRules,
  formatRounds,
  formatSeconds,
  healthLabel,
  initiativeOrder,
  nextInOrder,
  parseDuration,
  parseTimer,
} from "../core/combat.js";
import { DiceError, roll } from "../core/dice.js";
import { abilityModifier } from "../core/rules.js";
import type { Character } from "../core/types.js";
import type { Db } from "../db/database.js";
import type { GameService, SpellOutcome } from "../game/service.js";
import type { ActiveEffect, CombatState, Combatant, Role } from "../shared/chat-types.js";
import type { RoomRepository } from "./rooms.js";

type Row = Record<string, unknown>;

/** Errore da mostrare solo a chi ha scritto il comando. */
export class CombatError extends Error {}

/** Bersaglio di un effetto: un personaggio della stanza o un mostro del combattimento. */
export type Target = { kind: "personaggio"; id: number; name: string } | { kind: "mostro"; id: number; name: string };

export interface Notice {
  roomId: number;
  userIds: number[];
  title: string;
  body: string;
}

interface CombatRow {
  id: number;
  roomId: number;
  status: "preparazione" | "attivo";
  round: number;
  turnOf: number | null;
  turnSeconds: number | null;
  autoSkip: boolean;
  turnStartedMs: number | null;
  reminderStage: number;
}

interface CombatantRow {
  id: number;
  characterId: number | null;
  name: string;
  initiative: number;
  bonus: number;
  hp: number | null;
  maxHp: number | null;
  armorClass: number | null;
  deathSuccesses: number;
  deathFailures: number;
  out: "sconfitto" | "morto" | "stabile" | null;
}

const PRIVO_DI_SENSI = "Privo di sensi";
const MAX_MONSTERS = 20;

export class CombatService {
  /** Notifiche da consegnare dopo che l'evento è stato mandato a tutti. */
  private notices: Notice[] = [];

  constructor(
    private db: Db,
    private game: GameService,
    private rooms: RoomRepository,
    private now: () => number = Date.now,
  ) {}

  takeNotices(): Notice[] {
    const n = this.notices;
    this.notices = [];
    return n;
  }

  // ---------- Lettura dello stato ----------

  openCombat(roomId: number): CombatRow | undefined {
    const r = this.db.prepare("SELECT * FROM combats WHERE room_id = ? AND status <> 'finito'").get(roomId) as Row | undefined;
    return r ? toCombat(r) : undefined;
  }

  private combatants(combatId: number): CombatantRow[] {
    return (this.db.prepare("SELECT * FROM combatants WHERE combat_id = ?").all(combatId) as Row[]).map(toCombatant);
  }

  private combatant(id: number): CombatantRow {
    return toCombatant(this.db.prepare("SELECT * FROM combatants WHERE id = ?").get(id) as Row);
  }

  /** Stato del combattimento come lo vede quel ruolo: i giocatori non vedono i PF dei mostri. */
  state(roomId: number, role: Role): CombatState | null {
    const c = this.openCombat(roomId);
    if (!c) return null;
    const order = initiativeOrder(this.combatants(c.id)).map((x): Combatant => {
      const monster = x.characterId === null;
      return {
        id: x.id,
        name: x.name,
        characterId: x.characterId,
        initiative: x.initiative,
        bonus: x.bonus,
        hp: monster && role === "master" ? x.hp : null,
        maxHp: monster && role === "master" ? x.maxHp : null,
        armorClass: monster && role === "master" ? x.armorClass : null,
        health: monster ? healthLabel(x.hp, x.maxHp) : null,
        deathSaves: { successes: x.deathSuccesses, failures: x.deathFailures },
        out: x.out,
      };
    });
    const deadline = c.turnSeconds && c.turnStartedMs ? new Date(c.turnStartedMs + c.turnSeconds * 1000).toISOString() : null;
    return {
      id: c.id,
      status: c.status,
      round: c.round,
      turnOf: c.turnOf,
      turnUserId: c.turnOf ? this.userForCombatant(roomId, this.combatant(c.turnOf)) : null,
      order,
      timer: c.turnSeconds ? { seconds: c.turnSeconds, autoSkip: c.autoSkip, deadline } : null,
    };
  }

  effects(roomId: number): ActiveEffect[] {
    const round = this.openCombat(roomId)?.status === "attivo" ? this.openCombat(roomId)!.round : null;
    const rows = this.db
      .prepare(
        `SELECT e.*, COALESCE(ch.name, cb.name) AS target_name FROM effects e
         LEFT JOIN characters ch ON ch.id = e.character_id LEFT JOIN combatants cb ON cb.id = e.combatant_id
         WHERE e.room_id = ? ORDER BY e.id`,
      )
      .all(roomId) as Row[];
    return rows.map((r) => {
      const expires = r.expires_round as number | null;
      const duration = r.duration_rounds as number | null;
      return {
        id: r.id as number,
        name: r.name as string,
        characterId: (r.character_id as number | null) ?? null,
        combatantId: (r.combatant_id as number | null) ?? null,
        targetName: r.target_name as string,
        concentration: r.concentration === 1,
        casterCharacterId: (r.caster_character_id as number | null) ?? null,
        casterName: (r.caster_name as string | null) ?? null,
        roundsLeft: expires !== null && round !== null ? Math.max(1, expires - round) : duration,
        rules: effectRules(r.name as string)?.description ?? null,
      };
    });
  }

  /** Nomi degli effetti attivi su un personaggio: il GameService li usa per vantaggi, svantaggi e bonus. */
  effectNamesOf(characterId: number): string[] {
    return (this.db.prepare("SELECT name FROM effects WHERE character_id = ?").all(characterId) as Row[]).map((r) => r.name as string);
  }

  /** Un mostro del combattimento aperto, cercato per nome. */
  findMonster(roomId: number, name: string): CombatantRow | undefined {
    const c = this.openCombat(roomId);
    if (!c) return undefined;
    const r = this.db
      .prepare("SELECT * FROM combatants WHERE combat_id = ? AND character_id IS NULL AND lower(name) = lower(?)")
      .get(c.id, name.trim()) as Row | undefined;
    return r ? toCombatant(r) : undefined;
  }

  /** Personaggio o mostro della stanza con quel nome. */
  findTarget(roomId: number, name: string): Target | undefined {
    const m = this.rooms.memberByCharacterName(roomId, name);
    if (m?.characterId) return { kind: "personaggio", id: m.characterId, name: m.characterName! };
    const monster = this.findMonster(roomId, name);
    return monster ? { kind: "mostro", id: monster.id, name: monster.name } : undefined;
  }

  // ---------- Inizio, mostri, fine ----------

  /** Crea (se serve) e avvia il combattimento: iniziativa automatica per tutti i personaggi della stanza. */
  start(roomId: number): string {
    let c = this.openCombat(roomId) ?? this.createCombat(roomId);
    const lines: string[] = [];
    const inCombat = new Set(this.combatants(c.id).map((x) => x.characterId));
    const toAdd = this.rooms.members(roomId).filter((m) => m.characterId !== null && !inCombat.has(m.characterId));
    for (const m of toAdd) lines.push(this.addCharacter(c.id, m.characterId!));

    if (c.status === "attivo") {
      if (toAdd.length === 0) throw new CombatError("Il combattimento è già in corso: tutti i personaggi della stanza ne fanno parte");
      return [`Entrano nel combattimento:`, ...lines].join("\n");
    }
    if (this.combatants(c.id).length === 0) throw new CombatError("Nessun personaggio in questa stanza: i giocatori devono prima scegliere il personaggio");

    this.db.prepare("UPDATE combats SET status = 'attivo', round = 1 WHERE id = ?").run(c.id);
    c = this.openCombat(roomId)!;
    this.armOutOfCombatEffects(roomId, c.id);
    const out = ["⚔️ Inizia il combattimento! Iniziativa tirata in automatico:", ...lines];
    out.push(this.orderText(roomId, "giocatore"));
    out.push(...this.advance(roomId));
    return out.join("\n");
  }

  /** "/mostro Goblin x3 +2 pf 2d6 ca 15": aggiunge mostri con iniziativa tirata in automatico. */
  addMonsters(roomId: number, args: string[]): string {
    const words: string[] = [];
    let count = 1;
    let bonus = 0;
    let hpText: string | null = null;
    let ac: number | null = null;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      const low = a.toLowerCase();
      if (/^x\d+$/.test(low)) count = Number(low.slice(1));
      else if (/^[+-]\d+$/.test(a)) bonus = Number(a);
      else if ((low === "pf" || low === "hp") && args[i + 1]) hpText = args[++i]!;
      else if (low === "ca" && args[i + 1] && /^\d+$/.test(args[i + 1]!)) ac = Number(args[++i]);
      else words.push(a);
    }
    const base = words.join(" ").trim();
    if (!base) throw new CombatError("Scrivi il nome del mostro, es. /mostro Goblin x2 +2 pf 7 ca 15");
    return this.addMonsterGroup(roomId, { name: base, count, bonus, hp: hpText, armorClass: ac });
  }

  /** Aggiunge `count` mostri uguali (dal comando /mostro o dal bestiario del pannello del master). */
  addMonsterGroup(
    roomId: number,
    g: { name: string; count: number; bonus: number; hp: string | null; armorClass: number | null },
  ): string {
    const base = g.name.trim();
    const { count, bonus } = g;
    const hpText = g.hp;
    const ac = g.armorClass;
    if (!base) throw new CombatError("Manca il nome del mostro");
    if (base.length > 30 || base.startsWith("@")) throw new CombatError("Nome del mostro non valido");
    if (count < 1 || count > MAX_MONSTERS) throw new CombatError(`Puoi aggiungere da 1 a ${MAX_MONSTERS} mostri alla volta`);
    if (this.rooms.memberByCharacterName(roomId, base)) throw new CombatError(`${base} è già il nome di un personaggio`);

    const c = this.openCombat(roomId) ?? this.createCombat(roomId);
    const taken = new Set(this.combatants(c.id).map((x) => x.name.toLowerCase()));
    const lines: string[] = [];
    let n = 1;
    for (let k = 0; k < count; k++) {
      let name = count === 1 && !taken.has(base.toLowerCase()) ? base : `${base} ${n}`;
      while (taken.has(name.toLowerCase())) name = `${base} ${++n}`;
      n++;
      taken.add(name.toLowerCase());
      let hp: number | null = null;
      if (hpText) {
        try {
          hp = Math.max(1, roll(hpText).total);
        } catch (err) {
          if (err instanceof DiceError) throw new CombatError(`PF non validi: ${hpText}`);
          throw err;
        }
      }
      const init = this.game.d20(bonus);
      this.db
        .prepare("INSERT INTO combatants (combat_id, name, initiative, init_bonus, hp, max_hp, armor_class) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(c.id, name, init.total, bonus, hp, hp, ac);
      const stats = [hp !== null ? `${hp} PF` : null, ac !== null ? `CA ${ac}` : null].filter(Boolean).join(", ");
      lines.push(`👹 ${name}${stats ? ` (${stats})` : ""}: iniziativa ${init.text}`);
    }
    const tail = c.status === "attivo" ? "" : "\nScrivi /combattimento per iniziare: i personaggi tirano l'iniziativa in automatico.";
    return lines.join("\n") + tail;
  }

  /** Chiude il combattimento: tolgono di mezzo gli effetti dei mostri e quelli a tempo. */
  end(roomId: number): string {
    const c = this.requireCombat(roomId);
    this.db.prepare("DELETE FROM effects WHERE room_id = ? AND (combatant_id IS NOT NULL OR duration_rounds IS NOT NULL)").run(roomId);
    this.db.prepare("UPDATE combats SET status = 'finito' WHERE id = ?").run(c.id);
    return c.status === "attivo" ? `🏁 Il combattimento finisce dopo ${c.round} round.` : "🏁 Combattimento annullato.";
  }

  // ---------- Turni ----------

  /** Passa al turno successivo. Il master può sempre; un giocatore solo durante il proprio turno. */
  next(roomId: number, userId: number, role: Role): string {
    const c = this.requireCombat(roomId);
    if (c.status !== "attivo") throw new CombatError("Il combattimento non è ancora iniziato: scrivi /combattimento");
    if (role !== "master") {
      const current = c.turnOf ? this.combatant(c.turnOf) : undefined;
      if (!current || this.userForCombatant(roomId, current) !== userId) throw new CombatError("Non è il tuo turno");
    }
    const who = c.turnOf ? this.combatant(c.turnOf).name : null;
    return [who ? `${who} termina il turno.` : "", ...this.advance(roomId)].filter(Boolean).join("\n");
  }

  /** Ordine di iniziativa in testo, per la chat. */
  orderText(roomId: number, role: Role): string {
    const s = this.state(roomId, role);
    if (!s) return "Nessun combattimento in corso.";
    const lines = [s.status === "attivo" ? `Round ${s.round} — ordine di iniziativa:` : "In preparazione — ordine di iniziativa:"];
    for (const x of s.order) {
      const mark = x.id === s.turnOf ? "▶" : "·";
      const ch = x.characterId ? this.game.repo.getCharacter(x.characterId) : null;
      const hp = ch ? `${ch.currentHp}/${ch.maxHp} PF` : x.hp !== null ? `${x.hp}/${x.maxHp} PF` : x.health;
      const out = x.out ? ` — ${x.out}` : "";
      lines.push(`${mark} ${x.initiative} ${x.name}${hp ? ` (${hp})` : ""}${out}`);
    }
    if (s.timer) lines.push(`⏱ Timer del turno: ${formatSeconds(s.timer.seconds)}${s.timer.autoSkip ? ", poi passa da solo" : ""}`);
    return lines.join("\n");
  }

  /** "/timer 2m [salta]" o "/timer off". */
  setTimer(roomId: number, args: string[]): string {
    const c = this.openCombat(roomId) ?? this.createCombat(roomId);
    const first = (args[0] ?? "").toLowerCase();
    if (first === "off" || first === "no" || first === "0") {
      this.db.prepare("UPDATE combats SET turn_seconds = NULL, auto_skip = 0 WHERE id = ?").run(c.id);
      return "⏱ Timer del turno disattivato.";
    }
    const secs = parseTimer(args[0] ?? "");
    if (secs === null) throw new CombatError("Durata non valida: es. /timer 90s, /timer 5m salta, /timer 12h, /timer off (minimo 10 s)");
    const autoSkip = args.slice(1).some((a) => /^(salta|auto|passa)$/i.test(a));
    // Il turno in corso riparte da adesso con il nuovo timer.
    this.db
      .prepare("UPDATE combats SET turn_seconds = ?, auto_skip = ?, turn_started_ms = ?, reminder_stage = 0 WHERE id = ?")
      .run(secs, autoSkip ? 1 : 0, c.status === "attivo" ? this.now() : null, c.id);
    return `⏱ Ogni turno dura ${formatSeconds(secs)}: promemoria a metà tempo${autoSkip ? ", poi il turno passa da solo" : " e avviso a tempo scaduto"}.`;
  }

  /** Controllo periodico dei timer: promemoria a metà tempo e tempo scaduto. */
  tick(): { roomId: number; text: string }[] {
    const now = this.now();
    const rows = (this.db
      .prepare("SELECT * FROM combats WHERE status = 'attivo' AND turn_seconds IS NOT NULL AND turn_started_ms IS NOT NULL AND turn_combatant_id IS NOT NULL")
      .all() as Row[]).map(toCombat);
    const out: { roomId: number; text: string }[] = [];
    for (const c of rows) {
      const elapsed = now - c.turnStartedMs!;
      const total = c.turnSeconds! * 1000;
      const who = this.combatant(c.turnOf!);
      const userId = this.userForCombatant(c.roomId, who);
      if (elapsed >= total && c.reminderStage < 2) {
        this.db.prepare("UPDATE combats SET reminder_stage = 2 WHERE id = ?").run(c.id);
        const lines = [`⌛ Tempo scaduto per il turno di ${who.name}.`];
        if (c.autoSkip) lines.push(...this.advance(c.roomId));
        else lines.push("Il master può passare al prossimo con /avanti.");
        out.push({ roomId: c.roomId, text: lines.join("\n") });
      } else if (elapsed >= total / 2 && c.reminderStage < 1) {
        this.db.prepare("UPDATE combats SET reminder_stage = 1 WHERE id = ?").run(c.id);
        const left = formatSeconds(Math.ceil((total - elapsed) / 1000));
        out.push({ roomId: c.roomId, text: `⏳ ${who.name}, è ancora il tuo turno: restano ${left}.` });
        if (userId) this.notices.push({ roomId: c.roomId, userIds: [userId], title: "⏳ È ancora il tuo turno", body: `${who.name}: restano ${left}` });
      }
    }
    return out;
  }

  /**
   * Il personaggio lascia la stanza (allontanato o uscito): esce dal combattimento aperto
   * (se era il suo turno si passa al prossimo) e perde gli effetti attivi in questa stanza.
   */
  removeCharacter(roomId: number, characterId: number): string[] {
    const lines: string[] = [];
    this.db.prepare("DELETE FROM effects WHERE room_id = ? AND character_id = ?").run(roomId, characterId);
    const c = this.openCombat(roomId);
    const x = c ? this.combatants(c.id).find((k) => k.characterId === characterId) : undefined;
    if (!c || !x) return lines;
    lines.push(`${x.name} esce dal combattimento.`);
    // Se era il suo turno si passa al prossimo prima di toglierlo (round ed effetti contano come sempre).
    if (c.status === "attivo" && c.turnOf === x.id) lines.push(...this.advance(roomId));
    this.db.prepare("DELETE FROM combatants WHERE id = ?").run(x.id);
    this.db.prepare("UPDATE combats SET turn_combatant_id = NULL WHERE id = ? AND turn_combatant_id = ?").run(c.id, x.id);
    return lines;
  }

  /** Va avanti fino al prossimo che può agire, gestendo nuovi round, effetti scaduti e TS contro la morte. */
  private advance(roomId: number): string[] {
    const lines: string[] = [];
    for (let guard = 0; guard < 200; guard++) {
      const c = this.openCombat(roomId)!;
      const list = this.combatants(c.id);
      const step = nextInOrder(list, c.turnOf, (x) => this.canAct(x));
      if (!step) {
        this.db.prepare("UPDATE combats SET turn_combatant_id = NULL WHERE id = ?").run(c.id);
        lines.push("Nessuno può più agire. Scrivi /termina per chiudere il combattimento.");
        return lines;
      }
      let round = c.round;
      if (step.wrapped) {
        round += 1;
        this.db.prepare("UPDATE combats SET round = ? WHERE id = ?").run(round, c.id);
        lines.push(`🔔 Round ${round}`);
        lines.push(...this.expire(roomId, round, null));
      }
      this.db
        .prepare("UPDATE combats SET turn_combatant_id = ?, turn_started_ms = ?, reminder_stage = 0 WHERE id = ?")
        .run(step.next.id, this.now(), c.id);
      lines.push(...this.expire(roomId, round, step.next.id));

      const who = this.combatant(step.next.id);
      if (who.characterId !== null) {
        const ch = this.game.repo.getCharacter(who.characterId);
        if (ch.currentHp === 0) {
          const r = this.deathSave(roomId, who, ch);
          lines.push(r.text);
          if (!r.acts) continue; // il turno passa da solo
        }
      }
      lines.push(`▶️ Round ${round} · tocca a ${who.name}`);
      const userId = this.userForCombatant(roomId, who);
      if (userId) {
        const roomName = this.rooms.getRoom(roomId).name;
        const c2 = this.openCombat(roomId)!;
        const timer = c2.turnSeconds ? ` Hai ${formatSeconds(c2.turnSeconds)}.` : "";
        this.notices.push({ roomId, userIds: [userId], title: "⚔️ Tocca a te!", body: `${who.name} · round ${round} in ${roomName}.${timer}` });
      }
      return lines;
    }
    return lines;
  }

  private canAct(x: CombatantRow): boolean {
    if (x.out !== null) return false;
    if (x.characterId === null) return x.hp === null || x.hp > 0;
    return true;
  }

  /** TS contro la morte automatico all'inizio del turno di un personaggio a 0 PF. */
  private deathSave(roomId: number, who: CombatantRow, ch: Character): { text: string; acts: boolean } {
    const d = this.game.d20(0);
    const r = applyDeathSave({ successes: who.deathSuccesses, failures: who.deathFailures }, d.natural);
    const out = r.result === "morto" ? "morto" : r.result === "stabile" ? "stabile" : null;
    this.db
      .prepare("UPDATE combatants SET death_successes = ?, death_failures = ?, out = ? WHERE id = ?")
      .run(r.successes, r.failures, out, who.id);
    const base = `💀 ${ch.name} è a terra e tira contro la morte: ${d.natural}`;
    if (r.result === "rialzato") {
      this.game.heal(ch.id, 1);
      this.removeByName(roomId, { kind: "personaggio", id: ch.id, name: ch.name }, PRIVO_DI_SENSI);
      return { text: `${base} — 20 naturale! Torna in sé con 1 PF.`, acts: true };
    }
    if (r.result === "morto") return { text: `${base} — terzo fallimento: ${ch.name} è morto.`, acts: false };
    if (r.result === "stabile") return { text: `${base} — terzo successo: ${ch.name} è stabile, ma resta privo di sensi.`, acts: false };
    return { text: `${base} (successi ${r.successes}/3, fallimenti ${r.failures}/3).`, acts: false };
  }

  // ---------- Danni ai mostri ----------

  damageMonster(roomId: number, monsterId: number, amount: number, heal = false): string {
    const m = this.combatant(monsterId);
    if (!Number.isInteger(amount) || amount < 0) throw new CombatError("Serve un numero intero");
    if (m.hp === null) {
      return `${m.name} ${heal ? "recupera" : "subisce"} ${amount} ${heal ? "PF" : "danni"} (PF non tracciati: aggiungi "pf N" in /mostro)`;
    }
    const hp = heal ? Math.min(m.maxHp!, m.hp + amount) : Math.max(0, m.hp - amount);
    const out = hp === 0 ? "sconfitto" : m.out === "sconfitto" ? null : m.out;
    this.db.prepare("UPDATE combatants SET hp = ?, out = ? WHERE id = ?").run(hp, out, m.id);
    let text = heal ? `${m.name} recupera ${amount} PF` : `${m.name} subisce ${amount} danni`;
    if (hp === 0) {
      text += ` ed è sconfitto! ☠️`;
      this.db.prepare("DELETE FROM effects WHERE combatant_id = ?").run(m.id);
      const c = this.openCombat(roomId)!;
      const foes = this.combatants(c.id).filter((x) => x.characterId === null);
      if (foes.length && foes.every((x) => x.out !== null)) text += "\n🏆 Tutti i nemici sono sconfitti! Il master può chiudere con /termina.";
    } else {
      text += ` (${healthLabel(hp, m.maxHp)})`;
    }
    return text;
  }

  // ---------- Effetti ----------

  /** "/effetto <nome> [N round|min] [conc] [@Bersaglio]". */
  effectCommand(roomId: number, args: string[], self: Target | null, caster: { characterId: number | null; name: string }): string {
    const { words, target } = this.splitTarget(roomId, args, self);
    let rounds: number | null = null;
    let concentration = false;
    const name: string[] = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      const next = words[i + 1];
      if (/^\d+$/.test(w) && rounds === null) {
        const unit = next && /^(round|r|turni?|min|minut[oi]|m|ora|ore|h)$/i.test(next) ? words[++i]! : "round";
        rounds = parseDuration(`${w} ${unit}`);
      } else if (/^conc(entrazione)?$/i.test(w)) concentration = true;
      else name.push(w);
    }
    const effectName = name.join(" ").trim();
    if (!effectName) throw new CombatError("Scrivi il nome dell'effetto, es. /effetto avvelenato 3 round @Vex");
    if (effectName.length > 40) throw new CombatError("Nome dell'effetto troppo lungo");
    if (concentration && caster.characterId === null) throw new CombatError("La concentrazione è di un personaggio: il master la indica con @Nome /effetto ...");
    return this.addEffect(roomId, target, effectName, rounds, concentration, caster).join("\n");
  }

  /** "/rimuovi <nome> [@Bersaglio]". */
  removeCommand(roomId: number, args: string[], self: Target | null): string {
    const { words, target } = this.splitTarget(roomId, args, self);
    const name = words.join(" ").trim();
    if (!name) throw new CombatError("Scrivi quale effetto togliere, es. /rimuovi avvelenato @Vex");
    const n = this.removeByName(roomId, target, name);
    if (n === 0) throw new CombatError(`${target.name} non ha l'effetto ${name}`);
    return `✖️ ${target.name} non è più ${name.toLowerCase()}.`;
  }

  effectsText(roomId: number): string {
    const list = this.effects(roomId);
    if (list.length === 0) return "Nessun effetto attivo.";
    return [
      "Effetti attivi:",
      ...list.map(
        (e) =>
          `· ${e.targetName}: ${e.name}${e.roundsLeft !== null ? ` (${formatRounds(e.roundsLeft)})` : ""}` +
          `${e.concentration ? ` — concentrazione di ${e.casterName}` : e.casterName ? ` — da ${e.casterName}` : ""}` +
          `${e.rules ? ` · ${e.rules}` : ""}`,
      ),
    ].join("\n");
  }

  addEffect(
    roomId: number,
    target: Target,
    name: string,
    rounds: number | null,
    concentration: boolean,
    caster: { characterId: number | null; name: string | null },
  ): string[] {
    const lines: string[] = [];
    name = effectRules(name)?.name ?? name; // "avvelenato" → "Avvelenato"
    // Una sola concentrazione alla volta: un nuovo incantesimo fa finire quello precedente.
    if (concentration && caster.characterId !== null) {
      const old = this.db
        .prepare("SELECT DISTINCT name FROM effects WHERE room_id = ? AND concentration = 1 AND caster_character_id = ? AND lower(name) <> lower(?)")
        .all(roomId, caster.characterId, name) as Row[];
      if (old.length) {
        this.db
          .prepare("DELETE FROM effects WHERE room_id = ? AND concentration = 1 AND caster_character_id = ? AND lower(name) <> lower(?)")
          .run(roomId, caster.characterId, name);
        lines.push(`${caster.name} smette di concentrarsi su ${old.map((r) => r.name).join(", ")}.`);
      }
    }
    // Stesso effetto sullo stesso bersaglio: si rinnova invece di raddoppiare.
    this.removeByName(roomId, target, name);

    const c = this.openCombat(roomId);
    let expires: number | null = null;
    let anchor: number | null = null;
    if (c?.status === "attivo" && rounds !== null) {
      expires = c.round + rounds;
      anchor = this.anchorFor(c, target, caster.characterId);
    }
    this.db
      .prepare(
        `INSERT INTO effects (room_id, character_id, combatant_id, name, concentration, caster_character_id, caster_name,
                              duration_rounds, expires_round, anchor_combatant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        roomId,
        target.kind === "personaggio" ? target.id : null,
        target.kind === "mostro" ? target.id : null,
        name,
        concentration ? 1 : 0,
        caster.characterId,
        caster.name,
        rounds,
        expires,
        anchor,
      );
    const rules = effectRules(name);
    const dur = rounds !== null ? ` per ${formatRounds(rounds)}` : "";
    const conc = concentration ? ` (concentrazione di ${caster.name})` : "";
    lines.push(`✨ ${target.name}: ${name}${dur}${conc}${rules ? ` — ${rules.description}` : ""}`);
    return lines;
  }

  private removeByName(roomId: number, target: Target, name: string): number {
    const col = target.kind === "personaggio" ? "character_id" : "combatant_id";
    const res = this.db.prepare(`SELECT id, name FROM effects WHERE room_id = ? AND ${col} = ?`).all(roomId, target.id) as Row[];
    const ids = res.filter((r) => effectId(r.name as string) === effectId(name)).map((r) => r.id as number);
    for (const id of ids) this.db.prepare("DELETE FROM effects WHERE id = ?").run(id);
    return ids.length;
  }

  /** Effetti scaduti all'inizio di un turno (o di un round, per chi non agisce più). */
  private expire(roomId: number, round: number, combatantId: number | null): string[] {
    const c = this.openCombat(roomId)!;
    const acting = new Set(this.combatants(c.id).filter((x) => this.canAct(x)).map((x) => x.id));
    const rows = (this.db
      .prepare(
        `SELECT e.id, e.name, COALESCE(ch.name, cb.name) AS target_name, e.anchor_combatant_id AS anchor FROM effects e
         LEFT JOIN characters ch ON ch.id = e.character_id LEFT JOIN combatants cb ON cb.id = e.combatant_id
         WHERE e.room_id = ? AND e.expires_round IS NOT NULL AND e.expires_round <= ?`,
      )
      .all(roomId, round) as Row[]).filter((r) =>
      combatantId === null ? r.anchor === null || !acting.has(r.anchor as number) : r.anchor === combatantId,
    );
    for (const r of rows) this.db.prepare("DELETE FROM effects WHERE id = ?").run(r.id as number);
    return rows.map((r) => `⌛ Finisce ${r.name} su ${r.target_name}.`);
  }

  // ---------- Automazioni dopo i comandi ----------

  /**
   * Dopo un comando che ha cambiato i PF: TS di concentrazione per chi ha subito danni,
   * "privo di sensi" a 0 PF, risveglio quando torna sopra 0, ferite che svegliano da Sonno.
   */
  afterCharacterChanges(roomId: number, before: Map<number, Character>, after: Character[]): string[] {
    const lines: string[] = [];
    for (const c of after) {
      const old = before.get(c.id);
      if (!old || old.currentHp === c.currentHp) continue;
      const target: Target = { kind: "personaggio", id: c.id, name: c.name };
      if (c.currentHp < old.currentHp) {
        const damage = old.currentHp - c.currentHp;
        if (c.currentHp === 0) {
          this.dropConcentration(roomId, c, lines, "è a terra");
          if (!this.effectNamesOf(c.id).some((n) => effectId(n) === effectId(PRIVO_DI_SENSI))) {
            this.addEffect(roomId, target, PRIVO_DI_SENSI, null, false, { characterId: null, name: null });
          }
          lines.push(`💀 ${c.name} è a terra, privo di sensi${this.openCombat(roomId)?.status === "attivo" ? ": al suo turno tirerà contro la morte" : ""}.`);
        } else {
          // Una ferita sveglia chi dorme per un incantesimo (es. Sonno).
          if (this.removeSpellSleep(c.id)) lines.push(`${c.name} si sveglia per la ferita.`);
          if (this.concentrating(roomId, c.id).length) {
            const dc = concentrationDc(damage);
            const r = this.game.savingThrow(c.id, "COS", { dc });
            if (r.success) lines.push(`🧠 Concentrazione: ${r.text} — ${c.name} resta concentrato.`);
            else {
              lines.push(`🧠 Concentrazione: ${r.text}`);
              this.dropConcentration(roomId, c, lines, "perde la concentrazione");
            }
          }
        }
      } else if (old.currentHp === 0 && c.currentHp > 0) {
        this.removeByName(roomId, target, PRIVO_DI_SENSI);
        const combat = this.openCombat(roomId);
        if (combat) {
          this.db
            .prepare("UPDATE combatants SET death_successes = 0, death_failures = 0, out = CASE WHEN out = 'stabile' THEN NULL ELSE out END WHERE combat_id = ? AND character_id = ? AND (out IS NULL OR out = 'stabile')")
            .run(combat.id, c.id);
        }
        lines.push(`${c.name} riprende i sensi.`);
      }
    }
    return lines;
  }

  /** Dopo un incantesimo: danni ai mostri e effetti a durata (condizioni, concentrazione). */
  afterCast(roomId: number, casterId: number, outcome: SpellOutcome, target: Target | null): string[] {
    const lines: string[] = [];
    const spell = outcome.spell;
    if (target?.kind === "mostro" && outcome.amount > 0 && spell.effectType !== "nessuno") {
      lines.push(this.damageMonster(roomId, target.id, outcome.amount, spell.effectType === "cura"));
    }
    const rounds = parseDuration(spell.duration);
    const name = spell.condition ?? (spell.concentration ? spell.name : null);
    if (rounds === null || name === null) return lines;
    if (outcome.hit === false || outcome.targetSaved === true) return lines;
    const caster = this.game.repo.getCharacter(casterId);
    const self: Target = { kind: "personaggio", id: caster.id, name: caster.name };
    let on: Target | null = target;
    if (spell.range.toLowerCase() === "incantatore") on = self;
    else if (!on && spell.concentration && !spell.saveAbility && !spell.attackRoll) on = self;
    if (!on) return lines;
    if (on.kind === "mostro" && this.combatant(on.id).out === "sconfitto") return lines;
    lines.push(...this.addEffect(roomId, on, name, rounds, spell.concentration ?? false, { characterId: caster.id, name: caster.name }));
    return lines;
  }

  // ---------- Utilità ----------

  private createCombat(roomId: number): CombatRow {
    this.db.prepare("INSERT INTO combats (room_id, status) VALUES (?, 'preparazione')").run(roomId);
    return this.openCombat(roomId)!;
  }

  private requireCombat(roomId: number): CombatRow {
    const c = this.openCombat(roomId);
    if (!c) throw new CombatError("Nessun combattimento in corso: il master lo avvia con /combattimento");
    return c;
  }

  private addCharacter(combatId: number, characterId: number): string {
    const ch = this.game.repo.getCharacter(characterId);
    const r = this.game.initiative(characterId);
    this.db
      .prepare("INSERT INTO combatants (combat_id, character_id, name, initiative, init_bonus) VALUES (?, ?, ?, ?, ?)")
      .run(combatId, characterId, ch.name, r.total, abilityModifier(ch.abilities.DES));
    return `🎲 ${r.text}`;
  }

  /** Gli effetti nati fuori dal combattimento iniziano a scorrere dal round 1. */
  private armOutOfCombatEffects(roomId: number, combatId: number) {
    const rows = this.db
      .prepare("SELECT * FROM effects WHERE room_id = ? AND duration_rounds IS NOT NULL AND expires_round IS NULL")
      .all(roomId) as Row[];
    const byChar = new Map(this.combatants(combatId).map((x) => [x.characterId, x.id]));
    for (const r of rows) {
      const anchor = byChar.get((r.caster_character_id as number | null) ?? (r.character_id as number | null)) ?? null;
      this.db
        .prepare("UPDATE effects SET expires_round = ?, anchor_combatant_id = ? WHERE id = ?")
        .run(1 + (r.duration_rounds as number), anchor, r.id as number);
    }
  }

  /** Chi "conta" la durata: l'incantatore se combatte, altrimenti il bersaglio, altrimenti chi è di turno. */
  private anchorFor(c: CombatRow, target: Target, casterCharacterId: number | null): number | null {
    const list = this.combatants(c.id);
    const byCaster = casterCharacterId !== null ? list.find((x) => x.characterId === casterCharacterId) : undefined;
    if (byCaster) return byCaster.id;
    const byTarget = list.find((x) => (target.kind === "mostro" ? x.id === target.id : x.characterId === target.id));
    return byTarget?.id ?? c.turnOf;
  }

  private userForCombatant(roomId: number, x: CombatantRow): number | null {
    if (x.characterId === null) return this.rooms.members(roomId).find((m) => m.role === "master")?.userId ?? null;
    return this.rooms.members(roomId).find((m) => m.characterId === x.characterId)?.userId ?? null;
  }

  private concentrating(roomId: number, characterId: number): Row[] {
    return this.db.prepare("SELECT * FROM effects WHERE room_id = ? AND concentration = 1 AND caster_character_id = ?").all(roomId, characterId) as Row[];
  }

  private dropConcentration(roomId: number, c: Character, lines: string[], why: string) {
    const conc = this.concentrating(roomId, c.id);
    if (conc.length === 0) return;
    this.db.prepare("DELETE FROM effects WHERE room_id = ? AND concentration = 1 AND caster_character_id = ?").run(roomId, c.id);
    const names = [...new Set(conc.map((r) => r.name as string))].join(", ");
    lines.push(`${c.name} ${why}: finisce ${names}.`);
  }

  private removeSpellSleep(characterId: number): boolean {
    const res = this.db
      .prepare("DELETE FROM effects WHERE character_id = ? AND caster_character_id IS NOT NULL AND lower(name) = lower(?)")
      .run(characterId, PRIVO_DI_SENSI);
    return Number(res.changes) > 0;
  }

  /** Separa "@Bersaglio" (in fondo al comando) dalle altre parole. */
  private splitTarget(roomId: number, args: string[], self: Target | null): { words: string[]; target: Target } {
    const at = args.findIndex((w) => w.startsWith("@"));
    if (at < 0) {
      if (!self) throw new CombatError("Indica il bersaglio con @Nome, es. /effetto avvelenato 3 @Vex");
      return { words: args, target: self };
    }
    const name = args.slice(at).join(" ").slice(1);
    const target = this.findTarget(roomId, name);
    if (!target) throw new CombatError(`Nessun personaggio o mostro chiamato ${name}`);
    return { words: args.slice(0, at), target };
  }
}

function toCombat(r: Row): CombatRow {
  return {
    id: r.id as number,
    roomId: r.room_id as number,
    status: r.status as CombatRow["status"],
    round: r.round as number,
    turnOf: (r.turn_combatant_id as number | null) ?? null,
    turnSeconds: (r.turn_seconds as number | null) ?? null,
    autoSkip: r.auto_skip === 1,
    turnStartedMs: (r.turn_started_ms as number | null) ?? null,
    reminderStage: r.reminder_stage as number,
  };
}

function toCombatant(r: Row): CombatantRow {
  return {
    id: r.id as number,
    characterId: (r.character_id as number | null) ?? null,
    name: r.name as string,
    initiative: r.initiative as number,
    bonus: r.init_bonus as number,
    hp: (r.hp as number | null) ?? null,
    maxHp: (r.max_hp as number | null) ?? null,
    armorClass: (r.armor_class as number | null) ?? null,
    deathSuccesses: r.death_successes as number,
    deathFailures: r.death_failures as number,
    out: (r.out as CombatantRow["out"]) ?? null,
  };
}
