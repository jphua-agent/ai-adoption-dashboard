# Global AI Adoption Index (2016–2026)

An automated 10-year empirical data pipeline and interactive web dashboard that tracks **29 real-world variables across 9 domains** and collates them into a weighted **Global AI Adoption Index (0–100)**.

**Live Dashboard (GitHub Pages):** https://jphua-agent.github.io/ai-adoption-dashboard/

---

## Architecture

```
9 Live Public APIs / Open Datasets
  (FRED, Epoch AI, Our World in Data / IEA / Stanford HAI,
   OpenAlex, ClinicalTrials.gov, Wikimedia, Federal Register,
   CISA KEV, World Bank)
          │
          ▼
pipeline/run_pipeline.py  (Zero-dependency Python 3.12 ETL + Forecast)
  ├── Quarterly harmonization (2016-Q1 .. 2026-Q4)
  ├── Log10 transforms & winsorized 3rd–97th percentile 0–100 scaling
  ├── Polarity alignment (+ direct / − inverted)
  ├── Domain sub-indices (9 pillars) & weighted Composite Index
  ├── 10-year Pearson correlation matrix (Core AI Driver vs. Impact)
  └── 12-month (4-quarter) CV-tuned Holt Damped Trend forecasts (80% / 95% CI)
          │
          ▼
docs/data/
  ├── dashboard_data.json            (Full dataset, forecasts, audit log)
  ├── ai_adoption_index.csv          (Composite & 9 domain sub-indices)
  ├── ai_adoption_forecast_12m.csv   (12M composite, bands, scenarios & domains)
  └── variables_raw.csv              (Raw quarterly series for all 29 variables)
          │
          ▼
docs/ (Static HTML5 / Vanilla CSS / Chart.js -> GitHub Pages)
```

---

## Domains & Default Weights

| Domain | Role | Weight | Indicators |
| :--- | :--- | :---: | :--- |
| **Core AI Adoption & Compute** | Driver | 24% | Frontier training compute (log10 FLOP), global private AI investment, notable models released, enterprise AI adoption rate |
| **Macroeconomics & Productivity** | Impact | 13% | Nonfarm labor productivity, IP & software fixed investment, new business applications, labor share of income (−) |
| **Labor Markets & Workforce** | Impact | 13% | Computer systems design employment, software job postings (−), bachelor's+ unemployment, mean unemployment duration |
| **Energy, Grid & Hardware** | Impact | 14% | U.S. data center electricity share, semiconductor production, electricity prices, copper price, electric power generation |
| **Science, R&D & Healthcare** | Impact | 10% | Private R&D investment, AI share of global scholarly works, AI/ML clinical trials initiated |
| **Education & Human Capital** | Impact | 7% | Entry-level (age 20–24) unemployment, college tuition CPI, global tertiary enrollment |
| **Information & Media Ecosystem** | Impact | 6% | English Wikipedia human pageviews (−), global AI research volume |
| **Security & Governance** | Impact | 8% | Federal Register AI rulemaking filings, CISA Known Exploited Vulnerabilities |
| **Demographics & Society** | Impact | 5% | Global old-age dependency ratio, U.S. labor force participation rate (−) |

---

## Index Methodology

1. **Frequency Alignment:** Daily and monthly series are aggregated to quarterly means. Annual series are linearly interpolated across observed years (no forward extrapolation beyond the latest reported year). Current in-progress quarter event counts are prorated by elapsed days.
2. **Normalization (0–100):** Exponential variables (training FLOPs, global private AI investment) undergo a `log10` transform. Each series is then scaled to `[0, 100]` using winsorized 3rd–97th percentile bounds so single-quarter shocks (such as Q2 2020 COVID-19 lockdown spikes) do not compress 10-year structural variation. Inverted indicators (`direction = -1`) use `100 - score`.
3. **Domain Sub-Indices & Composite:** Within each domain, scores are combined via weighted averages (renormalizing weights cleanly when newer series start after 2016). The 9 domain sub-indices are then collated using the domain weights above (and can be customized live in the **Weight Lab** tab).

---

## Running Locally

```bash
# 1. Refresh all 29 live datasets (requires Python 3.12+, zero pip packages)
python3 pipeline/run_pipeline.py

# 2. Preview the static dashboard locally
python3 -m http.server 8080 --directory docs
```

## Automated Updates

[`.github/workflows/update-data.yml`](.github/workflows/update-data.yml) runs every Monday at 08:00 UTC (and on manual `workflow_dispatch`) to re-fetch live public data, recompute the index, commit updated JSON/CSV files, and trigger GitHub Pages redeployment.
