// Cambia il livello di un account dalla riga di comando, senza passare dalla pagina.
// Serve soprattutto la prima volta su un server nuovo, quando non c'è ancora nessun admin.
//   npm run admin -- Daniele            -> rende Daniele admin
//   npm run admin -- Daniele master     -> lo rende master
//   npm run admin                       -> elenca gli account con il loro livello
import { DEFAULT_DB_PATH, openDatabase } from "../src/db/database.js";
import { AccountService } from "../src/server/accounts.js";
import { RoomRepository } from "../src/server/rooms.js";
import { ACCOUNT_ROLES, ROLE_LABELS, isAccountRole } from "../src/shared/permissions.js";

const [name, role = "admin"] = process.argv.slice(2);
const db = openDatabase(process.env.DB_PATH ?? DEFAULT_DB_PATH);
const rooms = new RoomRepository(db);
const accounts = new AccountService(db);

if (!name) {
  const rows = db.prepare("SELECT id FROM users ORDER BY id").all() as { id: number }[];
  for (const { id } of rows) {
    const u = accounts.summary(id);
    console.log(`${u.name.padEnd(20)} ${ROLE_LABELS[u.role]}${u.suspended ? "  (sospeso)" : ""}`);
  }
} else if (!isAccountRole(role)) {
  console.error(`Livello sconosciuto "${role}". Livelli: ${ACCOUNT_ROLES.join(", ")}`);
  process.exitCode = 1;
} else {
  const user = rooms.findUserByName(name);
  if (!user) {
    console.error(`Nessun account si chiama "${name}"`);
    process.exitCode = 1;
  } else {
    accounts.setRole(null, user.id, role);
    console.log(`${user.name} ora è ${ROLE_LABELS[role]}`);
  }
}
db.close();
