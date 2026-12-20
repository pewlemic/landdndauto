// Migrazioni dello schema SQLite. Ogni voce si applica una sola volta, in ordine;
// per cambiare lo schema si aggiunge una nuova voce in fondo, senza modificare le vecchie.

export const MIGRATIONS: string[] = [
  /* 1: schema iniziale */ `
  CREATE TABLE skills (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    ability  TEXT NOT NULL CHECK (ability IN ('FOR','DES','COS','INT','SAG','CAR'))
  );

  CREATE TABLE classes (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    hit_die              INTEGER NOT NULL CHECK (hit_die IN (6,8,10,12)),
    primary_ability      TEXT NOT NULL,
    saving_throws        TEXT NOT NULL,          -- JSON: ["FOR","COS"]
    skill_choices        TEXT NOT NULL,          -- JSON: id delle abilità
    skill_count          INTEGER NOT NULL,
    caster_type          TEXT NOT NULL CHECK (caster_type IN ('nessuno','completo','mezzo')),
    spellcasting_ability TEXT
  );

  CREATE TABLE spells (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    level         INTEGER NOT NULL CHECK (level BETWEEN 0 AND 9),
    school        TEXT NOT NULL,
    casting_time  TEXT NOT NULL,
    range         TEXT NOT NULL,
    duration      TEXT NOT NULL,
    description   TEXT NOT NULL,
    effect_dice   TEXT,
    effect_type   TEXT NOT NULL CHECK (effect_type IN ('danno','cura','nessuno')),
    save_ability  TEXT,
    attack_roll   INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE spell_classes (
    spell_id TEXT NOT NULL REFERENCES spells(id) ON DELETE CASCADE,
    class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    PRIMARY KEY (spell_id, class_id)
  );

  CREATE TABLE characters (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    player_name  TEXT NOT NULL,
    class_id     TEXT NOT NULL REFERENCES classes(id),
    level        INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 20),
    xp           INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
    str INTEGER NOT NULL, dex INTEGER NOT NULL, con INTEGER NOT NULL,
    int INTEGER NOT NULL, wis INTEGER NOT NULL, cha INTEGER NOT NULL,
    max_hp       INTEGER NOT NULL,
    current_hp   INTEGER NOT NULL,
    armor_class  INTEGER NOT NULL,
    spell_slots  TEXT NOT NULL DEFAULT '[]',     -- JSON: slot rimasti per livello
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE character_skills (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    skill_id     TEXT NOT NULL REFERENCES skills(id),
    PRIMARY KEY (character_id, skill_id)
  );

  CREATE TABLE character_spells (
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    spell_id     TEXT NOT NULL REFERENCES spells(id),
    PRIMARY KEY (character_id, spell_id)
  );

  -- Storico di tiri ed eventi automatici: è il "registro" della chat di gioco.
  CREATE TABLE game_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL,     -- tiro, attacco, incantesimo, livello, riposo, danni, cure
    text         TEXT NOT NULL,
    total        INTEGER,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX game_log_character ON game_log(character_id, id);
  `,

  /* 2: utenti, stanze di gioco e registro eventi della chat */ `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,                 -- scrypt: sale:hash in esadecimale
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Si salva solo l'hash SHA-256 del token: chi legge il database non può impersonare nessuno.
  CREATE TABLE auth_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  ALTER TABLE characters ADD COLUMN owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

  CREATE TABLE rooms (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT NOT NULL,
    invite_code    TEXT NOT NULL UNIQUE,
    created_by     INTEGER NOT NULL REFERENCES users(id),
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE room_members (
    room_id      INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role         TEXT NOT NULL CHECK (role IN ('master','giocatore')),
    character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
    joined_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (room_id, user_id)
  );
  -- Un personaggio sta in una sola stanza alla volta.
  CREATE UNIQUE INDEX room_members_character ON room_members(character_id) WHERE character_id IS NOT NULL;

  -- Ogni cosa che succede nella stanza è un evento immutabile con un id crescente:
  -- i client si risincronizzano chiedendo "gli eventi dopo l'id N".
  CREATE TABLE room_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id      INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('messaggio','narrazione','comando','sistema')),
    input        TEXT,               -- il testo scritto, per i comandi
    text         TEXT NOT NULL,      -- cosa mostrare in chat
    visible_to   INTEGER REFERENCES users(id),  -- NULL = tutti; altrimenti solo quell'utente e il master
    client_id    TEXT,               -- id scelto dal client per non eseguire due volte lo stesso invio
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX room_events_room ON room_events(room_id, id);
  CREATE UNIQUE INDEX room_events_client ON room_events(room_id, user_id, client_id) WHERE client_id IS NOT NULL;
  `,
];
