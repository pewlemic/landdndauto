import { beforeEach, describe, expect, it } from "vitest";
import { seededRng } from "../src/core/dice.js";
import { DatabaseSync } from "node:sqlite";
import { migrate, openDatabase, seedRules } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/schema.js";
import { Repository } from "../src/db/repository.js";
import { GameService } from "../src/game/service.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";
import { ChatService } from "../src/server/chat.js";
import { AuthError, ForbiddenError, type RoomEvent, RoomRepository, type User } from "../src/server/rooms.js";

let rooms: RoomRepository;
let game: GameService;
let chat: ChatService;
let master: User;
let p1: User; // Brunilde
let p2: User; // Elandor
let roomId: number;
let code: string;
const emitted: RoomEvent[] = [];

beforeEach(() => {
  const db = openDatabase(":memory:");
  seedRules(db);
  game = new GameService(new Repository(db), seededRng(7));
  rooms = new RoomRepository(db);
  chat = new ChatService(rooms, game);
  emitted.length = 0;
  chat.subscribe((e) => emitted.push(e));

  master = rooms.register("Master", "password1").user;
  chat.accounts.setRole(null, master.id, "master");
  const room = chat.createRoom(master, "Taverna");
  roomId = room.id;
  code = room.inviteCode;
  [p1, p2] = [0, 1].map((i) => {
    const u = rooms.register(`Giocatore${i + 1}`, "password1").user;
    chat.createCharacter(u, SAMPLE_CHARACTERS[i]!);
    chat.joinByCode(u, code);
    return u;
  }) as [User, User];
});

const charId = (name: string) => game.repo.findCharacterByName(name)!.id;

describe("utenti", () => {
  it("registra, accede e riconosce il token", () => {
    const { token } = rooms.login("giocatore1", "password1");
    expect(rooms.userForToken(token)).toEqual(p1);
    rooms.logout(token);
    expect(rooms.userForToken(token)).toBeNull();
  });

  it("rifiuta password errate, nomi doppi e password corte", () => {
    expect(() => rooms.login("Master", "sbagliata")).toThrow(AuthError);
    expect(() => rooms.register("master", "password1")).toThrow(/già usato/);
    expect(() => rooms.register("Nuovo", "corta")).toThrow(/8 caratteri/);
  });

  it("non salva né password né token in chiaro", () => {
    const { token } = rooms.login("Master", "password1");
    const dump = JSON.stringify(rooms.db.prepare("SELECT * FROM users, auth_tokens").all());
    expect(dump).not.toContain("password1");
    expect(dump).not.toContain(token);
  });
});

describe("stanze", () => {
  it("il creatore è master, gli altri entrano con il codice d'invito", () => {
    const members = rooms.members(roomId).map((m) => [m.userName, m.role, m.characterName]);
    expect(members[0]).toEqual(["Master", "master", null]);
    expect(members.slice(1)).toEqual(
      expect.arrayContaining([
        ["Giocatore1", "giocatore", "Brunilde"],
        ["Giocatore2", "giocatore", "Elandor"],
      ]),
    );
    expect(emitted.map((e) => e.text)).toContain("Giocatore1 entra nella stanza con Brunilde");
  });

  it("il codice d'invito non distingue maiuscole e rientrare non duplica il membro", () => {
    chat.joinByCode(p1, code.toLowerCase());
    expect(rooms.members(roomId)).toHaveLength(3);
  });

  it("un solo personaggio per account, in una sola stanza alla volta", () => {
    expect(() => chat.createCharacter(p1, SAMPLE_CHARACTERS[3]!)).toThrow(/già un personaggio/);
    expect(chat.characterOf(p1)?.name).toBe("Brunilde");
    expect(() => rooms.setCharacterOwner(charId("Elandor"), p1.id)).toThrow(/già un personaggio/);

    const other = chat.createRoom(master, "Altra stanza");
    expect(() => chat.joinByCode(p1, other.inviteCode)).toThrow(/già nella stanza "Taverna"/);
    expect(rooms.member(other.id, p1.id)).toBeUndefined();
    chat.leave(p1, roomId);
    chat.joinByCode(p1, other.inviteCode);
    expect(rooms.member(other.id, p1.id)?.characterName).toBe("Brunilde");
  });

  it("senza personaggio non si entra come giocatore, il master invece non ne ha bisogno", () => {
    const nuovo = rooms.register("Nuovo", "password1").user;
    expect(chat.characterOf(nuovo)).toBeNull();
    expect(() => chat.joinByCode(nuovo, code)).toThrow(/Crea prima il tuo personaggio/);
    expect(() => chat.createRoom(nuovo, "Mia stanza")).toThrow(/non può farlo/); // un giocatore non apre stanze
    chat.accounts.setRole(null, nuovo.id, "master");
    const room = chat.createRoom(nuovo, "Mia stanza");
    expect(rooms.member(room.id, nuovo.id)).toMatchObject({ role: "master", characterId: null });
    chat.createCharacter(nuovo, SAMPLE_CHARACTERS[3]!);
    chat.joinByCode(nuovo, code);
    expect(rooms.member(roomId, nuovo.id)?.characterName).toBe("Vex");
  });

  it("chi non è membro non può scrivere", () => {
    const stranger = rooms.register("Estraneo", "password1").user;
    expect(() => chat.send(stranger, roomId, "ciao")).toThrow(ForbiddenError);
  });
});

