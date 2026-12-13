/* Nordic power price dashboard: reads data/prices.json and data/generation.json */
(function () {
  "use strict";

  const ZONES = ["SE1", "SE2", "SE3", "SE4"];
  const CITY = { SE1: "Luleå", SE2: "Sundsvall", SE3: "Stockholm", SE4: "Malmö" };
  const ZCOL = { SE1: "--s1", SE2: "--s2", SE3: "--s3", SE4: "--s4" };
  const SOURCES = ["Hydro", "Nuclear", "Wind", "Solar", "Other"];
  const SCOL = { Hydro: "--s1", Nuclear: "--s2", Wind: "--s3", Solar: "--s4", Other: "--s5" };
  const UNIT = { ore: "öre/kWh", eur: "EUR/MWh" };

  const state = { day: "today", unit: "ore", zone: "SE3" };
  let P = null, G = null, charts = {};

  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const nf1 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
  const fmt = (v) => (v == null || isNaN(v) ? "–" : nf1.format(v));
  const mean = (a) => { const b = a.filter((x) => x != null && !isNaN(x)); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : null; };
  const hh = (h) => String(((h % 24) + 24) % 24).padStart(2, "0") + ":00";

  function stockholmDate(offsetDays) {
    const d = new Date(Date.now() + (offsetDays || 0) * 864e5);
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function prettyDate(iso, withYear) {
    const d = new Date(iso + "T12:00:00Z");
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: withYear ? "numeric" : undefined, timeZone: "UTC" });
  }
  function addDays(iso, n) {
    const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  /* ---------- data helpers ---------- */
  function dayKeys() { return Object.keys(P.days).sort(); }
  function resolveDays() {
    const keys = dayKeys();
    const real = stockholmDate(0);
    let today = keys.filter((k) => k <= real).pop() || keys[keys.length - 1];
    const tomorrow = addDays(today, 1);
    return { today, tomorrow: P.days[tomorrow] ? tomorrow : null, stale: today !== real };
  }
  function selectedKey() { const r = resolveDays(); return state.day === "tomorrow" && r.tomorrow ? r.tomorrow : r.today; }

  // series for one day and zone: [{label, v}] at the best resolution we have
  function daySeries(key, z) {
    const det = P.detail && P.detail[key] && P.detail[key][z];
    if (det && det.length) return det.map((r) => ({ label: r[0], v: state.unit === "ore" ? r[1] : r[2] }));
    const arr = P.days[key][z][state.unit];
    return arr.map((v, h) => ({ label: hh(h), v }));
  }
  function hourly(key, z) { return P.days[key] && P.days[key][z] ? P.days[key][z][state.unit] : null; }
  function dailyAvg(key, z) { const h = hourly(key, z); return h ? mean(h) : null; }

  function hourProfile(z, nDays, endKey) {
    const keys = dayKeys().filter((k) => k <= endKey).slice(-nDays);
    const prof = [];
    for (let h = 0; h < 24; h++) prof.push(mean(keys.map((k) => (hourly(k, z) || [])[h])));
    return { prof, n: keys.length };
  }
  function bestBlock(arr, len, cheapest) {
    let best = null;
    for (let i = 0; i + len <= arr.length; i++) {
      const seg = arr.slice(i, i + len);
      if (seg.some((x) => x == null)) continue;
      const m = mean(seg);
      if (best == null || (cheapest ? m < best.m : m > best.m)) best = { i, m };
    }
    return best;
  }

  /* ---------- rendering ---------- */
  function legend(el, items, square) {
    el.innerHTML = items.map(([name, col, extra]) =>
      `<span><i class="${square ? "sq" : ""}" style="background:${css(col)}"></i>${name}${extra ? ` <span style="color:var(--muted)">${extra}</span>` : ""}</span>`).join("");
  }

  function baseOpts(yTitle) {
    const grid = css("--grid"), muted = css("--muted"), ink = css("--ink"), surface = css("--surface");
    return {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: ink, titleColor: surface, bodyColor: surface, padding: 10, boxPadding: 4,
          usePointStyle: true, titleFont: { family: "Inter", weight: "600" }, bodyFont: { family: "Inter" },
        },
      },
      scales: {
        x: { grid: { display: false }, border: { color: css("--line") }, ticks: { color: muted, font: { family: "Inter", size: 11 }, maxRotation: 0, autoSkipPadding: 14 } },
        y: { grid: { color: grid }, border: { display: false }, ticks: { color: muted, font: { family: "Inter", size: 11 } },
             title: { display: !!yTitle, text: yTitle, color: muted, font: { family: "Inter", size: 11 } } },
      },
    };
  }
  function draw(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart($(id), cfg); }

  function renderUpdated() {
    const r = resolveDays();
    const t = new Date(P.updated);
    const when = t.toLocaleString("en-GB", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    $("updated").textContent = `Data updated ${when} (Stockholm time)` + (r.stale ? ` · showing latest available day, ${prettyDate(r.today, true)}` : "") + ". Spot prices excl. VAT and fees.";
    const tb = document.querySelector('#daySeg [data-day="tomorrow"]');
    tb.disabled = !r.tomorrow;
    tb.title = r.tomorrow ? "" : "Published around 13:00 Swedish time";
    if (!r.tomorrow && state.day === "tomorrow") setPressed("daySeg", "day", (state.day = "today"));
  }

  function renderKpis() {
    const key = selectedKey(), u = UNIT[state.unit];
    let html = "";
    const avgs = {};
    ZONES.forEach((z) => {
      const s = daySeries(key, z), vals = s.map((x) => x.v);
      const avg = mean(vals); avgs[z] = avg;
      let lo = 0, hi = 0;
      vals.forEach((v, i) => { if (v < vals[lo]) lo = i; if (v > vals[hi]) hi = i; });
      html += `<div class="kpi"><div class="z"><i style="background:${css(ZCOL[z])}"></i>${z} <span class="city">${CITY[z]}</span></div>
        <div class="v">${fmt(avg)}<span class="u">${u}</span></div>
        <div class="r">Low ${fmt(vals[lo])} at ${s[lo] ? s[lo].label : "–"} · High ${fmt(vals[hi])} at ${s[hi] ? s[hi].label : "–"}</div></div>`;
    });
    const gap = avgs.SE4 - avgs.SE1;
    const ratio = avgs.SE1 > 0.5 ? avgs.SE4 / avgs.SE1 : null;
    html += `<div class="kpi gap"><div class="z">South–north gap</div>
      <div class="v">${gap >= 0 ? "+" : ""}${fmt(gap)}<span class="u">${u}</span></div>
      <div class="r">SE4 minus SE1, daily average${ratio && ratio > 1.15 ? ` · SE4 is ${nf1.format(ratio)}× SE1` : ""}</div></div>`;
    $("kpis").innerHTML = html;
    $("dayTitle").textContent = `Day-ahead price per zone, ${prettyDate(key, true)} (${UNIT[state.unit]})`;
  }

  function renderDayChart() {
    const key = selectedKey();
    const series = ZONES.map((z) => daySeries(key, z));
    const labels = series[0].map((x) => x.label);
    legend($("zoneLegend"), ZONES.map((z) => [z, ZCOL[z], CITY[z]]));
    const opts = baseOpts(UNIT[state.unit]);
    opts.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)} ${UNIT[state.unit]}` };
    opts.scales.x.ticks.callback = function (v, i) { const l = labels[i]; const step = window.innerWidth < 600 ? 6 : 3; return l && l.endsWith(":00") && (parseInt(l, 10) % step === 0) ? l : null; };
    opts.scales.x.ticks.autoSkip = false;
    draw("dayChart", {
      type: "line",
      data: { labels, datasets: ZONES.map((z, i) => ({
        label: z, data: series[i].map((x) => x.v), borderColor: css(ZCOL[z]), backgroundColor: css(ZCOL[z]),
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHoverBorderColor: css("--surface"), pointHoverBorderWidth: 2,
        stepped: "before", spanGaps: true })) },
      options: opts,
    });
    // table view (hourly)
    let t = `<table><thead><tr><th>Hour</th>${ZONES.map((z) => `<th>${z}</th>`).join("")}</tr></thead><tbody>`;
    for (let h = 0; h < 24; h++) t += `<tr><td>${hh(h)}</td>${ZONES.map((z) => `<td>${fmt((hourly(key, z) || [])[h])}</td>`).join("")}</tr>`;
    $("dayTable").innerHTML = t + `</tbody></table><p class="note">Hourly averages in ${UNIT[state.unit]}.</p>`;
  }

  function renderCheap() {
    const z = state.zone, key = selectedKey(), u = UNIT[state.unit];
    $("zoneSeg").innerHTML = ZONES.map((x) => `<button data-zone="${x}" aria-pressed="${x === z}">${x}</button>`).join("");
    const today = hourly(key, z) || [];
    const blk = bestBlock(today, 3, true), dayAvg = mean(today);
    const { prof, n } = hourProfile(z, 30, resolveDays().today);
    const cheap = bestBlock(prof, 3, true), peak = bestBlock(prof, 3, false);
    let msg = "";
    if (blk) {
      const pct = dayAvg > 0 ? Math.round((1 - blk.m / dayAvg) * 100) : null;
      msg = `<b>${hh(blk.i)}–${hh(blk.i + 3)}</b>Cheapest 3 hours in ${z} on ${prettyDate(key)}: ${fmt(blk.m)} ${u}` +
        (pct != null && pct > 0 ? `, ${pct}% below that day's average.` : ".");
    }
    if (cheap && peak) msg += `<div style="margin-top:6px;font-size:13px;color:var(--body)">Over the last ${n} days the cheapest block was usually ${hh(cheap.i)}–${hh(cheap.i + 3)} and the most expensive ${hh(peak.i)}–${hh(peak.i + 3)}.</div>`;
    $("cheapCallout").innerHTML = msg || "No price data for this day yet.";

    const zc = css(ZCOL[z]), mb = css("--muted-bar");
    const opts = baseOpts(u);
    opts.interaction = { mode: "index", intersect: false };
    opts.plugins.tooltip.callbacks = { title: (c) => `${c[0].label}–${hh(c[0].dataIndex + 1)}`, label: (c) => ` Avg ${fmt(c.parsed.y)} ${u}` };
    opts.scales.x.ticks.callback = (v, i) => (i % (window.innerWidth < 600 ? 6 : 3) === 0 ? hh(i) : null);
    opts.scales.x.ticks.autoSkip = false;
    draw("hourChart", {
      type: "bar",
      data: { labels: prof.map((_, h) => hh(h)), datasets: [{
        data: prof, backgroundColor: prof.map((_, h) => (cheap && h >= cheap.i && h < cheap.i + 3 ? zc : mb)),
        borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom", barPercentage: 0.82, categoryPercentage: 0.92 }] },
      options: opts,
    });
  }

  function renderHistory() {
    const keys = dayKeys().filter((k) => k <= resolveDays().today);
    legend($("zoneLegend2"), ZONES.map((z) => [z, ZCOL[z], CITY[z]]));
    $("histSub").textContent = `Daily average day-ahead price, ${prettyDate(keys[0])} – ${prettyDate(keys[keys.length - 1], true)} (${UNIT[state.unit]})`;
    const opts = baseOpts(UNIT[state.unit]);
    opts.plugins.tooltip.callbacks = { title: (c) => prettyDate(keys[c[0].dataIndex], true), label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)}` };
    opts.scales.x.ticks.maxTicksLimit = 8;
    draw("histChart", {
      type: "line",
      data: { labels: keys.map((k) => prettyDate(k)), datasets: ZONES.map((z) => ({
        label: z, data: keys.map((k) => dailyAvg(k, z)), borderColor: css(ZCOL[z]), backgroundColor: css(ZCOL[z]),
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHoverBorderColor: css("--surface"), pointHoverBorderWidth: 2, tension: 0.15, spanGaps: true })) },
      options: opts,
    });
  }

  function genKeys() { return G && G.days ? Object.keys(G.days).sort() : []; }

  function renderMix() {
    const keys = genKeys();
    if (!keys.length) {
      if (charts.mixChart) { charts.mixChart.destroy(); delete charts.mixChart; }
      $("mixChart").parentElement.innerHTML = '<div class="empty">Generation data is being collected. It appears after the next daily update.</div>';
      return;
    }
    legend($("mixLegend"), SOURCES.map((s) => [s, SCOL[s]]), true);
    $("mixSub").textContent = `Daily electricity generation by source, GWh per day, ${prettyDate(keys[0])} – ${prettyDate(keys[keys.length - 1], true)}`;
    const opts = baseOpts("GWh/day");
    opts.scales.x.stacked = true; opts.scales.y.stacked = true;
    opts.scales.x.ticks.maxTicksLimit = 8;
    opts.plugins.tooltip.callbacks = {
      title: (c) => prettyDate(keys[c[0].dataIndex], true),
      label: (c) => ` ${c.dataset.label}: ${nf0.format(c.parsed.y)} GWh`,
      footer: (c) => { const tot = c.reduce((s, x) => s + x.parsed.y, 0); return `Total ${nf0.format(tot)} GWh`; },
    };
    const surface = css("--surface");
    draw("mixChart", {
      type: "bar",
      data: { labels: keys.map((k) => prettyDate(k)), datasets: SOURCES.map((s) => ({
        label: s, data: keys.map((k) => G.days[k][s] || 0), backgroundColor: css(SCOL[s]),
        borderColor: surface, borderWidth: { top: 1 }, borderSkipped: false, barPercentage: 0.9, categoryPercentage: 0.95 })) },
      options: opts,
    });
    const last = keys.slice(-30);
    const tot = (s) => last.reduce((a, k) => a + (G.days[k][s] || 0), 0);
    const all = SOURCES.reduce((a, s) => a + tot(s), 0) || 1;
    const share = (x) => Math.round((x / all) * 100) + "%";
    $("mixStats").innerHTML =
      `<div><b>${share(tot("Hydro") + tot("Nuclear") + tot("Wind") + tot("Solar"))}</b><span>Hydro, nuclear, wind and solar, last ${last.length} days</span></div>` +
      `<div><b>${share(tot("Hydro"))}</b><span>Hydro share</span></div>` +
      `<div><b>${share(tot("Wind"))}</b><span>Wind share</span></div>`;
  }

  function renderInsights() {
    const u = UNIT[state.unit], today = resolveDays().today;
    const keys = dayKeys().filter((k) => k <= today);
    const avgZ = (z, ks) => mean(ks.map((k) => dailyAvg(k, z)));
    const se1 = avgZ("SE1", keys), se4 = avgZ("SE4", keys), se3 = avgZ("SE3", keys);
    const southDays = keys.filter((k) => dailyAvg(k, "SE4") > dailyAvg(k, "SE1") * 1.1).length;
    const ratio = se1 > 0.5 ? se4 / se1 : null;

    // 2: timing (SE3 profile, 30 days)
    const { prof, n } = hourProfile("SE3", 30, today);
    const cheap = bestBlock(prof, 3, true), peak = bestBlock(prof, 3, false);
    const spreads = keys.slice(-30).map((k) => { const h = (hourly(k, "SE4") || []).filter((x) => x != null); return h.length ? Math.max(...h) - Math.min(...h) : null; });
    const spread = mean(spreads);
    let saving = null; // kr per month for 10 kWh/day moved from peak to cheapest block
    if (cheap && peak && state.unit === "ore") saving = ((peak.m - cheap.m) * 10 * 30) / 100;

    // 3: wind vs price
    let windHtml = "";
    const gk = genKeys().filter((k) => P.days[k]);
    if (gk.length >= 16) {
      const sorted = gk.slice().sort((a, b) => (G.days[a].Wind || 0) - (G.days[b].Wind || 0));
      const q = Math.max(3, Math.floor(sorted.length / 4));
      const calm = mean(sorted.slice(0, q).map((k) => dailyAvg(k, "SE3")));
      const windy = mean(sorted.slice(-q).map((k) => dailyAvg(k, "SE3")));
      const pct = calm > 0 ? Math.round((1 - windy / calm) * 100) : null;
      windHtml = `<div class="n">03 · WIND</div><h3>Windy days are cheap days</h3>
        <div class="big">${pct != null ? (pct >= 0 ? "−" + pct + "%" : "+" + -pct + "%") : "–"}<small>SE3 price on the windiest days</small></div>
        <p>On the windiest quarter of the last ${gk.length} days, SE3 averaged <b>${fmt(windy)} ${u}</b>, against <b>${fmt(calm)} ${u}</b> on the calmest quarter. Wind has almost zero running cost, so it pushes expensive plants out of the merit order, and hydro owners can save water for later.</p>
        <p class="so"><b>So what:</b> more wind means more volatile prices. That raises the value of anything flexible: batteries, hydro storage, and demand that can wait.</p>`;
    } else {
      windHtml = `<div class="n">03 · WIND</div><h3>Windy days are cheap days</h3>
        <p>Wind has almost zero running cost, so on windy days it pushes expensive plants out of the merit order and prices fall. This card fills in with numbers once enough generation data has been collected.</p>
        <p class="so"><b>So what:</b> more wind means more volatile prices, which raises the value of flexibility.</p>`;
    }

    $("ins").innerHTML =
      `<div class="in"><div class="n">01 · GEOGRAPHY</div><h3>The south pays for a grid bottleneck</h3>
        <div class="big">${ratio ? nf1.format(ratio) + "×" : "–"}<small>SE4 vs SE1, ${keys.length}-day average</small></div>
        <p>SE4 (Malmö) averaged <b>${fmt(se4)} ${u}</b> against <b>${fmt(se1)} ${u}</b> in SE1 (Luleå), and was more than 10% dearer on <b>${southDays} of ${keys.length} days</b>. Most hydro and wind sits in the north, while demand sits in the south, where Barsebäck and Ringhals 1–2 have closed. The north–south lines hit their limit, and SE4 imports prices from Germany, Denmark and Poland.</p>
        <p class="so"><b>So what:</b> where you build matters. Cheap power draws industry like green steel and data centres north. Grid upgrades, local supply and storage are worth the most in the south.</p></div>` +
      `<div class="in"><div class="n">02 · TIMING</div><h3>The same kilowatt-hour costs more at ${peak ? hh(peak.i) : "18:00"}</h3>
        <div class="big">${cheap && peak && cheap.m > 0 ? nf1.format(peak.m / cheap.m) + "×" : "–"}<small>SE3 evening peak vs cheapest hours</small></div>
        <p>Over the last ${n} days in SE3, ${cheap ? hh(cheap.i) + "–" + hh(cheap.i + 3) : "night"} averaged <b>${cheap ? fmt(cheap.m) : "–"} ${u}</b> and ${peak ? hh(peak.i) + "–" + hh(peak.i + 3) : "the peak"} averaged <b>${peak ? fmt(peak.m) : "–"} ${u}</b>.${saving != null ? ` Moving 10 kWh a day of EV charging into the cheap hours saves about <b>${nf0.format(saving)} kr a month</b> on spot price alone.` : ""}</p>
        <p class="so"><b>So what:</b> the average daily gap between the highest and lowest price in SE4 was <b>${fmt(spread)} ${u}</b>. That spread is what pays for batteries, smart charging and demand response.</p></div>` +
      `<div class="in">${windHtml}</div>`;
  }

  function renderAll() {
    renderUpdated(); renderKpis(); renderDayChart(); renderCheap(); renderHistory(); renderMix(); renderInsights();
  }

  function setPressed(segId, attr, val) {
    document.querySelectorAll(`#${segId} button`).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset[attr] === val)));
  }

  /* ---------- events ---------- */
  $("daySeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b || b.disabled) return; state.day = b.dataset.day; setPressed("daySeg", "day", state.day); renderAll(); });
  $("unitSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.unit = b.dataset.unit; setPressed("unitSeg", "unit", state.unit); renderAll(); });
  $("zoneSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.zone = b.dataset.zone; renderCheap(); });
  $("themeBtn").addEventListener("click", () => {
    const t = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("vj-theme", t); } catch (e) {}
    if (P) renderAll();
  });

  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => P && renderAll(), 250); });

  /* ---------- load ---------- */
  const bust = "?v=" + Math.floor(Date.now() / 6e5);
  Promise.all([
    fetch("data/prices.json" + bust).then((r) => (r.ok ? r.json() : null)),
    fetch("data/generation.json" + bust).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]).then(([p, g]) => {
    if (!p || !p.days || !Object.keys(p.days).length) throw new Error("no price data");
    P = p; G = g;
    if (window.Chart) { Chart.defaults.font.family = "Inter, system-ui, sans-serif"; }
    renderAll();
  }).catch((err) => {
    console.error(err);
    $("updated").textContent = "Could not load the data right now. Please refresh in a minute.";
  });
})();
