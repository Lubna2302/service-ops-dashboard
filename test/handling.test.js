import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanUsage } from "../src/clean.js";
import { buildDashboard } from "../src/metrics.js";
import { createServer } from "../src/server.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = JSON.parse(fs.readFileSync(path.join(root, "data", "service-usage.json"), "utf8"));

function row(date, service, requests, errors, p95 = 20, cost = 1) {
  return {
    date,
    service,
    region: "r",
    requests,
    errors,
    p95_ms: p95,
    cost_usd: cost,
  };
}

function october(day) {
  return `2026-10-${String(day).padStart(2, "0")}`;
}

test("the file becomes 8 services by 30 days, with the rough rows accounted for", () => {
  const { rows, issues } = cleanUsage(raw);
  assert.equal(rows.length, 240);
  assert.equal(issues.some((issue) => issue.id === "gap"), false);
  assert.equal(issues.some((issue) => issue.id === "unresolved"), false);

  const services = ["auth-api", "payments-api", "search", "notifications", "reports", "media-resize", "web-gateway", "ledger"];
  for (const service of services) {
    assert.equal(rows.filter((item) => item.service === service).length, 30);
  }

  const payments = rows.filter((item) => item.date === "2026-10-12" && item.service === "payments-api");
  assert.equal(payments.length, 1);
  assert.equal(payments[0].requests, 92895);

  const oct19 = rows.filter((item) => item.date === "2026-10-19");
  assert.equal(oct19.find((item) => item.service === "payments-api").requests, 95398);
  assert.equal(oct19.find((item) => item.service === "web-gateway").requests, 588035);

  const ids = issues.map((issue) => issue.id);
  for (const id of ["duplicate", "relabel", "negative_cost", "missing_p95", "unsorted"]) {
    assert.equal(ids.includes(id), true, id);
  }
});

test("duplicate payments traffic is not added twice, and the mislabeled row is not added to payments", () => {
  const cleaned = cleanUsage(raw).rows;
  const payments = cleaned.filter((item) => item.service === "payments-api").reduce((sum, item) => sum + item.requests, 0);
  const rawPayments = raw.filter((item) => item.service === "payments-api").reduce((sum, item) => sum + item.requests, 0);
  assert.equal(payments, rawPayments - 92895);

  const gateway = cleaned.filter((item) => item.service === "web-gateway").reduce((sum, item) => sum + item.requests, 0);
  const rawGateway = raw.filter((item) => item.service === "web-gateway").reduce((sum, item) => sum + item.requests, 0);
  assert.equal(gateway, rawGateway + 588035);
});

test("null p95 drops out of the latency average and negative cost drops out of spend", () => {
  const dash = buildDashboard(raw, { service: "auth-api" });
  const auth = cleanUsage(raw).rows.filter((item) => item.service === "auth-api" && item.p95_ms != null);
  const weighted = auth.reduce((sum, item) => sum + item.p95_ms * item.requests, 0) / auth.reduce((sum, item) => sum + item.requests, 0);
  assert.equal(auth.length, 29);
  assert.ok(Math.abs(dash.services[0].p95 - weighted) < 1e-9);

  const search = buildDashboard(raw, { service: "search" });
  const expectedSpend = raw
    .filter((item) => item.service === "search" && item.cost_usd >= 0)
    .reduce((sum, item) => sum + item.cost_usd, 0);
  assert.ok(Math.abs(search.totals.spend - expectedSpend) < 0.001);
  assert.equal(search.totals.excludedCount, 1);
  assert.ok(Math.abs(search.totals.excluded - (-130.28)) < 0.001);
  assert.match(search.notes.join("\n"), /130\.28/);
  assert.match(search.notes.join("\n"), /web-gateway/);
});

test("row order does not change the totals", () => {
  const forward = buildDashboard(raw, {});
  const backward = buildDashboard([...raw].reverse(), {});
  assert.deepEqual(
    forward.services.map((service) => [service.service, service.requests, service.spend]),
    backward.services.map((service) => [service.service, service.requests, service.spend]),
  );
});

