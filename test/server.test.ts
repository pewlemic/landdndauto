// Prova del server vero: HTTP + WebSocket su una porta libera e un database SQLite su file temporaneo.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { seededRng } from "../src/core/dice.js";
import { type Db, openDatabase, seedRules } from "../src/db/database.js";
import { Repository } from "../src/db/repository.js";
import { GameService } from "../src/game/service.js";
import { type App, createApp } from "../src/server/app.js";

let dir: string;
let db: Db;
let app: App;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "land-"));
  db = openDatabase(join(dir, "test.db"));
  seedRules(db);
  app = createApp(new GameService(new Repository(db), seededRng(42)), { messagesPerSecond: 50 });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function http(path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await fetch(`http://${base}${path}`, {
    method: opts.body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Client WebSocket di prova che raccoglie i messaggi e permette di aspettarne uno. */
class Client {
  messages: any[] = [];
  private waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  ws: WebSocket;

  constructor(token: string) {
    this.ws = new WebSocket(`ws://${base}/ws?token=${token}`);
    this.ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      this.messages.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }

  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }

  /** Aspetta il primo messaggio (già arrivato o futuro) che soddisfa la condizione. */
  next(pred: (m: any) => boolean, timeoutMs = 2000): Promise<any> {
    const found = this.messages.find(pred);
    if (found) {
      this.messages.splice(this.messages.indexOf(found), 1);
      return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Nessun messaggio atteso entro il tempo")), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(t);
          this.messages.splice(this.messages.indexOf(m), 1);
          resolve(m);
        },
      });
    });
  }

  close() {
    this.ws.close();
  }
}

// Guerriero Soldato: 27 punti esatti (15+12+14+8+13+10), +2 FOR e +1 COS dal background.
const character = (nome: string) => ({
  nome,
  classe: "guerriero",
  background: "soldato",
  caratteristiche: { FOR: 15, DES: 12, COS: 14, INT: 8, SAG: 13, CAR: 10 },
  aumenti: { FOR: 2, COS: 1 },
  armatura: "cotta-di-maglia",
  scudo: true,
  abilita: ["percezione", "sopravvivenza"],
});

