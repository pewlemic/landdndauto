// Regole di gioco pure (nessun I/O). Ispirate alla 5ª edizione (SRD 5.1, CC-BY-4.0).
import { type Advantage, type D20Result, type Rng, defaultRng, roll, rollD20, doubleDice } from "./dice.js";
import type { Ability, AbilityScores, Character, CharacterClass, Skill, Spell } from "./types.js";

export const MAX_LEVEL = 20;

/** Modificatore di caratteristica: 10-11 → 0, 14 → +2, 8 → -1. */
export function abilityModifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

export function formatModifier(mod: number): string {
  return mod >= 0 ? `+${mod}` : `${mod}`;
}

/** Bonus di competenza: +2 ai livelli 1-4, +3 ai 5-8, ... +6 ai 17-20. */
export function proficiencyBonus(level: number): number {
  assertLevel(level);
  return 2 + Math.floor((level - 1) / 4);
}

/** PE totali necessari per raggiungere ciascun livello (indice = livello). */
export const XP_THRESHOLDS = [
  0, 0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000, 85000, 100000, 120000, 140000,
  165000, 195000, 225000, 265000, 305000, 355000,
] as const;

export function levelForXp(xp: number): number {
  let level = 1;
  for (let l = 2; l <= MAX_LEVEL; l++) if (xp >= XP_THRESHOLDS[l]!) level = l;
  return level;
}

// Slot incantesimo per incantatori completi (livelli 1-20), 9 livelli di incantesimo.
const FULL_CASTER_SLOTS: number[][] = [
  [],
  [2],
  [3],
  [4, 2],
  [4, 3],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 2],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1],
];

export function spellSlotsFor(cls: CharacterClass, level: number): number[] {
  assertLevel(level);
  if (cls.casterType === "completo") return [...FULL_CASTER_SLOTS[level]!];
  if (cls.casterType === "mezzo") {
    // I mezzi incantatori (es. Paladino) usano la tabella al livello dimezzato, da liv. 2.
    if (level < 2) return [];
    return [...FULL_CASTER_SLOTS[Math.ceil(level / 2)]!];
  }
  return [];
}

/** Punti ferita: massimo del dado al 1° livello, poi media arrotondata per eccesso. */
export function maxHitPoints(cls: CharacterClass, level: number, con: number): number {
  assertLevel(level);
  const conMod = abilityModifier(con);
  const average = cls.hitDie / 2 + 1;
  const hp = cls.hitDie + conMod + (level - 1) * (average + conMod);
  return Math.max(level, hp); // almeno 1 PF per livello
}

/** Punteggi della "schiera standard" e del point buy. */
export const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8] as const;

const POINT_BUY_COST: Record<number, number> = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
export const POINT_BUY_BUDGET = 27;

export function pointBuyCost(scores: AbilityScores): number {
  return Object.values(scores).reduce((sum, s) => {
    const c = POINT_BUY_COST[s];
    if (c === undefined) throw new RulesError(`Punteggio ${s} non ammesso nel point buy (8-15)`);
    return sum + c;
  }, 0);
}

/** Tira 4d6 e tiene i 3 più alti, sei volte. */
export function rollAbilityScores(rng: Rng = defaultRng): number[] {
  return Array.from({ length: 6 }, () => roll("4d6kh3", rng).total);
}

export class RulesError extends Error {}

function assertLevel(level: number) {
  if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) {
    throw new RulesError(`Livello non valido: ${level}`);
  }
}

// ---------- Tiri del personaggio ----------

export interface CheckOptions {
  advantage?: Advantage;
  /** Bonus situazionale extra, es. +2 da un incantesimo. */
  bonus?: number;
  /** Classe Difficoltà: se presente il risultato dice se il tiro riesce. */
  dc?: number;
  rng?: Rng;
}

export interface CheckResult extends D20Result {
  label: string;
  success: boolean | null;
}

