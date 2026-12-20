import { describe, expect, it } from "vitest";
import {
  applyDeathSave,
  combineAdvantage,
  concentrationDc,
  formatRounds,
  healthLabel,
  initiativeOrder,
  nextInOrder,
  parseDuration,
  parseTimer,
  rollModifiers,
} from "../src/core/combat.js";

describe("durate", () => {
  it("legge le durate degli incantesimi in round", () => {
    expect(parseDuration("1 round")).toBe(1);
    expect(parseDuration("1 minuto")).toBe(10);
    expect(parseDuration("10 minuti")).toBe(100);
    expect(parseDuration("1 ora")).toBe(600);
    expect(parseDuration("Concentrazione, fino a 1 minuto")).toBe(10);
    expect(parseDuration("3")).toBe(3);
    expect(parseDuration("Istantanea")).toBeNull();
    expect(formatRounds(10)).toBe("1 minuto");
    expect(formatRounds(3)).toBe("3 round");
  });

  it("legge il timer del turno", () => {
    expect(parseTimer("90")).toBe(90);
    expect(parseTimer("5m")).toBe(300);
    expect(parseTimer("12h")).toBe(43200);
    expect(parseTimer("3s")).toBeNull(); // troppo corto
    expect(parseTimer("boh")).toBeNull();
  });
});

describe("iniziativa e turni", () => {
  const list = [
    { id: 1, initiative: 12, bonus: 1 },
    { id: 2, initiative: 18, bonus: 0 },
    { id: 3, initiative: 12, bonus: 3 },
  ];

  it("ordina per iniziativa e spareggia con il bonus", () => {
    expect(initiativeOrder(list).map((c) => c.id)).toEqual([2, 3, 1]);
  });

  it("passa al successivo saltando chi non può agire e segnala il nuovo round", () => {
    expect(nextInOrder(list, null, () => true)).toEqual({ next: list[1], wrapped: false });
    expect(nextInOrder(list, 2, (c) => c.id !== 3)?.next.id).toBe(1);
    expect(nextInOrder(list, 1, () => true)).toEqual({ next: list[1], wrapped: true });
    expect(nextInOrder(list, 1, () => false)).toBeNull();
  });
});

describe("condizioni", () => {
  it("vantaggio e svantaggio si annullano", () => {
    expect(combineAdvantage(["vantaggio", "svantaggio"])).toBe("normale");
    expect(combineAdvantage(["normale", "svantaggio"])).toBe("svantaggio");
  });

  it("applica svantaggi, dadi bonus e fallimenti automatici", () => {
    expect(rollModifiers(["Avvelenato"], "prova", "DES").advantage).toBe("svantaggio");
    expect(rollModifiers(["avvelenato"], "prova", "DES", "vantaggio").advantage).toBe("normale");
    expect(rollModifiers(["Benedizione"], "ts", "SAG").bonusDice).toEqual(["1d4"]);
    expect(rollModifiers(["Benedizione"], "prova", "SAG").notes).toEqual([]);
    expect(rollModifiers(["Paralizzato"], "ts", "DES").autoFail).toBe("Paralizzato");
    expect(rollModifiers(["Paralizzato"], "ts", "SAG").autoFail).toBeNull();
    expect(rollModifiers(["Trattenuto"], "ts", "DES").advantage).toBe("svantaggio");
    expect(rollModifiers(["Maledizione inventata"], "ts", "DES").notes).toEqual([]);
  });
});

describe("concentrazione e morte", () => {
  it("CD della concentrazione: 10 o metà dei danni", () => {
    expect(concentrationDc(7)).toBe(10);
    expect(concentrationDc(30)).toBe(15);
  });

  it("tiri salvezza contro la morte", () => {
    expect(applyDeathSave({ successes: 0, failures: 0 }, 12)).toEqual({ successes: 1, failures: 0, result: "continua" });
    expect(applyDeathSave({ successes: 2, failures: 0 }, 10).result).toBe("stabile");
    expect(applyDeathSave({ successes: 0, failures: 1 }, 1)).toEqual({ successes: 0, failures: 3, result: "morto" });
    expect(applyDeathSave({ successes: 1, failures: 2 }, 20).result).toBe("rialzato");
  });

  it("descrive la salute dei mostri senza svelare i PF", () => {
    expect(healthLabel(10, 10)).toBe("illeso");
    expect(healthLabel(6, 10)).toBe("ferito");
    expect(healthLabel(3, 10)).toBe("malconcio");
    expect(healthLabel(1, 10)).toBe("quasi a terra");
    expect(healthLabel(0, 10)).toBe("sconfitto");
    expect(healthLabel(null, null)).toBeNull();
  });
});
