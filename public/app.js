import { buildDashboard } from "./src/metrics.js";

const insightEl = document.getElementById("insight");
const kpisEl = document.getElementById("kpis");
const chipsEl = document.getElementById("chips");
const captionEl = document.getElementById("caption");
const chartsEl = document.getElementById("charts");
const rowsEl = document.getElementById("rows");
const notesEl = document.getElementById("notes");
const methodEl = document.getElementById("method");
const metaEl = document.getElementById("meta");
const fromEl = document.getElementById("from");
const toEl = document.getElementById("to");
const qEl = document.getElementById("q");
const state = { service: "", from: "", to: "", q: "" };
let bounds = null;
let rawCache = null;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function prettyDate(iso) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [year, month, day] = String(iso || "").split("-");
  if (!year || !month || !day) return iso || "";
  return `${Number(day)} ${months[Number(month) - 1]} ${year}`;
}

function percent(rate) {
  if (rate == null) return "—";
  return `${(rate * 100).toFixed(2)}%`;
}

function milliseconds(value) {
  if (value == null) return "—";
  return `${Math.round(value).toLocaleString("en-US")} ms`;
}

function labelFor(data, service) {
  return data.serviceOptions.find((option) => option.service === service)?.label || service;
}

async function load() {
  const params = new URLSearchParams();
  if (state.service) params.set("service", state.service);
  if (state.from) params.set("from", state.from);
  if (state.to) params.set("to", state.to);
  if (state.q) params.set("q", state.q);
  const query = params.toString();
  const apiUrl = new URL(query ? `api/dashboard?${query}` : "api/dashboard", document.baseURI);
  try {
    const response = await fetch(apiUrl);
    if (!response.ok) throw new Error("no api");
    render(await response.json());
    return;
  } catch {
    // GitHub Pages has no API. The same function the server uses runs here.
  }
  if (!rawCache) {
    const dataUrl = new URL("data/service-usage.json", document.baseURI);
    const response = await fetch(dataUrl);
    if (!response.ok) throw new Error("no data");
    rawCache = await response.json();
  }
  render(buildDashboard(rawCache, state));
}