describe("migrazione a un personaggio per account", () => {
  it("su un database vecchio tiene il primo personaggio di ogni utente e libera gli altri", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    for (let v = 0; v < 3; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 3");
    // Dati scritti con lo schema di allora (SQL a mano: il codice di oggi usa le colonne nuove).
    db.exec(`INSERT INTO classes (id, name, hit_die, primary_ability, saving_throws, skill_choices, skill_count, caster_type)
             VALUES ('guerriero', 'Guerriero', 10, 'FOR', '[]', '[]', 2, 'nessuno')`);
    const oldChar = (name: string) =>
      ({ id: Number(db.prepare(`INSERT INTO characters (name, player_name, class_id, str, dex, con, int, wis, cha, max_hp, current_hp, armor_class)
                                VALUES (?, 'x', 'guerriero', 10, 10, 10, 10, 10, 10, 10, 10, 10)`).run(name).lastInsertRowid) });
    const r = new RoomRepository(db);
    const oldUser = (name: string) =>
      ({ id: Number(db.prepare("INSERT INTO users (name, password_hash) VALUES (?, 'x:y')").run(name).lastInsertRowid) });
    const m = oldUser("Master");
    const oldAnna = oldUser("Anna");
    const code = "VECCHIA1";
    const room = { id: Number(db.prepare("INSERT INTO rooms (name, invite_code, created_by) VALUES ('Vecchia', ?, ?)").run(code, m.id).lastInsertRowid) };
    db.prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'master')").run(room.id, m.id);
    const [a, b] = [oldChar("Brunilde"), oldChar("Elandor")];
    db.prepare("UPDATE characters SET owner_user_id = ?").run(oldAnna.id); // due personaggi allo stesso utente
    db.prepare("INSERT INTO room_members (room_id, user_id, role) VALUES (?, ?, 'giocatore')").run(room.id, oldAnna.id);
    db.prepare("UPDATE room_members SET character_id = ? WHERE user_id = ?").run(b!.id, oldAnna.id); // giocava il secondo

    migrate(db);
    seedRules(db);
    const u = r.getUser(oldAnna.id);
    // Chi aveva aperto una stanza diventa master (e continua a poterne aprire), gli altri giocatori.
    expect(r.getUser(m.id).role).toBe("master");
    expect(u.role).toBe("giocatore");
    expect(r.characterOf(u.id)).toBe(a!.id);
    expect(r.characterOwner(b!.id)).toBeNull();
    expect(r.member(room.id, u.id)?.characterId).toBeNull();
    // Rientrando con il codice si siede con il suo unico personaggio.
    const c = new ChatService(r, new GameService(new Repository(db), seededRng(1)));
    c.joinByCode(u, code);
    expect(r.member(room.id, u.id)?.characterName).toBe("Brunilde");
    db.close();
  });
});

