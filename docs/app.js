/* ==========================================================================
   Global AI Adoption Index — Interactive Dashboard & 12M Forecast Controller
   ========================================================================== */

(function () {
  "use strict";

  const state = {
    data: null,
    activeView: "overview",
    heroRange: "all",
    showHeroForecast: true,
    showCoreOverlay: true,
    showImpactOverlay: true,
    // Forecast tab controls
    fcScenario: "all", // 'all' | 'base' | 'accelerated' | 'bottleneck'
    fcHorizon: 4, // 1..4 quarters (3M..12M)
    fcHistLen: "20", // '20' (5Y) | 'all' (10Y)
    fcShowBands: true,
    fcShock: 0.0, // -10..+10 pts linear ramp at 12M
    // Explorer controls
    selectedDomain: "all",
    selectedVarIds: [],
    explorerMode: "normalized",
    showExplorerForecast: true,
    // Weight lab controls
    customWeights: {},
    activePreset: "balanced",
    charts: {
      hero: null,
      domainsMulti: null,
      forecastFan: null,
      explorer: null,
      weightLab: null,
    },
  };

  /* ---------- Utilities ---------- */

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function clamp(val, lo, hi) {
    return Math.max(lo, Math.min(hi, val));
  }

  function formatValue(val, fmt) {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    switch (fmt) {
      case "usd_b":
        return `$${val >= 1000 ? (val / 1000).toFixed(2) + "T" : val.toFixed(1) + "B"}`;
      case "usd0":
        return `$${Math.round(val).toLocaleString("en-US")}`;
      case "usd3":
        return `$${val.toFixed(3)}`;
      case "pct1":
        return `${val.toFixed(1)}%`;
      case "pct2":
        return `${val.toFixed(2)}%`;
      case "int":
        return Math.round(val).toLocaleString("en-US");
      case "dec2":
        return val.toFixed(2);
      case "dec1":
      default:
        return val.toFixed(1);
    }
  }

  function formatDelta(val, suffix = " pts") {
    if (val === null || val === undefined || Number.isNaN(val)) return "—";
    const sign = val > 0 ? "+" : "";
    return `${sign}${val.toFixed(1)}${suffix}`;
  }

  function deltaClass(val) {
    if (val === null || val === undefined || Math.abs(val) < 0.05) return "delta-flat";
    return val > 0 ? "delta-pos" : "delta-neg";
  }

  function buildSparklineSVG(values, color, forecastValues = null) {
    const combined = forecastValues ? [...values, ...forecastValues] : values;
    const pts = combined
      .map((v, i) => ({ v, i }))
      .filter((p) => p.v !== null && p.v !== undefined);
    if (pts.length < 2) {
      return `<svg class="sparkline-svg" viewBox="0 0 96 26"></svg>`;
    }
    const vals = pts.map((p) => p.v);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const n = combined.length - 1 || 1;

    const toXY = (i, v) => {
      const x = 2 + (i / n) * 92;
      const y = 23 - ((v - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };

    if (!forecastValues || !forecastValues.length) {
      const coords = pts.map((p) => toXY(p.i, p.v));
      const last = coords[coords.length - 1].split(",");
      return `
        <svg class="sparkline-svg" viewBox="0 0 96 26" aria-hidden="true">
          <polyline fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" points="${coords.join(" ")}" />
          <circle cx="${last[0]}" cy="${last[1]}" r="2.4" fill="${color}" />
        </svg>
      `;
    }

    const histLen = values.length;
    const histCoords = pts.filter((p) => p.i < histLen).map((p) => toXY(p.i, p.v));
    const lastHistPt = pts.filter((p) => p.i < histLen).slice(-1)[0];
    const fcPts = pts.filter((p) => p.i >= histLen);
    const fcCoords = lastHistPt
      ? [toXY(lastHistPt.i, lastHistPt.v), ...fcPts.map((p) => toXY(p.i, p.v))]
      : fcPts.map((p) => toXY(p.i, p.v));
    const endXY = fcCoords[fcCoords.length - 1].split(",");

    return `
      <svg class="sparkline-svg" viewBox="0 0 96 26" aria-hidden="true">
        <polyline fill="none" stroke="${color}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" points="${histCoords.join(" ")}" />
        <polyline fill="none" stroke="${color}" stroke-width="1.65" stroke-dasharray="2.5,2.2" stroke-linecap="round" stroke-linejoin="round" points="${fcCoords.join(" ")}" />
        <circle cx="${endXY[0]}" cy="${endXY[1]}" r="2.5" fill="${color}" />
      </svg>
    `;
  }

  function domainById(id) {
    return state.data.domains.find((d) => d.id === id);
  }

  function varById(id) {
    return state.data.variables.find((v) => v.id === id);
  }

  /* ---------- Chart.js Vertical Milestone & Forecast Boundary Plugin ---------- */

  const annotationPlugin = {
    id: "editorialAnnotations",
    beforeDatasetsDraw(chart, _args, options) {
      if (!options || !options.forecastStartQuarter || !options.labels) return;
      const idx = options.labels.indexOf(options.forecastStartQuarter);
      if (idx === -1) return;
      const { ctx, chartArea, scales } = chart;
      if (!chartArea || !scales.x) return;

      const x = scales.x.getPixelForValue(idx);
      ctx.save();
      ctx.fillStyle =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "rgba(96, 165, 250, 0.06)"
          : "rgba(29, 78, 216, 0.035)";
      ctx.fillRect(x, chartArea.top, chartArea.right - x, chartArea.bottom - chartArea.top);
      ctx.restore();
    },
    afterDatasetsDraw(chart, _args, options) {
      if (!options || !options.labels) return;
      const { ctx, chartArea, scales } = chart;
      if (!chartArea || !scales.x) return;

      ctx.save();
      ctx.lineWidth = 1;
      ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';

      if (options.milestones) {
        ctx.strokeStyle = cssVar("--border-strong") || "#cfc8b8";
        ctx.fillStyle = cssVar("--ink-muted") || "#646b7a";
        ctx.setLineDash([3, 3]);
        ctx.textAlign = "center";

        options.milestones.forEach((m) => {
          const idx = options.labels.indexOf(m.quarter);
          if (idx === -1) return;
          const x = scales.x.getPixelForValue(idx);
          if (x < chartArea.left + 12 || x > chartArea.right - 12) return;

          ctx.beginPath();
          ctx.moveTo(x, chartArea.top + 14);
          ctx.lineTo(x, chartArea.bottom);
          ctx.stroke();

          ctx.fillText(m.short, x, chartArea.top + 10);
        });
      }

      if (options.forecastStartQuarter) {
        const idx = options.labels.indexOf(options.forecastStartQuarter);
        if (idx !== -1) {
          const x = scales.x.getPixelForValue(idx);
          const text = "12M Forecast →";
          const tw = ctx.measureText(text).width;
          const fitsRight = x + tw + 12 < chartArea.right;

          ctx.strokeStyle = cssVar("--primary") || "#1d4ed8";
          ctx.fillStyle = cssVar("--primary") || "#1d4ed8";
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(x, chartArea.top + 14);
          ctx.lineTo(x, chartArea.bottom);
          ctx.stroke();

          ctx.textAlign = fitsRight ? "left" : "right";
          ctx.fillText(text, x + (fitsRight ? 6 : -6), chartArea.top + 10);
        }
      }

      ctx.restore();
    },
  };

  function commonChartOptions(yMin, yMax, yTitle) {
    const gridColor = cssVar("--border");
    const tickColor = cssVar("--ink-muted");
    const tooltipBg = cssVar("--ink");
    const tooltipText = cssVar("--surface");
    const isScoreAxis = yMin === 0 && yMax === 105;
    const effectiveMax = isScoreAxis ? 110 : yMax;

    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 280 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: tickColor,
            boxWidth: 12,
            boxHeight: 3,
            padding: 14,
            filter: (item) => !item.text.startsWith("_"),
            font: { family: '"Plus Jakarta Sans", sans-serif', size: 12, weight: "600" },
          },
        },
        tooltip: {
          backgroundColor: tooltipBg,
          titleColor: tooltipText,
          bodyColor: tooltipText,
          padding: 10,
          cornerRadius: 6,
          filter: (item) => !item.dataset.label.startsWith("_"),
          titleFont: { family: '"JetBrains Mono", monospace', size: 12 },
          bodyFont: { family: '"JetBrains Mono", monospace', size: 12 },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: tickColor,
            maxTicksLimit: 12,
            font: { family: '"JetBrains Mono", monospace', size: 11 },
          },
        },
        y: {
          min: yMin,
          max: effectiveMax,
          grid: { color: gridColor },
          title: yTitle
            ? {
                display: true,
                text: yTitle,
                color: tickColor,
                font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: "600" },
              }
            : { display: false },
          ticks: {
            color: tickColor,
            stepSize: isScoreAxis ? 20 : undefined,
            callback: isScoreAxis ? (v) => (v <= 100 ? v : "") : undefined,
            font: { family: '"JetBrains Mono", monospace', size: 11 },
          },
        },
      },
    };
  }

  /* ---------- Overview View ---------- */

  function renderHeroSummary() {
    const c = state.data.composite;
    const m = state.data.metadata;
    const fc = state.data.forecast;

    document.getElementById("last-updated-stamp").textContent =
      `Updated ${m.generated_at_utc.slice(0, 10)} · ${c.start_quarter}–${c.latest_quarter}`;
    document.getElementById("nav-window-summary").textContent =
      `${m.variables_succeeded} Live Indicators · 9 Domains · 12M Forecast`;

    document.getElementById("hero-score").textContent =
      c.latest_score !== null ? c.latest_score.toFixed(1) : "--";
    document.getElementById("hero-period").textContent =
      `As of ${c.latest_quarter} · Core–Impact r = ${c.core_impact_correlation}`;

    document.getElementById("hero-yoy").textContent = formatDelta(c.yoy_pts, " pts");
    document.getElementById("hero-12m-proj").textContent = fc
      ? `${fc.composite.projected_12m.toFixed(1)} (${formatDelta(fc.composite.expected_delta_12m, "")})`
      : "--";
    document.getElementById("hero-pre-pace").textContent =
      c.pre_chatgpt_pts_per_yr !== null ? `+${c.pre_chatgpt_pts_per_yr.toFixed(1)}/yr` : "--";
    document.getElementById("hero-post-pace").textContent =
      c.post_chatgpt_pts_per_yr !== null ? `+${c.post_chatgpt_pts_per_yr.toFixed(1)}/yr` : "--";

    const strip = document.getElementById("milestone-strip");
    strip.innerHTML = state.data.milestones
      .map(
        (ms) =>
          `<span class="milestone-tag"><strong>${ms.quarter}</strong> ${ms.label}</span>`
      )
      .join("");
  }

  function renderHeroChart() {
    const { quarters, composite, milestones, forecast } = state.data;
    const sliceCount = state.heroRange === "all" ? quarters.length : Number(state.heroRange);
    const startIdx = Math.max(0, quarters.length - sliceCount);

    const histLabels = quarters.slice(startIdx);
    const histComp = composite.scores.slice(startIdx);
    const histCore = composite.core_driver_scores.slice(startIdx);
    const histImpact = composite.world_impact_scores.slice(startIdx);

    const useFc = state.showHeroForecast && forecast;
    const fcLabels = useFc ? forecast.quarters : [];
    const labels = [...histLabels, ...fcLabels];
    const padHist = (arr) => (useFc ? [...arr, ...Array(fcLabels.length).fill(null)] : arr);
    const padFc = (lastHistVal, fcArr) => [
      ...Array(histLabels.length - 1).fill(null),
      lastHistVal,
      ...fcArr,
    ];

    const datasets = [];

    // 80% Confidence Fan Band on Hero chart when Forecast enabled
    if (useFc) {
      datasets.push({
        label: "_hero_low80",
        data: padFc(histComp[histComp.length - 1], forecast.composite.low80),
        borderColor: "transparent",
        backgroundColor: "transparent",
        pointRadius: 0,
        fill: false,
        tension: 0.25,
      });
      datasets.push({
        label: "80% Forecast Band",
        data: padFc(histComp[histComp.length - 1], forecast.composite.high80),
        borderColor: "transparent",
        backgroundColor: "rgba(29, 78, 216, 0.14)",
        pointRadius: 0,
        fill: "-1",
        tension: 0.25,
      });
    }

    datasets.push({
      label: "Global AI Adoption Index (Observed)",
      data: padHist(histComp),
      borderColor: cssVar("--ink"),
      backgroundColor: "rgba(29, 78, 216, 0.06)",
      borderWidth: 2.8,
      fill: true,
      tension: 0.25,
      pointRadius: 0,
      pointHoverRadius: 5,
    });

    if (useFc) {
      datasets.push({
        label: "12-Month Base Forecast",
        data: padFc(histComp[histComp.length - 1], forecast.composite.base),
        borderColor: cssVar("--primary"),
        borderWidth: 2.6,
        borderDash: [6, 4],
        fill: false,
        tension: 0.25,
        pointRadius: 3,
        pointHoverRadius: 5,
      });
    }

    if (state.showCoreOverlay) {
      datasets.push({
        label: "Core AI Driver",
        data: padHist(histCore),
        borderColor: cssVar("--primary"),
        borderWidth: 1.6,
        borderDash: [4, 4],
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
      });
    }

    if (state.showImpactOverlay) {
      datasets.push({
        label: "Real-World Impact (8 Domains)",
        data: padHist(histImpact),
        borderColor: cssVar("--accent-teal"),
        borderWidth: 1.6,
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
      });
    }

    if (state.charts.hero) state.charts.hero.destroy();
    const ctx = document.getElementById("hero-index-chart").getContext("2d");
    const opts = commonChartOptions(0, 105, "Index Score (0–100)");
    opts.plugins.editorialAnnotations = {
      milestones,
      labels,
      forecastStartQuarter: useFc ? histLabels[histLabels.length - 1] : null,
    };

    state.charts.hero = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: opts,
      plugins: [annotationPlugin],
    });
  }

  function renderDomainScorecard() {
    const tbody = document.getElementById("domain-scorecard-body");
    const fcDomains = state.data.forecast?.domains || {};

    tbody.innerHTML = state.data.domains
      .map((d) => {
        const weightPct = `${(d.weight * 100).toFixed(0)}%`;
        const score = d.latest_score !== null ? d.latest_score.toFixed(1) : "—";
        const corr = d.corr_with_core !== null ? d.corr_with_core.toFixed(2) : "—";
        const domFc = fcDomains[d.id];
        const proj = domFc ? domFc.projected_12m.toFixed(1) : "—";
        const roleLabel =
          d.role === "driver"
            ? `Driver · ${d.variable_count} indicators`
            : `World Impact · ${d.variable_count} indicators`;

        return `
          <tr class="clickable" data-domain-jump="${d.id}">
            <td>
              <div class="domain-cell">
                <span class="color-swatch" style="background:${d.color}"></span>
                <div>
                  <span class="domain-name">${d.name}</span>
                  <span class="domain-role">${roleLabel}</span>
                </div>
              </div>
            </td>
            <td class="mono">${weightPct}</td>
            <td>
              <div class="score-bar-cell">
                <span class="mono" style="width:40px;font-weight:600">${score}</span>
                <div class="score-bar-track">
                  <div class="score-bar-fill" style="width:${Math.min(100, d.latest_score || 0)}%;background:${d.color}"></div>
                </div>
              </div>
            </td>
            <td class="mono" style="font-weight:600;color:var(--primary)">${proj}</td>
            <td><span class="delta-pill ${deltaClass(d.yoy_pts)}">${formatDelta(d.yoy_pts, "")}</span></td>
            <td><span class="delta-pill ${deltaClass(d.span_pts)}">${formatDelta(d.span_pts, "")}</span></td>
            <td class="mono">${corr}</td>
            <td>${buildSparklineSVG(d.scores, d.color, domFc ? domFc.base : null)}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("tr[data-domain-jump]").forEach((row) => {
      row.addEventListener("click", () => {
        const did = row.getAttribute("data-domain-jump");
        state.selectedDomain = did;
        const domVars = state.data.variables.filter((v) => v.domain === did);
        state.selectedVarIds = domVars.slice(0, 3).map((v) => v.id);
        switchView("explorer");
      });
    });
  }

  function renderDomainsMultiChart() {
    const { quarters, domains } = state.data;
    const datasets = domains.map((d) => ({
      label: d.short_name,
      data: d.scores,
      borderColor: d.color,
      borderWidth: d.id === "core_ai" ? 2.6 : 1.6,
      borderDash: d.id === "core_ai" ? [4, 3] : [],
      fill: false,
      tension: 0.25,
      pointRadius: 0,
      pointHoverRadius: 4,
    }));

    if (state.charts.domainsMulti) state.charts.domainsMulti.destroy();
    const ctx = document.getElementById("domains-multi-chart").getContext("2d");
    state.charts.domainsMulti = new Chart(ctx, {
      type: "line",
      data: { labels: quarters, datasets },
      options: commonChartOptions(0, 105, "Domain Sub-Index (0–100)"),
    });
  }

  function renderCorrelationMatrix() {
    const list = document.getElementById("correlation-list");
    const vars = state.data.variables
      .filter((v) => v.domain !== "core_ai" && v.corr_with_core !== null)
      .slice()
      .sort((a, b) => Math.abs(b.corr_with_core) - Math.abs(a.corr_with_core))
      .slice(0, 14);

    list.innerHTML = vars
      .map((v) => {
        const r = v.corr_with_core;
        const dom = domainById(v.domain);
        const pct = Math.min(50, Math.abs(r) * 50);
        const left = r >= 0 ? 50 : 50 - pct;
        const barColor = r >= 0 ? dom.color : cssVar("--accent-crimson");
        return `
          <div class="corr-row" title="${v.name} (${dom.name}): r = ${r.toFixed(3)}">
            <span class="corr-label">${v.name}</span>
            <div class="corr-track">
              <div class="corr-zero"></div>
              <div class="corr-bar" style="left:${left.toFixed(1)}%;width:${pct.toFixed(1)}%;background:${barColor}"></div>
            </div>
            <span class="corr-val">${r >= 0 ? "+" : ""}${r.toFixed(2)}</span>
          </div>
        `;
      })
      .join("");
  }

  /* ---------- 12-Month Forecast View ---------- */

  function applyShock(arr, shockPts) {
    // Linearly ramp momentum shock from h=1 (25%) to h=4 (100%)
    return arr.map((v, idx) =>
      Number(clamp(v + shockPts * ((idx + 1) / 4), 0, 100).toFixed(2))
    );
  }

  function getAdjustedCompositeForecast() {
    const cf = state.data.forecast.composite;
    const h = state.fcHorizon;
    const shock = state.fcShock;

    const base = applyShock(cf.base, shock).slice(0, h);
    const low80 = applyShock(cf.low80, shock).slice(0, h);
    const high80 = applyShock(cf.high80, shock).slice(0, h);
    const low95 = applyShock(cf.low95, shock).slice(0, h);
    const high95 = applyShock(cf.high95, shock).slice(0, h);
    const accelerated = applyShock(cf.accelerated, shock).slice(0, h);
    const bottleneck = applyShock(cf.bottleneck, shock).slice(0, h);

    return {
      quarters: state.data.forecast.quarters.slice(0, h),
      base,
      low80,
      high80,
      low95,
      high95,
      accelerated,
      bottleneck,
    };
  }

  function renderForecastView() {
    const fc = state.data.forecast;
    if (!fc) return;

    const cf = fc.composite;
    const adj = getAdjustedCompositeForecast();
    const targetQ = adj.quarters[adj.quarters.length - 1];
    const latest = cf.latest_score;

    const activePath =
      state.fcScenario === "accelerated"
        ? adj.accelerated
        : state.fcScenario === "bottleneck"
        ? adj.bottleneck
        : adj.base;
    const projVal = activePath[activePath.length - 1];
    const delta = projVal - latest;

    document.getElementById("fc-target-label").textContent = `Projected Score (${targetQ})`;
    document.getElementById("fc-projected-score").textContent = `${projVal.toFixed(1)}`;
    document.getElementById("fc-projected-delta").textContent =
      `${formatDelta(delta, " pts")} vs. ${fc.base_quarter} (${latest.toFixed(1)})`;

    const lo80 = adj.low80[adj.low80.length - 1];
    const hi80 = adj.high80[adj.high80.length - 1];
    const lo95 = adj.low95[adj.low95.length - 1];
    const hi95 = adj.high95[adj.high95.length - 1];
    document.getElementById("fc-ci80-range").textContent = `${lo80.toFixed(1)}–${hi80.toFixed(1)}`;
    document.getElementById("fc-ci95-range").textContent = `95% CI: ${lo95.toFixed(1)}–${hi95.toFixed(1)}`;

    const botEnd = adj.bottleneck[adj.bottleneck.length - 1];
    const accEnd = adj.accelerated[adj.accelerated.length - 1];
    document.getElementById("fc-scenario-spread").textContent = `${botEnd.toFixed(1)}–${accEnd.toFixed(1)}`;

    document.getElementById("fc-backtest-rmse").textContent =
      cf.backtest.rmse !== null ? `±${cf.backtest.rmse.toFixed(2)} pts` : "--";
    document.getElementById("fc-backtest-mae").textContent =
      `Out-of-sample 1Q MAE: ±${cf.backtest.mae !== null ? cf.backtest.mae.toFixed(2) : "--"} pts`;

    document.getElementById("fc-params-readout").textContent =
      `Fitted Damped Holt: α=${cf.params.alpha}, β=${cf.params.beta}, φ=${cf.params.phi}`;
    document.getElementById("fc-shock-val").textContent =
      `${state.fcShock >= 0 ? "+" : ""}${state.fcShock.toFixed(1)} pts`;

    renderForecastFanChart(adj);
    renderForecastDomainTable();
    renderForecastMovers();
  }

  function renderForecastFanChart(adj) {
    const { quarters, composite } = state.data;
    const histLen = state.fcHistLen === "all" ? quarters.length : Number(state.fcHistLen);
    const startIdx = Math.max(0, quarters.length - histLen);

    const histLabels = quarters.slice(startIdx);
    const histScores = composite.scores.slice(startIdx);
    const lastHist = histScores[histScores.length - 1];

    const labels = [...histLabels, ...adj.quarters];
    const padHist = [...histScores, ...Array(adj.quarters.length).fill(null)];
    const padFc = (arr) => [...Array(histLabels.length - 1).fill(null), lastHist, ...arr];

    const datasets = [];

    if (state.fcShowBands) {
      // 95% outer band
      datasets.push({
        label: "_low95",
        data: padFc(adj.low95),
        borderColor: "transparent",
        backgroundColor: "transparent",
        pointRadius: 0,
        fill: false,
        tension: 0.25,
      });
      datasets.push({
        label: "_high95",
        data: padFc(adj.high95),
        borderColor: "transparent",
        backgroundColor: "rgba(29, 78, 216, 0.09)",
        pointRadius: 0,
        fill: "-1",
        tension: 0.25,
      });
      // 80% inner band
      datasets.push({
        label: "_low80",
        data: padFc(adj.low80),
        borderColor: "transparent",
        backgroundColor: "transparent",
        pointRadius: 0,
        fill: false,
        tension: 0.25,
      });
      datasets.push({
        label: "_high80",
        data: padFc(adj.high80),
        borderColor: "transparent",
        backgroundColor: "rgba(29, 78, 216, 0.18)",
        pointRadius: 0,
        fill: "-1",
        tension: 0.25,
      });
    }

    // Historical line
    datasets.push({
      label: "Observed AI Adoption Index",
      data: padHist,
      borderColor: cssVar("--ink"),
      borderWidth: 2.8,
      fill: false,
      tension: 0.25,
      pointRadius: 0,
      pointHoverRadius: 5,
    });

    // Scenario lines
    if (state.fcScenario === "all" || state.fcScenario === "accelerated") {
      datasets.push({
        label: "Accelerated AI Wave",
        data: padFc(adj.accelerated),
        borderColor: cssVar("--accent-teal"),
        borderWidth: state.fcScenario === "accelerated" ? 2.8 : 1.7,
        borderDash: [4, 4],
        fill: false,
        tension: 0.25,
        pointRadius: state.fcScenario === "accelerated" ? 3.5 : 2,
      });
    }

    if (state.fcScenario === "all" || state.fcScenario === "base") {
      datasets.push({
        label: "Base Forecast (Damped Trend)",
        data: padFc(adj.base),
        borderColor: cssVar("--primary"),
        borderWidth: 2.8,
        borderDash: [6, 3],
        fill: false,
        tension: 0.25,
        pointRadius: 3.5,
      });
    }

    if (state.fcScenario === "all" || state.fcScenario === "bottleneck") {
      datasets.push({
        label: "Grid / Macro Bottleneck",
        data: padFc(adj.bottleneck),
        borderColor: cssVar("--accent-amber"),
        borderWidth: state.fcScenario === "bottleneck" ? 2.8 : 1.7,
        borderDash: [4, 4],
        fill: false,
        tension: 0.25,
        pointRadius: state.fcScenario === "bottleneck" ? 3.5 : 2,
      });
    }

    if (state.charts.forecastFan) state.charts.forecastFan.destroy();
    const ctx = document.getElementById("forecast-fan-chart").getContext("2d");
    const opts = commonChartOptions(0, 105, "Index Score (0–100)");
    opts.plugins.editorialAnnotations = {
      labels,
      forecastStartQuarter: histLabels[histLabels.length - 1],
    };

    state.charts.forecastFan = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: opts,
      plugins: [annotationPlugin],
    });
  }

  function renderForecastDomainTable() {
    const tbody = document.getElementById("forecast-domain-body");
    const fcDomains = state.data.forecast.domains;
    const hIdx = state.fcHorizon - 1;

    tbody.innerHTML = state.data.domains
      .map((d) => {
        const df = fcDomains[d.id];
        const basePath = applyShock(df.base, state.fcShock);
        const lowPath = applyShock(df.low80, state.fcShock);
        const highPath = applyShock(df.high80, state.fcShock);

        const cur = d.latest_score;
        const proj = basePath[hIdx];
        const delta = proj - cur;
        const ciStr = `${lowPath[hIdx].toFixed(1)} – ${highPath[hIdx].toFixed(1)}`;
        const rmse = df.backtest?.rmse !== null ? `±${df.backtest.rmse.toFixed(1)}` : "—";
        const trail = d.scores.slice(-16);

        return `
          <tr>
            <td>
              <div class="domain-cell">
                <span class="color-swatch" style="background:${d.color}"></span>
                <span class="domain-name">${d.name}</span>
              </div>
            </td>
            <td class="mono">${cur.toFixed(1)}</td>
            <td class="mono" style="font-weight:700;color:var(--primary)">${proj.toFixed(1)}</td>
            <td><span class="delta-pill ${deltaClass(delta)}">${formatDelta(delta, " pts")}</span></td>
            <td class="mono">${ciStr}</td>
            <td class="mono">${rmse}</td>
            <td>${buildSparklineSVG(trail, d.color, basePath.slice(0, state.fcHorizon))}</td>
          </tr>
        `;
      })
      .join("");
  }

  function renderForecastMovers() {
    const grid = document.getElementById("forecast-movers-grid");
    const fcVars = state.data.forecast.variables;
    const hIdx = state.fcHorizon - 1;
    const targetQ = state.data.forecast.quarters[hIdx];

    // Showcase the 12 most informative real-world variables ordered by projected % shift
    const cards = state.data.variables
      .map((v) => {
        const vf = fcVars[v.id]?.raw;
        if (!vf || vf.latest === null) return null;
        const proj = vf.base[hIdx];
        const pct = vf.latest !== 0 ? ((proj - vf.latest) / Math.abs(vf.latest)) * 100 : 0;
        return { v, vf, proj, pct };
      })
      .filter(Boolean)
      .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
      .slice(0, 12);

    grid.innerHTML = cards
      .map(({ v, vf, proj, pct }) => {
        const dom = domainById(v.domain);
        const lo = vf.low80[hIdx];
        const hi = vf.high80[hIdx];
        return `
          <div class="mover-card">
            <div class="mover-top">
              <div>
                <div class="var-domain-tag" style="color:${dom.color}">${dom.short_name}</div>
                <div class="mover-name">${v.name}</div>
              </div>
              <span class="delta-pill ${deltaClass(pct)}">${formatDelta(pct, "%")}</span>
            </div>
            <div class="mover-transition">
              <span>${formatValue(vf.latest, v.format)}</span>
              <span class="mover-arrow">→</span>
              <span style="color:var(--primary)">${formatValue(proj, v.format)}</span>
            </div>
            <div class="mover-meta">
              ${v.unit} · ${targetQ} 80% CI: ${formatValue(lo, v.format)} – ${formatValue(hi, v.format)}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function exportScenarioForecastCSV() {
    const adj = getAdjustedCompositeForecast();
    const lines = [
      "quarter,base_forecast,low_80,high_80,low_95,high_95,accelerated,bottleneck,shock_pts",
    ];
    adj.quarters.forEach((q, i) => {
      lines.push(
        [
          q,
          adj.base[i],
          adj.low80[i],
          adj.high80[i],
          adj.low95[i],
          adj.high95[i],
          adj.accelerated[i],
          adj.bottleneck[i],
          state.fcShock.toFixed(1),
        ].join(",")
      );
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ai_adoption_12m_forecast_${state.fcScenario}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ---------- Domain & Variable Explorer ---------- */

  function renderDomainPills() {
    const container = document.getElementById("domain-filter-pills");
    const pills = [
      { id: "all", label: `All Domains (${state.data.variables.length})`, color: null },
      ...state.data.domains.map((d) => ({
        id: d.id,
        label: `${d.short_name} (${d.variable_count})`,
        color: d.color,
      })),
    ];

    container.innerHTML = pills
      .map(
        (p) => `
          <button
            class="pill-btn ${state.selectedDomain === p.id ? "active" : ""}"
            data-domain-filter="${p.id}"
            type="button"
          >
            ${p.color ? `<span class="color-swatch" style="background:${p.color}"></span>` : ""}
            ${p.label}
          </button>
        `
      )
      .join("");

    container.querySelectorAll("button[data-domain-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDomain = btn.getAttribute("data-domain-filter");
        const visible = getFilteredVariables();
        state.selectedVarIds = visible.slice(0, 3).map((v) => v.id);
        renderDomainPills();
        renderVariablesGrid();
        renderExplorerChart();
      });
    });
  }

  function getFilteredVariables() {
    if (state.selectedDomain === "all") return state.data.variables;
    return state.data.variables.filter((v) => v.domain === state.selectedDomain);
  }

  function renderVariablesGrid() {
    const grid = document.getElementById("variables-grid");
    const vars = getFilteredVariables();
    const fcVars = state.data.forecast?.variables || {};

    grid.innerHTML = vars
      .map((v) => {
        const dom = domainById(v.domain);
        const isSelected = state.selectedVarIds.includes(v.id);
        const dirBadge = v.direction === 1 ? "+ Direct" : "− Inverted";
        const vfc = fcVars[v.id]?.raw;
        const projLabel = vfc
          ? ` · 12M: <strong class="mono">${formatValue(vfc.projected_12m, v.format)}</strong>`
          : "";

        return `
          <article class="var-card ${isSelected ? "selected" : ""}" data-var-id="${v.id}">
            <div class="var-card-top">
              <div>
                <div class="var-domain-tag" style="color:${dom.color}">${dom.short_name}</div>
                <h3 class="var-title">${v.name}</h3>
              </div>
              <span class="var-direction" title="${v.polarity_note}">${dirBadge}</span>
            </div>

            <div class="var-metric-row">
              <div>
                <div class="var-value">${formatValue(v.latest_raw, v.format)}</div>
                <div class="var-unit">${v.unit} · ${v.latest_quarter || "—"}</div>
              </div>
              ${buildSparklineSVG(v.raw, dom.color, vfc ? vfc.base : null)}
            </div>

            <p class="var-desc">${v.description}</p>

            <div class="var-footer">
              <span>
                YoY: <strong class="mono">${formatDelta(v.yoy_pct, "%")}</strong>${projLabel}
              </span>
              <a href="${v.source_url}" target="_blank" rel="noopener" onclick="event.stopPropagation()">
                ${v.source_name} ↗
              </a>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll(".var-card").forEach((card) => {
      card.addEventListener("click", () => {
        const vid = card.getAttribute("data-var-id");
        if (state.explorerMode === "raw") {
          state.selectedVarIds = [vid];
        } else if (state.selectedVarIds.includes(vid)) {
          if (state.selectedVarIds.length > 1) {
            state.selectedVarIds = state.selectedVarIds.filter((id) => id !== vid);
          }
        } else {
          if (state.selectedVarIds.length >= 4) {
            state.selectedVarIds.shift();
          }
          state.selectedVarIds.push(vid);
        }
        renderVariablesGrid();
        renderExplorerChart();
      });
    });
  }

  function renderExplorerChart() {
    const selected = state.selectedVarIds.map(varById).filter(Boolean);
    if (!selected.length) return;

    const palette = ["#1D4ED8", "#0F766E", "#C2591A", "#B91C1C"];
    const mode = state.explorerMode;
    const activeVars = mode === "raw" ? [selected[selected.length - 1]] : selected;
    const fc = state.data.forecast;
    const useFc = state.showExplorerForecast && fc && mode !== "indexed";

    const labels = useFc ? [...state.data.quarters, ...fc.quarters] : state.data.quarters;
    const histLen = state.data.quarters.length;

    const titleEl = document.getElementById("explorer-chart-title");
    const subEl = document.getElementById("explorer-chart-subtitle");

    if (mode === "raw") {
      const v = activeVars[0];
      titleEl.textContent = `${v.name} (${v.unit})`;
      subEl.textContent = `${v.polarity_note} Source: ${v.source_name}.`;
    } else {
      titleEl.textContent = `Comparing ${activeVars.length} Selected Indicator${activeVars.length > 1 ? "s" : ""}`;
      subEl.textContent =
        mode === "normalized"
          ? "Winsorized 0–100 normalized scores aligned to AI adoption polarity (dashed tail = 12M forecast)."
          : "Rebased to 100 at each indicator's earliest observed quarter (raw direction).";
    }

    const datasets = [];
    activeVars.forEach((v, i) => {
      const color = palette[i % palette.length];
      const histData = v[mode];
      const paddedHist = useFc ? [...histData, ...Array(fc.quarters.length).fill(null)] : histData;

      datasets.push({
        label: mode === "raw" ? `${v.name} (${v.unit})` : v.name,
        data: paddedHist,
        borderColor: color,
        backgroundColor: "rgba(29, 78, 216, 0.06)",
        borderWidth: 2.2,
        fill: activeVars.length === 1 && !useFc,
        tension: 0.22,
        pointRadius: 0,
        pointHoverRadius: 4,
        spanGaps: true,
      });

      if (useFc && fc.variables[v.id]) {
        const vfc = fc.variables[v.id][mode];
        // Find last non-null index in histData to anchor forecast tail cleanly
        let lastIdx = histLen - 1;
        while (lastIdx > 0 && histData[lastIdx] === null) lastIdx--;
        const lastVal = histData[lastIdx];

        const fcLine = Array(labels.length).fill(null);
        fcLine[lastIdx] = lastVal;
        vfc.base.forEach((val, h) => {
          fcLine[histLen + h] = val;
        });

        if (activeVars.length === 1) {
          const loLine = Array(labels.length).fill(null);
          const hiLine = Array(labels.length).fill(null);
          loLine[lastIdx] = lastVal;
          hiLine[lastIdx] = lastVal;
          vfc.low80.forEach((val, h) => (loLine[histLen + h] = val));
          vfc.high80.forEach((val, h) => (hiLine[histLen + h] = val));

          datasets.push({
            label: "_exp_lo80",
            data: loLine,
            borderColor: "transparent",
            backgroundColor: "transparent",
            pointRadius: 0,
            fill: false,
            tension: 0.22,
            spanGaps: true,
          });
          datasets.push({
            label: "80% Forecast Band",
            data: hiLine,
            borderColor: "transparent",
            backgroundColor: "rgba(29, 78, 216, 0.14)",
            pointRadius: 0,
            fill: "-1",
            tension: 0.22,
            spanGaps: true,
          });
        }

        datasets.push({
          label: `${v.name} (12M Forecast)`,
          data: fcLine,
          borderColor: color,
          borderWidth: 2,
          borderDash: [5, 4],
          fill: false,
          tension: 0.22,
          pointRadius: 2.5,
          spanGaps: true,
        });
      }
    });

    if (state.charts.explorer) state.charts.explorer.destroy();
    const ctx = document.getElementById("explorer-chart").getContext("2d");
    const yMin = mode === "normalized" ? 0 : undefined;
    const yMax = mode === "normalized" ? 105 : undefined;
    const yTitle =
      mode === "normalized"
        ? "Normalized Score (0–100)"
        : mode === "indexed"
        ? "Index (First Quarter = 100)"
        : activeVars[0].unit;

    const opts = commonChartOptions(yMin, yMax, yTitle);
    opts.plugins.editorialAnnotations = {
      labels,
      forecastStartQuarter: useFc ? state.data.quarters[histLen - 1] : null,
    };

    state.charts.explorer = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: opts,
      plugins: [annotationPlugin],
    });
  }

  /* ---------- Weight Lab Simulator (Includes Live 12M Forecast!) ---------- */

  function computeCustomSeries(weightsMap) {
    const { quarters, domains } = state.data;
    return quarters.map((_, t) => {
      let wSum = 0;
      let vSum = 0;
      domains.forEach((d) => {
        const w = weightsMap[d.id] || 0;
        const s = d.scores[t];
        if (w > 0 && s !== null && s !== undefined) {
          wSum += w;
          vSum += s * w;
        }
      });
      return wSum > 0 ? Number((vSum / wSum).toFixed(2)) : null;
    });
  }

  function computeCustomForecast(weightsMap) {
    const fc = state.data.forecast;
    if (!fc) return [];
    return fc.quarters.map((_, h) => {
      let wSum = 0;
      let vSum = 0;
      state.data.domains.forEach((d) => {
        const w = weightsMap[d.id] || 0;
        const s = fc.domains[d.id]?.base[h];
        if (w > 0 && s !== null && s !== undefined) {
          wSum += w;
          vSum += s * w;
        }
      });
      return wSum > 0 ? Number((vSum / wSum).toFixed(2)) : null;
    });
  }

  function renderWeightLabControls() {
    const presetContainer = document.getElementById("preset-buttons");
    const presets = state.data.presets;

    presetContainer.innerHTML = Object.entries(presets)
      .map(
        ([key, p]) => `
          <button
            class="preset-btn ${state.activePreset === key ? "active" : ""}"
            data-preset="${key}"
            type="button"
          >
            ${p.name}
          </button>
        `
      )
      .join("");

    document.getElementById("preset-description").textContent =
      state.activePreset === "custom"
        ? "Custom user-defined weighting across the 9 domains."
        : presets[state.activePreset].description;

    presetContainer.querySelectorAll("button[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-preset");
        state.activePreset = key;
        state.customWeights = { ...presets[key].weights };
        renderWeightLabControls();
        renderWeightLabChart();
      });
    });

    const totalW = Object.values(state.customWeights).reduce((a, b) => a + b, 0) || 1;
    const sliderList = document.getElementById("weight-sliders");
    sliderList.innerHTML = state.data.domains
      .map((d) => {
        const rawW = state.customWeights[d.id] ?? d.weight;
        const normPct = (rawW / totalW) * 100;
        const sliderVal = Math.round(rawW * 100);
        return `
          <div class="slider-row">
            <div class="slider-header">
              <span class="slider-label">
                <span class="color-swatch" style="background:${d.color}"></span>
                ${d.short_name}
              </span>
              <span class="slider-pct" id="pct-${d.id}">${normPct.toFixed(1)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="50"
              step="1"
              value="${sliderVal}"
              data-weight-domain="${d.id}"
              aria-label="${d.name} weight"
            />
          </div>
        `;
      })
      .join("");

    sliderList.querySelectorAll("input[data-weight-domain]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const did = inp.getAttribute("data-weight-domain");
        state.customWeights[did] = Number(inp.value) / 100;
        state.activePreset = "custom";
        updateSliderPercentages();
        renderWeightLabChart();
      });
    });
  }

  function updateSliderPercentages() {
    const totalW = Object.values(state.customWeights).reduce((a, b) => a + b, 0) || 1;
    state.data.domains.forEach((d) => {
      const el = document.getElementById(`pct-${d.id}`);
      if (el) el.textContent = `${(((state.customWeights[d.id] || 0) / totalW) * 100).toFixed(1)}%`;
    });
    document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
    document.getElementById("preset-description").textContent =
      "Custom user-defined weighting across the 9 domains.";
  }

  function renderWeightLabChart() {
    const { quarters, composite, forecast } = state.data;
    const customHist = computeCustomSeries(state.customWeights);
    const customFc = computeCustomForecast(state.customWeights);
    const baseHist = composite.scores;
    const baseFc = forecast ? forecast.composite.base : [];

    const latestCustom = customHist[customHist.length - 1];
    const latestBase = baseHist[baseHist.length - 1];
    const diff = latestCustom !== null && latestBase !== null ? latestCustom - latestBase : null;
    const projCustom = customFc.length ? customFc[customFc.length - 1] : null;

    document.getElementById("sim-latest-score").textContent =
      latestCustom !== null ? `${latestCustom.toFixed(1)}` : "--";
    document.getElementById("sim-forecast-score").textContent =
      projCustom !== null ? `${projCustom.toFixed(1)}` : "--";
    document.getElementById("sim-delta-baseline").textContent =
      diff !== null ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)} pts` : "--";

    const fcQs = forecast ? forecast.quarters : [];
    const labels = [...quarters, ...fcQs];
    const padHist = (arr) => [...arr, ...Array(fcQs.length).fill(null)];
    const padFc = (lastVal, arr) => [...Array(quarters.length - 1).fill(null), lastVal, ...arr];

    const datasets = [
      {
        label: "Custom AI Adoption Index",
        data: padHist(customHist),
        borderColor: cssVar("--primary"),
        backgroundColor: "rgba(29, 78, 216, 0.08)",
        borderWidth: 2.6,
        fill: true,
        tension: 0.25,
        pointRadius: 0,
      },
      {
        label: "Balanced Baseline",
        data: padHist(baseHist),
        borderColor: cssVar("--ink-muted"),
        borderWidth: 1.8,
        borderDash: [5, 4],
        fill: false,
        tension: 0.25,
        pointRadius: 0,
      },
    ];

    if (fcQs.length) {
      datasets.push({
        label: "Custom 12M Forecast",
        data: padFc(latestCustom, customFc),
        borderColor: cssVar("--primary"),
        borderWidth: 2.4,
        borderDash: [4, 3],
        fill: false,
        tension: 0.25,
        pointRadius: 3,
      });
      datasets.push({
        label: "Baseline 12M Forecast",
        data: padFc(latestBase, baseFc),
        borderColor: cssVar("--ink-muted"),
        borderWidth: 1.5,
        borderDash: [2, 3],
        fill: false,
        tension: 0.25,
        pointRadius: 2,
      });
    }

    if (state.charts.weightLab) state.charts.weightLab.destroy();
    const ctx = document.getElementById("weight-lab-chart").getContext("2d");
    const opts = commonChartOptions(0, 105, "Index Score (0–100)");
    opts.plugins.editorialAnnotations = {
      labels,
      forecastStartQuarter: fcQs.length ? quarters[quarters.length - 1] : null,
    };

    state.charts.weightLab = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: opts,
      plugins: [annotationPlugin],
    });
  }

  function exportCustomIndexCSV() {
    const { quarters, composite, forecast } = state.data;
    const customHist = computeCustomSeries(state.customWeights);
    const customFc = computeCustomForecast(state.customWeights);
    const lines = ["quarter,type,custom_ai_adoption_index,balanced_baseline_index,delta"];

    quarters.forEach((q, i) => {
      const c = customHist[i];
      const b = composite.scores[i];
      const d = c !== null && b !== null ? (c - b).toFixed(2) : "";
      lines.push(`${q},observed,${c ?? ""},${b ?? ""},${d}`);
    });
    if (forecast) {
      forecast.quarters.forEach((q, h) => {
        const c = customFc[h];
        const b = forecast.composite.base[h];
        const d = c !== null && b !== null ? (c - b).toFixed(2) : "";
        lines.push(`${q},forecast,${c ?? ""},${b ?? ""},${d}`);
      });
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `custom_ai_adoption_index_${state.activePreset}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ---------- Pipeline & Audit Table ---------- */

  function renderAuditTable() {
    const m = state.data.metadata;
    document.getElementById("audit-summary-line").textContent =
      `Pipeline executed ${m.generated_at_utc} (${m.duration_seconds}s) · ${m.variables_succeeded}/${m.variables_total} variables succeeded · Forecast horizon: ${m.forecast_horizon || "12M"}.`;

    const tbody = document.getElementById("audit-table-body");
    tbody.innerHTML = state.data.variables
      .map((v) => {
        const dom = domainById(v.domain);
        const st = v.audit?.status || "ok";
        const span = v.first_quarter && v.latest_quarter ? `${v.first_quarter} – ${v.latest_quarter}` : "—";
        const pol = v.direction === 1 ? "+ Direct" : "− Inverted";
        return `
          <tr>
            <td><strong>${v.name}</strong></td>
            <td><span class="color-swatch" style="background:${dom.color};display:inline-block;margin-right:6px;"></span>${dom.short_name}</td>
            <td><a href="${v.source_url}" target="_blank" rel="noopener">${v.source_name}</a></td>
            <td>${v.cadence}</td>
            <td class="mono">${pol}</td>
            <td class="mono">${span}</td>
            <td class="mono">${v.coverage_pct.toFixed(0)}%</td>
            <td><span class="status-badge ${st === "ok" ? "status-ok" : "status-error"}">${st}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  /* ---------- Navigation & Theme ---------- */

  function switchView(viewId) {
    state.activeView = viewId;
    document.querySelectorAll(".nav-tab").forEach((t) => {
      const active = t.getAttribute("data-view") === viewId;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".view-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `view-${viewId}`);
    });

    if (viewId === "forecast") {
      renderForecastView();
    } else if (viewId === "explorer") {
      renderDomainPills();
      renderVariablesGrid();
      renderExplorerChart();
    } else if (viewId === "weight-lab") {
      renderWeightLabControls();
      renderWeightLabChart();
    } else if (viewId === "overview") {
      renderHeroChart();
      renderDomainsMultiChart();
    }
  }

  function rerenderActiveCharts() {
    if (!state.data) return;
    renderHeroChart();
    renderDomainsMultiChart();
    if (state.activeView === "forecast") renderForecastView();
    if (state.activeView === "explorer") renderExplorerChart();
    if (state.activeView === "weight-lab") renderWeightLabChart();
  }

  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.getAttribute("data-view")));
    });

    // Overview controls
    document.querySelectorAll("button[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.heroRange = btn.getAttribute("data-range");
        document.querySelectorAll("button[data-range]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderHeroChart();
      });
    });

    document.getElementById("toggle-hero-forecast").addEventListener("change", (e) => {
      state.showHeroForecast = e.target.checked;
      renderHeroChart();
    });

    document.getElementById("toggle-core-overlay").addEventListener("change", (e) => {
      state.showCoreOverlay = e.target.checked;
      renderHeroChart();
    });

    document.getElementById("toggle-impact-overlay").addEventListener("change", (e) => {
      state.showImpactOverlay = e.target.checked;
      renderHeroChart();
    });

    // Forecast tab controls
    document.querySelectorAll("button[data-scenario]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fcScenario = btn.getAttribute("data-scenario");
        document.querySelectorAll("button[data-scenario]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderForecastView();
      });
    });

    document.querySelectorAll("button[data-horizon]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fcHorizon = Number(btn.getAttribute("data-horizon"));
        document.querySelectorAll("button[data-horizon]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderForecastView();
      });
    });

    document.querySelectorAll("button[data-fchist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.fcHistLen = btn.getAttribute("data-fchist");
        document.querySelectorAll("button[data-fchist]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderForecastView();
      });
    });

    document.getElementById("toggle-fc-bands").addEventListener("change", (e) => {
      state.fcShowBands = e.target.checked;
      renderForecastView();
    });

    document.getElementById("fc-shock-slider").addEventListener("input", (e) => {
      state.fcShock = Number(e.target.value);
      renderForecastView();
    });

    document.getElementById("export-scenario-forecast-btn").addEventListener(
      "click",
      exportScenarioForecastCSV
    );

    // Explorer controls
    document.getElementById("toggle-explorer-forecast").addEventListener("change", (e) => {
      state.showExplorerForecast = e.target.checked;
      renderExplorerChart();
    });

    document.querySelectorAll("button[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.explorerMode = btn.getAttribute("data-mode");
        document.querySelectorAll("button[data-mode]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        if (state.explorerMode === "raw" && state.selectedVarIds.length > 1) {
          state.selectedVarIds = [state.selectedVarIds[0]];
        }
        renderVariablesGrid();
        renderExplorerChart();
      });
    });

    document.getElementById("clear-selection-btn").addEventListener("click", () => {
      const visible = getFilteredVariables();
      state.selectedVarIds = visible.slice(0, 3).map((v) => v.id);
      renderVariablesGrid();
      renderExplorerChart();
    });

    // Weight Lab controls
    document.getElementById("export-custom-csv-btn").addEventListener("click", exportCustomIndexCSV);
    document.getElementById("reset-weights-btn").addEventListener("click", () => {
      state.activePreset = "balanced";
      state.customWeights = { ...state.data.presets.balanced.weights };
      renderWeightLabControls();
      renderWeightLabChart();
    });

    // Theme toggle
    const themeBtn = document.getElementById("theme-toggle-btn");
    themeBtn.addEventListener("click", () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      document.documentElement.setAttribute("data-theme", isDark ? "light" : "dark");
      themeBtn.textContent = isDark ? "Dark Mode" : "Light Mode";
      rerenderActiveCharts();
    });
  }

  /* ---------- Bootstrap ---------- */

  async function init() {
    bindEvents();
    try {
      const resp = await fetch("data/dashboard_data.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.data = await resp.json();

      state.customWeights = { ...state.data.presets.balanced.weights };
      state.selectedVarIds = state.data.variables.slice(0, 3).map((v) => v.id);

      document.getElementById("loading-banner").style.display = "none";

      renderHeroSummary();
      renderHeroChart();
      renderDomainScorecard();
      renderDomainsMultiChart();
      renderCorrelationMatrix();
      renderAuditTable();

      switchView("overview");
    } catch (err) {
      document.getElementById("loading-banner").textContent =
        `Unable to load dashboard_data.json (${err.message}). Run python3 pipeline/run_pipeline.py first.`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