function check(label: string, mod: number, opts: CheckOptions): CheckResult {
  const r = rollD20(mod + (opts.bonus ?? 0), opts.advantage ?? "normale", opts.rng);
  const success = opts.dc === undefined ? null : r.total >= opts.dc;
  const dcText = opts.dc === undefined ? "" : ` contro CD ${opts.dc}: ${success ? "riuscito" : "fallito"}`;
  return { ...r, label, success, text: `${label} — ${r.text}${dcText}` };
}

export function abilityCheck(c: Character, ability: Ability, opts: CheckOptions = {}): CheckResult {
  return check(`Prova di ${ability}`, abilityModifier(c.abilities[ability]), opts);
}

export function skillModifier(c: Character, skill: Skill): number {
  const base = abilityModifier(c.abilities[skill.ability]);
  return c.skillProficiencies.includes(skill.id) ? base + proficiencyBonus(c.level) : base;
}

export function skillCheck(c: Character, skill: Skill, opts: CheckOptions = {}): CheckResult {
  return check(`${skill.name} (${skill.ability})`, skillModifier(c, skill), opts);
}

export function savingThrowModifier(c: Character, cls: CharacterClass, ability: Ability): number {
  const base = abilityModifier(c.abilities[ability]);
  return cls.savingThrows.includes(ability) ? base + proficiencyBonus(c.level) : base;
}

export function savingThrow(
  c: Character,
  cls: CharacterClass,
  ability: Ability,
  opts: CheckOptions = {},
): CheckResult {
  return check(`Tiro salvezza su ${ability}`, savingThrowModifier(c, cls, ability), opts);
}

export function initiative(c: Character, opts: CheckOptions = {}): CheckResult {
  return check("Iniziativa", abilityModifier(c.abilities.DES), opts);
}

// ---------- Attacchi ----------

export interface Weapon {
  name: string;
  damage: string; // es. "1d8"
  ability: Ability; // FOR per mischia, DES per distanza/accurate
}

export interface AttackResult {
  attack: CheckResult;
  hit: boolean;
  damage: number;
  text: string;
}

export function weaponAttack(
  c: Character,
  weapon: Weapon,
  targetAc: number,
  opts: Omit<CheckOptions, "dc"> = {},
): AttackResult {
  const abilityMod = abilityModifier(c.abilities[weapon.ability]);
  const attack = check(`Attacco con ${weapon.name}`, abilityMod + proficiencyBonus(c.level), opts);
  // Il 20 naturale colpisce sempre, l'1 naturale manca sempre.
  const hit = attack.critical || (!attack.fumble && attack.total >= targetAc);
  if (!hit) return { attack, hit, damage: 0, text: `${attack.text} contro CA ${targetAc}: mancato` };
  const dice = attack.critical ? doubleDice(weapon.damage) : weapon.damage;
  const dmg = roll(withModifier(dice, abilityMod), opts.rng);
  const damage = Math.max(0, dmg.total);
  return {
    attack,
    hit,
    damage,
    text: `${attack.text} contro CA ${targetAc}: colpito! Danni ${dmg.text}`,
  };
}

function withModifier(formula: string, mod: number): string {
  return mod === 0 ? formula : `${formula}${mod > 0 ? "+" : "-"}${Math.abs(mod)}`;
}

// ---------- Incantesimi ----------

export function spellSaveDc(c: Character, cls: CharacterClass): number {
  if (!cls.spellcastingAbility) throw new RulesError(`${cls.name} non lancia incantesimi`);
  return 8 + proficiencyBonus(c.level) + abilityModifier(c.abilities[cls.spellcastingAbility]);
}

export function spellAttackBonus(c: Character, cls: CharacterClass): number {
  if (!cls.spellcastingAbility) throw new RulesError(`${cls.name} non lancia incantesimi`);
  return proficiencyBonus(c.level) + abilityModifier(c.abilities[cls.spellcastingAbility]);
}

export function canLearnSpell(cls: CharacterClass, spell: Spell): boolean {
  return spell.classes.includes(cls.id);
}

/** Livello di incantesimo più alto che il personaggio può lanciare con i suoi slot massimi. */
export function highestSpellLevel(cls: CharacterClass, level: number): number {
  return spellSlotsFor(cls, level).length;
}
