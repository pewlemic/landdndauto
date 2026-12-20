// Ricrea da zero il database locale (data/land.db) con regole, personaggi di esempio
// e una stanza di prova con un master e quattro giocatori.
import { rmSync } from "node:fs";
import { DEFAULT_DB_PATH, openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { GameService } from "../src/game/service.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";
import { ChatService } from "../src/server/chat.js";
import { RoomRepository } from "../src/server/rooms.js";

const DEMO_PASSWORD = "prova1234";

const path = process.argv[2] ?? DEFAULT_DB_PATH;
for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });

const db = openDatabase(path);
seedRules(db);
const game = new GameService(new Repository(db));
const rooms = new RoomRepository(db);
const chat = new ChatService(rooms, game);

const { user: master } = rooms.register("Master", DEMO_PASSWORD);
const room = chat.createRoom(master, "Taverna del Drago");
SAMPLE_CHARACTERS.forEach((sample, i) => {
  const { user } = rooms.register(`Giocatore${i + 1}`, DEMO_PASSWORD);
  chat.createCharacter(user, sample); // un solo personaggio per account
  chat.joinByCode(user, room.inviteCode); // entra nella stanza con il suo personaggio
});

const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
console.log(`Database creato in ${path}`);
console.log(`  abilità: ${count("skills")}, classi: ${count("classes")}, incantesimi: ${count("spells")}, personaggi: ${count("characters")}`);
console.log(`  stanza di prova "${room.name}", codice d'invito ${room.inviteCode}`);
console.log(`  utenti: Master, Giocatore1..Giocatore${SAMPLE_CHARACTERS.length} (password: ${DEMO_PASSWORD})`);
console.log("  per provare la creazione del personaggio registra un account nuovo dalla pagina o dall'app");
for (const m of rooms.members(room.id)) console.log(`    ${m.userName.padEnd(11)} ${m.role}${m.characterName ? " - " + m.characterName : ""}`);
db.close();
