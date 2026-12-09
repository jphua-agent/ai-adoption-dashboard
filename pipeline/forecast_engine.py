"""12-Month (4-Quarter) Statistical Forecasting Engine.

Implements Holt's Damped Linear Trend Exponential Smoothing with rolling
out-of-sample cross-validation to select smoothing parameters (alpha, beta, phi)
and estimate empirical horizon-specific prediction intervals (80% and 95%).

Zero external dependencies (Python standard library only).
"""

from __future__ import annotations

import math
from typing import Any

HORIZON_QUARTERS = 4  # 12 months = 4 quarters

# Z-scores for two-sided prediction intervals
Z_80 = 1.2816
Z_95 = 1.9600


def next_quarters(last_quarter: str, n: int = HORIZON_QUARTERS) -> list[str]:
    """Return the next n quarter labels after last_quarter (e.g. '2026-Q4' -> '2027-Q1'..)."""
    year_s, q_s = last_quarter.split("-Q")
    year = int(year_s)
    q = int(q_s)
    out = []
    for _ in range(n):
        q += 1
        if q > 4:
            q = 1
            year += 1
        out.append(f"{year}-Q{q}")
    return out


def _damped_holt_fit(
    y: list[float], alpha: float, beta: float, phi: float
) -> tuple[float, float, list[float]]:
    """Run Holt's damped linear trend recursion on clean series y.

    Returns (final_level, final_trend, one_step_residuals).
    """
    n = len(y)
    # Initialize level & trend robustly from first up to 4 observations
    level = y[0]
    if n >= 4:
        trend = (y[3] - y[0]) / 3.0
    elif n >= 2:
        trend = y[1] - y[0]
    else:
        trend = 0.0

    residuals: list[float] = []
    for t in range(1, n):
        pred = level + phi * trend
        residuals.append(y[t] - pred)
        prev_level = level
        level = alpha * y[t] + (1.0 - alpha) * pred
        trend = beta * (level - prev_level) + (1.0 - beta) * phi * trend

    return level, trend, residuals


def _damped_holt_predict(
    level: float, trend: float, phi: float, steps: int = HORIZON_QUARTERS
) -> list[float]:
    """Generate h-step-ahead point forecasts using damped cumulative trend."""
    preds: list[float] = []
    phi_sum = 0.0
    for h in range(1, steps + 1):
        phi_sum += phi ** h
        preds.append(level + phi_sum * trend)
    return preds


