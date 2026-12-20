// Password e token di accesso. Solo moduli integrati di Node (node:crypto).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 32;

/** Restituisce "sale:hash" in esadecimale, pronto da salvare nel database. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}

/** Token casuale da consegnare al client (l'app lo conserva e lo manda a ogni richiesta). */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Nel database si salva solo questo hash, mai il token in chiaro. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Codice d'invito leggibile, senza caratteri che si confondono (0/O, 1/I). */
export function newInviteCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(6);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}
