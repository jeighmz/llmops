export type Plan = { ok: true; sql: string; intent: string } | { ok: false; message: string };

const FAIL =
  "Try delay by berth or flag, cargo tons, vessels that cannot fit a berth, or which vessels waited longest.";

const BERTHS: Array<[string, string]> = [
  ["north 1", "North 1"],
  ["north 2", "North 2"],
  ["south 1", "South 1"],
  ["south 2", "South 2"],
  ["lay by", "Lay-by"],
  ["grain", "Grain"],
  ["tanker", "Tanker"],
  ["roro", "RoRo"],
];

const FLAGS: Array<[string, string]> = [
  ["marshall islands", "Marshall Islands"],
  ["netherlands", "Netherlands"],
  ["liberia", "Liberia"],
  ["norway", "Norway"],
  ["panama", "Panama"],
  ["britain", "Britain"],
  ["denmark", "Denmark"],
  ["japan", "Japan"],
  ["uk", "Britain"],
];

const TYPES: Array<[string, string]> = [
  ["container", "Container"],
  ["tanker", "Tanker"],
  ["bulk", "Bulk"],
  ["roro", "RoRo"],
];

const COMMODITIES = ["fertilizer", "containers", "grain", "crude", "cars"] as const;

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  jan: "01",
  feb: "02",
  mar: "03",
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function normalize(question: string): string {
  return question
    .toLowerCase()
    .replace(/lay-by/g, "lay by")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function findBerth(question: string): string | null {
  for (const [needle, name] of BERTHS) {
    if (question.includes(needle)) return name;
  }
  return null;
}

function findFlag(question: string): string | null {
  for (const [needle, name] of FLAGS) {
    if (new RegExp(`\\b${needle}\\b`).test(question)) return name;
  }
  return null;
}

function findType(question: string): string | null {
  for (const [needle, name] of TYPES) {
    if (new RegExp(`\\b${needle}\\b`).test(question)) return name;
  }
  return null;
}

function findCommodity(question: string): string | null {
  return COMMODITIES.find((name) => question.includes(name)) ?? null;
}

function monthClause(question: string, column: string): string {
  for (const [name, month] of Object.entries(MONTHS)) {
    if (!new RegExp(`\\b${name}\\b`).test(question)) continue;
    const start = `2026-${month}-01`;
    const next = month === "12" ? "2027-01-01" : `2026-${String(Number(month) + 1).padStart(2, "0")}-01`;
    return `${column} >= '${start}' AND ${column} < '${next}'`;
  }
  return "";
}

function topCount(question: string): number {
  const digit = question.match(/\b(?:top|first)\s+(\d{1,2})\b/) ?? question.match(/\b(\d{1,2})\s+(?:vessels|ships|berths)\b/);
  if (digit?.[1]) return clamp(Number(digit[1]), 1, 20);
  for (const [word, value] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${word}\\b`).test(question) && /\b(vessels|ships|berths)\b/.test(question)) return value;
  }
  return 5;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function andWhere(parts: string[]): string {
  const present = parts.filter(Boolean);
  return present.length ? `WHERE ${present.join(" AND ")}` : "";
}

export function compile(question: string): Plan {
  const q = normalize(question);
  if (!q) return { ok: false, message: "Ask a question first." };

  const berth = findBerth(q);
  const flag = findFlag(q);
  const type = findType(q);
  const month = monthClause(q, "m.arrived");

  const cannotFit =
    /\b(fit|fits|fitting|draft|draught|loa)\b/.test(q) &&
    /\b(cannot|cant|too|unable|exceed|deeper|longer|wont|not)\b/.test(q);

  if (cannotFit || /\btoo (deep|long|big)\b/.test(q)) {
    if (!berth) return { ok: false, message: "Name a berth, such as North 2." };
    return {
      ok: true,
      intent: "vessels that do not fit a berth",
      sql: `SELECT v.name AS vessel, v.flag, v.type, v.draft_m, v.loa_m
FROM vessels v
JOIN berths b ON b.name = ${quote(berth)}
WHERE v.draft_m > b.max_draft_m OR v.loa_m > b.max_loa_m
ORDER BY v.draft_m DESC`,
    };
  }

  if (/\b(tons|tonnes|cargo)\b/.test(q)) {
    const commodity = findCommodity(q);
    const commoditySql = commodity ? `c.commodity = ${quote(commodity)}` : "";
    if (/\bberths?\b/.test(q)) {
      return {
        ok: true,
        intent: "cargo by berth",
        sql: `SELECT b.name AS berth, c.commodity, SUM(c.tons) AS tons, COUNT(*) AS loads
FROM cargo c
JOIN movements m ON m.id = c.movement_id
JOIN berths b ON b.id = m.berth_id
${andWhere([commoditySql, month])}
GROUP BY b.id, c.commodity
ORDER BY tons DESC`,
      };
    }
    return {
      ok: true,
      intent: "cargo tons",
      sql: `SELECT c.commodity, SUM(c.tons) AS tons, COUNT(*) AS loads
FROM cargo c
JOIN movements m ON m.id = c.movement_id
${andWhere([commoditySql, month])}
GROUP BY c.commodity
ORDER BY tons DESC`,
    };
  }

  if (/\bdelay\b/.test(q) && /\bflags?\b/.test(q)) {
    return {
      ok: true,
      intent: "average delay by flag",
      sql: `SELECT v.flag, ROUND(AVG(m.delay_min), 1) AS avg_delay_min, COUNT(*) AS calls
FROM movements m
JOIN vessels v ON v.id = m.vessel_id
${andWhere([month])}
GROUP BY v.flag
ORDER BY avg_delay_min DESC`,
    };
  }

  if (/\bdelay\b/.test(q) && /\btypes?\b/.test(q)) {
    return {
      ok: true,
      intent: "average delay by type",
      sql: `SELECT v.type, ROUND(AVG(m.delay_min), 1) AS avg_delay_min, COUNT(*) AS calls
FROM movements m
JOIN vessels v ON v.id = m.vessel_id
${andWhere([month])}
GROUP BY v.type
ORDER BY avg_delay_min DESC`,
    };
  }

  if (/\bberths?\b/.test(q) && /\bdelay\b/.test(q)) {
    const berthSql = berth ? `b.name = ${quote(berth)}` : "";
    return {
      ok: true,
      intent: "average delay by berth",
      sql: `SELECT b.name AS berth, ROUND(AVG(m.delay_min), 1) AS avg_delay_min, COUNT(*) AS calls
FROM movements m
JOIN berths b ON b.id = m.berth_id
${andWhere([berthSql, month])}
GROUP BY b.id
ORDER BY avg_delay_min DESC`,
    };
  }

  if (/\b(vessels?|ships?)\b/.test(q) && /\b(delay|waited|waiting)\b/.test(q)) {
    const limit = topCount(q);
    return {
      ok: true,
      intent: "vessels by total delay",
      sql: `SELECT v.name AS vessel, v.flag, SUM(m.delay_min) AS total_delay_min, COUNT(*) AS calls
FROM movements m
JOIN vessels v ON v.id = m.vessel_id
${andWhere([flag ? `v.flag = ${quote(flag)}` : "", type ? `v.type = ${quote(type)}` : "", month])}
GROUP BY v.id
ORDER BY total_delay_min DESC
LIMIT ${limit}`,
    };
  }

  if (/\bbusiest\b/.test(q)) {
    return {
      ok: true,
      intent: "busiest berth",
      sql: `SELECT b.name AS berth, COUNT(*) AS calls, SUM(c.tons) AS tons
FROM movements m
JOIN berths b ON b.id = m.berth_id
JOIN cargo c ON c.movement_id = m.id
${andWhere([month])}
GROUP BY b.id
ORDER BY calls DESC`,
    };
  }

  if (/\b(alongside|in port|not departed)\b/.test(q)) {
    return {
      ok: true,
      intent: "vessels still alongside",
      sql: `SELECT v.name AS vessel, b.name AS berth, m.arrived, m.delay_min
FROM movements m
JOIN vessels v ON v.id = m.vessel_id
JOIN berths b ON b.id = m.berth_id
WHERE m.departed IS NULL
ORDER BY m.arrived`,
    };
  }

  if (/^\s*how many\b/.test(q) || /\bnumber of\b/.test(q) || /\bcount of\b/.test(q)) {
    if (/\b(vessels?|ships?)\b/.test(q)) {
      return {
        ok: true,
        intent: "count vessels",
        sql: `SELECT COUNT(*) AS vessels
FROM vessels v
${andWhere([flag ? `v.flag = ${quote(flag)}` : "", type ? `v.type = ${quote(type)}` : ""])}`,
      };
    }
    if (/\bberths?\b/.test(q)) {
      return {
        ok: true,
        intent: "count berths",
        sql: `SELECT COUNT(*) AS berths FROM berths`,
      };
    }
    return {
      ok: true,
      intent: "count calls",
      sql: `SELECT COUNT(*) AS calls
FROM movements m
JOIN vessels v ON v.id = m.vessel_id
JOIN berths b ON b.id = m.berth_id
${andWhere([
        flag ? `v.flag = ${quote(flag)}` : "",
        type ? `v.type = ${quote(type)}` : "",
        berth ? `b.name = ${quote(berth)}` : "",
        month,
      ])}`,
    };
  }

  if (/\b(list|show)\b/.test(q) && /\bberths?\b/.test(q)) {
    return {
      ok: true,
      intent: "list berths",
      sql: `SELECT name AS berth, max_loa_m, max_draft_m, kind FROM berths ORDER BY name`,
    };
  }

  if (/\b(list|show)\b/.test(q) && /\b(vessels?|ships?)\b/.test(q)) {
    return {
      ok: true,
      intent: "list vessels",
      sql: `SELECT name AS vessel, flag, type, loa_m, draft_m
FROM vessels v
${andWhere([flag ? `v.flag = ${quote(flag)}` : "", type ? `v.type = ${quote(type)}` : ""])}
ORDER BY name`,
    };
  }

  return { ok: false, message: FAIL };
}
