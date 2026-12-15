import { MAX_PEOPLE } from "../shared/latency.ts";
import { formatMs } from "./format.ts";

type Point = { people: number; p95: number };

const WIDTH = 640;
const HEIGHT = 232;
const PAD = { l: 52, r: 14, t: 18, b: 28 };

function axisMax(ms: number): number {
  const padded = Math.max(200, ms * 1.12);
  const steps = [200, 400, 600, 800, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000];
  return steps.find((step) => step >= padded) ?? Math.ceil(padded / 1000) * 1000;
}

function chartLabel(slots: number, points: Point[]): string {
  const slotWord = slots === 1 ? "slot" : "slots";
  if (points.length === 0) return `No measured p95 yet with ${slots} ${slotWord}.`;
  const slowest = points.reduce((max, point) => Math.max(max, point.p95), 0);
  return `Measured p95 up to ${formatMs(slowest)} with ${slots} ${slotWord}.`;
}

export function Chart({ people, slots, points }: { people: number; slots: number; points: Point[] }) {
  const maxY = axisMax(points.reduce((max, point) => Math.max(max, point.p95), 0));
  const innerW = WIDTH - PAD.l - PAD.r;
  const innerH = HEIGHT - PAD.t - PAD.b;
  const x = (n: number) => PAD.l + ((n - 1) / (MAX_PEOPLE - 1)) * innerW;
  const y = (ms: number) => PAD.t + innerH - (ms / maxY) * innerH;

  const ticks = [1, MAX_PEOPLE / 4, MAX_PEOPLE / 2, (MAX_PEOPLE * 3) / 4, MAX_PEOPLE];
  const yTicks = [0, maxY / 2, maxY];

  return (
    <svg className="chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={chartLabel(slots, points)}>
      {yTicks.map((tick) => (
        <g key={tick}>
          <line x1={PAD.l} x2={WIDTH - PAD.r} y1={y(tick)} y2={y(tick)} className="grid" />
          <text x={PAD.l - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
            {Math.round(tick).toLocaleString("en-US")}
          </text>
        </g>
      ))}
      <line x1={x(people)} x2={x(people)} y1={PAD.t} y2={PAD.t + innerH} className="hair" />
      {points.map((point) => (
        <circle key={point.people} cx={x(point.people)} cy={y(point.p95)} r="4.5" className="measured" />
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
  );
}
