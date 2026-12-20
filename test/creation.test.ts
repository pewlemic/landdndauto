// Creazione del personaggio secondo l'SRD 5.2.1: point buy, background, abilità, armatura, incantesimi.
import { describe, expect, it } from "vitest";
import { type CreationChoice, buildLevelOneCharacter, canRaise, pointBuyRemaining, pointBuySpent } from "../src/core/creation.js";
import { ARMORS, armorClass, findArmor } from "../src/core/equipment.js";
import { RulesError, passivePerception, skillModifier } from "../src/core/rules.js";
import type { Character } from "../src/core/types.js";
import { BACKGROUNDS, CLASSES, SKILLS, SPELLS } from "../src/data/seed-data.js";

const data = { classes: CLASSES, backgrounds: BACKGROUNDS, skills: SKILLS, spells: SPELLS };

const fighter = (over: Partial<CreationChoice> = {}): CreationChoice => ({
  name: "Ada", classId: "guerriero", backgroundId: "soldato",
  baseScores: { FOR: 15, DES: 14, COS: 13, INT: 12, SAG: 10, CAR: 8 }, // schiera standard = 27 punti
  bonuses: { FOR: 2, COS: 1 },
  armorId: "cotta-di-maglia", shield: false,
  skills: ["percezione", "storia"], expertise: [], spells: [],
  ...over,
});
const build = (c: CreationChoice) => buildLevelOneCharacter(c, data);

describe("point buy (27 punti, punteggi 8-15)", () => {
  it("la schiera standard costa esattamente 27 punti", () => {
    expect(pointBuySpent({ FOR: 15, DES: 14, COS: 13, INT: 12, SAG: 10, CAR: 8 })).toBe(27);
    expect(pointBuyRemaining({ FOR: 8, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 })).toBe(27);
    expect(pointBuySpent({ FOR: 16, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 })).toBeNull();
  });
  it("non lascia alzare oltre 15 o oltre i punti rimasti", () => {
    expect(canRaise({ FOR: 15, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 }, "FOR")).toBe(false);
    // 9+9+7 = 25 spesi, restano 2: da 14 a 15 costa 2 → sì; da 8 a 9 costa 1 → sì.
    const s = { FOR: 15, DES: 15, COS: 14, INT: 8, SAG: 8, CAR: 8 };
    expect(canRaise(s, "COS")).toBe(true);
    expect(canRaise({ ...s, INT: 10 }, "COS")).toBe(false); // spesi 27
  });
  it("rifiuta più di 27 punti e punteggi fuori da 8-15", () => {
    expect(() => build(fighter({ baseScores: { FOR: 15, DES: 15, COS: 15, INT: 8, SAG: 10, CAR: 8 } }))).toThrow(/29 punti/);
    expect(() => build(fighter({ baseScores: { FOR: 16, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 } }))).toThrow(/da 8 a 15/);
    expect(() => build(fighter({ baseScores: { FOR: 15, DES: 14, COS: 13, INT: 12, SAG: 10, CAR: 7 } }))).toThrow(RulesError);
  });
  it("si possono spendere meno di 27 punti", () => {
    expect(build(fighter({ baseScores: { FOR: 8, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 } })).abilities.FOR).toBe(10);
  });
});

describe("background", () => {
  it("+2/+1 oppure +1/+1/+1 sulle sue tre caratteristiche", () => {
    expect(build(fighter()).abilities).toMatchObject({ FOR: 17, COS: 14 });
    expect(build(fighter({ bonuses: { FOR: 1, DES: 1, COS: 1 } })).abilities).toMatchObject({ FOR: 16, DES: 15, COS: 14 });
    expect(() => build(fighter({ bonuses: { FOR: 2, INT: 1 } }))).toThrow(/Soldato può aumentare solo/);
    expect(() => build(fighter({ bonuses: { FOR: 2, DES: 2 } }))).toThrow(/\+2 a una/);
    expect(() => build(fighter({ bonuses: {} }))).toThrow(/\+2 a una/);
    expect(() => build(fighter({ bonuses: { FOR: 2 } }))).toThrow(/\+2 a una/);
  });
  it("dà le sue 2 abilità, che non si possono riscegliere dalla classe", () => {
    expect(build(fighter()).skillProficiencies).toEqual(["atletica", "intimidire", "percezione", "storia"]);
    expect(() => build(fighter({ skills: ["atletica", "storia"] }))).toThrow(/te la dà già il background/);
  });
});

