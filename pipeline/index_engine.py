"""Normalization, weighting, correlation, and composite AI Adoption Index engine."""

from __future__ import annotations

import math
from typing import Any

from .config import DOMAINS, END_YEAR, MILESTONES, START_YEAR, VARIABLES, WEIGHT_PRESETS


def build_quarter_grid(end_quarter: str | None = None) -> list[str]:
    grid = [
        f"{y}-Q{q}"
        for y in range(START_YEAR, END_YEAR + 1)
        for q in range(1, 5)
    ]
    if end_quarter and end_quarter in grid:
        return grid[: grid.index(end_quarter) + 1]
    return grid


def pearson_r(xs: list[float | None], ys: list[float | None]) -> float | None:
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    if len(pairs) < 6:
        return None
    n = len(pairs)
    mx = sum(p[0] for p in pairs) / n
    my = sum(p[1] for p in pairs) / n
    num = sum((p[0] - mx) * (p[1] - my) for p in pairs)
    den_x = math.sqrt(sum((p[0] - mx) ** 2 for p in pairs))
    den_y = math.sqrt(sum((p[1] - my) ** 2 for p in pairs))
    if den_x == 0 or den_y == 0:
        return None
    return round(num / (den_x * den_y), 3)


def compute_index(
    raw_series: dict[str, dict[str, float]],
    audit_meta: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Normalize all variables, compute domain sub-indices and the composite AI Adoption Index."""
    full_grid = build_quarter_grid()

    # Determine latest quarter with broad cross-domain coverage (>= 12 live indicators)
    counts_by_q = {
        q: sum(1 for v in VARIABLES if q in raw_series.get(v["id"], {}))
        for q in full_grid
    }
    valid_qs = [q for q in full_grid if counts_by_q[q] >= 12]
    end_q = valid_qs[-1] if valid_qs else full_grid[-1]
    quarters = build_quarter_grid(end_q)

    # 1. Process and normalize each variable on the common quarterly grid
    processed_vars: list[dict[str, Any]] = []
    var_norm_map: dict[str, list[float | None]] = {}

    for var in VARIABLES:
        vid = var["id"]
        series = raw_series.get(vid, {})
        raw_vals: list[float | None] = [series.get(q) for q in quarters]

        # Apply transform for normalization (note: ai_training_compute is already log10 FLOP)
        transformed: list[float | None] = []
        for val in raw_vals:
            if val is None:
                transformed.append(None)
            elif var["transform"] == "log10" and var["unit"] != "log10 FLOP":
                transformed.append(math.log10(val) if val > 0 else None)
            else:
                transformed.append(val)

        valid_t = [v for v in transformed if v is not None]
        norm_vals: list[float | None] = [None] * len(quarters)
        indexed_vals: list[float | None] = [None] * len(quarters)

        if len(valid_t) >= 2:
            sorted_t = sorted(valid_t)
            def pct_bound(arr: list[float], p: float) -> float:
                k = (len(arr) - 1) * p
                lo = int(math.floor(k))
                hi = int(math.ceil(k))
                return arr[lo] + (arr[hi] - arr[lo]) * (k - lo)
            vmin = pct_bound(sorted_t, 0.03) if len(sorted_t) >= 20 else sorted_t[0]
            vmax = pct_bound(sorted_t, 0.97) if len(sorted_t) >= 20 else sorted_t[-1]
            span = vmax - vmin
            for i, tv in enumerate(transformed):
                if tv is None:
                    continue
                if span == 0:
                    score = 50.0
                elif var["direction"] == 1:
                    score = 100.0 * (tv - vmin) / span
                else:
                    score = 100.0 * (vmax - tv) / span
                norm_vals[i] = round(max(0.0, min(100.0, score)), 2)

        # Compute base=100 index from first non-null raw observation
        first_valid = next((v for v in raw_vals if v is not None and v != 0), None)
        if first_valid is not None:
            for i, rv in enumerate(raw_vals):
                if rv is not None:
                    indexed_vals[i] = round((rv / first_valid) * 100.0, 2)

        # Latest value, YoY delta, 10Y delta
        obs_indices = [i for i, v in enumerate(raw_vals) if v is not None]
        latest_idx = obs_indices[-1] if obs_indices else None
        first_idx = obs_indices[0] if obs_indices else None

        latest_raw = raw_vals[latest_idx] if latest_idx is not None else None
        latest_norm = norm_vals[latest_idx] if latest_idx is not None else None
        latest_q = quarters[latest_idx] if latest_idx is not None else None
        first_q = quarters[first_idx] if first_idx is not None else None

        yoy_pct = None
        if latest_idx is not None and latest_idx >= 4 and raw_vals[latest_idx - 4] not in (None, 0):
            prev = raw_vals[latest_idx - 4]
            yoy_pct = round(((latest_raw - prev) / abs(prev)) * 100.0, 2)

        ten_yr_pct = None
        if latest_idx is not None and first_idx is not None and raw_vals[first_idx] not in (None, 0):
            base = raw_vals[first_idx]
            ten_yr_pct = round(((latest_raw - base) / abs(base)) * 100.0, 2)

        var_norm_map[vid] = norm_vals

        processed_vars.append(
            {
                "id": vid,
                "name": var["name"],
                "domain": var["domain"],
                "source_name": var["source_name"],
                "source_url": var["source_url"],
                "unit": var["unit"],
                "format": var["format"],
                "cadence": var["cadence"],
                "direction": var["direction"],
                "transform": var["transform"],
                "weight": var["weight"],
                "polarity_note": var["polarity_note"],
                "description": var["description"],
                "raw": [round(v, 4) if v is not None else None for v in raw_vals],
                "normalized": norm_vals,
                "indexed": indexed_vals,
                "latest_raw": round(latest_raw, 4) if latest_raw is not None else None,
                "latest_normalized": latest_norm,
                "latest_quarter": latest_q,
                "first_quarter": first_q,
                "yoy_pct": yoy_pct,
                "span_pct": ten_yr_pct,
                "coverage_pct": round((len(obs_indices) / len(quarters)) * 100.0, 1),
                "audit": audit_meta.get(vid, {}),
            }
        )

    # 2. Compute Domain Sub-Indices
    # Note: for annual indicators that end slightly earlier (e.g. 2025-Q4 when grid reaches 2026-Q3),
    # we carry forward the last observed normalized score up to 4 quarters when computing the domain
    # sub-index so the composite doesn't artificially jump when an annual series hasn't reported yet.
    carried_norm: dict[str, list[float | None]] = {}
    for vid, vals in var_norm_map.items():
        arr = list(vals)
        last_idx = max((i for i, v in enumerate(arr) if v is not None), default=None)
        if last_idx is not None:
            for j in range(last_idx + 1, min(len(arr), last_idx + 5)):
                arr[j] = arr[last_idx]
        carried_norm[vid] = arr

    domain_results: list[dict[str, Any]] = []
    domain_series_map: dict[str, list[float | None]] = {}

    for dom in DOMAINS:
        did = dom["id"]
        d_vars = [v for v in processed_vars if v["domain"] == did]
        scores: list[float | None] = []
        coverages: list[float] = []

        for t in range(len(quarters)):
            w_sum = 0.0
            v_sum = 0.0
            for v in d_vars:
                nv = carried_norm[v["id"]][t]
                if nv is not None:
                    w_sum += v["weight"]
                    v_sum += nv * v["weight"]
            if w_sum > 0:
                scores.append(round(v_sum / w_sum, 2))
                coverages.append(round(w_sum * 100.0, 1))
            else:
                scores.append(None)
                coverages.append(0.0)

        domain_series_map[did] = scores
        valid_s = [s for s in scores if s is not None]
        latest_s = valid_s[-1] if valid_s else None
        first_s = valid_s[0] if valid_s else None
        yoy_pts = (
            round(scores[-1] - scores[-5], 2)
            if len(scores) >= 5 and scores[-1] is not None and scores[-5] is not None
            else None
        )
        ten_yr_pts = (
            round(latest_s - first_s, 2)
            if latest_s is not None and first_s is not None
            else None
        )

        domain_results.append(
            {
                **dom,
                "variable_ids": [v["id"] for v in d_vars],
                "variable_count": len(d_vars),
                "scores": scores,
                "coverage": coverages,
                "latest_score": latest_s,
                "first_score": first_s,
                "yoy_pts": yoy_pts,
                "span_pts": ten_yr_pts,
            }
        )

    # 3. Compute Composite AI Adoption Index & Real-World Impact Sub-Composite
    def combine_domains(weights_map: dict[str, float]) -> list[float | None]:
        out: list[float | None] = []
        for t in range(len(quarters)):
            w_sum = 0.0
            v_sum = 0.0
            for did, w in weights_map.items():
                if w <= 0:
                    continue
                s = domain_series_map.get(did, [None] * len(quarters))[t]
                if s is not None:
                    w_sum += w
                    v_sum += s * w
            out.append(round(v_sum / w_sum, 2) if w_sum > 0 else None)
        return out

    default_weights = {d["id"]: d["weight"] for d in DOMAINS}
    impact_weights = {d["id"]: d["weight"] for d in DOMAINS if d["role"] == "impact"}

    composite_scores = combine_domains(default_weights)
    impact_scores = combine_domains(impact_weights)
    core_scores = domain_series_map["core_ai"]

    # 4. Compute 10-year Pearson correlations against Core AI Adoption Driver
    for dom in domain_results:
        dom["corr_with_core"] = (
            1.0
            if dom["id"] == "core_ai"
            else pearson_r(core_scores, dom["scores"])
        )

    for v in processed_vars:
        v["corr_with_core"] = pearson_r(core_scores, v["normalized"])
        v["corr_with_composite"] = pearson_r(composite_scores, v["normalized"])

    latest_comp = composite_scores[-1]
    yoy_comp = (
        round(composite_scores[-1] - composite_scores[-5], 2)
        if len(composite_scores) >= 5
        and composite_scores[-1] is not None
        and composite_scores[-5] is not None
        else None
    )
    span_comp = (
        round(composite_scores[-1] - composite_scores[0], 2)
        if composite_scores[-1] is not None and composite_scores[0] is not None
        else None
    )

    # Acceleration: compare average annual gain in 2023-2026 vs 2016-2022
    idx_2022q4 = quarters.index("2022-Q4") if "2022-Q4" in quarters else len(quarters) // 2
    pre_rate = (
        round((composite_scores[idx_2022q4] - composite_scores[0]) / (idx_2022q4 / 4.0), 2)
        if idx_2022q4 > 0
        else None
    )
    post_years = (len(quarters) - 1 - idx_2022q4) / 4.0
    post_rate = (
        round((composite_scores[-1] - composite_scores[idx_2022q4]) / post_years, 2)
        if post_years > 0
        else None
    )

    return {
        "quarters": quarters,
        "milestones": [m for m in MILESTONES if m["quarter"] in quarters],
        "composite": {
            "scores": composite_scores,
            "core_driver_scores": core_scores,
            "world_impact_scores": impact_scores,
            "latest_score": latest_comp,
            "latest_quarter": quarters[-1],
            "start_quarter": quarters[0],
            "yoy_pts": yoy_comp,
            "span_pts": span_comp,
            "pre_chatgpt_pts_per_yr": pre_rate,
            "post_chatgpt_pts_per_yr": post_rate,
            "core_impact_correlation": pearson_r(core_scores, impact_scores),
        },
        "domains": domain_results,
        "variables": processed_vars,
        "presets": WEIGHT_PRESETS,
    }
