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
  /* 3: combattimento, effetti a durata, notifiche push */ `
  ALTER TABLE spells ADD COLUMN concentration INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE spells ADD COLUMN condition TEXT;       -- effetto che lascia sul bersaglio (es. "paralizzato")

  -- Un solo combattimento aperto per stanza. "preparazione": il master sta aggiungendo i mostri.
  CREATE TABLE combats (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id              INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    status               TEXT NOT NULL CHECK (status IN ('preparazione','attivo','finito')),
    round                INTEGER NOT NULL DEFAULT 0,
    turn_combatant_id    INTEGER,                    -- chi sta agendo ora
    turn_seconds         INTEGER,                    -- timer del turno (NULL = nessun timer)
    auto_skip            INTEGER NOT NULL DEFAULT 0, -- 1 = a tempo scaduto passa al successivo
    turn_started_ms      INTEGER,                    -- inizio del turno attuale (ms da epoch)
    reminder_stage       INTEGER NOT NULL DEFAULT 0, -- 0 niente, 1 promemoria a metà, 2 tempo scaduto
    created_at           TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX combats_open ON combats(room_id) WHERE status <> 'finito';

  -- Partecipanti: personaggi (character_id) o mostri del master (con PF e CA propri).
  CREATE TABLE combatants (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    combat_id       INTEGER NOT NULL REFERENCES combats(id) ON DELETE CASCADE,
    character_id    INTEGER REFERENCES characters(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    initiative      INTEGER NOT NULL,
    init_bonus      INTEGER NOT NULL DEFAULT 0,
    hp              INTEGER,
    max_hp          INTEGER,
    armor_class     INTEGER,
    death_successes INTEGER NOT NULL DEFAULT 0,
    death_failures  INTEGER NOT NULL DEFAULT 0,
    out             TEXT CHECK (out IN ('sconfitto','morto','stabile'))  -- NULL = in gioco
  );
  CREATE UNIQUE INDEX combatants_name ON combatants(combat_id, name COLLATE NOCASE);

  -- Effetti attivi: condizioni, incantesimi e potenziamenti, su un personaggio o su un mostro.
  -- La durata si conta in round dal turno di chi l'ha creato ("ancora"), come da regolamento.
  CREATE TABLE effects (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id             INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    character_id        INTEGER REFERENCES characters(id) ON DELETE CASCADE,
    combatant_id        INTEGER REFERENCES combatants(id) ON DELETE CASCADE,
    name                TEXT NOT NULL,
    concentration       INTEGER NOT NULL DEFAULT 0,  -- 1 = finisce se l'incantatore perde la concentrazione
    caster_character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
    caster_name         TEXT,
    duration_rounds     INTEGER,                     -- NULL = finché non viene tolto
    expires_round       INTEGER,                     -- round in cui finisce (solo in combattimento)
    anchor_combatant_id INTEGER,                     -- all'inizio del turno di chi finisce
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (character_id IS NOT NULL OR combatant_id IS NOT NULL)
  );
  CREATE INDEX effects_room ON effects(room_id);

  -- Token Expo dei telefoni per le notifiche push ("tocca a te").
  CREATE TABLE push_tokens (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  /* 4: un solo personaggio per account */ `
  -- Database creati prima di questa regola: ogni utente tiene il primo personaggio creato,
  -- gli altri restano senza proprietario (e lasciano le stanze in cui giocavano).
  UPDATE characters SET owner_user_id = NULL
   WHERE owner_user_id IS NOT NULL
     AND id <> (SELECT min(c2.id) FROM characters c2 WHERE c2.owner_user_id = characters.owner_user_id);
  UPDATE room_members SET character_id = NULL
   WHERE character_id IS NOT NULL
     AND character_id NOT IN (SELECT id FROM characters WHERE owner_user_id = room_members.user_id);
  CREATE UNIQUE INDEX characters_owner ON characters(owner_user_id) WHERE owner_user_id IS NOT NULL;
  `,
  /* 5: creazione secondo l'SRD 5.2 (background, armatura, Maestria, incantesimi al 1° livello) */ `
  ALTER TABLE classes ADD COLUMN armor_training      TEXT NOT NULL DEFAULT '[]';  -- JSON: ["leggera","scudo"]
  ALTER TABLE classes ADD COLUMN starting_armor      TEXT NOT NULL DEFAULT '[]';  -- JSON: id delle armature
  ALTER TABLE classes ADD COLUMN cantrips_at_level1  INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE classes ADD COLUMN spells_at_level1    INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE classes ADD COLUMN expertise_at_level1 INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE characters ADD COLUMN background_id TEXT;
  ALTER TABLE characters ADD COLUMN armor_id      TEXT;
  ALTER TABLE characters ADD COLUMN shield        INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE characters ADD COLUMN expertise     TEXT NOT NULL DEFAULT '[]';     -- JSON: id delle abilità
  `,
  /* 6: livelli di account, permessi singoli, sospensioni e registro delle azioni dello staff */ `
  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'giocatore'
    CHECK (role IN ('giocatore','master','moderatore','admin'));
  ALTER TABLE users ADD COLUMN suspended_until  TEXT;   -- ISO 8601; '9999-12-31' = a tempo indeterminato
  ALTER TABLE users ADD COLUMN suspended_reason TEXT;
  -- Chi aveva già aperto una stanza continua a poterlo fare.
  UPDATE users SET role = 'master' WHERE id IN (SELECT created_by FROM rooms);

  -- Eccezioni al livello: granted = 1 concede il permesso, 0 lo toglie.
  CREATE TABLE user_permissions (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL,
    granted    INTEGER NOT NULL CHECK (granted IN (0,1)),
    PRIMARY KEY (user_id, permission)
  );

  -- Chi ha cambiato livello, permessi o sospensione di chi, e quando (servirà al pannello admin).
  CREATE TABLE account_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    target_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
    action     TEXT NOT NULL,     -- 'ruolo', 'permesso', 'sospensione', 'riattivazione'
    detail     TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX account_log_target ON account_log(target_id, id);
  `,
  /* 7: pannelli di gestione: stanze chiuse, registro delle stanze, bestiario del master */ `
  ALTER TABLE rooms ADD COLUMN closed_at TEXT;          -- NULL = aperta; chiusa = si legge ma non si scrive
  -- Il registro dello staff segna anche le azioni sulle stanze (chiusure, giocatori allontanati...).
  ALTER TABLE account_log ADD COLUMN room_id INTEGER REFERENCES rooms(id) ON DELETE SET NULL;
  CREATE INDEX account_log_room ON account_log(room_id, id);

  -- Bestiario: mostri e PNG pronti da schierare nel combattimento con un tocco.
  -- owner_id NULL = scheda di base, visibile a tutti i master (dati dell'SRD 5.2).
  CREATE TABLE monster_templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL DEFAULT 'mostro' CHECK (kind IN ('mostro','png')),
    name        TEXT NOT NULL,
    hp          TEXT,                 -- formula dei PF, es. "2d8+2" (tirata a ogni schieramento) o un numero
    armor_class INTEGER,
    init_bonus  INTEGER NOT NULL DEFAULT 0,
    notes       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX monster_templates_owner ON monster_templates(owner_id);
  INSERT INTO monster_templates (owner_id, kind, name, hp, armor_class, init_bonus, notes) VALUES
    (NULL, 'mostro', 'Goblin', '3d6', 15, 2, 'Scimitarra +4 (1d6+2 taglienti), arco corto +4 (1d6+2 perforanti)'),
    (NULL, 'mostro', 'Lupo', '2d8+2', 12, 2, 'Morso +4 (1d6+2 perforanti), può buttare a terra'),
    (NULL, 'mostro', 'Scheletro', '2d8+4', 14, 3, 'Spada corta +5 (1d6+3), arco corto +5 (1d6+3); vulnerabile ai contundenti'),
    (NULL, 'mostro', 'Zombi', '2d8+6', 8, -2, 'Schianto +3 (1d8+1 contundenti); Tenacia da non morto'),
    (NULL, 'mostro', 'Bandito', '2d8+2', 12, 1, 'Scimitarra +3 (1d6+1), balestra leggera +3 (1d8+1)'),
    (NULL, 'mostro', 'Ogre', '8d10+24', 11, -1, 'Randello pesante +6 (2d8+4 contundenti), giavellotto +6 (2d6+4)'),
    (NULL, 'png', 'Guardia', '2d8+2', 16, 1, 'Lancia +3 (1d6+1 perforanti)'),
    (NULL, 'png', 'Popolano', '1d8', 10, 0, 'Bastone +2 (1d4 contundenti)');
  `,
];
