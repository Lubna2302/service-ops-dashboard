import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanUsage } from "./clean.js";
import { buildDashboard } from "./metrics.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = JSON.parse(fs.readFileSync(path.join(root, "data", "service-usage.json"), "utf8"));
const cleaned = cleanUsage(raw);

const files = {
  "/": { file: path.join("public", "index.html"), type: "text/html; charset=utf-8" },
  "/index.html": { file: path.join("public", "index.html"), type: "text/html; charset=utf-8" },
  "/app.js": { file: path.join("public", "app.js"), type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: path.join("public", "styles.css"), type: "text/css; charset=utf-8" },
  "/src/metrics.js": { file: path.join("src", "metrics.js"), type: "text/javascript; charset=utf-8" },
  "/src/clean.js": { file: path.join("src", "clean.js"), type: "text/javascript; charset=utf-8" },
  "/data/service-usage.json": { file: path.join("data", "service-usage.json"), type: "application/json; charset=utf-8" },
};

export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/dashboard") {
      const body = buildDashboard(cleaned, {
        service: url.searchParams.get("service") || "",
        from: url.searchParams.get("from") || "",
        to: url.searchParams.get("to") || "",
        q: url.searchParams.get("q") || "",
      });
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(body));
      return;
    }

    const asset = files[url.pathname];
    if (!asset) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    res.writeHead(200, {
      "content-type": asset.type,
      "cache-control": "no-store",
    });
    res.end(fs.readFileSync(path.join(root, asset.file)));
  });
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : "";
if (import.meta.url === entry) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => {
    console.log(`Morning view at http://localhost:${port}`);
  });
}
