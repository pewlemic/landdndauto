// Accesso ai dati: converte righe SQL ⇄ tipi di dominio.
import type { Ability, Character, CharacterClass, Skill, Spell } from "../core/types.js";
import { type Db, transaction } from "./database.js";

type Row = Record<string, unknown>;

const ABILITY_COLUMNS: Record<Ability, string> = {
  FOR: "str", DES: "dex", COS: "con", INT: "int", SAG: "wis", CAR: "cha",
};

export class NotFoundError extends Error {}

export class Repository {
  constructor(readonly db: Db) {}

  // ----- Regole -----

  listSkills(): Skill[] {
    return (this.db.prepare("SELECT * FROM skills ORDER BY name").all() as Row[]).map(toSkill);
  }

  getSkill(idOrName: string): Skill {
    const row = this.db
      .prepare("SELECT * FROM skills WHERE id = ? OR lower(name) = lower(?)")
      .get(slug(idOrName), idOrName) as Row | undefined;
    if (!row) throw new NotFoundError(`Abilità sconosciuta: ${idOrName}`);
    return toSkill(row);
  }

  listClasses(): CharacterClass[] {
    return (this.db.prepare("SELECT * FROM classes ORDER BY name").all() as Row[]).map(toClass);
  }

  getClass(id: string): CharacterClass {
    const row = this.db.prepare("SELECT * FROM classes WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError(`Classe sconosciuta: ${id}`);
    return toClass(row);
  }

  listSpells(filter: { classId?: string; maxLevel?: number } = {}): Spell[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM spells s
         WHERE (?1 IS NULL OR EXISTS (SELECT 1 FROM spell_classes sc WHERE sc.spell_id = s.id AND sc.class_id = ?1))
           AND (?2 IS NULL OR s.level <= ?2)
         ORDER BY s.level, s.name`,
      )
      .all(filter.classId ?? null, filter.maxLevel ?? null) as Row[];
    return rows.map((r) => this.toSpell(r));
  }

  getSpell(idOrName: string): Spell {
    const row = this.db
      .prepare("SELECT * FROM spells WHERE id = ? OR lower(name) = lower(?)")
      .get(slug(idOrName), idOrName) as Row | undefined;
    if (!row) throw new NotFoundError(`Incantesimo sconosciuto: ${idOrName}`);
    return this.toSpell(row);
  }

  private toSpell(r: Row): Spell {
    const classes = (
      this.db.prepare("SELECT class_id FROM spell_classes WHERE spell_id = ? ORDER BY class_id").all(r.id as string) as Row[]
    ).map((c) => c.class_id as string);
    return {
      id: r.id as string,
      name: r.name as string,
      level: r.level as number,
      school: r.school as Spell["school"],
      castingTime: r.casting_time as string,
      range: r.range as string,
      duration: r.duration as string,
      description: r.description as string,
      effectDice: (r.effect_dice as string | null) ?? null,
      effectType: r.effect_type as Spell["effectType"],
      saveAbility: (r.save_ability as Ability | null) ?? null,
      attackRoll: r.attack_roll === 1,
      classes,
      concentration: r.concentration === 1,
      condition: (r.condition as string | null) ?? null,
    };
  }

  // ----- Personaggi -----

  insertCharacter(c: Omit<Character, "id" | "createdAt">): Character {
    const id = transaction(this.db, () => {
      const res = this.db
        .prepare(
          `INSERT INTO characters (name, player_name, class_id, level, xp, str, dex, con, int, wis, cha,
                                   max_hp, current_hp, armor_class, spell_slots,
                                   background_id, armor_id, shield, expertise)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          c.name, c.playerName, c.classId, c.level, c.xp,
          c.abilities.FOR, c.abilities.DES, c.abilities.COS, c.abilities.INT, c.abilities.SAG, c.abilities.CAR,
          c.maxHp, c.currentHp, c.armorClass, JSON.stringify(c.spellSlots),
          c.backgroundId ?? null, c.armorId ?? null, c.shield ? 1 : 0, JSON.stringify(c.expertise ?? []),
        );
      const newId = Number(res.lastInsertRowid);
      this.replaceLists(newId, c.skillProficiencies, c.knownSpells);
      return newId;
    });
    return this.getCharacter(id);
  }

  updateCharacter(c: Character): Character {
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE characters SET name = ?, player_name = ?, class_id = ?, level = ?, xp = ?,
             str = ?, dex = ?, con = ?, int = ?, wis = ?, cha = ?,
             max_hp = ?, current_hp = ?, armor_class = ?, spell_slots = ?,
             background_id = ?, armor_id = ?, shield = ?, expertise = ?
           WHERE id = ?`,
        )
        .run(
          c.name, c.playerName, c.classId, c.level, c.xp,
          c.abilities.FOR, c.abilities.DES, c.abilities.COS, c.abilities.INT, c.abilities.SAG, c.abilities.CAR,
          c.maxHp, c.currentHp, c.armorClass, JSON.stringify(c.spellSlots),
          c.backgroundId ?? null, c.armorId ?? null, c.shield ? 1 : 0, JSON.stringify(c.expertise ?? []), c.id,
        );
      this.replaceLists(c.id, c.skillProficiencies, c.knownSpells);
    });
    return this.getCharacter(c.id);
  }

  private replaceLists(id: number, skills: string[], spells: string[]) {
    this.db.prepare("DELETE FROM character_skills WHERE character_id = ?").run(id);
    this.db.prepare("DELETE FROM character_spells WHERE character_id = ?").run(id);
    const s = this.db.prepare("INSERT INTO character_skills (character_id, skill_id) VALUES (?, ?)");
    for (const sk of new Set(skills)) s.run(id, sk);
    const p = this.db.prepare("INSERT INTO character_spells (character_id, spell_id) VALUES (?, ?)");
    for (const sp of new Set(spells)) p.run(id, sp);
  }

  getCharacter(id: number): Character {
    const r = this.db.prepare("SELECT * FROM characters WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new NotFoundError(`Personaggio non trovato: ${id}`);
    return this.toCharacter(r);
  }

  findCharacterByName(name: string): Character | undefined {
    const r = this.db
      .prepare("SELECT * FROM characters WHERE lower(name) = lower(?)")
      .get(name) as Row | undefined;
    return r ? this.toCharacter(r) : undefined;
  }

  listCharacters(): Character[] {
    return (this.db.prepare("SELECT * FROM characters ORDER BY id").all() as Row[]).map((r) =>
      this.toCharacter(r),
    );
  }

  deleteCharacter(id: number): void {
    this.db.prepare("DELETE FROM characters WHERE id = ?").run(id);
  }

  private toCharacter(r: Row): Character {
    const id = r.id as number;
    const abilities = Object.fromEntries(
      Object.entries(ABILITY_COLUMNS).map(([ab, col]) => [ab, r[col] as number]),
    ) as Character["abilities"];
    const skills = (
      this.db.prepare("SELECT skill_id FROM character_skills WHERE character_id = ? ORDER BY skill_id").all(id) as Row[]
    ).map((x) => x.skill_id as string);
    const spells = (
      this.db.prepare("SELECT spell_id FROM character_spells WHERE character_id = ? ORDER BY spell_id").all(id) as Row[]
    ).map((x) => x.spell_id as string);
    return {
      id,
      name: r.name as string,
      playerName: r.player_name as string,
      classId: r.class_id as string,
      level: r.level as number,
      xp: r.xp as number,
      abilities,
      maxHp: r.max_hp as number,
      currentHp: r.current_hp as number,
      armorClass: r.armor_class as number,
      skillProficiencies: skills,
      knownSpells: spells,
      spellSlots: JSON.parse(r.spell_slots as string) as number[],
      createdAt: r.created_at as string,
      backgroundId: (r.background_id as string | null) ?? null,
      armorId: (r.armor_id as string | null) ?? null,
      shield: r.shield === 1,
      expertise: JSON.parse((r.expertise as string | null) ?? "[]") as string[],
    };
  }

  // ----- Registro di gioco -----

  log(characterId: number | null, kind: string, text: string, total: number | null = null): void {
    this.db
      .prepare("INSERT INTO game_log (character_id, kind, text, total) VALUES (?, ?, ?, ?)")
      .run(characterId, kind, text, total);
  }

  recentLog(limit = 20, characterId?: number): { kind: string; text: string; total: number | null; createdAt: string }[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM game_log WHERE (?1 IS NULL OR character_id = ?1) ORDER BY id DESC LIMIT ?2`,
      )
      .all(characterId ?? null, limit) as Row[];
    return rows.map((r) => ({
      kind: r.kind as string,
      text: r.text as string,
      total: (r.total as number | null) ?? null,
      createdAt: r.created_at as string,
    }));
  }
}

function toSkill(r: Row): Skill {
  return { id: r.id as string, name: r.name as string, ability: r.ability as Ability };
}

function toClass(r: Row): CharacterClass {
  return {
    id: r.id as string,
    name: r.name as string,
    hitDie: r.hit_die as number,
    primaryAbility: r.primary_ability as Ability,
    savingThrows: JSON.parse(r.saving_throws as string),
    skillChoices: JSON.parse(r.skill_choices as string),
    skillCount: r.skill_count as number,
    casterType: r.caster_type as CharacterClass["casterType"],
    spellcastingAbility: (r.spellcasting_ability as Ability | null) ?? null,
    armorTraining: JSON.parse((r.armor_training as string | null) ?? "[]"),
    startingArmor: JSON.parse((r.starting_armor as string | null) ?? "[]"),
    cantripsAtLevel1: (r.cantrips_at_level1 as number | null) ?? 0,
    spellsAtLevel1: (r.spells_at_level1 as number | null) ?? 0,
    expertiseAtLevel1: (r.expertise_at_level1 as number | null) ?? 0,
  };
}

/** "Rapidità di Mano" → "rapidita-di-mano" */
export function slug(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
