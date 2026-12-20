import { beforeEach, describe, expect, it } from "vitest";
import { seededRng } from "../src/core/dice.js";
import { RulesError } from "../src/core/rules.js";
import { openDatabase, seedRules, type Db } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { runCommand } from "../src/game/commands.js";
import { GameService } from "../src/game/service.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";

let db: Db;
let repo: Repository;
let game: GameService;
const byName = (n: string) => repo.findCharacterByName(n)!;

beforeEach(() => {
  db = openDatabase(":memory:");
  seedRules(db);
  repo = new Repository(db);
  game = new GameService(repo, seededRng(123));
  for (const c of SAMPLE_CHARACTERS) game.createCharacter(c);
});

describe("database", () => {
  it("applica le migrazioni e carica i dati di regole", () => {
    expect((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(6);
    expect(repo.listSkills()).toHaveLength(18);
    expect(repo.listClasses().map((c) => c.id)).toContain("paladino");
    expect(repo.listSpells({ classId: "mago", maxLevel: 1 }).map((s) => s.id)).toEqual(
      expect.arrayContaining(["dardo-incantato", "luce"]),
    );
    expect(repo.listSpells({ classId: "mago" }).some((s) => s.id === "cura-ferite")).toBe(false);
  });

  it("il seed è idempotente", () => {
    seedRules(db);
    expect(repo.listSpells()).toHaveLength(24);
  });

  it("salva e rilegge il personaggio con tutte le liste", () => {
    const e = byName("Elandor");
    expect(e).toMatchObject({ classId: "mago", level: 1, maxHp: 8, currentHp: 8, spellSlots: [2] }); // d6 + COS 14 (+2)
    expect(e.knownSpells).toContain("dardo-incantato");
    expect(repo.getSpell("Dardo Incantato").id).toBe("dardo-incantato");
    expect(repo.getSkill("Rapidità di Mano").id).toBe("rapidita-di-mano");
  });

  it("cancella a cascata abilità e incantesimi del personaggio", () => {
    const id = byName("Elandor").id;
    repo.deleteCharacter(id);
    expect((db.prepare("SELECT count(*) n FROM character_spells WHERE character_id = ?").get(id) as { n: number }).n).toBe(0);
  });
});

describe("creazione personaggio", () => {
  const base = {
    name: "Nuovo", playerName: "X", classId: "mago", armorClass: 12,
    abilities: { FOR: 10, DES: 10, COS: 10, INT: 10, SAG: 10, CAR: 10 },
    skillProficiencies: [] as string[], knownSpells: [] as string[],
  };
  it("rifiuta abilità non della classe", () => {
    expect(() => game.createCharacter({ ...base, skillProficiencies: ["furtivita"] })).toThrow(RulesError);
  });
  it("rifiuta incantesimi di altre classi o troppo alti", () => {
    expect(() => game.createCharacter({ ...base, knownSpells: ["cura-ferite"] })).toThrow(RulesError);
    expect(() => game.createCharacter({ ...base, knownSpells: ["palla-di-fuoco"] })).toThrow(RulesError);
    expect(game.createCharacter({ ...base, level: 5, knownSpells: ["palla-di-fuoco"] }).xp).toBe(6500);
  });
  it("rifiuta nomi duplicati", () => {
    expect(() => game.createCharacter({ ...base, name: "elandor" })).toThrow(RulesError);
  });
});

describe("automazioni", () => {
  it("sale di livello da solo con i PE, aggiornando PF e slot", () => {
    const id = byName("Elandor").id;
    const { character, levelsGained } = game.awardXp(id, 2700);
    expect(levelsGained).toEqual([2, 3, 4]);
    expect(character.level).toBe(4);
    expect(character.maxHp).toBe(8 + 3 * (4 + 2)); // valore fisso del d6 (4) + COS
    expect(character.currentHp).toBe(character.maxHp);
    expect(character.spellSlots).toEqual([4, 3]);
    expect(repo.recentLog(10, id).filter((l) => l.kind === "livello")).toHaveLength(3);
  });

  it("consuma gli slot e si ferma quando finiscono", () => {
    const id = byName("Elandor").id;
    game.castSpell(id, "dardo-incantato");
    game.castSpell(id, "dardo-incantato");
    expect(repo.getCharacter(id).spellSlots).toEqual([0]);
    expect(() => game.castSpell(id, "dardo-incantato")).toThrow(/slot/);
    game.castSpell(id, "dardo-di-fuoco", { armorClass: 5 }); // i trucchetti sono gratis
    game.longRest(id);
    expect(repo.getCharacter(id).spellSlots).toEqual([2]);
  });

  it("non lancia incantesimi sconosciuti", () => {
    expect(() => game.castSpell(byName("Elandor").id, "cura-ferite")).toThrow(RulesError);
  });

  it("applica cure e danni al bersaglio senza superare i limiti", () => {
    const b = byName("Brunilde");
    game.applyDamage(b.id, 100);
    expect(repo.getCharacter(b.id).currentHp).toBe(0);
    const out = game.castSpell(byName("Sorella Mirta").id, "cura-ferite", { characterId: b.id });
    expect(out.amount).toBeGreaterThanOrEqual(4); // 1d8 + 3 SAG
    expect(repo.getCharacter(b.id).currentHp).toBe(Math.min(b.maxHp, out.amount));
  });

  it("usa CA e tiro salvezza del personaggio bersaglio", () => {
    const vex = byName("Vex");
    const out = game.castSpell(byName("Sorella Mirta").id, "fiamma-sacra", { characterId: vex.id });
    expect(out.text).toContain("Vex");
    expect(out.targetSaved).not.toBeNull();
    expect(repo.getCharacter(vex.id).currentHp).toBe(vex.maxHp - out.amount);
  });
});

describe("comandi in chat", () => {
  const cmd = (who: string, text: string) => runCommand(game, byName(who).id, text);

  it("esegue i comandi principali", () => {
    expect(cmd("Brunilde", "/tira 2d6+3")).toMatch(/^2d6\+3: \[\d, \d\] \+ 3 = \d+$/);
    expect(cmd("Vex", "/prova furtività vantaggio cd 10")).toMatch(/Furtività \(DES\).*vantaggio.*CD 10/);
    expect(cmd("Vex", "/prova DES")).toMatch(/Prova di DES/);
    expect(cmd("Brunilde", "/ts cos")).toMatch(/Tiro salvezza su COS/);
    expect(cmd("Brunilde", "/iniziativa")).toMatch(/Iniziativa/);
    expect(cmd("Sorella Mirta", "/lancia cura ferite @Brunilde")).toMatch(/su Brunilde.*→ Brunilde \d+\/12 PF/);
    expect(cmd("Elandor", "/pe 300")).toMatch(/Sale al livello 2/);
    expect(cmd("Elandor", "/scheda")).toMatch(/Mago liv\. 2/);
  });

  it("risponde con un avviso, non con un errore, agli input sbagliati", () => {
    expect(cmd("Brunilde", "/tira 2d")).toMatch(/^⚠️/);
    expect(cmd("Brunilde", "/prova volare")).toMatch(/^⚠️ Abilità sconosciuta/);
    expect(cmd("Brunilde", "/lancia palla di fuoco")).toMatch(/^⚠️/);
    expect(cmd("Brunilde", "/danni tanti")).toMatch(/^⚠️/);
    expect(cmd("Brunilde", "/boh")).toMatch(/Comando sconosciuto/);
    expect(cmd("Brunilde", "ciao a tutti")).toBe("");
  });
});
