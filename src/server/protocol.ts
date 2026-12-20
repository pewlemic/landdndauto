// Formato dei messaggi WebSocket tra app e server. Validato con Zod: il server
// non si fida mai di ciò che arriva dal client.
import { z } from "zod";
import type { Character } from "../core/types.js";
import type { Member, RoomEvent } from "./rooms.js";

const roomId = z.number().int().positive();

export const ClientMessage = z.discriminatedUnion("type", [
  /** Apre la stanza: il server manda membri, personaggi e ultimi eventi (o quelli dopo `dopo`). */
  z.object({ type: z.literal("entra"), stanza: roomId, dopo: z.number().int().nonnegative().optional() }),
  /** Smette di ricevere gli eventi della stanza (senza uscirne come membro). */
  z.object({ type: z.literal("esci"), stanza: roomId }),
  /** Scrive nella stanza: messaggio, narrazione o comando "/..." eseguito sul server. */
  z.object({
    type: z.literal("scrivi"),
    stanza: roomId,
    testo: z.string().min(1).max(2000),
    /** Id scelto dal client: se lo stesso invio arriva due volte, il comando non viene ripetuto. */
    clientId: z.string().min(1).max(64).optional(),
  }),
  /** Indicatore "sta scrivendo...". */
  z.object({ type: z.literal("scrivendo"), stanza: roomId }),
  z.object({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export type ServerMessage =
  | { type: "benvenuto"; utente: { id: number; name: string } }
  | {
      type: "stanza";
      stanza: { id: number; name: string; inviteCode: string | null; ruolo: string };
      membri: Member[];
      personaggi: Character[];
      eventi: RoomEvent[];
      online: number[];
    }
  | { type: "evento"; evento: RoomEvent }
  | { type: "personaggio"; stanza: number; personaggio: Character }
  | { type: "presenza"; stanza: number; online: number[] }
  | { type: "scrivendo"; stanza: number; utente: number }
  | { type: "inviato"; clientId: string; evento: number; nuovo: boolean }
  | { type: "errore"; messaggio: string; clientId?: string }
  | { type: "pong" };
