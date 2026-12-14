/* Nordic power price dashboard
   Reads data/prices.json, data/generation.json and data/neighbours.json (all written daily by a GitHub Action). */
(function () {
  "use strict";

  const ZONES = ["SE1", "SE2", "SE3", "SE4"];
  const CITY = { SE1: "Luleå", SE2: "Sundsvall", SE3: "Stockholm", SE4: "Malmö" };
  const ZCOL = { SE1: "--s1", SE2: "--s2", SE3: "--s3", SE4: "--s4" };
  const NBCOL = { "DE-LU": "--s5", DK2: "--s6", DK1: "--s7", PL: "--s8" };
  const SOURCES = ["Hydro", "Nuclear", "Wind", "Solar", "Other"];
  const SCOL = { Hydro: "--s1", Nuclear: "--s2", Wind: "--s3", Solar: "--s4", Other: "--s5" };
  const CO2 = { Hydro: 24, Nuclear: 12, Wind: 11, Solar: 41, Other: 230 }; // IPCC AR5 median, g CO2e/kWh
  const UNIT = { ore: "öre/kWh", eur: "EUR/MWh" };
  const APPS = [
    { id: "ev", name: "EV charging", kwh: 22, h: 6, icon: "🚗" },
    { id: "wash", name: "Washing machine", kwh: 1.0, h: 2, icon: "🧺" },
    { id: "dish", name: "Dishwasher", kwh: 1.2, h: 2, icon: "🍽️" },
    { id: "sauna", name: "Sauna", kwh: 9, h: 1, icon: "🧖" },
    { id: "custom", name: "Custom", kwh: 5, h: 3, icon: "⚙️" },
  ];
  const ZINFO = {
    SE1: { t: "SE1 · Luleå, far north", p: ["Huge hydro on the Lule and Skellefte rivers, plus fast-growing wind.", "Few people, so it makes far more power than it uses.", "Cheap power is why green steel (Stegra in Boden, HYBRIT) is being built here."] },
    SE2: { t: "SE2 · Sundsvall, middle north", p: ["Sweden's biggest hydro region (Indalsälven, Ångermanälven) and lots of wind.", "Also a surplus zone. Its power flows south over the main north–south lines.", "Prices usually move together with SE1."] },
    SE3: { t: "SE3 · Stockholm, central", p: ["Most of Sweden's demand: Stockholm and Göteborg, industry, data centres.", "Nuclear at Forsmark, Ringhals and Oskarshamn keeps the base steady.", "Links to Norway, Finland and Denmark, so continental prices leak in when the wind drops."] },
    SE4: { t: "SE4 · Malmö, south", p: ["Little local generation since Barsebäck closed. It relies on power from the north and from abroad.", "Cables to Germany, Denmark, Poland and Lithuania tie its price to the continent.", "The most expensive zone, and the best case for batteries and local supply."] },
  };

  const state = { day: "today", pick: null, unit: "ore", zone: "SE3", planZone: "SE3", app: "ev", custom: { h: 3, kwh: 5 }, myStart: null,
    histRange: 90, hidden: {}, nb: {}, gapPair: "SE4-SE1", gapRange: 90, mixRange: 60, mixMode: "mix", month: null, infoZone: "SE4" };
  let P = null, G = null, N = null;
  const charts = {};

  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const nf1 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
  const fmt = (v) => (v == null || isNaN(v) ? "–" : nf1.format(v));
  const mean = (a) => { const b = a.filter((x) => x != null && !isNaN(x)); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : null; };
  const hh = (h) => String(((h % 24) + 24) % 24).padStart(2, "0") + ":00";
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function stockholmDate() {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function prettyDate(iso, withYear) {
    return new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: withYear ? "numeric" : undefined, timeZone: "UTC" });
  }
  function weekday(iso) { return new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }); }
  function addDays(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function monthName(ym) { return new Date(ym + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }); }

  /* ---------------- data helpers ---------------- */
  const dayKeys = () => Object.keys(P.days).sort();
  function resolveDays() {
    const keys = dayKeys(), real = stockholmDate();
    const today = keys.filter((k) => k <= real).pop() || keys[keys.length - 1];
    const tomorrow = addDays(today, 1);
    return { today, tomorrow: P.days[tomorrow] ? tomorrow : null, stale: today !== real };
  }
  function selectedKey() {
    if (state.pick && P.days[state.pick]) return state.pick;
    const r = resolveDays();
    return state.day === "tomorrow" && r.tomorrow ? r.tomorrow : r.today;
  }
  function daySeries(key, z) {
    const det = P.detail && P.detail[key] && P.detail[key][z];
    if (det && det.length) return det.map((r) => ({ label: r[0], v: state.unit === "ore" ? r[1] : r[2] }));
    return P.days[key][z][state.unit].map((v, h) => ({ label: hh(h), v }));
  }
  function hourly(key, z, unit) { const d = P.days[key]; return d && d[z] ? d[z][unit || state.unit] : null; }
  const dailyAvg = (key, z, unit) => { const h = hourly(key, z, unit); return h ? mean(h) : null; };
  // EUR/MWh -> öre/kWh with that day's exchange rate (taken from the SE3 data)
  function fx(key) {
    const o = dailyAvg(key, "SE3", "ore"), e = dailyAvg(key, "SE3", "eur");
    return o != null && e ? o / e : 1.12;
  }
  function nbDaily(bzn, key) {
    const z = N && N.zones && N.zones[bzn];
    if (!z || !z.days[key]) return null;
    const e = mean(z.days[key]);
    if (e == null) return null;
    return state.unit === "eur" ? e : e * fx(key);
  }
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
  const genKeys = () => (G && G.days ? Object.keys(G.days).sort() : []);
  function co2(day) {
    const d = G.days[day];
    let tot = 0, em = 0;
    SOURCES.forEach((s) => { tot += d[s] || 0; em += (d[s] || 0) * CO2[s]; });
    return tot ? em / tot : null;
  }

  /* ---------------- chart helpers ---------------- */
  function baseOpts(yTitle) {
    const muted = css("--muted"), ink = css("--ink"), surface = css("--surface");
    return {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { backgroundColor: ink, titleColor: surface, bodyColor: surface, footerColor: surface, padding: 10, boxPadding: 4, usePointStyle: true,
          titleFont: { family: "Inter", weight: "600" }, bodyFont: { family: "Inter" }, footerFont: { family: "Inter", weight: "600" } },
      },
      scales: {
        x: { grid: { display: false }, border: { color: css("--line") }, ticks: { color: muted, font: { family: "Inter", size: 11 }, maxRotation: 0, autoSkipPadding: 14 } },
        y: { grid: { color: css("--grid") }, border: { display: false }, ticks: { color: muted, font: { family: "Inter", size: 11 } },
          title: { display: !!yTitle, text: yTitle, color: muted, font: { family: "Inter", size: 11 } } },
      },
    };
  }
  function draw(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart($(id), cfg); }
  const lineDs = (label, data, col, extra) => Object.assign({ label, data, borderColor: css(col), backgroundColor: css(col), borderWidth: 2, pointRadius: 0,
    pointHoverRadius: 4, pointHoverBorderColor: css("--surface"), pointHoverBorderWidth: 2, spanGaps: true }, extra || {});
  function chips(el, items, current, onPick, cls) {
    el.innerHTML = items.map(([val, label]) => `<button class="chip ${cls || ""}" data-v="${esc(val)}" aria-pressed="${String(val) === String(current)}">${label}</button>`).join("");
    el.onclick = (e) => { const b = e.target.closest("button"); if (b) onPick(b.dataset.v); };
  }
  function flash(id) {
    const el = $(id);
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  }
  // sequential colour: surface -> deep blue
  function seq(t) { return `color-mix(in oklab, ${css("--seq-hi")} ${Math.round(12 + t * 88)}%, ${css("--surface")})`; }

  /* ---------------- header + KPIs ---------------- */
  function renderUpdated() {
    const r = resolveDays();
    const when = new Date(P.updated).toLocaleString("en-GB", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    $("updated").textContent = `Data updated ${when} (Stockholm time)` + (r.stale ? ` · latest available day is ${prettyDate(r.today, true)}` : "") + ". Spot prices excl. VAT and fees.";
    const tb = document.querySelector('#daySeg [data-day="tomorrow"]');
    tb.disabled = !r.tomorrow;
    tb.title = r.tomorrow ? "" : "Published around 13:00 Swedish time";
    if (!r.tomorrow && state.day === "tomorrow") state.day = "today";
    document.querySelectorAll("#daySeg button").forEach((b) => b.setAttribute("aria-pressed", String(!state.pick && b.dataset.day === state.day)));
    const dp = $("datePick"), keys = dayKeys();
    dp.min = keys[0]; dp.max = keys[keys.length - 1];
    dp.value = state.pick || "";
    dp.classList.toggle("on", !!state.pick);
  }

  function renderKpis() {
    const key = selectedKey(), u = UNIT[state.unit], avgs = {};
    let html = "";
    ZONES.forEach((z) => {
      const s = daySeries(key, z), vals = s.map((x) => x.v);
      avgs[z] = mean(vals);
      let lo = 0, hi = 0;
      vals.forEach((v, i) => { if (v < vals[lo]) lo = i; if (v > vals[hi]) hi = i; });
      html += `<div class="kpi"><div class="z"><i style="background:${css(ZCOL[z])}"></i>${z} <span class="city">${CITY[z]}</span></div>
        <div class="v">${fmt(avgs[z])}<span class="u">${u}</span></div>
        <div class="r">Low ${fmt(vals[lo])} at ${s[lo] ? s[lo].label : "–"} · High ${fmt(vals[hi])} at ${s[hi] ? s[hi].label : "–"}</div></div>`;
    });
    const gap = avgs.SE4 - avgs.SE1, ratio = avgs.SE1 > 0.5 ? avgs.SE4 / avgs.SE1 : null;
    html += `<div class="kpi gap"><div class="z">South–north gap</div>
      <div class="v">${gap >= 0 ? "+" : ""}${fmt(gap)}<span class="u">${u}</span></div>
      <div class="r">SE4 minus SE1, daily average${ratio && ratio > 1.15 ? ` · SE4 is ${nf1.format(ratio)}× SE1` : ""}</div></div>`;
    $("kpis").innerHTML = html;
    $("dayTitle").textContent = `${weekday(key)} ${prettyDate(key, true)}, day-ahead price per zone (${u})`;
  }

  function renderDayChart() {
    const key = selectedKey(), series = ZONES.map((z) => daySeries(key, z)), labels = series[0].map((x) => x.label);
    $("zoneLegend").innerHTML = ZONES.map((z) => `<span><i style="background:${css(ZCOL[z])}"></i>${z} <span style="color:var(--muted)">${CITY[z]}</span></span>`).join("");
    const opts = baseOpts(UNIT[state.unit]);
    opts.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)} ${UNIT[state.unit]}` };
    opts.scales.x.ticks.autoSkip = false;
    opts.scales.x.ticks.callback = (v, i) => { const l = labels[i], step = window.innerWidth < 600 ? 6 : 3; return l && l.endsWith(":00") && parseInt(l, 10) % step === 0 ? l : null; };
    draw("dayChart", { type: "line", data: { labels, datasets: ZONES.map((z, i) => lineDs(z, series[i].map((x) => x.v), ZCOL[z], { stepped: "before" })) }, options: opts });
    let t = `<table><thead><tr><th>Hour</th>${ZONES.map((z) => `<th>${z}</th>`).join("")}</tr></thead><tbody>`;
    for (let h = 0; h < 24; h++) t += `<tr><td>${hh(h)}</td>${ZONES.map((z) => `<td>${fmt((hourly(key, z) || [])[h])}</td>`).join("")}</tr>`;
    $("dayTable").innerHTML = t + `</tbody></table><p class="note">Hourly averages in ${UNIT[state.unit]}.</p>`;
  }

  function renderCheap() {
    const z = state.zone, key = selectedKey(), u = UNIT[state.unit];
    $("zoneSeg").innerHTML = ZONES.map((x) => `<button data-zone="${x}" aria-pressed="${x === z}">${x}</button>`).join("");
    const day = hourly(key, z) || [], blk = bestBlock(day, 3, true), dayAvg = mean(day);
    const { prof, n } = hourProfile(z, 30, resolveDays().today);
    const cheap = bestBlock(prof, 3, true), peak = bestBlock(prof, 3, false);
    let msg = "";
    if (blk) {
      const pct = dayAvg > 0 ? Math.round((1 - blk.m / dayAvg) * 100) : null;
      msg = `<b>${hh(blk.i)}–${hh(blk.i + 3)}</b>Cheapest 3 hours in ${z} on ${prettyDate(key)}: ${fmt(blk.m)} ${u}` + (pct != null && pct > 0 ? `, ${pct}% below that day's average.` : ".");
    }
    if (cheap && peak) msg += `<div style="margin-top:6px;font-size:13px;color:var(--body)">Over the last ${n} days the cheapest block was usually ${hh(cheap.i)}–${hh(cheap.i + 3)} and the most expensive ${hh(peak.i)}–${hh(peak.i + 3)}.</div>`;
    $("cheapCallout").innerHTML = msg || "No price data for this day yet.";
    const zc = css(ZCOL[z]), mb = css("--muted-bar"), opts = baseOpts(u);
    opts.plugins.tooltip.callbacks = { title: (c) => `${c[0].label}–${hh(c[0].dataIndex + 1)}`, label: (c) => ` Avg ${fmt(c.parsed.y)} ${u}` };
    opts.scales.x.ticks.autoSkip = false;
    opts.scales.x.ticks.callback = (v, i) => (i % (window.innerWidth < 600 ? 6 : 3) === 0 ? hh(i) : null);
    draw("hourChart", { type: "bar", data: { labels: prof.map((_, h) => hh(h)), datasets: [{ data: prof,
      backgroundColor: prof.map((_, h) => (cheap && h >= cheap.i && h < cheap.i + 3 ? zc : mb)), borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: "bottom", barPercentage: 0.82, categoryPercentage: 0.92 }] }, options: opts });
  }

  /* ---------------- planner ---------------- */
  function renderPlanner() {
    const r = resolveDays();
    const key = state.pick || r.tomorrow || r.today;
    const z = state.planZone, app = APPS.find((a) => a.id === state.app);
    const H = app.id === "custom" ? state.custom.h : app.h, kwh = app.id === "custom" ? state.custom.kwh : app.kwh;
    const ore = hourly(key, z, "ore") || [];
    const isTomorrow = key === r.tomorrow && !state.pick;
    $("planSub").innerHTML = isTomorrow ? `Using <b>tomorrow's</b> prices (${weekday(key)} ${prettyDate(key)}), already published by Nord Pool.`
      : `Using prices for <b>${weekday(key)} ${prettyDate(key)}</b>.` + (!r.tomorrow && !state.pick ? " Tomorrow's prices arrive around 13:00." : "");
    chips($("planZone"), ZONES.map((x) => [x, `${x} ${CITY[x]}`]), z, (v) => { state.planZone = v; state.myStart = null; renderPlanner(); });
    chips($("planApp"), APPS.map((a) => [a.id, `${a.icon} ${a.name}`]), app.id, (v) => { state.app = v; state.myStart = null; renderPlanner(); });
    $("planCustom").style.display = app.id === "custom" ? "flex" : "none";
    $("planHours").value = state.custom.h; $("planHoursV").textContent = state.custom.h + " h"; $("planKwh").value = state.custom.kwh;

    // a run may continue past midnight into the next day when that day's prices are known
    const next = hourly(addDays(key, 1), z, "ore");
    const ext = next ? ore.concat(next.slice(0, H - 1)) : ore;
    const startsOk = (arr, cheapest) => { const b = bestBlock(arr, H, cheapest); return b && b.i < 24 ? b : null; };
    const best = startsOk(ext, true), worst = startsOk(ext, false);
    let my = null;
    if (state.myStart != null && state.myStart + H <= ext.length) my = { i: state.myStart, m: mean(ext.slice(state.myStart, state.myStart + H)) };
    else if (state.myStart != null) my = null;
    const kr = (b) => (b ? (b.m * kwh) / 100 : null);
    if (best && worst) {
      const save = kr(worst) - kr(best), pct = kr(worst) > 0 ? Math.round((save / kr(worst)) * 100) : 0;
      $("planResult").innerHTML = `<div class="when">Start at ${hh(best.i)}<small>${app.icon} ${esc(app.name)}, ${nf1.format(kwh)} kWh over ${H} h · done by ${hh(best.i + H)}${best.i + H > 24 ? " next day" : ""} · avg ${fmt(best.m)} öre/kWh</small></div>
        <div class="cmp">
          <div><b>${nf2.format(kr(best))} kr</b><span>at the best time</span></div>
          <div><b>${nf2.format(kr(worst))} kr</b><span>at the worst time (${hh(worst.i)})</span></div>
          <div><b>${my ? nf2.format(kr(my)) + " kr" : nf2.format(save) + " kr"}</b><span>${my ? `if you start at ${hh(my.i)}` : `saved (${pct}%)`}</span></div>
        </div>
        <p class="hint" style="margin-top:10px">${z} spot price only. Doing this every day for a month saves about <b>${nf0.format(save * 30)} kr</b>.</p>`;
    } else {
      $("planResult").innerHTML = `<div class="when">No full price curve for this day yet<small>Try another day or zone.</small></div>`;
    }
    if (state.myStart != null && !my) {
      $("planResult").insertAdjacentHTML("beforeend", `<p class="hint" style="margin-top:8px">A ${H}-hour run from ${hh(state.myStart)} needs the next day's prices, which are not out yet.</p>`);
    }
    const vals = ore.filter((x) => x != null), lo = Math.min(...vals), hi = Math.max(...vals);
    $("planStrip").innerHTML = ore.map((v, h) => {
      const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
      const inWin = best && h >= best.i && h < best.i + H, inMine = my && h >= my.i && h < my.i + H;
      return `<button style="background:${seq(t)}" class="${inWin ? "win" : ""} ${inMine ? "mine" : ""}" data-h="${h}" title="${hh(h)}–${hh(h + 1)}: ${fmt(v)} öre/kWh" aria-label="${hh(h)} ${fmt(v)} öre per kWh"></button>`;
    }).join("");
    $("planAxis").innerHTML = ore.map((_, h) => `<span>${String(h).padStart(2, "0")}</span>`).join("");
    $("scaleLo").textContent = `${fmt(lo)} öre`; $("scaleHi").textContent = `${fmt(hi)} öre/kWh`;
    $("scaleBar").style.background = `linear-gradient(90deg, ${seq(0)}, ${seq(0.5)}, ${seq(1)})`;
  }

  /* ---------------- gap explainer ---------------- */
  function renderCorridor() {
    const key = selectedKey(), u = state.unit === "ore" ? "öre" : "€";
    const avg = {};
    ZONES.forEach((z) => (avg[z] = dailyAvg(key, z)));
    const vals = ZONES.map((z) => avg[z]), lo = Math.min(...vals), hi = Math.max(...vals);
    const ink = css("--ink"), muted = css("--muted"), line = css("--line"), surface = css("--surface"), body = css("--body");
    const y = { SE1: 18, SE2: 128, SE3: 238, SE4: 348 };
    const nb = (x, yy, label) => `<g><rect x="${x}" y="${yy}" width="64" height="28" rx="8" fill="none" stroke="${line}" stroke-dasharray="3 3"/><text x="${x + 32}" y="${yy + 18}" text-anchor="middle" font-size="11" fill="${muted}">${label}</text></g>`;
    let svg = `<svg viewBox="0 0 300 500" role="img" aria-label="Sweden's four price zones from north to south with average prices">`;
    svg += nb(226, y.SE1 + 22, "Finland") + nb(10, y.SE2 + 22, "Norway") + nb(10, y.SE3 + 22, "Norway") + nb(226, y.SE3 + 22, "Finland");
    svg += nb(10, y.SE4 + 80, "Denmark") + nb(82, y.SE4 + 84, "Germany") + nb(154, y.SE4 + 84, "Poland") + nb(226, y.SE4 + 80, "Lithuania");
    ZONES.slice(0, 3).forEach((z, i) => {
      const n = ZONES[i + 1], gap = avg[n] - avg[z], y1 = y[z] + 72, y2 = y[n] - 2;
      svg += `<line x1="150" y1="${y1}" x2="150" y2="${y2 - 6}" stroke="${muted}" stroke-width="2"/><path d="M144 ${y2 - 8} L150 ${y2} L156 ${y2 - 8}" fill="${muted}"/>`;
      svg += `<text x="160" y="${(y1 + y2) / 2 + 4}" font-size="11.5" font-weight="600" fill="${body}">${gap >= 0 ? "+" : ""}${fmt(gap)} ${u}</text>`;
    });
    ZONES.forEach((z) => {
      const t = hi > lo ? (avg[z] - lo) / (hi - lo) : 0.5, sel = state.infoZone === z, txt = t > 0.55 ? surface : ink;
      svg += `<g class="node ${sel ? "sel" : ""}" data-z="${z}" tabindex="0" role="button" aria-label="${z} ${CITY[z]}">
        <rect x="80" y="${y[z]}" width="140" height="70" rx="14" fill="${seq(t)}" stroke="${sel ? ink : css(ZCOL[z])}" stroke-width="${sel ? 3 : 2}"/>
        <text x="94" y="${y[z] + 22}" font-size="12" font-weight="700" fill="${txt}">${z} <tspan font-weight="500">${CITY[z]}</tspan></text>
        <text x="94" y="${y[z] + 52}" font-size="22" font-weight="800" fill="${txt}">${fmt(avg[z])}<tspan font-size="10.5" font-weight="600"> ${UNIT[state.unit]}</tspan></text></g>`;
    });
    svg += `<text x="150" y="${y.SE1 - 6}" text-anchor="middle" font-size="10.5" fill="${muted}">NORTH · power surplus</text>`;
    svg += `<text x="150" y="${y.SE4 + 142}" text-anchor="middle" font-size="10.5" fill="${muted}">${prettyDate(key)} averages · arrows show main power flow</text></svg>`;
    $("corridor").innerHTML = svg;
    $("corridor").querySelectorAll(".node").forEach((n) => {
      const pick = () => { state.infoZone = n.dataset.z; renderCorridor(); };
      n.addEventListener("click", pick);
      n.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
    });
    const info = ZINFO[state.infoZone];
    $("zoneInfo").innerHTML = `<h3>${info.t}</h3><ul>${info.p.map((x) => `<li>${x}</li>`).join("")}</ul>`;
  }

  function renderGapChart() {
    const [a, b] = state.gapPair.split("-"), today = resolveDays().today;
    const keys = dayKeys().filter((k) => k <= today).slice(-state.gapRange);
    chips($("gapPick"), [["SE4-SE1", "SE4 − SE1"], ["SE4-SE3", "SE4 − SE3"], ["SE3-SE1", "SE3 − SE1"]], state.gapPair, (v) => { state.gapPair = v; renderGapChart(); });
    chips($("gapRange"), [[30, "30d"], [60, "60d"], [90, "90d"]], state.gapRange, (v) => { state.gapRange = +v; renderGapChart(); });
    const gaps = keys.map((k) => { const x = dailyAvg(k, a), y = dailyAvg(k, b); return x != null && y != null ? x - y : null; });
    const avgGap = mean(gaps), split = gaps.filter((g) => g != null && Math.abs(g) > 1).length;
    $("gapSub").innerHTML = `Tap a zone to see what drives its price. Over ${keys.length} days, ${a} cost on average <b>${fmt(avgGap)} ${UNIT[state.unit]}</b> more than ${b}, and the two prices split on <b>${split} of ${keys.length}</b> days.`;
    const opts = baseOpts(UNIT[state.unit]);
    opts.scales.x.ticks.maxTicksLimit = 7;
    opts.plugins.tooltip.callbacks = { title: (c) => prettyDate(keys[c[0].dataIndex], true), label: (c) => ` ${a} − ${b}: ${fmt(c.parsed.y)} ${UNIT[state.unit]}` };
    draw("gapChart", { type: "bar", data: { labels: keys.map((k) => prettyDate(k)), datasets: [{ data: gaps,
      backgroundColor: gaps.map((g) => (g >= 0 ? css(ZCOL[a]) : css("--muted-bar"))), borderRadius: 3, barPercentage: 0.9, categoryPercentage: 0.95 }] }, options: opts });
  }

  /* ---------------- history + neighbours ---------------- */
  function renderHistory() {
    const today = resolveDays().today, keys = dayKeys().filter((k) => k <= today).slice(-state.histRange);
    chips($("histRange"), [[30, "30d"], [60, "60d"], [90, "90d"]], state.histRange, (v) => { state.histRange = +v; renderHistory(); });
    $("zoneLegend2").innerHTML = ZONES.map((z) => `<button data-z="${z}" aria-pressed="${!state.hidden[z]}"><i style="background:${css(ZCOL[z])}"></i>${z} <span style="color:var(--muted)">${CITY[z]}</span></button>`).join("");
    $("zoneLegend2").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; state.hidden[b.dataset.z] = !state.hidden[b.dataset.z]; renderHistory(); };
    const nbs = N && N.zones ? Object.keys(N.zones).filter((k) => NBCOL[k]) : [];
    $("nbPick").innerHTML = nbs.length ? `<span class="hint" style="align-self:center;margin-right:4px">Compare with:</span>` + nbs.map((k) =>
      `<button class="chip ghost" data-nb="${k}" aria-pressed="${!!state.nb[k]}"><i style="background:${css(NBCOL[k])}"></i>${esc(N.zones[k].name)}</button>`).join("") : "";
    $("nbPick").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; state.nb[b.dataset.nb] = !state.nb[b.dataset.nb]; renderHistory(); };
    $("histSub").textContent = `Daily average day-ahead price, ${prettyDate(keys[0])} – ${prettyDate(keys[keys.length - 1], true)} (${UNIT[state.unit]})`;
    const ds = ZONES.filter((z) => !state.hidden[z]).map((z) => lineDs(z, keys.map((k) => dailyAvg(k, z)), ZCOL[z], { tension: 0.15 }));
    nbs.filter((k) => state.nb[k]).forEach((k) => ds.push(lineDs(N.zones[k].name, keys.map((d) => nbDaily(k, d)), NBCOL[k], { borderDash: [5, 4], tension: 0.15 })));
    const opts = baseOpts(UNIT[state.unit]);
    opts.scales.x.ticks.maxTicksLimit = 8;
    opts.plugins.tooltip.callbacks = { title: (c) => prettyDate(keys[c[0].dataIndex], true) + " · tap to open", label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)}` };
    opts.onClick = (e, els, chart) => {
      const pts = chart.getElementsAtEventForMode(e, "index", { intersect: false }, false);
      if (!pts.length) return;
      state.pick = keys[pts[0].index]; state.myStart = null;
      renderDayViews();
      flash("dayCard");
    };
    opts.onHover = (e, els) => { if (e.native) e.native.target.style.cursor = els.length ? "pointer" : "default"; };
    draw("histChart", { type: "line", data: { labels: keys.map((k) => prettyDate(k)), datasets: ds }, options: opts });
  }

  /* ---------------- generation mix + CO2 ---------------- */
  function renderMix() {
    const all = genKeys();
    if (!all.length) {
      if (charts.mixChart) { charts.mixChart.destroy(); delete charts.mixChart; }
      $("mixChart").parentElement.innerHTML = '<div class="empty">Generation data is being collected. It appears after the next daily update.</div>';
      return;
    }
    const keys = all.slice(-state.mixRange);
    chips($("mixMode"), [["mix", "Mix"], ["co2", "CO₂"]], state.mixMode, (v) => { state.mixMode = v; renderMix(); });
    chips($("mixRange"), [[30, "30d"], [60, "60d"]], state.mixRange, (v) => { state.mixRange = +v; renderMix(); });
    const span = `${prettyDate(keys[0])} – ${prettyDate(keys[keys.length - 1], true)}`;
    const opts = baseOpts(state.mixMode === "mix" ? "GWh/day" : "g CO₂e/kWh");
    opts.scales.x.ticks.maxTicksLimit = 8;
    if (state.mixMode === "mix") {
      $("mixLegend").innerHTML = SOURCES.map((s) => `<span><i class="sq" style="background:${css(SCOL[s])}"></i>${s}</span>`).join("");
      $("mixSub").textContent = `Daily electricity generation by source, GWh per day, ${span}`;
      opts.scales.x.stacked = true; opts.scales.y.stacked = true;
      opts.plugins.tooltip.callbacks = { title: (c) => prettyDate(keys[c[0].dataIndex], true), label: (c) => ` ${c.dataset.label}: ${nf0.format(c.parsed.y)} GWh`,
        footer: (c) => `Total ${nf0.format(c.reduce((s, x) => s + x.parsed.y, 0))} GWh` };
      draw("mixChart", { type: "bar", data: { labels: keys.map((k) => prettyDate(k)), datasets: SOURCES.map((s) => ({ label: s, data: keys.map((k) => G.days[k][s] || 0),
        backgroundColor: css(SCOL[s]), borderColor: css("--surface"), borderWidth: { top: 1 }, borderSkipped: false, barPercentage: 0.9, categoryPercentage: 0.95 })) }, options: opts });
    } else {
      $("mixLegend").innerHTML = `<span><i style="background:${css("--s6")}"></i>Estimated carbon intensity of Swedish electricity production</span>`;
      $("mixSub").textContent = `Estimated life-cycle g CO₂e per kWh produced, ${span}. For comparison, Germany is often 300–400.`;
      opts.scales.y.beginAtZero = true;
      opts.plugins.tooltip.callbacks = { title: (c) => prettyDate(keys[c[0].dataIndex], true), label: (c) => ` ${nf0.format(c.parsed.y)} g CO₂e/kWh` };
      draw("mixChart", { type: "line", data: { labels: keys.map((k) => prettyDate(k)), datasets: [lineDs("CO₂", keys.map(co2), "--s6", { tension: 0.2 })] }, options: opts });
    }
    const tot = (s) => keys.reduce((a, k) => a + (G.days[k][s] || 0), 0);
    const sum = SOURCES.reduce((a, s) => a + tot(s), 0) || 1, share = (x) => Math.round((x / sum) * 100) + "%";
    $("mixStats").innerHTML =
      `<div><b>${share(tot("Hydro") + tot("Nuclear") + tot("Wind") + tot("Solar"))}</b><span>Hydro, nuclear, wind and solar, last ${keys.length} days</span></div>` +
      `<div><b>${share(tot("Wind"))}</b><span>Wind share</span></div>` +
      `<div><b>~${nf0.format(mean(keys.map(co2)))} g</b><span>CO₂e per kWh produced (estimate)</span></div>`;
  }

  /* ---------------- month in review ---------------- */
  function monthStats(ym) {
    const keys = dayKeys().filter((k) => k.startsWith(ym) && k <= resolveDays().today);
    const o = (k, z) => dailyAvg(k, z, "ore");
    const avg = {};
    ZONES.forEach((z) => (avg[z] = mean(keys.map((k) => o(k, z)))));
    const by = (f, max) => keys.reduce((b, k) => (b == null || (max ? f(k) > f(b) : f(k) < f(b)) ? k : b), null);
    const dear = by((k) => o(k, "SE4"), true), cheap = by((k) => o(k, "SE3"), false), gapDay = by((k) => o(k, "SE4") - o(k, "SE1"), true);
    const spread = mean(keys.map((k) => { const h = (hourly(k, "SE4", "ore") || []).filter((x) => x != null); return h.length ? Math.max(...h) - Math.min(...h) : null; }));
    const gk = genKeys().filter((k) => k.startsWith(ym));
    let wind = null, c = null;
    if (gk.length) {
      const t = (s) => gk.reduce((a, k) => a + (G.days[k][s] || 0), 0), all = SOURCES.reduce((a, s) => a + t(s), 0);
      wind = (t("Wind") / all) * 100; c = mean(gk.map(co2));
    }
    return { keys, avg, dear, cheap, gapDay, spread, wind, c, o };
  }
  function renderMonth() {
    const thisMonth = stockholmDate().slice(0, 7);
    const months = [...new Set(dayKeys().filter((k) => k <= resolveDays().today).map((k) => k.slice(0, 7)))];
    const ok = months.filter((m) => dayKeys().filter((k) => k.startsWith(m)).length >= 10);
    if (!ok.length) return;
    if (!state.month || !ok.includes(state.month)) {
      const full = ok.filter((m) => m < thisMonth);
      state.month = full.length ? full[full.length - 1] : ok[ok.length - 1];
    }
    chips($("monthPick"), ok.map((m) => [m, new Date(m + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) + (m === thisMonth ? " (so far)" : "")]),
      state.month, (v) => { state.month = v; renderMonth(); });
    const s = monthStats(state.month), name = monthName(state.month), partial = state.month === thisMonth;
    const ratio = s.avg.SE1 > 0.5 ? s.avg.SE4 / s.avg.SE1 : null;
    const rows = [
      ["Average price, SE1 / SE2", `${fmt(s.avg.SE1)} / ${fmt(s.avg.SE2)} öre/kWh`],
      ["Average price, SE3 / SE4", `${fmt(s.avg.SE3)} / ${fmt(s.avg.SE4)} öre/kWh`],
      ["Most expensive day in SE4", s.dear ? `${prettyDate(s.dear)} · ${fmt(s.o(s.dear, "SE4"))} öre` : "–"],
      ["Cheapest day in SE3", s.cheap ? `${prettyDate(s.cheap)} · ${fmt(s.o(s.cheap, "SE3"))} öre` : "–"],
      ["Biggest SE4–SE1 gap", s.gapDay ? `${prettyDate(s.gapDay)} · ${fmt(s.o(s.gapDay, "SE4") - s.o(s.gapDay, "SE1"))} öre` : "–"],
      ["Avg daily high–low spread, SE4", `${fmt(s.spread)} öre/kWh`],
    ];
    if (s.wind != null) rows.push(["Wind share of generation", `${nf0.format(s.wind)}%`], ["CO₂ intensity (estimate)", `~${nf0.format(s.c)} g/kWh`]);
    $("monthList").innerHTML = rows.map(([a, b]) => `<li><span>${a}</span><b>${b}</b></li>`).join("");
    $("monthPost").value =
`Swedish power market, ${name}${partial ? " (so far)" : ""} ⚡

