# Land — GdR play-by-chat in stile DnD con automazioni

Nucleo del gioco (regole, dadi, database locale, comandi da chat), server di chat
in tempo reale con stanze, master e giocatori, automazioni di combattimento (iniziativa, turni con timer,
avvisi "tocca a te", effetti a durata) e app mobile Expo (cartella `mobile/`).

## Requisiti

- [Node.js](https://nodejs.org) 22.13 o successivo (usa il modulo SQLite integrato, nessun database da installare).

## Avvio rapido

```bash
npm install
npm run db:reset   # crea data/land.db con regole, 4 personaggi e una stanza di prova
npm run server     # avvia il server di chat su http://localhost:3000
npm run demo       # simula una piccola sessione di gioco in chat (senza server)
npm test           # 131 test automatici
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
Ci sono anche `Admin` e `Moderatore` (stessa password) per provare i livelli di account.
Apri due finestre (una da master, una da giocatore) per vedere i messaggi arrivare in tempo reale.

**Un personaggio per account.** Ogni giocatore vive un solo personaggio, sempre lo stesso. Il percorso è:

1. **Account**: "Nuovo account" (nome e password due volte) oppure "Accedi".
2. **Il tuo personaggio**: al primo accesso lo crei (classe, caratteristiche, abilità, incantesimi);
   dalle volte successive vedi la sua scheda e premi "Entra nel gioco".
3. **Stanze**: entri con il codice d'invito e il personaggio entra con te, senza doverlo scegliere.

Chi fa solo il master può proseguire senza personaggio (il master non ne ha bisogno). Per provare tutto il
percorso registra un account nuovo; quelli di prova `Giocatore1`…`Giocatore4` hanno già il loro personaggio.

**Regole di creazione (SRD 5.2.1)**, controllate dal server; pagina web e app mostrano i numeri in anteprima:

- **Caratteristiche**: point buy con **27 punti**, ogni punteggio da 8 a 15 (costi 9→1, 10→2, 11→3, 12→4, 13→5, 14→7, 15→9).
  La schiera standard 15, 14, 13, 12, 10, 8 costa esattamente 27.
- **Background** (Accolito, Criminale, Sapiente, Soldato): +2 e +1, oppure +1/+1/+1, su tre caratteristiche fisse; dà 2 abilità.
- **Abilità**: esattamente quante ne dà la classe, dalla sua lista, più le 2 del background; il Ladro sceglie la Maestria in 2 (competenza doppia).
- **CA**: calcolata dall'armatura del pacchetto iniziale della classe (10 + DES senza armatura; leggera + DES; media + DES max 2; pesante fissa; scudo +2).
- **PF**: dado vita massimo + COS al 1° livello, poi valore fisso (d6→4, d8→5, d10→6) + COS, minimo 1 per livello.
- **Incantesimi al 1° livello**: Mago e Chierico 3 trucchetti + 4, Bardo 2 + 4, Paladino 2 (lancia già dal 1° livello).
- **Tiri salvezza**: modificatore + competenza (+2 al 1° livello) in quelli della classe. Iniziativa = DES, Percezione passiva = 10 + Percezione.

**Come funziona**

- Ogni stanza ha un **master** (chi la crea) e dei **giocatori**, che entrano con un codice d'invito
  portando il proprio personaggio (uno per account). Un personaggio sta in una sola stanza alla volta:
  per entrare in un'altra bisogna prima lasciare quella in cui si gioca.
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
| `GET /api/io` | utente, sue stanze e il suo personaggio (`personaggio`, `null` se va ancora creato) |
| `GET /api/regole` | classi, abilità, incantesimi, background, armature e point buy (per creare il personaggio) |
| `POST /api/personaggi` | `{nome, classe, background, caratteristiche, aumenti, armatura, scudo, abilita, maestria, incantesimi}`: crea il personaggio dell'account (403 se c'è già, 400 se non rispetta le regole); CA e PF li calcola il server |
| `POST /api/stanze` | `{nome}`: crea una stanza, chi la crea è master |
| `POST /api/stanze/entra` | `{codice}`: entra con il codice d'invito, insieme al proprio personaggio (403 se non c'è o gioca altrove) |
| `GET /api/stanze/:id` | membri, personaggi, ultimi eventi, utenti online |
| `GET /api/stanze/:id/eventi?dopo=N` | eventi visibili all'utente dopo l'id N |
| `POST /api/stanze/:id/scrivi` | `{testo, clientId?}`: come il WebSocket, utile per bot e test |
| `POST /api/stanze/:id/lascia` | esce dalla stanza |
| `POST /api/notifiche` | `{token}`: token Expo del telefono per le notifiche push |
| `POST /api/notifiche/rimuovi` | `{token}`: smette di mandare push a quel telefono |

**Livelli di account e permessi.** Ogni account ha un livello, e ogni livello ha tutti i permessi di quelli sotto più i suoi:

| Livello | Cosa aggiunge |
|---|---|
| Giocatore | crea il personaggio, entra nelle stanze; (in arrivo) messaggi privati, leggere e scrivere nelle bacheche |
| Master | apre stanze e ne fa il master; pannello del master |
| Moderatore | vede gli account, sospende e riattiva quelli di livello inferiore; (in arrivo) modera bacheche e segnalazioni |
| Admin | cambia livello e permessi singoli degli account; riepilogo del gioco; gestisce tutte le stanze |

- I nuovi account partono come **Giocatore**. Chi aveva già aperto una stanza diventa **Master** con la migrazione.
- L'admin può anche **concedere o togliere un singolo permesso** a un account (es. un giocatore che può aprire stanze).
- Si agisce solo su account di livello più basso del proprio (l'admin anche sugli altri admin), mai sul proprio.
- Un account **sospeso** (per N giorni o a tempo indeterminato) viene scollegato subito e non può accedere fino alla scadenza.
- Il server controlla sempre i permessi; pagina e app li usano solo per mostrare o nascondere i tasti.
- Tutto è in `src/shared/permissions.ts`: per cambiare cosa può fare un livello basta modificare quella tabella.
- Ogni cambio finisce nel registro (`account_log`), insieme alle azioni sulle stanze. Nella pagina web il tasto **🛡️ Pannello staff** (moderatori e admin) apre la gestione.
- Su un server nuovo il primo admin si crea dalla riga di comando: `npm run admin -- NomeAccount`
  (oppure `npm run admin -- NomeAccount master`; `npm run admin` da solo elenca gli account con il livello).

API: `GET /api/permessi` (livelli e permessi), `GET /api/io` (dà anche `utente.role` e `utente.permissions`),
`GET /api/admin/utenti`, `GET /api/admin/utenti/:id` (con il suo registro), `GET /api/admin/registro`,
`POST /api/admin/utenti/:id/ruolo {ruolo}`, `POST /api/admin/utenti/:id/permessi {permesso, concesso: true|false|null}`,
`POST /api/admin/utenti/:id/sospendi {giorni|null, motivo}`, `POST /api/admin/utenti/:id/riattiva`.

## Pannelli di gestione

**🎲 Pannello del master** (livello Master e sopra; nella pagina web in alto, nell'app nell'elenco delle stanze):

- le sue stanze: codice d'invito (copia, nuovo codice), rinomina, **chiudi** (si legge ma non si scrive, il combattimento finisce) e riapri;
- i giocatori con il personaggio (PF, CA, PE): **PE**, **danni**, **cura**, "PE a tutti", "riposo lungo per tutti", **allontana**
  (esce anche dall'ordine dei turni; per rientrare serve il codice d'invito);
- il combattimento: ordine, PF dei mostri, Inizia / Avanti / Timer / Termina, danni e cure ai mostri, effetti;
- il **bestiario**: 8 schede di base dall'SRD 5.2 (Goblin, Lupo, Scheletro, Zombi, Bandito, Ogre, Guardia, Popolano) più le proprie
  (mostri e **PNG**, con PF anche come formula di dadi, CA, iniziativa e note). **Schiera** ne mette N nel combattimento con
  l'iniziativa tirata in automatico; un PNG si può anche **far parlare** in chat;
- il registro della stanza (chi ha chiuso, allontanato, cambiato codice...).

I comandi di gioco del pannello passano dalla chat come se il master li scrivesse (`@Nome /pe 300`...): restano nella cronologia.

**🛡️ Pannello staff** (moderatori e admin): **Riepilogo** con i numeri del gioco (admin), **Account** con ricerca, livello,
sospensioni ed eccezioni ai permessi (moderatori: solo vedere e sospendere), **Stanze** (admin: tutte le stanze, chiudi/riapri,
"Gestisci" apre la stanza nel pannello del master, dove l'admin può anche **cambiare il master**), **Registro** dello staff.
L'app ha una versione essenziale (i permessi singoli si cambiano dalla pagina web).

| Metodo e indirizzo | Cosa fa |
|---|---|
| `GET /api/master/stanze` | le stanze di cui sei master |
| `GET /api/master/stanze/:id` | stanza, membri, personaggi, combattimento (vista del master), effetti, registro |
| `POST /api/master/stanze/:id/rinomina` | `{nome}` |
| `POST /api/master/stanze/:id/codice` | nuovo codice d'invito |
| `POST /api/master/stanze/:id/chiudi` · `/riapri` | chiude o riapre la stanza |
| `POST /api/master/stanze/:id/espelli` | `{utente, motivo?}` allontana un giocatore |
| `POST /api/master/stanze/:id/schiera` | `{scheda, quanti}` schiera dal bestiario nel combattimento |
| `POST /api/master/stanze/:id/master` | `{utente}` solo admin: nuovo master (il vecchio esce) |
| `GET /api/master/bestiario` · `POST /api/master/bestiario` | schede di base e tue · nuova scheda `{tipo, nome, pf, ca, iniziativa, note}` |
| `POST /api/master/bestiario/:id` · `DELETE /api/master/bestiario/:id` | modifica · cancella una tua scheda |
| `GET /api/admin/stanze` · `GET /api/admin/statistiche` | tutte le stanze · numeri del gioco (admin) |
| `GET /api/admin/registro?utente=&stanza=` | registro dello staff, filtrabile |

Le azioni sulle stanze le può fare il master della stanza oppure chi ha il permesso `stanze.gestisci` (admin).

**WebSocket** su `ws://localhost:3000/ws?token=<token>`, messaggi JSON:

- dal client: `{type:"entra", stanza, dopo?}`, `{type:"scrivi", stanza, testo, clientId?}`,
  `{type:"scrivendo", stanza}`, `{type:"esci", stanza}`, `{type:"ping"}`
- dal server: `benvenuto`, `stanza` (stato completo, con combattimento ed effetti), `evento`, `personaggio` (scheda aggiornata),
  `presenza` (chi è online), `scrivendo`, `inviato` (conferma di un `clientId`), `combattimento`
  (ordine, round, turno, timer ed effetti; i PF dei mostri solo al master), `notifica` ("tocca a te"),
  `account` (livello o permessi cambiati), `uscito` (non sei più nella stanza), `errore`, `pong`. Un account sospeso viene chiuso con il codice 4003.

## Combattimento ed effetti (automazioni)

**Come si gioca uno scontro**

1. Il master aggiunge i nemici: `/mostro Goblin x3 +2 pf 2d6 ca 15` (3 goblin, iniziativa +2, PF tirati a dadi per ognuno, CA 15).
2. `/combattimento`: il server tira l'**iniziativa** di tutti i personaggi della stanza e dei mostri, li mette in ordine
   (a parità vince la DES più alta) e annuncia il primo turno. Chi entra dopo si aggiunge riscrivendo `/combattimento`.
3. Chi è di turno riceve **"⚔️ Tocca a te!"**: avviso nella pagina e nell'app se ce l'ha aperta, notifica push sul
   telefono se non ce l'ha (per i mostri l'avviso va al master).
