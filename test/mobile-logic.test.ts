// Test della logica pura dell'app mobile (mobile/src/logic.ts), che usa le regole condivise.
import { describe, expect, it } from "vitest";
import {
  assignableRoles,
  assignScores,
  canActOn,
  logLine,
  panelCommand,
  roomStatus,
  shortDate,
  buildOutgoing,
  canCast,
  castCommand,
  combatRows,
  defaultServerUrl,
  effectLabel,
  effectsOutsideCombat,
  isMyTurn,
  mergeEvents,
  normalizeServerUrl,
  quickActionsFor,
  sheetView,
  spellChoices,
  timeLeft,
  toggleLimited,
  turnName,
  webSocketUrl,
  xpProgress,
  defaultBonuses,
} from "../mobile/src/logic.js";
import type { Character } from "../src/core/types.js";
import { BACKGROUNDS, CLASSES, SKILLS, SPELLS } from "../src/data/seed-data.js";
import type { ActiveEffect, CombatState, RoomEvent } from "../src/shared/chat-types.js";

const mago = CLASSES.find((c) => c.id === "mago")!;
const guerriero = CLASSES.find((c) => c.id === "guerriero")!;

const elandor: Character = {
  id: 2,
  name: "Elandor",
  playerName: "Giocatore 2",
  classId: "mago",
  level: 1,
  xp: 150,
  abilities: { FOR: 8, DES: 14, COS: 13, INT: 16, SAG: 12, CAR: 10 },
  maxHp: 7,
  currentHp: 3,
  armorClass: 12,
  skillProficiencies: ["arcano", "storia"],
  knownSpells: ["dardo-di-fuoco", "dardo-incantato", "scudo"],
  spellSlots: [0],
  createdAt: "",
};

function ev(id: number, extra: Partial<RoomEvent> = {}): RoomEvent {
  return {
    id,
    roomId: 1,
    userId: 1,
    userName: "Master",
    characterId: null,
    characterName: null,
    kind: "messaggio",
    input: null,
    text: `evento ${id}`,
    visibleTo: null,
    clientId: null,
    createdAt: "",
    ...extra,
  };
}

describe("indirizzo del server", () => {
  it("usa l'IP del PC che serve l'app con Expo Go, porta 3000", () => {
    expect(defaultServerUrl("192.168.1.20:8081")).toBe("http://192.168.1.20:3000");
    expect(defaultServerUrl("192.168.1.20:8081/--/")).toBe("http://192.168.1.20:3000");
    expect(defaultServerUrl(undefined)).toBe("http://localhost:3000");
  });
  it("completa e pulisce l'indirizzo scritto a mano", () => {
    expect(normalizeServerUrl(" 192.168.1.20:3000/ ")).toBe("http://192.168.1.20:3000");
    expect(normalizeServerUrl("https://land.example.it")).toBe("https://land.example.it");
    expect(webSocketUrl("http://10.0.0.2:3000", "a b")).toBe("ws://10.0.0.2:3000/ws?token=a%20b");
    expect(webSocketUrl("https://land.example.it", "t")).toBe("wss://land.example.it/ws?token=t");
  });
});

