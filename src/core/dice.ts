// Motore dei dadi.
// Formule supportate (spazi ignorati, maiuscole/minuscole indifferenti):
//   d20, 1d20+5, 2d6-1, 4d6kh3 (tieni i 3 più alti), 2d20kl1 (tieni il più basso),
//   1d8+1d6+3, 3 (costante), d% (= d100)
// Il generatore casuale è iniettabile, così i test sono deterministici.

export type Rng = () => number; // restituisce un numero in [0, 1)

export const defaultRng: Rng = Math.random;

/** Generatore deterministico (mulberry32) per test e replay delle partite. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generatore che restituisce in sequenza i valori dei dadi indicati (per i test). */
export function fixedRng(values: number[], sides: number): Rng {
  let i = 0;
  return () => {
    const v = values[i++ % values.length]!;
    return (v - 1) / sides + 1e-9;
  };
}

export function rollDie(sides: number, rng: Rng = defaultRng): number {
  if (!Number.isInteger(sides) || sides < 1) {
    throw new DiceError(`Numero di facce non valido: ${sides}`);
  }
  return Math.floor(rng() * sides) + 1;
}

export class DiceError extends Error {}

export interface DiceTerm {
  kind: "dice";
  sign: 1 | -1;
  count: number;
  sides: number;
  keep?: { mode: "kh" | "kl"; n: number };
}
export interface ConstTerm {
  kind: "const";
  sign: 1 | -1;
  value: number;
}
export type Term = DiceTerm | ConstTerm;

export interface TermResult {
  term: Term;
  rolls: number[];
  kept: number[];
  subtotal: number;
}

export interface RollResult {
  formula: string;
  total: number;
  terms: TermResult[];
  /** Testo leggibile per la chat, es. "2d6+3: [4, 2] + 3 = 9". */
  text: string;
}

const MAX_DICE = 100;
const MAX_SIDES = 1000;
const TERM_RE = /^(\d*)d(\d+|%)(?:(kh|kl)(\d+))?$|^(\d+)$/;

export function parseFormula(formula: string): Term[] {
  const clean = formula.replace(/\s+/g, "").toLowerCase();
  if (clean === "") throw new DiceError("Formula vuota");
  const parts = clean.match(/[+-]?[^+-]+/g);
  if (!parts || parts.join("") !== clean) {
    throw new DiceError(`Formula non valida: ${formula}`);
  }
  return parts.map((raw) => {
    const sign: 1 | -1 = raw.startsWith("-") ? -1 : 1;
    const body = raw.replace(/^[+-]/, "");
    const m = TERM_RE.exec(body);
    if (!m) throw new DiceError(`Termine non valido: "${raw}" in ${formula}`);
    if (m[5] !== undefined) {
      return { kind: "const", sign, value: Number(m[5]) } satisfies ConstTerm;
    }
    const count = m[1] === "" ? 1 : Number(m[1]);
    const sides = m[2] === "%" ? 100 : Number(m[2]);
    if (count < 1 || count > MAX_DICE) {
      throw new DiceError(`Numero di dadi fuori limite (1-${MAX_DICE}): ${count}`);
    }
    if (sides < 2 || sides > MAX_SIDES) {
      throw new DiceError(`Facce fuori limite (2-${MAX_SIDES}): ${sides}`);
    }
    const term: DiceTerm = { kind: "dice", sign, count, sides };
    if (m[3]) {
      const n = Number(m[4]);
      if (n < 1 || n > count) {
        throw new DiceError(`Non puoi tenere ${n} dadi su ${count}`);
      }
      term.keep = { mode: m[3] as "kh" | "kl", n };
    }
    return term;
  });
}

export function roll(formula: string, rng: Rng = defaultRng): RollResult {
  const terms = parseFormula(formula);
  const results: TermResult[] = terms.map((term) => {
    if (term.kind === "const") {
      return { term, rolls: [], kept: [], subtotal: term.sign * term.value };
    }
    const rolls = Array.from({ length: term.count }, () => rollDie(term.sides, rng));
    let kept = rolls;
    if (term.keep) {
      const sorted = [...rolls].sort((a, b) => (term.keep!.mode === "kh" ? b - a : a - b));
      kept = sorted.slice(0, term.keep.n);
    }
    const sum = kept.reduce((s, v) => s + v, 0);
    return { term, rolls, kept, subtotal: term.sign * sum };
  });
  const total = results.reduce((s, r) => s + r.subtotal, 0);
  return { formula, total, terms: results, text: describe(formula, results, total) };
}

function describe(formula: string, results: TermResult[], total: number): string {
  const pieces = results.map((r, i) => {
    const op = r.term.sign < 0 ? "- " : i === 0 ? "" : "+ ";
    if (r.term.kind === "const") return `${op}${r.term.value}`;
    const shown =
      r.term.keep && r.kept.length !== r.rolls.length
        ? `[${r.rolls.join(", ")} → ${r.kept.join(", ")}]`
        : `[${r.rolls.join(", ")}]`;
    return `${op}${shown}`;
  });
  return `${formula.replace(/\s+/g, "")}: ${pieces.join(" ")} = ${total}`;
}

export type Advantage = "normale" | "vantaggio" | "svantaggio";

export interface D20Result {
  natural: number;
  rolls: number[];
  modifier: number;
  total: number;
  advantage: Advantage;
  critical: boolean; // 20 naturale
  fumble: boolean; // 1 naturale
  text: string;
}

/** Tiro di d20 con modificatore e vantaggio/svantaggio. */
export function rollD20(
  modifier: number,
  advantage: Advantage = "normale",
  rng: Rng = defaultRng,
): D20Result {
  const rolls =
    advantage === "normale" ? [rollDie(20, rng)] : [rollDie(20, rng), rollDie(20, rng)];
  const natural =
    advantage === "vantaggio"
      ? Math.max(...rolls)
      : advantage === "svantaggio"
        ? Math.min(...rolls)
        : rolls[0]!;
  const total = natural + modifier;
  const mod = modifier === 0 ? "" : modifier > 0 ? ` + ${modifier}` : ` - ${-modifier}`;
  const advText = advantage === "normale" ? "" : ` (${advantage}: ${rolls.join(", ")})`;
  const tag = natural === 20 ? " CRITICO!" : natural === 1 ? " fallimento critico" : "";
  return {
    natural,
    rolls,
    modifier,
    total,
    advantage,
    critical: natural === 20,
    fumble: natural === 1,
    text: `d20${advText}: ${natural}${mod} = ${total}${tag}`,
  };
}

/** Raddoppia i dadi di una formula (danni da colpo critico). "2d6+3" → "4d6+3". */
export function doubleDice(formula: string): string {
  return parseFormula(formula)
    .map((t, i) => {
      const op = t.sign < 0 ? "-" : i === 0 ? "" : "+";
      if (t.kind === "const") return `${op}${t.value}`;
      const keep = t.keep ? `${t.keep.mode}${t.keep.n * 2}` : "";
      return `${op}${t.count * 2}d${t.sides}${keep}`;
    })
    .join("");
}
