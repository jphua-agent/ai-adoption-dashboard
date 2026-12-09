"""Live data fetchers for all public APIs and open datasets.

Uses only Python standard library modules for zero-dependency portability
across local environments and GitHub Actions.
"""

from __future__ import annotations

import collections
import csv
import io
import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime
from typing import Any

from .config import END_YEAR, START_YEAR

USER_AGENT = (
    "AI-Adoption-Index-Pipeline/1.0 "
    "(https://github.com/jphua-agent/ai-adoption-dashboard)"
)


def http_get(url: str, timeout: int = 20, retries: int = 3, delay: float = 0.25) -> bytes:
    """Fetch a URL with polite rate limiting and exponential backoff retries."""
    last_err: Exception | None = None
    for attempt in range(retries):
        if attempt > 0:
            time.sleep(delay * (2 ** attempt))
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as err:  # noqa: BLE001
            last_err = err
    raise RuntimeError(f"Failed to fetch {url} after {retries} attempts: {last_err}")


def date_to_quarter(year: int, month: int) -> str:
    q = (month - 1) // 3 + 1
    return f"{year}-Q{q}"


def annual_to_quarterly(annual_map: dict[int, float]) -> dict[str, float]:
    """Convert annual observations to a smooth quarterly series via linear interpolation.

    Each annual value is anchored at Q4 (year-end) or Q2 (mid-year) — we anchor at Q4
    of each observed year (or latest available quarter for the current year) and
    linearly interpolate between consecutive observed annual points without extrapolating
    beyond the observed span.
    """
    if not annual_map:
        return {}
    years = sorted(y for y in annual_map if START_YEAR - 1 <= y <= END_YEAR)
    if not years:
        return {}

    # Anchor each year's observation at Q2 (mid-year index = yr*4 + 1)
    # and fill Q1..Q4 cleanly within [min_yr, max_yr].
    anchors: list[tuple[int, float]] = []
    for y in years:
        # Mid-year point for year y (between Q2 and Q3 -> y*4 + 1.5, approximated at y*4 + 2)
        anchors.append((y * 4 + 2, annual_map[y]))

    out: dict[str, float] = {}
    min_y = max(START_YEAR, years[0])
    max_y = min(END_YEAR, years[-1])

    for y in range(min_y, max_y + 1):
        for q in range(1, 5):
            idx = y * 4 + (q - 1)
            # Find surrounding anchors
            if idx <= anchors[0][0]:
                val = anchors[0][1]
            elif idx >= anchors[-1][0]:
                # Only assign up to Q4 of the last observed year (no forward extrapolation)
                val = anchors[-1][1]
            else:
                val = anchors[0][1]
                for (i0, v0), (i1, v1) in zip(anchors, anchors[1:]):
                    if i0 <= idx <= i1:
                        t = (idx - i0) / (i1 - i0)
                        val = v0 + t * (v1 - v0)
                        break
            out[f"{y}-Q{q}"] = val

    return out


