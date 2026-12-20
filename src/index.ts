// Punto di ingresso pubblico del nucleo di gioco.
export * from "./core/types.js";
export * from "./core/dice.js";
export * from "./core/rules.js";
export { openDatabase, seedRules, migrate, transaction, DEFAULT_DB_PATH, type Db } from "./db/database.js";
export { Repository, NotFoundError, slug } from "./db/repository.js";
export { GameService } from "./game/service.js";
export { runCommand, HELP } from "./game/commands.js";
