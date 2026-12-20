# Land — GdR play-by-chat in stile DnD con automazioni

Nucleo del gioco: regole, motore dei dadi, database locale e comandi da chat.
È la base su cui poggeranno il bot di chat e l'app mobile.

## Requisiti

- [Node.js](https://nodejs.org) 22.13 o successivo (usa il modulo SQLite integrato, nessun database da installare).

## Avvio rapido

```bash
npm install
npm run db:reset   # crea data/land.db con regole e 4 personaggi di esempio
npm run demo       # simula una piccola sessione di gioco in chat
npm test           # 63 test automatici
npm run typecheck  # controllo dei tipi TypeScript
```

Il database locale è `data/land.db` (escluso da git). Si può aprire con qualsiasi
visualizzatore SQLite, ad esempio [DB Browser for SQLite](https://sqlitebrowser.org).
`npm run demo` riusa il database esistente, quindi i PF e i PE si accumulano tra un'esecuzione e l'altra;
`npm run db:reset` riparte da zero.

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
- **SQLite locale** per sviluppo e test; lo schema è SQL standard e si potrà portare su PostgreSQL alla pubblicazione.
- **Dadi con generatore iniettabile**: i test usano un seme fisso, così i risultati sono riproducibili.

Meccaniche ispirate all'SRD 5.1 (CC-BY-4.0); nomi e descrizioni sono riscritti in italiano.
