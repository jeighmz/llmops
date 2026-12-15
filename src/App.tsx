import { useEffect, useRef, useState } from "react";
import { callCostUsd } from "../shared/cost.ts";
import { EXAMPLES } from "../shared/examples.ts";
import { DEFAULT_PEOPLE, DEFAULT_SLOTS, MAX_PEOPLE, SLOT_CHOICES, expectedP95 } from "../shared/latency.ts";
import { Chart } from "./Chart.tsx";
import { formatMs, formatUsd } from "./format.ts";

type Timing = { totalMs: number; queueMs: number; generateMs: number; sqlMs: number };

type Answer = {
  question: string;
  sql: string;
  planner: "compiler" | "model" | "cache";
  model?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  tokens?: { input: number; output: number };
  timing: Timing;
};

type LoadRun = {
  people: number;
  slots: number;
  p50Ms: number;
  p95Ms: number;
  queueP50Ms: number;
  sqlP50Ms: number;
  run: RunLog;
};

type PoolLive = { size: number; inUse: number; waiting: number };

type TraceEntry = {
  user: number;
  ok: boolean;
  queueMs: number;
  generateMs: number;
  sqlMs: number;
  totalMs: number;
  finishedMs: number;
  error?: string;
};

type RunLog = {
  id: number;
  people: number;
  slots: number;
  budgetMs: number;
  entries: TraceEntry[];
};

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || "The request failed.");
  return data;
}

const LABELS: Record<string, string> = {
  avg_delay_min: "avg delay, min",
  total_delay_min: "total delay, min",
  delay_min: "delay, min",
  draft_m: "draft, m",
  loa_m: "length, m",
  max_loa_m: "max length, m",
  max_draft_m: "max draft, m",
};

function columnName(key: string): string {
  return LABELS[key] ?? key.replaceAll("_", " ");
}

function formatCell(value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return String(value);
}

function traceLine(entry: TraceEntry, perCall: number | null): string {
  if (!entry.ok) return entry.error ?? "The query failed.";
  const timing = `${formatMs(entry.totalMs)} · queue ${formatMs(entry.queueMs)} · slot ${formatMs(entry.generateMs)} · sql ${formatMs(entry.sqlMs)}`;
  return perCall == null ? timing : `${timing} · ${formatUsd(perCall)}`;
}

function modelName(answer: Answer | null): string {
  if (!answer) return "—";
  if (answer.model) return answer.model;
  if (answer.planner === "cache") return "Cache";
  return "—";
}

function timingSentence(answer: Answer): string {
  const taken = formatMs(answer.timing.totalMs);
  if (answer.planner === "cache") return `Answered from cache in ${taken}.`;
  if (answer.planner === "model") {
    const used = answer.tokens ? ` ${answer.tokens.input + answer.tokens.output} tokens.` : "";
    return `Answered by the model in ${taken}.${used}`;
  }
  const waited = answer.timing.queueMs >= 5 ? ` Waited ${formatMs(answer.timing.queueMs)} for a slot.` : "";
  return `Answered in ${taken}.${waited}`;
}

