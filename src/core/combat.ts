// Regole pure del combattimento e degli effetti a durata: condizioni, durate in round,
// ordine di iniziativa, concentrazione e tiri salvezza contro la morte.
// Nessun I/O: lo usano il server e l'app mobile.
import type { Advantage } from "./dice.js";
import type { Ability } from "./types.js";

// ---------- Condizioni ed effetti con conseguenze automatiche sui tiri ----------

export type RollKind = "prova" | "ts" | "attacco";

export interface EffectRules {
  id: string;
  name: string;
  /** Spiegazione breve, mostrata nell'app e nella pagina web. */
  description: string;
  /** Vantaggio o svantaggio automatico su certi tiri. */
  advantage?: Partial<Record<RollKind, Advantage>>;
  /** Svantaggio solo sui TS di queste caratteristiche. */
  saveDisadvantage?: Ability[];
  /** TS di queste caratteristiche falliti in automatico. */
  autoFailSaves?: Ability[];
  /** Dado bonus aggiunto a questi tiri (es. Benedizione: +1d4 ad attacchi e TS). */
  bonusDice?: { formula: string; on: RollKind[] };
  /** Se true l'effetto è una condizione del regolamento (in grassetto nelle interfacce). */
  condition?: boolean;
}

const FOR_DES: Ability[] = ["FOR", "DES"];

/** Condizioni del regolamento (SRD 5.1) e alcuni potenziamenti con effetti meccanici. */
export const EFFECT_RULES: EffectRules[] = [
  { id: "accecato", name: "Accecato", condition: true, description: "Non vede; i suoi attacchi hanno svantaggio.", advantage: { attacco: "svantaggio" } },
  { id: "affascinato", name: "Affascinato", condition: true, description: "Non può attaccare chi lo ha affascinato." },
  { id: "assordato", name: "Assordato", condition: true, description: "Non sente." },
  { id: "avvelenato", name: "Avvelenato", condition: true, description: "Svantaggio su attacchi e prove.", advantage: { attacco: "svantaggio", prova: "svantaggio" } },
  { id: "spaventato", name: "Spaventato", condition: true, description: "Svantaggio su attacchi e prove finché vede la fonte della paura.", advantage: { attacco: "svantaggio", prova: "svantaggio" } },
  { id: "afferrato", name: "Afferrato", condition: true, description: "Velocità 0." },
  { id: "incapacitato", name: "Incapacitato", condition: true, description: "Non può compiere azioni né reazioni." },
  { id: "invisibile", name: "Invisibile", condition: true, description: "Non può essere visto; i suoi attacchi hanno vantaggio.", advantage: { attacco: "vantaggio" } },
  { id: "paralizzato", name: "Paralizzato", condition: true, description: "Incapacitato, non si muove; fallisce i TS su FOR e DES.", autoFailSaves: FOR_DES },
  { id: "pietrificato", name: "Pietrificato", condition: true, description: "Trasformato in pietra; fallisce i TS su FOR e DES.", autoFailSaves: FOR_DES },
  { id: "prono", name: "Prono", condition: true, description: "A terra; i suoi attacchi hanno svantaggio.", advantage: { attacco: "svantaggio" } },
  { id: "trattenuto", name: "Trattenuto", condition: true, description: "Velocità 0; svantaggio sugli attacchi e sui TS su DES.", advantage: { attacco: "svantaggio" }, saveDisadvantage: ["DES"] },
  { id: "stordito", name: "Stordito", condition: true, description: "Incapacitato; fallisce i TS su FOR e DES.", autoFailSaves: FOR_DES },
  { id: "privo-di-sensi", name: "Privo di sensi", condition: true, description: "Incapacitato e a terra; fallisce i TS su FOR e DES.", autoFailSaves: FOR_DES },
  { id: "benedizione", name: "Benedizione", description: "+1d4 ai tiri per colpire e ai tiri salvezza.", bonusDice: { formula: "1d4", on: ["attacco", "ts"] } },
  { id: "intralcio", name: "Intralcio", description: "-1d4 ai tiri per colpire e ai tiri salvezza.", bonusDice: { formula: "-1d4", on: ["attacco", "ts"] } },
  { id: "ispirato", name: "Ispirato", description: "Vantaggio sulle prove.", advantage: { prova: "vantaggio" } },
];

export function effectId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Regole automatiche di un effetto, se il nome corrisponde a una condizione o un potenziamento noto. */
export function effectRules(name: string): EffectRules | undefined {
  const id = effectId(name);
  return EFFECT_RULES.find((e) => e.id === id);
}

export interface RollModifiers {
  advantage: Advantage;
  /** Formule dei dadi bonus da aggiungere (es. ["1d4"]). */
  bonusDice: string[];
  /** Nome dell'effetto che fa fallire il tiro in automatico, se c'è. */
  autoFail: string | null;
  /** Nomi degli effetti che hanno cambiato il tiro, per spiegarlo in chat. */
  notes: string[];
}

/** Vantaggio e svantaggio si annullano a vicenda, come da regolamento. */
export function combineAdvantage(list: Advantage[]): Advantage {
  const adv = list.includes("vantaggio");
  const dis = list.includes("svantaggio");
  return adv && !dis ? "vantaggio" : dis && !adv ? "svantaggio" : "normale";
}

