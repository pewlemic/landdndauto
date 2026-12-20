// Piccola sessione di gioco simulata sul database locale: mostra comandi e automazioni.
// Uso: npm run db:reset && npm run demo
import { DEFAULT_DB_PATH, openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { GameService } from "../src/game/service.js";
import { runCommand } from "../src/game/commands.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";

const db = openDatabase(process.argv[2] ?? DEFAULT_DB_PATH);
seedRules(db);
const repo = new Repository(db);
const game = new GameService(repo);
for (const c of SAMPLE_CHARACTERS) if (!repo.findCharacterByName(c.name)) game.createCharacter(c);

const say = (who: string, cmd: string) => {
  const c = repo.findCharacterByName(who)!;
  console.log(`\n${c.playerName} (${c.name}) > ${cmd}`);
  console.log(runCommand(game, c.id, cmd));
};

say("Brunilde", "/scheda");
say("Vex", "/prova furtività vantaggio cd 15");
say("Brunilde", "/ts COS cd 12");
say("Elandor", "/iniziativa");
say("Elandor", "/lancia dardo incantato");
say("Elandor", "/lancia dardo di fuoco ca 13");
say("Sorella Mirta", "/lancia fiamma sacra ts 1");
say("Brunilde", "/danni 9");
say("Sorella Mirta", "/lancia cura ferite @Brunilde");
say("Brunilde", "/tira 4d6kh3");
say("Elandor", "/pe 300");
say("Elandor", "/scheda");

console.log("\n--- Registro di gioco (ultimi 5) ---");
for (const e of repo.recentLog(5).reverse()) console.log(`[${e.kind}] ${e.text}`);
db.close();
