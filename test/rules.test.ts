import { describe, expect, it } from "vitest";
import { fixedRng } from "../src/core/dice.js";
import {
  abilityModifier, levelForXp, maxHitPoints, pointBuyCost, proficiencyBonus,
  RulesError, skillModifier, spellSlotsFor, weaponAttack,
} from "../src/core/rules.js";
import type { Character } from "../src/core/types.js";
import { CLASSES, SKILLS } from "../src/data/seed-data.js";

const cls = (id: string) => CLASSES.find((c) => c.id === id)!;

const hero: Character = {
  id: 1, name: "Test", playerName: "P", classId: "guerriero", level: 5, xp: 6500,
  abilities: { FOR: 16, DES: 14, COS: 14, INT: 10, SAG: 12, CAR: 8 },
  maxHp: 44, currentHp: 44, armorClass: 16, skillProficiencies: ["atletica"],
  knownSpells: [], spellSlots: [], createdAt: "",
};

describe("modificatori e competenza", () => {
  it.each([[1, -5], [8, -1], [9, -1], [10, 0], [11, 0], [14, 2], [15, 2], [20, 5], [30, 10]])(
    "punteggio %i → %i", (score, mod) => expect(abilityModifier(score)).toBe(mod),
  );
  it.each([[1, 2], [4, 2], [5, 3], [9, 4], [13, 5], [17, 6], [20, 6]])(
    "livello %i → +%i", (lvl, pb) => expect(proficiencyBonus(lvl)).toBe(pb),
  );
  it("rifiuta livelli fuori scala", () => {
    expect(() => proficiencyBonus(0)).toThrow(RulesError);
    expect(() => proficiencyBonus(21)).toThrow(RulesError);
  });
  it("aggiunge la competenza solo alle abilità scelte", () => {
    const atletica = SKILLS.find((s) => s.id === "atletica")!;
    const furtivita = SKILLS.find((s) => s.id === "furtivita")!;
    expect(skillModifier(hero, atletica)).toBe(3 + 3);
    expect(skillModifier(hero, furtivita)).toBe(2);
  });
});

describe("livelli", () => {
  it.each([[0, 1], [299, 1], [300, 2], [900, 3], [6500, 5], [355000, 20], [999999, 20]])(
    "%i PE → livello %i", (xp, lvl) => expect(levelForXp(xp)).toBe(lvl),
  );
  it("calcola i PF", () => {
    expect(maxHitPoints(cls("guerriero"), 1, 14)).toBe(12);
    expect(maxHitPoints(cls("guerriero"), 5, 14)).toBe(12 + 4 * 8);
    expect(maxHitPoints(cls("mago"), 1, 8)).toBe(5);
    expect(maxHitPoints(cls("mago"), 3, 3)).toBe(2 + 1 + 1); // minimo 1 PF per livello
  });
  it("assegna gli slot incantesimo per tipo di classe", () => {
    expect(spellSlotsFor(cls("guerriero"), 5)).toEqual([]);
    expect(spellSlotsFor(cls("mago"), 1)).toEqual([2]);
    expect(spellSlotsFor(cls("mago"), 5)).toEqual([4, 3, 2]);
    expect(spellSlotsFor(cls("mago"), 20)).toEqual([4, 3, 3, 3, 3, 2, 2, 1, 1]);
    expect(spellSlotsFor(cls("paladino"), 1)).toEqual([2]); // SRD 5.2: il paladino lancia dal 1° livello
    expect(spellSlotsFor(cls("paladino"), 5)).toEqual([4, 2]);
  });
});

it("calcola il costo del point buy", () => {
  expect(pointBuyCost({ FOR: 15, DES: 15, COS: 15, INT: 8, SAG: 8, CAR: 8 })).toBe(27);
  expect(() => pointBuyCost({ FOR: 16, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 })).toThrow(RulesError);
});

describe("attacchi con arma", () => {
  const spada = { name: "spada lunga", damage: "1d8", ability: "FOR" as const };
  it("colpisce se raggiunge la CA e aggiunge il modificatore ai danni", () => {
    // d20=12 → 12 + 3 FOR + 3 competenza = 18 ≥ 16; danni 1d8=6 + 3
    const r = weaponAttack(hero, spada, 16, { rng: fixedRng([12, 6], 20) });
    expect(r.hit).toBe(true);
    expect(r.attack.total).toBe(18);
  });
  it("il 20 naturale raddoppia i dadi, l'1 manca sempre", () => {
    const crit = weaponAttack(hero, spada, 30, { rng: () => 0.999 });
    expect(crit.hit).toBe(true);
    expect(crit.damage).toBe(8 + 8 + 3);
    const miss = weaponAttack(hero, spada, 1, { rng: () => 0 });
    expect(miss.hit).toBe(false);
    expect(miss.damage).toBe(0);
  });
});