/** Come gli effetti attivi su una creatura cambiano un suo tiro. */
export function rollModifiers(effectNames: string[], kind: RollKind, ability: Ability | null, requested: Advantage = "normale"): RollModifiers {
  const advs: Advantage[] = [requested];
  const bonusDice: string[] = [];
  const notes: string[] = [];
  let autoFail: string | null = null;
  for (const name of new Set(effectNames)) {
    const r = effectRules(name);
    if (!r) continue;
    let used = false;
    const a = r.advantage?.[kind];
    if (a) advs.push(a), (used = true);
    if (kind === "ts" && ability && r.saveDisadvantage?.includes(ability)) advs.push("svantaggio"), (used = true);
    if (kind === "ts" && ability && r.autoFailSaves?.includes(ability)) (autoFail ??= r.name), (used = true);
    if (r.bonusDice?.on.includes(kind)) bonusDice.push(r.bonusDice.formula), (used = true);
    if (used) notes.push(r.name);
  }
  return { advantage: combineAdvantage(advs), bonusDice, autoFail, notes };
}

// ---------- Durate ----------

export const ROUNDS_PER_MINUTE = 10; // un round dura 6 secondi

/**
 * Durata in round da un testo come "1 round", "1 minuto", "10 minuti", "1 ora", "3".
 * Restituisce null per "Istantanea" o testi non riconosciuti.
 */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/^concentrazione,?\s*(fino a\s*)?/, "");
  const m = /^(\d+)\s*(round|r|turni?|min|minut[oi]|m|ore|ora|h)?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  if (n <= 0) return null;
  const unit = m[2] ?? "round";
  if (/^(min|minut|m$)/.test(unit)) return n * ROUNDS_PER_MINUTE;
  if (/^(ora|ore|h)$/.test(unit)) return n * ROUNDS_PER_MINUTE * 60;
  return n;
}

/** "3 round", "1 minuto", "1 ora" per mostrare quanto resta. */
export function formatRounds(rounds: number): string {
  if (rounds >= 600 && rounds % 600 === 0) return rounds === 600 ? "1 ora" : `${rounds / 600} ore`;
  if (rounds >= 10 && rounds % 10 === 0) return rounds === 10 ? "1 minuto" : `${rounds / 10} minuti`;
  return `${rounds} round`;
}

/** Durata del timer del turno da "90", "90s", "2m", "12h". In secondi; null se non valido. */
export function parseTimer(text: string): number | null {
  const m = /^(\d+)\s*(s|sec|secondi|m|min|minuti|h|ore|ora)?$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "s").toLowerCase();
  const secs = unit.startsWith("h") || unit.startsWith("or") ? n * 3600 : unit.startsWith("m") ? n * 60 : n;
  return secs >= 10 && secs <= 7 * 24 * 3600 ? secs : null;
}

export function formatSeconds(secs: number): string {
  if (secs >= 3600) return `${Math.floor(secs / 3600)} h${secs % 3600 ? ` ${Math.round((secs % 3600) / 60)} min` : ""}`;
  if (secs >= 60) return `${Math.floor(secs / 60)} min${secs % 60 ? ` ${secs % 60} s` : ""}`;
  return `${secs} s`;
}

// ---------- Iniziativa e turni ----------

export interface InitiativeEntry {
  id: number;
  initiative: number;
  /** Modificatore di iniziativa (DES): spareggio in caso di parità. */
  bonus: number;
}

/** Ordine di turno: iniziativa più alta prima; a parità vince il bonus più alto, poi chi è entrato prima. */
export function initiativeOrder<T extends InitiativeEntry>(list: T[]): T[] {
  return [...list].sort((a, b) => b.initiative - a.initiative || b.bonus - a.bonus || a.id - b.id);
}

/**
 * Chi agisce dopo `currentId` tra quelli che possono ancora agire.
 * `wrapped` è true se si ricomincia dall'alto (nuovo round).
 */
export function nextInOrder<T extends InitiativeEntry>(
  list: T[],
  currentId: number | null,
  canAct: (c: T) => boolean,
): { next: T; wrapped: boolean } | null {
  const order = initiativeOrder(list);
  const start = currentId === null ? -1 : order.findIndex((c) => c.id === currentId);
  for (let step = 1; step <= order.length; step++) {
    const i = start + step;
    const c = order[i % order.length]!;
    if (canAct(c)) return { next: c, wrapped: start < 0 ? false : i >= order.length };
  }
  return null;
}

// ---------- Concentrazione e morte ----------

/** CD del TS su COS per mantenere la concentrazione dopo aver subito danni. */
export function concentrationDc(damage: number): number {
  return Math.max(10, Math.floor(damage / 2));
}

export interface DeathSaveState {
  successes: number;
  failures: number;
}

export interface DeathSaveOutcome extends DeathSaveState {
  /** "rialzato": 20 naturale, torna a 1 PF. "stabile": 3 successi. "morto": 3 fallimenti. */
  result: "continua" | "rialzato" | "stabile" | "morto";
}

/** Applica un tiro salvezza contro la morte (d20 naturale, senza modificatori). */
export function applyDeathSave(state: DeathSaveState, natural: number): DeathSaveOutcome {
  if (natural === 20) return { successes: 0, failures: 0, result: "rialzato" };
  let { successes, failures } = state;
  if (natural === 1) failures += 2;
  else if (natural >= 10) successes += 1;
  else failures += 1;
  if (failures >= 3) return { successes, failures: 3, result: "morto" };
  if (successes >= 3) return { successes: 3, failures, result: "stabile" };
  return { successes, failures, result: "continua" };
}

/** Come appare lo stato di salute di un mostro ai giocatori, senza svelare i PF. */
export function healthLabel(hp: number | null, maxHp: number | null): string | null {
  if (hp === null || maxHp === null || maxHp <= 0) return null;
  if (hp <= 0) return "sconfitto";
  const r = hp / maxHp;
  return r >= 1 ? "illeso" : r > 0.5 ? "ferito" : r > 0.25 ? "malconcio" : "quasi a terra";
}
