// Personaggi di esempio per provare il gioco sul database locale.
// Sono creati con le stesse regole dei giocatori (point buy da 27 punti + background, SRD 5.2).
import { type CreationChoice, buildLevelOneCharacter } from "../core/creation.js";
import type { NewCharacter } from "../core/types.js";
import { BACKGROUNDS, CLASSES, SKILLS, SPELLS } from "./seed-data.js";

const CHOICES: (CreationChoice & { playerName: string })[] = [
  {
    name: "Brunilde", playerName: "Daniele", classId: "guerriero", backgroundId: "soldato",
    baseScores: { FOR: 15, DES: 12, COS: 14, INT: 8, SAG: 13, CAR: 10 }, // 9+4+7+0+5+2 = 27
    bonuses: { FOR: 2, COS: 1 }, // FOR 17, COS 15
    armorId: "cotta-di-maglia", shield: true, // CA 16 + 2 = 18
    skills: ["percezione", "sopravvivenza"], expertise: [], spells: [],
  },
  {
    name: "Elandor", playerName: "Giocatore 2", classId: "mago", backgroundId: "sapiente",
    baseScores: { FOR: 8, DES: 14, COS: 13, INT: 15, SAG: 12, CAR: 10 }, // 0+7+5+9+4+2 = 27
    bonuses: { INT: 2, COS: 1 }, // INT 17, COS 14
    armorId: null, shield: false, // CA 10 + 2 = 12
    skills: ["indagare", "natura"], expertise: [],
    spells: ["dardo-di-fuoco", "luce", "raggio-di-gelo", "dardo-incantato", "scudo", "sonno", "armatura-magica"],
  },
  {
    name: "Sorella Mirta", playerName: "Giocatore 3", classId: "chierico", backgroundId: "accolito",
    baseScores: { FOR: 14, DES: 10, COS: 13, INT: 8, SAG: 15, CAR: 12 }, // 7+2+5+0+9+4 = 27
    bonuses: { SAG: 2, CAR: 1 }, // SAG 17, CAR 13
    armorId: "giaco-di-maglia", shield: true, // CA 13 + 0 + 2 = 15
    skills: ["medicina", "persuasione"], expertise: [],
    spells: ["fiamma-sacra", "luce", "guida", "cura-ferite", "parola-guaritrice", "benedizione", "intralciare"],
  },
  {
    name: "Vex", playerName: "Giocatore 4", classId: "ladro", backgroundId: "criminale",
    baseScores: { FOR: 8, DES: 15, COS: 12, INT: 13, SAG: 12, CAR: 12 }, // 0+9+4+5+4+4 = 26
    bonuses: { DES: 2, COS: 1 }, // DES 17, COS 13
    armorId: "cuoio", shield: false, // CA 11 + 3 = 14
    skills: ["inganno", "percezione", "acrobazia", "indagare"], expertise: ["furtivita", "percezione"], spells: [],
  },
];

export const SAMPLE_CHARACTERS: NewCharacter[] = CHOICES.map(({ playerName, ...choice }) => ({
  ...buildLevelOneCharacter(choice, { classes: CLASSES, backgrounds: BACKGROUNDS, skills: SKILLS, spells: SPELLS }),
  playerName,
}));