describe("messaggi e comandi", () => {
  it("i messaggi dei giocatori parlano come il personaggio, quelli del master sono narrazione", () => {
    const a = chat.send(p1, roomId, "Apro la porta").event;
    expect(a).toMatchObject({ kind: "messaggio", characterName: "Brunilde", userName: "Giocatore1", visibleTo: null });
    const b = chat.send(master, roomId, "La porta cigola.").event;
    expect(b).toMatchObject({ kind: "narrazione", characterId: null });
  });

  it("esegue i comandi sul server con il personaggio del giocatore", () => {
    const r = chat.send(p1, roomId, "/prova atletica cd 10");
    expect(r.event).toMatchObject({ kind: "comando", input: "/prova atletica cd 10", characterName: "Brunilde", visibleTo: null });
    expect(r.event.text).toContain("Atletica");
    expect(emitted.at(-1)).toEqual(r.event);
  });

  it("segnala i personaggi cambiati da un comando", () => {
    const r = chat.send(p2, roomId, "/lancia dardo incantato @Brunilde");
    expect(r.changed.map((c) => c.name).sort()).toEqual(["Brunilde", "Elandor"]); // PF di Brunilde, slot di Elandor
    expect(game.repo.getCharacter(charId("Brunilde")).currentHp).toBeLessThan(game.repo.getCharacter(charId("Brunilde")).maxHp);
  });

  it("i bersagli @Nome devono essere nella stanza", () => {
    game.createCharacter(SAMPLE_CHARACTERS[3]!); // Vex esiste ma non è nella stanza
    const r = chat.send(p2, roomId, "/lancia dardo incantato @Vex");
    expect(r.event.text).toContain("Nessun personaggio chiamato Vex");
    expect(r.event.visibleTo).toBe(p2.id);
  });

  it("/pe e /riposo sono solo del master, che agisce con @Nome /comando", () => {
    expect(chat.send(p1, roomId, "/pe 300").event.text).toContain("solo il master");
    expect(game.repo.getCharacter(charId("Brunilde")).xp).toBe(0);

    const r = chat.send(master, roomId, "@Brunilde /pe 300");
    expect(r.event).toMatchObject({ kind: "comando", characterName: "Brunilde", visibleTo: null });
    expect(r.event.text).toContain("Sale al livello 2");
    expect(r.changed[0]).toMatchObject({ name: "Brunilde", level: 2 });

    expect(chat.send(master, roomId, "@Nessuno /pe 10").event.visibleTo).toBe(master.id);
  });

  it("il master tira senza personaggio; /segreto è visibile solo a chi tira (e al master)", () => {
    expect(chat.send(master, roomId, "/tira 1d20+5").event.visibleTo).toBeNull();
    const secretMaster = chat.send(master, roomId, "/segreto 1d20").event;
    expect(secretMaster.visibleTo).toBe(master.id);
    expect(secretMaster.text.startsWith("🔒")).toBe(true);
    const secretPlayer = chat.send(p1, roomId, "/segreto 1d6").event;
    expect(secretPlayer.visibleTo).toBe(p1.id);

    const forP2 = rooms.eventsFor(roomId, p2.id).map((e) => e.id);
    expect(forP2).not.toContain(secretMaster.id);
    expect(forP2).not.toContain(secretPlayer.id);
    const forMaster = rooms.eventsFor(roomId, master.id).map((e) => e.id);
    expect(forMaster).toEqual(expect.arrayContaining([secretMaster.id, secretPlayer.id]));
    expect(rooms.eventsFor(roomId, p1.id).map((e) => e.id)).toContain(secretPlayer.id);
  });

  it("gli errori dei comandi restano privati", () => {
    const r = chat.send(p1, roomId, "/tira 2x");
    expect(r.event.text).toMatch(/^⚠️/);
    expect(r.event.visibleTo).toBe(p1.id);
    expect(chat.send(p1, roomId, "/volo").event.visibleTo).toBe(p1.id);
  });

  it("uno stesso clientId non esegue due volte il comando", () => {
    const first = chat.send(master, roomId, "@Brunilde /danni 5", "abc");
    const again = chat.send(master, roomId, "@Brunilde /danni 5", "abc");
    expect(again.isNew).toBe(false);
    expect(again.event.id).toBe(first.event.id);
    const b = game.repo.getCharacter(charId("Brunilde"));
    expect(b.currentHp).toBe(b.maxHp - 5);
  });

  it("rifiuta messaggi vuoti o troppo lunghi", () => {
    expect(() => chat.send(p1, roomId, "   ")).toThrow(/vuoto/);
    expect(() => chat.send(p1, roomId, "a".repeat(2001))).toThrow(/troppo lungo/);
  });

  it("risincronizza con gli eventi dopo un certo id", () => {
    const a = chat.send(p1, roomId, "uno").event;
    chat.send(p1, roomId, "due");
    chat.send(p1, roomId, "tre");
    expect(rooms.eventsFor(roomId, p2.id, { afterId: a.id }).map((e) => e.text)).toEqual(["due", "tre"]);
    expect(rooms.eventsFor(roomId, p2.id, { limit: 2 }).map((e) => e.text)).toEqual(["due", "tre"]);
  });
});
