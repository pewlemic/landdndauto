// Errori che il server traduce in risposte HTTP: 401 accesso, 403 permesso negato.
export class AuthError extends Error {}
export class ForbiddenError extends Error {}
