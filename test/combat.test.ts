// Automazioni del combattimento nella chat: iniziativa, turni, timer, effetti, concentrazione, morte.
import { beforeEach, describe, expect, it } from "vitest";
import { seededRng } from "../src/core/dice.js";
import { openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { SAMPLE_CHARACTERS } from "../src/data/sample-characters.js";
import { GameService } from "../src/game/service.js";
import type { Notice } from "../src/server/combat.js";
import { ChatService } from "../src/server/chat.js";
import { RoomRepository, type User } from "../src/server/rooms.js";

let game: GameService;
let rooms: RoomRepository;
let chat: ChatService;
let master: User;
let players: User[];
let roomId: number;
let clock: number;
let notices: Notice[];
let combatChanges: number;

beforeEach(() => {
  const db = openDatabase(":memory:");
  seedRules(db);
  game = new GameService(new Repository(db), seededRng(7));
  rooms = new RoomRepository(db);
  clock = 1_000_000;
  chat = new ChatService(rooms, game, { now: () => clock });
  notices = [];
  combatChanges = 0;
  chat.onNotice((n) => notices.push(n));
  chat.onCombatChange(() => combatChanges++);
  master = rooms.register("Master", "password1").user;
  const room = chat.createRoom(master, "Taverna");
  roomId = room.id;
  players = SAMPLE_CHARACTERS.map((s, i) => {
    const u = rooms.register(`Giocatore${i + 1}`, "password1").user;
    const c = game.createCharacter(s);
    rooms.setCharacterOwner(c.id, u.id);
    chat.joinByCode(u, room.inviteCode);
    chat.chooseCharacter(u, roomId, c.id);
    return u;
  });
});

const say = (u: User, text: string) => chat.send(u, roomId, text).event;
const id = (name: string) => game.repo.findCharacterByName(name)!.id;
const state = (role: "master" | "giocatore" = "master") => chat.combatState(roomId, role);
const turnName = () => {
  const s = state().combattimento!;
  return s.order.find((c) => c.id === s.turnOf)?.name;
};
/** Il giocatore che deve agire ora. */
const current = () => {
  const s = state().combattimento!;
  return s.turnUserId === master.id ? master : players.find((p) => p.id === s.turnUserId)!;
};

describe("iniziativa e turni", () => {
  it("il master aggiunge mostri e avvia: iniziativa per tutti, ordine e primo turno", () => {
    const m = say(master, "/mostro Goblin x2 +2 pf 7 ca 15");
    expect(m.text).toMatch(/Goblin 1 \(7 PF, CA 15\)/);
    expect(m.text).toMatch(/Goblin 2/);
    expect(state().combattimento!.status).toBe("preparazione");

    const e = say(master, "/combattimento");
    expect(e.text).toMatch(/Inizia il combattimento/);
    const s = state().combattimento!;
    expect(s.status).toBe("attivo");
    expect(s.round).toBe(1);
    expect(s.order).toHaveLength(6);
    const inits = s.order.map((c) => c.initiative);
    expect(inits).toEqual([...inits].sort((a, b) => b - a));
    expect(s.turnOf).toBe(s.order[0]!.id);
    expect(e.text).toContain(`tocca a ${s.order[0]!.name}`);
    // "Tocca a te" al giocatore (o al master se il primo è un mostro).
    expect(notices.at(-1)).toMatchObject({ roomId, userIds: [s.turnUserId], title: "⚔️ Tocca a te!" });
    expect(combatChanges).toBeGreaterThan(0);
  });

  it("i giocatori non vedono i PF dei mostri, il master sì", () => {
    say(master, "/mostro Orco pf 15 ca 13");
    say(master, "/combattimento");
    const orcoP = state("giocatore").combattimento!.order.find((c) => c.name === "Orco")!;
    const orcoM = state("master").combattimento!.order.find((c) => c.name === "Orco")!;
    expect(orcoP.hp).toBeNull();
    expect(orcoP.health).toBe("illeso");
    expect(orcoM.hp).toBe(15);
    say(master, "@Orco /danni 10");
    expect(state("giocatore").combattimento!.order.find((c) => c.name === "Orco")!.health).toBe("malconcio");
  });

  it("solo chi è di turno (o il master) può finire il turno; dopo l'ultimo inizia un nuovo round", () => {
    say(master, "/combattimento");
    const s = state().combattimento!;
    const first = current();
    const other = players.find((p) => p.id !== first.id)!;
    expect(say(other, "/fine").text).toMatch(/Non è il tuo turno/);
    expect(say(first, "/fine").text).toContain(`tocca a ${s.order[1]!.name}`);
    for (let i = 0; i < 3; i++) say(master, "/avanti");
    expect(state().combattimento!.round).toBe(2);
    expect(turnName()).toBe(s.order[0]!.name);
  });

  it("i mostri sconfitti escono dai turni e quando sono tutti a terra lo dice", () => {
    say(master, "/mostro Goblin pf 5");
    say(master, "/combattimento");
    const e = say(master, "@Goblin /danni 9");
    expect(e.text).toMatch(/sconfitto/);
    expect(e.text).toMatch(/Tutti i nemici sono sconfitti/);
    for (let i = 0; i < 5; i++) expect(turnName()).not.toBe("Goblin"), say(master, "/avanti");
  });

  it("gli incantesimi colpiscono i mostri con la loro CA e tolgono PF", () => {
    say(master, "/mostro Goblin pf 30 ca 5");
    say(master, "/combattimento");
    const e = say(players[1]!, "/lancia dardo incantato @Goblin");
    expect(e.text).toMatch(/Elandor lancia Dardo Incantato su Goblin/);
    expect(e.text).toMatch(/Goblin subisce \d+ danni/);
    expect(state().combattimento!.order.find((c) => c.name === "Goblin")!.hp).toBeLessThan(30);
  });

  it("/termina chiude il combattimento e toglie gli effetti a tempo", () => {
    say(master, "/combattimento");
    say(master, "/effetto avvelenato 10 round @Vex");
    say(master, "/effetto Maledetto @Brunilde");
    expect(say(master, "/termina").text).toMatch(/finisce dopo 1 round/);
    expect(state().combattimento).toBeNull();
    expect(state().effetti.map((e) => e.name)).toEqual(["Maledetto"]);
  });

  it("i comandi del master restano del master e gli errori sono privati", () => {
    const e = say(players[0]!, "/combattimento");
    expect(e.text).toMatch(/solo il master/);
    expect(e.visibleTo).toBe(players[0]!.id);
    expect(say(master, "/avanti").visibleTo).toBe(master.id);
  });
});

describe("timer del turno", () => {
  it("promemoria a metà tempo, avviso a tempo scaduto e turno saltato con 'salta'", () => {
    say(master, "/timer 2m salta");
    say(master, "/combattimento");
    const first = turnName();
    const who = state().combattimento!.turnUserId;
    expect(state().combattimento!.timer).toMatchObject({ seconds: 120, autoSkip: true });

    notices.length = 0;
    clock += 30_000;
    expect(chat.tick()).toHaveLength(0);
    clock += 31_000;
    const half = chat.tick();
    expect(half[0]!.text).toMatch(/è ancora il tuo turno: restano 59 s/);
    expect(notices).toEqual([expect.objectContaining({ userIds: [who], title: "⏳ È ancora il tuo turno" })]);
    expect(chat.tick()).toHaveLength(0); // il promemoria non si ripete

    clock += 60_000;
    const end = chat.tick();
    expect(end[0]!.text).toMatch(new RegExp(`Tempo scaduto per il turno di ${first}`));
    expect(turnName()).not.toBe(first);
  });

  it("senza 'salta' avvisa soltanto", () => {
    say(master, "/timer 30s");
    say(master, "/combattimento");
    const first = turnName();
    clock += 31_000;
    const ev = chat.tick();
    expect(ev.at(-1)!.text).toMatch(/master può passare/);
    expect(turnName()).toBe(first);
    expect(say(master, "/timer off").text).toMatch(/disattivato/);
  });
});

describe("effetti a durata", () => {
  it("un effetto di 2 round finisce all'inizio del turno di chi lo ha (dopo 2 suoi turni)", () => {
    say(master, "/combattimento");
    const e = say(master, "/effetto avvelenato 2 round @Vex");
    expect(e.text).toMatch(/Vex: Avvelenato per 2 round — Svantaggio/);
    const text: string[] = [];
    for (let i = 0; i < 12 && state().effetti.length; i++) text.push(say(master, "/avanti").text);
    expect(text.join("\n")).toMatch(/Finisce Avvelenato su Vex/);
    expect(state().combattimento!.round).toBe(3);
    expect(turnName()).toBe("Vex");
  });

  it("le condizioni cambiano i tiri in automatico", () => {
    say(master, "/effetto avvelenato @Vex");
    const r = say(players[3]!, "/prova furtività");
    expect(r.text).toMatch(/svantaggio/);
    expect(r.text).toMatch(/\[Avvelenato\]/);
    say(players[3]!, "/rimuovi avvelenato");
    expect(say(players[3]!, "/prova furtività").text).not.toMatch(/Avvelenato/);
  });

  it("Benedizione: +1d4 ai TS, con concentrazione della chierica", () => {
    const cast = say(players[2]!, "/lancia benedizione @Brunilde");
    expect(cast.text).toMatch(/Brunilde: Benedizione per 1 minuto \(concentrazione di Sorella Mirta\)/);
    expect(say(players[0]!, "/ts DES").text).toMatch(/\[Benedizione: \+\d \(1d4\)\]/);
    const eff = state().effetti.find((e) => e.name === "Benedizione")!;
    expect(eff).toMatchObject({ concentration: true, casterName: "Sorella Mirta", roundsLeft: 10 });
  });

  it("un effetto paralizzato fa fallire i TS su DES", () => {
    say(master, "/effetto paralizzato @Vex");
    expect(say(players[3]!, "/ts DES cd 1").text).toMatch(/fallito in automatico \(Paralizzato\)/);
  });

  it("Blocca Persone: se il TS fallisce il bersaglio resta paralizzato", () => {
    const u = rooms.register("Maga", "password1").user;
    const c = game.createCharacter({
      name: "Morgana", playerName: "Maga", classId: "mago", level: 3,
      abilities: { FOR: 8, DES: 14, COS: 14, INT: 20, SAG: 12, CAR: 10 }, armorClass: 12,
      skillProficiencies: [], knownSpells: ["blocca-persone"],
    });
    rooms.setCharacterOwner(c.id, u.id);
    chat.joinByCode(u, rooms.getRoom(roomId).inviteCode);
    chat.chooseCharacter(u, roomId, c.id);
    say(master, "/mostro Bandito pf 11");
    let paralyzed = false;
    for (let i = 0; i < 3 && !paralyzed; i++) {
      const e = say(u, "/lancia blocca persone ts -5 @Bandito");
      paralyzed = /Bandito: Paralizzato/.test(e.text);
      if (!paralyzed) expect(e.text).toMatch(/superato/);
    }
    expect(paralyzed).toBe(true);
    expect(state().effetti.find((e) => e.targetName === "Bandito")).toMatchObject({ name: "Paralizzato", concentration: true });
  });

  it("un nuovo incantesimo a concentrazione fa finire il precedente", () => {
    say(master, "@Sorella Mirta /effetto Scudo della fede 10 conc @Brunilde");
    const e = say(players[2]!, "/lancia benedizione @Vex");
    expect(e.text).toMatch(/Sorella Mirta smette di concentrarsi su Scudo della fede/);
    expect(state().effetti.map((x) => x.name)).toEqual(["Benedizione"]);
  });

  it("chi si concentra e subisce danni tira su COS; a 0 PF perde la concentrazione ed è privo di sensi", () => {
    say(players[2]!, "/lancia benedizione @Brunilde");
    const hit = say(master, "@Sorella Mirta /danni 1");
    expect(hit.text).toMatch(/Concentrazione: Sorella Mirta: Tiro salvezza su COS .* contro CD 10/);
    if (/perde la concentrazione/.test(hit.text)) say(players[2]!, "/lancia benedizione @Brunilde");
    const down = say(master, "@Sorella Mirta /danni 50");
    expect(down.text).toMatch(/a terra: finisce Benedizione/);
    expect(down.text).toMatch(/privo di sensi/);
    expect(state().effetti.map((x) => [x.targetName, x.name])).toEqual([["Sorella Mirta", "Privo di sensi"]]);
    expect(say(master, "@Sorella Mirta /cura 3").text).toMatch(/riprende i sensi/);
    expect(state().effetti).toEqual([]);
  });

  it("gli effetti creati fuori dal combattimento iniziano a scorrere quando inizia", () => {
    say(master, "/effetto spaventato 1 round @Brunilde");
    expect(state().effetti[0]!.roundsLeft).toBe(1);
    say(master, "/combattimento");
    const lines: string[] = [];
    for (let i = 0; i < 8 && state().effetti.length; i++) lines.push(say(master, "/avanti").text);
    expect(lines.join("\n")).toMatch(/Finisce Spaventato su Brunilde/);
  });
});

describe("tiri salvezza contro la morte", () => {
  it("al suo turno un personaggio a 0 PF tira in automatico e il turno passa", () => {
    say(master, "/combattimento");
    const order = state().combattimento!.order;
    const victim = order[1]!; // il secondo in ordine
    say(master, `@${victim.name} /danni 99`);
    const e = say(master, "/avanti");
    expect(e.text).toMatch(new RegExp(`${victim.name} è a terra e tira contro la morte`));
    expect(turnName()).not.toBe(victim.name);
    const saves = state().combattimento!.order.find((c) => c.id === victim.id)!.deathSaves;
    expect(saves.successes + saves.failures).toBeGreaterThan(0);
    // Dopo abbastanza round finisce stabile, morto o di nuovo in piedi.
    for (let i = 0; i < 40; i++) say(master, "/avanti");
    const after = state().combattimento!.order.find((c) => c.id === victim.id)!;
    const hp = game.repo.getCharacter(after.characterId!).currentHp;
    expect(after.out !== null || hp > 0).toBe(true);
  });
});

describe("persistenza", () => {
  it("il combattimento è nel database e riprende con un nuovo ChatService", () => {
    say(master, "/mostro Goblin pf 7");
    say(master, "/combattimento");
    say(master, "/avanti");
    const before = state().combattimento!;
    const again = new ChatService(rooms, game, { now: () => clock });
    expect(again.combatState(roomId, "master").combattimento).toEqual(before);
    expect(id("Vex")).toBeGreaterThan(0);
  });
});
