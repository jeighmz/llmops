# Bench

A text-to-SQL desk for a small harbor dataset, and a view of how latency changes when more people ask at once.

The left side answers a question. The right side runs that same kind of work for many people through a fixed number of slots, and plots the wait.

## Run it

Node.js 24 is required.

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:5173/](http://127.0.0.1:5173/).

## Ask a question

Type a question and press **Ask**, or use one of the ready-made ones:

- Which berth has the longest average delay?
- How many tons of grain were moved?
- Which vessels cannot fit in North 2?
- Average delay by flag
- Which five vessels waited the longest?

The desk compiles one `SELECT`, runs it, and shows the SQL and the rows. The data is vessels, berths, calls, and cargo for January–March 2026. Ask again with the same wording and the answer comes from cache.

Questions it cannot compile get a short hint. Other questions it handles include busiest berth, vessels still alongside, counts (“how many container ships fly Panama?”), and lists (“list the berths”).

## Read the latency chart

The large number is **p95** for a burst of people asking at the same time.

- Drag **people asking at once** (1–1,000). After you pause, Bench measures that burst and adds a dot to the staircase.
- Switch **25 slots**, **100 slots**, or **200 slots**. Fewer slots means the staircase steps up sooner. Changing slots keeps earlier dots only for that slot count.

The line is the expected p95. Dots are measured runs. Expected time assumes each person holds a slot for 100 ms. Measured time sits a little above that, because SQL still runs.

Under the summary, a log lists every person in that calculation: total time, queue, slot hold, SQL, and row count. Moving the slider or changing the slot count clears the log before the next calculation fills it. Lines appear as each person finishes.

Under the chart:

| Reading | What it is |
| --- | --- |
| p50 | Typical person in the burst |
| Queue p50 | Time spent waiting for a free slot |
| SQL p50 | Time spent running the query |
| Throughput | People finished per second of the whole burst |
| Event loop busy | Share of the burst the process was actually working |
| Event loop delay | p95 delay of the Node.js event loop |
| Errors | Queries in the burst that failed |

SQL stays well under a millisecond, and the event loop stays nearly idle, while queue time grows with the number of people. The wait is the slot queue.

The 100 ms is a stand-in for one model generation. The load run does not call a model. Every person in one measurement shares a single request and one pool of slots, so the browser’s connection limit does not distort the curve.

The question used for every load run is fixed: “Which berth has the longest average delay?” Typing a different question on the left does not change the chart.

## Tests

```bash
npm test
```

Covers the compiler, the refusal of writes, and the queue: fewer slots produce a higher p95 while SQL stays cheap.

## API

| Method | Path | Body |
| --- | --- | --- |
| `POST` | `/api/query` | `{ "question": "Average delay by flag" }` |
| `POST` | `/api/load` | `{ "people": 12, "slots": 100, "question": "Which berth has the longest average delay?" }` |
| `GET` | `/api/metrics` | Current pool, cache counts, and recent latency |
| `GET` | `/api/health` | `{ "ok": true, "gateway": false, "budgetMs": 100, "pool": { ... } }` |

`people` is clamped to 1–1,000 and `slots` to 1–200. A second load measurement while one is running returns 429.

`/api/query` returns the SQL, rows, whether it came from the compiler, the cache, or the model, and a timing split (`queue`, `generate`, `sql`, `total`) on the `Server-Timing` header.

Only a single `SELECT` or `WITH` is executed. Inserts, updates, deletes, and extra statements are refused.

## Deploy

The site is a static page plus a [Netlify Server](https://docs.netlify.com/build/server/) process at `/api/*`. The server keeps the slot pool, the query cache, and the database in memory for the life of that instance. A second instance has its own pool.

```bash
npm run build
```

`netlify.toml` builds with Node 24 and publishes `dist`. Do not add a `/* → /index.html` rewrite. It would swallow `/api` before the server sees it. This app is one page, so it does not need that rewrite.

Link the repo to a Netlify site and deploy. On a credit-based plan, one production deploy turns on AI Gateway. Questions the compiler does not know can then be sent to the cheapest current OpenAI chat model. The load run still does not call it. Until the site is linked and deployed, `gateway` in `/api/health` stays `false` and unknown questions return the compiler hint.
