// Servizio di gioco: unisce regole + database e applica le automazioni
// (salita di livello, consumo degli slot, PF, registro dei tiri).
import { type Advantage, type Rng, defaultRng, roll, rollD20 } from "../core/dice.js";
import {
  type CheckResult,
  type Weapon,
  RulesError,
  abilityCheck,
  abilityModifier,
  highestSpellLevel,
  initiative,
  levelForXp,
  maxHitPoints,
  proficiencyBonus,
  savingThrow,
  savingThrowModifier,
  skillCheck,
  spellAttackBonus,
  spellSaveDc,
  spellSlotsFor,
  weaponAttack,
  XP_THRESHOLDS,
} from "../core/rules.js";
import { ABILITIES, type Ability, type Character, type NewCharacter } from "../core/types.js";
import type { Repository } from "../db/repository.js";

export interface RollOptions {
  advantage?: Advantage;
  bonus?: number;
  dc?: number;
}

export interface SpellOutcome {
  text: string;
  amount: number; // danni o cure (0 se nessuno)
  hit: boolean | null; // esito del tiro per colpire, se presente
  targetSaved: boolean | null; // esito del TS del bersaglio, se presente
  slotUsed: number | null;
}

export class GameService {
  constructor(
    readonly repo: Repository,
    private rng: Rng = defaultRng,
  ) {}

  // ---------- Creazione ----------

  createCharacter(input: NewCharacter): Character {
    const cls = this.repo.getClass(input.classId);
    const level = input.level ?? 1;
    const xp = Math.max(input.xp ?? 0, XP_THRESHOLDS[level]!);

    for (const ab of ABILITIES) {
      const s = input.abilities[ab];
      if (!Number.isInteger(s) || s < 1 || s > 30) throw new RulesError(`${ab} fuori limite: ${s}`);
    }
    if (input.name.trim() === "") throw new RulesError("Il personaggio ha bisogno di un nome");
    if (this.repo.findCharacterByName(input.name)) {
      throw new RulesError(`Esiste già un personaggio chiamato ${input.name}`);
    }

    const skills = [...new Set(input.skillProficiencies)];
    for (const s of skills) {
      this.repo.getSkill(s);
      if (!cls.skillChoices.includes(s)) {
        throw new RulesError(`${cls.name} non può scegliere l'abilità ${s}`);
      }
    }
    if (skills.length > cls.skillCount) {
      throw new RulesError(`${cls.name} sceglie al massimo ${cls.skillCount} abilità`);
    }

    const maxSpell = highestSpellLevel(cls, level);
    for (const id of input.knownSpells) {
      const sp = this.repo.getSpell(id);
      if (!sp.classes.includes(cls.id)) throw new RulesError(`${cls.name} non può imparare ${sp.name}`);
      if (sp.level > maxSpell) throw new RulesError(`${sp.name} è di livello troppo alto per ora`);
    }

    const maxHp = maxHitPoints(cls, level, input.abilities.COS);
    const c = this.repo.insertCharacter({
      ...input,
      level,
      xp,
      skillProficiencies: skills,
      maxHp,
      currentHp: maxHp,
      spellSlots: spellSlotsFor(cls, level),
    });
    this.repo.log(c.id, "creazione", `${c.name} (${cls.name} di livello ${level}) entra in gioco con ${maxHp} PF`);
    return c;
  }

  // ---------- Tiri ----------

  rollFormula(characterId: number | null, formula: string): string {
    const r = roll(formula, this.rng);
    this.repo.log(characterId, "tiro", r.text, r.total);
    return r.text;
  }

  skillCheck(characterId: number, skill: string, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    const r = skillCheck(c, this.repo.getSkill(skill), { ...opts, rng: this.rng });
    return this.logCheck(c, r);
  }

  abilityCheck(characterId: number, ability: Ability, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    return this.logCheck(c, abilityCheck(c, ability, { ...opts, rng: this.rng }));
  }

  savingThrow(characterId: number, ability: Ability, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    return this.logCheck(c, savingThrow(c, cls, ability, { ...opts, rng: this.rng }));
  }

  initiative(characterId: number, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    return this.logCheck(c, initiative(c, { ...opts, rng: this.rng }));
  }

