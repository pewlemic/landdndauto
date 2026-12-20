// Ricrea da zero il database locale (data/land.db) con regole e personaggi di esempio.
import { rmSync } from "node:fs";
import { DEFAULT_DB_PATH, openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { GameService } from "../src/game/service.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";

const path = process.argv[2] ?? DEFAULT_DB_PATH;
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });

const db = openDatabase(path);
seedRules(db);
const game = new GameService(new Repository(db));
for (const c of SAMPLE_CHARACTERS) game.createCharacter(c);

const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
console.log(`Database creato in ${path}`);
console.log(`  abilità: ${count("skills")}, classi: ${count("classes")}, incantesimi: ${count("spells")}, personaggi: ${count("characters")}`);
db.close();
