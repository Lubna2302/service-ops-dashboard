/**
 * Turn the usage file into rows we are willing to add up.
 *
 * The file is mostly one row per service per day. The rows that are not:
 *
 * - An exact duplicate (payments-api on 12 Oct) would be counted twice.
 * - "Payments-API" on 19 Oct is not a second payments service. We relabel
 *   it only when the lowercase name is already present that day, exactly
 *   one known service is missing, and the row's traffic and latency are
 *   closer to that missing service than to the one it was named like.
 *   On this file that missing service is web-gateway. If those checks
 *   disagree, the row is left as it is.
 * - p95 is null on two rows. They stay in the traffic totals and drop out
 *   of latency averages.
 * - search on 9 Oct has a negative cost. It stays out of spend. That day's
 *   traffic still counts. We do not flip the sign: it might be a credit
 *   or a bad value, and the file does not say which.
 * - Dates are not sorted. A 25 Oct ledger row sits among the 26 Oct rows.
 *   We sort before any window is built.
 */

function num(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function median(values) {
  const sorted = values.filter((value) => value != null && value > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function closerTo(value, target, other) {
  if (value == null || target == null || other == null) return false;
  if (value <= 0 || target <= 0 || other <= 0) return false;
  const toTarget = Math.abs(Math.log(value) - Math.log(target));
  const toOther = Math.abs(Math.log(value) - Math.log(other));
  return toTarget < toOther;
}

function rowKey(row) {
  return [
    row.date,
    row.service,
    row.region,
    row.requests,
    row.errors,
    row.p95_ms,
    row.cost_usd,
  ].join("|");
}

export function cleanUsage(raw) {
  if (!Array.isArray(raw)) {
    throw new Error("Usage data must be an array of rows");
  }

  const issues = [];
  const parsed = [];

  const originalDates = [];
  for (const row of raw) {
    if (row && typeof row.date === "string") originalDates.push(row.date);
  }
  for (let i = 1; i < originalDates.length; i += 1) {
    if (originalDates[i] < originalDates[i - 1]) {
      issues.push({ id: "unsorted" });
      break;
    }
  }

  raw.forEach((row, index) => {
    if (!row || typeof row !== "object") {
      issues.push({ id: "dropped", index, reason: "not an object" });
      return;
    }
    const date = typeof row.date === "string" ? row.date : "";
    const service = typeof row.service === "string" ? row.service.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !service) {
      issues.push({ id: "dropped", index, reason: "missing date or service" });
      return;
    }
    const requests = num(row.requests);
    const errors = num(row.errors);
    if (requests == null || errors == null || requests < 0 || errors < 0 || errors > requests) {
      issues.push({ id: "dropped", date, service, reason: "unusable counts" });
      return;
    }
    const p95 = row.p95_ms == null || row.p95_ms === "" ? null : num(row.p95_ms);
    parsed.push({
      date,
      service,
      region: typeof row.region === "string" && row.region.trim() ? row.region.trim() : "unknown",
      requests,
      errors,
      p95_ms: p95,
      cost_usd: num(row.cost_usd),
    });
  });

  const seen = new Set();
  const unique = [];
  for (const row of parsed) {
    const key = rowKey(row);
    if (seen.has(key)) {
      issues.push({ id: "duplicate", date: row.date, service: row.service });
      continue;
    }
    seen.add(key);
    unique.push(row);
  }

  const canonical = new Set(
    unique.filter((row) => row.service === row.service.toLowerCase()).map((row) => row.service),
  );

  const byDate = new Map();
  for (const row of unique) {
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
  }

  for (const [date, list] of byDate) {
    const present = new Set(list.filter((row) => canonical.has(row.service)).map((row) => row.service));
    for (const row of list) {
      if (canonical.has(row.service)) continue;
      const folded = row.service.toLowerCase();
      if (!canonical.has(folded)) {
        issues.push({ id: "unresolved", date, service: row.service });
        continue;
      }
      if (!present.has(folded)) {
        issues.push({ id: "case", date, from: row.service, to: folded });
        row.service = folded;
        present.add(folded);
        continue;
      }

      const missing = [...canonical].filter((name) => !present.has(name));
      const sibling = list.find((other) => other.service === folded);
      const typical = unique.filter((other) => other.service === missing[0]);
      const requestsCloser = missing.length === 1 && closerTo(
        row.requests,
        median(typical.map((other) => other.requests)),
        sibling?.requests,
      );
      const p95Closer = row.p95_ms == null || sibling?.p95_ms == null
        ? true
        : closerTo(
          row.p95_ms,
          median(typical.map((other) => other.p95_ms)),
          sibling.p95_ms,
        );

      if (requestsCloser && p95Closer) {
        const target = missing[0];
        issues.push({
          id: "relabel",
          date,
          from: row.service,
          to: target,
          requests: row.requests,
          p95_ms: row.p95_ms,
          cost_usd: row.cost_usd,
          siblingService: folded,
          siblingRequests: sibling.requests,
          siblingP95: sibling.p95_ms,
          typicalRequests: median(typical.map((other) => other.requests)),
          typicalP95: median(typical.map((other) => other.p95_ms)),
        });
        row.service = target;
        present.add(target);
        continue;
      }

      issues.push({ id: "unresolved", date, service: row.service });
    }
  }

  const kept = [];
  const occupied = new Set();
  for (const row of unique) {
    const key = `${row.date}|${row.service}`;
    if (occupied.has(key)) {
      issues.push({ id: "conflict", date: row.date, service: row.service });
      continue;
    }
    occupied.add(key);
    kept.push(row);
  }

  const covered = new Map();
  for (const row of kept) {
    if (!covered.has(row.date)) covered.set(row.date, new Set());
    covered.get(row.date).add(row.service);
  }
  for (const [date, names] of covered) {
    for (const name of canonical) {
      if (!names.has(name)) issues.push({ id: "gap", date, service: name });
    }
  }

  for (const row of kept) {
    if (row.p95_ms == null) {
      issues.push({ id: "missing_p95", date: row.date, service: row.service });
    }
    if (row.cost_usd != null && row.cost_usd < 0) {
      issues.push({ id: "negative_cost", date: row.date, service: row.service, cost_usd: row.cost_usd });
    }
  }

  kept.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
  return { rows: kept, issues };
}