function render(data) {
  if (!bounds) {
    bounds = data.bounds;
    state.from = data.applied.from;
    state.to = data.applied.to;
    fromEl.min = bounds.min;
    fromEl.max = bounds.max;
    toEl.min = bounds.min;
    toEl.max = bounds.max;
    fromEl.value = state.from;
    toEl.value = state.to;
  }

  const excluded = data.totals.excludedCount
    ? `<br>Spend leaves out ${esc(data.totals.excludedDisplay)}.`
    : "";
  metaEl.innerHTML = `${esc(prettyDate(data.applied.from))} – ${esc(prettyDate(data.applied.to))}<br>${esc(data.totals.requestsDisplay)} requests · ${esc(data.totals.spendDisplay)}${excluded}`;

  const insight = data.insight;
  const show = insight.actionService && insight.actionService !== data.applied.service
    ? `<button type="button" data-show="${esc(insight.actionService)}">Filter to ${esc(labelFor(data, insight.actionService))}</button>`
    : "";
  const aside = insight.aside ? `<p class="aside">${esc(insight.aside)}</p>` : "";
  insightEl.className = `insight ${insight.tone === "alert" ? "alert" : "calm"}`;
  insightEl.innerHTML = `<h2>${esc(insight.title)}</h2><p>${esc(insight.body)}</p>${aside}${show}`;

  kpisEl.className = `kpis ${insight.tone === "alert" ? "alert" : ""}`;
  kpisEl.innerHTML = data.kpis.map((item) => (
    `<article><h3>${esc(item.label)}</h3><p class="figure">${esc(item.display)}</p><p>${esc(item.detail)}</p></article>`
  )).join("");

  const pressed = data.applied.service || "";
  chipsEl.innerHTML = [`<button type="button" data-pick="" aria-pressed="${pressed === ""}">All</button>`]
    .concat(data.serviceOptions.map((option) => (
      `<button type="button" data-pick="${esc(option.service)}" aria-pressed="${pressed === option.service}">${esc(option.label)}</button>`
    )))
    .join("");

  captionEl.textContent = data.compare.caption;
  methodEl.textContent = data.methodNote;

  chartsEl.innerHTML = drawCharts(data);
  rowsEl.innerHTML = data.services.length
    ? data.services.map((service) => `
      <tr class="${esc(service.status)}">
        <td>
          <button type="button" class="name" data-pick="${esc(service.service)}">${esc(service.label)}</button>
          <span class="region">${esc(service.region)}</span>
          <span class="status ${esc(service.status)}">${esc(service.statusLabel)}</span>
        </td>
        <td>${spark(service.spark, service.status)}</td>
        <td class="num">${esc(service.requestsDisplay)}</td>
        <td class="num">${esc(service.errorRateDisplay)}</td>
        <td class="num">${esc(service.rateCompare)}</td>
        <td class="num">${esc(service.p95Display)}</td>
        <td class="num">${esc(service.p95Compare)}</td>
        <td class="num">${esc(service.spendDisplay)}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="8" class="empty">No service matches.</td></tr>`;

  notesEl.innerHTML = data.notes.map((note) => `<li>${esc(note)}</li>`).join("");
}

function spark(points, status) {
  const width = 96;
  const height = 32;
  const known = points.map((point) => point.errorRate).filter((value) => value != null);
  if (!known.length) return "";
  const max = Math.max(...known, 0.0001);
  let drawing = false;
  let path = "";
  points.forEach((point, index) => {
    if (point.errorRate == null) {
      drawing = false;
      return;
    }
    const x = points.length === 1 ? width / 2 : (index / (points.length - 1)) * width;
    const y = height - 2 - (point.errorRate / max) * (height - 4);
    path += `${drawing ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
    drawing = true;
  });
  const color = status === "worse" ? "#8f2d1c" : status === "slow" ? "#7a4e12" : "#5e584e";
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" width="96" height="32" aria-hidden="true"><path d="${path}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"></path></svg>`;
}

function drawCharts(data) {
  if (!data.series.length) return "";
  const errorChart = lineChart(data.series, "errorRate", {
    caption: `${data.seriesLabel}, error rate`,
    color: data.insight.tone === "alert" ? "#8f2d1c" : "#1e4a38",
    format: percent,
  });
  const latency = data.series.some((point) => point.p95 != null)
    ? lineChart(data.series, "p95", {
      caption: `${data.seriesLabel}, p95`,
      color: "#243044",
      format: milliseconds,
    })
    : "";
  return errorChart + latency;
}

function lineChart(series, key, { caption, color, format }) {
  const width = 520;
  const height = 180;
  const pad = { l: 52, r: 12, t: 12, b: 26 };
  const known = series.map((point) => point[key]).filter((value) => value != null);
  if (!known.length) return "";
  const max = Math.max(...known) * 1.12 || 1;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const x = (index) => pad.l + (series.length === 1 ? innerW / 2 : (index / (series.length - 1)) * innerW);
  const y = (value) => pad.t + innerH - (value / max) * innerH;

  let drawing = false;
  let path = "";
  const dots = [];
  series.forEach((point, index) => {
    const value = point[key];
    if (value == null) {
      drawing = false;
      return;
    }
    path += `${drawing ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)} `;
    drawing = true;
    dots.push(`<circle cx="${x(index).toFixed(1)}" cy="${y(value).toFixed(1)}" r="2.4" fill="${color}"><title>${esc(point.date)} · ${esc(format(value))}</title></circle>`);
  });

  const ticks = [0, max / 2, max].map((value) => {
    const yy = y(value).toFixed(1);
    return `<text x="${pad.l - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle" fill="#5e584e" font-size="11">${esc(format(value))}</text><line x1="${pad.l}" x2="${width - pad.r}" y1="${yy}" y2="${yy}" stroke="#e0d8cb" stroke-width="1"></line>`;
  }).join("");

  const first = series[0].date.slice(5);
  const last = series.at(-1).date.slice(5);
  return `<figure><figcaption>${esc(caption)}</figcaption><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(caption)}">${ticks}<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>${dots.join("")}<text x="${pad.l}" y="${height - 6}" fill="#5e584e" font-size="11">${esc(first)}</text><text x="${width - pad.r}" y="${height - 6}" text-anchor="end" fill="#5e584e" font-size="11">${esc(last)}</text></svg></figure>`;
}

document.getElementById("filters").addEventListener("submit", (event) => event.preventDefault());

fromEl.addEventListener("change", () => {
  state.from = fromEl.value;
  load().catch(showError);
});

toEl.addEventListener("change", () => {
  state.to = toEl.value;
  load().catch(showError);
});

qEl.addEventListener("input", () => {
  state.q = qEl.value;
  load().catch(showError);
});

document.getElementById("reset").addEventListener("click", () => {
  if (!bounds) return;
  state.from = bounds.min;
  state.to = bounds.max;
  state.service = "";
  state.q = "";
  fromEl.value = state.from;
  toEl.value = state.to;
  qEl.value = "";
  load().catch(showError);
});

document.body.addEventListener("click", (event) => {
  const show = event.target.closest("[data-show]");
  if (show) {
    state.service = show.dataset.show;
    load().catch(showError);
    return;
  }
  const pick = event.target.closest("[data-pick]");
  if (!pick) return;
  state.service = pick.dataset.pick;
  load().catch(showError);
});

function showError() {
  insightEl.className = "insight";
  insightEl.innerHTML = "<h2>The page could not load the numbers</h2><p>Reload the page. If you are running it yourself, start it with npm start.</p>";
}

load().catch(showError);
