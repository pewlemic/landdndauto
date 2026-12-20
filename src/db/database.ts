// Apertura del database SQLite locale con il modulo integrato di Node (node:sqlite):
// nessuna dipendenza nativa da compilare, funziona uguale su Windows, macOS e Linux.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CLASSES, SKILLS, SPELLS } from "../data/seed-data.js";
import { MIGRATIONS } from "./schema.js";

export type Db = DatabaseSync;

export const DEFAULT_DB_PATH = "data/land.db";

/** Apre (o crea) il database e applica le migrazioni mancanti. Usa ":memory:" per i test. */
export function openDatabase(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Inserisce o aggiorna i dati di regole (abilità, classi, incantesimi). Idempotente. */
export function seedRules(db: Db): void {
  transaction(db, () => {
    const skill = db.prepare(
      "INSERT INTO skills (id, name, ability) VALUES (?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET name = excluded.name, ability = excluded.ability",
    );
    for (const s of SKILLS) skill.run(s.id, s.name, s.ability);

    const cls = db.prepare(`
      INSERT INTO classes (id, name, hit_die, primary_ability, saving_throws, skill_choices,
                           skill_count, caster_type, spellcasting_ability, armor_training, starting_armor,
                           cantrips_at_level1, spells_at_level1, expertise_at_level1)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, hit_die = excluded.hit_die,
        primary_ability = excluded.primary_ability, saving_throws = excluded.saving_throws,
        skill_choices = excluded.skill_choices, skill_count = excluded.skill_count,
        caster_type = excluded.caster_type, spellcasting_ability = excluded.spellcasting_ability,
        armor_training = excluded.armor_training, starting_armor = excluded.starting_armor,
        cantrips_at_level1 = excluded.cantrips_at_level1, spells_at_level1 = excluded.spells_at_level1,
        expertise_at_level1 = excluded.expertise_at_level1`);
    for (const c of CLASSES) {
      cls.run(
        c.id, c.name, c.hitDie, c.primaryAbility, JSON.stringify(c.savingThrows),
        JSON.stringify(c.skillChoices), c.skillCount, c.casterType, c.spellcastingAbility,
        JSON.stringify(c.armorTraining), JSON.stringify(c.startingArmor),
        c.cantripsAtLevel1, c.spellsAtLevel1, c.expertiseAtLevel1,
      );
    }

    const spell = db.prepare(`
      INSERT INTO spells (id, name, level, school, casting_time, range, duration, description,
                          effect_dice, effect_type, save_ability, attack_roll, concentration, condition)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, level = excluded.level,
        school = excluded.school, casting_time = excluded.casting_time, range = excluded.range,
        duration = excluded.duration, description = excluded.description,
        effect_dice = excluded.effect_dice, effect_type = excluded.effect_type,
        save_ability = excluded.save_ability, attack_roll = excluded.attack_roll,
        concentration = excluded.concentration, condition = excluded.condition`);
    const link = db.prepare("INSERT OR IGNORE INTO spell_classes (spell_id, class_id) VALUES (?, ?)");
    for (const s of SPELLS) {
      spell.run(
        s.id, s.name, s.level, s.school, s.castingTime, s.range, s.duration, s.description,
        s.effectDice, s.effectType, s.saveAbility, s.attackRoll ? 1 : 0,
        s.concentration ? 1 : 0, s.condition ?? null,
      );
      db.prepare("DELETE FROM spell_classes WHERE spell_id = ?").run(s.id);
      for (const c of s.classes) link.run(s.id, c);
    }
  });
}
