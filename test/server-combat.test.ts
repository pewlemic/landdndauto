// Combattimento in tempo reale sul server vero: stato via WebSocket, "tocca a te" e notifiche push.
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
import type { PushMessage } from "../src/server/push.js";

let dir: string;
let db: Db;
let app: App;
let base: string;
const pushed: { tokens: string[]; msg: PushMessage }[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "land-combat-"));
  db = openDatabase(join(dir, "test.db"));
  seedRules(db);
  app = createApp(new GameService(new Repository(db), seededRng(3)), {
    messagesPerSecond: 50,
    push: async (tokens, msg) => {
      pushed.push({ tokens, msg });
      return { invalid: [] };
    },
  });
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


describe("combattimento sul server", () => {
  it("manda lo stato a tutti, 'tocca a te' sul WebSocket a chi è online e push a chi non lo è", async () => {
    const reg = (await http("/api/registrati", { body: { nome: "Master", password: "password1" } })).body;
    app.chat.accounts.setRole(null, reg.user.id, "master");
    const master = reg.token;
    const anna = (await http("/api/registrati", { body: { nome: "Anna", password: "password1" } })).body.token;
    const bruno = (await http("/api/registrati", { body: { nome: "Bruno", password: "password1" } })).body.token;
    const room = (await http("/api/stanze", { token: master, body: { nome: "Arena" } })).body;
    for (const [t, nome] of [[anna, "Ada"], [bruno, "Bor"]] as const) {
      await http("/api/personaggi", {
        token: t,
        body: {
          nome, classe: "guerriero", background: "soldato",
          caratteristiche: { FOR: 15, DES: 13, COS: 14, INT: 8, SAG: 12, CAR: 10 }, aumenti: { FOR: 1, DES: 1, COS: 1 },
          armatura: "cotta-di-maglia", abilita: ["percezione", "storia"],
        },
      });
      await http("/api/stanze/entra", { token: t, body: { codice: room.inviteCode } });
    }
    expect((await http("/api/notifiche", { token: bruno, body: { token: "non valido" } })).status).toBe(400);
    expect((await http("/api/notifiche", { token: bruno, body: { token: "ExponentPushToken[abcdefghijklmnop]" } })).status).toBe(200);

    const m = new Client(master);
    const a = new Client(anna); // Anna è online, Bruno no
    for (const c of [m, a]) {
      await c.next((x) => x.type === "benvenuto");
      c.send({ type: "entra", stanza: room.id });
      const s = await c.next((x) => x.type === "stanza");
      expect(s.combattimento).toBeNull();
      expect(s.effetti).toEqual([]);
    }

    m.send({ type: "scrivi", stanza: room.id, testo: "/mostro Lupo pf 11 ca 13" });
    const prep = await a.next((x) => x.type === "combattimento" && x.combattimento?.status === "preparazione");
    expect(prep.combattimento.order[0]).toMatchObject({ name: "Lupo", hp: null, health: "illeso" });
    const prepM = await m.next((x) => x.type === "combattimento");
    expect(prepM.combattimento.order[0].hp).toBe(11);

    m.send({ type: "scrivi", stanza: room.id, testo: "/combattimento" });
    const st = await a.next((x) => x.type === "combattimento" && x.combattimento?.status === "attivo");
    expect(st.combattimento.order).toHaveLength(3);

    // Facciamo girare i turni finché tocca ad Anna (online) e a Bruno (offline).
    let sawAnna = false;
    for (let i = 0; i < 4; i++) {
      const s = app.chat.combatState(room.id, "master").combattimento!;
      const who = s.order.find((x) => x.id === s.turnOf)!.name;
      if (who === "Ada") {
        const n = await a.next((x) => x.type === "notifica");
        expect(n).toMatchObject({ stanza: room.id, titolo: "⚔️ Tocca a te!" });
        sawAnna = true;
      }
      if (who === "Bor") {
        await new Promise((r) => setTimeout(r, 20));
        expect(pushed.at(-1)).toMatchObject({ tokens: ["ExponentPushToken[abcdefghijklmnop]"], msg: { title: "⚔️ Tocca a te!" } });
      }
      m.send({ type: "scrivi", stanza: room.id, testo: "/avanti" });
      await m.next((x) => x.type === "evento" && /termina il turno/.test(x.evento.text));
    }
    expect(sawAnna).toBe(true);
    expect(pushed.length).toBeGreaterThan(0);
    // ad Anna (online) non arriva push
    expect(pushed.every((p) => !p.msg.body.includes("Ada"))).toBe(true);

    const full = await http(`/api/stanze/${room.id}`, { token: anna });
    expect(full.body.combattimento.round).toBeGreaterThanOrEqual(2);
    m.close();
    a.close();
  });
});
