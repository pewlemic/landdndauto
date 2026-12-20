// Logica pura dell'app (niente React, niente rete): facile da testare.
// Usa le stesse regole del server, importate dal modulo condiviso ../src/core.
import {
  MAX_LEVEL,
  XP_THRESHOLDS,
  abilityModifier,
  formatModifier,
  highestSpellLevel,
  proficiencyBonus,
  savingThrowModifier,
  skillModifier,
  spellAttackBonus,
  spellSaveDc,
} from "../../src/core/rules.js";
import { ABILITIES, ABILITY_NAMES, type Ability, type AbilityScores, type Background, type Character, type CharacterClass, type Skill, type Spell } from "../../src/core/types.js";
import type { AccountLogEntry, ActiveEffect, CombatState, ManagedRoom, Member, Role, RoomEvent } from "../../src/shared/chat-types.js";
import { ACCOUNT_ROLES, type AccountRole } from "../../src/shared/permissions.js";

export { formatModifier };

// ---------- Indirizzo del server ----------

/**
 * Indirizzo del server da proporre all'avvio.
 * Con Expo Go, `hostUri` è l'indirizzo del PC che sta servendo l'app (es. "192.168.1.20:8081"):
 * il server di gioco gira sullo stesso PC, sulla porta 3000.
 */
export function defaultServerUrl(hostUri: string | null | undefined, port = 3000): string {
  const host = hostUri?.split("/")[0]?.split(":")[0];
  return `http://${host || "localhost"}:${port}`;
}

/** Pulisce l'indirizzo scritto dall'utente: aggiunge http:// e toglie la barra finale. */
export function normalizeServerUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url;
}

export function webSocketUrl(serverUrl: string, token: string): string {
  return `${serverUrl.replace(/^http/i, "ws")}/ws?token=${encodeURIComponent(token)}`;
}

// ---------- Eventi della chat ----------