describe("abilità della classe", () => {
  it("si sceglie esattamente il numero della classe, dalla sua lista", () => {
    expect(() => build(fighter({ skills: ["percezione"] }))).toThrow(/sceglie 2 abilità/);
    expect(() => build(fighter({ skills: ["percezione", "arcano"] }))).toThrow(/non può scegliere/);
    expect(build(fighter({ skills: ["persuasione", "storia"] })).skillProficiencies).toContain("persuasione"); // nuova in 5.2
  });
  it("il Ladro sceglie la Maestria in 2 abilità in cui è competente", () => {
    const rogue = (expertise: string[]) =>
      fighter({ classId: "ladro", backgroundId: "criminale", bonuses: { DES: 2, COS: 1 }, armorId: "cuoio",
        skills: ["acrobazia", "inganno", "percezione", "indagare"], expertise });
    expect(build(rogue(["furtivita", "percezione"])).expertise).toEqual(["furtivita", "percezione"]);
    expect(() => build(rogue(["furtivita"]))).toThrow(/Maestria in 2/);
    expect(() => build(rogue(["furtivita", "atletica"]))).toThrow(/solo nelle abilità in cui sei competente/);
    expect(() => build(fighter({ expertise: ["percezione"] }))).toThrow(/non ha la Maestria/);
  });
});

describe("Classe Armatura", () => {
  it("formule dell'SRD: senza armatura, leggera, media (max +2), pesante, scudo", () => {
    expect(armorClass(14, null, false)).toBe(12);
    expect(armorClass(18, findArmor("cuoio"), false)).toBe(15);
    expect(armorClass(18, findArmor("giaco-di-maglia"), true)).toBe(13 + 2 + 2);
    expect(armorClass(8, findArmor("cotta-di-maglia"), false)).toBe(16); // la DES bassa non toglie nulla
    expect(armorClass(18, findArmor("armatura-a-piastre"), true)).toBe(20);
    expect(ARMORS).toHaveLength(12);
  });
  it("la calcola il server dall'armatura scelta", () => {
    expect(build(fighter()).armorClass).toBe(16);
    expect(build(fighter({ shield: true })).armorClass).toBe(18);
    expect(build(fighter({ armorId: null })).armorClass).toBe(12); // 10 + DES 14
  });
  it("solo armature dell'equipaggiamento iniziale e solo chi è addestrato usa lo scudo", () => {
    expect(() => build(fighter({ armorId: "armatura-a-piastre" }))).toThrow(/equipaggiamento iniziale/);
    const wizard = fighter({ classId: "mago", backgroundId: "sapiente", bonuses: { INT: 2, COS: 1 }, armorId: null,
      skills: ["indagare", "natura"], spells: ["dardo-di-fuoco", "luce", "raggio-di-gelo", "dardo-incantato", "scudo", "sonno", "armatura-magica"] });
    expect(build(wizard).armorClass).toBe(12);
    expect(() => build({ ...wizard, shield: true })).toThrow(/non è addestrato a usare lo scudo/);
    expect(() => build({ ...wizard, armorId: "cuoio" })).toThrow(/equipaggiamento iniziale/);
  });
});

describe("incantesimi al 1° livello", () => {
  const cleric = (spells: string[]) =>
    fighter({ classId: "chierico", backgroundId: "accolito", bonuses: { SAG: 2, CAR: 1 }, armorId: "giaco-di-maglia", shield: true,
      skills: ["medicina", "storia"], spells });
  it("3 trucchetti e 4 incantesimi per il Chierico", () => {
    const ok = ["fiamma-sacra", "luce", "guida", "cura-ferite", "parola-guaritrice", "benedizione", "intralciare"];
    expect(build(cleric(ok)).knownSpells).toHaveLength(7);
    expect(() => build(cleric(ok.slice(1)))).toThrow(/3 trucchetti/);
    expect(() => build(cleric(ok.slice(0, 6)))).toThrow(/4 incantesimi di 1° livello/);
    expect(() => build(cleric([...ok.slice(0, 6), "dardo-incantato"]))).toThrow(/non può imparare/);
  });
  it("il Paladino prepara 2 incantesimi già al 1° livello, senza trucchetti", () => {
    const pal = fighter({ classId: "paladino", backgroundId: "soldato", armorId: "cotta-di-maglia", shield: true,
      skills: ["religione", "medicina"], spells: ["benedizione", "cura-ferite"] });
    expect(build(pal).knownSpells).toEqual(["benedizione", "cura-ferite"]);
    expect(() => build({ ...pal, spells: ["benedizione"] })).toThrow(/prepara 2/);
  });
});

describe("numeri derivati", () => {
  const c = {
    id: 1, name: "Vex", playerName: "x", classId: "ladro", level: 1, xp: 0,
    abilities: { FOR: 8, DES: 17, COS: 13, INT: 13, SAG: 12, CAR: 12 },
    maxHp: 9, currentHp: 9, armorClass: 14, skillProficiencies: ["furtivita", "percezione", "inganno"],
    expertise: ["furtivita", "percezione"], knownSpells: [], spellSlots: [], createdAt: "",
  } satisfies Character;
  const skill = (id: string) => SKILLS.find((s) => s.id === id)!;
  it("la Maestria raddoppia la competenza", () => {
    expect(skillModifier(c, skill("furtivita"))).toBe(3 + 4);
    expect(skillModifier(c, skill("inganno"))).toBe(1 + 2);
    expect(skillModifier(c, skill("atletica"))).toBe(-1);
  });
  it("Percezione passiva = 10 + Saggezza (Percezione)", () => {
    expect(passivePerception(c, skill("percezione"))).toBe(10 + 1 + 4);
  });
});
