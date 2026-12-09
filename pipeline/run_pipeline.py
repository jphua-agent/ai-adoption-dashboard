#!/usr/bin/env python3
"""End-to-end ETL runner for the Global AI Adoption Index Dashboard.

Fetches 10 years (2016-2026) of live public datasets, computes the weighted
AI Adoption Index and 9 domain sub-indices, and writes static JSON & CSV
artifacts into docs/data/ for GitHub Pages deployment.
"""

from __future__ import annotations

import csv
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Support running as `python3 pipeline/run_pipeline.py` or `python3 -m pipeline.run_pipeline`
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pipeline.config import DOMAINS, END_YEAR, START_YEAR, VARIABLES
from pipeline.fetchers import DataFetcher
from pipeline.forecast_engine import build_12m_forecasts
from pipeline.index_engine import compute_index


def export_csvs(result: dict[str, Any], out_dir: Path) -> None:
    quarters = result["quarters"]

    # 1. Composite & Domain Sub-Indices CSV
    index_csv = out_dir / "ai_adoption_index.csv"
    dom_ids = [d["id"] for d in result["domains"]]
    with index_csv.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(
            ["quarter", "ai_adoption_index", "core_ai_driver", "world_impact_composite"]
            + [f"domain_{did}" for did in dom_ids]
        )
        for i, q in enumerate(quarters):
            row = [
                q,
                result["composite"]["scores"][i],
                result["composite"]["core_driver_scores"][i],
                result["composite"]["world_impact_scores"][i],
            ]
            for d in result["domains"]:
                row.append(d["scores"][i])
            writer.writerow(row)

    # 2. All Raw Variables CSV
    raw_csv = out_dir / "variables_raw.csv"
    with raw_csv.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["quarter"] + [v["id"] for v in result["variables"]])
        for i, q in enumerate(quarters):
            row = [q] + [v["raw"][i] for v in result["variables"]]
            writer.writerow(row)

    # 3. 12-Month Forecast CSV
    fc = result.get("forecast")
    if fc:
        fc_csv = out_dir / "ai_adoption_forecast_12m.csv"
        with fc_csv.open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(
                [
                    "quarter",
                    "base_forecast",
                    "low_80",
                    "high_80",
                    "low_95",
                    "high_95",
                    "accelerated_scenario",
                    "bottleneck_scenario",
                ]
                + [f"domain_{did}_base" for did in dom_ids]
            )
            cf = fc["composite"]
            for h, fq in enumerate(fc["quarters"]):
                row = [
                    fq,
                    cf["base"][h],
                    cf["low80"][h],
                    cf["high80"][h],
                    cf["low95"][h],
                    cf["high95"][h],
                    cf["accelerated"][h],
                    cf["bottleneck"][h],
                ]
                for did in dom_ids:
                    row.append(fc["domains"][did]["base"][h])
                writer.writerow(row)


def main() -> int:
    started_at = datetime.now(timezone.utc)
    fetcher = DataFetcher()

    raw_series: dict[str, dict[str, float]] = {}
    audit_meta: dict[str, dict[str, Any]] = {}
    successes = 0
    failures = 0

    print(f"=== Global AI Adoption Index Pipeline ({START_YEAR}-{END_YEAR}) ===")
    print(f"Fetching {len(VARIABLES)} variables across {len(DOMAINS)} domains...\n")

    for var in VARIABLES:
        vid = var["id"]
        try:
            series, meta = fetcher.fetch_variable(var)
            raw_series[vid] = series
            qs = sorted(series.keys())
            audit_meta[vid] = {
                "status": "ok",
                "endpoint": meta.get("endpoint", ""),
                "raw_points": meta.get("raw_points", len(series)),
                "quarterly_points": len(series),
                "start": qs[0] if qs else None,
                "end": qs[-1] if qs else None,
            }
            successes += 1
            print(
                f"  [OK]   {vid:26s} | {len(series):2d} qtrs "
                f"({qs[0] if qs else 'none'} .. {qs[-1] if qs else 'none'}) | {var['source_name']}"
            )
        except Exception as err:  # noqa: BLE001
            failures += 1
            raw_series[vid] = {}
            audit_meta[vid] = {"status": "error", "error": str(err)}
            print(f"  [FAIL] {vid:26s} | {err}")

    if successes == 0:
        print("\nERROR: Zero variables fetched successfully. Aborting.")
        return 1

    print("\nComputing normalized series, domain sub-indices, correlations, and composite index...")
    result = compute_index(raw_series, audit_meta)

    print("Generating 12-month (4-quarter) damped-trend forecasts & backtest intervals...")
    result["forecast"] = build_12m_forecasts(result)

    finished_at = datetime.now(timezone.utc)
    result["metadata"] = {
        "generated_at_utc": finished_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "duration_seconds": round((finished_at - started_at).total_seconds(), 2),
        "window": f"{START_YEAR}-{END_YEAR}",
        "forecast_horizon": f"{result['forecast']['quarters'][0]}..{result['forecast']['quarters'][-1]}",
        "variables_total": len(VARIABLES),
        "variables_succeeded": successes,
        "variables_failed": failures,
        "domains_total": len(DOMAINS),
        "unique_sources": len({v["source_name"].split(" (")[0] for v in VARIABLES}),
    }

    out_dir = ROOT / "docs" / "data"
    out_dir.mkdir(parents=True, exist_ok=True)

    json_path = out_dir / "dashboard_data.json"
    with json_path.open("w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)

    export_csvs(result, out_dir)

    report_path = ROOT / "pipeline" / "pipeline_report.json"
    with report_path.open("w", encoding="utf-8") as f:
        json.dump(
            {
                "metadata": result["metadata"],
                "composite_summary": {
                    k: v
                    for k, v in result["composite"].items()
                    if not isinstance(v, list)
                },
                "forecast_summary": {
                    "quarters": result["forecast"]["quarters"],
                    "method": result["forecast"]["method"],
                    "base": result["forecast"]["composite"]["base"],
                    "low80": result["forecast"]["composite"]["low80"],
                    "high80": result["forecast"]["composite"]["high80"],
                    "projected_12m": result["forecast"]["composite"]["projected_12m"],
                    "backtest": result["forecast"]["composite"]["backtest"],
                },
                "variables_audit": audit_meta,
            },
            f,
            indent=2,
        )

    c = result["composite"]
    fc = result["forecast"]["composite"]
    print("\n=== Pipeline Summary ===")
    print(f"  Fetched:           {successes}/{len(VARIABLES)} variables ({failures} failed)")
    print(f"  Quarterly window:  {c['start_quarter']} -> {c['latest_quarter']} ({len(result['quarters'])} quarters)")
    print(f"  Latest Index:      {c['latest_score']} / 100  (YoY: {c['yoy_pts']:+} pts, 10Y: {c['span_pts']:+} pts)")
    print(
        f"  12M Forecast:      {fc['projected_12m']} / 100 by {result['forecast']['quarters'][-1]} "
        f"(80% CI: {fc['low80'][-1]}–{fc['high80'][-1]}, RMSE: {fc['backtest']['rmse']})"
    )
    print(f"  Pre-ChatGPT pace:  {c['pre_chatgpt_pts_per_yr']} pts/yr | Post-ChatGPT pace: {c['post_chatgpt_pts_per_yr']} pts/yr")
    print(f"  Core-Impact Corr:  r = {c['core_impact_correlation']}")
    print(f"  Outputs written:   {json_path}, ai_adoption_index.csv, variables_raw.csv, ai_adoption_forecast_12m.csv")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
