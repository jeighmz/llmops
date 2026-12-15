const FORBIDDEN =
  /\b(insert|update|delete|drop|alter|attach|detach|pragma|create|replace|vacuum|reindex|grant|revoke|copy|load_extension|begin|commit|rollback|transaction)\b/i;

export function guardSql(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/u, "");
  if (!trimmed) throw new Error("The query was empty.");
  if (trimmed.includes(";")) throw new Error("Only one statement is allowed.");
  if (!/^(select|with)\b/i.test(trimmed)) throw new Error("Only a SELECT query is allowed.");
  if (FORBIDDEN.test(trimmed)) throw new Error("That statement is not allowed.");
  if (/--|\/\*|\*\//.test(trimmed)) throw new Error("Comments are not allowed.");
  if (/\blimit\b/i.test(trimmed)) return trimmed;
  return `${trimmed}\nLIMIT 50`;
}
