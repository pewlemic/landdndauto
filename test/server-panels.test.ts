// Pannelli di gestione via HTTP e WebSocket: stanze del master, bestiario, stanze e statistiche dell'admin.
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

async function http(path: string, opts: { token?: string; body?: unknown; method?: string } = {}) {
  const res = await fetch(`http://${base}${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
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


async function account(nome: string, role?: "master" | "moderatore" | "admin") {
  const r = (await http("/api/registrati", { body: { nome, password: "password1" } })).body;
  if (role) app.chat.accounts.setRole(null, r.user.id, role);
  return r as { token: string; user: { id: number; name: string } };
}

async function player(nome: string, code: string) {
  const p = await account(nome);
  expect((await http("/api/personaggi", { token: p.token, body: character("Pg " + nome) })).status).toBe(201);
  expect((await http("/api/stanze/entra", { token: p.token, body: { codice: code } })).status).toBe(200);
  return p;
}

describe("pannello del master", () => {
  it("elenca solo le proprie stanze; il giocatore non ha il pannello", async () => {
    const m = await account("Mira", "master");
    const other = await account("Otto", "master");
    const room = (await http("/api/stanze", { token: m.token, body: { nome: "Cripta" } })).body;
    await http("/api/stanze", { token: other.token, body: { nome: "Di Otto" } });
    const g = await player("Gea", room.inviteCode);

    const list = (await http("/api/master/stanze", { token: m.token })).body;
    expect(list.map((r: any) => r.name)).toEqual(["Cripta"]);
    expect(list[0]).toMatchObject({ masterName: "Mira", players: 1, closedAt: null, combat: null });
    expect((await http("/api/master/stanze", { token: g.token })).status).toBe(403);
    // Un altro master non può gestire la mia stanza.
    expect((await http(`/api/master/stanze/${room.id}`, { token: other.token })).status).toBe(403);
    expect((await http(`/api/master/stanze/${room.id}/chiudi`, { token: other.token, body: {} })).status).toBe(403);

    const detail = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body;
    expect(detail.membri.map((x: any) => x.userName)).toEqual(["Mira", "Gea"]);
    expect(detail.personaggi[0].name).toBe("Pg Gea");
  });

  it("bestiario: schede di base, schede proprie, controlli e schieramento nel combattimento", async () => {
    const m = await account("Bea", "master");
    const room = (await http("/api/stanze", { token: m.token, body: { nome: "Bosco" } })).body;
    const g = await player("Ugo", room.inviteCode);

    const base = (await http("/api/master/bestiario", { token: m.token })).body;
    const goblin = base.find((t: any) => t.name === "Goblin");
    expect(goblin).toMatchObject({ hp: "3d6", armorClass: 15, initBonus: 2, mine: false });
    expect((await http("/api/master/bestiario", { token: g.token })).status).toBe(403);
    expect((await http(`/api/master/bestiario/${goblin.id}`, { token: m.token, body: { nome: "Goblin capo" } })).status).toBe(403);

    const bad = await http("/api/master/bestiario", { token: m.token, body: { nome: "Orco x2", pf: "10" } });
    expect(bad.status).toBe(403);
    expect((await http("/api/master/bestiario", { token: m.token, body: { nome: "Orco", pf: "tanti" } })).status).toBe(403);
    const mine = await http("/api/master/bestiario", {
      token: m.token,
      body: { tipo: "png", nome: "Oste Bruno", pf: "9", ca: 11, iniziativa: 1, note: "Sa tutto del villaggio" },
    });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ kind: "png", name: "Oste Bruno", hp: "9", mine: true });
    const edited = await http(`/api/master/bestiario/${mine.body.id}`, { token: m.token, body: { tipo: "png", nome: "Oste Bruno", pf: "12", ca: 11 } });
    expect(edited.body.hp).toBe("12");
    // Le schede di un master non si vedono dagli altri.
    const z = await account("Zeno", "master");
    expect((await http("/api/master/bestiario", { token: z.token })).body.some((t: any) => t.name === "Oste Bruno")).toBe(false);
    expect((await http(`/api/master/bestiario/${mine.body.id}`, { token: z.token, method: "DELETE" })).status).toBe(404);

    const ws = new Client(g.token);
    await ws.next((x) => x.type === "benvenuto");
    ws.send({ type: "entra", stanza: room.id });
    await ws.next((x) => x.type === "stanza");
    const dep = await http(`/api/master/stanze/${room.id}/schiera`, { token: m.token, body: { scheda: goblin.id, quanti: 2 } });
    expect(dep.status).toBe(201);
    expect(dep.body.input).toMatch(/bestiario: Goblin x2/);
    expect((await ws.next((x) => x.type === "evento" && x.evento.kind === "comando")).evento.text).toMatch(/Goblin 1/);
    const state = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body;
    expect(state.combattimento.order.map((c: any) => c.name)).toEqual(expect.arrayContaining(["Goblin 1", "Goblin 2"]));
    const gob = state.combattimento.order.find((c: any) => c.name === "Goblin 1");
    expect(gob.armorClass).toBe(15);
    expect(gob.hp).toBeGreaterThanOrEqual(3);
    expect((await http("/api/master/stanze", { token: m.token })).body[0].combat).toBe("preparazione");
    // Un altro master non schiera nella stanza di Bea.
    expect((await http(`/api/master/stanze/${room.id}/schiera`, { token: z.token, body: { scheda: goblin.id } })).status).toBe(403);

    // Il giocatore allontanato a combattimento in corso esce anche dall'ordine dei turni.
    expect((await http(`/api/stanze/${room.id}/scrivi`, { token: m.token, body: { testo: "/combattimento" } })).status).toBe(201);
    const ugo = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body.combattimento.order.find((c: any) => c.name === "Pg Ugo");
    const before = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body.combattimento;
    expect(before.turnOf).toBe(ugo.id); // con questi dadi tocca proprio a lui
    await http(`/api/master/stanze/${room.id}/espelli`, { token: m.token, body: { utente: g.user.id } });
    const after = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body.combattimento;
    expect(after.order.map((c: any) => c.name)).not.toContain("Pg Ugo");
    expect(after.turnOf).not.toBe(ugo.id);
    expect(after.turnOf).not.toBeNull();

    expect((await http(`/api/master/bestiario/${mine.body.id}`, { token: m.token, method: "DELETE" })).status).toBe(200);
    ws.close();
  });

  it("nuovo codice, rinomina, allontana un giocatore, chiude e riapre la stanza", async () => {
    const m = await account("Rea", "master");
    const room = (await http("/api/stanze", { token: m.token, body: { nome: "Torre" } })).body;
    const g = await player("Ivo", room.inviteCode);
    const g2 = await player("Ada", room.inviteCode);

    const ws = new Client(g.token);
    await ws.next((x) => x.type === "benvenuto");
    ws.send({ type: "entra", stanza: room.id });
    await ws.next((x) => x.type === "stanza");

    const coded = (await http(`/api/master/stanze/${room.id}/codice`, { token: m.token, body: {} })).body;
    expect(coded.inviteCode).not.toBe(room.inviteCode);
    const renamed = (await http(`/api/master/stanze/${room.id}/rinomina`, { token: m.token, body: { nome: "Torre nera" } })).body;
    expect(renamed.name).toBe("Torre nera");
    expect((await ws.next((x) => x.type === "evento" && /Torre nera/.test(x.evento.text))).evento.kind).toBe("sistema");

    const kicked = await http(`/api/master/stanze/${room.id}/espelli`, { token: m.token, body: { utente: g.user.id, motivo: "assente" } });
    expect(kicked.body.players).toBe(1);
    expect((await ws.next((x) => x.type === "uscito")).messaggio).toMatch(/allontanato/);
    expect((await http(`/api/stanze/${room.id}`, { token: g.token })).status).toBe(403);
    // Il vecchio codice non vale più; con il nuovo si rientra.
    expect((await http("/api/stanze/entra", { token: g.token, body: { codice: room.inviteCode } })).status).toBe(404);
    expect((await http("/api/stanze/entra", { token: g.token, body: { codice: coded.inviteCode } })).status).toBe(200);
    expect((await http(`/api/master/stanze/${room.id}/espelli`, { token: m.token, body: { utente: m.user.id } })).status).toBe(403);

    const closed = (await http(`/api/master/stanze/${room.id}/chiudi`, { token: m.token, body: {} })).body;
    expect(closed.closedAt).not.toBeNull();
    const write = await http(`/api/stanze/${room.id}/scrivi`, { token: g2.token, body: { testo: "ciao" } });
    expect(write.status).toBe(403);
    expect(write.body.errore).toMatch(/chiusa/);
    expect((await http(`/api/stanze/${room.id}`, { token: g2.token })).body.stanza.closedAt).not.toBeNull();
    expect((await http(`/api/master/stanze/${room.id}/riapri`, { token: m.token, body: {} })).body.closedAt).toBeNull();
    expect((await http(`/api/stanze/${room.id}/scrivi`, { token: g2.token, body: { testo: "ciao" } })).status).toBe(201);

    const log = (await http(`/api/master/stanze/${room.id}`, { token: m.token })).body.registro;
    expect(log.map((e: any) => e.detail)).toEqual(
      expect.arrayContaining(["chiusa", "riaperta", "nuovo codice d'invito", "allontanato dalla stanza: assente"]),
    );
    ws.close();
  });
});

describe("pannello dell'admin", () => {
  it("vede tutte le stanze e le statistiche; il moderatore no", async () => {
    const adm = await account("Alba", "admin");
    const mod = await account("Moro", "moderatore");
    const m = await account("Nico", "master");
    const room = (await http("/api/stanze", { token: m.token, body: { nome: "Porto" } })).body;
    await player("Pia", room.inviteCode);

    const all = (await http("/api/admin/stanze", { token: adm.token })).body;
    expect(all.find((r: any) => r.id === room.id)).toMatchObject({ masterName: "Nico", players: 1 });
    expect((await http("/api/admin/stanze", { token: mod.token })).status).toBe(403);
    expect((await http("/api/admin/statistiche", { token: mod.token })).status).toBe(403);
    const st = (await http("/api/admin/statistiche", { token: adm.token })).body;
    expect(st.accounts).toBeGreaterThanOrEqual(4);
    expect(st.byRole.admin).toBeGreaterThanOrEqual(1);
    expect(st.rooms.open).toBeGreaterThanOrEqual(1);
    expect(st.characters).toBeGreaterThanOrEqual(1);
  });

  it("gestisce stanze non sue: chiude, cambia master (solo verso un account che può fare il master)", async () => {
    const adm = await account("Bruno", "admin");
    const m = await account("Cleo", "master");
    const m2 = await account("Dario", "master");
    const room = (await http("/api/stanze", { token: m.token, body: { nome: "Miniera" } })).body;
    const g = await player("Elsa", room.inviteCode);

    expect((await http(`/api/master/stanze/${room.id}`, { token: adm.token })).status).toBe(200);
    expect((await http(`/api/master/stanze/${room.id}/master`, { token: m.token, body: { utente: m2.user.id } })).status).toBe(403);
    expect((await http(`/api/master/stanze/${room.id}/master`, { token: adm.token, body: { utente: g.user.id } })).status).toBe(403);
    const moved = (await http(`/api/master/stanze/${room.id}/master`, { token: adm.token, body: { utente: m2.user.id } })).body;
    expect(moved.masterName).toBe("Dario");
    expect((await http("/api/master/stanze", { token: m.token })).body).toEqual([]);
    expect((await http("/api/master/stanze", { token: m2.token })).body.map((r: any) => r.name)).toEqual(["Miniera"]);

    expect((await http(`/api/master/stanze/${room.id}/chiudi`, { token: adm.token, body: {} })).body.closedAt).not.toBeNull();
    const log = (await http(`/api/admin/registro?stanza=${room.id}`, { token: adm.token })).body;
    expect(log[0]).toMatchObject({ roomName: "Miniera", actorName: "Bruno", detail: "chiusa" });
    expect(log.some((e: any) => /nuovo master/.test(e.detail))).toBe(true);
  });
});