class DataFetcher:
    """Stateful fetcher that caches shared upstream downloads during a pipeline run."""

    def __init__(self) -> None:
        self._epoch_rows: list[dict[str, str]] | None = None
        self._openalex_cache: dict[str, dict[int, int]] = {}
        self._kev_cache: dict[str, Any] | None = None
        self._last_fred_ts: float = 0.0

    def fetch_variable(self, var: dict[str, Any]) -> tuple[dict[str, float], dict[str, Any]]:
        """Fetch raw quarterly series and audit metadata for one configured variable."""
        stype = var["source_type"]
        param = var["source_param"]
        scale = float(var.get("scale", 1.0))

        if stype == "fred":
            series, meta = self._fetch_fred(param, scale)
        elif stype == "epoch_models":
            series, meta = self._fetch_epoch_models(param)
        elif stype == "owid_csv":
            series, meta = self._fetch_owid_csv(param)
        elif stype == "openalex_ai_share":
            series, meta = self._fetch_openalex_share(param)
        elif stype == "openalex_ai_vol":
            series, meta = self._fetch_openalex_vol(param)
        elif stype == "clinical_trials":
            series, meta = self._fetch_clinical_trials()
        elif stype == "worldbank":
            series, meta = self._fetch_worldbank(param)
        elif stype == "wikimedia":
            series, meta = self._fetch_wikimedia(param)
        elif stype == "federal_register":
            series, meta = self._fetch_federal_register(param)
        elif stype == "cisa_kev":
            series, meta = self._fetch_cisa_kev()
        else:
            raise ValueError(f"Unknown source_type: {stype}")

        # Keep only observations in [START_YEAR, END_YEAR]
        filtered = {
            k: round(float(v), 6)
            for k, v in sorted(series.items())
            if START_YEAR <= int(k[:4]) <= END_YEAR and math.isfinite(v)
        }
        return filtered, meta

    def _fetch_fred(self, series_id: str, scale: float = 1.0) -> tuple[dict[str, float], dict[str, Any]]:
        # Polite sequential spacing for FRED CSV endpoint
        elapsed = time.time() - self._last_fred_ts
        if elapsed < 0.35:
            time.sleep(0.35 - elapsed)
        url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"
        raw = http_get(url, timeout=25, retries=4, delay=0.8).decode("utf-8-sig")
        self._last_fred_ts = time.time()

        buckets: dict[str, list[float]] = collections.defaultdict(list)
        raw_count = 0
        for row in csv.reader(io.StringIO(raw)):
            if len(row) < 2 or row[0].startswith("observation") or row[0].startswith("DATE"):
                continue
            dt_str, val_str = row[0].strip(), row[1].strip()
            if not val_str or val_str == ".":
                continue
            try:
                yr = int(dt_str[:4])
                mo = int(dt_str[5:7])
                val = float(val_str) * scale
            except ValueError:
                continue
            if START_YEAR <= yr <= END_YEAR:
                buckets[date_to_quarter(yr, mo)].append(val)
                raw_count += 1

        quarterly = {q: sum(vals) / len(vals) for q, vals in sorted(buckets.items())}
        return quarterly, {"endpoint": url, "raw_points": raw_count}

    def _get_epoch_rows(self) -> list[dict[str, str]]:
        if self._epoch_rows is None:
            url = "https://epoch.ai/data/notable_ai_models.csv"
            raw = http_get(url, timeout=25).decode("utf-8-sig")
            self._epoch_rows = list(csv.DictReader(io.StringIO(raw)))
        return self._epoch_rows

    def _fetch_epoch_models(self, metric: str) -> tuple[dict[str, float], dict[str, Any]]:
        url = "https://epoch.ai/data/notable_ai_models.csv"
        rows = self._get_epoch_rows()

        q_counts: dict[str, int] = collections.defaultdict(int)
        q_flops: dict[str, list[float]] = collections.defaultdict(list)

        for r in rows:
            dt_str = (r.get("Publication date") or "").strip()
            if len(dt_str) < 7 or not dt_str[:4].isdigit():
                continue
            yr = int(dt_str[:4])
            if not (START_YEAR <= yr <= END_YEAR):
                continue
            mo = int(dt_str[5:7]) if dt_str[5:7].isdigit() else 6
            q = date_to_quarter(yr, mo)
            q_counts[q] += 1
            flop_str = (r.get("Training compute (FLOP)") or "").strip()
            if flop_str:
                try:
                    fv = float(flop_str)
                    if fv > 0:
                        q_flops[q].append(fv)
                except ValueError:
                    pass

        if metric == "model_count":
            # Use a 4-quarter trailing average to smooth release-batch noise
            all_q = sorted(q_counts.keys())
            out = {}
            for i, q in enumerate(all_q):
                window = [q_counts[all_q[j]] for j in range(max(0, i - 3), i + 1)]
                out[q] = sum(window) / len(window)
            return out, {"endpoint": url, "raw_points": sum(q_counts.values())}

        if metric == "max_flop":
            # Cumulative frontier (rolling 4-quarter peak FLOP) expressed as log10(FLOP)
            # Note: stored as log10(FLOP) directly since unit is "log10 FLOP"
            all_q = [
                f"{y}-Q{q}"
                for y in range(START_YEAR, END_YEAR + 1)
                for q in range(1, 5)
            ]
            # Stop at latest quarter with any observed model
            latest_obs = max(q_flops.keys()) if q_flops else f"{END_YEAR}-Q4"
            out = {}
            running_frontier = 0.0
            for q in all_q:
                if q > latest_obs:
                    break
                if q in q_flops:
                    running_frontier = max(running_frontier, max(q_flops[q]))
                if running_frontier > 0:
                    out[q] = math.log10(running_frontier)
            return out, {"endpoint": url, "raw_points": sum(len(v) for v in q_flops.values())}

        raise ValueError(f"Unknown Epoch metric: {metric}")

    def _fetch_owid_csv(self, param: dict[str, Any]) -> tuple[dict[str, float], dict[str, Any]]:
        slug = param["slug"]
        entity = param["entity"]
        scale = float(param.get("scale", 1.0))
        url = f"https://ourworldindata.org/grapher/{slug}.csv"
        raw = http_get(url, timeout=20).decode("utf-8-sig")
        annual: dict[int, float] = {}
        for row in csv.reader(io.StringIO(raw)):
            if len(row) < 4 or row[0] == "Entity":
                continue
            if row[0].strip() != entity:
                continue
            try:
                yr = int(row[2])
                val = float(row[3]) * scale
            except ValueError:
                continue
            if START_YEAR - 1 <= yr <= END_YEAR:
                annual[yr] = val
        quarterly = annual_to_quarterly(annual)
        return quarterly, {"endpoint": url, "raw_points": len(annual)}

    def _get_openalex_counts(self, filter_expr: str) -> dict[int, int]:
        if filter_expr not in self._openalex_cache:
            url = (
                f"https://api.openalex.org/works?"
                f"filter={urllib.parse.quote(filter_expr, safe=':,.-')}&group_by=publication_year"
            )
            data = json.loads(http_get(url, timeout=20))
            counts = {}
            for item in data.get("group_by", []):
                try:
                    counts[int(item["key"])] = int(item["count"])
                except (ValueError, KeyError):
                    pass
            self._openalex_cache[filter_expr] = counts
        return self._openalex_cache[filter_expr]

    def _fetch_openalex_share(self, concept_id: str) -> tuple[dict[str, float], dict[str, Any]]:
        ai = self._get_openalex_counts(
            f"concepts.id:{concept_id},publication_year:{START_YEAR}-{END_YEAR}"
        )
        total = self._get_openalex_counts(f"publication_year:{START_YEAR}-{END_YEAR}")
        annual = {}
        for y in range(START_YEAR, END_YEAR + 1):
            if y in ai and y in total and total[y] > 0:
                annual[y] = (ai[y] / total[y]) * 100.0
        quarterly = annual_to_quarterly(annual)
        return quarterly, {
            "endpoint": f"https://api.openalex.org/works?filter=concepts.id:{concept_id}",
            "raw_points": len(annual),
        }

    def _fetch_openalex_vol(self, concept_id: str) -> tuple[dict[str, float], dict[str, Any]]:
        ai = self._get_openalex_counts(
            f"concepts.id:{concept_id},publication_year:{START_YEAR}-{END_YEAR}"
        )
        # Convert to thousands
        annual = {y: ai[y] / 1000.0 for y in range(START_YEAR, END_YEAR + 1) if y in ai}
        quarterly = annual_to_quarterly(annual)
        return quarterly, {
            "endpoint": f"https://api.openalex.org/works?filter=concepts.id:{concept_id}",
            "raw_points": len(annual),
        }

    def _fetch_clinical_trials(self) -> tuple[dict[str, float], dict[str, Any]]:
        annual: dict[int, float] = {}
        today = date.today()
        for yr in range(START_YEAR, END_YEAR + 1):
            url = (
                "https://clinicaltrials.gov/api/v2/studies?"
                "query.term=%22artificial+intelligence%22+OR+%22machine+learning%22"
                f"&filter.advanced=AREA%5BStartDate%5DRANGE%5B{yr}-01-01,{yr}-12-31%5D"
                "&countTotal=true&pageSize=1"
            )
            data = json.loads(http_get(url, timeout=20))
            cnt = data.get("totalCount")
            if cnt is not None:
                val = float(cnt)
                # Annualize current year if incomplete
                if yr == today.year:
                    day_of_yr = today.timetuple().tm_yday
                    if day_of_yr > 30:
                        val = val * (365.0 / day_of_yr)
                annual[yr] = val
            time.sleep(0.1)
        quarterly = annual_to_quarterly(annual)
        return quarterly, {
            "endpoint": "https://clinicaltrials.gov/api/v2/studies",
            "raw_points": len(annual),
        }

    def _fetch_worldbank(self, param: dict[str, str]) -> tuple[dict[str, float], dict[str, Any]]:
        country = param["country"]
        indicator = param["indicator"]
        url = (
            f"https://api.worldbank.org/v2/country/{country}/indicator/{indicator}"
            f"?date={START_YEAR - 1}:{END_YEAR}&format=json&per_page=100"
        )
        payload = json.loads(http_get(url, timeout=20))
        annual: dict[int, float] = {}
        if isinstance(payload, list) and len(payload) > 1 and isinstance(payload[1], list):
            for rec in payload[1]:
                if rec.get("value") is not None:
                    try:
                        annual[int(rec["date"])] = float(rec["value"])
                    except ValueError:
                        pass
        quarterly = annual_to_quarterly(annual)
        return quarterly, {"endpoint": url, "raw_points": len(annual)}

    def _fetch_wikimedia(self, project: str) -> tuple[dict[str, float], dict[str, Any]]:
        url = (
            f"https://wikimedia.org/api/rest_v1/metrics/pageviews/aggregate/"
            f"{project}/all-access/user/monthly/{START_YEAR}010100/{END_YEAR}120100"
        )
        data = json.loads(http_get(url, timeout=20))
        buckets: dict[str, list[float]] = collections.defaultdict(list)
        raw_count = 0
        for item in data.get("items", []):
            ts = str(item.get("timestamp", ""))
            views = item.get("views")
            if len(ts) >= 6 and views is not None:
                yr = int(ts[:4])
                mo = int(ts[4:6])
                # Convert to billions of monthly views
                buckets[date_to_quarter(yr, mo)].append(float(views) / 1e9)
                raw_count += 1
        quarterly = {q: sum(vals) / len(vals) for q, vals in sorted(buckets.items())}
        return quarterly, {"endpoint": url, "raw_points": raw_count}

    def _fetch_federal_register(self, term: str) -> tuple[dict[str, float], dict[str, Any]]:
        # Query quarterly counts cleanly via Federal Register API
        today = date.today()
        current_q = date_to_quarter(today.year, today.month)
        out: dict[str, float] = {}
        encoded_term = urllib.parse.quote(term)

        q_ranges = [
            (1, "01-01", "03-31"),
            (2, "04-01", "06-30"),
            (3, "07-01", "09-30"),
            (4, "10-01", "12-31"),
        ]
        # Fetch annually then quarterly? Quarterly is 44 tiny JSON requests (~5s total)
        # Or fetch all docs matching term with publication_date field! Even faster: 1-2 requests!
        # Let's fetch using fields[]=publication_date&per_page=1000 (usually ~1500 total docs = 2 calls!)
        q_counts: dict[str, int] = collections.defaultdict(int)
        page = 1
        total_pages = 1
        while page <= total_pages and page <= 10:
            url = (
                "https://www.federalregister.gov/api/v1/documents.json"
                f"?conditions[term]={encoded_term}"
                f"&conditions[publication_date][gte]={START_YEAR}-01-01"
                f"&conditions[publication_date][lte]={END_YEAR}-12-31"
                f"&fields[]=publication_date&per_page=1000&page={page}"
            )
            data = json.loads(http_get(url, timeout=20))
            total_pages = int(data.get("total_pages", 1))
            for doc in data.get("results", []):
                dt = doc.get("publication_date", "")
                if len(dt) >= 7:
                    yr = int(dt[:4])
                    mo = int(dt[5:7])
                    q_counts[date_to_quarter(yr, mo)] += 1
            page += 1
            time.sleep(0.1)

        q_start_months = {1: 1, 2: 4, 3: 7, 4: 10}
        for y in range(START_YEAR, END_YEAR + 1):
            for q_num, _, _ in q_ranges:
                q_key = f"{y}-Q{q_num}"
                if q_key > current_q:
                    continue
                val = float(q_counts.get(q_key, 0))
                if q_key == current_q:
                    q_start = date(y, q_start_months[q_num], 1)
                    elapsed_days = max(1, (today - q_start).days + 1)
                    if 15 <= elapsed_days < 91:
                        val = val * (91.25 / elapsed_days)
                out[q_key] = val

        return out, {
            "endpoint": "https://www.federalregister.gov/api/v1/documents.json",
            "raw_points": sum(q_counts.values()),
        }

    def _fetch_cisa_kev(self) -> tuple[dict[str, float], dict[str, Any]]:
        url = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json"
        if self._kev_cache is None:
            self._kev_cache = json.loads(http_get(url, timeout=20))
        annual: dict[int, float] = collections.defaultdict(float)
        today = date.today()
        total_matched = 0
        for v in self._kev_cache.get("vulnerabilities", []):
            cve = str(v.get("cveID", ""))
            parts = cve.split("-")
            if len(parts) >= 2 and parts[1].isdigit():
                yr = int(parts[1])
                if START_YEAR <= yr <= END_YEAR:
                    annual[yr] += 1.0
                    total_matched += 1
        # Annualize current year slightly if near year-end (Dec 8 = 342/365)
        if today.year in annual:
            day_of_yr = today.timetuple().tm_yday
            if day_of_yr > 30:
                annual[today.year] = annual[today.year] * (365.0 / day_of_yr)
        quarterly = annual_to_quarterly(dict(annual))
        return quarterly, {"endpoint": url, "raw_points": total_matched}
