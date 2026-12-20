// Gestione degli account via HTTP e WebSocket: livelli, permessi, sospensioni.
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

describe("gestione account sul server", () => {
  it("GET /api/permessi elenca livelli e permessi; /api/io dice livello e permessi dell'utente", async () => {
    const p = (await http("/api/permessi")).body;
    expect(p.livelli.map((l: any) => l.id)).toEqual(["giocatore", "master", "moderatore", "admin"]);
    expect(p.permessi["stanze.crea"]).toMatch(/stanze/);
    const { token } = (await http("/api/registrati", { body: { nome: "Lia", password: "password1" } })).body;
    const io = (await http("/api/io", { token })).body;
    expect(io.utente).toMatchObject({ name: "Lia", role: "giocatore" });
    expect(io.utente.permissions).toContain("gioco.gioca");
  });

  it("l'admin cambia livello e permessi; il giocatore non vede la gestione; la connessione aperta si aggiorna", async () => {
    const adm = (await http("/api/registrati", { body: { nome: "Capo", password: "password1" } })).body;
    app.chat.accounts.setRole(null, adm.user.id, "admin");
    const gio = (await http("/api/registrati", { body: { nome: "Gino", password: "password1" } })).body;

    expect((await http("/api/admin/utenti", { token: gio.token })).status).toBe(403);
    const list = (await http("/api/admin/utenti", { token: adm.token })).body;
    expect(list.find((u: any) => u.name === "Gino")).toMatchObject({ role: "giocatore", suspended: null });

    const ws = new Client(gio.token);
    await ws.next((m) => m.type === "benvenuto");
    const res = await http(`/api/admin/utenti/${gio.user.id}/ruolo`, { token: adm.token, body: { ruolo: "master" } });
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("master");
    expect((await ws.next((m) => m.type === "account")).utente.role).toBe("master");
    expect((await http("/api/stanze", { token: gio.token, body: { nome: "Di Gino" } })).status).toBe(201);

    const perm = await http(`/api/admin/utenti/${gio.user.id}/permessi`, { token: adm.token, body: { permesso: "stanze.crea", concesso: false } });
    expect(perm.body.overrides).toEqual({ "stanze.crea": false });
    expect((await http("/api/stanze", { token: gio.token, body: { nome: "Altra" } })).status).toBe(403);
    expect((await http(`/api/admin/utenti/${gio.user.id}/ruolo`, { token: adm.token, body: { ruolo: "re" } })).status).toBe(400);
    expect((await http(`/api/admin/utenti/${adm.user.id}/ruolo`, { token: adm.token, body: { ruolo: "giocatore" } })).status).toBe(403);
    const detail = (await http(`/api/admin/utenti/${gio.user.id}`, { token: adm.token })).body;
    expect(detail.registro.map((r: any) => r.action)).toEqual(["permesso", "ruolo"]);
    ws.close();
  });

  it("la sospensione chiude le connessioni, blocca l'accesso e la riattivazione lo ridà", async () => {
    const mod = (await http("/api/registrati", { body: { nome: "Mod", password: "password1" } })).body;
    app.chat.accounts.setRole(null, mod.user.id, "moderatore");
    const tro = (await http("/api/registrati", { body: { nome: "Troll", password: "password1" } })).body;
    const ws = new Client(tro.token);
    await ws.next((m) => m.type === "benvenuto");
    const closed = new Promise<number>((r) => ws.ws.on("close", (code) => r(code)));

    const s = await http(`/api/admin/utenti/${tro.user.id}/sospendi`, { token: mod.token, body: { giorni: 7, motivo: "spam" } });
    expect(s.body.suspended).toMatchObject({ reason: "spam" });
    expect(await closed).toBe(4003);
    expect((await http("/api/io", { token: tro.token })).status).toBe(401);
    const login = await http("/api/accedi", { body: { nome: "Troll", password: "password1" } });
    expect(login.status).toBe(403);
    expect(login.body.errore).toMatch(/sospeso fino al .*: spam/);

    expect((await http(`/api/admin/utenti/${mod.user.id}/sospendi`, { token: tro.token, body: {} })).status).toBe(401);
    await http(`/api/admin/utenti/${tro.user.id}/riattiva`, { token: mod.token, body: {} });
    expect((await http("/api/accedi", { body: { nome: "Troll", password: "password1" } })).status).toBe(200);
  });
});
