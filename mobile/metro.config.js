// Configurazione di Metro (il "bundler" di Expo).
// L'app riusa il codice condiviso del gioco che sta fuori da questa cartella:
//   ../src/core    regole pure (dadi, modificatori, livelli, slot...)
//   ../src/shared  tipi dei messaggi tra server e app
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const sharedRoots = [path.resolve(projectRoot, "../src/core"), path.resolve(projectRoot, "../src/shared")];

const config = getDefaultConfig(projectRoot);
config.watchFolders = [...(config.watchFolders ?? []), ...sharedRoots];

// Il codice condiviso è scritto per Node e importa i file con l'estensione ".js"
// (es. "./dice.js") anche se sul disco sono ".ts"; l'app fa lo stesso quando lo importa.
// Qui proviamo prima senza ".js", così Metro trova il file ".ts".
const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = defaultResolve ?? context.resolveRequest;
  if (moduleName.startsWith(".") && moduleName.endsWith(".js") && !context.originModulePath.includes("node_modules")) {
    try {
      return resolve(context, moduleName.slice(0, -3), platform);
    } catch {
      // se non c'è un .ts con quel nome, prova il percorso così com'è
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
