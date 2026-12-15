import { onHealthCheck, type Config, type Context } from "@netlify/server";
import { handle } from "../../server/handle.ts";
import { pool } from "../../server/pool.ts";

onHealthCheck(() => {
  const { size, inUse, waiting } = pool.stats;
  return {
    utilization: {
      slots: size === 0 ? 0 : Math.min(1, inUse / size),
    },
    namedMetrics: {
      slot_waiting: waiting,
    },
  };
});

export default async function server(req: Request, context: Context): Promise<Response> {
  return handle(req, context.ip);
}

export const config: Config = { path: "/api/*" };