  attack(characterId: number, weapon: Weapon, targetAc: number, opts: Omit<RollOptions, "dc"> = {}) {
    const c = this.repo.getCharacter(characterId);
    const r = weaponAttack(c, weapon, targetAc, { ...opts, rng: this.rng });
    this.repo.log(c.id, "attacco", `${c.name}: ${r.text}`, r.damage);
    return r;
  }

  private logCheck(c: Character, r: CheckResult): CheckResult {
    const text = `${c.name}: ${r.text}`;
    this.repo.log(c.id, "tiro", text, r.total);
    return { ...r, text };
  }

  // ---------- Incantesimi ----------

  /**
   * Lancia un incantesimo: controlla che sia conosciuto, consuma lo slot,
   * risolve in automatico tiro per colpire / TS del bersaglio e danni o cure.
   */
  castSpell(
    characterId: number,
    spellIdOrName: string,
    target: { armorClass?: number; saveBonus?: number; slotLevel?: number; characterId?: number } = {},
  ): SpellOutcome {
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    const spell = this.repo.getSpell(spellIdOrName);
    if (!c.knownSpells.includes(spell.id)) throw new RulesError(`${c.name} non conosce ${spell.name}`);

    let slotUsed: number | null = null;
    if (spell.level > 0) {
      const slotLevel = target.slotLevel ?? spell.level;
      if (slotLevel < spell.level) throw new RulesError(`${spell.name} richiede uno slot di livello ${spell.level}+`);
      const left = c.spellSlots[slotLevel - 1] ?? 0;
      if (left <= 0) throw new RulesError(`${c.name} non ha slot di livello ${slotLevel} rimasti`);
      c.spellSlots[slotLevel - 1] = left - 1;
      slotUsed = slotLevel;
    }

    // Se il bersaglio è un personaggio, CA e TS vengono presi dalla sua scheda.
    const victim = target.characterId !== undefined ? this.repo.getCharacter(target.characterId) : undefined;
    if (victim && spell.saveAbility && target.saveBonus === undefined) {
      target.saveBonus = savingThrowModifier(victim, this.repo.getClass(victim.classId), spell.saveAbility);
    }
    if (victim && target.armorClass === undefined) target.armorClass = victim.armorClass;

    const onTarget = victim && victim.id !== c.id ? ` su ${victim.name}` : "";
    const parts = [`${c.name} lancia ${spell.name}${onTarget}${slotUsed ? ` (slot ${slotUsed}°)` : ""}`];
    let hit: boolean | null = null;
    let targetSaved: boolean | null = null;
    let amount = 0;
    let applies = true;

    if (spell.attackRoll) {
      const atk = rollD20(spellAttackBonus(c, cls), "normale", this.rng);
      const ac = target.armorClass ?? 10;
      hit = atk.critical || (!atk.fumble && atk.total >= ac);
      parts.push(`attacco ${atk.text} contro CA ${ac}: ${hit ? "colpito" : "mancato"}`);
      applies = hit;
    }
    if (spell.saveAbility) {
      const dc = spellSaveDc(c, cls);
      const save = rollD20(target.saveBonus ?? 0, "normale", this.rng);
      targetSaved = save.total >= dc;
      parts.push(`il bersaglio tira TS ${spell.saveAbility} ${save.text} contro CD ${dc}: ${targetSaved ? "superato" : "fallito"}`);
    }

    if (spell.effectDice && spell.effectType !== "nessuno" && applies) {
      let formula = spell.effectDice;
      if (spell.effectType === "cura") {
        const mod = abilityModifier(c.abilities[cls.spellcastingAbility!]);
        if (mod !== 0) formula += mod > 0 ? `+${mod}` : `${mod}`;
      }
      const r = roll(formula, this.rng);
      amount = Math.max(0, r.total);
      // Gli incantesimi di danno con TS superato infliggono metà danni (trucchetti: nessuno).
      if (targetSaved) amount = spell.level === 0 ? 0 : Math.floor(amount / 2);
      parts.push(`${spell.effectType} ${r.text}${targetSaved ? ` → ${amount}` : ""}`);
    }

    this.repo.updateCharacter(c);
    const text = parts.join("; ");
    this.repo.log(c.id, "incantesimo", text, amount);

    // Automazione: danni e cure si applicano subito al personaggio bersaglio.
    let followUp = "";
    if (victim && amount > 0) {
      const after =
        spell.effectType === "cura" ? this.heal(victim.id, amount) : this.applyDamage(victim.id, amount);
      followUp = ` → ${after.name} ${after.currentHp}/${after.maxHp} PF`;
    }
    return { text: text + followUp, amount, hit, targetSaved, slotUsed };
  }

