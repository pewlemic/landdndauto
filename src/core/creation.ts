// Creazione del personaggio di 1° livello secondo l'SRD 5.2.1 (CC-BY-4.0), capitolo "Character Creation".
// Regole pure, condivise da server, pagina web (tramite /api/regole) e app.
//
// 1. Caratteristiche: point buy con 27 punti, punteggi da 8 a 15 (la schiera standard
//    15, 14, 13, 12, 10, 8 costa esattamente 27, quindi rientra).
// 2. Background: +2 a una e +1 a un'altra delle sue tre caratteristiche, oppure +1 a tutte e tre;
//    nessun punteggio oltre 20. Dà anche 2 competenze in abilità.
// 3. Classe: le sue abilità a scelta, i tiri salvezza, l'armatura che sa indossare,
//    i trucchetti e gli incantesimi preparati al 1° livello.
// 4. Numeri derivati: CA dall'armatura, PF dal dado vita, competenza +2.
import { ARMORS, type Armor, armorClass } from "./equipment.js";
import { POINT_BUY_BUDGET, POINT_BUY_COST, POINT_BUY_MAX, POINT_BUY_MIN, RulesError } from "./rules.js";
import { ABILITIES, ABILITY_NAMES, type Ability, type AbilityScores, type Background, type CharacterClass, type NewCharacter, type Skill, type Spell } from "./types.js";

export interface CreationChoice {
  name: string;
  classId: string;
  backgroundId: string;
  /** Punteggi comprati con il point buy, prima degli aumenti del background. */
  baseScores: AbilityScores;
  /** Aumenti del background: { FOR: 2, COS: 1 } oppure { FOR: 1, DES: 1, COS: 1 }. */
  bonuses: Partial<Record<Ability, number>>;
  armorId: string | null;
  shield: boolean;
  /** Abilità scelte dalla lista della classe (quelle del background si aggiungono da sole). */
  skills: string[];
  /** Abilità con Maestria (solo le classi che la danno al 1° livello, es. Ladro). */
  expertise: string[];
  /** Trucchetti e incantesimi di 1° livello. */
  spells: string[];
}

export interface CreationData {
  classes: CharacterClass[];
  backgrounds: Background[];
  skills: Skill[];
  spells: Spell[];
  armors?: Armor[];
}

/** Costo in punti dei punteggi; null se un punteggio è fuori dal point buy (8-15). */
export function pointBuySpent(scores: AbilityScores): number | null {
  let sum = 0;
  for (const a of ABILITIES) {
    const c = POINT_BUY_COST[scores[a]];
    if (c === undefined) return null;
    sum += c;
  }
  return sum;
}

/** Punti ancora da spendere (negativo se si è sforato). */
export function pointBuyRemaining(scores: AbilityScores): number | null {
  const spent = pointBuySpent(scores);
  return spent === null ? null : POINT_BUY_BUDGET - spent;
}

/** Si può alzare questo punteggio di 1 senza superare 15 o i 27 punti? */
export function canRaise(scores: AbilityScores, a: Ability): boolean {
  if (scores[a] >= POINT_BUY_MAX) return false;
  const left = pointBuyRemaining(scores);
  return left !== null && left >= POINT_BUY_COST[scores[a] + 1]! - POINT_BUY_COST[scores[a]]!;
}

/** Controlla gli aumenti del background; restituisce un messaggio d'errore o null. */
export function backgroundBonusError(bg: Background, bonuses: Partial<Record<Ability, number>>): string | null {
  const entries = Object.entries(bonuses).filter(([, v]) => v !== 0 && v !== undefined) as [Ability, number][];
  for (const [a] of entries) {
    if (!bg.abilities.includes(a)) {
      return `Il background ${bg.name} può aumentare solo ${bg.abilities.map((x) => ABILITY_NAMES[x]).join(", ")}`;
    }
  }
  const values = entries.map(([, v]) => v).sort((x, y) => y - x).join(",");
  if (values !== "2,1" && values !== "1,1,1") {
    return "Aumenti del background: +2 a una caratteristica e +1 a un'altra, oppure +1 a tutte e tre";
  }
  return null;
}

/** Punteggi finali: point buy + aumenti del background. */
export function finalScores(base: AbilityScores, bonuses: Partial<Record<Ability, number>>): AbilityScores {
  return Object.fromEntries(ABILITIES.map((a) => [a, base[a] + (bonuses[a] ?? 0)])) as AbilityScores;
}

/** Armature che la classe può scegliere all'inizio (quelle dei suoi pacchetti iniziali). */
export function startingArmorOptions(cls: CharacterClass, armors: Armor[] = ARMORS): Armor[] {
  return cls.startingArmor.map((id) => armors.find((a) => a.id === id)).filter((a): a is Armor => !!a);
}

/** Quanti trucchetti e incantesimi di 1° livello la classe sceglie davvero (limitati a quelli disponibili). */
export function spellPicks(cls: CharacterClass, spells: Spell[]): { cantrips: number; level1: number; cantripList: Spell[]; level1List: Spell[] } {
  const mine = spells.filter((s) => s.classes.includes(cls.id));
  const cantripList = mine.filter((s) => s.level === 0);
  const level1List = mine.filter((s) => s.level === 1);
  return {
    cantrips: Math.min(cls.cantripsAtLevel1, cantripList.length),
    level1: Math.min(cls.spellsAtLevel1, level1List.length),
    cantripList,
    level1List,
  };
}

