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
  /** Armature che la classe sa indossare (SRD 5.2: "Armor Training"). */
  armorTraining: ArmorTraining[];
  /** Armature dei pacchetti di equipaggiamento iniziale della classe (id di ARMORS). */
  startingArmor: string[];
  /** Trucchetti conosciuti al 1° livello. */
  cantripsAtLevel1: number;
  /** Incantesimi di 1° livello preparati al 1° livello. */
  spellsAtLevel1: number;
  /** Abilità con Maestria al 1° livello (Ladro: 2). */
  expertiseAtLevel1: number;
}

export type ArmorTraining = "leggera" | "media" | "pesante" | "scudo";

/** Background dell'SRD 5.2: dà gli aumenti di caratteristica e 2 abilità. */
export interface Background {
  id: string;
  name: string;
  /** Le tre caratteristiche che il background può aumentare (+2/+1 oppure +1/+1/+1). */
  abilities: [Ability, Ability, Ability];
  /** Le due competenze in abilità che il background dà. */
  skills: [string, string];
  feat: string;
  tool: string;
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
  /** Background scelto alla creazione (null per i personaggi creati a mano dal master). */
  backgroundId?: string | null;
  /** Armatura indossata (id di ARMORS) e scudo: servono a calcolare la CA. */
  armorId?: string | null;
  shield?: boolean;
  /** Abilità con Maestria: raddoppiano il bonus di competenza. */
  expertise?: string[];
}

export type NewCharacter = Omit<
  Character,
  "id" | "createdAt" | "maxHp" | "currentHp" | "spellSlots" | "level" | "xp"
> &
  Partial<Pick<Character, "level" | "xp">>;
