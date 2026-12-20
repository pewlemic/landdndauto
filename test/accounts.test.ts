// Livelli di account, permessi singoli e sospensioni.
import { beforeEach, describe, expect, it } from "vitest";
import { seededRng } from "../src/core/dice.js";
import { openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";
import { GameService } from "../src/game/service.js";
import { ChatService } from "../src/server/chat.js";
import { ForbiddenError, RoomRepository, type User } from "../src/server/rooms.js";
import { effectivePermissions, hasPermission, permissionsOfRole } from "../src/shared/permissions.js";

let rooms: RoomRepository;
let chat: ChatService;
let clock: number;
let admin: User, mod: User, master: User, anna: User, bruno: User;

beforeEach(() => {
  const db = openDatabase(":memory:");
  seedRules(db);
  clock = Date.parse("2026-12-20T12:00:00Z");
  rooms = new RoomRepository(db, () => clock);
  chat = new ChatService(rooms, new GameService(new Repository(db), seededRng(1)), { now: () => clock });
  const reg = (name: string) => rooms.register(name, "password1").user;
  [admin, mod, master, anna, bruno] = ["Admin", "Moderatore", "Master", "Anna", "Bruno"].map(reg) as [User, User, User, User, User];
  chat.accounts.setRole(null, admin.id, "admin");
  chat.accounts.setRole(admin.id, mod.id, "moderatore");
  chat.accounts.setRole(admin.id, master.id, "master");
});

describe("permessi dei livelli", () => {
  it("ogni livello ha i permessi di quelli sotto più i suoi", () => {
    expect(permissionsOfRole("giocatore")).toContain("gioco.gioca");
    expect(permissionsOfRole("giocatore")).not.toContain("stanze.crea");
    expect(permissionsOfRole("master")).toEqual(expect.arrayContaining(["gioco.gioca", "stanze.crea"]));
    expect(permissionsOfRole("moderatore")).toEqual(expect.arrayContaining(["stanze.crea", "utenti.sospendi"]));
    expect(permissionsOfRole("moderatore")).not.toContain("utenti.ruoli");
    expect(permissionsOfRole("admin")).toContain("utenti.ruoli");
  });

  it("le eccezioni aggiungono o tolgono un permesso al livello", () => {
    const p = effectivePermissions("giocatore", { "stanze.crea": true, "bacheche.scrivi": false });
    expect(p).toContain("stanze.crea");
    expect(p).not.toContain("bacheche.scrivi");
  });

  it("hasPermission (usato da pagina e app) legge i permessi dell'utente", () => {
    expect(hasPermission(anna, "gioco.gioca")).toBe(true);
    expect(hasPermission(anna, "stanze.crea")).toBe(false);
    expect(hasPermission(null, "gioco.gioca")).toBe(false);
  });

  it("i nuovi account sono giocatori e l'utente porta con sé livello e permessi", () => {
    expect(anna).toMatchObject({ role: "giocatore" });
    expect(anna.permissions).toContain("gioco.gioca");
    expect(rooms.getUser(admin.id).role).toBe("admin");
  });
});

describe("funzioni sbloccate dal livello", () => {
  it("solo dal livello master in su si aprono stanze", () => {
    expect(() => chat.createRoom(anna, "Mia")).toThrow(ForbiddenError);
    expect(chat.createRoom(master, "Taverna").name).toBe("Taverna");
    expect(chat.createRoom(admin, "Sala").name).toBe("Sala");
  });

  it("un permesso concesso a un giocatore vale subito; uno tolto blocca la funzione", () => {
    chat.accounts.setPermission(admin.id, anna.id, "stanze.crea", true);
    expect(chat.createRoom(anna, "Di Anna").name).toBe("Di Anna");
    chat.accounts.setPermission(admin.id, anna.id, "stanze.crea", null);
    expect(() => chat.createRoom(anna, "Altra")).toThrow(/non può farlo/);

    chat.accounts.setPermission(admin.id, bruno.id, "gioco.gioca", false);
    expect(() => chat.createCharacter(bruno, SAMPLE_CHARACTERS[0]!)).toThrow(/non può farlo/);
  });

  it("i membri della stanza mostrano il livello dell'account", () => {
    const room = chat.createRoom(master, "Taverna");
    chat.createCharacter(anna, SAMPLE_CHARACTERS[0]!);
    chat.joinByCode(anna, room.inviteCode);
    expect(rooms.members(room.id).map((m) => [m.userName, m.role, m.accountRole])).toEqual([
      ["Master", "master", "master"],
      ["Anna", "giocatore", "giocatore"],
    ]);
  });
});

describe("cambio di livello", () => {
  it("solo chi ha utenti.ruoli cambia i livelli", () => {
    expect(() => chat.accounts.setRole(mod.id, anna.id, "master")).toThrow(ForbiddenError);
    expect(() => chat.accounts.setRole(anna.id, bruno.id, "master")).toThrow(ForbiddenError);
    expect(chat.accounts.setRole(admin.id, anna.id, "master").role).toBe("master");
  });

  it("nessuno cambia il proprio account, l'admin può agire sugli altri admin", () => {
    expect(() => chat.accounts.setRole(admin.id, admin.id, "giocatore")).toThrow(/tuo stesso account/);
    chat.accounts.setRole(admin.id, anna.id, "admin");
    expect(chat.accounts.setRole(anna.id, admin.id, "moderatore").role).toBe("moderatore");
  });

  it("un non admin con il permesso singolo può dare solo livelli sotto il suo, a chi è sotto di lui", () => {
    chat.accounts.setPermission(admin.id, mod.id, "utenti.ruoli", true);
    expect(chat.accounts.setRole(mod.id, anna.id, "master").role).toBe("master");
    expect(() => chat.accounts.setRole(mod.id, bruno.id, "moderatore")).toThrow(/inferiori al tuo/);
    expect(() => chat.accounts.setRole(mod.id, admin.id, "giocatore")).toThrow(/livello Admin/);
  });

  it("ogni azione finisce nel registro", () => {
    chat.accounts.setRole(admin.id, anna.id, "master");
    chat.accounts.suspend(mod.id, bruno.id, { days: 1, reason: "spam" });
    const log = chat.accounts.log(mod.id);
    expect(log[0]).toMatchObject({ actorName: "Moderatore", targetName: "Bruno", action: "sospensione", detail: "per 1 giorni: spam" });
    expect(log[1]).toMatchObject({ actorName: "Admin", targetName: "Anna", action: "ruolo", detail: "Giocatore → Master" });
    expect(() => chat.accounts.log(anna.id)).toThrow(ForbiddenError);
  });
});

describe("sospensioni", () => {
  it("il moderatore sospende i livelli sotto il suo, non i pari o i superiori", () => {
    expect(() => chat.accounts.suspend(anna.id, bruno.id, { days: 1 })).toThrow(ForbiddenError);
    expect(() => chat.accounts.suspend(mod.id, admin.id, { days: 1 })).toThrow(ForbiddenError);
    expect(chat.accounts.suspend(mod.id, master.id, { days: 1 }).suspended).not.toBeNull();
  });

  it("l'account sospeso non entra e i suoi token non valgono più; alla scadenza torna attivo", () => {
    const { token } = rooms.login("Anna", "password1");
    chat.accounts.suspend(mod.id, anna.id, { days: 3, reason: "linguaggio" });
    expect(rooms.userForToken(token)).toBeNull();
    expect(() => rooms.login("Anna", "password1")).toThrow(/Account sospeso fino al .*: linguaggio/);
    clock += 3 * 86_400_000 + 1000;
    expect(rooms.login("Anna", "password1").user.name).toBe("Anna");
    expect(chat.accounts.summary(anna.id).suspended).toBeNull();
  });

  it("a tempo indeterminato finché non viene riattivato", () => {
    chat.accounts.suspend(mod.id, anna.id, { days: null });
    clock += 1000 * 86_400_000;
    expect(() => rooms.login("Anna", "password1")).toThrow(/a tempo indeterminato/);
    expect(chat.accounts.list(mod.id).find((u) => u.id === anna.id)?.suspended).toEqual({ until: null, reason: null });
    chat.accounts.reactivate(mod.id, anna.id);
    expect(rooms.login("Anna", "password1").user.name).toBe("Anna");
  });
});
