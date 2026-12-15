import { MAX_PEOPLE, SLOT_CHOICES, expectedP95 } from "../shared/latency.ts";
import { formatMs } from "./format.ts";

export type SeriesPoint = { people: number; slots: number; p95: number };

const WIDTH = 640;
const HEIGHT = 232;
const PAD = { l: 52, r: 14, t: 18, b: 28 };

function axisMax(ms: number): number {
  const padded = Math.max(200, ms * 1.12);
  const steps = [200, 400, 600, 800, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000];
  return steps.find((step) => step >= padded) ?? Math.ceil(padded / 1000) * 1000;
}

function place(n: number): number {
  return Math.round(n * 10) / 10;
}

function stair(
  slots: number,
  serviceMs: number,
  x: (n: number) => number,
  y: (ms: number) => number,
): string {
  const commands: string[] = [];
  let people = 1;
  while (people <= MAX_PEOPLE) {
    const waveEnd = Math.min(MAX_PEOPLE, (Math.floor((people - 1) / slots) + 1) * slots);
    const at = y(expectedP95(people, slots, serviceMs));
    commands.push(`${commands.length === 0 ? "M" : "L"} ${place(x(people))} ${place(at)}`);
    commands.push(`L ${place(x(waveEnd))} ${place(at)}`);
    people = waveEnd + 1;
  }
  return commands.join(" ");
}

function chartLabel(slots: number, serviceMs: number): string {
  const peopleWord = slots === 1 ? "person" : "people";
  return `Expected p95 for 25, 100, and 200 slots at ${formatMs(serviceMs)} of model time. The mark at ${slots} ${peopleWord} is a full pool.`;
}

export function Chart({
  people,
  slots,
  serviceMs,
  sweep,
  live,
}: {
  people: number;
  slots: number;
  serviceMs: number;
  sweep: SeriesPoint[];
  live: SeriesPoint[];
}) {
  const curveTop = Math.max(...SLOT_CHOICES.map((choice) => expectedP95(MAX_PEOPLE, choice, serviceMs)));
  const marked = Math.max(curveTop, ...sweep.map((point) => point.p95), ...live.map((point) => point.p95), 0);
  const maxY = axisMax(marked);
  const innerW = WIDTH - PAD.l - PAD.r;
  const innerH = HEIGHT - PAD.t - PAD.b;
  const x = (n: number) => PAD.l + ((n - 1) / (MAX_PEOPLE - 1)) * innerW;
  const y = (ms: number) => PAD.t + innerH - (ms / maxY) * innerH;
  const kneeY = y(expectedP95(slots, slots, serviceMs));

  const ticks = [1, MAX_PEOPLE / 4, MAX_PEOPLE / 2, (MAX_PEOPLE * 3) / 4, MAX_PEOPLE];
  const yTicks = [0, maxY / 2, maxY];

  return (
    <figure className="chart-block">
      <svg className="chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={chartLabel(slots, serviceMs)}>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={PAD.l} x2={WIDTH - PAD.r} y1={y(tick)} y2={y(tick)} className="grid" />
            <text x={PAD.l - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {Math.round(tick).toLocaleString("en-US")}
            </text>
          </g>
        ))}
        {SLOT_CHOICES.map((choice) => (
          <path
            key={choice}
            d={stair(choice, serviceMs, x, y)}
            data-slots={choice}
            className={choice === slots ? "series is-active" : "series"}
          />
        ))}
        <line x1={x(slots)} x2={x(slots)} y1={PAD.t} y2={PAD.t + innerH} className="knee" />
        <circle cx={x(slots)} cy={kneeY} r="3.5" className="knee" />
        <line x1={x(people)} x2={x(people)} y1={PAD.t} y2={PAD.t + innerH} className="hair" />
        {sweep.map((point) => (
          <circle
            key={`sweep-${point.slots}-${point.people}`}
            cx={x(point.people)}
            cy={y(point.p95)}
            r="3.5"
            data-slots={point.slots}
            className={point.slots === slots ? "swept is-active" : "swept"}
          />
        ))}
        {live.map((point) => (
          <circle
            key={`live-${point.slots}-${point.people}`}
            cx={x(point.people)}
            cy={y(point.p95)}
            r={point.slots === slots ? 4.5 : 3.5}
            data-slots={point.slots}
            className={point.slots === slots ? "measured is-active" : "measured"}
          />
        ))}
        {ticks.map((tick) => (
          <text
            key={tick}
            x={tick === MAX_PEOPLE ? WIDTH - PAD.r : x(tick)}
            y={HEIGHT - 8}
            textAnchor={tick === 1 ? "start" : tick === MAX_PEOPLE ? "end" : "middle"}
          >
            {tick.toLocaleString("en-US")}
          </text>
        ))}
      </svg>
      <ul className="legend">
        {SLOT_CHOICES.map((choice) => (
          <li key={choice} data-slots={choice} className={choice === slots ? "is-active" : undefined}>
            {choice} slots
          </li>
        ))}
        <li className="is-mark">Full pool</li>
        <li className="is-live">Live</li>
      </ul>
    </figure>
  );
}
