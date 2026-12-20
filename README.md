# Land — GdR play-by-chat in stile DnD con automazioni

Nucleo del gioco (regole, dadi, database locale, comandi da chat), server di chat
in tempo reale con stanze, master e giocatori, e app mobile Expo (cartella `mobile/`).

## Requisiti

- [Node.js](https://nodejs.org) 22.13 o successivo (usa il modulo SQLite integrato, nessun database da installare).

## Avvio rapido

```bash
npm install
npm run db:reset   # crea data/land.db con regole, 4 personaggi e una stanza di prova
npm run server     # avvia il server di chat su http://localhost:3000
npm run demo       # simula una piccola sessione di gioco in chat (senza server)
npm test           # 97 test automatici
npm run mobile:install && npm run mobile   # app per telefono con Expo Go (vedi sotto)
npm run typecheck  # controllo dei tipi TypeScript
```

Il database locale è `data/land.db` (escluso da git). Si può aprire con qualsiasi
visualizzatore SQLite, ad esempio [DB Browser for SQLite](https://sqlitebrowser.org).
`npm run demo` riusa il database esistente, quindi i PF e i PE si accumulano tra un'esecuzione e l'altra;
`npm run db:reset` riparte da zero.

## Server di chat in tempo reale

`npm run server` avvia HTTP + WebSocket sulla porta 3000 (variabili `PORT` e `DB_PATH` per cambiarle).
Aprendo http://localhost:3000 c'è una **chat di prova nel browser**: dopo `npm run db:reset` si entra come
`Master` oppure `Giocatore1`…`Giocatore4`, password `prova1234`, tutti già nella stanza "Taverna del Drago".
Apri due finestre (una da master, una da giocatore) per vedere i messaggi arrivare in tempo reale.

**Come funziona**

- Ogni stanza ha un **master** (chi la crea) e dei **giocatori**, che entrano con un codice d'invito
  e scelgono quale dei loro personaggi giocare. Un personaggio sta in una sola stanza alla volta.
- Tutto ciò che succede è un **evento** salvato in `room_events` con un id crescente: messaggi, narrazione
  del master, comandi con il loro risultato, ingressi e uscite. Riconnettendosi, il client chiede solo
  gli eventi dopo l'ultimo che ha visto.
- I comandi `/...` sono **eseguiti dal server**, che tira i dadi e aggiorna PF, slot e PE: il client non
  può barare. Dopo ogni comando il server manda a tutti le schede dei personaggi cambiati.
- Un invio con `clientId` già visto non viene rieseguito (niente doppi danni se la rete ripete il messaggio).
- Password salvate con scrypt; dei token di accesso si salva solo l'hash. Limite di messaggi al secondo
  per connessione, controllo "connessione viva" ogni 30 secondi, messaggi validati con Zod.

**Master e giocatori**

| Chi | Scrive | Effetto |
| --- | --- | --- |
| Giocatore | testo | parla come il suo personaggio |
| Giocatore | `/prova`, `/lancia`, `/tira`... | comando sul proprio personaggio; `@Nome` solo per personaggi della stanza |
| Master | testo | narrazione |
| Master | `@Nome /comando` | comando per quel personaggio, es. `@Brunilde /danni 7`, `@Elandor /pe 300` |
| Master | `/tira 2d6` | tiro pubblico senza personaggio |
| Tutti | `/segreto 1d20` | tiro visibile solo a chi tira e al master |

`/pe` e `/riposo` li può usare solo il master. Gli errori di un comando li vede solo chi l'ha scritto.

**API HTTP** (JSON; dopo l'accesso header `Authorization: Bearer <token>`)

| Metodo e percorso | A cosa serve |
| --- | --- |
| `POST /api/registrati`, `POST /api/accedi` | `{nome, password}` → `{user, token}` |
| `POST /api/esci` | invalida il token |
| `GET /api/io` | utente, sue stanze e suoi personaggi |
| `GET /api/regole` | classi, abilità e incantesimi (per creare il personaggio) |
| `POST /api/personaggi` | `{nome, classe, caratteristiche, classeArmatura, abilita, incantesimi}` |
| `POST /api/stanze` | `{nome}`: crea una stanza, chi la crea è master |
| `POST /api/stanze/entra` | `{codice}`: entra con il codice d'invito |
| `GET /api/stanze/:id` | membri, personaggi, ultimi eventi, utenti online |
| `GET /api/stanze/:id/eventi?dopo=N` | eventi visibili all'utente dopo l'id N |
| `POST /api/stanze/:id/personaggio` | `{personaggio}`: con quale personaggio giocare |
| `POST /api/stanze/:id/scrivi` | `{testo, clientId?}`: come il WebSocket, utile per bot e test |
| `POST /api/stanze/:id/lascia` | esce dalla stanza |

**WebSocket** su `ws://localhost:3000/ws?token=<token>`, messaggi JSON:

- dal client: `{type:"entra", stanza, dopo?}`, `{type:"scrivi", stanza, testo, clientId?}`,
  `{type:"scrivendo", stanza}`, `{type:"esci", stanza}`, `{type:"ping"}`
- dal server: `benvenuto`, `stanza` (stato completo), `evento`, `personaggio` (scheda aggiornata),
  `presenza` (chi è online), `scrivendo`, `inviato` (conferma di un `clientId`), `errore`, `pong`

## App mobile

La cartella `mobile/` contiene l'app per telefono (Expo, React Native): accesso, stanze, chat in tempo reale,
scheda del personaggio che si aggiorna da sola, tasti rapidi per tiri e incantesimi, creazione del personaggio.
Riusa le regole di `src/core` e i tipi dei messaggi di `src/shared`. Per provarla sul telefono con **Expo Go**
segui [mobile/README.md](mobile/README.md): in breve, `npm run server` in un Prompt dei comandi,
`npm run mobile` in un altro, e si inquadra il QR.

## Struttura

```
src/
  core/        regole pure, senza I/O (riusabili nell'app mobile)
    types.ts     personaggi, caratteristiche, classi, abilità, incantesimi
    dice.ts      motore dei dadi: 2d6+3, 4d6kh3, vantaggio/svantaggio, critici
    rules.ts     modificatori, competenza, PE→livello, PF, slot, prove, attacchi, CD
  data/        dati iniziali: 18 abilità, 6 classi, 12 incantesimi, personaggi di esempio
  db/          SQLite: schema con migrazioni, seed, repository
  game/
    service.ts   automazioni: salita di livello, slot, danni/cure al bersaglio, riposo, registro
    commands.ts  comandi testuali per la chat
  server/
    auth.ts      password (scrypt), token, codici d'invito
    rooms.ts     utenti, stanze, membri ed eventi nel database
    chat.ts      logica della chat: permessi master/giocatore, comandi, eventi (senza rete)
    protocol.ts  formato dei messaggi WebSocket
    app.ts       server HTTP + WebSocket
    main.ts      avvio (npm run server)
  shared/
    chat-types.ts  tipi dei messaggi tra server e app (usati da entrambi)
mobile/        app per telefono (Expo): vedi mobile/README.md
public/        chat di prova nel browser
scripts/       db:reset e demo
test/          test con Vitest
```

## Comandi di chat

| Comando | Esempio |
| --- | --- |
| `/tira <formula>` | `/tira 2d6+3`, `/tira 4d6kh3`, `/tira d%` |
| `/prova <abilità o caratteristica>` | `/prova furtività vantaggio cd 15`, `/prova FOR bonus 2` |
| `/ts <caratteristica>` | `/ts DES svantaggio cd 13` |
| `/iniziativa` | |
| `/lancia <incantesimo>` | `/lancia dardo di fuoco ca 13`, `/lancia cura ferite @Brunilde` |
| `/danni N`, `/cura N` | `/danni 7` |
| `/riposo` | riposo lungo: PF e slot al massimo |
| `/pe N` | `/pe 300` (sale di livello in automatico) |
| `/scheda`, `/aiuto` | |

## Automazioni già presenti

- Salita di livello automatica quando i PE superano la soglia, con PF, bonus di competenza e slot ricalcolati.
- Lancio di incantesimi che controlla gli incantesimi conosciuti, consuma lo slot, tira per colpire o fa tirare il TS al bersaglio (con i suoi valori, se è un personaggio), dimezza i danni se il TS riesce, e applica danni o cure.
- Colpi critici che raddoppiano i dadi dei danni; 1 naturale che manca sempre.
- Registro di gioco (`game_log`) con ogni tiro ed evento, pronto da mostrare nella chat.
- Validazione alla creazione: abilità permesse dalla classe, incantesimi della classe e del livello giusto, nomi unici.

## Scelte tecniche

- **TypeScript su Node.js**: lo stesso codice delle regole potrà girare nel server, nel bot e nell'app mobile (React Native / Expo).
- **Server senza framework**: `node:http` più la libreria `ws` e `zod` per validare. Node esegue un comando
  alla volta e SQLite è sincrono, quindi due comandi sullo stesso personaggio non si accavallano mai.
- **SQLite locale** per sviluppo e test; lo schema è SQL standard e si potrà portare su PostgreSQL alla pubblicazione.
- **Dadi con generatore iniettabile**: i test usano un seme fisso, così i risultati sono riproducibili.

Meccaniche ispirate all'SRD 5.1 (CC-BY-4.0); nomi e descrizioni sono riscritti in italiano.
