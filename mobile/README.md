# Land — app mobile (Expo)

App per telefono del GdR: accesso, stanze, chat di gioco in tempo reale, scheda del personaggio
che si aggiorna da sola, tasti rapidi per tiri e incantesimi, creazione del personaggio.
Usa le stesse regole del server (cartella `../src/core`) e gli stessi tipi dei messaggi (`../src/shared`).

## Provarla sul telefono (Windows, Expo Go)

1. Sul telefono installa **Expo Go** dal Play Store o dall'App Store.
2. Telefono e PC devono essere sulla **stessa rete Wi-Fi**.
3. Sul PC apri il Prompt dei comandi nella cartella del progetto e avvia il server di gioco:
   ```
   npm install
   npm run db:reset
   npm run server
   ```
   La prima volta Windows chiede se consentire a Node.js l'accesso alla rete: scegli **Consenti** (reti private).
4. Apri un **secondo** Prompt dei comandi nella stessa cartella e avvia l'app:
   ```
   npm run mobile:install
   npm run mobile
   ```
   Compare un codice QR.
5. Inquadra il QR: su Android con l'app Expo Go ("Scan QR code"), su iPhone con la Fotocamera.
6. Entra con `Giocatore1` / `prova1234` (oppure `Master`, `Moderatore` o `Admin`, stessa password: il livello dell'account compare accanto al nome).

L'app trova da sola l'indirizzo del server (è lo stesso PC che le manda il QR, porta 3000).
Se non si collega, nella schermata di accesso scrivi in "Indirizzo del server" l'IP del PC,
che trovi con il comando `ipconfig` (riga "Indirizzo IPv4"), ad esempio `http://192.168.1.20:3000`.

Si può provare anche nel browser del PC: nel Prompt dove gira `npm run mobile` premi **w**.

## Cosa c'è

| Schermata | Cosa fa |
| --- | --- |
| Accesso | entra o crea un account; l'accesso resta salvato (cifrato) sul telefono |
| Crea il tuo personaggio | al primo accesso: classe, caratteristiche (schiera standard o 🎲 4d6), abilità e incantesimi di 1° livello. Uno solo per account |
| Il tuo personaggio | a ogni accesso: la scheda del tuo personaggio e "Entra nel gioco" |
| Le tue stanze | stanze in cui sei, entra con un codice d'invito (il personaggio entra con te), crea una stanza (diventi master) |
| Stanza › Chat | messaggi in tempo reale, "sta scrivendo...", tiri privati, tasti rapidi (d20, iniziativa, prove, incantesimo, danni, cure, PE e riposo per il master) |
| Stanza › Scheda | PF e PE con barre, caratteristiche, tiri salvezza, abilità, slot e incantesimi: tocca per tirare. Ultimo tiro in evidenza |
| Stanza › Turni | combattimento: round, ordine di iniziativa con chi agisce ora, PF, effetti attivi e conto alla rovescia del timer. Il master aggiunge mostri, avvia, passa il turno e imposta il timer; il giocatore di turno ha "Fine turno" |
| Stanza › Gruppo | chi è online, PF di tutti, codice d'invito (solo master) |

Il master sceglie un **bersaglio** (es. Brunilde) e i tasti rapidi e i comandi `/...` agiscono su quel personaggio
(l'app scrive per lui `@Brunilde /danni 7`). Il testo normale del master resta narrazione.

Se la rete cade, l'app si ricollega da sola e scarica solo i messaggi persi; ogni invio ha un id,
quindi un comando non viene mai eseguito due volte.

## Avvisi "tocca a te"

- **Con l'app aperta** (anche se sei in un'altra scheda): striscia dorata in alto, vibrazione e, se l'app è in
  sottofondo, una notifica sul telefono. Funziona anche con Expo Go. Tocca **⚔️ Turni › Attiva le notifiche** per dare il permesso.
- **Con l'app chiusa** servono le notifiche push di Expo. In Expo Go su Android non arrivano più (lo ha deciso Expo),
  quindi bisogna creare una *development build* dell'app:
  1. crea un account gratuito su [expo.dev](https://expo.dev) e nel Prompt dei comandi, nella cartella `mobile`,
     scrivi `npx eas-cli login` e poi `npx eas-cli init` (aggiunge il `projectId` in `app.json`);
  2. `npx eas-cli build --profile development --platform android` crea l'app da installare sul telefono;
  3. aprila, entra e tocca **Attiva le notifiche**: il telefono manda il suo token al server, che da quel momento
     ti avvisa con una notifica push quando tocca a te e non hai la stanza aperta.

Il server spedisce le push tramite il servizio gratuito di Expo (`exp.host`). Per spegnerle avvia il server con `PUSH=off`.

## Struttura

```
App.tsx               navigazione tra le schermate e accesso salvato
metro.config.js       permette di importare ../src/core e ../src/shared
src/logic.ts          logica pura (scheda, comandi, eventi): testata in ../test/mobile-logic.test.ts
src/api.ts            chiamate HTTP al server
src/useRoom.ts        WebSocket della stanza con riconnessione automatica (anche stato del combattimento e avvisi)
src/notifications.ts  notifiche "tocca a te": locali con l'app aperta, push con l'app chiusa
src/storage.ts        accesso salvato (SecureStore sul telefono, localStorage sul web)
src/screens/          Accesso, Il tuo personaggio, Crea personaggio, Stanze, Stanza, Pannello master, Pannello staff
src/components/       Scheda del personaggio, pannello dei turni, pulsanti, barre, finestre dal basso
```

Controlli: `npm run typecheck` qui dentro; i test della logica girano con `npm test` nella cartella principale.
