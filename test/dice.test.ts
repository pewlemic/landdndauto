import { describe, expect, it } from "vitest";
import { DiceError, doubleDice, fixedRng, parseFormula, roll, rollD20, seededRng } from "../src/core/dice.js";

describe("parseFormula", () => {
  it("riconosce dadi, costanti e segni", () => {
    expect(parseFormula("2d6+3")).toEqual([
      { kind: "dice", sign: 1, count: 2, sides: 6 },
      { kind: "const", sign: 1, value: 3 },
    ]);
    expect(parseFormula("d20 - 1")).toEqual([
      { kind: "dice", sign: 1, count: 1, sides: 20 },
      { kind: "const", sign: -1, value: 1 },
    ]);
    expect(parseFormula("D%")[0]).toMatchObject({ sides: 100 });
    expect(parseFormula("4d6kh3")[0]).toMatchObject({ keep: { mode: "kh", n: 3 } });
  });

  it.each(["", "2d", "abc", "1d6++2", "0d6", "101d6", "1d1", "2d6kh3", "1d6x"])("rifiuta %j", (f) => {
    expect(() => parseFormula(f)).toThrow(DiceError);
  });
});

describe("roll", () => {
  it("somma dadi e modificatori", () => {
    const r = roll("2d6+3", fixedRng([4, 2], 6));
    expect(r.total).toBe(9);
    expect(r.text).toBe("2d6+3: [4, 2] + 3 = 9");
  });

  it("tiene i dadi più alti o più bassi", () => {
    expect(roll("4d6kh3", fixedRng([1, 5, 3, 6], 6)).total).toBe(14);
    expect(roll("2d20kl1", fixedRng([17, 4], 20)).total).toBe(4);
  });

  it("gestisce i termini negativi", () => {
    const half = () => 0.5; // d8 → 5, d4 → 3
    const r = roll("1d8-1d4", half);
    expect(r.total).toBe(2);
    expect(r.text).toBe("1d8-1d4: [5] - [3] = 2");
  });

  it("resta sempre nei limiti", () => {
    const rng = seededRng(42);
    for (let i = 0; i < 2000; i++) {
      const t = roll("3d6", rng).total;
      expect(t).toBeGreaterThanOrEqual(3);
      expect(t).toBeLessThanOrEqual(18);
    }
  });

  it("è riproducibile con lo stesso seme", () => {
    const a = roll("10d20", seededRng(7)).total;
    const b = roll("10d20", seededRng(7)).total;
    expect(a).toBe(b);
  });

  it("ha una distribuzione ragionevole del d20", () => {
    const rng = seededRng(1);
    const counts = new Array(21).fill(0);
    for (let i = 0; i < 20000; i++) counts[roll("d20", rng).total]++;
    for (let f = 1; f <= 20; f++) expect(counts[f]).toBeGreaterThan(800); // atteso ~1000
  });
});

describe("rollD20", () => {
  it("applica vantaggio e svantaggio", () => {
    expect(rollD20(3, "vantaggio", fixedRng([5, 17], 20))).toMatchObject({ natural: 17, total: 20 });
    expect(rollD20(3, "svantaggio", fixedRng([5, 17], 20))).toMatchObject({ natural: 5, total: 8 });
  });

  it("segnala critici e fallimenti critici", () => {
    expect(rollD20(0, "normale", fixedRng([20], 20)).critical).toBe(true);
    expect(rollD20(0, "normale", fixedRng([1], 20)).fumble).toBe(true);
  });
});

it("doubleDice raddoppia solo i dadi", () => {
  expect(doubleDice("2d6+3")).toBe("4d6+3");
  expect(doubleDice("1d8+1d6-1")).toBe("2d8+2d6-1");
});
