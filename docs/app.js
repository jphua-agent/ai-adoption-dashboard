/* ==========================================================================
   Global AI Adoption Index — Interactive Dashboard Controller
   ========================================================================== */

(function () {
  "use strict";

  const state = {
    data: null,
    activeView: "overview",
    heroRange: "all",
    showCoreOverlay: true,
    showImpactOverlay: true,
    selectedDomain: "all",
    selectedVarIds: [],
    explorerMode: "normalized",
    customWeights: {},
    activePreset: "balanced",
    charts: {
      hero: null,
      domainsMulti: null,
      explorer: null,
      weightLab: null,
    },
  };

  /* ---------- Utilities ---------- */

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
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

  function buildSparklineSVG(values, color) {
    const pts = values
      .map((v, i) => ({ v, i }))
      .filter((p) => p.v !== null && p.v !== undefined);
    if (pts.length < 2) {
      return `<svg class="sparkline-svg" viewBox="0 0 96 26"></svg>`;
    }
    const vals = pts.map((p) => p.v);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const n = values.length - 1 || 1;

    const coords = pts.map((p) => {
      const x = 2 + (p.i / n) * 92;
      const y = 23 - ((p.v - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const last = coords[coords.length - 1].split(",");
    return `
      <svg class="sparkline-svg" viewBox="0 0 96 26" aria-hidden="true">
        <polyline
          fill="none"
          stroke="${color}"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          points="${coords.join(" ")}"
        />
        <circle cx="${last[0]}" cy="${last[1]}" r="2.4" fill="${color}" />
      </svg>
    `;
  }

  function domainById(id) {
    return state.data.domains.find((d) => d.id === id);
  }

  function varById(id) {
    return state.data.variables.find((v) => v.id === id);
  }

  /* ---------- Chart.js Vertical Milestone Plugin ---------- */

  const milestonePlugin = {
    id: "milestoneLines",
    afterDatasetsDraw(chart, _args, options) {
      if (!options || !options.milestones || !options.labels) return;
      const { ctx, chartArea, scales } = chart;
      if (!chartArea || !scales.x) return;

      ctx.save();
      ctx.strokeStyle = cssVar("--border-strong") || "#cfc8b8";
      ctx.fillStyle = cssVar("--ink-muted") || "#646b7a";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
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
      ctx.restore();
    },
  };

  function commonChartOptions(yMin, yMax, yTitle) {
    const gridColor = cssVar("--border");
    const tickColor = cssVar("--ink-muted");
    const tooltipBg = cssVar("--ink");
    const tooltipText = cssVar("--surface");

    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: tickColor,
            boxWidth: 12,
            boxHeight: 3,
            padding: 16,
            font: { family: '"Plus Jakarta Sans", sans-serif', size: 12, weight: "600" },
          },
        },
        tooltip: {
          backgroundColor: tooltipBg,
          titleColor: tooltipText,
          bodyColor: tooltipText,
          padding: 10,
          cornerRadius: 6,
          titleFont: { family: '"JetBrains Mono", monospace', size: 12 },
          bodyFont: { family: '"JetBrains Mono", monospace', size: 12 },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: tickColor,
            maxTicksLimit: 11,
            font: { family: '"JetBrains Mono", monospace', size: 11 },
          },
        },
        y: {
          min: yMin,
          max: yMax,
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

    document.getElementById("last-updated-stamp").textContent =
      `Updated ${m.generated_at_utc.slice(0, 10)} · ${c.start_quarter}–${c.latest_quarter}`;
    document.getElementById("nav-window-summary").textContent =
      `${m.variables_succeeded} Live Indicators · ${m.domains_total} Domains`;

    document.getElementById("hero-score").textContent =
      c.latest_score !== null ? c.latest_score.toFixed(1) : "--";
    document.getElementById("hero-period").textContent =
      `As of ${c.latest_quarter} · Core–Impact r = ${c.core_impact_correlation}`;

    document.getElementById("hero-yoy").textContent = formatDelta(c.yoy_pts, " pts");
    document.getElementById("hero-10y").textContent = formatDelta(c.span_pts, " pts");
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
    const { quarters, composite, milestones } = state.data;
    const sliceCount = state.heroRange === "all" ? quarters.length : Number(state.heroRange);
    const startIdx = Math.max(0, quarters.length - sliceCount);

    const labels = quarters.slice(startIdx);
    const compData = composite.scores.slice(startIdx);
    const coreData = composite.core_driver_scores.slice(startIdx);
    const impactData = composite.world_impact_scores.slice(startIdx);

    const datasets = [
      {
        label: "Global AI Adoption Index (Composite)",
        data: compData,
        borderColor: cssVar("--ink"),
        backgroundColor: "rgba(29, 78, 216, 0.08)",
        borderWidth: 2.8,
        fill: true,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 5,
      },
    ];

    if (state.showCoreOverlay) {
      datasets.push({
        label: "Core AI Adoption & Compute (Driver)",
        data: coreData,
        borderColor: cssVar("--primary"),
        borderWidth: 1.8,
        borderDash: [5, 4],
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
      });
    }

    if (state.showImpactOverlay) {
      datasets.push({
        label: "Real-World Impact (8 Domains)",
        data: impactData,
        borderColor: cssVar("--accent-teal"),
        borderWidth: 1.8,
        fill: false,
        tension: 0.25,
        pointRadius: 0,
        pointHoverRadius: 4,
      });
    }

    if (state.charts.hero) state.charts.hero.destroy();
    const ctx = document.getElementById("hero-index-chart").getContext("2d");
    const opts = commonChartOptions(0, 105, "Index Score (0–100)");
    opts.plugins.milestoneLines = { milestones, labels };

    state.charts.hero = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: opts,
      plugins: [milestonePlugin],
    });
  }

  function renderDomainScorecard() {
    const tbody = document.getElementById("domain-scorecard-body");
    tbody.innerHTML = state.data.domains
      .map((d) => {
        const weightPct = `${(d.weight * 100).toFixed(0)}%`;
        const score = d.latest_score !== null ? d.latest_score.toFixed(1) : "—";
        const corr = d.corr_with_core !== null ? d.corr_with_core.toFixed(2) : "—";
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
            <td><span class="delta-pill ${deltaClass(d.yoy_pts)}">${formatDelta(d.yoy_pts, "")}</span></td>
            <td><span class="delta-pill ${deltaClass(d.span_pts)}">${formatDelta(d.span_pts, "")}</span></td>
            <td class="mono">${corr}</td>
            <td>${buildSparklineSVG(d.scores, d.color)}</td>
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

    grid.innerHTML = vars
      .map((v) => {
        const dom = domainById(v.domain);
        const isSelected = state.selectedVarIds.includes(v.id);
        const dirBadge = v.direction === 1 ? "+ Direct" : "− Inverted";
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
              ${buildSparklineSVG(v.raw, dom.color)}
            </div>

            <p class="var-desc">${v.description}</p>

            <div class="var-footer">
              <span>
                YoY: <strong class="mono">${formatDelta(v.yoy_pct, "%")}</strong>
                &nbsp;·&nbsp;Score: <strong class="mono">${v.latest_normalized !== null ? v.latest_normalized.toFixed(0) : "—"}/100</strong>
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
          ? "Winsorized 0–100 normalized scores aligned to AI adoption/impact polarity. Click cards below to toggle up to 4 series."
          : "Rebased to 100 at each indicator's earliest observed quarter (raw direction).";
    }

    const datasets = activeVars.map((v, i) => ({
      label: mode === "raw" ? `${v.name} (${v.unit})` : v.name,
      data: v[mode],
      borderColor: palette[i % palette.length],
      backgroundColor: "rgba(29, 78, 216, 0.06)",
      borderWidth: 2.2,
      fill: activeVars.length === 1,
      tension: 0.22,
      pointRadius: 0,
      pointHoverRadius: 4,
      spanGaps: true,
    }));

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

    state.charts.explorer = new Chart(ctx, {
      type: "line",
      data: { labels: state.data.quarters, datasets },
      options: commonChartOptions(yMin, yMax, yTitle),
    });
  }

  /* ---------- Weight Lab Simulator ---------- */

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
    const { quarters, composite } = state.data;
    const customSeries = computeCustomSeries(state.customWeights);
    const baseline = composite.scores;

    const latestCustom = customSeries[customSeries.length - 1];
    const latestBase = baseline[baseline.length - 1];
    const diff = latestCustom !== null && latestBase !== null ? latestCustom - latestBase : null;

    const idx22 = quarters.indexOf("2022-Q4");
    const postYrs = (quarters.length - 1 - idx22) / 4;
    const postPace =
      idx22 >= 0 && postYrs > 0 && customSeries[idx22] !== null
        ? (latestCustom - customSeries[idx22]) / postYrs
        : null;

    document.getElementById("sim-latest-score").textContent =
      latestCustom !== null ? `${latestCustom.toFixed(1)}` : "--";
    document.getElementById("sim-delta-baseline").textContent =
      diff !== null ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)} pts` : "--";
    document.getElementById("sim-post-pace").textContent =
      postPace !== null ? `+${postPace.toFixed(1)}/yr` : "--";

    if (state.charts.weightLab) state.charts.weightLab.destroy();
    const ctx = document.getElementById("weight-lab-chart").getContext("2d");
    state.charts.weightLab = new Chart(ctx, {
      type: "line",
      data: {
        labels: quarters,
        datasets: [
          {
            label: "Custom AI Adoption Index",
            data: customSeries,
            borderColor: cssVar("--primary"),
            backgroundColor: "rgba(29, 78, 216, 0.08)",
            borderWidth: 2.6,
            fill: true,
            tension: 0.25,
            pointRadius: 0,
            pointHoverRadius: 5,
          },
          {
            label: "Balanced Baseline Index",
            data: baseline,
            borderColor: cssVar("--ink-muted"),
            borderWidth: 1.8,
            borderDash: [5, 4],
            fill: false,
            tension: 0.25,
            pointRadius: 0,
            pointHoverRadius: 4,
          },
        ],
      },
      options: commonChartOptions(0, 105, "Index Score (0–100)"),
    });
  }

  function exportCustomIndexCSV() {
    const { quarters, composite } = state.data;
    const customSeries = computeCustomSeries(state.customWeights);
    const lines = ["quarter,custom_ai_adoption_index,balanced_baseline_index,delta"];
    quarters.forEach((q, i) => {
      const c = customSeries[i];
      const b = composite.scores[i];
      const d = c !== null && b !== null ? (c - b).toFixed(2) : "";
      lines.push(`${q},${c ?? ""},${b ?? ""},${d}`);
    });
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
      `Pipeline executed ${m.generated_at_utc} (${m.duration_seconds}s) · ${m.variables_succeeded}/${m.variables_total} variables succeeded across ${m.unique_sources} public sources.`;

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

    if (viewId === "explorer") {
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
    if (state.activeView === "explorer") renderExplorerChart();
    if (state.activeView === "weight-lab") renderWeightLabChart();
  }

  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.getAttribute("data-view")));
    });

    document.querySelectorAll("button[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.heroRange = btn.getAttribute("data-range");
        document.querySelectorAll("button[data-range]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        renderHeroChart();
      });
    });

    document.getElementById("toggle-core-overlay").addEventListener("change", (e) => {
      state.showCoreOverlay = e.target.checked;
      renderHeroChart();
    });

    document.getElementById("toggle-impact-overlay").addEventListener("change", (e) => {
      state.showImpactOverlay = e.target.checked;
      renderHeroChart();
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

    document.getElementById("export-custom-csv-btn").addEventListener("click", exportCustomIndexCSV);
    document.getElementById("reset-weights-btn").addEventListener("click", () => {
      state.activePreset = "balanced";
      state.customWeights = { ...state.data.presets.balanced.weights };
      renderWeightLabControls();
      renderWeightLabChart();
    });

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
