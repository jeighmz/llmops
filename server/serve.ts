import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { handle } from "./handle.ts";

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port <= 0) {
  console.error("Set PORT to the port this process should bind.");
  process.exit(1);
}

const dist = join(process.cwd(), "dist");

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
};

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const first = raw?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || "local";
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "localhost";
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const body = await readBody(req);
  return new Request(`http://${host}${req.url ?? "/"}`, {
    method: (req.method ?? "GET").toUpperCase(),
    headers,
    body: body && body.length > 0 ? body.toString("utf8") : undefined,
  });
}

async function writeResponse(res: ServerResponse, web: Response): Promise<void> {
  res.statusCode = web.status;
  web.headers.forEach((value, key) => {
    if (key === "transfer-encoding" || key === "content-encoding") return;
    res.setHeader(key, value);
  });
  const bytes = Buffer.from(await web.arrayBuffer());
  res.setHeader("content-length", String(bytes.length));
  res.end(bytes);
}

function fileFor(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const target = normalize(join(dist, decoded.replace(/^\/+/, "")));
  if (target !== dist && !target.startsWith(dist + sep)) return null;
  return target;
}

function sendFile(res: ServerResponse, method: string, file: string, cache: string): Promise<boolean> {
  return stat(file).then(
    (info) => {
      if (!info.isFile()) return false;
      res.statusCode = 200;
      res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      res.setHeader("content-length", String(info.size));
      res.setHeader("cache-control", cache);
      if (method === "HEAD") {
        res.end();
        return true;
      }
      const stream = createReadStream(file);
      stream.on("error", () => {
        res.destroy();
      });
      stream.pipe(res);
      return true;
    },
    () => false,
  );
}

function miss(res: ServerResponse, status: number, message: string): void {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(message);
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

  if (method === "GET" && pathname === "/health") {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    await writeResponse(res, await handle(await toRequest(req), clientIp(req)));
    return;
  }

  if (method !== "GET" && method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("allow", "GET, HEAD");
    res.end();
    return;
  }

  if (pathname !== "/") {
    const file = fileFor(pathname);
    if (!file) {
      miss(res, 400, "Bad path.");
      return;
    }
    const cache = pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    if (await sendFile(res, method, file, cache)) return;
    if (extname(pathname)) {
      miss(res, 404, "Not found.");
      return;
    }
  }

  if (!(await sendFile(res, method, join(dist, "index.html"), "no-cache"))) {
    miss(res, 503, "Build the client before starting the server.");
  }
}

const server = createServer((req, res) => {
  void route(req, res).catch((error: unknown) => {
    console.error(error);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "The request failed." }));
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Listening on 0.0.0.0:${port}`);
});
