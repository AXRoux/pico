#!/usr/bin/env node
/**
 * scripts/serve.mjs
 *
 * Lightweight zero-dependency static server with proper Open Agentic Web MVP 0.3
 * CORS headers on public agent artifacts (`agent-manifest.json`, `*.network.json`,
 * `*.hocon`, `links.json`, `.well-known/*`, `bridge/*`).
 *
 * Usage:
 *   node scripts/serve.mjs --port 8080
 *   node scripts/serve.mjs --port 8080 --peer-port 8081
 */

import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".hocon": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const CORS_PATHS = [
  /^\/agent-manifest\.json$/,
  /^\/[^/]+\.network\.json$/,
  /^\/[^/]+\.hocon$/,
  /^\/links\.json$/,
  /^\/agent-mcp\.json$/,
  /^\/\.well-known\//,
  /^\/bridge\//,
];

export function createStaticServer(rootDir, { label = "site" } = {}) {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = decodeURIComponent(reqUrl.pathname);

    const needsCors = CORS_PATHS.some((re) => re.test(pathname));
    if (needsCors) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain" });
      res.end("Method Not Allowed");
      return;
    }

    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const absPath = path.resolve(rootDir, rel);

    // Prevent directory traversal outside rootDir
    if (!absPath.startsWith(rootDir)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }

    let finalPath = absPath;
    try {
      const stat = await fs.stat(finalPath);
      if (stat.isDirectory()) {
        finalPath = path.join(finalPath, "index.html");
      }
      const content = await fs.readFile(finalPath);
      const ext = path.extname(finalPath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(content);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Not Found (${label}): ${pathname}`);
    }
  });
}

function parseArgs(argv) {
  const opts = { host: "127.0.0.1", port: 8080, peerPort: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--port" && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (argv[i] === "--peer-port" && argv[i + 1]) opts.peerPort = Number(argv[++i]);
    else if (argv[i] === "--host" && argv[i + 1]) opts.host = argv[++i];
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const mainServer = createStaticServer(ROOT, { label: "pico" });
  mainServer.listen(opts.port, opts.host, () => {
    console.log(`Pico Open Agentic Website running at http://localhost:${opts.port}/`);
    console.log(`  Manifest: http://localhost:${opts.port}/agent-manifest.json`);
    console.log(`  Network:  http://localhost:${opts.port}/pico_foundry.network.json`);
    console.log(`  Bridge:   http://localhost:${opts.port}/bridge/action-bridge.html`);
  });

  if (opts.peerPort) {
    const peerRoot = path.join(ROOT, "demo-peer");
    const peerServer = createStaticServer(peerRoot, { label: "marrow-field-notes" });
    peerServer.listen(opts.peerPort, opts.host, () => {
      console.log(`Companion Peer (Marrow Field Notes) running at http://localhost:${opts.peerPort}/`);
      console.log(`  Peer Network URL: http://localhost:${opts.peerPort}/field_notes`);
    });
  }
}