test("search is the service getting worse, and the headline is its latest day", () => {
  const dash = buildDashboard(raw, {});
  const worse = dash.services.filter((service) => service.status === "worse").map((service) => service.service);
  assert.deepEqual(worse, ["search"]);
  assert.equal(dash.services.find((service) => service.service === "reports").status, "slow");
  assert.equal(dash.insight.tone, "alert");
  assert.equal(dash.insight.service, "search");

  const latest = raw.find((item) => item.date === "2026-10-30" && item.service === "search");
  assert.ok(Math.abs(dash.kpis[0].raw - latest.errors / latest.requests) < 1e-12);
  assert.equal(dash.kpis[1].raw, latest.p95_ms);
  assert.match(dash.kpis[2].label, /Everyone else/);
  assert.ok(dash.kpis[2].raw < dash.services.find((service) => service.service === "search").recent.errorRate);
  assert.equal(dash.kpis.length, 3);
});

test("filters change the decision surface and a short range does not invent a trend", () => {
  const early = buildDashboard(raw, { from: "2026-10-01", to: "2026-10-14" });
  assert.notEqual(early.services.find((service) => service.service === "search").status, "worse");

  const swapped = buildDashboard(raw, { from: "2026-10-30", to: "2026-10-28" });
  assert.equal(swapped.applied.from, "2026-10-28");
  assert.equal(swapped.applied.to, "2026-10-30");

  const oneDay = buildDashboard(raw, { from: "2026-10-30", to: "2026-10-30" });
  assert.equal(oneDay.compare.mode, "short");
  assert.ok(oneDay.services.every((service) => service.status === "unknown"));

  const ledger = buildDashboard(raw, { service: "ledger" });
  assert.equal(ledger.services.length, 1);
  assert.match(ledger.kpis[0].label, /Ledger/);
  assert.equal(ledger.insight.tone, "calm");
  assert.equal(ledger.insight.actionService, "search");

  const media = buildDashboard(raw, { q: "media" });
  assert.deepEqual(media.services.map((service) => service.service), ["media-resize"]);

  const none = buildDashboard(raw, { q: "no-such-service" });
  assert.equal(none.services.length, 0);
  assert.match(none.insight.title, /No service/);
});

test("a small move is steady, and error rate or latency has to move far enough to be called worse", () => {
  const quiet = [];
  const loud = [];
  const latency = [];
  for (let day = 1; day <= 14; day += 1) {
    const date = october(day);
    const later = day > 7;
    quiet.push(row(date, "quiet", 1000, later ? 12 : 10, 100));
    loud.push(row(date, "loud", 1000, later ? 20 : 1, 50));
    latency.push(row(date, "latency", 1000, 10, later ? 400 : 100));
  }

  const quietDash = buildDashboard(quiet, {});
  assert.equal(quietDash.services[0].status, "ok");

  const loudDash = buildDashboard(loud, {});
  assert.equal(loudDash.services[0].status, "worse");

  const latencyDash = buildDashboard(latency, {});
  assert.equal(latencyDash.services[0].status, "worse");
});

test("an odd name is relabeled only when the shape matches the missing service", () => {
  const days = [
    row("2026-10-01", "alpha", 1000, 1, 50),
    row("2026-10-01", "beta", 100, 1, 10),
    row("2026-10-02", "beta", 100, 1, 10),
    row("2026-10-02", "Beta", 100, 1, 10),
    row("2026-10-03", "beta", 100, 1, 10),
    row("2026-10-03", "Beta", 1000, 1, 50),
    row("2026-10-04", "Alpha", 1000, 1, 50),
    row("2026-10-04", "beta", 100, 1, 10),
  ];
  const { rows, issues } = cleanUsage(days);

  const day2 = rows.filter((item) => item.date === "2026-10-02").map((item) => item.service).sort();
  assert.deepEqual(day2, ["Beta", "beta"]);
  assert.equal(issues.some((issue) => issue.id === "unresolved" && issue.date === "2026-10-02"), true);

  const day3 = rows.filter((item) => item.date === "2026-10-03").map((item) => item.service).sort();
  assert.deepEqual(day3, ["alpha", "beta"]);
  assert.equal(issues.some((issue) => issue.id === "relabel" && issue.date === "2026-10-03" && issue.to === "alpha"), true);

  const day4 = rows.filter((item) => item.date === "2026-10-04").map((item) => item.service).sort();
  assert.deepEqual(day4, ["alpha", "beta"]);
  assert.equal(issues.some((issue) => issue.id === "case" && issue.date === "2026-10-04"), true);
});

test("GET /api/dashboard and the page both answer", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/dashboard`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.insight.service, "search");
    assert.equal(body.kpis.length, 3);

    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Morning view/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