📍 Average day-ahead price: SE1 ${fmt(s.avg.SE1)}, SE2 ${fmt(s.avg.SE2)}, SE3 ${fmt(s.avg.SE3)}, SE4 ${fmt(s.avg.SE4)} öre/kWh.${ratio && ratio > 1.15 ? ` Southern Sweden paid ${nf1.format(ratio)}× the far north.` : ""}
📈 Most expensive day in SE4: ${s.dear ? prettyDate(s.dear) + ", " + fmt(s.o(s.dear, "SE4")) + " öre/kWh" : "–"}.
📉 Cheapest day in SE3: ${s.cheap ? prettyDate(s.cheap) + ", " + fmt(s.o(s.cheap, "SE3")) + " öre/kWh" : "–"}.
🔋 In SE4 the average gap between the day's highest and lowest hour was ${fmt(s.spread)} öre/kWh. That spread is the business case for batteries and flexible demand.${s.wind != null ? `
🌬️ Wind made ${nf0.format(s.wind)}% of Swedish generation.` : ""}

Live dashboard, updated daily: https://vbhvjain.github.io/nordic-power/

#energy #powermarkets #Sweden #flexibility #BESS`;
  }

  /* ---------------- insights ---------------- */
  function renderInsights() {
    const u = UNIT[state.unit], today = resolveDays().today, keys = dayKeys().filter((k) => k <= today);
    const avgZ = (z) => mean(keys.map((k) => dailyAvg(k, z)));
    const se1 = avgZ("SE1"), se4 = avgZ("SE4");
    const southDays = keys.filter((k) => dailyAvg(k, "SE4") > dailyAvg(k, "SE1") * 1.1).length, ratio = se1 > 0.5 ? se4 / se1 : null;
    const { prof, n } = hourProfile("SE3", 30, today);
    const cheap = bestBlock(prof, 3, true), peak = bestBlock(prof, 3, false);
    const spread = mean(keys.slice(-30).map((k) => { const h = (hourly(k, "SE4") || []).filter((x) => x != null); return h.length ? Math.max(...h) - Math.min(...h) : null; }));
    const saving = cheap && peak && state.unit === "ore" ? ((peak.m - cheap.m) * 10 * 30) / 100 : null;
    let wind;
    const gk = genKeys().filter((k) => P.days[k]);
    if (gk.length >= 16) {
      const sorted = gk.slice().sort((a, b) => (G.days[a].Wind || 0) - (G.days[b].Wind || 0)), q = Math.max(3, Math.floor(sorted.length / 4));
      const calm = mean(sorted.slice(0, q).map((k) => dailyAvg(k, "SE3"))), windy = mean(sorted.slice(-q).map((k) => dailyAvg(k, "SE3")));
      const pct = calm > 0 ? Math.round((1 - windy / calm) * 100) : null;
      wind = `<div class="big">${pct != null ? (pct >= 0 ? "−" + pct + "%" : "+" + -pct + "%") : "–"}<small>SE3 price on the windiest days</small></div>
        <p>On the windiest quarter of the last ${gk.length} days, SE3 averaged <b>${fmt(windy)} ${u}</b>, against <b>${fmt(calm)} ${u}</b> on the calmest quarter. Wind costs almost nothing to run, so it pushes expensive plants out of the merit order, and hydro owners can save water for later.</p>`;
    } else wind = `<p>Wind costs almost nothing to run, so on windy days it pushes expensive plants out of the merit order and prices fall.</p>`;
    $("ins").innerHTML =
      `<div class="in"><div class="n">01 · GEOGRAPHY</div><h3>The south pays for a grid bottleneck</h3>
        <div class="big">${ratio ? nf1.format(ratio) + "×" : "–"}<small>SE4 vs SE1, ${keys.length}-day average</small></div>
        <p>SE4 (Malmö) averaged <b>${fmt(se4)} ${u}</b> against <b>${fmt(se1)} ${u}</b> in SE1 (Luleå), and was more than 10% dearer on <b>${southDays} of ${keys.length} days</b>. Hydro and wind sit in the north, demand sits in the south, and the north–south lines hit their limit.</p>
        <p class="so"><b>So what:</b> where you build matters. Cheap power draws industry like green steel north. Grid upgrades, local supply and storage are worth most in the south.</p>
        <button class="go" data-go="gapCard">See the zone map →</button></div>` +
      `<div class="in"><div class="n">02 · TIMING</div><h3>The same kilowatt-hour costs more at ${peak ? hh(peak.i) : "18:00"}</h3>
        <div class="big">${cheap && peak && cheap.m > 0 ? nf1.format(peak.m / cheap.m) + "×" : "–"}<small>SE3 peak vs cheapest hours</small></div>
        <p>Over the last ${n} days in SE3, ${cheap ? hh(cheap.i) + "–" + hh(cheap.i + 3) : "night"} averaged <b>${cheap ? fmt(cheap.m) : "–"} ${u}</b> and ${peak ? hh(peak.i) + "–" + hh(peak.i + 3) : "the peak"} averaged <b>${peak ? fmt(peak.m) : "–"} ${u}</b>.${saving != null ? ` Moving 10 kWh a day of EV charging into the cheap hours saves about <b>${nf0.format(saving)} kr a month</b>.` : ""}</p>
        <p class="so"><b>So what:</b> SE4's average daily high–low spread was <b>${fmt(spread)} ${u}</b>. That spread is what pays for batteries, smart charging and demand response.</p>
        <button class="go" data-go="planCard">Plan your own usage →</button></div>` +
      `<div class="in"><div class="n">03 · WIND</div><h3>Windy days are cheap days</h3>${wind}
        <p class="so"><b>So what:</b> more wind means more volatile prices, which raises the value of anything flexible: batteries, hydro storage and demand that can wait.</p>
        <button class="go" data-go="mixCard">See the generation mix →</button></div>`;
  }

  /* ---------------- wiring ---------------- */
  function renderDayViews() { renderUpdated(); renderKpis(); renderDayChart(); renderCheap(); renderPlanner(); renderCorridor(); }
  function renderAll() { renderDayViews(); renderGapChart(); renderHistory(); renderMix(); renderMonth(); renderInsights(); }

  $("daySeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b || b.disabled) return; state.day = b.dataset.day; state.pick = null; state.myStart = null; renderDayViews(); });
  $("datePick").addEventListener("change", (e) => { const v = e.target.value; state.pick = v && P.days[v] ? v : null; state.myStart = null; renderDayViews(); });
  $("unitSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.unit = b.dataset.unit;
    document.querySelectorAll("#unitSeg button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.unit === state.unit)));
    renderAll();
  });
  $("zoneSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.zone = b.dataset.zone; renderCheap(); });
  $("planStrip").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; state.myStart = +b.dataset.h; renderPlanner(); });
  $("planHours").addEventListener("input", (e) => { state.custom.h = +e.target.value; renderPlanner(); });
  $("planKwh").addEventListener("change", (e) => { const v = parseFloat(e.target.value); if (v > 0) state.custom.kwh = Math.min(v, 100); renderPlanner(); });
  $("ins").addEventListener("click", (e) => { const b = e.target.closest(".go"); if (b) flash(b.dataset.go); });
  $("copyPost").addEventListener("click", () => {
    const t = $("monthPost").value;
    const done = () => { $("copyMsg").textContent = "Copied ✓"; setTimeout(() => ($("copyMsg").textContent = ""), 2500); };
    const fallback = () => { $("monthPost").select(); document.execCommand("copy"); done(); };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
  });
  $("themeBtn").addEventListener("click", () => {
    const t = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("vj-theme", t); } catch (e) {}
    if (P) renderAll();
  });
  let rt, lastW = window.innerWidth;
  window.addEventListener("resize", () => {
    if (Math.abs(window.innerWidth - lastW) < 40) return;
    lastW = window.innerWidth; clearTimeout(rt); rt = setTimeout(() => P && renderAll(), 250);
  });

  const bust = "?v=" + Math.floor(Date.now() / 6e5);
  const get = (f) => fetch("data/" + f + bust).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  Promise.all([get("prices.json"), get("generation.json"), get("neighbours.json")]).then(([p, g, n]) => {
    if (!p || !p.days || !Object.keys(p.days).length) throw new Error("no price data");
    P = p; G = g; N = n;
    if (window.Chart) Chart.defaults.font.family = "Inter, system-ui, sans-serif";
    renderAll();
  }).catch((err) => {
    console.error(err);
    $("updated").textContent = "Could not load the data right now. Please refresh in a minute.";
  });
})();