describe("eventi della chat", () => {
  it("unisce senza doppioni e in ordine di id", () => {
    const merged = mergeEvents([ev(1), ev(3)], [ev(2), ev(3, { text: "nuovo" })]);
    expect(merged.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(merged[2]!.text).toBe("nuovo");
  });
});

describe("comandi", () => {
  it("il master manda i comandi al personaggio bersaglio, la narrazione resta narrazione", () => {
    expect(buildOutgoing("/danni 7", "master", "Brunilde")).toBe("@Brunilde /danni 7");
    expect(buildOutgoing("Il drago ruggisce", "master", "Brunilde")).toBe("Il drago ruggisce");
    expect(buildOutgoing("/segreto 1d20", "master", "Brunilde")).toBe("/segreto 1d20");
    expect(buildOutgoing("/prova FOR", "giocatore", "Brunilde")).toBe("/prova FOR");
  });
  it("lancio di un incantesimo con bersaglio", () => {
    const cura = SPELLS.find((s) => s.id === "cura-ferite")!;
    expect(castCommand(cura, "Brunilde")).toBe("/lancia cura-ferite @Brunilde");
    expect(castCommand(cura)).toBe("/lancia cura-ferite");
  });
  it("PE e riposo solo per il master", () => {
    expect(quickActionsFor("giocatore").some((a) => a.command === "/pe")).toBe(false);
    expect(quickActionsFor("master").some((a) => a.command === "/pe")).toBe(true);
  });
});

describe("scheda del personaggio", () => {
  it("calcola modificatori, tiri salvezza, abilità e incantesimi con le regole condivise", () => {
    const v = sheetView(elandor, mago, SKILLS, SPELLS);
    expect(v.proficiency).toBe("+2");
    const int = v.abilities.find((a) => a.id === "INT")!;
    expect(int).toMatchObject({ score: 16, mod: "+3", save: "+5", saveProficient: true });
    expect(v.abilities.find((a) => a.id === "FOR")!.save).toBe("-1");
    expect(v.skills.find((s) => s.id === "arcano")).toMatchObject({ mod: "+5", proficient: true });
    expect(v.skills.find((s) => s.id === "furtivita")).toMatchObject({ mod: "+2", proficient: false });
    expect(v.spellcasting).toEqual({ dc: 13, attack: "+5" });
    expect(v.spells.map((s) => s.id)).toEqual(["dardo-di-fuoco", "dardo-incantato", "scudo"]);
    expect(v.hp.ratio).toBeCloseTo(3 / 7);
  });
  it("il guerriero non ha incantesimi", () => {
    expect(sheetView({ ...elandor, classId: "guerriero", knownSpells: [] }, guerriero, SKILLS, SPELLS).spellcasting).toBeNull();
  });
  it("barra dei PE verso il livello successivo", () => {
    expect(xpProgress(elandor)).toEqual({ current: 150, next: 300, ratio: 0.5 });
    expect(xpProgress({ ...elandor, level: 20, xp: 400000 }).next).toBeNull();
  });
  it("senza slot si lanciano solo i trucchetti", () => {
    const trucchetto = SPELLS.find((s) => s.id === "dardo-di-fuoco")!;
    const dardo = SPELLS.find((s) => s.id === "dardo-incantato")!;
    expect(canCast(elandor, trucchetto)).toBe(true);
    expect(canCast(elandor, dardo)).toBe(false);
    expect(canCast({ ...elandor, spellSlots: [1] }, dardo)).toBe(true);
  });
});

describe("creazione del personaggio", () => {
  it("mette i punteggi più alti su caratteristica principale e Costituzione", () => {
    expect(assignScores([15, 14, 13, 12, 10, 8], "INT")).toEqual({ INT: 15, COS: 14, FOR: 13, DES: 12, SAG: 10, CAR: 8 });
    expect(assignScores([8, 10, 12, 13, 14, 15], "COS")).toEqual({ COS: 15, FOR: 14, DES: 13, INT: 12, SAG: 10, CAR: 8 });
  });
  it("propone solo incantesimi della classe e del livello giusto", () => {
    const ids = spellChoices(mago, SPELLS).map((s) => s.id);
    expect(ids).toContain("dardo-incantato");
    expect(ids).not.toContain("palla-di-fuoco");
    expect(ids).not.toContain("cura-ferite");
  });
  it("suggerisce +2 sulla caratteristica principale e +1 sulla Costituzione, se il background li prevede", () => {
    const bg = (id: string) => BACKGROUNDS.find((b) => b.id === id)!;
    expect(defaultBonuses(mago, bg("sapiente"))).toEqual({ INT: 2, COS: 1 });
    expect(defaultBonuses(mago, bg("soldato"))).toEqual({ FOR: 2, COS: 1 }); // INT non c'è: va sulla prima
    expect(defaultBonuses(mago, bg("accolito"))).toEqual({ INT: 2, SAG: 1 });
  });
  it("non supera il numero massimo di scelte", () => {
    expect(toggleLimited(["a", "b"], "c", 2)).toEqual(["a", "b"]);
    expect(toggleLimited(["a", "b"], "a", 2)).toEqual(["b"]);
  });
});

describe("combattimento nell'app", () => {
  const combat: CombatState = {
    id: 1,
    status: "attivo",
    round: 2,
    turnOf: 11,
    turnUserId: 5,
    timer: { seconds: 120, autoSkip: false, deadline: "2026-01-01T00:02:00.000Z" },
    order: [
      { id: 10, name: "Goblin", characterId: null, initiative: 17, bonus: 2, hp: null, maxHp: null, armorClass: null, health: "ferito", deathSaves: { successes: 0, failures: 0 }, out: null },
      { id: 11, name: "Vex", characterId: 4, initiative: 12, bonus: 3, hp: null, maxHp: null, armorClass: null, health: null, deathSaves: { successes: 1, failures: 2 }, out: null },
    ],
  };
  const effects: ActiveEffect[] = [
    { id: 1, name: "Avvelenato", characterId: 4, combatantId: null, targetName: "Vex", concentration: false, casterCharacterId: null, casterName: "Master", roundsLeft: 2, rules: "Svantaggio" },
    { id: 2, name: "Benedizione", characterId: 9, combatantId: null, targetName: "Ugo", concentration: true, casterCharacterId: 3, casterName: "Mirta", roundsLeft: null, rules: null },
  ];
  const vex = { id: 4, name: "Vex", currentHp: 0, maxHp: 9 } as Character;

  it("prepara le righe dell'ordine di iniziativa", () => {
    const rows = combatRows(combat, new Map([[4, vex]]), effects);
    expect(rows[0]).toMatchObject({ name: "Goblin", monster: true, hpText: "ferito", ratio: null, isTurn: false });
    expect(rows[1]).toMatchObject({ name: "Vex", isTurn: true, hpText: "0/9 PF", ratio: 0, death: "💀 1✓ 2✗" });
    expect(rows[1]!.effects.map((e) => e.name)).toEqual(["Avvelenato"]);
  });

  it("sa di chi è il turno e quanto tempo resta", () => {
    expect(turnName(combat)).toBe("Vex");
    expect(isMyTurn(combat, 5)).toBe(true);
    expect(isMyTurn(combat, 6)).toBe(false);
    expect(timeLeft(combat.timer!.deadline, Date.parse("2026-01-01T00:00:55.000Z"))).toBe("1:05");
    expect(timeLeft("2026-01-01T03:00:00.000Z", Date.parse("2026-01-01T00:50:00.000Z"))).toBe("2h 10m");
    expect(timeLeft(null, 0)).toBeNull();
  });

  it("etichette ed effetti fuori dal combattimento", () => {
    expect(effectLabel(effects[0]!)).toBe("Avvelenato · 2r");
    expect(effectLabel(effects[1]!)).toBe("🧠 Benedizione");
    expect(effectsOutsideCombat(combat, effects).map((e) => e.targetName)).toEqual(["Ugo"]);
    expect(effectsOutsideCombat(null, effects)).toHaveLength(2);
  });
});

describe("pannelli di gestione nell'app", () => {
  it("canActOn e assignableRoles seguono le stesse regole del server", () => {
    const mod = { id: 1, role: "moderatore" as const };
    expect(canActOn(mod, { id: 2, role: "master" })).toBe(true);
    expect(canActOn(mod, { id: 2, role: "moderatore" })).toBe(false);
    expect(canActOn(mod, { id: 1, role: "giocatore" })).toBe(false);
    expect(canActOn({ id: 1, role: "admin" }, { id: 2, role: "admin" })).toBe(true);
    expect(assignableRoles("moderatore")).toEqual(["giocatore", "master"]);
    expect(assignableRoles("admin")).toEqual(["giocatore", "master", "moderatore", "admin"]);
  });

  it("stato della stanza, comandi del pannello, date e registro", () => {
    const room = { id: 1, name: "Cripta", inviteCode: "ABC123", closedAt: "2026-12-20T10:00:00Z", masterId: 1, masterName: "M", players: 1, combat: "attivo" as const, lastActivity: null, createdAt: "" };
    expect(roomStatus(room)).toBe("1 giocatore · 🔒 chiusa · ⚔️ combattimento in corso");
    expect(panelCommand("pe", "Sorella Mirta", 300)).toBe("@Sorella Mirta /pe 300");
    expect(shortDate("2026-12-20 22:05:00")).toBe("20/12, 23:05"); // UTC di SQLite → ora italiana
    expect(shortDate(null)).toBe("—");
    expect(
      logLine({ id: 1, actorName: "Bea", targetId: 2, targetName: "Ugo", roomId: 1, roomName: "Bosco", action: "stanza", detail: "allontanato dalla stanza", createdAt: "2026-12-20 22:05:00" }),
    ).toBe("20/12, 23:05 · Bea → Ugo [Bosco] · stanza: allontanato dalla stanza");
  });
});
