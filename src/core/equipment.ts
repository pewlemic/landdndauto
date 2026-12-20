// Armature e Classe Armatura secondo l'SRD 5.2.1 (CC-BY-4.0), capitolo "Equipment".
import { abilityModifier } from "./rules.js";
import type { ArmorTraining } from "./types.js";

export interface Armor {
  id: string;
  name: string;
  category: Exclude<ArmorTraining, "scudo">;
  /** CA base dell'armatura. */
  base: number;
  /** Massimo bonus di Destrezza: null = nessun limite (leggere), 2 (medie), 0 (pesanti). */
  dexCap: number | null;
  /** Forza minima: sotto, la velocità cala di 3 m. */
  strength: number;
  stealthDisadvantage: boolean;
}

export const ARMORS: Armor[] = [
  { id: "imbottita", name: "Armatura imbottita", category: "leggera", base: 11, dexCap: null, strength: 0, stealthDisadvantage: true },
  { id: "cuoio", name: "Armatura di cuoio", category: "leggera", base: 11, dexCap: null, strength: 0, stealthDisadvantage: false },
  { id: "cuoio-borchiato", name: "Armatura di cuoio borchiato", category: "leggera", base: 12, dexCap: null, strength: 0, stealthDisadvantage: false },
  { id: "pelle", name: "Armatura di pelle", category: "media", base: 12, dexCap: 2, strength: 0, stealthDisadvantage: false },
  { id: "giaco-di-maglia", name: "Giaco di maglia", category: "media", base: 13, dexCap: 2, strength: 0, stealthDisadvantage: false },
  { id: "corazza-a-scaglie", name: "Corazza a scaglie", category: "media", base: 14, dexCap: 2, strength: 0, stealthDisadvantage: true },
  { id: "corazza-di-piastre", name: "Corazza di piastre", category: "media", base: 14, dexCap: 2, strength: 0, stealthDisadvantage: false },
  { id: "mezza-armatura", name: "Mezza armatura", category: "media", base: 15, dexCap: 2, strength: 0, stealthDisadvantage: true },
  { id: "corazza-ad-anelli", name: "Corazza ad anelli", category: "pesante", base: 14, dexCap: 0, strength: 0, stealthDisadvantage: true },
  { id: "cotta-di-maglia", name: "Cotta di maglia", category: "pesante", base: 16, dexCap: 0, strength: 13, stealthDisadvantage: true },
  { id: "corazza-a-strisce", name: "Corazza a strisce", category: "pesante", base: 17, dexCap: 0, strength: 15, stealthDisadvantage: true },
  { id: "armatura-a-piastre", name: "Armatura a piastre", category: "pesante", base: 18, dexCap: 0, strength: 15, stealthDisadvantage: true },
];

/** Uno scudo dà +2 alla CA (solo a chi è addestrato a usarlo). */
export const SHIELD_BONUS = 2;

export function findArmor(id: string | null | undefined): Armor | null {
  if (!id) return null;
  return ARMORS.find((a) => a.id === id) ?? null;
}

/**
 * Classe Armatura: senza armatura 10 + DES; con armatura base + DES (fino al limite
 * della categoria); +2 con lo scudo.
 */
export function armorClass(dexScore: number, armor: Armor | null, shield: boolean): number {
  const dex = abilityModifier(dexScore);
  let ac: number;
  if (!armor) ac = 10 + dex;
  else if (armor.dexCap === null) ac = armor.base + dex;
  else if (armor.dexCap === 0) ac = armor.base; // armature pesanti: la Destrezza non conta, nemmeno se negativa
  else ac = armor.base + Math.min(dex, armor.dexCap);
  return ac + (shield ? SHIELD_BONUS : 0);
}

/** Descrizione breve della formula, es. "11 + DES" o "16". */
export function armorFormula(armor: Armor): string {
  if (armor.dexCap === null) return `${armor.base} + DES`;
  if (armor.dexCap === 0) return `${armor.base}`;
  return `${armor.base} + DES (max ${armor.dexCap})`;
}
