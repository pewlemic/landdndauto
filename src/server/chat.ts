// Logica della chat di gioco, indipendente dal trasporto (WebSocket o HTTP).
// Ogni cosa scritta in una stanza diventa un evento salvato nel database; i comandi
// (tiri, incantesimi, PE...) sono eseguiti qui, sul server, così nessun client può barare.
import type { CreationChoice } from "../core/creation.js";
import { DiceError } from "../core/dice.js";
import type { Character, NewCharacter } from "../core/types.js";
import { transaction } from "../db/database.js";
import { type CommandTarget, HELP, runCommand } from "../game/commands.js";
import type { GameService } from "../game/service.js";
import { NotFoundError } from "../db/repository.js";
import type { ActiveEffect, CombatState, Role } from "../shared/chat-types.js";
import { AccountService } from "./accounts.js";
import { CombatError, CombatService, type Notice, type Target } from "./combat.js";
import { ForbiddenError, type Member, type Room, type RoomEvent, type RoomRepository, type User } from "./rooms.js";

export const MAX_MESSAGE_LENGTH = 2000;

/** Comandi che solo il master può usare (anche su un personaggio, con "@Nome /comando"). */
export const MASTER_ONLY = new Set(["pe", "riposo", "combattimento", "combat", "inizia", "mostro", "mostri", "termina", "timer"]);