  // ---------- Punti ferita e riposo ----------

  applyDamage(characterId: number, amount: number): Character {
    const c = this.repo.getCharacter(characterId);
    c.currentHp = Math.max(0, c.currentHp - Math.max(0, amount));
    const down = c.currentHp === 0 ? " ed è a terra!" : "";
    this.repo.log(c.id, "danni", `${c.name} subisce ${amount} danni (${c.currentHp}/${c.maxHp} PF)${down}`, amount);
    return this.repo.updateCharacter(c);
  }

  heal(characterId: number, amount: number): Character {
    const c = this.repo.getCharacter(characterId);
    c.currentHp = Math.min(c.maxHp, c.currentHp + Math.max(0, amount));
    this.repo.log(c.id, "cure", `${c.name} recupera ${amount} PF (${c.currentHp}/${c.maxHp})`, amount);
    return this.repo.updateCharacter(c);
  }

  longRest(characterId: number): Character {
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    c.currentHp = c.maxHp;
    c.spellSlots = spellSlotsFor(cls, c.level);
    this.repo.log(c.id, "riposo", `${c.name} completa un riposo lungo: PF e slot ripristinati`);
    return this.repo.updateCharacter(c);
  }

  // ---------- Esperienza e livelli (automatici) ----------

  /** Assegna PE e fa salire di livello in automatico. Restituisce i livelli guadagnati. */
  awardXp(characterId: number, xp: number): { character: Character; levelsGained: number[] } {
    if (!Number.isInteger(xp) || xp < 0) throw new RulesError(`PE non validi: ${xp}`);
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    c.xp += xp;
    this.repo.log(c.id, "esperienza", `${c.name} guadagna ${xp} PE (totale ${c.xp})`, xp);

    const target = levelForXp(c.xp);
    const levelsGained: number[] = [];
    while (c.level < target) {
      const oldMax = c.maxHp;
      const oldSlots = spellSlotsFor(cls, c.level);
      c.level += 1;
      c.maxHp = maxHitPoints(cls, c.level, c.abilities.COS);
      c.currentHp += c.maxHp - oldMax;
      // Gli slot nuovi si aggiungono a quelli rimasti.
      const newSlots = spellSlotsFor(cls, c.level);
      c.spellSlots = newSlots.map((n, i) => (c.spellSlots[i] ?? 0) + n - (oldSlots[i] ?? 0));
      levelsGained.push(c.level);
      this.repo.log(
        c.id,
        "livello",
        `${c.name} sale al livello ${c.level}! PF massimi ${c.maxHp}, competenza +${proficiencyBonus(c.level)}`,
        c.level,
      );
    }
    return { character: this.repo.updateCharacter(c), levelsGained };
  }

  /** Scheda testuale compatta, adatta a un messaggio in chat. */
  sheet(characterId: number): string {
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    const abs = ABILITIES.map((a) => {
      const m = abilityModifier(c.abilities[a]);
      return `${a} ${c.abilities[a]} (${m >= 0 ? "+" : ""}${m})`;
    }).join(" · ");
    const lines = [
      `${c.name} — ${cls.name} liv. ${c.level} (${c.xp} PE) — giocatore: ${c.playerName}`,
      `PF ${c.currentHp}/${c.maxHp} · CA ${c.armorClass} · Competenza +${proficiencyBonus(c.level)}`,
      abs,
    ];
    if (c.skillProficiencies.length) {
      lines.push(`Abilità: ${c.skillProficiencies.map((s) => this.repo.getSkill(s).name).join(", ")}`);
    }
    if (cls.spellcastingAbility) {
      lines.push(
        `CD incantesimi ${spellSaveDc(c, cls)} · Attacco incantesimi +${spellAttackBonus(c, cls)}` +
          (c.spellSlots.length ? ` · Slot ${c.spellSlots.map((n, i) => `${i + 1}°:${n}`).join(" ")}` : ""),
      );
      lines.push(`Incantesimi: ${c.knownSpells.map((s) => this.repo.getSpell(s).name).join(", ") || "nessuno"}`);
    }
    return lines.join("\n");
  }
}
