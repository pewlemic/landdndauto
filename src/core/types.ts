// Tipi di dominio condivisi. Niente dipendenze da database o rete:
// questo modulo potrà essere riusato così com'è nell'app mobile.

export const ABILITIES = ["FOR", "DES", "COS", "INT", "SAG", "CAR"] as const;
export type Ability = (typeof ABILITIES)[number];

export const ABILITY_NAMES: Record<Ability, string> = {
  FOR: "Forza",
  DES: "Destrezza",
  COS: "Costituzione",
  INT: "Intelligenza",
  SAG: "Saggezza",
  CAR: "Carisma",
};

export type AbilityScores = Record<Ability, number>;

export interface Skill {
  id: string; // es. "furtivita"
  name: string; // es. "Furtività"
  ability: Ability;
}

export type CasterType = "nessuno" | "completo" | "mezzo";

export interface CharacterClass {
  id: string;
  name: string;
  hitDie: number; // 6, 8, 10, 12
  primaryAbility: Ability;
  savingThrows: Ability[];
  skillChoices: string[]; // id delle abilità tra cui scegliere
  skillCount: number; // quante se ne scelgono
  casterType: CasterType;
  spellcastingAbility: Ability | null;
}

export type SpellSchool =
  | "abiurazione"
  | "ammaliamento"
  | "divinazione"
  | "evocazione"
  | "illusione"
  | "invocazione"
  | "necromanzia"
  | "trasmutazione";

export interface Spell {
  id: string;
  name: string;
  level: number; // 0 = trucchetto
  school: SpellSchool;
  castingTime: string;
  range: string;
  duration: string;
  description: string;
  /** Formula dei danni o cure, es. "8d6" (facoltativa). */
  effectDice: string | null;
  effectType: "danno" | "cura" | "nessuno";
  /** Se presente, il bersaglio tira un TS su questa caratteristica. */
  saveAbility: Ability | null;
  /** Se true, chi lancia fa un tiro per colpire con incantesimo. */
  attackRoll: boolean;
  classes: string[]; // id delle classi che possono impararlo
  /** Se true l'incantesimo richiede concentrazione: ne puoi mantenere uno solo alla volta. */
  concentration?: boolean;
  /** Effetto lasciato sul bersaglio finché dura (es. "paralizzato"); di default il nome dell'incantesimo. */
  condition?: string | null;
}

export interface Character {
  id: number;
  name: string;
  playerName: string;
  classId: string;
  level: number;
  xp: number;
  abilities: AbilityScores;
  maxHp: number;
  currentHp: number;
  armorClass: number;
  skillProficiencies: string[];
  knownSpells: string[];
  /** Slot rimasti per livello di incantesimo: indice 0 = 1° livello. */
  spellSlots: number[];
  createdAt: string;
}

export type NewCharacter = Omit<
  Character,
  "id" | "createdAt" | "maxHp" | "currentHp" | "spellSlots" | "level" | "xp"
> &
  Partial<Pick<Character, "level" | "xp">>;