export const MASTER_HELP = [
  "Comandi del master:",
  "  testo senza /            narrazione",
  "  /tira <formula>          tiro pubblico, es. /tira 3d6+2",
  "  /segreto <formula>       tiro visibile solo a te",
  "  @Nome /comando           esegue un comando per un personaggio della stanza,",
  "                           es. @Brunilde /danni 7 · @Elandor /pe 300 · @Vex /prova furtività cd 15",
  "Combattimento:",
  "  /mostro Goblin x3 +2 pf 2d6+2 ca 15   aggiunge mostri (iniziativa automatica)",
  "  /combattimento           inizia: iniziativa automatica per tutti i personaggi",
  "  /avanti                  turno successivo · /ordine · /termina",
  "  /timer 5m [salta]        timer del turno con promemoria · /timer off",
  "  @Goblin 1 /danni 6       danni o cure a un mostro",
  "Effetti:",
  "  /effetto avvelenato 3 round @Vex   ·  /rimuovi avvelenato @Vex  ·  /effetti",
  "  @Elandor /effetto Scudo della fede 10 conc @Brunilde   (concentrazione di Elandor)",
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
export type CombatListener = (roomId: number) => void;
export type NoticeListener = (notice: Notice) => void;

export interface ChatOptions {
  /** Orologio (ms): i test lo sostituiscono per provare i timer dei turni. */
  now?: () => number;
}

export class ChatService {
  private listeners = new Set<RoomListener>();
  private combatListeners = new Set<CombatListener>();
  private noticeListeners = new Set<NoticeListener>();
  /** Ultimo stato di combattimento ed effetti mandato per ogni stanza. */
  private lastCombat = new Map<number, string>();
  readonly combat: CombatService;
  /** Livelli e permessi degli account: ogni azione controlla qui se l'utente può farla. */
  readonly accounts: AccountService;

  constructor(
    readonly rooms: RoomRepository,
    readonly game: GameService,
    opts: ChatOptions = {},
  ) {
    this.combat = new CombatService(rooms.db, game, rooms, opts.now);
    this.accounts = new AccountService(rooms.db, opts.now);
    // Le condizioni e i potenziamenti attivi cambiano in automatico i tiri del personaggio.
    game.effectsOf = (id) => this.combat.effectNamesOf(id);
  }

  /** Il trasporto (WebSocket) si iscrive qui per inoltrare ogni nuovo evento ai client. */
  subscribe(listener: RoomListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Avvisa quando cambiano combattimento o effetti di una stanza. */
  onCombatChange(listener: CombatListener): () => void {
    this.combatListeners.add(listener);
    return () => this.combatListeners.delete(listener);
  }

  /** Notifiche personali: "tocca a te", promemoria del timer. */
  onNotice(listener: NoticeListener): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  combatState(roomId: number, role: Role): { combattimento: CombatState | null; effetti: ActiveEffect[] } {
    return { combattimento: this.combat.state(roomId, role), effetti: this.combat.effects(roomId) };
  }

  /** Controllo dei timer dei turni (il server lo chiama ogni pochi secondi). */
  tick(): RoomEvent[] {
    const events: RoomEvent[] = [];
    for (const { roomId, text } of this.combat.tick()) {
      // Un turno saltato può far tirare contro la morte (e rialzare) un personaggio: mandiamo le schede.
      events.push(this.system(roomId, text, this.roomCharacters(roomId)));
    }
    this.flush();
    return events;
  }

  // ---------- Stanze e membri ----------

  createRoom(user: User, name: string): Room {
    this.accounts.require(user.id, "stanze.crea");
    const room = this.rooms.createRoom(name, user.id);
    this.system(room.id, `${user.name} apre la stanza "${room.name}" come master`);
    return room;
  }

  /**
   * Il giocatore entra con il codice d'invito e porta con sé il suo personaggio
   * (ogni account ne ha uno solo, e il personaggio sta in una sola stanza alla volta).
   */
  joinByCode(user: User, code: string): Room {
    const room = this.rooms.findRoomByCode(code);
    if (!room) throw new NotFoundError("Codice d'invito non valido");
    if (room.closedAt) throw new ForbiddenError(`La stanza "${room.name}" è chiusa`);
    const m = this.rooms.member(room.id, user.id);
    if (m && (m.role === "master" || m.characterId !== null)) return room;
    this.accounts.require(user.id, "gioco.gioca");

    const characterId = this.rooms.characterOf(user.id);
    if (characterId === null) throw new ForbiddenError("Crea prima il tuo personaggio, poi potrai entrare nelle stanze");
    const elsewhere = this.rooms.roomOfCharacter(characterId);
    if (elsewhere && elsewhere.id !== room.id) {
      throw new ForbiddenError(`Il tuo personaggio è già nella stanza "${elsewhere.name}": lasciala prima di entrare qui`);
    }
    const c = this.game.repo.getCharacter(characterId);
    transaction(this.rooms.db, () => {
      this.rooms.addPlayer(room.id, user.id);
      this.rooms.setMemberCharacter(room.id, user.id, characterId);
    });
    this.system(room.id, m ? `${user.name} gioca con ${c.name}` : `${user.name} entra nella stanza con ${c.name}`);
    return room;
  }

  /** Crea il personaggio dell'account. Ne è permesso uno solo. */
  createCharacter(user: User, input: Omit<NewCharacter, "playerName">): Character {
    this.accounts.require(user.id, "gioco.gioca");
    if (this.rooms.characterOf(user.id) !== null) throw new ForbiddenError("Hai già un personaggio: ogni account ne ha uno solo");
    // Tutto sincrono: tra il controllo qui sopra e l'assegnazione non può infilarsi un'altra richiesta.
    const c = this.game.createCharacter({ ...input, playerName: user.name });
    this.rooms.setCharacterOwner(c.id, user.id);
    return c;
  }

  /** Creazione dal modulo dell'app o della pagina web: tutte le regole dell'SRD 5.2 controllate dal server. */
  createFromChoices(user: User, choice: CreationChoice): Character {
    this.accounts.require(user.id, "gioco.gioca");
    if (this.rooms.characterOf(user.id) !== null) throw new ForbiddenError("Hai già un personaggio: ogni account ne ha uno solo");
    const c = this.game.createFromChoices(choice, user.name);
    this.rooms.setCharacterOwner(c.id, user.id);
    return c;
  }

  /** Il personaggio dell'account, o null se non l'ha ancora creato. */
  characterOf(user: User): Character | null {
    const id = this.rooms.characterOf(user.id);
    return id === null ? null : this.game.repo.getCharacter(id);
  }

  leave(user: User, roomId: number): void {
    const m = this.requireMember(user, roomId);
    if (m.role === "master") throw new ForbiddenError("Il master non può lasciare la propria stanza");
    const combatLines = m.characterId ? this.combat.removeCharacter(roomId, m.characterId) : [];
    this.rooms.removeMember(roomId, user.id);
    this.system(roomId, [`${user.name} lascia la stanza`, ...combatLines].join("\n"));
    this.flush();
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
    if (this.rooms.getRoom(roomId).closedAt) throw new ForbiddenError("La stanza è chiusa: si può leggere ma non scrivere");
    const text = rawText.trim();
    if (text === "") throw new ForbiddenError("Messaggio vuoto");
    if (text.length > MAX_MESSAGE_LENGTH) throw new ForbiddenError(`Messaggio troppo lungo (max ${MAX_MESSAGE_LENGTH} caratteri)`);

    const base = { roomId, userId: user.id, clientId: clientId ?? null };
    const before = this.snapshot(roomId);
    const draft = member.role === "master" ? this.masterInput(member, roomId, text) : this.playerInput(member, roomId, text);
    // Automazioni dopo il comando: concentrazione, privo di sensi, risveglio.
    const beforeChars = new Map([...before].map(([id, json]) => [id, JSON.parse(json) as Character]));
    const extra = this.combat.afterCharacterChanges(roomId, beforeChars, this.roomCharacters(roomId));
    if (extra.length) draft.text = [draft.text, ...extra].join("\n");
    const event = this.rooms.addEvent({ ...base, ...draft });
    const changed = this.diff(roomId, before);
    this.emit(event, changed);
    this.flush();
    return { event, isNew: true, changed };
  }

  /** Manda lo stato del combattimento se è cambiato e consegna le notifiche in coda. */
  private flush() {
    const rooms = new Set<number>();
    for (const n of this.combat.takeNotices()) {
      rooms.add(n.roomId);
      for (const l of this.noticeListeners) l(n);
    }
    for (const roomId of this.watchedRooms()) {
      const sig = JSON.stringify(this.combatState(roomId, "master"));
      if (this.lastCombat.get(roomId) === sig) continue;
      this.lastCombat.set(roomId, sig);
      for (const l of this.combatListeners) l(roomId);
    }
  }

  /** Stanze in cui è successo qualcosa di recente (quelle con uno stato già noto o un combattimento aperto). */
  private watchedRooms(): number[] {
    const open = (this.rooms.db.prepare("SELECT room_id FROM combats WHERE status <> 'finito'").all() as { room_id: number }[]).map((r) => r.room_id);
    const withEffects = (this.rooms.db.prepare("SELECT DISTINCT room_id FROM effects").all() as { room_id: number }[]).map((r) => r.room_id);
    return [...new Set([...this.lastCombat.keys(), ...open, ...withEffects])];
  }

  private masterInput(master: Member, roomId: number, text: string): Draft {
    // "@Nome /comando": il master agisce su un personaggio della stanza.
    const on = /^@(.+?)\s+(\/.*)$/s.exec(text);
    if (on) {
      const target = this.rooms.memberByCharacterName(roomId, on[1]!);
      if (target?.characterId) {
        // Comandi di combattimento a nome di un personaggio (es. "@Elandor /effetto ... conc").
        const self: Target = { kind: "personaggio", id: target.characterId, name: target.characterName! };
        const asChar = this.combatCommand(master, roomId, on[2]!, text, self);
        if (asChar) return asChar;
        return this.command(master, roomId, target.characterId, on[2]!, text);
      }
      const monster = this.combat.findMonster(roomId, on[1]!);
      if (monster) return this.monsterCommand(master, roomId, monster.id, monster.name, on[2]!, text);
      return this.privateNote(master, text, `⚠️ Nessun personaggio o mostro chiamato ${on[1]} in questa stanza`);
    }
    if (!text.startsWith("/")) return { kind: "narrazione", text };

    const combat = this.combatCommand(master, roomId, text, text, null);
    if (combat) return combat;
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
    const self: Target | null = player.characterId
      ? { kind: "personaggio", id: player.characterId, name: player.characterName! }
      : null;
    const combat = this.combatCommand(player, roomId, text, text, self);
    if (combat) return combat;
    if (!player.characterId) {
      if (cmd === "tira" || cmd === "r") return this.roll(player, splitCommand(text).slice(1).join(""), text, false);
      return this.privateNote(player, text, "⚠️ Il tuo personaggio non è in questa stanza: esci e rientra con il codice d'invito");
    }
    return this.command(player, roomId, player.characterId, text, text);
  }

  /**
   * Comandi del combattimento e degli effetti. Restituisce null se il testo non è uno di questi.
   * `self` è il personaggio che agisce (il proprio per un giocatore, quello di "@Nome" per il master).
   */
  private combatCommand(who: Member, roomId: number, command: string, input: string, self: Target | null): Draft | null {
    const [cmd = "", ...rest] = splitCommand(command);
    const role = who.role;
    const caster = self ? { characterId: self.id, name: self.name } : { characterId: null, name: who.userName };
    const characterId = self?.id ?? null;
    let text: string;
    try {
      switch (cmd) {
        case "combattimento":
        case "combat":
        case "inizia":
          text = this.combat.start(roomId);
          break;
        case "mostro":
        case "mostri":
          text = this.combat.addMonsters(roomId, rest);
          break;
        case "avanti":
        case "turno":
        case "prossimo":
        case "fine":
        case "passo":
          text = this.combat.next(roomId, who.userId, role);
          break;
        case "termina":
          text = this.combat.end(roomId);
          break;
        case "ordine":
        case "iniziative":
          return this.privateNote(who, input, this.combat.orderText(roomId, role));
        case "timer":
          text = this.combat.setTimer(roomId, rest);
          break;
        case "effetto":
          text = this.combat.effectCommand(roomId, rest, self, caster);
          break;
        case "rimuovi":
        case "togli":
          text = this.combat.removeCommand(roomId, rest, self);
          break;
        case "effetti":
          return this.privateNote(who, input, this.combat.effectsText(roomId));
        default:
          return null;
      }
    } catch (err) {
      if (err instanceof CombatError) return this.privateNote(who, input, `⚠️ ${err.message}`);
      throw err;
    }
    return { kind: "comando", input, text, characterId, visibleTo: null };
  }

  /** Il master agisce su un mostro: "@Goblin 1 /danni 6", "@Goblin 1 /cura 3". */
  private monsterCommand(master: Member, roomId: number, monsterId: number, name: string, command: string, input: string): Draft {
    const [cmd = "", ...rest] = splitCommand(command);
    const self: Target = { kind: "mostro", id: monsterId, name };
    try {
      if (cmd === "danni" || cmd === "cura") {
        const n = Number(rest[0]);
        if (!Number.isInteger(n) || n < 0) throw new CombatError("Serve un numero intero");
        return { kind: "comando", input, text: this.combat.damageMonster(roomId, monsterId, n, cmd === "cura"), visibleTo: null };
      }
      if (cmd === "effetto" || cmd === "rimuovi" || cmd === "togli") {
        const text =
          cmd === "effetto"
            ? this.combat.effectCommand(roomId, rest, self, { characterId: null, name })
            : this.combat.removeCommand(roomId, rest, self);
        return { kind: "comando", input, text, visibleTo: null };
      }
      if (cmd === "tira" || cmd === "r") return this.roll(master, rest.join(""), input, false);
    } catch (err) {
      if (err instanceof CombatError) return this.privateNote(master, input, `⚠️ ${err.message}`);
      throw err;
    }
    return this.privateNote(master, input, `⚠️ Per i mostri ci sono /danni, /cura, /effetto, /rimuovi e /tira`);
  }

  private command(who: Member, roomId: number, characterId: number, command: string, input: string): Draft {
    const result = runCommand(this.game, characterId, command, {
      // I bersagli di "@Nome" devono essere nella stessa stanza: personaggi o mostri del combattimento.
      findTarget: (name): CommandTarget | undefined => {
        const m = this.rooms.memberByCharacterName(roomId, name);
        if (m?.characterId) return { id: m.characterId };
        const monster = this.combat.findMonster(roomId, name);
        return monster ? { creature: { id: monster.id, name: monster.name, armorClass: monster.armorClass } } : undefined;
      },
      afterCast: (outcome, target) => {
        let t: Target | null = null;
        if (target && "id" in target) t = { kind: "personaggio", id: target.id, name: this.game.repo.getCharacter(target.id).name };
        else if (target) t = { kind: "mostro", id: target.creature.id, name: target.creature.name };
        return this.combat.afterCast(roomId, characterId, outcome, t);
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

  /**
   * Il master schiera mostri o PNG dal bestiario del pannello: compare in chat come un suo comando,
   * con l'iniziativa tirata in automatico come per /mostro.
   */
  deployMonsters(
    userId: number,
    roomId: number,
    g: { name: string; count: number; bonus: number; hp: string | null; armorClass: number | null },
  ): RoomEvent {
    if (this.rooms.getRoom(roomId).closedAt) throw new ForbiddenError("La stanza è chiusa");
    let text: string;
    try {
      text = this.combat.addMonsterGroup(roomId, g);
    } catch (err) {
      if (err instanceof CombatError) throw new ForbiddenError(err.message);
      throw err;
    }
    const input = `📖 dal bestiario: ${g.name}${g.count > 1 ? ` x${g.count}` : ""}`;
    const event = this.rooms.addEvent({ roomId, userId, kind: "comando", input, text });
    this.emit(event, []);
    this.flush();
    return event;
  }

  /** Messaggio di sistema dai pannelli di gestione (giocatore allontanato, stanza chiusa...). */
  announce(roomId: number, text: string): RoomEvent {
    const event = this.system(roomId, text);
    this.flush();
    return event;
  }

  private system(roomId: number, text: string, changed: Character[] = []): RoomEvent {
    const event = this.rooms.addEvent({ roomId, kind: "sistema", text });
    this.emit(event, changed);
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
