// Server HTTP + WebSocket. Solo il modulo integrato node:http più la libreria "ws":
// niente framework, così il comportamento resta facile da leggere e da testare.
import { readFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { DiceError } from "../core/dice.js";
import { ARMORS, SHIELD_BONUS } from "../core/equipment.js";
import { POINT_BUY_BUDGET, POINT_BUY_COST, POINT_BUY_MAX, POINT_BUY_MIN, RulesError } from "../core/rules.js";
import { BACKGROUNDS } from "../data/seed-data.js";
import { ABILITIES, type Character } from "../core/types.js";
import { NotFoundError } from "../db/repository.js";
import type { GameService } from "../game/service.js";
import { ChatService } from "./chat.js";
import { ClientMessage, type ServerMessage } from "./protocol.js";
import { type PushSender, PushTokens, expoPushSender, isExpoPushToken } from "./push.js";
import { AuthError, ForbiddenError, type RoomEvent, RoomRepository, type User, canSee } from "./rooms.js";
import { ACCOUNT_ROLES, PERMISSIONS, ROLE_LABELS, ROLE_PERMISSIONS, permissionsOfRole } from "../shared/permissions.js";
import type { AccountSummary } from "../shared/chat-types.js";
import { ManagementService } from "./management.js";

export interface AppOptions {
  /** Intervallo del controllo "connessione viva" in ms (default 30 s). */
  heartbeatMs?: number;
  /** Messaggi al secondo concessi a ogni connessione (con raffica massima = 3x). */
  messagesPerSecond?: number;
  /** Ogni quanti ms controllare i timer dei turni (default 5 s). */
  tickMs?: number;
  /** Orologio (ms), sostituibile nei test. */
  now?: () => number;
  /** Chi spedisce le notifiche push (default: servizio Expo; null = disattivate). */
  push?: PushSender | null;
}

export interface App {
  server: Server;
  chat: ChatService;
  close(): Promise<void>;
}

const MAX_BODY = 64 * 1024;
const CLIENT_PAGE = new URL("../../public/index.html", import.meta.url);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- Schemi delle richieste HTTP ----------

const Credentials = z.object({ nome: z.string().min(1).max(32), password: z.string().min(1).max(200) });
const NewRoom = z.object({ nome: z.string().min(1).max(60) });
const JoinRoom = z.object({ codice: z.string().min(4).max(12) });
const RoleBody = z.object({ ruolo: z.enum(ACCOUNT_ROLES) });
const PermissionBody = z.object({
  permesso: z.enum(Object.keys(PERMISSIONS) as [keyof typeof PERMISSIONS, ...(keyof typeof PERMISSIONS)[]]),
  /** true = concesso, false = tolto, null = come da livello. */
  concesso: z.boolean().nullable(),
});
const SuspendBody = z.object({
  /** Giorni di sospensione; null = a tempo indeterminato. */
  giorni: z.number().int().min(1).max(3650).nullable().default(null),
  motivo: z.string().max(200).nullable().default(null),
});
const RenameBody = z.object({ nome: z.string().min(1).max(60) });
const KickBody = z.object({ utente: z.number().int(), motivo: z.string().max(200).nullable().default(null) });
const TransferBody = z.object({ utente: z.number().int() });
const DeployBody = z.object({ scheda: z.number().int(), quanti: z.number().int().min(1).max(20).default(1) });
const TemplateBody = z.object({
  tipo: z.enum(["mostro", "png"]).default("mostro"),
  nome: z.string().min(1).max(30),
  /** Formula dei PF, es. "2d8+2", oppure un numero; null = senza PF. */
  pf: z.string().max(20).nullable().default(null),
  ca: z.number().int().min(1).max(40).nullable().default(null),
  iniziativa: z.number().int().min(-10).max(20).default(0),
  note: z.string().max(500).default(""),
});
const PushTokenBody = z.object({ token: z.string().min(10).max(200) });
const score = z.number().int().min(1).max(30);
const bonus = z.number().int().min(0).max(2);
// Il client manda solo le scelte: punteggi, aumenti, armatura, abilità. CA e PF li calcola il server.
const NewCharacterBody = z.object({
  nome: z.string().min(1).max(40),
  classe: z.string().min(1).max(40),
  background: z.string().min(1).max(40),
  /** Punteggi del point buy (8-15, massimo 27 punti), prima del background. */
  caratteristiche: z.object(Object.fromEntries(ABILITIES.map((a) => [a, score])) as Record<(typeof ABILITIES)[number], typeof score>),
  /** Aumenti del background: +2/+1 oppure +1/+1/+1. */
  aumenti: z.partialRecord(z.enum(ABILITIES), bonus).default({}),
  armatura: z.string().max(40).nullable().default(null),
  scudo: z.boolean().default(false),
  abilita: z.array(z.string()).max(10).default([]),
  maestria: z.array(z.string()).max(4).default([]),
  incantesimi: z.array(z.string()).max(30).default([]),
});

export function createApp(game: GameService, opts: AppOptions = {}): App {
  const rooms = new RoomRepository(game.repo.db, opts.now);
  const chat = new ChatService(rooms, game, { now: opts.now });
  const accounts = chat.accounts;
  const manage = new ManagementService(chat, opts.now);
  const pushTokens = new PushTokens(game.repo.db);
  const push = opts.push === undefined ? (process.env.PUSH === "off" ? null : expoPushSender) : opts.push;
  const hub = new Hub(chat, opts.messagesPerSecond ?? 5, pushTokens, push);

  const server = createServer((req, res) => {
    handleHttp(req, res).catch((err) => sendError(res, err));
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    if (method === "OPTIONS") return void res.writeHead(204).end();

    if (method === "GET" && path === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return void res.end(readFileSync(CLIENT_PAGE));
    }
    if (method === "GET" && path === "/salute") return json(res, 200, { ok: true });

    // --- accesso ---
    if (method === "POST" && path === "/api/registrati") {
      const b = Credentials.parse(await readJson(req));
      return json(res, 201, rooms.register(b.nome, b.password));
    }
    if (method === "POST" && path === "/api/accedi") {
      const b = Credentials.parse(await readJson(req));
      return json(res, 200, rooms.login(b.nome, b.password));
    }

    // --- regole (pubbliche: servono all'app per la creazione del personaggio) ---
    if (method === "GET" && path === "/api/regole") {
      return json(res, 200, {
        classi: game.repo.listClasses(),
        abilita: game.repo.listSkills(),
        incantesimi: game.repo.listSpells(),
        background: BACKGROUNDS,
        armature: ARMORS,
        bonusScudo: SHIELD_BONUS,
        pointBuy: { punti: POINT_BUY_BUDGET, min: POINT_BUY_MIN, max: POINT_BUY_MAX, costi: POINT_BUY_COST },
      });
    }

    // Livelli e permessi: la pagina e l'app li mostrano (cosa sblocca ogni livello).
    if (method === "GET" && path === "/api/permessi") {
      return json(res, 200, {
        livelli: ACCOUNT_ROLES.map((id) => ({ id, nome: ROLE_LABELS[id], aggiunge: ROLE_PERMISSIONS[id], tutti: permissionsOfRole(id) })),
        permessi: PERMISSIONS,
      });
    }

    const user = authenticate(req);

    if (method === "POST" && path === "/api/esci") {
      rooms.logout(bearer(req)!);
      return json(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/api/io") {
      return json(res, 200, {
        utente: user,
        stanze: rooms.roomsOf(user.id).map((r) => (r.role === "master" ? r : { ...r, inviteCode: null })),
        personaggio: chat.characterOf(user),
      });
    }

    // --- notifiche push: il telefono registra il suo token Expo ---
    if (method === "POST" && path === "/api/notifiche") {
      const b = PushTokenBody.parse(await readJson(req));
      if (!isExpoPushToken(b.token)) throw new HttpError(400, "Token di notifica non valido");
      pushTokens.save(user.id, b.token);
      return json(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/api/notifiche/rimuovi") {
      pushTokens.remove(PushTokenBody.parse(await readJson(req)).token);
      return json(res, 200, { ok: true });
    }

    // --- personaggi ---
    if (method === "POST" && path === "/api/personaggi") {
      const b = NewCharacterBody.parse(await readJson(req));
      const c = chat.createFromChoices(user, {
        name: b.nome,
        classId: b.classe,
        backgroundId: b.background,
        baseScores: b.caratteristiche,
        bonuses: b.aumenti,
        armorId: b.armatura,
        shield: b.scudo,
        skills: b.abilita,
        expertise: b.maestria,
        spells: b.incantesimi,
      });
      return json(res, 201, c);
    }

    // --- gestione account (staff) ---
    if (method === "GET" && path === "/api/admin/utenti") return json(res, 200, accounts.list(user.id));
    if (method === "GET" && path === "/api/admin/registro") {
      const target = url.searchParams.get("utente");
      const room = url.searchParams.get("stanza");
      return json(res, 200, accounts.log(user.id, target ? Number(target) : undefined, { roomId: room ? Number(room) : undefined }));
    }
    if (method === "GET" && path === "/api/admin/stanze") return json(res, 200, manage.allRooms(user));
    if (method === "GET" && path === "/api/admin/statistiche") return json(res, 200, manage.stats(user));
    const a = /^\/api\/admin\/utenti\/(\d+)(\/[a-z]+)?$/.exec(path);
    if (a) {
      const targetId = Number(a[1]);
      const sub = a[2] ?? "";
      if (method === "GET" && sub === "") {
        accounts.require(user.id, "utenti.vedi");
        return json(res, 200, { ...accounts.summary(targetId), registro: accounts.log(user.id, targetId) });
      }
      let changed: AccountSummary | undefined;
      if (method === "POST" && sub === "/ruolo") {
        changed = accounts.setRole(user.id, targetId, RoleBody.parse(await readJson(req)).ruolo);
      } else if (method === "POST" && sub === "/permessi") {
        const b = PermissionBody.parse(await readJson(req));
        changed = accounts.setPermission(user.id, targetId, b.permesso, b.concesso);
      } else if (method === "POST" && sub === "/sospendi") {
        const b = SuspendBody.parse(await readJson(req));
        changed = accounts.suspend(user.id, targetId, { days: b.giorni, reason: b.motivo });
        hub.disconnectUser(targetId, "Il tuo account è stato sospeso");
      } else if (method === "POST" && sub === "/riattiva") {
        changed = accounts.reactivate(user.id, targetId);
      }
      if (changed) {
        hub.refreshUser(targetId);
        return json(res, 200, changed);
      }
    }

    // --- pannello del master (e dell'admin per tutte le stanze) ---
    if (method === "GET" && path === "/api/master/stanze") return json(res, 200, manage.myRooms(user));
    const ms = /^\/api\/master\/stanze\/(\d+)(\/[a-z]+)?$/.exec(path);
    if (ms) {
      const roomId = Number(ms[1]);
      const sub = ms[2] ?? "";
      if (method === "GET" && sub === "") {
        manage.requireRoomManager(user, roomId);
        return json(res, 200, {
          stanza: manage.room(roomId),
          membri: rooms.members(roomId),
          personaggi: chat.roomCharacters(roomId),
          ...chat.combatState(roomId, "master"),
          registro: accounts.logEntries({ roomId }),
        });
      }
      if (method === "POST") {
        let r;
        if (sub === "/rinomina") r = manage.rename(user, roomId, RenameBody.parse(await readJson(req)).nome);
        else if (sub === "/codice") r = manage.newInviteCode(user, roomId);
        else if (sub === "/chiudi") r = manage.close(user, roomId);
        else if (sub === "/riapri") r = manage.reopen(user, roomId);
        else if (sub === "/espelli") {
          const b = KickBody.parse(await readJson(req));
          r = manage.kick(user, roomId, b.utente, b.motivo);
          hub.leftRoom(roomId, b.utente, "Il master ti ha allontanato dalla stanza");
        } else if (sub === "/master") {
          const b = TransferBody.parse(await readJson(req));
          const before = rooms.members(roomId).find((m) => m.role === "master");
          r = manage.transfer(user, roomId, b.utente);
          if (before && before.userId !== b.utente) hub.leftRoom(roomId, before.userId, "Non sei più il master di questa stanza");
        } else if (sub === "/schiera") {
          const b = DeployBody.parse(await readJson(req));
          return json(res, 201, manage.deploy(user, b.scheda, roomId, b.quanti));
        }
        if (r) return json(res, 200, r);
      }
    }
    if (path === "/api/master/bestiario") {
      if (method === "GET") return json(res, 200, manage.templates(user));
      if (method === "POST") return json(res, 201, manage.saveTemplate(user, templateInput(TemplateBody.parse(await readJson(req)))));
    }
    const mb = /^\/api\/master\/bestiario\/(\d+)$/.exec(path);
    if (mb) {
      const id = Number(mb[1]);
      if (method === "POST") return json(res, 200, manage.saveTemplate(user, templateInput(TemplateBody.parse(await readJson(req))), id));
      if (method === "DELETE") {
        manage.deleteTemplate(user, id);
        return json(res, 200, { ok: true });
      }
    }

    // --- stanze ---
    if (method === "POST" && path === "/api/stanze") {
      const b = NewRoom.parse(await readJson(req));
      return json(res, 201, chat.createRoom(user, b.nome));
    }
    if (method === "POST" && path === "/api/stanze/entra") {
      const b = JoinRoom.parse(await readJson(req));
      const room = chat.joinByCode(user, b.codice);
      return json(res, 200, { ...room, inviteCode: null });
    }

    const m = /^\/api\/stanze\/(\d+)(\/[a-z]+)?$/.exec(path);
    if (m) {
      const roomId = Number(m[1]);
      const sub = m[2] ?? "";
      if (method === "GET" && sub === "") return json(res, 200, hub.roomState(user, roomId));
      if (method === "GET" && sub === "/eventi") {
        chat.requireMember(user, roomId);
        const dopo = url.searchParams.get("dopo");
        return json(res, 200, rooms.eventsFor(roomId, user.id, { afterId: dopo === null ? undefined : Number(dopo) || 0 }));
      }
      if (method === "POST" && sub === "/lascia") {
        chat.leave(user, roomId);
        return json(res, 200, { ok: true });
      }
      if (method === "POST" && sub === "/scrivi") {
        // Alternativa HTTP al WebSocket (utile per bot, test e notifiche con risposta rapida).
        const b = z.object({ testo: z.string().min(1).max(2000), clientId: z.string().max(64).optional() }).parse(await readJson(req));
        const r = chat.send(user, roomId, b.testo, b.clientId);
        return json(res, r.isNew ? 201 : 200, r.event);
      }
    }
    throw new HttpError(404, "Indirizzo sconosciuto");
  }

  function authenticate(req: IncomingMessage): User {
    const user = rooms.userForToken(bearer(req));
    if (!user) throw new HttpError(401, "Accesso richiesto");
    return user;
  }

  // ---------- WebSocket ----------

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") return void socket.destroy();
    // Il browser non può mettere header nel WebSocket: il token arriva nel parametro ?token=.
    const user = rooms.userForToken(url.searchParams.get("token") ?? bearer(req));
    if (!user) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return void socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => hub.connect(ws, user));
  });

  const heartbeat = setInterval(() => hub.heartbeat(), opts.heartbeatMs ?? 30_000);
  heartbeat.unref();
  // Timer dei turni: promemoria a metà tempo e tempo scaduto.
  const ticker = setInterval(() => {
    try {
      chat.tick();
    } catch (err) {
      console.error(err);
    }
  }, opts.tickMs ?? 5_000);
  ticker.unref();

  return {
    server,
    chat,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        clearInterval(ticker);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// ---------- Hub: connessioni aperte e stanze che ognuna sta guardando ----------

interface Conn {
  ws: WebSocket;
  user: User;
  rooms: Set<number>;
  alive: boolean;
  tokens: number;
  lastRefill: number;
}

class Hub {
  private conns = new Set<Conn>();

  constructor(
    private chat: ChatService,
    private rate: number,
    private pushTokens: PushTokens,
    private push: PushSender | null,
  ) {
    chat.subscribe((event, changed) => this.broadcast(event, changed));
    chat.onCombatChange((roomId) => this.combat(roomId));
    chat.onNotice((n) => this.notify(n.roomId, n.userIds, n.title, n.body));
  }

  /** Stato del combattimento a chi guarda la stanza: i giocatori non vedono i PF dei mostri. */
  private combat(roomId: number) {
    const views = new Map<string, ReturnType<ChatService["combatState"]>>();
    for (const c of this.watching(roomId)) {
      const role = this.chat.rooms.member(roomId, c.user.id)?.role;
      if (!role) continue;
      if (!views.has(role)) views.set(role, this.chat.combatState(roomId, role));
      this.send(c, { type: "combattimento", stanza: roomId, ...views.get(role)! });
    }
  }

  /**
   * "Tocca a te": a chi ha la stanza aperta arriva sul WebSocket (l'app mostra un avviso),
   * agli altri come notifica push sul telefono.
   */
  private notify(roomId: number, userIds: number[], title: string, body: string) {
    const offline: number[] = [];
    for (const userId of userIds) {
      const conns = [...this.watching(roomId)].filter((c) => c.user.id === userId);
      for (const c of conns) this.send(c, { type: "notifica", stanza: roomId, titolo: title, testo: body });
      if (conns.length === 0) offline.push(userId);
    }
    const tokens = this.pushTokens.of(offline);
    if (!this.push || tokens.length === 0) return;
    this.push(tokens, { title, body, data: { stanza: roomId } })
      .then(({ invalid }) => invalid.forEach((t) => this.pushTokens.remove(t)))
      .catch((err) => console.error("Notifica push non inviata:", (err as Error).message));
  }

  connect(ws: WebSocket, user: User) {
    const conn: Conn = { ws, user, rooms: new Set(), alive: true, tokens: this.rate * 3, lastRefill: Date.now() };
    this.conns.add(conn);
    ws.on("pong", () => (conn.alive = true));
    ws.on("message", (data) => this.onMessage(conn, data.toString()));
    ws.on("close", () => {
      this.conns.delete(conn);
      for (const r of conn.rooms) this.presence(r);
    });
    ws.on("error", () => ws.terminate());
    this.send(conn, { type: "benvenuto", utente: user });
  }

  /** Livello o permessi cambiati: aggiorna le connessioni aperte di quell'utente. */
  refreshUser(userId: number) {
    const conns = [...this.conns].filter((c) => c.user.id === userId);
    if (conns.length === 0) return;
    const user = this.chat.rooms.getUser(userId);
    for (const c of conns) {
      c.user = user;
      this.send(c, { type: "account", utente: user });
    }
  }

  /** L'utente non è più nella stanza (allontanato o non più master): smette di riceverne gli eventi. */
  leftRoom(roomId: number, userId: number, reason: string) {
    for (const c of this.conns) {
      // Anche se la stanza non è aperta in questa connessione: così l'elenco delle stanze si aggiorna.
      if (c.user.id !== userId) continue;
      c.rooms.delete(roomId);
      this.send(c, { type: "uscito", stanza: roomId, messaggio: reason });
    }
    this.presence(roomId);
  }

  /** Chiude tutte le connessioni dell'utente (account sospeso). */
  disconnectUser(userId: number, reason: string) {
    for (const c of [...this.conns]) {
      if (c.user.id !== userId) continue;
      this.send(c, { type: "errore", messaggio: reason });
      c.ws.close(4003, "sospeso");
    }
  }

  heartbeat() {
    for (const c of this.conns) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }

  roomState(user: User, roomId: number, afterId?: number): Extract<ServerMessage, { type: "stanza" }> {
    const member = this.chat.requireMember(user, roomId);
    const room = this.chat.rooms.getRoom(roomId);
    return {
      type: "stanza",
      stanza: { id: room.id, name: room.name, inviteCode: member.role === "master" ? room.inviteCode : null, ruolo: member.role, closedAt: room.closedAt },
      membri: this.chat.rooms.members(roomId),
      personaggi: this.chat.roomCharacters(roomId),
      eventi: this.chat.rooms.eventsFor(roomId, user.id, { afterId }),
      online: this.online(roomId),
      ...this.chat.combatState(roomId, member.role),
    };
  }

  private onMessage(conn: Conn, raw: string) {
    if (!this.takeToken(conn)) return this.send(conn, { type: "errore", messaggio: "Stai scrivendo troppo in fretta" });
    let msg: ClientMessage;
    try {
      msg = ClientMessage.parse(JSON.parse(raw));
    } catch {
      return this.send(conn, { type: "errore", messaggio: "Messaggio non valido" });
    }
    try {
      switch (msg.type) {
        case "ping":
          return this.send(conn, { type: "pong" });
        case "entra": {
          const state = this.roomState(conn.user, msg.stanza, msg.dopo);
          conn.rooms.add(msg.stanza);
          this.send(conn, { ...state, online: this.online(msg.stanza) });
          return this.presence(msg.stanza);
        }
        case "esci":
          conn.rooms.delete(msg.stanza);
          return this.presence(msg.stanza);
        case "scrivendo":
          if (!conn.rooms.has(msg.stanza)) return;
          for (const c of this.watching(msg.stanza)) {
            if (c !== conn) this.send(c, { type: "scrivendo", stanza: msg.stanza, utente: conn.user.id });
          }
          return;
        case "scrivi": {
          const r = this.chat.send(conn.user, msg.stanza, msg.testo, msg.clientId);
          if (msg.clientId) this.send(conn, { type: "inviato", clientId: msg.clientId, evento: r.event.id, nuovo: r.isNew });
          // Un invio ripetuto non viene ritrasmesso a tutti: lo rimandiamo solo a chi l'ha rifatto.
          if (!r.isNew) this.send(conn, { type: "evento", evento: r.event });
          return;
        }
      }
    } catch (err) {
      if (statusOf(err) === 500) console.error(err);
      const clientId = msg.type === "scrivi" ? msg.clientId : undefined;
      this.send(conn, { type: "errore", messaggio: userMessage(err), ...(clientId ? { clientId } : {}) });
    }
  }

  private broadcast(event: RoomEvent, changed: Character[]) {
    for (const c of this.watching(event.roomId)) {
      const member = this.chat.rooms.member(event.roomId, c.user.id);
      if (!member) {
        c.rooms.delete(event.roomId); // non è più membro (ha lasciato la stanza)
        continue;
      }
      if (canSee(event, c.user.id, member.role)) this.send(c, { type: "evento", evento: event });
      for (const p of changed) this.send(c, { type: "personaggio", stanza: event.roomId, personaggio: p });
    }
  }

  private presence(roomId: number) {
    const online = this.online(roomId);
    for (const c of this.watching(roomId)) this.send(c, { type: "presenza", stanza: roomId, online });
  }

  private online(roomId: number): number[] {
    return [...new Set([...this.watching(roomId)].map((c) => c.user.id))].sort((a, b) => a - b);
  }

  private *watching(roomId: number): Generator<Conn> {
    for (const c of this.conns) if (c.rooms.has(roomId)) yield c;
  }

  private takeToken(conn: Conn): boolean {
    const now = Date.now();
    conn.tokens = Math.min(this.rate * 3, conn.tokens + ((now - conn.lastRefill) / 1000) * this.rate);
    conn.lastRefill = now;
    if (conn.tokens < 1) return false;
    conn.tokens -= 1;
    return true;
  }

  private send(conn: Conn, msg: ServerMessage) {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(msg));
  }
}

function templateInput(b: z.infer<typeof TemplateBody>) {
  return { kind: b.tipo, name: b.nome, hp: b.pf, armorClass: b.ca, initBonus: b.iniziativa, notes: b.note };
}

// ---------- Utilità HTTP ----------

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice(7) : null;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Richiesta troppo grande");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "JSON non valido");
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function statusOf(err: unknown): number {
  if (err instanceof HttpError) return err.status;
  if (err instanceof z.ZodError || err instanceof RulesError || err instanceof DiceError) return 400;
  if (err instanceof AuthError) return 401;
  if (err instanceof ForbiddenError) return 403;
  if (err instanceof NotFoundError) return 404;
  return 500;
}

function userMessage(err: unknown): string {
  if (err instanceof z.ZodError) {
    return "Dati non validi: " + err.issues.map((i) => `${i.path.join(".") || "corpo"} ${i.message}`).join("; ");
  }
  return statusOf(err) === 500 ? "Errore interno del server" : (err as Error).message;
}

function sendError(res: ServerResponse, err: unknown) {
  const status = statusOf(err);
  if (status === 500) console.error(err);
  if (!res.headersSent) json(res, status, { errore: userMessage(err) });
  else res.end();
}