/**
 * Valida tutte le scelte e calcola il personaggio di 1° livello.
 * Lancia RulesError con un messaggio in italiano se qualcosa non rispetta le regole.
 */
export function buildLevelOneCharacter(choice: CreationChoice, data: CreationData): Omit<NewCharacter, "playerName"> {
  const cls = data.classes.find((c) => c.id === choice.classId);
  if (!cls) throw new RulesError(`Classe sconosciuta: ${choice.classId}`);
  const bg = data.backgrounds.find((b) => b.id === choice.backgroundId);
  if (!bg) throw new RulesError(`Background sconosciuto: ${choice.backgroundId}`);
  const skillName = (id: string) => data.skills.find((s) => s.id === id)?.name ?? id;

  // 1. Point buy.
  for (const a of ABILITIES) {
    const s = choice.baseScores[a];
    if (!Number.isInteger(s) || s < POINT_BUY_MIN || s > POINT_BUY_MAX) {
      throw new RulesError(`${ABILITY_NAMES[a]}: con il point buy i punteggi vanno da ${POINT_BUY_MIN} a ${POINT_BUY_MAX} (prima del background)`);
    }
  }
  const spent = pointBuySpent(choice.baseScores)!;
  if (spent > POINT_BUY_BUDGET) {
    throw new RulesError(`Hai speso ${spent} punti caratteristica: il massimo è ${POINT_BUY_BUDGET}`);
  }

  // 2. Background.
  const bonusError = backgroundBonusError(bg, choice.bonuses);
  if (bonusError) throw new RulesError(bonusError);
  const abilities = finalScores(choice.baseScores, choice.bonuses);

  // 3a. Abilità: quelle della classe, senza doppioni con il background.
  const picked = [...new Set(choice.skills)];
  for (const s of picked) {
    if (!data.skills.some((k) => k.id === s)) throw new RulesError(`Abilità sconosciuta: ${s}`);
    if (!cls.skillChoices.includes(s)) throw new RulesError(`${cls.name} non può scegliere l'abilità ${skillName(s)}`);
    if (bg.skills.includes(s)) throw new RulesError(`${skillName(s)} te la dà già il background ${bg.name}: scegline un'altra`);
  }
  if (picked.length !== cls.skillCount) {
    throw new RulesError(`${cls.name} sceglie ${cls.skillCount} abilità (ne hai scelte ${picked.length})`);
  }
  const skillProficiencies = [...bg.skills, ...picked];

  // 3b. Maestria.
  const expertise = [...new Set(choice.expertise)];
  for (const s of expertise) {
    if (!skillProficiencies.includes(s)) throw new RulesError(`Maestria solo nelle abilità in cui sei competente (${skillName(s)} non lo è)`);
  }
  if (expertise.length !== cls.expertiseAtLevel1) {
    throw new RulesError(
      cls.expertiseAtLevel1 ? `${cls.name} sceglie la Maestria in ${cls.expertiseAtLevel1} abilità` : `${cls.name} non ha la Maestria al 1° livello`,
    );
  }

  // 3c. Armatura e scudo.
  const armors = data.armors ?? ARMORS;
  let armor: Armor | null = null;
  if (choice.armorId) {
    armor = armors.find((a) => a.id === choice.armorId) ?? null;
    if (!armor) throw new RulesError(`Armatura sconosciuta: ${choice.armorId}`);
    if (!cls.startingArmor.includes(armor.id)) {
      throw new RulesError(`${armor.name} non è nell'equipaggiamento iniziale del ${cls.name}`);
    }
    if (!cls.armorTraining.includes(armor.category)) throw new RulesError(`${cls.name} non sa indossare armature ${armor.category}`);
  }
  if (choice.shield && !cls.armorTraining.includes("scudo")) throw new RulesError(`${cls.name} non è addestrato a usare lo scudo`);

  // 3d. Incantesimi.
  const picks = spellPicks(cls, data.spells);
  const chosen = [...new Set(choice.spells)];
  let cantrips = 0;
  let level1 = 0;
  for (const id of chosen) {
    const sp = data.spells.find((s) => s.id === id);
    if (!sp) throw new RulesError(`Incantesimo sconosciuto: ${id}`);
    if (!sp.classes.includes(cls.id)) throw new RulesError(`${cls.name} non può imparare ${sp.name}`);
    if (sp.level > 1) throw new RulesError(`${sp.name} è di livello troppo alto per ora`);
    if (sp.level === 0) cantrips++;
    else level1++;
  }
  if (cantrips !== picks.cantrips) throw new RulesError(`${cls.name} sceglie ${picks.cantrips} trucchetti (ne hai scelti ${cantrips})`);
  if (level1 !== picks.level1) throw new RulesError(`${cls.name} prepara ${picks.level1} incantesimi di 1° livello (ne hai scelti ${level1})`);

  const name = choice.name.trim();
  if (name === "") throw new RulesError("Il personaggio ha bisogno di un nome");

  return {
    name,
    classId: cls.id,
    abilities,
    armorClass: armorClass(abilities.DES, armor, choice.shield),
    skillProficiencies,
    knownSpells: chosen,
    backgroundId: bg.id,
    armorId: armor?.id ?? null,
    shield: choice.shield,
    expertise,
  };
}