export function App() {
  const [question, setQuestion] = useState<string>(EXAMPLES[0]);
  const [measuredQuestion, setMeasuredQuestion] = useState<string>(EXAMPLES[0]);
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  const [people, setPeople] = useState(DEFAULT_PEOPLE);
  const [slots, setSlots] = useState<(typeof SLOT_CHOICES)[number]>(DEFAULT_SLOTS);
  const [measuring, setMeasuring] = useState(false);
  const [run, setRun] = useState<LoadRun | null>(null);
  const [points, setPoints] = useState<Array<{ people: number; slots: number; p95: number; question: string }>>([]);
  const [live, setLive] = useState<PoolLive | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [log, setLog] = useState<RunLog | null>(null);

  const measuredSql = answer && answer.question.trim() === measuredQuestion.trim() ? answer.sql : "";
  const requestRef = useRef({ people, slots, question: measuredQuestion, sql: measuredSql });
  requestRef.current = { people, slots, question: measuredQuestion, sql: measuredSql };
  const inflight = useRef(false);
  const pending = useRef(false);
  const shownRunId = useRef(0);
  const acceptNew = useRef(false);
  const logList = useRef<HTMLOListElement>(null);
  const runRef = useRef<() => Promise<void>>(async () => {});

  runRef.current = async () => {
    if (inflight.current) {
      pending.current = true;
      return;
    }
    inflight.current = true;
    setMeasuring(true);
    setLoadError(null);
    try {
      do {
        pending.current = false;
        acceptNew.current = true;
        setLog(null);
        const snapshot = { ...requestRef.current };
        const report = await postJson<LoadRun>("/api/load", {
          people: snapshot.people,
          slots: snapshot.slots,
          question: snapshot.question,
          sql: snapshot.sql || undefined,
        });
        if (
          pending.current ||
          snapshot.people !== requestRef.current.people ||
          snapshot.slots !== requestRef.current.slots ||
          snapshot.question !== requestRef.current.question ||
          snapshot.sql !== requestRef.current.sql
        ) {
          pending.current = true;
          continue;
        }
        setRun(report);
        shownRunId.current = report.run.id;
        acceptNew.current = false;
        setLog(report.run);
        setPoints((current) => {
          const rest = current.filter(
            (point) => !(point.slots === report.slots && point.people === report.people && point.question === snapshot.question),
          );
          return [...rest, { people: report.people, slots: report.slots, p95: report.p95Ms, question: snapshot.question }];
        });
      } while (pending.current);
    } catch (error) {
      if (!pending.current) {
        setLoadError(error instanceof Error ? error.message : "The measurement failed.");
      }
    } finally {
      inflight.current = false;
      setMeasuring(false);
    }
  };

  useEffect(() => {
    acceptNew.current = true;
    setLog(null);
    const timer = setTimeout(() => {
      void runRef.current();
    }, 280);
    return () => clearTimeout(timer);
  }, [people, slots, measuredQuestion, measuredSql]);

  useEffect(() => {
    const node = logList.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [log?.id, log?.entries.length]);

  useEffect(() => {
    if (!measuring) return;
    let cancel = false;
    const tick = async () => {
      try {
        const response = await fetch("/api/metrics");
        const body = (await response.json()) as { pool?: PoolLive; run?: RunLog };
        if (cancel) return;
        if (body.pool) setLive(body.pool);
        if (!body.run) return;
        const stale = acceptNew.current && body.run.id === shownRunId.current && body.run.entries.length > 0;
        if (!stale) setLog(body.run);
      } catch {
        /* The chart still has the expected curve if the poll misses. */
      }
    };
    void tick();
    const timer = setInterval(tick, 200);
    return () => {
      cancel = true;
      clearInterval(timer);
    };
  }, [measuring]);

  async function runQuery(text: string) {
    const next = text.trim();
    if (!next || asking) return;
    setQuestion(text);
    setMeasuredQuestion(next);
    setAsking(true);
    setQueryError(null);
    try {
      const result = await postJson<Answer>("/api/query", { question: next });
      setAnswer(result);
    } catch (error) {
      setAnswer(null);
      setQueryError(error instanceof Error ? error.message : "The desk didn't answer.");
    } finally {
      setAsking(false);
    }
  }

  const expected = expectedP95(people, slots);
  const measured = points.find(
    (point) => point.people === people && point.slots === slots && point.question === measuredQuestion,
  );
  const shown = measured && !measuring ? measured.p95 : expected;
  const visible = points.filter((point) => point.slots === slots && point.question === measuredQuestion);
  const deskAnswer = answer && answer.question.trim() === measuredQuestion.trim() ? answer : null;
  const perCall =
    deskAnswer && deskAnswer.model && deskAnswer.tokens ? callCostUsd(deskAnswer.model, deskAnswer.tokens) : null;
  const runPeople = log?.people ?? people;
  const totalCost = perCall == null ? null : perCall * runPeople;
  const peopleWord = people === 1 ? "person" : "people";
  const shownRows = deskAnswer?.rows.slice(0, 12) ?? [];
  const numeric = new Set(
    deskAnswer?.columns.filter((key) => shownRows.every((row) => row[key] == null || typeof row[key] === "number")) ??
      [],
  );
  const conversion = asking
    ? "—"
    : queryError
      ? "Failure"
      : deskAnswer
        ? "Success"
        : "—";

  return (
    <main className="bench">
      <section className="desk">
        <h1>Bench</h1>
        <p className="lede">A text-to-SQL desk for harbor movements. Pick a question and check whether the agent wrote SQL.</p>

        <form
          className="ask"
          onSubmit={(event) => {
            event.preventDefault();
            void runQuery(question);
          }}
        >
          <label htmlFor="question">Question</label>
          <textarea
            id="question"
            rows={2}
            maxLength={400}
            value={question}
            placeholder="Ask about a berth, a cargo, or a delay"
            onChange={(event) => setQuestion(event.target.value)}
          />
          <ul className="samples">
            {EXAMPLES.map((sample) => (
              <li key={sample}>
                <button type="button" onClick={() => void runQuery(sample)}>
                  {sample}
                </button>
              </li>
            ))}
          </ul>
          <button type="submit" disabled={asking || question.trim().length === 0}>
            {asking ? "Asking" : "Ask"}
          </button>
        </form>

        {queryError ? (
          <p className="error" role="alert">
            {queryError}
          </p>
        ) : null}

        {deskAnswer ? (
          <div className="result">
            <p>{timingSentence(deskAnswer)}</p>
            <p>Model: {modelName(deskAnswer)}</p>
            {totalCost != null ? <p>Estimated total {formatUsd(totalCost)}</p> : null}
            <pre>{deskAnswer.sql}</pre>
            {shownRows.length === 0 ? (
              <p>The query ran and returned nothing.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {deskAnswer.columns.map((key) => (
                        <th key={key} scope="col" className={numeric.has(key) ? "num" : undefined}>
                          {columnName(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.map((row, index) => (
                      <tr key={index}>
                        {deskAnswer.columns.map((key) => (
                          <td key={key} className={numeric.has(key) ? "num" : undefined}>
                            {formatCell(row[key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </section>

      <section className="load" aria-busy={measuring} aria-label="Latency">
        <p className={conversion === "—" ? "conversion is-idle" : "conversion"}>{conversion}</p>
        <p className="figure">
          {Math.round(shown).toLocaleString("en-US")}
          <span> ms</span>
        </p>
        <p className="caption">
          {measuring ? "Measuring" : measured ? "Measured" : "Expected"} p95 for “{measuredQuestion}” with {people}{" "}
          {peopleWord} and {slots} slots
        </p>
        <Chart people={people} slots={slots} points={visible} />
        <label className="people" htmlFor="people">
          <span>
            {people} {peopleWord} asking at once
          </span>
          <input
            id="people"
            type="range"
            min={1}
            max={MAX_PEOPLE}
            step={1}
            value={people}
            aria-valuetext={`${people} ${peopleWord}, ${measured && !measuring ? "measured" : "expected"} p95 ${formatMs(shown)}`}
            onChange={(event) => setPeople(Number(event.target.value))}
          />
        </label>
        <div className="slots" role="group" aria-label="Model slots">
          {SLOT_CHOICES.map((choice) => (
            <button key={choice} type="button" aria-pressed={slots === choice} onClick={() => setSlots(choice)}>
              {choice} slots
            </button>
          ))}
        </div>
        {measuring && live ? (
          <p className="live">
            {live.inUse} of {live.size} slots busy, {live.waiting} waiting
          </p>
        ) : null}
        {loadError ? (
          <p className="error" role="alert">
            {loadError}
          </p>
        ) : null}
        <dl className="stats">
          <dt>p50</dt>
          <dd>{run ? formatMs(run.p50Ms) : "—"}</dd>
          <dt>Queue p50</dt>
          <dd>{run ? formatMs(run.queueP50Ms) : "—"}</dd>
          <dt>SQL p50</dt>
          <dd>{run ? formatMs(run.sqlP50Ms) : "—"}</dd>
        </dl>
        <div className="log">
          <p>
            {log
              ? log.entries.length < log.people
                ? `${log.entries.length} of ${log.people} people logged`
                : `${log.entries.length} ${log.entries.length === 1 ? "person" : "people"} logged`
              : measuring
                ? "Log cleared for this calculation"
                : "Each person in a calculation is logged here"}
          </p>
          <ol ref={logList} aria-label="People in this calculation">
            {log?.entries.map((entry) => (
              <li key={`${log.id}-${entry.user}`} className={entry.ok ? undefined : "failed"}>
                <span>Person {entry.user}</span>
                <span>{traceLine(entry, perCall)}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </main>
  );
}
