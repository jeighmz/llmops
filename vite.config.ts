import react from "@vitejs/plugin-react";
import netlify from "@netlify/vite-plugin";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";

function apiPlugin(): Plugin {
  return {
    name: "bench-api",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split("?")[0] ?? "";
        if (!path.startsWith("/api/") && path !== "/api") {
          next();
          return;
        }
        void serve(server, req, res);
      });
    },
  };
}

async function serve(server: ViteDevServer, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const mod = (await server.ssrLoadModule("/server/handle.ts")) as {
      handle: (request: Request, ip?: string) => Promise<Response>;
    };
    const webRequest = await nodeToWeb(req);
    const webResponse = await mod.handle(webRequest, "local");
    await writeWeb(res, webResponse);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The request failed.";
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ error: message }));
  }
}

async function nodeToWeb(req: IncomingMessage): Promise<Request> {
  const method = (req.method ?? "GET").toUpperCase();
  const host = req.headers.host ?? "localhost";
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  const chunks: Buffer[] = [];
  if (hasBody) {
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
  return new Request(`http://${host}${req.url ?? "/"}`, { method, headers, body });
}

async function writeWeb(res: ServerResponse, web: Response): Promise<void> {
  res.statusCode = web.status;
  web.headers.forEach((value, key) => {
    if (key === "transfer-encoding" || key === "content-encoding") return;
    res.setHeader(key, value);
  });
  const bytes = Buffer.from(await web.arrayBuffer());
  res.setHeader("content-length", String(bytes.length));
  res.end(bytes);
}

export default defineConfig({
  plugins: [
    apiPlugin(),
    react(),
    // The plugin's dev middleware sends every non-file request to the Netlify
    // server, and local server emulation ignores `path`, so it swallows
    // Vite's own /@vite/client. This app serves /api from its own middleware.
    // Edge emulation also shells out to Deno with a flag this Deno rejects.
    netlify({ middleware: false, edgeFunctions: { enabled: false } }),
  ],
  ssr: {
    external: ["openai"],
  },
});