/** Aggiunge un evento alla lista (ordinata per id) senza doppioni. */
export function mergeEvents(list: RoomEvent[], incoming: RoomEvent[]): RoomEvent[] {
  if (incoming.length === 0) return list;
  const byId = new Map(list.map((e) => [e.id, e]));
  for (const e of incoming) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export function lastEventId(list: RoomEvent[]): number {
  return list.length ? list[list.length - 1]!.id : 0;
}

/** Nome da mostrare sopra un messaggio. */
export function eventAuthor(e: RoomEvent): string {
  if (e.kind === "sistema") return "";
  if (e.kind === "narrazione") return `${e.userName ?? "Master"} (master)`;
  return e.characterName ?? e.userName ?? "";
}

/** Un evento di sistema che cambia membri o personaggi della stanza: conviene ricaricarla. */
export function changesMembers(e: RoomEvent): boolean {
  return e.kind === "sistema" && /entra|gioca con|lascia/i.test(e.text);
}

/** Id unico per ogni invio: se la rete lo ripete, il server non riesegue il comando. */
export function newClientId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---------- Comandi ----------

/**
 * Testo da inviare. Il master che ha scelto un personaggio come bersaglio
 * manda i comandi a nome suo ("@Brunilde /danni 7"); il testo normale resta narrazione.
 */
export function buildOutgoing(text: string, role: Role, targetName: string | null): string {
  const t = text.trim();
  if (role === "master" && targetName && t.startsWith("/") && !/^\/(segreto|aiuto)\b/i.test(t)) {
    return `@${targetName} ${t}`;
  }
  return t;
}

export function castCommand(spell: Spell, targetName?: string | null): string {
  return `/lancia ${spell.id}${targetName ? ` @${targetName}` : ""}`;
}

export interface QuickAction {
  label: string;
  /** Comando completo, oppure null se l'azione apre una scelta (es. "Incantesimo"). */
  command: string | null;
  /** Il comando ha bisogno di un numero (danni, cure, PE): l'app lo chiede prima di inviare. */
  askNumber?: string;
  masterOnly?: boolean;
}

export const QUICK_ACTIONS: QuickAction[] = [
  { label: "🎲 d20", command: "/tira 1d20" },
  { label: "⚡ Iniziativa", command: "/iniziativa" },
  { label: "👁 Percezione", command: "/prova percezione" },
  { label: "🏃 Furtività", command: "/prova furtivita" },
  { label: "✨ Incantesimo", command: null },
  { label: "🩸 Danni", command: "/danni", askNumber: "Quanti danni?" },
  { label: "💚 Cura", command: "/cura", askNumber: "Quanti PF recupera?" },
  { label: "🤫 Segreto", command: "/segreto 1d20" },
  { label: "⭐ PE", command: "/pe", askNumber: "Quanti PE assegni?", masterOnly: true },
  { label: "🛏 Riposo", command: "/riposo", masterOnly: true },
];

export function quickActionsFor(role: Role): QuickAction[] {
  return QUICK_ACTIONS.filter((a) => role === "master" || !a.masterOnly);
}

/** Personaggi giocati nella stanza (quelli scelti dai giocatori). */
export function charactersInPlay(members: Member[], characters: Map<number, Character>): Character[] {
  return members
    .map((m) => (m.characterId ? characters.get(m.characterId) : undefined))
    .filter((c): c is Character => c !== undefined);
}

// ---------- Combattimento ----------

export interface CombatRow {
  id: number;
  name: string;
  initiative: number;
  monster: boolean;
  isTurn: boolean;
  /** "12/12 PF" per i personaggi (e i mostri, per il master), altrimenti lo stato: "ferito". */
  hpText: string | null;
  /** Barra dei PF, null se i PF non si vedono. */
  ratio: number | null;
  out: string | null;
  /** "💀 2✓ 1✗" se è a terra e tira contro la morte. */
  death: string | null;
  effects: ActiveEffect[];
}

/** Righe dell'ordine di iniziativa, già pronte da disegnare. */
export function combatRows(combat: CombatState, characters: Map<number, Character>, effects: ActiveEffect[]): CombatRow[] {
  return combat.order.map((c) => {
    const ch = c.characterId ? characters.get(c.characterId) : undefined;
    const hp = ch ? { cur: ch.currentHp, max: ch.maxHp } : c.hp !== null && c.maxHp !== null ? { cur: c.hp, max: c.maxHp } : null;
    return {
      id: c.id,
      name: c.name,
      initiative: c.initiative,
      monster: c.characterId === null,
      isTurn: c.id === combat.turnOf,
      hpText: hp ? `${hp.cur}/${hp.max} PF` : c.health,
      ratio: hp ? clamp(hp.cur / Math.max(1, hp.max)) : null,
      out: c.out,
      death: ch && ch.currentHp === 0 && !c.out ? `💀 ${c.deathSaves.successes}✓ ${c.deathSaves.failures}✗` : null,
      effects: effects.filter((e) => (c.characterId !== null && e.characterId === c.characterId) || e.combatantId === c.id),
    };
  });
}

/** Nome di chi deve agire ora. */
export function turnName(combat: CombatState | null): string | null {
  if (!combat || combat.status !== "attivo") return null;
  return combat.order.find((c) => c.id === combat.turnOf)?.name ?? null;
}

export function isMyTurn(combat: CombatState | null, userId: number): boolean {
  return combat?.status === "attivo" && combat.turnUserId === userId;
}

/** Tempo che resta al turno: "4:05", "2h 10m"; null senza timer. */
export function timeLeft(deadline: string | null | undefined, now: number): string | null {
  if (!deadline) return null;
  const left = Math.max(0, Math.round((Date.parse(deadline) - now) / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  return h ? `${h}h ${m}m` : `${m}:${String(s).padStart(2, "0")}`;
}

/** "Avvelenato · 3r", con la concentrazione segnata. */
export function effectLabel(e: ActiveEffect): string {
  return `${e.concentration ? "🧠 " : ""}${e.name}${e.roundsLeft !== null ? ` · ${e.roundsLeft}r` : ""}`;
}

/** Effetti sui personaggi che non sono nell'ordine di iniziativa (o tutti, se non c'è combattimento). */
export function effectsOutsideCombat(combat: CombatState | null, effects: ActiveEffect[]): ActiveEffect[] {
  const inCombat = new Set((combat?.order ?? []).map((c) => c.characterId));
  return effects.filter((e) => e.characterId !== null && !inCombat.has(e.characterId));
}

// ---------- Scheda del personaggio ----------

export interface SheetView {
  level: number;
  proficiency: string;
  hp: { current: number; max: number; ratio: number };
  xp: { current: number; next: number | null; ratio: number };
  abilities: { id: Ability; name: string; score: number; mod: string; save: string; saveProficient: boolean }[];
  skills: { id: string; name: string; ability: Ability; mod: string; proficient: boolean }[];
  spellcasting: { dc: number; attack: string } | null;
  slots: { level: number; left: number }[];
  spells: Spell[];
}

export function xpProgress(c: Character): SheetView["xp"] {
  if (c.level >= MAX_LEVEL) return { current: c.xp, next: null, ratio: 1 };
  const from = XP_THRESHOLDS[c.level]!;
  const to = XP_THRESHOLDS[c.level + 1]!;
  return { current: c.xp, next: to, ratio: clamp((c.xp - from) / (to - from)) };
}

export function sheetView(c: Character, cls: CharacterClass | undefined, skills: Skill[], spells: Spell[]): SheetView {
  return {
    level: c.level,
    proficiency: formatModifier(proficiencyBonus(c.level)),
    hp: { current: c.currentHp, max: c.maxHp, ratio: clamp(c.currentHp / Math.max(1, c.maxHp)) },
    xp: xpProgress(c),
    abilities: ABILITIES.map((ab) => ({
      id: ab,
      name: ABILITY_NAMES[ab],
      score: c.abilities[ab],
      mod: formatModifier(abilityModifier(c.abilities[ab])),
      save: formatModifier(cls ? savingThrowModifier(c, cls, ab) : abilityModifier(c.abilities[ab])),
      saveProficient: cls?.savingThrows.includes(ab) ?? false,
    })),
    skills: skills.map((s) => ({
      id: s.id,
      name: s.name,
      ability: s.ability,
      mod: formatModifier(skillModifier(c, s)),
      proficient: c.skillProficiencies.includes(s.id),
    })),
    spellcasting:
      cls?.spellcastingAbility != null
        ? { dc: spellSaveDc(c, cls), attack: formatModifier(spellAttackBonus(c, cls)) }
        : null,
    slots: c.spellSlots.map((left, i) => ({ level: i + 1, left })),
    spells: c.knownSpells
      .map((id) => spells.find((s) => s.id === id))
      .filter((s): s is Spell => s !== undefined)
      .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name)),
  };
}

/** Si può lanciare adesso? I trucchetti sempre, gli altri se resta uno slot di quel livello o superiore. */
export function canCast(c: Character, spell: Spell): boolean {
  if (spell.level === 0) return true;
  return c.spellSlots.slice(spell.level - 1).some((n) => n > 0);
}

// ---------- Creazione del personaggio ----------

/** Incantesimi che un personaggio di 1° livello di quella classe può scegliere. */
export function spellChoices(cls: CharacterClass, spells: Spell[]): Spell[] {
  const max = highestSpellLevel(cls, 1);
  return spells
    .filter((s) => s.classes.includes(cls.id) && s.level <= max)
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
}

/**
 * Mette i punteggi dal più alto al più basso: prima la caratteristica principale della classe,
 * poi Costituzione (più punti ferita), poi le altre nell'ordine FOR, DES, COS, INT, SAG, CAR.
 */
export function assignScores(values: readonly number[], primary: Ability): AbilityScores {
  const sorted = [...values].sort((a, b) => b - a);
  const order: Ability[] = [primary, ...(primary === "COS" ? [] : (["COS"] as Ability[])), ...ABILITIES.filter((a) => a !== primary && a !== "COS")];
  const scores = {} as AbilityScores;
  order.forEach((a, i) => (scores[a] = sorted[i] ?? 10));
  return scores;
}

/**
 * Aumenti del background suggeriti: +2 sulla caratteristica principale della classe
 * (se il background la prevede, altrimenti sulla prima) e +1 sulla Costituzione se possibile.
 */
export function defaultBonuses(cls: CharacterClass, bg: Background): Partial<Record<Ability, number>> {
  const plus2 = bg.abilities.includes(cls.primaryAbility) ? cls.primaryAbility : bg.abilities[0];
  const rest = bg.abilities.filter((a) => a !== plus2);
  const plus1 = rest.includes("COS") ? "COS" : rest[0]!;
  return { [plus2]: 2, [plus1]: 1 };
}

/** Aggiunge o toglie una scelta, senza superare il massimo consentito. */
export function toggleLimited(list: string[], id: string, max: number): string[] {
  if (list.includes(id)) return list.filter((x) => x !== id);
  return list.length >= max ? list : [...list, id];
}

function clamp(n: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
}

// ---------- Pannelli di gestione ----------

/** Data del server (ISO, oppure "AAAA-MM-GG HH:MM:SS" in UTC come la salva SQLite) in breve, ora italiana. */
export function shortDate(t: string | null | undefined): string {
  if (!t) return "—";
  const d = new Date(t.includes("T") ? t : t.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Si agisce solo su account di livello più basso del proprio (l'admin anche sugli admin), mai su sé stessi. */
export function canActOn(me: { id: number; role: AccountRole }, target: { id: number; role: AccountRole }): boolean {
  if (me.id === target.id) return false;
  return me.role === "admin" || ACCOUNT_ROLES.indexOf(target.role) < ACCOUNT_ROLES.indexOf(me.role);
}

/** Livelli che `me` può assegnare (l'admin tutti, gli altri solo quelli sotto il proprio). */
export function assignableRoles(me: AccountRole): AccountRole[] {
  return ACCOUNT_ROLES.filter((r) => me === "admin" || ACCOUNT_ROLES.indexOf(r) < ACCOUNT_ROLES.indexOf(me));
}

/** Riga di stato di una stanza nei pannelli: giocatori, chiusa, combattimento. */
export function roomStatus(r: ManagedRoom): string {
  return [
    `${r.players} ${r.players === 1 ? "giocatore" : "giocatori"}`,
    r.closedAt ? "🔒 chiusa" : null,
    r.combat ? `⚔️ ${r.combat === "attivo" ? "combattimento in corso" : "combattimento in preparazione"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Comando di chat che il pannello del master manda per un personaggio o un mostro. */
export function panelCommand(action: "pe" | "danni" | "cura", name: string, amount: number): string {
  return `@${name} /${action} ${amount}`;
}

/** Riga del registro dello staff, uguale nella pagina web e nell'app. */
export function logLine(e: AccountLogEntry): string {
  const who = e.targetName ? ` → ${e.targetName}` : "";
  const where = e.roomName ? ` [${e.roomName}]` : "";
  return `${shortDate(e.createdAt)} · ${e.actorName ?? "riga di comando"}${who}${where} · ${e.action}: ${e.detail}`;
}
