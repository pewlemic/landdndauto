// Livelli di account e permessi. Un solo file, condiviso da server, pagina web e app:
// per cambiare cosa può fare un livello basta modificare la tabella ROLE_PERMISSIONS qui sotto.
//
// I livelli sono una scala: ognuno ha tutti i permessi di quelli sotto, più i suoi.
// Oltre al livello, l'admin può concedere o togliere un singolo permesso a un singolo account
// (es. un giocatore fidato che può aprire stanze senza diventare master).
// Il server controlla sempre i permessi: l'app e la pagina li usano solo per mostrare o nascondere i tasti.

export const ACCOUNT_ROLES = ["giocatore", "master", "moderatore", "admin"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const ROLE_LABELS: Record<AccountRole, string> = {
  giocatore: "Giocatore",
  master: "Master",
  moderatore: "Moderatore",
  admin: "Admin",
};

/** Ogni funzione del gioco ha il suo permesso. "futuro" = la funzione arriverà nei prossimi passi. */
export const PERMISSIONS = {
  // giocatore
  "gioco.gioca": "Creare il personaggio ed entrare nelle stanze con il codice d'invito",
  "messaggi.privati": "Mandare messaggi privati agli altri account (futuro)",
  "bacheche.leggi": "Leggere le bacheche (futuro)",
  "bacheche.scrivi": "Aprire discussioni e rispondere nelle bacheche (futuro)",
  // master
  "stanze.crea": "Aprire stanze di gioco e farne il master",
  "pannello.master": "Pannello del master: le sue stanze, i giocatori, il bestiario di mostri e PNG, il combattimento",
  // moderatore
  "utenti.vedi": "Vedere l'elenco degli account",
  "utenti.sospendi": "Sospendere e riattivare gli account di livello inferiore",
  "bacheche.modera": "Spostare, chiudere e cancellare discussioni delle bacheche (futuro)",
  "messaggi.modera": "Leggere le segnalazioni dei messaggi privati (futuro)",
  // admin
  "utenti.ruoli": "Cambiare il livello degli account e i permessi singoli",
  "pannello.admin": "Pannello di amministrazione: statistiche del gioco",
  "stanze.gestisci": "Gestire tutte le stanze: chiuderle, riaprirle, cambiarne il master, allontanare giocatori",
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** Permessi che ogni livello aggiunge a quelli dei livelli sotto. */
export const ROLE_PERMISSIONS: Record<AccountRole, Permission[]> = {
  giocatore: ["gioco.gioca", "messaggi.privati", "bacheche.leggi", "bacheche.scrivi"],
  master: ["stanze.crea", "pannello.master"],
  moderatore: ["utenti.vedi", "utenti.sospendi", "bacheche.modera", "messaggi.modera"],
  admin: ["utenti.ruoli", "pannello.admin", "stanze.gestisci"],
};

export function roleRank(role: AccountRole): number {
  return ACCOUNT_ROLES.indexOf(role);
}

export function isAccountRole(value: unknown): value is AccountRole {
  return typeof value === "string" && (ACCOUNT_ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && value in PERMISSIONS;
}

/** Tutti i permessi del livello (compresi quelli dei livelli sotto). */
export function permissionsOfRole(role: AccountRole): Permission[] {
  const rank = roleRank(role);
  return ACCOUNT_ROLES.filter((r) => roleRank(r) <= rank).flatMap((r) => ROLE_PERMISSIONS[r]);
}

/** Permessi effettivi: quelli del livello, più i concessi, meno i tolti. */
export function effectivePermissions(role: AccountRole, overrides: Partial<Record<Permission, boolean>> = {}): Permission[] {
  const set = new Set(permissionsOfRole(role));
  for (const [p, granted] of Object.entries(overrides) as [Permission, boolean][]) {
    if (granted) set.add(p);
    else set.delete(p);
  }
  return ALL_PERMISSIONS.filter((p) => set.has(p));
}

/** Vero se l'utente (come lo manda il server) ha il permesso. Per pagina e app: mostrare o nascondere i tasti. */
export function hasPermission(user: { permissions?: readonly string[] } | null | undefined, permission: Permission): boolean {
  return !!user?.permissions?.includes(permission);
}
