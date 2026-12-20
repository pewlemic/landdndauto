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
  passivePerception,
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
import { type RollKind, rollModifiers } from "../core/combat.js";
import { type CreationChoice, buildLevelOneCharacter } from "../core/creation.js";
import { ARMORS, findArmor } from "../core/equipment.js";
import { BACKGROUNDS } from "../data/seed-data.js";
import { ABILITIES, type Ability, type Character, type NewCharacter, type Spell } from "../core/types.js";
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
  spell: Spell;
}

/** Nomi degli effetti attivi su un personaggio (condizioni, Benedizione...): li fornisce il server di chat. */
export type EffectLookup = (characterId: number) => string[];

export class GameService {
  /** Di default nessun effetto; il server di chat la sostituisce con quella che legge gli effetti della stanza. */
  effectsOf: EffectLookup = () => [];

  constructor(
    readonly repo: Repository,
    private rng: Rng = defaultRng,
  ) {}

  /** Tiro di d20 con il generatore del gioco (iniziativa dei mostri, TS contro la morte). */
  d20(modifier: number, advantage: Advantage = "normale") {
    return rollD20(modifier, advantage, this.rng);
  }

  /**
   * Applica gli effetti attivi a un tiro: vantaggio/svantaggio, dadi bonus (es. Benedizione)
   * e fallimenti automatici (es. Paralizzato sui TS di FOR e DES).
   */
  private withEffects(c: Character, kind: RollKind, ability: Ability | null, opts: RollOptions, run: (o: RollOptions) => CheckResult): CheckResult {
    const mods = rollModifiers(this.effectsOf(c.id), kind, ability, opts.advantage ?? "normale");
    if (mods.notes.length === 0) return run(opts);
    const extra: string[] = [];
    let bonus = opts.bonus ?? 0;
    for (const f of mods.bonusDice) {
      const r = roll(f, this.rng);
      bonus += r.total;
      extra.push(`${r.total >= 0 ? "+" : ""}${r.total} (${f})`);
    }
    const r = run({ ...opts, advantage: mods.advantage, bonus });
    let text = `${r.text} [${mods.notes.join(", ")}${extra.length ? ": " + extra.join(" ") : ""}]`;
    let success = r.success;
    if (mods.autoFail) {
      success = false;
      text += ` — fallito in automatico (${mods.autoFail})`;
    }
    return { ...r, success, text };
  }

  // ---------- Creazione ----------

  /**
   * Crea un personaggio di 1° livello dalle scelte del giocatore, controllando tutte le regole
   * dell'SRD 5.2: point buy da 27 punti, aumenti del background, abilità, armatura, incantesimi.
   */
  createFromChoices(choice: CreationChoice, playerName: string): Character {
    const built = buildLevelOneCharacter(choice, {
      classes: this.repo.listClasses(),
      backgrounds: BACKGROUNDS,
      skills: this.repo.listSkills(),
      spells: this.repo.listSpells(),
      armors: ARMORS,
    });
    return this.createCharacter({ ...built, playerName });
  }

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

    // Le abilità vengono dalla classe e dal background (SRD 5.2).
    const bg = input.backgroundId ? BACKGROUNDS.find((b) => b.id === input.backgroundId) : undefined;
    if (input.backgroundId && !bg) throw new RulesError(`Background sconosciuto: ${input.backgroundId}`);
    const fromBackground: string[] = bg ? [...bg.skills] : [];
    const skills = [...new Set(input.skillProficiencies)];
    for (const s of skills) {
      this.repo.getSkill(s);
      if (!cls.skillChoices.includes(s) && !fromBackground.includes(s)) {
        throw new RulesError(`${cls.name} non può scegliere l'abilità ${s}`);
      }
    }
    const fromClass = skills.filter((s) => !fromBackground.includes(s));
    if (fromClass.length > cls.skillCount) {
      throw new RulesError(`${cls.name} sceglie al massimo ${cls.skillCount} abilità`);
    }
    for (const s of input.expertise ?? []) {
      if (!skills.includes(s)) throw new RulesError(`Maestria solo nelle abilità in cui sei competente (${s})`);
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
    const sk = this.repo.getSkill(skill);
    const r = this.withEffects(c, "prova", sk.ability, opts, (o) => skillCheck(c, sk, { ...o, rng: this.rng }));
    return this.logCheck(c, r);
  }