def _evaluate_cv_rmse(
    y: list[float], alpha: float, beta: float, phi: float
) -> tuple[float, list[list[float]]]:
    """Evaluate expanding-window multi-step (1..4Q) backtest errors.

    Focuses evaluation on the second half of the series (especially post-2020)
    so smoothing adapts to the current AI-era regime rather than 2016 noise.
    """
    n = len(y)
    min_train = max(8, n // 2)
    horizon_errors: list[list[float]] = [[] for _ in range(HORIZON_QUARTERS)]

    for split in range(min_train, n):
        train = y[:split]
        lvl, trd, _ = _damped_holt_fit(train, alpha, beta, phi)
        max_h = min(HORIZON_QUARTERS, n - split)
        preds = _damped_holt_predict(lvl, trd, phi, steps=max_h)
        for h in range(max_h):
            err = y[split + h] - preds[h]
            horizon_errors[h].append(err)

    # Weighted RMSE across horizons (heavier weight on 1-2Q, balanced with 3-4Q)
    sq_sum = 0.0
    w_sum = 0.0
    h_weights = [1.0, 0.85, 0.7, 0.6]
    for h, errs in enumerate(horizon_errors):
        if not errs:
            continue
        mse_h = sum(e * e for e in errs) / len(errs)
        sq_sum += h_weights[h] * mse_h
        w_sum += h_weights[h]

    rmse = math.sqrt(sq_sum / w_sum) if w_sum > 0 else float("inf")
    return rmse, horizon_errors


def forecast_series(
    values: list[float | None],
    steps: int = HORIZON_QUARTERS,
    clamp_min: float | None = None,
    clamp_max: float | None = None,
    decimals: int = 2,
) -> dict[str, Any]:
    """Forecast a quarterly series 4 quarters ahead using CV-tuned Damped Holt.

    Returns base, low80, high80, low95, high95, upside/downside scenario paths,
    fitted parameters, and out-of-sample backtest diagnostics.
    """
    # Extract contiguous trailing observed values
    clean = [float(v) for v in values if v is not None and math.isfinite(v)]
    if len(clean) < 6:
        last_v = clean[-1] if clean else 0.0
        flat = [round(last_v, decimals)] * steps
        return {
            "base": flat,
            "low80": flat,
            "high80": flat,
            "low95": flat,
            "high95": flat,
            "accelerated": flat,
            "bottleneck": flat,
            "params": {"alpha": 0.5, "beta": 0.1, "phi": 0.85},
            "backtest": {"rmse": None, "mae": None, "horizon_sigma": [0.0] * steps},
        }

    # Grid search over standard damped-trend parameter space
    alphas = (0.25, 0.45, 0.65, 0.85)
    betas = (0.05, 0.15, 0.30, 0.50)
    phis = (0.80, 0.88, 0.94)

    best_rmse = float("inf")
    best_params = (0.55, 0.20, 0.88)
    best_h_errors: list[list[float]] = [[] for _ in range(steps)]

    for a in alphas:
        for b in betas:
            for p in phis:
                rmse, h_errs = _evaluate_cv_rmse(clean, a, b, p)
                if rmse < best_rmse:
                    best_rmse = rmse
                    best_params = (a, b, p)
                    best_h_errors = h_errs

    alpha, beta, phi = best_params
    level, trend, in_sample_res = _damped_holt_fit(clean, alpha, beta, phi)

    # Also compute recent 4-quarter slope guardrail so a single noisy last point
    # cannot produce an implausible trend inversion
    recent_slope = (clean[-1] - clean[max(0, len(clean) - 5)]) / min(4, len(clean) - 1)
    blended_trend = 0.75 * trend + 0.25 * recent_slope

    base_raw = _damped_holt_predict(level, blended_trend, phi, steps=steps)

    # Empirical horizon-specific standard errors (with sqrt(h) monotonicity floor)
    one_step_pool = best_h_errors[0] if best_h_errors[0] else in_sample_res
    base_sigma = (
        math.sqrt(sum(e * e for e in one_step_pool) / len(one_step_pool))
        if one_step_pool
        else 0.0
    )

    sigmas: list[float] = []
    for h in range(steps):
        errs = best_h_errors[h] if h < len(best_h_errors) else []
        emp = math.sqrt(sum(e * e for e in errs) / len(errs)) if len(errs) >= 4 else 0.0
        # Ensure uncertainty expands monotonically with horizon
        floor = base_sigma * math.sqrt(h + 1)
        sig = max(emp, floor)
        sigmas.append(sig)

    # Compute out-of-sample 1-step MAE for reporting
    mae_1 = (
        sum(abs(e) for e in one_step_pool) / len(one_step_pool)
        if one_step_pool
        else None
    )

    def clamp(val: float) -> float:
        if clamp_min is not None:
            val = max(clamp_min, val)
        if clamp_max is not None:
            val = min(clamp_max, val)
        return round(val, decimals)

    # Scenario paths:
    # - Accelerated Adoption: steeper momentum (+35% trend, lighter damping phi=0.97)
    # - Bottleneck / Slowdown: heavier damping (phi=0.72) & moderated trend (0.45x)
    accel_raw = _damped_holt_predict(
        level,
        blended_trend * 1.35 if blended_trend >= 0 else blended_trend * 0.65,
        min(0.97, phi + 0.05),
        steps=steps,
    )
    bottle_raw = _damped_holt_predict(
        level,
        blended_trend * 0.45 if blended_trend >= 0 else blended_trend * 1.25,
        max(0.70, phi - 0.12),
        steps=steps,
    )

    # Ensure scenario paths stay ordered cleanly relative to uncertainty bands
    base_out = [clamp(v) for v in base_raw]
    low80 = [clamp(base_raw[h] - Z_80 * sigmas[h]) for h in range(steps)]
    high80 = [clamp(base_raw[h] + Z_80 * sigmas[h]) for h in range(steps)]
    low95 = [clamp(base_raw[h] - Z_95 * sigmas[h]) for h in range(steps)]
    high95 = [clamp(base_raw[h] + Z_95 * sigmas[h]) for h in range(steps)]

    accel_out = [
        clamp(max(accel_raw[h], base_raw[h] + 0.55 * sigmas[h])) for h in range(steps)
    ]
    bottle_out = [
        clamp(min(bottle_raw[h], base_raw[h] - 0.55 * sigmas[h])) for h in range(steps)
    ]

    return {
        "base": base_out,
        "low80": low80,
        "high80": high80,
        "low95": low95,
        "high95": high95,
        "accelerated": accel_out,
        "bottleneck": bottle_out,
        "params": {"alpha": alpha, "beta": beta, "phi": phi},
        "backtest": {
            "rmse": round(best_rmse, decimals),
            "mae": round(mae_1, decimals) if mae_1 is not None else None,
            "horizon_sigma": [round(s, decimals) for s in sigmas],
        },
    }


def build_12m_forecasts(index_result: dict[str, Any]) -> dict[str, Any]:
    """Generate 12-month (4-quarter) forecasts for all domains, composite index, and variables."""
    quarters = index_result["quarters"]
    last_q = quarters[-1]
    f_quarters = next_quarters(last_q, HORIZON_QUARTERS)

    domains = index_result["domains"]
    variables = index_result["variables"]

    # 1. Forecast each of the 9 domain sub-indices (clamped to [0, 100])
    domain_forecasts: dict[str, dict[str, Any]] = {}
    for dom in domains:
        fc = forecast_series(
            dom["scores"],
            steps=HORIZON_QUARTERS,
            clamp_min=0.0,
            clamp_max=100.0,
            decimals=2,
        )
        latest = dom["latest_score"]
        proj_12m = fc["base"][-1]
        fc["latest_score"] = latest
        fc["projected_12m"] = proj_12m
        fc["expected_delta_12m"] = (
            round(proj_12m - latest, 2) if latest is not None else None
        )
        domain_forecasts[dom["id"]] = fc

    # 2. Forecast the Composite AI Adoption Index (both direct fit for calibrated
    #    error bands AND bottom-up domain-weighted aggregation for scenario consistency)
    comp_scores = index_result["composite"]["scores"]
    comp_direct = forecast_series(
        comp_scores,
        steps=HORIZON_QUARTERS,
        clamp_min=0.0,
        clamp_max=100.0,
        decimals=2,
    )

    # Bottom-up weighted aggregation across the 9 domains
    def weighted_domain_path(field: str, role_filter: str | None = None) -> list[float]:
        out = []
        for h in range(HORIZON_QUARTERS):
            w_sum = 0.0
            v_sum = 0.0
            for dom in domains:
                if role_filter and dom["role"] != role_filter:
                    continue
                w = dom["weight"]
                val = domain_forecasts[dom["id"]][field][h]
                w_sum += w
                v_sum += w * val
            out.append(round(v_sum / w_sum, 2) if w_sum > 0 else 0.0)
        return out

    bu_base = weighted_domain_path("base")
    bu_accel = weighted_domain_path("accelerated")
    bu_bottle = weighted_domain_path("bottleneck")

    # Combine bottom-up point forecast with empirically calibrated composite sigmas
    comp_sigmas = comp_direct["backtest"]["horizon_sigma"]
    comp_low80 = [round(max(0.0, bu_base[h] - Z_80 * comp_sigmas[h]), 2) for h in range(HORIZON_QUARTERS)]
    comp_high80 = [round(min(100.0, bu_base[h] + Z_80 * comp_sigmas[h]), 2) for h in range(HORIZON_QUARTERS)]
    comp_low95 = [round(max(0.0, bu_base[h] - Z_95 * comp_sigmas[h]), 2) for h in range(HORIZON_QUARTERS)]
    comp_high95 = [round(min(100.0, bu_base[h] + Z_95 * comp_sigmas[h]), 2) for h in range(HORIZON_QUARTERS)]

    latest_comp = index_result["composite"]["latest_score"]
    composite_forecast = {
        "base": bu_base,
        "low80": comp_low80,
        "high80": comp_high80,
        "low95": comp_low95,
        "high95": comp_high95,
        "accelerated": [
            round(min(100.0, max(bu_accel[h], bu_base[h] + 0.5 * comp_sigmas[h])), 2)
            for h in range(HORIZON_QUARTERS)
        ],
        "bottleneck": [
            round(max(0.0, min(bu_bottle[h], bu_base[h] - 0.5 * comp_sigmas[h])), 2)
            for h in range(HORIZON_QUARTERS)
        ],
        "core_driver_base": domain_forecasts["core_ai"]["base"],
        "world_impact_base": weighted_domain_path("base", role_filter="impact"),
        "latest_score": latest_comp,
        "projected_12m": bu_base[-1],
        "expected_delta_12m": round(bu_base[-1] - latest_comp, 2) if latest_comp is not None else None,
        "params": comp_direct["params"],
        "backtest": comp_direct["backtest"],
    }

    # 3. Forecast all 29 individual variables (normalized 0-100 + raw units)
    variable_forecasts: dict[str, dict[str, Any]] = {}
    for var in variables:
        vid = var["id"]
        norm_fc = forecast_series(
            var["normalized"],
            steps=HORIZON_QUARTERS,
            clamp_min=0.0,
            clamp_max=100.0,
            decimals=2,
        )
        # Raw units are non-negative for all 29 tracked quantities
        raw_max = 100.0 if var["format"] in ("pct1", "pct2") and var["unit"].startswith("%") else None
        raw_fc = forecast_series(
            var["raw"],
            steps=HORIZON_QUARTERS,
            clamp_min=0.0,
            clamp_max=raw_max,
            decimals=4,
        )
        latest_raw = var["latest_raw"]
        proj_raw_12m = raw_fc["base"][-1]
        pct_change_12m = (
            round(((proj_raw_12m - latest_raw) / abs(latest_raw)) * 100.0, 2)
            if latest_raw not in (None, 0)
            else None
        )
        variable_forecasts[vid] = {
            "normalized": {
                "base": norm_fc["base"],
                "low80": norm_fc["low80"],
                "high80": norm_fc["high80"],
            },
            "raw": {
                "base": raw_fc["base"],
                "low80": raw_fc["low80"],
                "high80": raw_fc["high80"],
                "latest": latest_raw,
                "projected_12m": proj_raw_12m,
                "expected_pct_12m": pct_change_12m,
            },
            "backtest": norm_fc["backtest"],
        }

    return {
        "horizon_months": 12,
        "horizon_quarters": HORIZON_QUARTERS,
        "base_quarter": last_q,
        "quarters": f_quarters,
        "method": "Holt's Damped Linear Trend Exponential Smoothing (CV-tuned)",
        "composite": composite_forecast,
        "domains": domain_forecasts,
        "variables": variable_forecasts,
    }