describe("server di chat", () => {
  let masterToken: string;
  let playerToken: string;
  let player2Token: string;
  let roomId: number;
  let charId: number;

  it("registrazione, stanza, invito e personaggio via HTTP", async () => {
    expect((await http("/salute")).body).toEqual({ ok: true });
    const reg = (await http("/api/registrati", { body: { nome: "Master", password: "password1" } })).body;
    expect(reg.user).toMatchObject({ name: "Master", role: "giocatore" });
    masterToken = reg.token;
    expect((await http("/api/stanze", { token: masterToken, body: { nome: "Cripta" } })).status).toBe(403);
    app.chat.accounts.setRole(null, reg.user.id, "master");
    playerToken = (await http("/api/registrati", { body: { nome: "Anna", password: "password1" } })).body.token;
    player2Token = (await http("/api/registrati", { body: { nome: "Bruno", password: "password1" } })).body.token;

    expect((await http("/api/io")).status).toBe(401);
    expect((await http("/api/accedi", { body: { nome: "Anna", password: "no" } })).status).toBe(401);

    const room = await http("/api/stanze", { token: masterToken, body: { nome: "Cripta" } });
    expect(room.status).toBe(201);
    roomId = room.body.id;

    // Senza personaggio non si entra come giocatore.
    const noChar = await http("/api/stanze/entra", { token: playerToken, body: { codice: room.body.inviteCode } });
    expect(noChar.status).toBe(403);
    expect(noChar.body.errore).toMatch(/Crea prima il tuo personaggio/);
    expect((await http("/api/io", { token: playerToken })).body.personaggio).toBeNull();

    const bad = await http("/api/personaggi", { token: playerToken, body: { ...character("Ugo"), abilita: ["arcano"] } });
    expect(bad.status).toBe(400);
    // Regole dell'SRD 5.2 controllate dal server.
    const tooMany = await http("/api/personaggi", { token: playerToken, body: { ...character("Ugo"), caratteristiche: { FOR: 15, DES: 15, COS: 15, INT: 8, SAG: 10, CAR: 8 } } });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.errore).toMatch(/29 punti caratteristica: il massimo è 27/);
    const over15 = await http("/api/personaggi", { token: playerToken, body: { ...character("Ugo"), caratteristiche: { FOR: 16, DES: 8, COS: 8, INT: 8, SAG: 8, CAR: 8 } } });
    expect(over15.body.errore).toMatch(/da 8 a 15/);
    const badBonus = await http("/api/personaggi", { token: playerToken, body: { ...character("Ugo"), aumenti: { FOR: 2, INT: 1 } } });
    expect(badBonus.body.errore).toMatch(/Soldato può aumentare solo/);
    const plate = await http("/api/personaggi", { token: playerToken, body: { ...character("Ugo"), armatura: "armatura-a-piastre" } });
    expect(plate.body.errore).toMatch(/equipaggiamento iniziale/);
    const created = await http("/api/personaggi", { token: playerToken, body: { ...character("Kara"), classeArmatura: 30 } });
    expect(created.status).toBe(201);
    // CA e PF li calcola il server: cotta di maglia 16 + scudo 2; d10 + COS 15 (+2).
    expect(created.body).toMatchObject({
      abilities: { FOR: 17, COS: 15 }, armorClass: 18, maxHp: 12, backgroundId: "soldato", shield: true,
      skillProficiencies: ["atletica", "intimidire", "percezione", "sopravvivenza"],
    });
    charId = created.body.id;
    // Un solo personaggio per account.
    const second = await http("/api/personaggi", { token: playerToken, body: character("Lia") });
    expect(second.status).toBe(403);
    expect(second.body.errore).toMatch(/già un personaggio/);
    await http("/api/personaggi", { token: player2Token, body: character("Bruno il Rosso") });

    const join = await http("/api/stanze/entra", { token: playerToken, body: { codice: room.body.inviteCode } });
    expect(join.body.inviteCode).toBeNull(); // i giocatori non vedono il codice
    await http("/api/stanze/entra", { token: player2Token, body: { codice: room.body.inviteCode } });
    // La scelta del personaggio per stanza non esiste più: si entra sempre con il proprio.
    expect((await http(`/api/stanze/${roomId}/personaggio`, { token: playerToken, body: { personaggio: charId } })).status).toBe(404);

    const me = await http("/api/io", { token: playerToken });
    expect(me.body.personaggio).toMatchObject({ id: charId, name: "Kara" });
    expect(me.body.stanze[0]).toMatchObject({ name: "Cripta", role: "giocatore", inviteCode: null });
    const state = await http(`/api/stanze/${roomId}`, { token: playerToken });
    expect(state.body.membri.map((m: any) => m.characterName)).toEqual([null, "Kara", "Bruno il Rosso"]);
  });

  it("rifiuta il WebSocket senza token valido", async () => {
    const ws = new WebSocket(`ws://${base}/ws?token=sbagliato`);
    const err = await new Promise<Error>((r) => ws.on("error", r));
    expect(err.message).toContain("401");
  });

  it("chat in tempo reale: messaggi, comandi, personaggi aggiornati, tiri segreti e presenza", async () => {
    const master = new Client(masterToken);
    const anna = new Client(playerToken);
    const bruno = new Client(player2Token);
    await Promise.all([master, anna, bruno].map((c) => c.next((m) => m.type === "benvenuto")));

    master.send({ type: "entra", stanza: roomId });
    const state = await master.next((m) => m.type === "stanza");
    expect(state.stanza.ruolo).toBe("master");
    expect(state.stanza.inviteCode).toMatch(/^[A-Z2-9]{6}$/);
    expect(state.personaggi.map((c: any) => c.name)).toEqual(["Kara", "Bruno il Rosso"]);
    expect(state.eventi.map((e: any) => e.text)).toContain("Anna entra nella stanza con Kara");

    anna.send({ type: "entra", stanza: roomId });
    bruno.send({ type: "entra", stanza: roomId });
    await anna.next((m) => m.type === "stanza");
    await bruno.next((m) => m.type === "stanza");
    const presence = await master.next((m) => m.type === "presenza" && m.online.length === 3);
    expect(presence.online).toHaveLength(3);

    // Un messaggio del giocatore arriva a tutti.
    anna.send({ type: "scrivi", stanza: roomId, testo: "Scendo le scale", clientId: "a1" });
    const seenByBruno = await bruno.next((m) => m.type === "evento" && m.evento.text === "Scendo le scale");
    expect(seenByBruno.evento.characterName).toBe("Kara");
    expect(await anna.next((m) => m.type === "inviato" && m.clientId === "a1")).toMatchObject({ nuovo: true });

    // Il master infligge danni: tutti ricevono l'evento e la scheda aggiornata.
    master.send({ type: "scrivi", stanza: roomId, testo: "@Kara /danni 4", clientId: "m1" });
    const dmg = await anna.next((m) => m.type === "evento" && m.evento.input === "@Kara /danni 4");
    expect(dmg.evento.text).toMatch(/^Kara: \d+\/\d+ PF/);
    const sheet = await bruno.next((m) => m.type === "personaggio");
    expect(sheet.personaggio.currentHp).toBe(sheet.personaggio.maxHp - 4);

    expect(await master.next((m) => m.type === "inviato" && m.clientId === "m1")).toMatchObject({ nuovo: true });
    // Lo stesso invio ripetuto (es. dopo una riconnessione) non toglie altri PF.
    master.send({ type: "scrivi", stanza: roomId, testo: "@Kara /danni 4", clientId: "m1" });
    expect(await master.next((m) => m.type === "inviato" && m.clientId === "m1")).toMatchObject({ nuovo: false });
    const row = db.prepare("SELECT current_hp, max_hp FROM characters WHERE id = ?").get(charId) as any;
    expect(row.current_hp).toBe(row.max_hp - 4);

    // Tiro segreto del master: Anna e Bruno non lo ricevono.
    master.send({ type: "scrivi", stanza: roomId, testo: "/segreto 1d20" });
    const secret = await master.next((m) => m.type === "evento" && m.evento.input === "/segreto 1d20");
    master.send({ type: "scrivi", stanza: roomId, testo: "Senti un rumore." });
    await anna.next((m) => m.type === "evento" && m.evento.text === "Senti un rumore.");
    expect(anna.messages.concat(bruno.messages).some((m) => m.evento?.id === secret.evento.id)).toBe(false);

    // Ogni giocatore tira con il suo personaggio.
    bruno.send({ type: "scrivi", stanza: roomId, testo: "/prova atletica" });
    const err = await bruno.next((m) => m.type === "evento" && m.evento.input === "/prova atletica");
    expect(err.evento).toMatchObject({ characterName: "Bruno il Rosso" });
    expect(err.evento.text).toContain("Atletica");

    // "Sta scrivendo..." arriva agli altri.
    anna.send({ type: "scrivendo", stanza: roomId });
    expect(await master.next((m) => m.type === "scrivendo")).toMatchObject({ utente: expect.any(Number) });

    // Messaggi malformati o in stanze altrui danno errore senza chiudere la connessione.
    anna.send({ type: "boh" });
    expect(await anna.next((m) => m.type === "errore")).toMatchObject({ messaggio: "Messaggio non valido" });
    anna.send({ type: "scrivi", stanza: 9999, testo: "ciao" });
    expect((await anna.next((m) => m.type === "errore")).messaggio).toContain("Stanza non trovata");

    // Risincronizzazione: Bruno si riconnette e chiede solo gli eventi persi.
    const lastSeen = Math.max(...bruno.messages.filter((m) => m.type === "evento").map((m) => m.evento.id), err.evento.id);
    bruno.close();
    await master.next((m) => m.type === "presenza" && m.online.length === 2);
    anna.send({ type: "scrivi", stanza: roomId, testo: "Mentre eri via..." });
    await anna.next((m) => m.type === "evento" && m.evento.text === "Mentre eri via...");
    const bruno2 = new Client(player2Token);
    await bruno2.next((m) => m.type === "benvenuto");
    bruno2.send({ type: "entra", stanza: roomId, dopo: lastSeen });
    const resync = await bruno2.next((m) => m.type === "stanza");
    expect(resync.eventi.map((e: any) => e.text)).toEqual(["Mentre eri via..."]);

    // Lo stesso storico è leggibile via HTTP.
    const history = await http(`/api/stanze/${roomId}/eventi`, { token: player2Token });
    expect(history.body.some((e: any) => e.id === secret.evento.id)).toBe(false);
    const masterHistory = await http(`/api/stanze/${roomId}/eventi`, { token: masterToken });
    expect(masterHistory.body.some((e: any) => e.id === secret.evento.id)).toBe(true);

    [master, anna, bruno2].forEach((c) => c.close());
  });

  it("limita chi scrive troppo in fretta", async () => {
    const slow = createApp(new GameService(new Repository(db)), { messagesPerSecond: 1 });
    await new Promise<void>((r) => slow.server.listen(0, "127.0.0.1", r));
    const port = (slow.server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${playerToken}`);
    const got: any[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.on("open", r));
    for (let i = 0; i < 6; i++) ws.send(JSON.stringify({ type: "ping" }));
    await new Promise((r) => setTimeout(r, 200));
    expect(got.filter((m) => m.type === "pong")).toHaveLength(3);
    expect(got.some((m) => m.type === "errore" && /troppo in fretta/.test(m.messaggio))).toBe(true);
    ws.close();
    await slow.close();
  });
});