  abilityCheck(characterId: number, ability: Ability, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    return this.logCheck(c, this.withEffects(c, "prova", ability, opts, (o) => abilityCheck(c, ability, { ...o, rng: this.rng })));
  }

  savingThrow(characterId: number, ability: Ability, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    const cls = this.repo.getClass(c.classId);
    return this.logCheck(c, this.withEffects(c, "ts", ability, opts, (o) => savingThrow(c, cls, ability, { ...o, rng: this.rng })));
  }

  initiative(characterId: number, opts: RollOptions = {}): CheckResult {
    const c = this.repo.getCharacter(characterId);
    return this.logCheck(c, this.withEffects(c, "prova", "DES", opts, (o) => initiative(c, { ...o, rng: this.rng })));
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
      const atk = this.effectRoll(c.id, "attacco", null, spellAttackBonus(c, cls));
      const ac = target.armorClass ?? 10;
      hit = atk.critical || (!atk.fumble && atk.total >= ac);
      parts.push(`attacco ${atk.text} contro CA ${ac}: ${hit ? "colpito" : "mancato"}`);
      applies = hit;
    }
    if (spell.saveAbility) {
      const dc = spellSaveDc(c, cls);
      const save = this.effectRoll(victim?.id ?? null, "ts", spell.saveAbility, target.saveBonus ?? 0);
      targetSaved = !save.autoFail && save.total >= dc;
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
    return { text: text + followUp, amount, hit, targetSaved, slotUsed, spell };
  }

  /** d20 di un personaggio (o di una creatura senza scheda, se id è null) con gli effetti attivi. */
  private effectRoll(characterId: number | null, kind: RollKind, ability: Ability | null, modifier: number) {
    const mods = rollModifiers(characterId === null ? [] : this.effectsOf(characterId), kind, ability);
    let bonus = 0;
    const extra: string[] = [];
    for (const f of mods.bonusDice) {
      const r = roll(f, this.rng);
      bonus += r.total;
      extra.push(`${r.total >= 0 ? "+" : ""}${r.total} (${f})`);
    }
    const r = rollD20(modifier + bonus, mods.advantage, this.rng);
    let text = r.text;
    if (mods.notes.length) text += ` [${mods.notes.join(", ")}${extra.length ? ": " + extra.join(" ") : ""}]`;
    if (mods.autoFail) text += ` — fallito in automatico (${mods.autoFail})`;
    return { ...r, text, autoFail: mods.autoFail !== null };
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
    const bg = BACKGROUNDS.find((b) => b.id === c.backgroundId);
    const armor = findArmor(c.armorId);
    const gear = [armor?.name, c.shield ? "scudo" : null].filter(Boolean).join(" + ") || "senza armatura";
    const saves = ABILITIES.map((a) => {
      const m = savingThrowModifier(c, cls, a);
      return `${a} ${m >= 0 ? "+" : ""}${m}${cls.savingThrows.includes(a) ? "*" : ""}`;
    }).join(" ");
    const lines = [
      `${c.name} — ${cls.name} liv. ${c.level} (${c.xp} PE)${bg ? ` · ${bg.name}` : ""} — giocatore: ${c.playerName}`,
      `PF ${c.currentHp}/${c.maxHp} · CA ${c.armorClass} (${gear}) · Competenza +${proficiencyBonus(c.level)} · ` +
        `Iniziativa ${abilityModifier(c.abilities.DES) >= 0 ? "+" : ""}${abilityModifier(c.abilities.DES)} · ` +
        `Percezione passiva ${passivePerception(c, this.repo.getSkill("percezione"))}`,
      abs,
      `Tiri salvezza: ${saves} (* = competente)`,
    ];
    if (c.skillProficiencies.length) {
      lines.push(
        `Abilità: ${c.skillProficiencies
          .map((s) => this.repo.getSkill(s).name + (c.expertise?.includes(s) ? " (Maestria)" : ""))
          .join(", ")}`,
      );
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
