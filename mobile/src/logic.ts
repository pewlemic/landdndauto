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
import { ABILITIES, ABILITY_NAMES, type Ability, type AbilityScores, type Character, type CharacterClass, type Skill, type Spell } from "../../src/core/types.js";
import type { Member, Role, RoomEvent } from "../../src/shared/chat-types.js";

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

/** Aggiunge o toglie una scelta, senza superare il massimo consentito. */
export function toggleLimited(list: string[], id: string, max: number): string[] {
  if (list.includes(id)) return list.filter((x) => x !== id);
  return list.length >= max ? list : [...list, id];
}

function clamp(n: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
}
