/**
 * Numbers for a ten-minute morning look.
 *
 * A service is "getting worse" when the later window moves far enough from
 * the window before it that it is not ordinary noise on this file:
 * error rate up by at least 0.5 percentage points, or p95 up by at least
 * half and by 100 ms. With 14 or more days, the windows are the last 7
 * days and the 7 before those. Shorter ranges are split in half. Under
 * six days, we do not call a trend.
 *
 * p95 over more than one day is a request-weighted average of each day's
 * p95. It is not a true percentile. Days with no p95 are skipped.
 *
 * The headline is the sick service, not the fleet average. Gateway traffic
 * is large and healthy, so a fleet rate hides search.
 */

import { cleanUsage } from "./clean.js";

const WORSE_ERROR_PP = 0.5;
const WORSE_P95_RATIO = 1.5;
const WORSE_P95_MS = 100;
const SLOW_P95_MS = 750;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const LABELS = {
  "auth-api": "Auth API",
  "payments-api": "Payments API",
  search: "Search",
  notifications: "Notifications",
  reports: "Reports",
  "media-resize": "Media resize",
  "web-gateway": "Web gateway",
  ledger: "Ledger",
};

const STATUS_LABEL = {
  worse: "Getting worse",
  slow: "Slow, steady",
  ok: "Steady",
  unknown: "Too short to trend",
};

export function labelOf(service) {
  return LABELS[service] || service;
}