4. Il giocatore chiude il suo turno con `/fine`; il master può sempre passare con `/avanti`. Dopo l'ultimo inizia
   un nuovo round. `/ordine` mostra l'ordine, `/termina` chiude lo scontro.

**Timer del turno**: `/timer 5m` (anche `90s`, `12h` per il gioco lento) manda un promemoria a metà tempo e avvisa a
tempo scaduto; `/timer 5m salta` passa da solo al turno successivo. `/timer off` lo spegne. Il timer è salvato nel
database: se il server si riavvia riprende da dove era.

**Effetti a durata**: `/effetto avvelenato 3 round @Vex`, `/effetto prono @Goblin 1`,
`/rimuovi avvelenato @Vex`, `/effetti`. La durata si conta in round dal turno di chi ha creato l'effetto e
alla scadenza l'effetto sparisce con un messaggio. Le condizioni note cambiano **da sole** i tiri:

| Effetto | Conseguenza automatica |
| --- | --- |
| Avvelenato, Spaventato | svantaggio a prove e attacchi |
| Accecato, Prono | svantaggio agli attacchi |
| Trattenuto | svantaggio agli attacchi e ai TS su DES |
| Paralizzato, Stordito, Pietrificato, Privo di sensi | TS su FOR e DES falliti in automatico |
| Invisibile | vantaggio agli attacchi |
| Benedizione / Intralcio | +1d4 / -1d4 ad attacchi e TS |
| Ispirato | vantaggio alle prove |

