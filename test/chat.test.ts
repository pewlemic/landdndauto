import { beforeEach, describe, expect, it } from "vitest";
import { seededRng } from "../src/core/dice.js";
import { openDatabase, seedRules } from "../src/db/database.js";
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
  const room = chat.createRoom(master, "Taverna");
  roomId = room.id;
  code = room.inviteCode;
  [p1, p2] = [0, 1].map((i) => {
    const u = rooms.register(`Giocatore${i + 1}`, "password1").user;
    const c = game.createCharacter(SAMPLE_CHARACTERS[i]!);
    rooms.setCharacterOwner(c.id, u.id);
    chat.joinByCode(u, code);
    chat.chooseCharacter(u, roomId, c.id);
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
    expect(emitted.map((e) => e.text)).toContain("Giocatore1 gioca con Brunilde");
  });

  it("il codice d'invito non distingue maiuscole e rientrare non duplica il membro", () => {
    chat.joinByCode(p1, code.toLowerCase());
    expect(rooms.members(roomId)).toHaveLength(3);
  });

  it("non si può giocare con il personaggio di un altro né metterlo in due stanze", () => {
    expect(() => chat.chooseCharacter(p1, roomId, charId("Elandor"))).toThrow(/non è tuo/);
    const other = chat.createRoom(master, "Altra stanza");
    chat.joinByCode(p1, other.inviteCode);
    expect(() => chat.chooseCharacter(p1, other.id, charId("Brunilde"))).toThrow(/altra stanza/);
  });

  it("chi non è membro non può scrivere", () => {
    const stranger = rooms.register("Estraneo", "password1").user;
    expect(() => chat.send(stranger, roomId, "ciao")).toThrow(ForbiddenError);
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
