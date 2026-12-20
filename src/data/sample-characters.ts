// Personaggi di esempio per provare il gioco sul database locale.
import type { NewCharacter } from "../core/types.js";

export const SAMPLE_CHARACTERS: NewCharacter[] = [
  {
    name: "Brunilde",
    playerName: "Daniele",
    classId: "guerriero",
    abilities: { FOR: 16, DES: 12, COS: 15, INT: 8, SAG: 13, CAR: 10 },
    armorClass: 18,
    skillProficiencies: ["atletica", "percezione"],
    knownSpells: [],
  },
  {
    name: "Elandor",
    playerName: "Giocatore 2",
    classId: "mago",
    abilities: { FOR: 8, DES: 14, COS: 13, INT: 16, SAG: 12, CAR: 10 },
    armorClass: 12,
    skillProficiencies: ["arcano", "storia"],
    knownSpells: ["dardo-di-fuoco", "luce", "dardo-incantato", "scudo", "sonno"],
  },
  {
    name: "Sorella Mirta",
    playerName: "Giocatore 3",
    classId: "chierico",
    abilities: { FOR: 14, DES: 10, COS: 13, INT: 10, SAG: 16, CAR: 12 },
    armorClass: 16,
    skillProficiencies: ["medicina", "religione"],
    knownSpells: ["fiamma-sacra", "luce", "cura-ferite", "parola-guaritrice", "benedizione"],
  },
  {
    name: "Vex",
    playerName: "Giocatore 4",
    classId: "ladro",
    abilities: { FOR: 10, DES: 16, COS: 12, INT: 13, SAG: 12, CAR: 14 },
    armorClass: 14,
    skillProficiencies: ["furtivita", "rapidita-di-mano", "inganno", "percezione"],
    knownSpells: [],
  },
];
