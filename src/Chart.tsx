import { useMemo } from "react";
import { MAX_PEOPLE, expectedP95 } from "../shared/latency.ts";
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

export function Chart({ people, slots, points }: { people: number; slots: number; points: Point[] }) {
  const curve = useMemo(() => {
    return Array.from({ length: MAX_PEOPLE }, (_, index) => {
      const n = index + 1;
      return { n, p95: expectedP95(n, slots) };
    });
  }, [slots]);

  const maxY = axisMax(Math.max(...curve.map((point) => point.p95), ...points.map((point) => point.p95), 0));
  const innerW = WIDTH - PAD.l - PAD.r;
  const innerH = HEIGHT - PAD.t - PAD.b;
  const x = (n: number) => PAD.l + ((n - 1) / (MAX_PEOPLE - 1)) * innerW;
  const y = (ms: number) => PAD.t + innerH - (ms / maxY) * innerH;

  let path = "";
  curve.forEach((point, index) => {
    const px = x(point.n).toFixed(1);
    const py = y(point.p95).toFixed(1);
    if (index === 0) path += `M ${px} ${py}`;
    else path += ` H ${px} V ${py}`;
  });

  const ticks = [1, MAX_PEOPLE / 4, MAX_PEOPLE / 2, (MAX_PEOPLE * 3) / 4, MAX_PEOPLE];
  const yTicks = [0, maxY / 2, maxY];
  const here = curve[people - 1];

  return (
    <svg
      className="chart"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`Expected p95 goes from ${formatMs(curve[0]?.p95 ?? 0)} with one person to ${formatMs(curve[MAX_PEOPLE - 1]?.p95 ?? 0)} with ${MAX_PEOPLE}, using ${slots} ${slots === 1 ? "slot" : "slots"}.`}
    >
      {yTicks.map((tick) => (
        <g key={tick}>
          <line x1={PAD.l} x2={WIDTH - PAD.r} y1={y(tick)} y2={y(tick)} className="grid" />
          <text x={PAD.l - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
            {Math.round(tick).toLocaleString("en-US")}
          </text>
        </g>
      ))}
      <line x1={x(people)} x2={x(people)} y1={PAD.t} y2={PAD.t + innerH} className="hair" />
      <path d={path} className="model" />
      {points.map((point) => (
        <circle key={point.people} cx={x(point.people)} cy={y(point.p95)} r="4.5" className="measured" />
      ))}
      {here ? <circle cx={x(people)} cy={y(here.p95)} r="3.5" className="here" /> : null}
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