function grouped(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatPercent(rate) {
  if (rate == null || Number.isNaN(rate)) return "—";
  return `${(rate * 100).toFixed(2)}%`;
}

export function formatMs(ms) {
  if (ms == null || Number.isNaN(ms)) return "—";
  return `${formatCount(Math.round(ms))} ms`;
}

export function formatCount(value) {
  return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatUsd(value) {
  if (value == null || Number.isNaN(value)) return "—";
  const sign = value < 0 ? "−" : "";
  const [whole, frac] = Math.abs(value).toFixed(2).split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

function pretty(iso) {
  if (!iso) return "";
  const [, month, day] = iso.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

function rangeLabel(dates) {
  if (!dates?.length) return "no days";
  if (dates.length === 1) return pretty(dates[0]);
  return `${pretty(dates[0])}–${pretty(dates.at(-1))}`;
}

export function aggregate(rows) {
  let requests = 0;
  let errors = 0;
  let spend = 0;
  let excluded = 0;
  let excludedCount = 0;
  let p95Num = 0;
  let p95Den = 0;

  for (const row of rows) {
    requests += row.requests;
    errors += row.errors;
    if (row.cost_usd == null || row.cost_usd < 0) {
      if (row.cost_usd < 0) {
        excluded += row.cost_usd;
        excludedCount += 1;
      }
    } else {
      spend += row.cost_usd;
    }
    if (row.p95_ms != null) {
      p95Num += row.p95_ms * row.requests;
      p95Den += row.requests;
    }
  }

  return {
    requests,
    errors,
    errorRate: requests === 0 ? null : errors / requests,
    p95: p95Den === 0 ? null : p95Num / p95Den,
    spend,
    excluded,
    excludedCount,
  };
}

function splitDates(dates) {
  if (dates.length >= 14) {
    return {
      mode: "weeks",
      recent: dates.slice(-7),
      prior: dates.slice(-14, -7),
      baseline: dates.slice(0, 7),
    };
  }
  if (dates.length >= 6) {
    const mid = Math.floor(dates.length / 2);
    const earlier = dates.slice(0, mid);
    return {
      mode: "halves",
      recent: dates.slice(mid),
      prior: earlier,
      baseline: earlier,
    };
  }
  return { mode: "short", recent: dates, prior: [], baseline: dates };
}

function judge(recent, prior, overallP95) {
  if (recent.errorRate == null || prior.errorRate == null) {
    return overallP95 != null && overallP95 >= SLOW_P95_MS ? "slow" : "unknown";
  }
  const errorUp = (recent.errorRate - prior.errorRate) * 100 >= WORSE_ERROR_PP;
  const p95Up = recent.p95 != null
    && prior.p95 != null
    && prior.p95 > 0
    && recent.p95 >= prior.p95 * WORSE_P95_RATIO
    && recent.p95 - prior.p95 >= WORSE_P95_MS;
  if (errorUp || p95Up) return "worse";
  if (overallP95 != null && overallP95 >= SLOW_P95_MS) return "slow";
  return "ok";
}

function classify(rows, compare) {
  const byService = new Map();
  for (const row of rows) {
    if (!byService.has(row.service)) byService.set(row.service, []);
    byService.get(row.service).push(row);
  }

  const recentSet = new Set(compare.recent);
  const priorSet = new Set(compare.prior);
  const baselineSet = new Set(compare.baseline);
  const latestDate = compare.recent.at(-1) ?? null;
  const services = [];

  for (const [service, list] of byService) {
    const overall = aggregate(list);
    const recent = aggregate(list.filter((row) => recentSet.has(row.date)));
    const prior = aggregate(list.filter((row) => priorSet.has(row.date)));
    const baseline = aggregate(list.filter((row) => baselineSet.has(row.date)));
    const latestRow = list.find((row) => row.date === latestDate) ?? list.at(-1) ?? null;
    const regions = [...new Set(list.map((row) => row.region))];
    const status = compare.mode === "short" ? "unknown" : judge(recent, prior, overall.p95);

    services.push({
      service,
      label: labelOf(service),
      region: regions.join(", "),
      status,
      statusLabel: STATUS_LABEL[status],
      requests: overall.requests,
      requestsDisplay: formatCount(overall.requests),
      errorRate: overall.errorRate,
      errorRateDisplay: formatPercent(overall.errorRate),
      p95: overall.p95,
      p95Display: formatMs(overall.p95),
      spend: overall.spend,
      spendDisplay: formatUsd(overall.spend),
      excluded: overall.excluded,
      excludedCount: overall.excludedCount,
      recent: { errorRate: recent.errorRate, p95: recent.p95 },
      prior: { errorRate: prior.errorRate, p95: prior.p95 },
      baseline: { errorRate: baseline.errorRate, p95: baseline.p95 },
      rateCompare: compare.mode === "short" ? "—" : `${formatPercent(recent.errorRate)} vs ${formatPercent(prior.errorRate)}`,
      p95Compare: compare.mode === "short" ? "—" : `${formatMs(recent.p95)} vs ${formatMs(prior.p95)}`,
      latest: latestRow
        ? {
          date: latestRow.date,
          errorRate: latestRow.requests ? latestRow.errors / latestRow.requests : null,
          p95: latestRow.p95_ms,
          requests: latestRow.requests,
        }
        : null,
      spark: list.map((row) => ({
        date: row.date,
        errorRate: row.requests ? row.errors / row.requests : null,
      })),
    });
  }

  const rank = { worse: 0, slow: 1, ok: 2, unknown: 3 };
  services.sort((a, b) => {
    const byStatus = rank[a.status] - rank[b.status];
    if (byStatus) return byStatus;
    const aDelta = (a.recent.errorRate ?? 0) - (a.prior.errorRate ?? 0);
    const bDelta = (b.recent.errorRate ?? 0) - (b.prior.errorRate ?? 0);
    return bDelta - aDelta || a.service.localeCompare(b.service);
  });
  return services;
}

function seriesFor(rows, dates) {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return dates.map((date) => {
    const row = byDate.get(date);
    if (!row) {
      return { date, requests: 0, errors: 0, errorRate: null, p95: null, spend: null };
    }
    return {
      date,
      requests: row.requests,
      errors: row.errors,
      errorRate: row.requests ? row.errors / row.requests : null,
      p95: row.p95_ms,
      spend: row.cost_usd != null && row.cost_usd >= 0 ? row.cost_usd : null,
    };
  });
}

function fleetSeries(rows, dates) {
  return dates.map((date) => {
    const agg = aggregate(rows.filter((row) => row.date === date));
    return {
      date,
      requests: agg.requests,
      errors: agg.errors,
      errorRate: agg.errorRate,
      p95: null,
      spend: agg.excludedCount ? null : agg.spend,
    };
  });
}

function listNames(services) {
  const names = services.map((service) => service.label);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function notesFrom(issues) {
  const notes = [];
  const relabels = issues.filter((issue) => issue.id === "relabel");
  for (const issue of relabels) {
    const p95Bit = issue.p95_ms == null ? "" : `, p95 ${formatMs(issue.p95_ms)}`;
    const siblingP95 = issue.siblingP95 == null ? "" : `, p95 ${formatMs(issue.siblingP95)}`;
    notes.push(
      `Counted the ${pretty(issue.date)} row labeled “${issue.from}” as ${issue.to}. ${issue.siblingService} already had a row that day (${formatCount(issue.siblingRequests)} requests${siblingP95}), and ${issue.to} was the only service missing. That row is ${formatCount(issue.requests)} requests${p95Bit}; ${issue.to} on its other days sits near ${formatCount(issue.typicalRequests)} requests and p95 ${formatMs(issue.typicalP95)}. This is a judgment, not a label in the file.`,
    );
  }

  const dupes = issues.filter((issue) => issue.id === "duplicate");
  if (dupes.length) {
    const what = dupes.map((issue) => `${issue.service} on ${pretty(issue.date)}`).join("; ");
    notes.push(`Dropped ${grouped(dupes.length, "exact duplicate row", "exact duplicate rows")} (${what}). ${dupes.length === 1 ? "It would" : "They would"} have been counted twice.`);
  }

  const costs = issues.filter((issue) => issue.id === "negative_cost");
  if (costs.length) {
    const what = costs.map((issue) => `${issue.service} on ${pretty(issue.date)} is ${formatUsd(issue.cost_usd)}`).join("; ");
    notes.push(`Left ${grouped(costs.length, "negative cost", "negative costs")} out of spend: ${what}. Traffic from ${costs.length === 1 ? "that day" : "those days"} still counts. The file does not say whether ${costs.length === 1 ? "this is" : "these are"} a credit or a bad value, so the sign was not flipped.`);
  }

  const missing = issues.filter((issue) => issue.id === "missing_p95");
  if (missing.length) {
    const what = missing.map((issue) => `${issue.service} on ${pretty(issue.date)}`).join("; ");
    notes.push(`Left ${grouped(missing.length, "missing p95", "missing p95 values")} out of latency averages: ${what}.`);
  }

  const unresolved = issues.filter((issue) => issue.id === "unresolved");
  if (unresolved.length) {
    const what = unresolved.map((issue) => `“${issue.service}” on ${pretty(issue.date)}`).join("; ");
    notes.push(`Left ${what} unchanged. The name did not match an empty slot closely enough to rename.`);
  }

  const gaps = issues.filter((issue) => issue.id === "gap");
  if (gaps.length) {
    const what = gaps.map((issue) => `${issue.service} on ${pretty(issue.date)}`).join("; ");
    notes.push(`No row for ${what}.`);
  }

  if (issues.some((issue) => issue.id === "unsorted")) {
    notes.push("The file is not in date order. Rows are sorted before any window is calculated.");
  }

  const cases = issues.filter((issue) => issue.id === "case");
  if (cases.length) {
    const what = cases.map((issue) => `${issue.from} → ${issue.to} on ${pretty(issue.date)}`).join("; ");
    notes.push(`Normalized ${grouped(cases.length, "service name", "service names")} that differed only by case: ${what}.`);
  }

  return notes;
}

function captionFor(compare) {
  if (compare.mode === "weeks") {
    return `Last 7 days (${rangeLabel(compare.recent)}) against the 7 before (${rangeLabel(compare.prior)}). A service is getting worse when error rate rises by at least ${WORSE_ERROR_PP} percentage points, or p95 rises by half and by ${WORSE_P95_MS} ms.`;
  }
  if (compare.mode === "halves") {
    return `This range is under two weeks, so the later half (${rangeLabel(compare.recent)}) is compared with the earlier half (${rangeLabel(compare.prior)}), using the same thresholds.`;
  }
  return "Fewer than six days in view, so this page will not call a trend.";
}

function kpi(label, raw, display, detail) {
  return { label, raw, display, detail };
}

function windowPhrase(compare) {
  if (compare.mode === "weeks") return `the last 7 days (${rangeLabel(compare.recent)})`;
  if (compare.mode === "halves") return `the later half (${rangeLabel(compare.recent)})`;
  return "this range";
}

function kpisFor({ focus, compare, rest, restNames, totals, single }) {
  if (!focus) {
    const latest = compare.recent.at(-1);
    const recentDetail = compare.prior.length
      ? `${rangeLabel(compare.recent)}, against ${formatPercent(rest.priorRate)} in ${rangeLabel(compare.prior)}.`
      : `${rangeLabel(compare.recent)}.`;
    return [
      kpi(
        "Fleet error rate",
        rest.latestRate,
        formatPercent(rest.latestRate),
        `On ${pretty(latest)}, across every service in view.`,
      ),
      kpi(
        "Fleet error rate, recent window",
        rest.recentRate,
        formatPercent(rest.recentRate),
        recentDetail,
      ),
      kpi(
        "Spend in view",
        totals.spend,
        formatUsd(totals.spend),
        totals.excludedCount
          ? `Excludes ${formatUsd(totals.excluded)} of negative cost.`
          : `${formatCount(totals.requests)} requests in this range.`,
      ),
    ];
  }

  const name = focus.label;
  const latest = focus.latest;
  const weekBit = compare.mode === "short" || focus.recent.errorRate == null
    ? "This range is too short to compare."
    : `${windowPhrase(compare)[0].toUpperCase()}${windowPhrase(compare).slice(1)} averaged ${formatPercent(focus.recent.errorRate)}. ${rangeLabel(compare.baseline)} was ${formatPercent(focus.baseline.errorRate)}.`;
  const p95Bit = compare.mode === "short" || focus.recent.p95 == null
    ? "This range is too short to compare."
    : `${windowPhrase(compare)[0].toUpperCase()}${windowPhrase(compare).slice(1)} averaged ${formatMs(focus.recent.p95)}. ${rangeLabel(compare.baseline)} was ${formatMs(focus.baseline.p95)}.`;

  const cards = [
    kpi(
      `${name} error rate`,
      latest?.errorRate ?? null,
      formatPercent(latest?.errorRate),
      latest ? `On ${pretty(latest.date)}. ${weekBit}` : "No day in this range.",
    ),
    kpi(
      `${name} p95`,
      latest?.p95 ?? null,
      formatMs(latest?.p95),
      latest ? `On ${pretty(latest.date)}. ${p95Bit}` : "No latency in this range.",
    ),
  ];

  if (!single && rest) {
    cards.push(kpi(
      "Everyone else",
      rest.recentRate,
      formatPercent(rest.recentRate),
      `Error rate ${rangeLabel(compare.recent)}, ${restNames} left out.`,
    ));
  } else {
    const excluded = focus.excludedCount
      ? ` Excludes ${formatUsd(focus.excluded)} of negative cost.`
      : "";
    cards.push(kpi(
      `${name} spend`,
      focus.spend,
      formatUsd(focus.spend),
      `In this range.${excluded}`,
    ));
  }
  return cards;
}

function describeWorse(service, compare) {
  const latest = service.latest;
  const peak = Math.max(...service.spark.map((point) => point.errorRate ?? -1));
  const atPeak = latest?.errorRate != null && latest.errorRate >= peak - 1e-12;
  const latestSentence = latest
    ? ` On ${pretty(latest.date)} it was ${formatPercent(latest.errorRate)} with p95 ${formatMs(latest.p95)}${atPeak ? ", the highest error rate in this range" : ""}.`
    : "";
  return `Over ${rangeLabel(compare.recent)}, ${service.label}'s error rate was ${formatPercent(service.recent.errorRate)} and p95 was ${formatMs(service.recent.p95)}. The previous window was ${formatPercent(service.prior.errorRate)} and ${formatMs(service.prior.p95)}. ${rangeLabel(compare.baseline)} was ${formatPercent(service.baseline.errorRate)} and ${formatMs(service.baseline.p95)}.${latestSentence}`;
}

function insightFor({ scoped, fleet, focus, compare, selected }) {
  if (!scoped.length) {
    return {
      tone: "calm",
      service: null,
      actionService: null,
      title: "No service matches",
      body: "Nothing in this range matches that filter.",
      aside: null,
    };
  }

  const worse = fleet.filter((service) => service.status === "worse");
  const slow = fleet.filter((service) => service.status === "slow");
  const aside = slow.length
    ? slow.map((service) => `${service.label} stays slow (p95 ${service.p95Display} across this range) and is not getting worse.`).join(" ")
    : null;

  if (compare.mode === "short") {
    return {
      tone: "calm",
      service: focus?.service ?? null,
      actionService: null,
      title: "Range is too short to judge a trend",
      body: "Pick at least six days. The numbers above are still the latest day in view.",
      aside,
    };
  }

  const narrowedToHealthy = Boolean(selected) && focus && focus.status !== "worse" && worse.length;
  if (narrowedToHealthy) {
    return {
      tone: "calm",
      service: focus.service,
      actionService: worse[0].service,
      title: `${focus.label} is not getting worse`,
      body: `${describeWorse(worse[0], compare)} That is the one to open.`,
      aside,
    };
  }

  if (worse.length && focus && focus.status === "worse") {
    return {
      tone: "alert",
      service: focus.service,
      actionService: focus.service,
      title: worse.length === 1 ? `${focus.label} is getting worse` : `${worse.length} services are getting worse`,
      body: worse.map((service) => describeWorse(service, compare)).join(" "),
      aside,
    };
  }

  return {
    tone: "calm",
    service: null,
    actionService: null,
    title: "Nothing is clearly getting worse",
    body: "No service's error rate or latency moved enough, window against window, to call out.",
    aside,
  };
}

function emptyDashboard(notes) {
  return {
    bounds: { min: null, max: null },
    applied: { service: null, from: null, to: null, q: "" },
    notes,
    methodNote: "Latency over more than one day is a request-weighted average of each day's p95, not a true percentile. Days with no p95 are skipped.",
    compare: { mode: "short", caption: "No rows.", recent: null, prior: null, baseline: null },
    kpis: [],
    insight: {
      tone: "calm",
      service: null,
      actionService: null,
      title: "No rows",
      body: "Nothing to add up.",
      aside: null,
    },
    services: [],
    serviceOptions: [],
    series: [],
    seriesService: null,
    seriesLabel: null,
    totals: { requests: 0, spend: 0, excluded: 0, excludedCount: 0, errorRate: null, requestsDisplay: "0", spendDisplay: formatUsd(0) },
  };
}

export function buildDashboard(input, query = {}) {
  const cleaned = Array.isArray(input) ? cleanUsage(input) : input;
  const notes = notesFrom(cleaned.issues);
  if (!cleaned.rows.length) return emptyDashboard(notes);

  const bounds = {
    min: cleaned.rows[0].date,
    max: cleaned.rows.at(-1).date,
  };
  let from = query.from || bounds.min;
  let to = query.to || bounds.max;
  if (from > to) [from, to] = [to, from];

  const selected = (query.service || "").trim().toLowerCase();
  const serviceFilter = selected && selected !== "all" ? selected : "";
  const q = (query.q || "").trim().toLowerCase();

  const inRange = cleaned.rows.filter((row) => row.date >= from && row.date <= to);
  const dates = [...new Set(inRange.map((row) => row.date))].sort();
  const compare = splitDates(dates);
  const fleet = classify(inRange, compare);

  const scoped = fleet.filter((service) => {
    if (serviceFilter && service.service !== serviceFilter) return false;
    if (!q) return true;
    return service.service.includes(q) || service.label.toLowerCase().includes(q);
  });

  const focus = (() => {
    if (serviceFilter) return scoped.find((service) => service.service === serviceFilter) ?? null;
    const worse = scoped.filter((service) => service.status === "worse");
    if (worse.length) return worse[0];
    if (scoped.length === 1) return scoped[0];
    return null;
  })();

  const recentSet = new Set(compare.recent);
  const worse = fleet.filter((service) => service.status === "worse");
  const worseNames = new Set(worse.map((service) => service.service));
  const restRows = inRange.filter((row) => !worseNames.has(row.service) && recentSet.has(row.date));
  const restAgg = aggregate(restRows);
  const latestDate = dates.at(-1) ?? null;
  const latestFleet = aggregate(inRange.filter((row) => row.date === latestDate));
  const recentFleet = aggregate(inRange.filter((row) => recentSet.has(row.date)));
  const priorFleet = aggregate(inRange.filter((row) => new Set(compare.prior).has(row.date)));

  const viewRows = inRange.filter((row) => scoped.some((service) => service.service === row.service));
  const totals = aggregate(viewRows);
  const single = Boolean(focus) && scoped.length === 1;

  const rest = {
    recentRate: worse.length ? restAgg.errorRate : recentFleet.errorRate,
    priorRate: priorFleet.errorRate,
    latestRate: latestFleet.errorRate,
  };

  const series = focus
    ? seriesFor(inRange.filter((row) => row.service === focus.service), dates)
    : fleetSeries(viewRows, dates);

  const serviceOptions = [...new Set(cleaned.rows.map((row) => row.service))]
    .sort()
    .map((service) => ({ service, label: labelOf(service) }));

  return {
    bounds,
    applied: { service: serviceFilter || null, from, to, q },
    notes,
    methodNote: "Latency over more than one day is a request-weighted average of each day's p95, not a true percentile. Days with no p95 are skipped.",
    compare: {
      mode: compare.mode,
      caption: captionFor(compare),
      recent: compare.recent.length ? { from: compare.recent[0], to: compare.recent.at(-1) } : null,
      prior: compare.prior.length ? { from: compare.prior[0], to: compare.prior.at(-1) } : null,
      baseline: compare.baseline.length ? { from: compare.baseline[0], to: compare.baseline.at(-1) } : null,
    },
    kpis: kpisFor({
      focus,
      compare,
      rest: focus && !single ? rest : focus ? null : rest,
      restNames: listNames(worse),
      totals,
      single,
    }),
    insight: insightFor({
      scoped,
      fleet,
      focus,
      compare,
      selected: Boolean(serviceFilter) || (Boolean(q) && scoped.length === 1),
    }),
    compareHeading: compare.mode === "short"
      ? "Trend"
      : `${rangeLabel(compare.recent)} vs ${rangeLabel(compare.prior)}`,
    services: scoped,
    serviceOptions,
    series,
    seriesService: focus?.service ?? null,
    seriesLabel: focus ? focus.label : "All services in view",
    totals: {
      requests: totals.requests,
      spend: totals.spend,
      excluded: totals.excluded,
      excludedCount: totals.excludedCount,
      errorRate: totals.errorRate,
      requestsDisplay: formatCount(totals.requests),
      spendDisplay: formatUsd(totals.spend),
      excludedDisplay: formatUsd(totals.excluded),
    },
  };
}
