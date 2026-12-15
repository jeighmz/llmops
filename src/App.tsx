import { useEffect, useRef, useState } from "react";
import { EXAMPLES, LOAD_QUESTION } from "../shared/examples.ts";
import { DEFAULT_PEOPLE, DEFAULT_SLOTS, MAX_PEOPLE, SLOT_CHOICES, expectedP95 } from "../shared/latency.ts";
import { Chart } from "./Chart.tsx";
import { formatMs } from "./format.ts";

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
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  const [people, setPeople] = useState(DEFAULT_PEOPLE);
  const [slots, setSlots] = useState<(typeof SLOT_CHOICES)[number]>(DEFAULT_SLOTS);
  const [measuring, setMeasuring] = useState(false);
  const [run, setRun] = useState<LoadRun | null>(null);
  const [points, setPoints] = useState<Array<{ people: number; slots: number; p95: number }>>([]);
  const [live, setLive] = useState<{ size: number; inUse: number; waiting: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const requestRef = useRef({ people, slots });
  requestRef.current = { people, slots };
  const inflight = useRef(false);
  const pending = useRef(false);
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
        const snapshot = { ...requestRef.current };
        const report = await postJson<LoadRun>("/api/load", {
          people: snapshot.people,
          slots: snapshot.slots,
          question: LOAD_QUESTION,
        });
        if (
          pending.current ||
          snapshot.people !== requestRef.current.people ||
          snapshot.slots !== requestRef.current.slots
        ) {
          pending.current = true;
          continue;
        }
        setRun(report);
        setPoints((current) => {
          const rest = current.filter((point) => !(point.slots === report.slots && point.people === report.people));
          return [...rest, { people: report.people, slots: report.slots, p95: report.p95Ms }];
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
    const timer = setTimeout(() => {
      void runRef.current();
    }, 280);
    return () => clearTimeout(timer);
  }, [people, slots]);

  useEffect(() => {
    if (!measuring) return;
    let cancel = false;
    const tick = async () => {
      try {
        const response = await fetch("/api/metrics");
        const body = (await response.json()) as { pool?: { size: number; inUse: number; waiting: number } };
        if (cancel || !body.pool) return;
        setLive(body.pool);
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
  const measured = points.find((point) => point.people === people && point.slots === slots);
  const shown = measured && !measuring ? measured.p95 : expected;
  const visible = points.filter((point) => point.slots === slots);
  const peopleWord = people === 1 ? "person" : "people";
  const shownRows = answer?.rows.slice(0, 12) ?? [];
  const numeric = new Set(
    answer?.columns.filter((key) => shownRows.every((row) => row[key] == null || typeof row[key] === "number")) ?? [],
  );
  const conversion = queryError ? "Failure" : answer ? "Success" : "—";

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

        {answer ? (
          <div className="result">
            <p>{timingSentence(answer)}</p>
            <p>Model: {modelName(answer)}</p>
            <pre>{answer.sql}</pre>
            {shownRows.length === 0 ? (
              <p>The query ran and returned nothing.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {answer.columns.map((key) => (
                        <th key={key} scope="col" className={numeric.has(key) ? "num" : undefined}>
                          {columnName(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.map((row, index) => (
                      <tr key={index}>
                        {answer.columns.map((key) => (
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
        <p className="conversion">{conversion}</p>
        <p className="figure">
          {Math.round(shown).toLocaleString("en-US")}
          <span> ms</span>
        </p>
        <p className="caption">
          {measuring ? "Measuring" : measured ? "Measured" : "Expected"} p95 with {people} {peopleWord} and {slots}{" "}
          slots.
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
      </section>
    </main>
  );
}
