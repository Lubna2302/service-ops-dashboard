# Morning view

The page an operations lead opens first. Eight services, thirty days, about ten minutes. The question it answers is: what needs a person this morning, and is it one service or the whole fleet?

```bash
npm start
```

Then open http://localhost:3000. That is the only command, and it does not install anything. Node 20 or newer. The usage file is in `data/`, so the app runs offline.

The same page is public at https://lubna2302.github.io/service-ops-dashboard/ . On that host there is no server, so the page runs the same `buildDashboard` function in the browser.

```bash
npm test
```

## What the three numbers are

On the full range the page leads with **search**, because it is the only service getting worse:

1. **Search error rate on the latest day** (30 Oct). The detail under it is the last 7 days, and the first week of October, so a one-day spike and a slow climb look different.
2. **Search p95 on that same day.** Error rate says requests are failing. Latency says the ones that succeed are getting slow too.
3. **Everyone else, last 7 days.** This is the error rate with search left out. It is there so the lead can decide the incident is isolated and not open the other seven.

Spend is in the header, not in those three. It does not change the morning. One negative cost is called out beside it.

A service is marked **getting worse** when the last 7 days move against the 7 days before by at least 0.5 percentage points of error rate, or p95 rises by half and by at least 100 ms. Reports is **slow, steady**: p95 stays around a second and is not part of the search incident. Weekends carry about half the traffic. That is treated as real, which is why the page uses error rate rather than raw error counts.

Filter by service with the names across the top. The numbers follow the filter. If you open a healthy service, the banner still says search is the one to look at. Date range and the search box narrow the same view. Under six days, the page refuses to call a trend.

p95 over more than one day is a request-weighted average of each day's p95. It is not a true percentile. The page says so.

## Rough edges in the file

Handled in `src/clean.js`, and listed at the bottom of the page.

- **payments-api on 12 Oct is duplicated**, same figures twice. The second copy is dropped. Leaving it in would double that day's traffic, errors, and spend.
- **"Payments-API" on 19 Oct is not payments.** payments-api already has a row that day, web-gateway is the only service missing, and the odd row (about 588k requests, p95 46 ms) is close to web-gateway's other days and nothing like the payments row beside it (about 95k requests, p95 183 ms). It is counted as web-gateway. The region does not help: both services run in ap-south-1. If the shape does not match the missing service, the name is left alone.
- **p95 is null** for media-resize on 5 Oct and auth-api on 15 Oct. Those days stay in the traffic totals and drop out of latency averages.
- **search on 9 Oct costs −$130.28.** It is left out of spend. The day's requests still count. The sign is not flipped, because the file does not say whether this is a credit or a bad value.
- **Dates are not sorted.** A 25 Oct ledger row sits in among the 26 Oct rows. Rows are sorted before any window is built.

I did not treat the weekend volume dip as bad data.

## Where things are

- `src/clean.js` — the rules above
- `src/metrics.js` — the three numbers, and what "getting worse" means
- `src/server.js` — `GET /api/dashboard` and the page
- `public/` — the morning view
- `test/handling.test.js` — the file's rough rows, the threshold, and the filters

## What I would change

The week-against-week blocks are the right morning summary, and they also water a break down. Search turns on 21 Oct, which sits inside the "prior" week, so that week is already partly sick and the jump looks smaller than it is against a calm baseline. I would keep the two blocks for the headline, and add the slope of the last ten days against the first two quiet weeks, so a break that starts mid-window still pages someone.

I would not put the 19 Oct rename on a paging path until whoever emits the file confirms it. The page shows the judgment. An alert should not depend on it alone.
