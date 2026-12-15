import { useEffect, useRef, useState } from "react";
import { MODEL_CHOICES, callCostUsd, sumCallCostUsd, type ModelChoice } from "../shared/cost.ts";
import { EXAMPLES } from "../shared/examples.ts";
import {
  DEFAULT_PEOPLE,
  DEFAULT_SLOTS,
  GENERATION_BUDGET_MS,
  MAX_PEOPLE,
  SLOT_CHOICES,
  SWEEP_PEOPLE,
  nearestSweepPeople,
} from "../shared/latency.ts";
import { Chart, type SeriesPoint } from "./Chart.tsx";
import { formatCount, formatMs, formatUsd } from "./format.ts";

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
  grade?: { pass: boolean };
};

type LoadRun = {
  people: number;
  slots: number;
  p50Ms: number;
  p95Ms: number;
  queueP50Ms: number;
  generateP50Ms: number;
  sqlP50Ms: number;
  throughputPerSec: number;
  modelCalls: number;
  serviceMs: number;
  run: RunLog;
};

type SweepReport = { paceMs: number; question: string; points: SeriesPoint[] };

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
  model?: string;
  tokens?: { input: number; output: number };
  cache?: boolean;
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

function traceLine(entry: TraceEntry): string {
  if (entry.cache) return `Cache · ${formatMs(entry.totalMs)}`;
  const cost = sumCallCostUsd([entry]);
  const price = cost == null ? "" : ` · ${formatUsd(cost)}`;
  if (!entry.ok) return `${entry.error ?? "The query failed."}${price}`;
  const timing = `${formatMs(entry.totalMs)} · queue ${formatMs(entry.queueMs)} · model ${formatMs(entry.generateMs)} · sql ${formatMs(entry.sqlMs)}`;
  return `${timing}${price}`;
}

function isExample(question: string): boolean {
  return (EXAMPLES as readonly string[]).includes(question.trim());
}

