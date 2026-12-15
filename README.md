# Bench

A text-to-SQL desk for a small harbor dataset.

The left side answers a question with the model name, the SQL it wrote, and the estimated cost of the whole run. The right side measures that same question.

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

Ask calls the selected model and shows the SQL it writes, next to that model's name. The five examples are not filled in from the compiler. The data is vessels, berths, calls, and cargo for January–March 2026.

## Latency

The right side measures the question you asked: Success or Failure, the p95 chart, p50, queue p50, SQL p50, and the cost of each person's model call. Drag people or switch slots to remeasure. The total on the left is the sum of those calls.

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
| `GET` | `/health` | `{ "ok": true }` |
| `GET` | `/api/health` | `{ "ok": true, "model": null, "budgetMs": 100, "pool": { ... } }` |

`people` is clamped to 1–1,000 and `slots` to 1–200. `/api/load` calls the model once per person. A second load measurement while one is running returns 429.

`/api/query` returns the SQL, rows, whether it came from the compiler, the cache, or the model, and a timing split (`queue`, `generate`, `sql`, `total`) on the `Server-Timing` header.

Only a single `SELECT` or `WITH` is executed. Inserts, updates, deletes, and extra statements are refused.

## Deploy

One Node process serves the page and `/api`. It keeps the slot pool, the query cache, and the database in memory for the life of that process. A second instance has its own pool.

`render.yaml` is the Render Blueprint. Render builds with `npm ci --include=dev && npm run build` and starts with `npm start`. The process binds `0.0.0.0` and `PORT`. `GET /health` returns 200.

```bash
npm run build
PORT=3000 npm start
```

Ask and each person in a load run call OpenAI `gpt-6-luna` when `OPENAI_API_KEY` is set. Set `OPENAI_MODEL` to use a different model id. Without a key, `model` in `/api/health` stays `null`, and both the desk and each load person fail with "The model did not answer."
