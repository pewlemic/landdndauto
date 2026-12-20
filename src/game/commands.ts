// Comandi testuali per il gioco in chat, es. "/prova furtività vantaggio cd 15".
// Lo stesso parser servirà al bot di chat e all'app mobile.
import { type Advantage, DiceError } from "../core/dice.js";
import { RulesError } from "../core/rules.js";
import { ABILITIES, type Ability } from "../core/types.js";
import { NotFoundError } from "../db/repository.js";
import type { GameService, RollOptions, SpellOutcome } from "./service.js";

export const HELP = [
  "/tira <formula>             es. /tira 2d6+3, /tira 4d6kh3",
  "/prova <abilità|CAR> [vantaggio|svantaggio] [cd N] [bonus N]",
  "/ts <CAR> [vantaggio|svantaggio] [cd N]",
  "/iniziativa",
  "/lancia <incantesimo> [ca N] [ts N] [slot N] [@Bersaglio]",
  "/danni N · /cura N · /riposo · /pe N · /scheda · /aiuto",
  "/effetto <nome> [N round|min] [conc] [@Bersaglio] · /rimuovi <nome> [@Bersaglio] · /effetti",
  "/ordine (turni del combattimento) · /fine (finisci il tuo turno)",
].join("\n");

/** Esegue un comando per il personaggio indicato e restituisce la risposta da mostrare in chat. */
export interface CommandContext {
  /**
   * Trova il bersaglio di "@Nome". Di default cerca tra tutti i personaggi;
   * il server di chat lo limita a quelli presenti nella stanza.
   */
  findTarget?: (name: string) => CommandTarget | undefined;
  /** Chiamata dopo ogni incantesimo riuscito: il server ci aggancia effetti a durata e danni ai mostri. */
  afterCast?: (outcome: SpellOutcome, target: CommandTarget | undefined) => string[];
}

/** Un personaggio (id della scheda) o una creatura senza scheda, come i mostri del master. */
export type CommandTarget = { id: number } | { creature: { id: number; name: string; armorClass: number | null } };

export function runCommand(game: GameService, characterId: number, input: string, ctx: CommandContext = {}): string {
  const findTarget = ctx.findTarget ?? ((name: string) => game.repo.findCharacterByName(name));
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return "";
  const [cmd = "", ...rest] = trimmed.slice(1).split(/\s+/);
  try {
    switch (normalize(cmd)) {
      case "tira":
      case "r":
        return game.rollFormula(characterId, rest.join(""));
      case "prova": {
        const { name, opts } = parseRollArgs(rest);
        const ability = asAbility(name);
        return (ability ? game.abilityCheck(characterId, ability, opts) : game.skillCheck(characterId, name, opts)).text;
      }
      case "ts": {
        const { name, opts } = parseRollArgs(rest);
        const ability = asAbility(name);
        if (!ability) return `Caratteristica sconosciuta: ${name}. Usa ${ABILITIES.join(", ")}`;
        return game.savingThrow(characterId, ability, opts).text;
      }
      case "iniziativa":
        return game.initiative(characterId).text;
      case "lancia": {
        // Il bersaglio si indica con @Nome (es. "/lancia cura ferite @Brunilde").
        const at = rest.findIndex((w) => w.startsWith("@"));
        let victim: CommandTarget | undefined;
        let args = rest;
        if (at >= 0) {
          const targetName = rest.slice(at).join(" ").slice(1);
          victim = findTarget(targetName);
          if (!victim) return `⚠️ Nessun personaggio chiamato ${targetName}`;
          args = rest.slice(0, at);
        }
        const { name, nums } = splitNamed(args, ["ca", "ts", "slot"]);
        const creature = victim && "creature" in victim ? victim.creature : undefined;
        const outcome = game.castSpell(characterId, name, {
          armorClass: nums.ca ?? creature?.armorClass ?? undefined,
          saveBonus: nums.ts,
          slotLevel: nums.slot,
          characterId: victim && "id" in victim ? victim.id : undefined,
        });
        const extra = ctx.afterCast?.(outcome, victim) ?? [];
        const onCreature = creature ? ` su ${creature.name}` : "";
        const text = onCreature ? outcome.text.replace(/^(.+? lancia [^;(]+?)( \(slot|;|$)/, `$1${onCreature}$2`) : outcome.text;
        return [text, ...extra].join("\n");
      }
      case "danni":
        return describeHp(game.applyDamage(characterId, toInt(rest[0])));
      case "cura":
        return describeHp(game.heal(characterId, toInt(rest[0])));
      case "riposo":
        game.longRest(characterId);
        return "Riposo lungo completato: PF e slot ripristinati.";
      case "pe": {
        const { character, levelsGained } = game.awardXp(characterId, toInt(rest[0]));
        const up = levelsGained.length ? ` Sale al livello ${character.level}!` : "";
        return `${character.name} ha ora ${character.xp} PE.${up}`;
      }
      case "scheda":
        return game.sheet(characterId);
      case "aiuto":
      case "help":
        return HELP;
      default:
        return `Comando sconosciuto: /${cmd}. Scrivi /aiuto per l'elenco.`;
    }
  } catch (err) {
    if (err instanceof RulesError || err instanceof DiceError || err instanceof NotFoundError || err instanceof CommandError) {
      return `⚠️ ${err.message}`;
    }
    throw err;
  }
}

class CommandError extends Error {}

function normalize(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function asAbility(name: string): Ability | undefined {
  const up = name.toUpperCase();
  return (ABILITIES as readonly string[]).includes(up) ? (up as Ability) : undefined;
}

function toInt(s: string | undefined): number {
  const n = Number(s);
  if (s === undefined || !Number.isInteger(n)) throw new CommandError("Serve un numero intero");
  return n;
}

/** Separa le parole del nome dalle opzioni "chiave numero". */
function splitNamed(args: string[], keys: string[]) {
  const words: string[] = [];
  const nums: Record<string, number | undefined> = {};
  for (let i = 0; i < args.length; i++) {
    const a = normalize(args[i]!);
    if (keys.includes(a) && args[i + 1] !== undefined && /^[+-]?\d+$/.test(args[i + 1]!)) {
      nums[a] = Number(args[++i]);
    } else {
      words.push(args[i]!);
    }
  }
  return { name: words.join(" "), words, nums };
}

function parseRollArgs(args: string[]): { name: string; opts: RollOptions } {
  const { words, nums } = splitNamed(args, ["cd", "bonus"]);
  let advantage: Advantage = "normale";
  const nameWords = words.filter((w) => {
    const n = normalize(w);
    if (n === "vantaggio" || n === "van") return (advantage = "vantaggio"), false;
    if (n === "svantaggio" || n === "svan") return (advantage = "svantaggio"), false;
    return true;
  });
  const opts: RollOptions = { advantage };
  if (nums.cd !== undefined) opts.dc = nums.cd;
  if (nums.bonus !== undefined) opts.bonus = nums.bonus;
  return { name: nameWords.join(" "), opts };
}

function describeHp(c: { name: string; currentHp: number; maxHp: number }): string {
  return `${c.name}: ${c.currentHp}/${c.maxHp} PF${c.currentHp === 0 ? " — a terra!" : ""}`;
}
