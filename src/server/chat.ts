// Logica della chat di gioco, indipendente dal trasporto (WebSocket o HTTP).
// Ogni cosa scritta in una stanza diventa un evento salvato nel database; i comandi
// (tiri, incantesimi, PE...) sono eseguiti qui, sul server, così nessun client può barare.
import { DiceError } from "../core/dice.js";
import type { Character } from "../core/types.js";
import { HELP, runCommand } from "../game/commands.js";
import type { GameService } from "../game/service.js";
import { NotFoundError } from "../db/repository.js";
import { ForbiddenError, type Member, type Room, type RoomEvent, type RoomRepository, type User } from "./rooms.js";

export const MAX_MESSAGE_LENGTH = 2000;

/** Comandi che solo il master può usare (anche su un personaggio, con "@Nome /comando"). */
export const MASTER_ONLY = new Set(["pe", "riposo"]);

export const MASTER_HELP = [
  "Comandi del master:",
  "  testo senza /            narrazione",
  "  /tira <formula>          tiro pubblico, es. /tira 3d6+2",
  "  /segreto <formula>       tiro visibile solo a te",
  "  @Nome /comando           esegue un comando per un personaggio della stanza,",
  "                           es. @Brunilde /danni 7 · @Elandor /pe 300 · @Vex /prova furtività cd 15",
  "  /aiuto",
].join("\n");

export const PLAYER_HELP = [
  "Comandi del giocatore (agiscono sul tuo personaggio):",
  HELP,
  "/segreto <formula>          tiro visibile solo a te e al master",
  "/pe e /riposo li assegna il master.",
].join("\n");

export interface SendResult {
  event: RoomEvent;
  /** false se lo stesso invio (stesso clientId) era già stato eseguito. */
  isNew: boolean;
  /** Personaggi della stanza cambiati dal comando (PF, slot, PE, livello). */
  changed: Character[];
}

export type RoomListener = (event: RoomEvent, changed: Character[]) => void;

export class ChatService {
  private listeners = new Set<RoomListener>();

  constructor(
    readonly rooms: RoomRepository,
    readonly game: GameService,
  ) {}