/** One row per person, in user order. Missing traces stay pending until the poll fills them in. */
function orderedPeople(log: RunLog): Array<{ user: number; entry: TraceEntry | null }> {
  const byUser = new Map<number, TraceEntry>();
  for (const entry of log.entries) byUser.set(entry.user, entry);
  const count = Number.isFinite(log.people) ? Math.max(0, Math.floor(log.people)) : 0;
  return Array.from({ length: count }, (_, index) => {
    const user = index + 1;
    return { user, entry: byUser.get(user) ?? null };
  });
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
  const [snap, setSnap] = useState(false);
  const [slots, setSlots] = useState<(typeof SLOT_CHOICES)[number]>(DEFAULT_SLOTS);
  const [model, setModel] = useState<ModelChoice>(MODEL_CHOICES[0]);
  const [reuse, setReuse] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [run, setRun] = useState<LoadRun | null>(null);
  const [points, setPoints] = useState<Array<{ people: number; slots: number; p95: number; question: string }>>([]);
  const [sweepPoints, setSweepPoints] = useState<Array<SeriesPoint & { question: string }>>([]);
  const [sweepPace, setSweepPace] = useState<number | null>(null);
  const [serviceMs, setServiceMs] = useState(GENERATION_BUDGET_MS);
  const [grades, setGrades] = useState<Record<string, boolean>>({});
  const [live, setLive] = useState<PoolLive | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [log, setLog] = useState<RunLog | null>(null);

  const requestRef = useRef({ people, slots, question: measuredQuestion, model, reuse });
  requestRef.current = { people, slots, question: measuredQuestion, model, reuse };
  const inflight = useRef(false);
  const shownRunId = useRef(0);
  const acceptNew = useRef(false);
  const logList = useRef<HTMLOListElement>(null);

  async function executeLoad() {
    if (inflight.current) return;
    inflight.current = true;
    setMeasuring(true);
    setLoadError(null);
    acceptNew.current = true;
    setLog(null);
    const snapshot = { ...requestRef.current };
    try {
      const report = await postJson<LoadRun>("/api/load", {
        people: snapshot.people,
        slots: snapshot.slots,
        question: snapshot.question,
        model: snapshot.model,
        cache: snapshot.reuse,
      });
      setRun(report);
      if (report.serviceMs >= 1) setServiceMs(report.serviceMs);
      shownRunId.current = report.run.id;
      acceptNew.current = false;
      setLog(report.run);
      setPoints((current) => {
        const rest = current.filter(
          (point) => !(point.slots === report.slots && point.people === report.people && point.question === snapshot.question),
        );
        return [...rest, { people: report.people, slots: report.slots, p95: report.p95Ms, question: snapshot.question }];
      });
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "The measurement failed.");
    } finally {
      inflight.current = false;
      setMeasuring(false);
    }
  }

  async function executeSweep() {
    if (inflight.current) return;
    inflight.current = true;
    setSweeping(true);
    setLoadError(null);
    const snapshot = { ...requestRef.current };
    try {
      const report = await postJson<SweepReport>("/api/sweep", { question: snapshot.question });
      setSweepPace(report.paceMs);
      setSweepPoints(report.points.map((point) => ({ ...point, question: snapshot.question })));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "The sweep failed.");
    } finally {
      inflight.current = false;
      setSweeping(false);
    }
  }

  useEffect(() => {
    const node = logList.current;
    if (node) node.scrollTop = 0;
  }, [log?.id]);

  useEffect(() => {
    if (!measuring) return;
    let cancel = false;
    const tick = async () => {
      try {
        const response = await fetch("/api/metrics");
        const body = (await response.json()) as { pool?: PoolLive; run?: RunLog };
        if (cancel) return;
        if (body.pool) setLive(body.pool);
        if (!body.run || body.run.people < 1) return;
        const stale = acceptNew.current && body.run.id === shownRunId.current && body.run.entries.length > 0;
        if (!stale) setLog(body.run);
      } catch {
        /* A missed poll leaves the log unchanged. */
      }
    };
    void tick();
    const timer = setInterval(tick, 200);
    return () => {
      cancel = true;
      clearInterval(timer);
    };
  }, [measuring]);

  function rememberGrade(text: string, pass: boolean) {
    const trimmed = text.trim();
    if (!isExample(trimmed)) return;
    setGrades((current) => ({ ...current, [trimmed]: pass }));
  }

  async function runQuery(text: string) {
    const next = text.trim();
    if (!next || asking || inflight.current) return;
    const chosen = model;
    setQuestion(text);
    setMeasuredQuestion(next);
    setAsking(true);
    setQueryError(null);
    try {
      const result = await postJson<Answer>("/api/query", { question: next, model: chosen });
      setAnswer(result);
      if (result.grade) rememberGrade(result.question, result.grade.pass);
    } catch (error) {
      setAnswer(null);
      rememberGrade(next, false);
      setQueryError(error instanceof Error ? error.message : "The desk didn't answer.");
    } finally {
      setAsking(false);
    }
  }

  const livePoints = points.filter((point) => point.question === measuredQuestion);
  const visible = livePoints.filter((point) => point.slots === slots);
  const measured = visible.find((point) => point.people === people);
  const lastMeasured = visible.at(-1);
  const deskAnswer = answer && answer.question.trim() === measuredQuestion.trim() ? answer : null;
  const totalCost = sumCallCostUsd(log?.entries ?? []);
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
  const scored = EXAMPLES.filter((item) => grades[item] != null).length;
  const passed = EXAMPLES.filter((item) => grades[item] === true).length;
  const verdict = !asking && deskAnswer?.grade ? (deskAnswer.grade.pass ? "Pass" : "Fail") : null;
  const rings =
    sweepPace != null && Math.abs(serviceMs - sweepPace) < 1
      ? sweepPoints.filter((point) => point.question === measuredQuestion)
      : [];
  const busy = measuring || sweeping;
  const answerCost =
    deskAnswer?.model && deskAnswer.tokens ? callCostUsd(deskAnswer.model, deskAnswer.tokens) : null;
  const curvePace =
    serviceMs === GENERATION_BUDGET_MS ? `a ${formatMs(GENERATION_BUDGET_MS)} model` : `a ${formatMs(serviceMs)} model`;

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
          <div className="models" role="group" aria-label="Model">
            {MODEL_CHOICES.map((id) => (
              <button key={id} type="button" aria-pressed={model === id} onClick={() => setModel(id)}>
                {id}
              </button>
            ))}
          </div>
          <button type="submit" disabled={asking || busy || question.trim().length === 0}>
            {asking ? "Asking" : "Ask"}
          </button>
        </form>

        {queryError ? (
          <p className="error" role="alert">
            {queryError}
          </p>
        ) : null}

        {!deskAnswer && totalCost != null ? <p className="total">Estimated total {formatUsd(totalCost)}</p> : null}

        {deskAnswer ? (
          <div className="result">
            <p>{timingSentence(deskAnswer)}</p>
            <p>Model: {modelName(deskAnswer)}</p>
            {answerCost != null ? <p>Estimated {formatUsd(answerCost)} for this call.</p> : null}
            {deskAnswer.grade ? <p>{deskAnswer.grade.pass ? "Pass." : "The answer differs."}</p> : null}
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

      <section className="load" aria-busy={busy} aria-label="Latency">
        <p className="outcome">
          <span className={conversion === "—" ? "conversion is-idle" : "conversion"}>{conversion}</span>
          {verdict ? <span className={verdict === "Pass" ? "conversion" : "conversion fail"}>{verdict}</span> : null}
          {scored > 0 ? (
            <span className="pass-rate">
              {passed} of {EXAMPLES.length} passed
            </span>
          ) : null}
        </p>
        <p className="figure">
          {lastMeasured ? (
            <>
              {Math.round(lastMeasured.p95).toLocaleString("en-US")}
              <span> ms</span>
            </>
          ) : (
            "—"
          )}
        </p>
        <p className="caption">
          {lastMeasured
            ? `${lastMeasured.people === people ? "Measured" : "Last measured"} p95 for “${measuredQuestion}” with ${lastMeasured.people} ${lastMeasured.people === 1 ? "person" : "people"} and ${slots} slots`
            : measuring
              ? `Measuring p95 for “${measuredQuestion}” with ${people} ${peopleWord} and ${slots} slots`
              : `No measured p95 for “${measuredQuestion}” with ${people} ${peopleWord} and ${slots} slots`}
        </p>
        <Chart people={people} slots={slots} serviceMs={serviceMs} sweep={rings} live={livePoints} />
        <p className="caption">
          Expected p95 for 25, 100, and 200 slots with {curvePace}. The mark is {slots} people, a full pool.
          {rings.length > 0 ? " Rings are the sweep, with no model call." : ""}
        </p>
        <div className="people">
          <div className="people-head">
            <label htmlFor="people">
              {people} {peopleWord} asking at once
            </label>
            <div className="slots" role="group" aria-label="Slider stops">
              <button type="button" aria-pressed={!snap} onClick={() => setSnap(false)}>
                Free
              </button>
              <button
                type="button"
                aria-pressed={snap}
                onClick={() => {
                  setSnap(true);
                  setPeople((current) => nearestSweepPeople(current));
                }}
              >
                Snap
              </button>
            </div>
          </div>
          <input
            id="people"
            type="range"
            min={1}
            max={MAX_PEOPLE}
            step={1}
            value={people}
            aria-valuetext={
              measured
                ? `${people} ${peopleWord}, measured p95 ${formatMs(measured.p95)}`
                : snap
                  ? `${people} ${peopleWord}, snapped to a tested count`
                  : `${people} ${peopleWord}`
            }
            onKeyDown={(event) => {
              if (!snap) return;
              const current = nearestSweepPeople(people);
              const index = SWEEP_PEOPLE.indexOf(current);
              let next = index;
              if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(SWEEP_PEOPLE.length - 1, index + 1);
              else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, index - 1);
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = SWEEP_PEOPLE.length - 1;
              else return;
              event.preventDefault();
              setPeople(SWEEP_PEOPLE[next] ?? current);
            }}
            onChange={(event) => {
              const next = Number(event.target.value);
              setPeople(snap ? nearestSweepPeople(next) : next);
            }}
          />
        </div>
        <div className="slots" role="group" aria-label="Model slots">
          {SLOT_CHOICES.map((choice) => (
            <button key={choice} type="button" aria-pressed={slots === choice} onClick={() => setSlots(choice)}>
              {choice} slots
            </button>
          ))}
        </div>
        <div className="toggles">
          <button type="button" className="cache" aria-pressed={reuse} onClick={() => setReuse((on) => !on)}>
            Cache
          </button>
        </div>
        <div className="actions">
          <button type="button" className="execute" disabled={busy} onClick={() => void executeLoad()}>
            {measuring ? "Running" : "Execute"}
          </button>
          <button type="button" className="sweep" disabled={busy} onClick={() => void executeSweep()}>
            {sweeping ? "Sweeping" : "Sweep"}
          </button>
        </div>
        <p className="note">
          {reuse
            ? "Cache is on. The first person calls the model. The rest reuse that answer, so the cost is one call. With enough people sharing it, p95 falls to the cache."
            : "Sweep draws the curves without a model call. Execute makes a live call for each person. The cost on a line is that call."}
        </p>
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
          <dt>Model p50</dt>
          <dd>{run ? formatMs(run.generateP50Ms) : "—"}</dd>
          <dt>Queue p50</dt>
          <dd>{run ? formatMs(run.queueP50Ms) : "—"}</dd>
          <dt>SQL p50</dt>
          <dd>{run ? formatMs(run.sqlP50Ms) : "—"}</dd>
          <dt>Throughput</dt>
          <dd>{run ? `${formatCount(run.throughputPerSec)}/s` : "—"}</dd>
          <dt>Model calls</dt>
          <dd>{run ? run.modelCalls.toLocaleString("en-US") : "—"}</dd>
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
            {log
              ? orderedPeople(log).map(({ user, entry }) => (
                  <li
                    key={`${log.id}-${user}`}
                    className={entry && !entry.ok ? "failed" : undefined}
                    aria-busy={entry ? undefined : true}
                  >
                    <span>Person {user}</span>
                    {entry ? (
                      <span>{traceLine(entry)}</span>
                    ) : (
                      <span className="pending">
                        <span className="spinner" aria-hidden="true" />
                        <span className="visually-hidden">Still running</span>
                      </span>
                    )}
                  </li>
                ))
              : null}
          </ol>
        </div>
      </section>
    </main>
  );
}