Gli altri nomi (es. "Scudo della fede") restano promemoria con la loro durata.

**Incantesimi**: chi ha una durata lascia l'effetto sul bersaglio (Benedizione, Intralciare, Blocca Persone →
Paralizzato se il TS fallisce, Sonno → Privo di sensi, Scudo sull'incantatore). Gli incantesimi possono colpire i mostri:
`/lancia dardo di fuoco @Goblin 1` usa la CA del goblin e gli toglie i PF.

**Concentrazione**: un nuovo incantesimo a concentrazione fa finire il precedente; chi si concentra e subisce danni
tira in automatico un TS su COS (CD 10 o metà dei danni) e, se fallisce, l'effetto finisce. Il master può segnare una
concentrazione a mano: `@Elandor /effetto Scudo della fede 10 conc @Brunilde`.

**A terra e morte**: a 0 PF il personaggio diventa *Privo di sensi* e perde la concentrazione; in combattimento, al
suo turno il server tira il **TS contro la morte** (10+ successo, 1 vale due fallimenti, 20 torna in piedi con 1 PF;
3 successi = stabile, 3 fallimenti = morto). Una cura lo rimette in piedi. Una ferita sveglia chi dorme per Sonno.

**Mostri**: `@Goblin 1 /danni 6`, `@Goblin 1 /cura 3`, `@Goblin 1 /effetto prono`. A 0 PF il mostro è sconfitto ed esce
dai turni; quando lo sono tutti il server lo dice. I giocatori vedono solo "illeso / ferito / malconcio / quasi a terra".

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
    combat.ts    condizioni, durate in round, ordine di iniziativa, concentrazione, TS contro la morte
  data/        dati iniziali: 18 abilità, 6 classi, 15 incantesimi, personaggi di esempio
  db/          SQLite: schema con migrazioni, seed, repository
  game/
    service.ts   automazioni: salita di livello, slot, danni/cure al bersaglio, riposo, registro
    commands.ts  comandi testuali per la chat
  server/
    auth.ts      password (scrypt), token, codici d'invito
    accounts.ts  livelli di account, permessi singoli, sospensioni, registro dello staff
    management.ts pannelli del master e dell'admin: stanze, giocatori, bestiario, statistiche
    errors.ts    errori di accesso (401) e di permesso (403)
    rooms.ts     utenti, stanze, membri ed eventi nel database
    chat.ts      logica della chat: permessi master/giocatore, comandi, eventi (senza rete)
    combat.ts    combattimento, timer dei turni, mostri ed effetti a durata (salvati nel database)
    push.ts      notifiche push tramite Expo
    protocol.ts  formato dei messaggi WebSocket
    app.ts       server HTTP + WebSocket
    main.ts      avvio (npm run server)
  shared/
    chat-types.ts  tipi dei messaggi tra server e app (usati da entrambi)
    permissions.ts livelli di account e permessi (usati da server, pagina e app)
mobile/        app per telefono (Expo): vedi mobile/README.md
public/        chat di prova nel browser
scripts/       db:reset, demo e admin (cambia il livello di un account)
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
| `/effetto <nome> [N round\|min] [conc] [@Bersaglio]` | `/effetto avvelenato 3 round @Vex` |
| `/rimuovi <nome> [@Bersaglio]`, `/effetti` | `/rimuovi avvelenato @Vex` |
| `/fine` | finisce il tuo turno in combattimento |
| `/ordine` | ordine di iniziativa |
| solo master: `/mostro`, `/combattimento`, `/avanti`, `/timer`, `/termina` | vedi "Combattimento ed effetti" |

## Automazioni già presenti

- Combattimento: iniziativa automatica, ordine dei turni, round, timer con promemoria, avvisi "tocca a te",
  effetti a durata con conseguenze sui tiri, concentrazione, TS contro la morte (vedi sopra).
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

Meccaniche dal System Reference Document 5.2.1 di Wizards of the Coast LLC, disponibile su
https://www.dndbeyond.com/srd con licenza Creative Commons Attribution 4.0 (CC-BY-4.0); nomi e descrizioni sono riscritti in italiano.
