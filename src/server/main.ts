// Avvio del server di chat: `npm run server` (variabili PORT e DB_PATH facoltative).
import { DEFAULT_DB_PATH, openDatabase, seedRules } from "../db/database.js";
import { Repository } from "../db/repository.js";
import { GameService } from "../game/service.js";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const dbPath = process.env.DB_PATH ?? DEFAULT_DB_PATH;

const db = openDatabase(dbPath);
seedRules(db);
const app = createApp(new GameService(new Repository(db)));

app.server.listen(port, () => {
  console.log(`Server di Land in ascolto su http://localhost:${port}`);
  console.log(`  database: ${dbPath}`);
  console.log(`  chat di prova nel browser: http://localhost:${port}/`);
  console.log(`  WebSocket: ws://localhost:${port}/ws?token=...`);
});

const stop = async () => {
  console.log("\nChiusura del server...");
  await app.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