  /** Il trasporto (WebSocket) si iscrive qui per inoltrare ogni nuovo evento ai client. */
  subscribe(listener: RoomListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---------- Stanze e membri ----------

  createRoom(user: User, name: string): Room {
    const room = this.rooms.createRoom(name, user.id);
    this.system(room.id, `${user.name} apre la stanza "${room.name}" come master`);
    return room;
  }

  joinByCode(user: User, code: string): Room {
    const room = this.rooms.findRoomByCode(code);
    if (!room) throw new NotFoundError("Codice d'invito non valido");
    if (!this.rooms.member(room.id, user.id)) {
      this.rooms.addPlayer(room.id, user.id);
      this.system(room.id, `${user.name} entra nella stanza`);
    }
    return room;
  }

  leave(user: User, roomId: number): void {
    const m = this.requireMember(user, roomId);
    if (m.role === "master") throw new ForbiddenError("Il master non può lasciare la propria stanza");
    this.rooms.removeMember(roomId, user.id);
    this.system(roomId, `${user.name} lascia la stanza`);
  }

  /** Il giocatore sceglie con quale dei suoi personaggi gioca in questa stanza. */
  chooseCharacter(user: User, roomId: number, characterId: number): Member {
    const m = this.requireMember(user, roomId);
    if (m.role === "master") throw new ForbiddenError("Il master non gioca un personaggio: usa @Nome /comando");
    if (this.rooms.characterOwner(characterId) !== user.id) throw new ForbiddenError("Questo personaggio non è tuo");
    this.rooms.setMemberCharacter(roomId, user.id, characterId);
    const c = this.game.repo.getCharacter(characterId);
    this.system(roomId, `${user.name} gioca con ${c.name}`);
    return this.rooms.member(roomId, user.id)!;
  }

  requireMember(user: User, roomId: number): Member {
    this.rooms.getRoom(roomId);
    const m = this.rooms.member(roomId, user.id);
    if (!m) throw new ForbiddenError("Non fai parte di questa stanza");
    return m;
  }

  // ---------- Messaggi e comandi ----------

  /**
   * Scrive nella stanza. Testo normale = messaggio (o narrazione se è il master);
   * testo che inizia con "/" = comando eseguito sul server.
   * Con `clientId` un invio ripetuto (es. dopo una riconnessione) non viene eseguito due volte.
   */
  send(user: User, roomId: number, rawText: string, clientId?: string): SendResult {
    const member = this.requireMember(user, roomId);
    if (clientId) {
      const previous = this.rooms.eventByClientId(roomId, user.id, clientId);
      if (previous) return { event: previous, isNew: false, changed: [] };
    }
    const text = rawText.trim();
    if (text === "") throw new ForbiddenError("Messaggio vuoto");
    if (text.length > MAX_MESSAGE_LENGTH) throw new ForbiddenError(`Messaggio troppo lungo (max ${MAX_MESSAGE_LENGTH} caratteri)`);

    const base = { roomId, userId: user.id, clientId: clientId ?? null };
    const before = this.snapshot(roomId);
    const draft = member.role === "master" ? this.masterInput(member, roomId, text) : this.playerInput(member, roomId, text);
    const event = this.rooms.addEvent({ ...base, ...draft });
    const changed = this.diff(roomId, before);
    this.emit(event, changed);
    return { event, isNew: true, changed };
  }

  private masterInput(master: Member, roomId: number, text: string): Draft {
    // "@Nome /comando": il master agisce su un personaggio della stanza.
    const on = /^@(.+?)\s+(\/.*)$/s.exec(text);
    if (on) {
      const target = this.rooms.memberByCharacterName(roomId, on[1]!);
      if (!target?.characterId) return this.privateNote(master, text, `⚠️ Nessun personaggio chiamato ${on[1]} in questa stanza`);
      return this.command(master, roomId, target.characterId, on[2]!, text);
    }
    if (!text.startsWith("/")) return { kind: "narrazione", text };

    const [cmd = "", ...rest] = splitCommand(text);
    switch (cmd) {
      case "tira":
      case "r":
        return this.roll(master, rest.join(""), text, false);
      case "segreto":
        return this.roll(master, rest.join(""), text, true);
      case "aiuto":
      case "help":
        return this.privateNote(master, text, MASTER_HELP);
      default:
        return this.privateNote(master, text, `⚠️ Il master non ha un personaggio: scrivi @Nome ${text}`);
    }
  }

  private playerInput(player: Member, roomId: number, text: string): Draft {
    if (!text.startsWith("/")) {
      return { kind: "messaggio", text, characterId: player.characterId };
    }
    const [cmd = ""] = splitCommand(text);
    if (cmd === "aiuto" || cmd === "help") return this.privateNote(player, text, PLAYER_HELP);
    if (cmd === "segreto") return this.roll(player, splitCommand(text).slice(1).join(""), text, true);
    if (MASTER_ONLY.has(cmd)) return this.privateNote(player, text, `⚠️ /${cmd} lo può usare solo il master`);
    if (!player.characterId) {
      if (cmd === "tira" || cmd === "r") return this.roll(player, splitCommand(text).slice(1).join(""), text, false);
      return this.privateNote(player, text, "⚠️ Scegli prima il personaggio con cui giocare in questa stanza");
    }
    return this.command(player, roomId, player.characterId, text, text);
  }

  private command(who: Member, roomId: number, characterId: number, command: string, input: string): Draft {
    const result = runCommand(this.game, characterId, command, {
      // I bersagli di "@Nome" devono essere nella stessa stanza.
      findTarget: (name) => {
        const m = this.rooms.memberByCharacterName(roomId, name);
        return m?.characterId ? { id: m.characterId } : undefined;
      },
    });
    const failed = result.startsWith("⚠️") || result.startsWith("Comando sconosciuto");
    return {
      kind: "comando",
      input,
      text: result,
      characterId,
      // Gli errori li vede solo chi ha scritto il comando (e il master).
      visibleTo: failed ? who.userId : null,
    };
  }

  private roll(who: Member, formula: string, input: string, secret: boolean): Draft {
    let text: string;
    try {
      text = this.game.rollFormula(who.characterId, formula);
    } catch (err) {
      if (!(err instanceof DiceError)) throw err;
      text = `⚠️ ${err.message}`;
    }
    return {
      kind: "comando",
      input,
      text: secret && !text.startsWith("⚠️") ? `🔒 ${text}` : text,
      characterId: who.characterId,
      visibleTo: secret || text.startsWith("⚠️") ? who.userId : null,
    };
  }

  private privateNote(who: Member, input: string, text: string): Draft {
    return { kind: "comando", input, text, visibleTo: who.userId, characterId: who.characterId };
  }

  private system(roomId: number, text: string): RoomEvent {
    const event = this.rooms.addEvent({ roomId, kind: "sistema", text });
    this.emit(event, []);
    return event;
  }

  private emit(event: RoomEvent, changed: Character[]) {
    for (const l of this.listeners) l(event, changed);
  }

  // ---------- Stato dei personaggi della stanza ----------

  roomCharacters(roomId: number): Character[] {
    return this.rooms
      .members(roomId)
      .filter((m) => m.characterId !== null)
      .map((m) => this.game.repo.getCharacter(m.characterId!));
  }

  private snapshot(roomId: number): Map<number, string> {
    return new Map(this.roomCharacters(roomId).map((c) => [c.id, JSON.stringify(c)]));
  }

  private diff(roomId: number, before: Map<number, string>): Character[] {
    return this.roomCharacters(roomId).filter((c) => before.get(c.id) !== JSON.stringify(c));
  }
}

type Draft = Pick<RoomEvent, "kind" | "text"> & Partial<Pick<RoomEvent, "input" | "characterId" | "visibleTo">>;

function splitCommand(text: string): string[] {
  const [cmd = "", ...rest] = text.trim().slice(1).split(/\s+/);
  return [cmd.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, ""), ...rest];
}
