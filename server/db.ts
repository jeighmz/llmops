import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE berths (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  max_loa_m REAL NOT NULL,
  max_draft_m REAL NOT NULL,
  kind TEXT NOT NULL
);
CREATE TABLE vessels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  flag TEXT NOT NULL,
  type TEXT NOT NULL,
  loa_m REAL NOT NULL,
  draft_m REAL NOT NULL
);
CREATE TABLE movements (
  id INTEGER PRIMARY KEY,
  vessel_id INTEGER NOT NULL REFERENCES vessels(id),
  berth_id INTEGER NOT NULL REFERENCES berths(id),
  arrived TEXT NOT NULL,
  departed TEXT,
  delay_min INTEGER NOT NULL
);
CREATE TABLE cargo (
  id INTEGER PRIMARY KEY,
  movement_id INTEGER NOT NULL REFERENCES movements(id),
  commodity TEXT NOT NULL,
  tons INTEGER NOT NULL
);
CREATE INDEX idx_mov_berth ON movements(berth_id);
CREATE INDEX idx_mov_vessel ON movements(vessel_id);
CREATE INDEX idx_cargo_movement ON cargo(movement_id);
CREATE INDEX idx_cargo_commodity ON cargo(commodity);
`;

export const SCHEMA_DOC = `Tables (SQLite):
berths(id, name, max_loa_m, max_draft_m, kind)
  names: North 1, North 2, South 1, South 2, Grain, Tanker, RoRo, Lay-by
vessels(id, name, flag, type, loa_m, draft_m)
  flag: Norway, Panama, Liberia, Marshall Islands, Britain, Netherlands, Denmark, Japan
  type: Bulk, Tanker, Container, RoRo
movements(id, vessel_id, berth_id, arrived, departed, delay_min)
  arrived/departed are ISO timestamps. departed is null while the vessel is still alongside.
  delay_min is minutes late.
cargo(id, movement_id, commodity, tons)
  commodity: grain, crude, containers, cars, fertilizer
Dates run from January through March 2026.`;

type Berth = { id: number; name: string; maxLoa: number; maxDraft: number; kind: string };
type Vessel = { id: number; name: string; flag: string; type: string; loa: number; draft: number };

const BERTHS: Array<[string, number, number, string]> = [
  ["North 1", 200, 11, "container"],
  ["North 2", 160, 9.5, "container"],
  ["South 1", 250, 13, "bulk"],
  ["South 2", 180, 10, "bulk"],
  ["Grain", 220, 12, "grain"],
  ["Tanker", 240, 14, "tanker"],
  ["RoRo", 190, 9, "roro"],
  ["Lay-by", 140, 8, "layby"],
];

const NAMES = [
  "Mare",
  "Ada Foss",
  "Northgale",
  "Petrel",
  "Kestrel",
  "Hugin",
  "Sable",
  "Orion",
  "Brine",
  "Cinder",
  "Lark",
  "Plover",
  "Hart",
  "Wren",
  "Aster",
  "Quay",
  "Loom",
  "Fjord",
  "Cedar",
  "Maple",
  "Iris",
  "Opal",
  "Nimbus",
  "Puffin",
];

const FLAGS = [
  "Panama",
  "Norway",
  "Liberia",
  "Marshall Islands",
  "Britain",
  "Netherlands",
  "Denmark",
  "Japan",
];

const TYPES = ["Tanker", "Bulk", "Container", "RoRo"];

const COMMODITY: Record<string, string> = {
  container: "containers",
  bulk: "fertilizer",
  grain: "grain",
  tanker: "crude",
  roro: "cars",
  layby: "grain",
};

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);

  const insertBerth = db.prepare(
    "INSERT INTO berths (id, name, max_loa_m, max_draft_m, kind) VALUES (?, ?, ?, ?, ?)",
  );
  const berths: Berth[] = BERTHS.map(([name, maxLoa, maxDraft, kind], index) => {
    const berth = { id: index + 1, name, maxLoa, maxDraft, kind };
    insertBerth.run(berth.id, berth.name, berth.maxLoa, berth.maxDraft, berth.kind);
    return berth;
  });

  const rng = mulberry32(2026);
  const insertVessel = db.prepare(
    "INSERT INTO vessels (id, name, flag, type, loa_m, draft_m) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const vessels: Vessel[] = NAMES.map((name, index) => {
    const type = TYPES[index % TYPES.length] ?? "Bulk";
    const flag = FLAGS[Math.floor(index / TYPES.length) % FLAGS.length] ?? "Norway";
    let loa = 140;
    let draft = 9;
    if (index === 0) {
      loa = 230;
      draft = 14.2;
    } else if (type === "Tanker") {
      loa = round1(180 + rng() * 80);
      draft = round1(10 + rng() * 4.5);
    } else if (type === "Bulk") {
      loa = round1(150 + rng() * 100);
      draft = round1(8 + rng() * 5);
    } else if (type === "Container") {
      loa = round1(130 + rng() * 90);
      draft = round1(7.5 + rng() * 4);
    } else {
      loa = round1(120 + rng() * 80);
      draft = round1(6.5 + rng() * 3.5);
    }
    const vessel = { id: index + 1, name, flag, type, loa, draft };
    insertVessel.run(vessel.id, vessel.name, vessel.flag, vessel.type, vessel.loa, vessel.draft);
    return vessel;
  });

  const insertMove = db.prepare(
    "INSERT INTO movements (id, vessel_id, berth_id, arrived, departed, delay_min) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertCargo = db.prepare(
    "INSERT INTO cargo (id, movement_id, commodity, tons) VALUES (?, ?, ?, ?)",
  );
  const origin = Date.parse("2026-01-06T06:00:00Z");
  const span = 74 * 24 * 60 * 60 * 1000;
  const calls = 180;

  for (let i = 0; i < calls; i++) {
    const vessel = vessels[Math.floor(rng() * vessels.length)] ?? vessels[0];
    const fitting = berths.filter((berth) => vessel.loa <= berth.maxLoa && vessel.draft <= berth.maxDraft);
    const preferFit = rng() < 0.72 && fitting.length > 0;
    const choices = preferFit ? fitting : berths;
    const berth = choices[Math.floor(rng() * choices.length)] ?? berths[0];
    const arrivedMs = origin + Math.floor(rng() * span);
    const stillAlongside = i >= calls - 6;
    const stayMs = (8 + Math.floor(rng() * 28)) * 60 * 60 * 1000;
    const arrived = new Date(arrivedMs).toISOString();
    const departed = stillAlongside ? null : new Date(arrivedMs + stayMs).toISOString();
    const base = vessel.type === "Tanker" ? 70 : vessel.type === "Bulk" ? 35 : 15;
    const delay = Math.round(base + rng() * rng() * 200);
    const id = i + 1;
    insertMove.run(id, vessel.id, berth.id, arrived, departed, delay);
    const commodity = COMMODITY[berth.kind] ?? "grain";
    const tons = 1500 + Math.floor(rng() * 42000);
    insertCargo.run(id, id, commodity, tons);
  }

  return db;
}

const db = createDatabase();

export function execute(sql: string): Record<string, unknown>[] {
  const rows = db.prepare(sql).all();
  return rows.map((row) => ({ ...(row as Record<string, unknown>) }));
}
