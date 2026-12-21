(() => {
  const DATA = window.TRIP_DATA;
  if (!DATA) return;

  const STORAGE_KEYS = {
    picks: "trip2027_picks_v1",
    todos: "trip2027_todos_v1",
    uzh: "trip2027_uzh_v1",
    voter: "trip2027_voter_v1",
    calc: "trip2027_calc_v3"
  };

  const VOTE_GROUPS = [
    { id: "chany", emoji: "🔥", label: "Чани", date: "26.01", dayId: "day-26", intro: "Вівторок, 17:30 — одразу після дороги Ярика й Віки. Чим ближче до квартири, тим легше повернутись (навіть на таксі)." },
    { id: "mountains", emoji: "🏂", label: "Гори", date: "27.01", dayId: "day-27", intro: "Середа, виїзд о 07:30. Підйомник, краєвиди і катання. Якщо снігу мало — надійніше там, де є снігові гармати." },
    { id: "thermal", emoji: "♨️", label: "Термали", date: "28.01", dayId: "day-28", intro: "Четвер, день відпочинку після гір. Косино — найкраще, але найдорожче; Жайворонок — удвічі дешевше і з критим басейном." },
    { id: "quads", emoji: "🛞", label: "Квадроцикли", date: "30.01", dayId: "day-30", intro: "Субота після виселення о 11:00. Поляна — по дорозі на трасу додому." }
  ];

  const DEFAULT_PICKS = {
    chany: "chan-lovachka",
    mountains: "pylypets-hymba",
    thermal: "kosyno",
    quads: "quad-polyana"
  };

  const ORIGIN_SPOTS = new Set(["lviv-apartment", "ternopil-stop"]);
  const compactQuery = window.matchMedia("(max-width: 640px)");
  const touchFirst = (window.L && L.Browser.mobile) || window.matchMedia("(pointer: coarse)").matches;

  const SPOTS = buildSpots();
  const SPOT_BY_ID = new Map(SPOTS.map(s => [s.id, s]));
  const DAY_BY_ID = new Map(DATA.days.map(d => [d.id, d]));

  const todayDayId = getTodayDayId();
  const tripPhase = getTripPhase();

  const pickState = loadPicks();

  let state = {
    openDays: initialOpenDays(),
    openRoutes: new Set(),
    planMode: "A",
    activeCategory: "all",
    picks: pickState.picks,
    confirmed: pickState.confirmed,
    todos: loadTodos(),
    uzhDone: loadJSON(STORAGE_KEYS.uzh, {}),
    voter: safeGet(STORAGE_KEYS.voter) || "Влад та Альона",
    calc: { ...DATA.pricing.defaults, ...loadJSON(STORAGE_KEYS.calc, {}) }
  };

  let map;
  let markersLayer;
  let routesLayer;
  let activeRouteLayer;
  const markerById = new Map();

  function buildSpots() {
    const spots = [];
    for (const day of DATA.days) {
      for (const loc of day.locations || []) {
        spots.push({ ...loc, dayId: day.id, dayDate: day.date, dayTitle: day.title, voteGroup: day.voteGroup || null });
      }
    }
    for (const b of DATA.backupSpots) {
      spots.push({ ...b, dayId: null, dayDate: "План Б", dayTitle: "Запасна ідея", voteGroup: null });
    }
    return spots;
  }

  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      return;
    }
  }

  function getNow() {
    const override = new URLSearchParams(window.location.search).get("today");
    if (override && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(override)) {
      const iso = override.includes("T") ? `${override}:00+02:00` : `${override}T12:00:00+02:00`;
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) return d;
    }
    return new Date();
  }

  function kyivParts(date) {
    return Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Kyiv",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      })
        .formatToParts(date)
        .map(p => [p.type, p.value])
    );
  }

  function getTodayDayId() {
    const parts = kyivParts(getNow());
    if (parts.year !== DATA.meta.startDateISO.slice(0, 4)) return null;
    const day = DATA.days.find(d => d.date === `${parts.day}.${parts.month}`);
    return day ? day.id : null;
  }

  function getTripPhase() {
    if (todayDayId) return "during";
    return getNow().getTime() < new Date(DATA.meta.startDateISO).getTime() ? "before" : "after";
  }

  function nowMinutesKyiv() {
    const p = kyivParts(getNow());
    return Number(p.hour) * 60 + Number(p.minute);
  }

  function toMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function initialOpenDays() {
    if (todayDayId) return new Set([todayDayId]);
    if (compactQuery.matches) return new Set();
    return new Set(DATA.days.slice(3, 8).map(d => d.id));
  }

  function loadPicks() {
    const fromStorage = loadJSON(STORAGE_KEYS.picks, {});
    const fromHash = parsePicksFromHash();
    const chosen = { ...fromStorage, ...fromHash };
    const picks = { ...DEFAULT_PICKS };
    const confirmed = new Set();
    for (const g of VOTE_GROUPS) {
      const id = chosen[g.id];
      const spot = id && SPOT_BY_ID.get(id);
      if (spot && spot.voteGroup === g.id) {
        picks[g.id] = id;
        confirmed.add(g.id);
      }
    }
    return { picks, confirmed };
  }

  function savePicks() {
    const out = {};
    for (const g of state.confirmed) out[g] = state.picks[g];
    saveJSON(STORAGE_KEYS.picks, out);
  }

  function parsePicksFromHash() {
    try {
      const hash = window.location.hash;
      if (!hash.includes("picks=")) return {};
      const encoded = hash.split("picks=")[1].split("&")[0];
      const decoded = JSON.parse(decodeURIComponent(encoded));
      return typeof decoded === "object" && decoded ? decoded : {};
    } catch {
      return {};
    }
  }

  function loadTodos() {
    const initial = DATA.initialTodos.map(t => ({ ...t }));
    const saved = loadJSON(STORAGE_KEYS.todos, null);
    if (!Array.isArray(saved) || saved.length === 0) return initial;
    const savedById = new Map(saved.map(t => [t.id, t]));
    const merged = initial.map(t => (savedById.has(t.id) ? { ...t, done: Boolean(savedById.get(t.id).done) } : t));
    const initialIds = new Set(initial.map(t => t.id));
    for (const t of saved) {
      if (!initialIds.has(t.id) && String(t.id).startsWith("todo-custom-")) merged.push(t);
    }
    return merged;
  }

  function gmapsUrl(coords, label, originCoords = null) {
    const [lat, lng] = coords;
    const originPart = originCoords ? `&origin=${originCoords[0]},${originCoords[1]}` : "";
    return `https://www.google.com/maps/dir/?api=1${originPart}&destination=${lat},${lng}&travelmode=driving`;
  }

  function gmapsMultiUrl(points, mode = "driving") {
    if (!points || points.length < 2) return "#";
    const origin = `${points[0][0]},${points[0][1]}`;
    const dest = `${points[points.length - 1][0]},${points[points.length - 1][1]}`;
    const middle = points.slice(1, -1).map(p => `${p[0]},${p[1]}`).join("|");
    const wp = middle ? `&waypoints=${encodeURIComponent(middle)}` : "";
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${wp}&travelmode=${mode}`;
  }

  function wazeUrl(coords) {
    const [lat, lng] = coords;
    return `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
  }

  function formatDuration(seconds) {
    const mins = Math.round(seconds / 60);
    if (mins < 60) return `${mins} хв`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h} год ${m} хв` : `${h} год`;
  }

  function formatUAH(val) {
    return `${Math.round(val).toLocaleString("uk-UA")} грн`;
  }

  function cleanTel(phone) {
    const digits = phone.replace(/[^\d+]/g, "");
    if (digits.startsWith("0")) return `+38${digits}`;
    return digits;
  }

  function firstPhone(phone) {
    return phone ? phone.split("•")[0].replace(/\(.*?\)/g, "").trim() : "";
  }

  function escapeHTML(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getCategoryColor(catId) {
    const found = DATA.mapCategories.find(c => c.id === catId);
    return found ? found.color : "#1d5fa8";
  }

  function spotLabel(spot) {
    if (!spot) return "Не обрано";
    if (spot.label) return spot.label;
    const name = spot.name;
    if (name.includes(":")) return name.split(":")[0].trim();
    const quoted = name.match(/«([^»]+)»/);
    if (quoted) return quoted[1];
    return name.split(/,| \(| — /)[0].trim();
  }

  function getSpotNameById(id) {
    const spot = SPOT_BY_ID.get(id);
    return spot ? spot.name : "Не обрано";
  }

  function priceFlag(info) {
    if (!info) return "";
    return info.checked
      ? '<span class="price-flag ok" title="Ціну перевірено в грудні 2026">✓ перевірено</span>'
      : '<span class="price-flag est" title="Оцінка, уточнити">≈ оцінка</span>';
  }

  function getPrecomputedRoute(routeKey, fallbackPoints) {
    const pre = window.TRIP_ROUTES && window.TRIP_ROUTES[routeKey];
    if (pre && Array.isArray(pre.coords) && pre.coords.length > 1) {
      return { latLngs: pre.coords, distanceKm: pre.distanceKm, durationSec: pre.durationSec };
    }
    return { latLngs: fallbackPoints, distanceKm: null, durationSec: null, fallback: true };
  }

  function getSpotRoute(spot) {
    const base = DATA.meta.baseCoords;
    const fromOrigin = ORIGIN_SPOTS.has(spot.id);
    const waypoints = fromOrigin ? [spot.coords, base] : [base, spot.coords];
    return { fromOrigin, waypoints, route: getPrecomputedRoute(spot.id, waypoints) };
  }

  function routeMetaText(spot) {
    const { route } = getSpotRoute(spot);
    return route.distanceKm
      ? `${route.distanceKm.toFixed(1)} км • ~${formatDuration(route.durationSec)}`
      : (spot.driveFromBase || "");
  }

  function drawRoadPolyline(targetLayer, latLngs, color, options = {}) {
    const { weight = 4.5, opacity = 0.9, tooltip = "", onClick = null } = options;
    L.polyline(latLngs, { color: "#ffffff", weight: weight + 3.5, opacity: 0.9, lineCap: "round", lineJoin: "round" }).addTo(targetLayer);
    const poly = L.polyline(latLngs, { color, weight, opacity, lineCap: "round", lineJoin: "round" }).addTo(targetLayer);
    if (tooltip) poly.bindTooltip(tooltip, { sticky: true, direction: "top", opacity: 0.95 });
    if (onClick) poly.on("click", onClick);
    return poly;
  }

  function updateRouteBar({ title, meta, gmapsHref, wazeHref }) {
    const titleEl = document.getElementById("route-bar-title");
    const metaEl = document.getElementById("route-bar-meta");
    const gBtn = document.getElementById("route-gmaps-btn");
    const wBtn = document.getElementById("route-waze-btn");
    if (titleEl) titleEl.textContent = title;
    if (metaEl) metaEl.textContent = meta;
    if (gBtn && gmapsHref) gBtn.href = gmapsHref;
    if (wBtn && wazeHref) wBtn.href = wazeHref;
  }

  function renderCountdown() {
    const el = document.getElementById("countdown-pill");
    if (tripPhase === "during") {
      const day = DAY_BY_ID.get(todayDayId);
      el.textContent = `🎉 День ${DATA.days.indexOf(day) + 1} з ${DATA.days.length}`;
    } else if (tripPhase === "before") {
      const diffDays = Math.ceil((new Date(DATA.meta.startDateISO).getTime() - getNow().getTime()) / 86400000);
      el.textContent = `⏳ До старту ${diffDays} дн.`;
    } else {
      el.textContent = "❄️ Архів поїздки";
    }
  }

  function renderHeroPicks() {
    document.getElementById("hero-picks-count").textContent = `${state.confirmed.size}/${VOTE_GROUPS.length}`;
  }

  function resolveTimelineSpot(item) {
    if (item.spot) return SPOT_BY_ID.get(item.spot) || null;
    if (item.pick) return SPOT_BY_ID.get(state.picks[item.pick]) || null;
    return null;
  }

  function renderTimeline(day, { live = false, links = false, compact = false } = {}) {
    const items = day.timeline || [];
    if (!items.length) return "";
    let currentIdx = -2;
    if (live) {
      const now = nowMinutesKyiv();
      currentIdx = -1;
      items.forEach((it, i) => {
        if (toMinutes(it.time) <= now) currentIdx = i;
      });
    }
    const list = compact ? items.slice(0, 4) : items;
    return `
      <ol class="timeline">
        ${list.map((it, i) => {
          let cls = "";
          let label = "";
          if (live) {
            if (i < currentIdx) cls = "is-done";
            else if (i === currentIdx) { cls = "is-now"; label = '<span class="tl-now-label">зараз</span>'; }
            else if (currentIdx === -1 && i === 0) { cls = "is-now"; label = '<span class="tl-now-label">далі</span>'; }
          }
          const spot = resolveTimelineSpot(it);
          const sub = spot && it.pick ? `<span class="tl-sub">${escapeHTML(spot.name)}</span>` : "";
          const phone = spot && firstPhone(spot.phone);
          const linkHtml = links && spot
            ? `<div class="tl-links">
                <a class="btn btn-sm btn-secondary" href="${gmapsUrl(spot.coords, spot.name)}" target="_blank" rel="noopener">📍 Маршрут</a>
                <a class="btn btn-sm btn-outline" href="${wazeUrl(spot.coords)}" target="_blank" rel="noopener">🧭 Waze</a>
                ${phone ? `<a class="btn btn-sm btn-outline" href="tel:${cleanTel(phone)}">📞 Дзвінок</a>` : ""}
              </div>`
            : "";
          return `
            <li class="tl-item ${cls}">
              <span class="tl-time">${escapeHTML(it.time)}</span>
              <div class="tl-text">${escapeHTML(it.text)}${label}${sub}${linkHtml}</div>
            </li>
          `;
        }).join("")}
      </ol>
    `;
  }

  function renderToday() {
    const root = document.getElementById("today-panel");
    const pending = state.todos.filter(t => !t.done);
    const doneCount = state.todos.length - pending.length;
    const todoPct = state.todos.length ? Math.round((doneCount / state.todos.length) * 100) : 0;
    const picksCard = `
      <div class="mini-card">
        <h3>🧭 Вибір локацій</h3>
        <div class="meter">
          <div class="progress"><span style="width:${(state.confirmed.size / VOTE_GROUPS.length) * 100}%"></span></div>
          <span>${state.confirmed.size}/${VOTE_GROUPS.length}</span>
        </div>
        <ul class="mini-list">
          ${VOTE_GROUPS.map(g => `
            <li><span class="dot" style="background:${state.confirmed.has(g.id) ? "var(--pine)" : "var(--border-strong)"}"></span>
              <span>${g.emoji} ${g.date} ${g.label}: <strong>${escapeHTML(spotLabel(SPOT_BY_ID.get(state.picks[g.id])))}</strong>${state.confirmed.has(g.id) ? "" : " <span class=\"tl-sub\" style=\"display:inline\">(рекомендація)</span>"}</span>
            </li>`).join("")}
        </ul>
        <button type="button" class="btn btn-sm ${state.confirmed.size < VOTE_GROUPS.length ? "btn-primary" : "btn-outline"}" data-open-wizard>${state.confirmed.size < VOTE_GROUPS.length ? "Обрати разом →" : "Переглянути вибір"}</button>
      </div>
    `;
    const todoCard = `
      <div class="mini-card">
        <h3>✅ Підготовка</h3>
        <div class="meter">
          <div class="progress"><span style="width:${todoPct}%"></span></div>
          <span>${doneCount}/${state.todos.length}</span>
        </div>
        ${pending.length ? `
          <ul class="check-list">
            ${pending.slice(0, 3).map(t => `
              <li>
                <input type="checkbox" id="today-${escapeHTML(t.id)}" data-todo-id="${escapeHTML(t.id)}">
                <label for="today-${escapeHTML(t.id)}">${escapeHTML(t.text)}</label>
              </li>`).join("")}
          </ul>
          ${pending.length > 3 ? `<a class="btn btn-sm btn-outline" href="#share-section" style="margin-top:0.5rem">Ще ${pending.length - 3} →</a>` : ""}
        ` : "<p>Усе готово 🎉</p>"}
      </div>
    `;

    if (tripPhase === "during") {
      const day = DAY_BY_ID.get(todayDayId);
      const idx = DATA.days.indexOf(day);
      const next = DATA.days[idx + 1];
      const nextCard = next
        ? `
          <div class="mini-card">
            <h3>Завтра • ${escapeHTML(next.date)}, ${escapeHTML(next.weekday.toLowerCase())}</h3>
            <p>${next.emoji} ${escapeHTML(next.title)}</p>
            ${next.timeline && next.timeline[0] ? `<p>Старт о <strong>${escapeHTML(next.timeline[0].time)}</strong>: ${escapeHTML(next.timeline[0].text)}</p>` : ""}
            <button type="button" class="btn btn-sm btn-outline" data-goto-day="${next.id}">Відкрити день</button>
          </div>`
        : `
          <div class="mini-card">
            <h3>Останній день 🏡</h3>
            <p>Безпечної дороги додому! Напишіть у чат, коли доїдете.</p>
          </div>`;
      root.innerHTML = `
        <article class="today-card is-live">
          <div class="today-head">
            <div>
              <span class="section-eyebrow">Сьогодні • ${escapeHTML(day.date)}, ${escapeHTML(day.weekday.toLowerCase())}</span>
              <h2 id="today-heading">${escapeHTML(day.title)}</h2>
            </div>
            <span class="today-emoji" aria-hidden="true">${day.emoji}</span>
          </div>
          ${renderTimeline(day, { live: true, links: true })}
          <div class="today-actions">
            <button type="button" class="btn btn-sm btn-outline" data-goto-day="${day.id}">Усі деталі дня</button>
            <button type="button" class="btn btn-sm btn-outline" data-show-planb="${day.id}">🌧️ План Б</button>
          </div>
        </article>
        <div class="today-side">${nextCard}${idx >= 6 ? "" : picksCard}</div>
      `;
      return;
    }

    if (tripPhase === "before") {
      const first = DATA.days[0];
      const diffDays = Math.ceil((new Date(DATA.meta.startDateISO).getTime() - getNow().getTime()) / 86400000);
      root.innerHTML = `
        <article class="today-card">
          <div class="today-head">
            <div>
              <span class="section-eyebrow">До старту ${diffDays} дн. • перший день ${escapeHTML(first.date)}</span>
              <h2 id="today-heading">${escapeHTML(first.title)}</h2>
            </div>
            <span class="today-emoji" aria-hidden="true">${first.emoji}</span>
          </div>
          ${renderTimeline(first, { compact: true })}
          <div class="today-actions">
            <a class="btn btn-sm btn-outline" href="#schedule">Весь план по днях</a>
            <a class="btn btn-sm btn-outline" href="#budget">Бюджет</a>
          </div>
        </article>
        <div class="today-side">${picksCard}${todoCard}</div>
      `;
      return;
    }

    root.innerHTML = `
      <article class="today-card">
        <div class="today-head">
          <div>
            <span class="section-eyebrow">Поїздка завершилась</span>
            <h2 id="today-heading">Дякуємо за найкращий зимовий тиждень ❄️</h2>
          </div>
        </div>
        <div class="today-actions">
          <a class="btn btn-sm btn-outline" href="#schedule">Згадати план</a>
        </div>
      </article>
    `;
  }

  function renderBookings() {
    const root = document.getElementById("bookings-grid");
    root.innerHTML = DATA.bookings.map(b => `
      <article class="card booking-card ${b.alert ? "has-alert" : ""}" id="card-${b.id}">
        <div class="booking-head">
          <div>
            <span class="section-eyebrow">${escapeHTML(b.city)} • ${escapeHTML(b.dates)}</span>
            <h3>${escapeHTML(b.name)}</h3>
          </div>
          <span class="status-badge">✓ ${escapeHTML(b.status)}</span>
        </div>
        <div class="booking-meta">
          <div><strong>Заїзд</strong>${escapeHTML(b.checkIn)}</div>
          <div><strong>Виїзд</strong>${escapeHTML(b.checkOut)}</div>
          <div><strong>Адреса</strong>${escapeHTML(b.address)}</div>
          <div><strong>Вартість</strong>${escapeHTML(b.price)}</div>
        </div>
        <div class="loc-meta">
          <span>👥 ${escapeHTML(b.who)}</span>
          <span>🅿️ ${escapeHTML(b.parking)}</span>
          <span>💳 ${escapeHTML(b.paymentNote)}</span>
        </div>
        <div class="booking-alert">
          <strong>${b.alert ? "⚠️ Важливо:" : "💡 Нагадування:"}</strong> ${escapeHTML(b.important)}
        </div>
        <div class="card-links">
          <a class="btn btn-sm btn-primary" href="${gmapsUrl(b.coords, b.name)}" target="_blank" rel="noopener">📍 Google Maps</a>
          <a class="btn btn-sm btn-secondary" href="${wazeUrl(b.coords)}" target="_blank" rel="noopener">🧭 Waze</a>
          <a class="btn btn-sm btn-outline" href="tel:${cleanTel(b.phone)}">📞 ${escapeHTML(b.phone)}</a>
          <button type="button" class="btn btn-sm btn-outline" data-focus-coords="${b.coords[0]},${b.coords[1]}">🗺️ На карті</button>
        </div>
      </article>
    `).join("");
  }

  function renderCouples() {
    const root = document.getElementById("couples-grid");
    root.innerHTML = DATA.couples.map(c => `
      <article class="card couple-card">
        <div class="couple-header">
          <h3 class="couple-title"><span>${c.emoji}</span> ${escapeHTML(c.names)}</h3>
          <span class="pill pill-subtle">${escapeHTML(c.badge)}</span>
        </div>
        <p class="loc-desc">${escapeHTML(c.summary)}</p>
        <ul class="leg-list">
          ${c.legs.map(l => `
            <li class="leg-item">
              <span class="leg-date">${escapeHTML(l.date)}</span>
              <strong>${escapeHTML(l.route)}</strong>
              <span class="leg-note">${escapeHTML(l.note)}</span>
            </li>
          `).join("")}
        </ul>
      </article>
    `).join("");
  }

  function initMap() {
    if (!window.L) return;
    map = L.map("trip-map", { scrollWheelZoom: false, dragging: !touchFirst }).setView([48.55, 22.85], 9);
    if (touchFirst) setupTouchHint();

    const osmLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19
    }).addTo(map);

    const topoLayer = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://www.openstreetmap.org/copyright">OSM</a>)',
      maxZoom: 17
    });

    const satelliteLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      attribution: "Tiles &copy; Esri",
      maxZoom: 18
    });

    L.control.layers(
      { "🗺️ Карта": osmLayer, "⛰️ Рельєф": topoLayer, "🛰️ Супутник": satelliteLayer },
      null,
      { position: "topright" }
    ).addTo(map);

    routesLayer = L.layerGroup().addTo(map);
    activeRouteLayer = L.layerGroup().addTo(map);
    markersLayer = L.layerGroup().addTo(map);

    renderMapFilters();
    updateMapMarkers("all");
  }

  function setupTouchHint() {
    const container = map.getContainer();
    const hint = document.createElement("div");
    hint.className = "map-touch-hint";
    hint.setAttribute("aria-hidden", "true");
    hint.textContent = "✌️ Рухайте карту двома пальцями";
    container.appendChild(hint);

    let startY = null;
    let hideTimer = null;
    const show = () => {
      hint.classList.add("visible");
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => hint.classList.remove("visible"), 1400);
    };

    container.addEventListener("touchstart", e => {
      if (e.touches.length > 1) {
        startY = null;
        hint.classList.remove("visible");
        return;
      }
      startY = e.touches[0].clientY;
    }, { passive: true });

    container.addEventListener("touchmove", e => {
      if (startY === null || e.touches.length > 1) return;
      if (Math.abs(e.touches[0].clientY - startY) > 12) {
        startY = null;
        show();
      }
    }, { passive: true });
  }

  function renderMapFilters() {
    const row = document.getElementById("map-filters");
    row.innerHTML = DATA.mapCategories.map(cat => `
      <button type="button" class="chip ${cat.id === state.activeCategory ? "active" : ""}" data-cat="${cat.id}">
        <span class="chip-dot" style="background:${cat.color}"></span>
        ${escapeHTML(cat.label)}
      </button>
    `).join("");
  }

  function setMapCategory(cat) {
    if (!map) return;
    state.activeCategory = cat;
    renderMapFilters();
    updateMapMarkers(cat);
  }

  function makePinIcon(color, isBase = false) {
    const size = isBase ? 22 : 16;
    return L.divIcon({
      className: "custom-pin",
      html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2]
    });
  }

  function drawHighlightedRoute(spot) {
    if (!spot || spot.id === "mukachevo-base") return;
    const { fromOrigin, waypoints, route } = getSpotRoute(spot);
    const color = getCategoryColor(spot.category);

    activeRouteLayer.clearLayers();
    const tip = route.distanceKm ? `${spot.name}: ${route.distanceKm.toFixed(1)} км (~${formatDuration(route.durationSec)})` : spot.name;
    const poly = drawRoadPolyline(activeRouteLayer, route.latLngs, color, { weight: 5.5, opacity: 0.98, tooltip: tip });

    updateRouteBar({
      title: fromOrigin ? `${spotLabel(spot)} → Мукачево` : `Мукачево → ${spotLabel(spot)}`,
      meta: route.distanceKm
        ? `${route.distanceKm.toFixed(1)} км по дорогах • ~${formatDuration(route.durationSec)} на авто`
        : (spot.driveFromBase || ""),
      gmapsHref: gmapsUrl(waypoints[1], spot.name, waypoints[0]),
      wazeHref: wazeUrl(spot.coords)
    });

    map.fitBounds(poly.getBounds(), { padding: [45, 45], maxZoom: 13 });
  }

  function updateMapMarkers(category) {
    if (!map) return;
    markersLayer.clearLayers();
    routesLayer.clearLayers();
    activeRouteLayer.clearLayers();
    markerById.clear();

    const filtered = category === "all"
      ? SPOTS.filter(s => !ORIGIN_SPOTS.has(s.id))
      : SPOTS.filter(s => s.category === category || s.id === "mukachevo-base");

    const baseCoords = DATA.meta.baseCoords;
    const bounds = [];

    for (const spot of filtered) {
      const isBase = spot.id === "mukachevo-base";
      const color = getCategoryColor(spot.category);
      const marker = L.marker(spot.coords, { icon: makePinIcon(color, isBase) }).addTo(markersLayer);
      const phone = firstPhone(spot.phone);
      const phoneHtml = phone ? `<div>📞 <a href="tel:${cleanTel(phone)}">${escapeHTML(phone)}</a></div>` : "";
      const distLine = isBase ? "Наша база" : routeMetaText(spot);

      marker.bindPopup(`
        <div class="popup-title">${escapeHTML(spot.name)}</div>
        <div class="popup-meta">${escapeHTML(spot.dayDate)} • ${escapeHTML(distLine)}</div>
        <div>${escapeHTML(spot.desc)}</div>
        ${phoneHtml}
        <div class="popup-links">
          <a href="${gmapsUrl(spot.coords, spot.name)}" target="_blank" rel="noopener">Google Maps</a>
          <a class="waze" href="${wazeUrl(spot.coords)}" target="_blank" rel="noopener">Waze</a>
        </div>
      `);

      marker.on("click", () => {
        if (!isBase) drawHighlightedRoute(spot);
      });

      markerById.set(spot.id, marker);
      bounds.push(spot.coords);
    }

    if (category === "uzhhorod") {
      const uzhPoints = SPOTS.filter(s => s.category === "uzhhorod").map(s => s.coords);
      const driveToUzh = getPrecomputedRoute("uzh-castle", [baseCoords, uzhPoints[0]]);
      const walkLoop = getPrecomputedRoute("uzhhorod-walk", uzhPoints.slice(0, 5));

      drawRoadPolyline(routesLayer, driveToUzh.latLngs, "#7c3aed", {
        weight: 4.5,
        opacity: 0.85,
        tooltip: `🚗 Мукачево → Ужгород: ${driveToUzh.distanceKm} км (~${formatDuration(driveToUzh.durationSec)})`
      });
      const walkPoly = drawRoadPolyline(activeRouteLayer, walkLoop.latLngs, "#e2593a", {
        weight: 5,
        opacity: 0.95,
        tooltip: `🚶 Пішки центром Ужгорода: ${walkLoop.distanceKm} км`
      });

      updateRouteBar({
        title: "Ужгород: авто з Мукачева + піше коло центром",
        meta: `🚗 ${driveToUzh.distanceKm} км (~${formatDuration(driveToUzh.durationSec)}) • 🚶 ${walkLoop.distanceKm} км пішки`,
        gmapsHref: gmapsMultiUrl(uzhPoints.slice(0, 5), "walking"),
        wazeHref: wazeUrl(uzhPoints[0])
      });

      map.fitBounds(walkPoly.getBounds(), { padding: [55, 55], maxZoom: 14 });
      return;
    }

    if (category === "base") {
      const lviv = SPOT_BY_ID.get("lviv-apartment");
      const ternopil = SPOT_BY_ID.get("ternopil-stop");
      const rLviv = getPrecomputedRoute("lviv-apartment", [lviv.coords, baseCoords]);
      const rTern = getPrecomputedRoute("ternopil-stop", [ternopil.coords, baseCoords]);

      drawRoadPolyline(routesLayer, rLviv.latLngs, "#1d5fa8", {
        weight: 5,
        tooltip: `🚗 Влад + Альона (Львів → Мукачево): ${rLviv.distanceKm} км (~${formatDuration(rLviv.durationSec)})`,
        onClick: () => drawHighlightedRoute(lviv)
      });
      drawRoadPolyline(routesLayer, rTern.latLngs, "#e2593a", {
        weight: 5,
        tooltip: `🚙 Ярик + Віка (Тернопіль → Мукачево): ${rTern.distanceKm} км (~${formatDuration(rTern.durationSec)})`,
        onClick: () => drawHighlightedRoute(ternopil)
      });

      updateRouteBar({
        title: "Дорога обох екіпажів на базу",
        meta: `Львів → Мукачево ${rLviv.distanceKm} км (~${formatDuration(rLviv.durationSec || 0)}) • Тернопіль → Мукачево ${rTern.distanceKm} км (~${formatDuration(rTern.durationSec || 0)})`,
        gmapsHref: gmapsUrl(baseCoords, "Мукачево", lviv.coords),
        wazeHref: wazeUrl(baseCoords)
      });

      if (bounds.length > 0) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 9 });
      return;
    }

    const targets = category === "all"
      ? [state.picks.chany, state.picks.mountains, state.picks.thermal, "uzh-castle", state.picks.quads].map(id => SPOT_BY_ID.get(id)).filter(Boolean)
      : filtered.filter(s => s.id !== "mukachevo-base");

    const routeBounds = [baseCoords];
    for (const spot of targets) {
      const route = getPrecomputedRoute(spot.id, [baseCoords, spot.coords]);
      const color = getCategoryColor(spot.category);
      const tip = route.distanceKm ? `${spot.name}: ${route.distanceKm.toFixed(1)} км (~${formatDuration(route.durationSec)})` : spot.name;
      drawRoadPolyline(routesLayer, route.latLngs, color, {
        weight: category === "all" ? 4.2 : 4.8,
        opacity: 0.9,
        tooltip: tip,
        onClick: () => drawHighlightedRoute(spot)
      });
      routeBounds.push(...route.latLngs);
    }

    const primary = targets.find(s => Object.values(state.picks).includes(s.id)) || targets[0];

    if (category === "all") {
      updateRouteBar({
        title: "Обрані маршрути від квартири в Мукачеві",
        meta: "Торкніться маршруту чи точки — покажемо кілометраж і час",
        gmapsHref: primary ? gmapsUrl(primary.coords, primary.name, baseCoords) : gmapsUrl(baseCoords, "Мукачево"),
        wazeHref: primary ? wazeUrl(primary.coords) : wazeUrl(baseCoords)
      });
    } else if (primary) {
      updateRouteBar({
        title: `Мукачево → ${spotLabel(primary)}`,
        meta: `${routeMetaText(primary)} • торкніться іншої точки для порівняння`,
        gmapsHref: gmapsUrl(primary.coords, primary.name, baseCoords),
        wazeHref: wazeUrl(primary.coords)
      });
    }

    if (routeBounds.length > 1) map.fitBounds(routeBounds, { padding: [36, 36], maxZoom: 12 });
  }

  function focusSpotOnMap(spotId, fallbackCoords) {
    if (!map) return;
    document.getElementById("map-section").scrollIntoView({ behavior: "smooth", block: "start" });
    if (state.activeCategory !== "all" && spotId && !markerById.has(spotId)) setMapCategory("all");
    const spot = spotId && SPOT_BY_ID.get(spotId);
    const marker = spotId && markerById.get(spotId);
    if (marker && spot) {
      drawHighlightedRoute(spot);
      setTimeout(() => marker.openPopup(), 350);
    } else if (fallbackCoords) {
      map.setView(fallbackCoords, 14, { animate: true });
    }
  }

  function renderDays() {
    const root = document.getElementById("days-list");
    const todayIdx = todayDayId ? DATA.days.findIndex(d => d.id === todayDayId) : -1;
    root.innerHTML = DATA.days.map((day, idx) => {
      const openAttr = state.openDays.has(day.id) ? "open" : "";
      const isToday = day.id === todayDayId;
      const isPast = todayIdx > -1 ? idx < todayIdx : tripPhase === "after";
      const warningHtml = day.bookingWarning
        ? `<div class="booking-alert"><strong>⚠️ Важливо:</strong> ${escapeHTML(day.bookingWarning)}</div>`
        : "";
      const planBHtml = `
        <div class="${state.planMode === "B" ? "plan-b-box highlight" : "plan-b-box"}">
          <strong>🌧️ План Б:</strong> ${escapeHTML(day.planB)}
        </div>
      `;
      const timelineHtml = day.timeline && day.timeline.length
        ? `<p class="day-section-title">Розклад дня</p><div class="day-timeline">${renderTimeline(day, { live: isToday })}</div>`
        : "";
      const locsHtml = day.locations && day.locations.length
        ? `<p class="day-section-title">${day.voteGroup ? "Варіанти — оберіть один" : "Локації"}</p><div class="locations-grid">${day.locations.map(loc => renderLocationCard(loc, day.voteGroup)).join("")}</div>`
        : "";

      return `
        <details class="day-item${isToday ? " is-today" : ""}${isPast ? " is-past" : ""}" id="${day.id}" ${openAttr}>
          <summary>
            <div class="day-date-badge">
              <span class="day-date-num">${escapeHTML(day.date)}</span>
              <span class="day-weekday">${escapeHTML(day.weekday)}</span>
            </div>
            <div class="day-summary-main">
              ${isToday ? '<span class="today-badge">📍 Сьогодні</span>' : ""}
              <span class="day-summary-title">${day.emoji} ${escapeHTML(day.title)}</span>
              <span class="day-summary-sub">${escapeHTML(day.who)}</span>
            </div>
            <span class="day-tag">${escapeHTML(day.tag)}</span>
          </summary>
          <div class="day-body">
            <p class="day-desc">${escapeHTML(day.friendlyDesc)}</p>
            <div class="day-drive">🚗 ${escapeHTML(day.driveInfo)}</div>
            ${warningHtml}
            ${state.planMode === "B" ? planBHtml : ""}
            ${timelineHtml}
            ${locsHtml}
            ${state.planMode === "A" ? planBHtml : ""}
          </div>
        </details>
      `;
    }).join("");
  }

  function renderLocationCard(loc, voteGroup) {
    const isSelected = voteGroup && state.picks[voteGroup] === loc.id;
    const isConfirmed = isSelected && state.confirmed.has(voteGroup);
    const priceInfo = DATA.pricing.bySpotId[loc.id];
    const phone = firstPhone(loc.phone);
    const phoneBtn = phone
      ? `<a class="btn btn-sm btn-outline btn-phone" href="tel:${cleanTel(phone)}">📞 ${escapeHTML(phone)}</a>`
      : "";
    const voteBtn = voteGroup
      ? `<button type="button" class="btn btn-sm btn-secondary btn-vote ${isConfirmed ? "voted" : ""}" data-vote-group="${voteGroup}" data-vote-id="${loc.id}">${isConfirmed ? "✓ Обрано" : "Обрати"}</button>`
      : "";
    const actionsHtml = voteBtn || phoneBtn ? `<div class="loc-actions">${voteBtn}${phoneBtn}</div>` : "";
    const badge = isSelected && !isConfirmed
      ? '<span class="rec-badge">Рекомендуємо</span>'
      : (loc.recommended && !isSelected ? '<span class="rec-badge">Топ</span>' : "");

    return `
      <article class="loc-card ${isConfirmed ? "selected" : ""}" id="card-${loc.id}">
        <div class="loc-top">
          <h3 class="loc-name">${escapeHTML(loc.name)}</h3>
          ${badge}
        </div>
        <div class="loc-meta">
          ${loc.driveFromBase ? `<span>🚗 ${escapeHTML(loc.driveFromBase)}</span>` : ""}
          ${priceInfo ? `<span>💰 <strong>~${formatUAH(priceInfo.pricePair)}</strong> / пару ${priceFlag(priceInfo)}<br>${escapeHTML(priceInfo.priceNote)}</span>` : ""}
          ${loc.hours ? `<span>🕒 ${escapeHTML(loc.hours)}</span>` : ""}
          ${loc.address ? `<span>📍 ${escapeHTML(loc.address)}</span>` : ""}
          ${loc.parking ? `<span>🅿️ ${escapeHTML(loc.parking)}</span>` : ""}
        </div>
        <p class="loc-desc">${escapeHTML(loc.desc)}</p>
        ${renderRouteSpoiler(loc)}
        ${actionsHtml}
      </article>
    `;
  }

  function renderRouteSpoiler(spot) {
    if (spot.id === "mukachevo-base") {
      return `
        <div class="loc-route-links">
          <a class="btn btn-sm btn-primary" href="${gmapsUrl(spot.coords, spot.name)}" target="_blank" rel="noopener">📍 Google Maps</a>
          <a class="btn btn-sm btn-secondary" href="${wazeUrl(spot.coords)}" target="_blank" rel="noopener">🧭 Waze</a>
        </div>
      `;
    }
    const { fromOrigin } = getSpotRoute(spot);
    const fromText = fromOrigin
      ? `На карті: ${spotLabel(spot)} → Мукачево (вул. Пушкіна, 3)`
      : "На карті: від квартири (Мукачево, вул. Пушкіна, 3)";
    const destCoords = fromOrigin ? DATA.meta.baseCoords : spot.coords;
    return `
      <details class="loc-route" data-route-id="${spot.id}" ${state.openRoutes.has(spot.id) ? "open" : ""}>
        <summary>
          <span class="loc-route-title">🗺️ Маршрут</span>
          <span class="loc-route-meta">${escapeHTML(routeMetaText(spot))}</span>
        </summary>
        <div class="loc-route-body">
          <div class="loc-route-map" aria-label="Міні-карта маршруту"></div>
          <p class="loc-route-from">${escapeHTML(fromText)}. Навігація стартує від вашого місця.</p>
          <div class="loc-route-links">
            <a class="btn btn-sm btn-primary" href="${gmapsUrl(destCoords, spot.name)}" target="_blank" rel="noopener">📍 Google Maps</a>
            <a class="btn btn-sm btn-secondary" href="${wazeUrl(destCoords)}" target="_blank" rel="noopener">🧭 Waze</a>
          </div>
        </div>
      </details>
    `;
  }

  function ensureMiniMap(details) {
    const el = details.querySelector(".loc-route-map");
    if (!el || !window.L) return;
    if (el._miniMap) {
      el._miniMap.invalidateSize();
      return;
    }
    const spot = SPOT_BY_ID.get(details.dataset.routeId);
    if (!spot) return;
    const { waypoints, route } = getSpotRoute(spot);
    const color = getCategoryColor(spot.category);
    const mini = L.map(el, {
      zoomControl: false,
      scrollWheelZoom: false,
      dragging: !touchFirst,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false
    });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
      maxZoom: 19
    }).addTo(mini);
    const poly = drawRoadPolyline(mini, route.latLngs, color, { weight: 4.5, opacity: 0.95 });
    L.marker(waypoints[0], { icon: makePinIcon("#c2410c", true), interactive: false }).addTo(mini);
    L.marker(waypoints[1], { icon: makePinIcon(color), interactive: false }).addTo(mini);
    mini.fitBounds(poly.getBounds(), { padding: [20, 20], maxZoom: 15 });
    el._miniMap = mini;
    setTimeout(() => {
      mini.invalidateSize();
      mini.fitBounds(poly.getBounds(), { padding: [20, 20], maxZoom: 15 });
    }, 320);
  }

  function renderUzhhorod() {
    const uzhDay = DAY_BY_ID.get("day-29");
    document.getElementById("uzhhorod-stops").innerHTML = uzhDay.locations.map(stop => `
      <div class="uzh-stop">
        <h3>${escapeHTML(stop.name)}</h3>
        <p>${escapeHTML(stop.desc)}</p>
      </div>
    `).join("");

    document.getElementById("uzhhorod-checklist").innerHTML = DATA.uzhhorodChecklist.map((item, idx) => {
      const checked = Boolean(state.uzhDone[idx]);
      return `
        <li class="${checked ? "done" : ""}">
          <input type="checkbox" id="uzh-chk-${idx}" data-uzh-idx="${idx}" ${checked ? "checked" : ""}>
          <label for="uzh-chk-${idx}">${escapeHTML(item)}</label>
        </li>
      `;
    }).join("");
  }

  function renderBackup() {
    document.getElementById("backup-grid").innerHTML = DATA.backupSpots.map(b => `
      <article class="card" id="card-${b.id}">
        <div class="loc-top">
          <h3 class="loc-name">${escapeHTML(b.name)}</h3>
          <span class="pill pill-subtle">${escapeHTML(b.tag)}</span>
        </div>
        <p class="small-muted" style="margin-top:0.3rem">🚗 ${escapeHTML(b.driveFromBase)}</p>
        <p class="loc-desc">${escapeHTML(b.desc)}</p>
        <div style="margin-top:0.75rem">${renderRouteSpoiler(b)}</div>
      </article>
    `).join("");
  }

  function calcFuel(km) {
    const liters = (km * state.calc.fuelConsumption) / 100;
    return { km, liters, cost: liters * state.calc.fuelPrice };
  }

  function computeBudgetData(picks = state.picks) {
    const P = DATA.pricing;
    const byId = P.bySpotId;
    const pick = (group, fallback) => byId[picks[group]] || byId[fallback];

    const pickChan = pick("chany", "chan-lovachka");
    const pickMountain = pick("mountains", "pylypets-hymba");
    const pickThermal = pick("thermal", "kosyno");
    const pickUzh = byId["uzh-castle"];
    const pickQuad = pick("quads", "quad-polyana");
    const label = id => spotLabel(SPOT_BY_ID.get(id));

    const zakTrips = [
      { label: `26.01 Чани • ${label(picks.chany)}`, km: pickChan.roundTripKm },
      { label: `27.01 Гори • ${label(picks.mountains)}`, km: pickMountain.roundTripKm },
      { label: `28.01 Термали • ${label(picks.thermal)}`, km: pickThermal.roundTripKm },
      { label: "29.01 Ужгород", km: pickUzh.roundTripKm },
      { label: `30.01 Квадроцикли • ${label(picks.quads)}`, km: pickQuad.roundTripKm },
      { label: "По Мукачеву і околицях", km: P.localReserveKm }
    ].map(t => ({ ...t, ...calcFuel(t.km) }));

    const zakTotalKm = zakTrips.reduce((s, t) => s + t.km, 0);
    const zakOneCarLiters = zakTrips.reduce((s, t) => s + t.liters, 0);
    const zakOneCarCost = zakTrips.reduce((s, t) => s + t.cost, 0);
    const zakFuelPerPair = state.calc.sharedCarOnTrips ? zakOneCarCost / 2 : zakOneCarCost;
    const zakLitersPerPair = state.calc.sharedCarOnTrips ? zakOneCarLiters / 2 : zakOneCarLiters;

    const vladRoadLegs = [
      { label: "23.01 • Дорога до Львова", km: Number(state.calc.vladHomeToLvivKm) || 0 },
      { label: "25.01 • Львів → Мукачево", km: 230 },
      { label: "31.01 • Мукачево → додому", km: Number(state.calc.vladReturnKm) || 0 }
    ].map(l => ({ ...l, ...calcFuel(l.km) }));
    const yarikRoadLegs = P.yarikRoadLegs.map(l => ({ ...l, ...calcFuel(l.km) }));

    const sum = (arr, key) => arr.reduce((s, x) => s + x[key], 0);
    const vladRoadCost = sum(vladRoadLegs, "cost");
    const yarikRoadCost = sum(yarikRoadLegs, "cost");

    const activityRows = [
      { name: "🏨 Житло Мукачево, 25–30.01", sub: "Booking: 12 150 грн за 5 ночей", pair: 12150 / 2, flag: "ok" },
      ...(state.calc.includeExtraNight
        ? [{ name: "🏨 Ніч 30→31.01", sub: "Оцінка на 4-х", pair: state.calc.extraNightTotal / 2, flag: "est" }]
        : []),
      { name: `🔥 Чани • ${label(picks.chany)}`, sub: pickChan.priceNote, pair: pickChan.pricePair, flag: pickChan.checked ? "ok" : "est" },
      { name: `🏂 Гори • ${label(picks.mountains)}`, sub: pickMountain.priceNote, pair: pickMountain.pricePair, flag: pickMountain.checked ? "ok" : "est" },
      { name: `♨️ Термали • ${label(picks.thermal)}`, sub: pickThermal.priceNote, pair: pickThermal.pricePair, flag: pickThermal.checked ? "ok" : "est" },
      { name: "🏰 Ужгород", sub: pickUzh.priceNote, pair: pickUzh.pricePair, flag: "est" },
      { name: `🛞 Квадроцикли • ${label(picks.quads)}`, sub: pickQuad.priceNote, pair: pickQuad.pricePair, flag: pickQuad.checked ? "ok" : "est" },
      { name: "🍽️ Їжа на Закарпатті, 6 днів", sub: `${formatUAH(state.calc.foodPerCoupleDay)}/день на пару`, pair: state.calc.foodPerCoupleDay * 6, flag: "est" },
      {
        name: "⛽ Пальне по Закарпаттю",
        sub: `${state.calc.sharedCarOnTrips ? "1 авто на 4-х" : "Своє авто"} • ~${zakLitersPerPair.toFixed(1)} л з пари`,
        pair: zakFuelPerPair,
        flag: "ok"
      }
    ];

    const sharedTotalPair = activityRows.reduce((s, r) => s + r.pair, 0);
    const activitiesPair = pickChan.pricePair + pickMountain.pricePair + pickThermal.pricePair + pickUzh.pricePair + pickQuad.pricePair;
    const vladExtra = 3500 + state.calc.foodPerCoupleDay * 2 + vladRoadCost;
    const yarikExtra = state.calc.ternopilNight + state.calc.foodPerCoupleDay + yarikRoadCost;

    return {
      activityRows,
      sharedTotalPair,
      activitiesPair,
      vladTotal: sharedTotalPair + vladExtra,
      yarikTotal: sharedTotalPair + yarikExtra,
      zakTrips,
      zakTotalKm,
      zakOneCarLiters,
      zakOneCarCost,
      zakFuelPerPair,
      vladRoadLegs,
      vladRoadKm: sum(vladRoadLegs, "km"),
      vladRoadLiters: sum(vladRoadLegs, "liters"),
      vladRoadCost,
      yarikRoadLegs,
      yarikRoadKm: sum(yarikRoadLegs, "km"),
      yarikRoadLiters: sum(yarikRoadLegs, "liters"),
      yarikRoadCost
    };
  }

  function legRows(legs, totalLabel, km, liters, cost) {
    return legs.map(l => `
      <tr>
        <td>${escapeHTML(l.label)}</td>
        <td class="num">${l.km}</td>
        <td class="num col-wide">${l.liters.toFixed(1)} л</td>
        <td class="num">${formatUAH(l.cost)}</td>
      </tr>
    `).join("") + `
      <tr class="total-row">
        <td>${escapeHTML(totalLabel)}</td>
        <td class="num">${km}</td>
        <td class="num col-wide">${liters.toFixed(1)} л</td>
        <td class="num">${formatUAH(cost)}</td>
      </tr>
    `;
  }

  function renderBudget() {
    const b = computeBudgetData();

    document.getElementById("budget-summary-cards").innerHTML = `
      <div class="kpi-card accent">
        <span class="kpi-label">Закарпаття на пару</span>
        <span class="kpi-value">${formatUAH(b.sharedTotalPair)}</span>
        <span class="kpi-sub">Житло, активності, їжа і пальне • ${formatUAH(b.sharedTotalPair * 2)} на 4-х</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">🚗 Влад та Альона, весь тур</span>
        <span class="kpi-value">${formatUAH(b.vladTotal)}</span>
        <span class="kpi-sub">+ Львів і дорога: ${b.vladRoadKm} км, ~${b.vladRoadLiters.toFixed(0)} л</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">🚙 Ярик та Віка, весь тур</span>
        <span class="kpi-value">${formatUAH(b.yarikTotal)}</span>
        <span class="kpi-sub">+ Тернопіль і дорога: ${b.yarikRoadKm} км, ~${b.yarikRoadLiters.toFixed(0)} л</span>
      </div>
    `;

    document.getElementById("activities-budget-body").innerHTML =
      b.activityRows.map(r => `
        <tr>
          <td>
            <strong>${escapeHTML(r.name)}</strong> <span class="price-flag ${r.flag}">${r.flag === "ok" ? "✓" : "≈"}</span>
            <span class="table-sub">${escapeHTML(r.sub)}</span>
          </td>
          <td class="num">${formatUAH(r.pair)}</td>
          <td class="num col-wide">${formatUAH(r.pair * 2)}</td>
        </tr>
      `).join("") + `
        <tr class="total-row">
          <td>Разом</td>
          <td class="num">${formatUAH(b.sharedTotalPair)}</td>
          <td class="num col-wide">${formatUAH(b.sharedTotalPair * 2)}</td>
        </tr>
      `;

    document.getElementById("fuel-zakarpattia-note").textContent = state.calc.sharedCarOnTrips
      ? `1 авто на чотирьох: ${state.calc.fuelConsumption} л/100 км × ${state.calc.fuelPrice} грн/л, ділимо навпіл (~${formatUAH(b.zakFuelPerPair)} з пари).`
      : `Кожна пара своїм авто: ${state.calc.fuelConsumption} л/100 км × ${state.calc.fuelPrice} грн/л.`;

    document.getElementById("fuel-zakarpattia-body").innerHTML = legRows(b.zakTrips, "Разом на 1 авто", b.zakTotalKm, b.zakOneCarLiters, b.zakOneCarCost);
    document.getElementById("fuel-vlad-body").innerHTML = legRows(b.vladRoadLegs, "Разом", b.vladRoadKm, b.vladRoadLiters, b.vladRoadCost);
    document.getElementById("fuel-yarik-body").innerHTML = legRows(b.yarikRoadLegs, "Разом", b.yarikRoadKm, b.yarikRoadLiters, b.yarikRoadCost);
  }

  function initBudgetInputs() {
    const fields = {
      l100: document.getElementById("calc-l100"),
      price: document.getElementById("calc-fuel-price"),
      food: document.getElementById("calc-food"),
      carMode: document.getElementById("calc-car-mode"),
      extraNight: document.getElementById("calc-extra-night"),
      vladToLviv: document.getElementById("calc-vlad-to-lviv"),
      vladReturn: document.getElementById("calc-vlad-return")
    };
    const d = DATA.pricing.defaults;

    fields.l100.value = state.calc.fuelConsumption;
    fields.price.value = state.calc.fuelPrice;
    fields.food.value = state.calc.foodPerCoupleDay;
    fields.carMode.value = state.calc.sharedCarOnTrips ? "shared" : "two";
    fields.extraNight.checked = Boolean(state.calc.includeExtraNight);
    fields.vladToLviv.value = state.calc.vladHomeToLvivKm;
    fields.vladReturn.value = state.calc.vladReturnKm;

    const onUpdate = () => {
      state.calc.fuelConsumption = Math.max(1, parseFloat(fields.l100.value) || d.fuelConsumption);
      state.calc.fuelPrice = Math.max(1, parseFloat(fields.price.value) || d.fuelPrice);
      state.calc.foodPerCoupleDay = Math.max(0, parseFloat(fields.food.value) || d.foodPerCoupleDay);
      state.calc.sharedCarOnTrips = fields.carMode.value === "shared";
      state.calc.includeExtraNight = fields.extraNight.checked;
      state.calc.vladHomeToLvivKm = Math.max(0, parseFloat(fields.vladToLviv.value) || 0);
      state.calc.vladReturnKm = Math.max(0, parseFloat(fields.vladReturn.value) || 0);
      saveJSON(STORAGE_KEYS.calc, state.calc);
      renderBudget();
    };

    Object.values(fields).forEach(el => {
      el.addEventListener("input", onUpdate);
      el.addEventListener("change", onUpdate);
    });

    if (compactQuery.matches) {
      document.querySelectorAll("#budget details.fold").forEach(el => {
        if (!el.classList.contains("budget-controls")) el.open = false;
      });
      document.querySelector("#budget .budget-controls").open = false;
    }
  }

  function renderPicksSummary() {
    document.getElementById("picks-summary").innerHTML = VOTE_GROUPS.map(g => `
      <div class="pick-row">
        <span>${g.emoji} ${g.date} ${g.label}</span>
        <strong>${escapeHTML(getSpotNameById(state.picks[g.id]))}${state.confirmed.has(g.id) ? "" : " (рекомендація)"}</strong>
      </div>
    `).join("");
  }

  function renderPicksStrip() {
    document.getElementById("picks-strip").innerHTML = VOTE_GROUPS.map((g, i) => {
      const set = state.confirmed.has(g.id);
      return `<button type="button" class="pick-chip ${set ? "is-set" : ""}" data-open-wizard="${i}">${g.emoji} ${set ? escapeHTML(spotLabel(SPOT_BY_ID.get(state.picks[g.id]))) : `${g.label}: обрати`}</button>`;
    }).join("");
  }

  function renderTodos() {
    const doneCount = state.todos.filter(t => t.done).length;
    document.getElementById("todo-progress").textContent = `${doneCount} / ${state.todos.length}`;
    document.getElementById("todo-progress-bar").style.width = `${state.todos.length ? (doneCount / state.todos.length) * 100 : 0}%`;
    document.getElementById("todo-list").innerHTML = state.todos.map(t => `
      <li class="${t.done ? "done" : ""}">
        <input type="checkbox" id="${escapeHTML(t.id)}" data-todo-id="${escapeHTML(t.id)}" ${t.done ? "checked" : ""}>
        <label for="${escapeHTML(t.id)}">
          ${escapeHTML(t.text)}
          ${t.group ? `<span class="todo-group-tag">${escapeHTML(t.group)}</span>` : ""}
        </label>
      </li>
    `).join("");
  }

  function renderDataNotes() {
    document.getElementById("data-checked-at").textContent = `перевірено ${DATA.meta.dataCheckedAt}`;
    document.getElementById("data-notes").innerHTML = DATA.dataNotes.map(n => `
      <li><span class="flag ${n.status}">${n.status === "ok" ? "✓" : "!"}</span><span>${escapeHTML(n.text)}</span></li>
    `).join("");
  }

  function rerenderPicksEverywhere() {
    renderDays();
    renderPicksSummary();
    renderPicksStrip();
    renderHeroPicks();
    renderBudget();
    renderToday();
    if (state.activeCategory === "all") updateMapMarkers("all");
  }

  const wizard = {
    el: null,
    step: 0,
    draft: {},
    open(step = 0) {
      this.el = document.getElementById("wizard");
      this.draft = { ...state.picks };
      this.step = Math.min(Math.max(0, step), VOTE_GROUPS.length);
      this.render();
      if (typeof this.el.showModal === "function") this.el.showModal();
      else this.el.setAttribute("open", "");
    },
    close() {
      if (typeof this.el.close === "function") this.el.close();
      else this.el.removeAttribute("open");
    },
    render() {
      const total = VOTE_GROUPS.length + 1;
      document.getElementById("wizard-step-label").textContent = `Крок ${this.step + 1}/${total}`;
      document.getElementById("wizard-progress-bar").style.width = `${((this.step + 1) / total) * 100}%`;
      document.getElementById("wizard-back").disabled = this.step === 0;
      document.getElementById("wizard-next").textContent = this.step === VOTE_GROUPS.length ? "✓ Зберегти вибір" : "Далі →";
      const body = document.getElementById("wizard-body");

      if (this.step < VOTE_GROUPS.length) {
        const g = VOTE_GROUPS[this.step];
        const day = DAY_BY_ID.get(g.dayId);
        document.getElementById("wizard-title").textContent = `${g.emoji} ${g.label} • ${g.date}`;
        body.innerHTML = `
          <p class="wizard-intro">${escapeHTML(g.intro)}</p>
          <div class="wizard-options" role="radiogroup" aria-label="${escapeHTML(g.label)}">
            ${day.locations.map(loc => {
              const info = DATA.pricing.bySpotId[loc.id];
              return `
                <label class="wz-option">
                  <input type="radio" name="wz-${g.id}" value="${loc.id}" ${this.draft[g.id] === loc.id ? "checked" : ""}>
                  <span class="wz-name">${escapeHTML(loc.name)}${loc.short ? `<span class="wz-short">${escapeHTML(loc.short)}</span>` : ""}</span>
                  ${info ? `<span class="wz-price">~${formatUAH(info.pricePair)}<small>на пару ${info.checked ? "✓" : "≈"}</small></span>` : "<span></span>"}
                  <div class="wz-facts">
                    <span>🚗 ${escapeHTML(routeMetaText(loc))}</span>
                    ${loc.hours ? `<span>🕒 ${escapeHTML(loc.hours)}</span>` : ""}
                    ${loc.recommended ? "<span>⭐ Топ</span>" : ""}
                  </div>
                  <p class="wz-desc">${escapeHTML(loc.desc)}</p>
                </label>
              `;
            }).join("")}
          </div>
        `;
        body.querySelectorAll("input[type=radio]").forEach(r => {
          r.addEventListener("change", () => { this.draft[g.id] = r.value; });
        });
      } else {
        const b = computeBudgetData(this.draft);
        document.getElementById("wizard-title").textContent = "Підсумок";
        body.innerHTML = `
          <p class="wizard-intro">Перевірте вибір. Після збереження план, карта і бюджет оновляться, а вибором можна поділитися в чаті.</p>
          <div class="wz-summary">
            ${VOTE_GROUPS.map((g, i) => {
              const info = DATA.pricing.bySpotId[this.draft[g.id]];
              return `
                <div class="pick-row">
                  <span>${g.emoji} ${g.date} ${g.label}: <strong>${escapeHTML(getSpotNameById(this.draft[g.id]))}</strong></span>
                  <button type="button" class="btn btn-sm btn-outline" data-wizard-goto="${i}">${info ? `~${formatUAH(info.pricePair)}` : ""} ✎</button>
                </div>
              `;
            }).join("")}
          </div>
          <div class="wz-total">
            <span>Закарпаття на пару (житло, активності, їжа, пальне)</span>
            <strong>${formatUAH(b.sharedTotalPair)}</strong>
            <span>з них активності ~${formatUAH(b.activitiesPair)} • ${b.zakTotalKm} км поїздок</span>
          </div>
        `;
        body.querySelectorAll("[data-wizard-goto]").forEach(btn => {
          btn.addEventListener("click", () => {
            this.step = Number(btn.dataset.wizardGoto);
            this.render();
          });
        });
      }
      body.scrollTop = 0;
    },
    next() {
      if (this.step < VOTE_GROUPS.length) {
        this.step += 1;
        this.render();
        return;
      }
      state.picks = { ...this.draft };
      VOTE_GROUPS.forEach(g => state.confirmed.add(g.id));
      savePicks();
      rerenderPicksEverywhere();
      this.close();
      const fb = document.getElementById("share-feedback");
      fb.textContent = "✓ Вибір збережено — можна скинути в чат.";
      setTimeout(() => { fb.textContent = ""; }, 4500);
    },
    back() {
      if (this.step > 0) {
        this.step -= 1;
        this.render();
      }
    }
  };

  function setupTabbar() {
    const links = [...document.querySelectorAll(".tabbar a, .sticky-nav a")];
    const ids = [...new Set(links.map(a => a.getAttribute("href").slice(1)))];
    const sections = ids.map(id => document.getElementById(id)).filter(Boolean);
    if (!("IntersectionObserver" in window) || !sections.length) return;
    const visible = new Map();
    const setActive = id => {
      links.forEach(a => a.classList.toggle("active", a.getAttribute("href") === `#${id}`));
    };
    const io = new IntersectionObserver(entries => {
      for (const e of entries) visible.set(e.target.id, e.isIntersecting);
      const current = sections.find(s => visible.get(s.id));
      if (current) setActive(current.id);
    }, { rootMargin: "-45% 0px -50% 0px" });
    sections.forEach(s => io.observe(s));
  }

  function scrollToDay(dayId, behavior = "smooth") {
    const el = document.getElementById(dayId);
    if (!el) return;
    if (!el.open) el.open = true;
    el.scrollIntoView({ behavior, block: "start" });
  }

  function setTodoDone(id, done) {
    const item = state.todos.find(t => t.id === id);
    if (!item) return;
    item.done = done;
    saveJSON(STORAGE_KEYS.todos, state.todos);
    renderTodos();
    renderToday();
  }

  function setPlanMode(mode) {
    state.planMode = mode;
    document.querySelectorAll(".plan-btn").forEach(b => {
      const active = b.dataset.planMode === mode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    renderDays();
  }

  function bindEvents() {
    document.addEventListener("click", e => {
      const wizardBtn = e.target.closest("[data-open-wizard]");
      if (wizardBtn) {
        wizard.open(Number(wizardBtn.dataset.openWizard) || 0);
        return;
      }

      const voteBtn = e.target.closest("[data-vote-group]");
      if (voteBtn) {
        const group = voteBtn.dataset.voteGroup;
        state.picks[group] = voteBtn.dataset.voteId;
        state.confirmed.add(group);
        savePicks();
        rerenderPicksEverywhere();
        return;
      }

      const gotoDay = e.target.closest("[data-goto-day]");
      if (gotoDay) {
        scrollToDay(gotoDay.dataset.gotoDay);
        return;
      }

      const planB = e.target.closest("[data-show-planb]");
      if (planB) {
        setPlanMode("B");
        scrollToDay(planB.dataset.showPlanb);
        return;
      }

      const catBtn = e.target.closest("[data-cat]");
      if (catBtn) {
        setMapCategory(catBtn.dataset.cat);
        return;
      }

      const focusSpot = e.target.closest("[data-focus-spot]");
      if (focusSpot) {
        focusSpotOnMap(focusSpot.dataset.focusSpot);
        return;
      }

      const focusCoords = e.target.closest("[data-focus-coords]");
      if (focusCoords) {
        const [lat, lng] = focusCoords.dataset.focusCoords.split(",").map(Number);
        focusSpotOnMap(null, [lat, lng]);
      }
    });

    document.addEventListener("change", e => {
      const todoId = e.target.dataset && e.target.dataset.todoId;
      if (todoId) setTodoDone(todoId, e.target.checked);
    });

    document.addEventListener("toggle", e => {
      const details = e.target;
      if (!(details instanceof HTMLDetailsElement)) return;
      if (details.classList.contains("day-item")) {
        if (details.open) state.openDays.add(details.id);
        else state.openDays.delete(details.id);
      } else if (details.classList.contains("loc-route")) {
        if (details.open) {
          state.openRoutes.add(details.dataset.routeId);
          ensureMiniMap(details);
        } else {
          state.openRoutes.delete(details.dataset.routeId);
        }
      }
    }, true);

    document.getElementById("wizard-next").addEventListener("click", () => wizard.next());
    document.getElementById("wizard-back").addEventListener("click", () => wizard.back());

    const todayBtn = document.getElementById("btn-today");
    if (todayDayId) {
      todayBtn.hidden = false;
      todayBtn.addEventListener("click", () => scrollToDay(todayDayId));
    }

    document.querySelectorAll(".plan-btn").forEach(btn => {
      btn.addEventListener("click", () => setPlanMode(btn.dataset.planMode));
    });

    document.getElementById("btn-expand-all").addEventListener("click", () => {
      document.querySelectorAll("#days-list details.day-item").forEach(d => { d.open = true; });
    });
    document.getElementById("btn-collapse-all").addEventListener("click", () => {
      document.querySelectorAll("#days-list details.day-item").forEach(d => { d.open = false; });
    });

    document.getElementById("btn-focus-zakarpattia").addEventListener("click", () => {
      setMapCategory("all");
      if (map) map.setView([48.52, 22.88], 9);
    });
    document.getElementById("btn-focus-uzhhorod").addEventListener("click", () => setMapCategory("uzhhorod"));
    document.getElementById("btn-focus-roads").addEventListener("click", () => setMapCategory("base"));
    document.getElementById("btn-uzhhorod-map").addEventListener("click", () => {
      setMapCategory("uzhhorod");
      document.getElementById("map-section").scrollIntoView({ behavior: "smooth" });
    });

    document.getElementById("uzhhorod-checklist").addEventListener("change", e => {
      const idx = e.target.dataset.uzhIdx;
      if (idx === undefined) return;
      state.uzhDone[idx] = e.target.checked;
      saveJSON(STORAGE_KEYS.uzh, state.uzhDone);
      renderUzhhorod();
    });

    document.getElementById("todo-form").addEventListener("submit", e => {
      e.preventDefault();
      const input = document.getElementById("todo-input");
      const text = input.value.trim();
      if (!text) return;
      state.todos.push({ id: `todo-custom-${Date.now()}`, text, group: "Додано", done: false });
      saveJSON(STORAGE_KEYS.todos, state.todos);
      input.value = "";
      renderTodos();
      renderToday();
    });

    const voterSelect = document.getElementById("voter-name");
    voterSelect.value = state.voter;
    voterSelect.addEventListener("change", () => {
      state.voter = voterSelect.value;
      try {
        localStorage.setItem(STORAGE_KEYS.voter, state.voter);
      } catch {
        return;
      }
    });

    document.getElementById("btn-copy-chat").addEventListener("click", async () => {
      const pendingTodos = state.todos.filter(t => !t.done).slice(0, 5);
      const b = computeBudgetData();
      const lines = [
        `❄️ Зима 2027, ${DATA.meta.datesLabel}`,
        `🗳️ Вибір від: ${state.voter}`,
        "",
        ...VOTE_GROUPS.map(g => `${g.emoji} ${g.date} ${g.label}: ${getSpotNameById(state.picks[g.id])}`),
        "🏰 29.01 Ужгород: замок, Скансен, Корзо, Липова алея, «Деца у нотаря»",
        "",
        `💰 Закарпаття на пару: ~${formatUAH(b.sharedTotalPair)} (поїздки ${b.zakTotalKm} км)`,
        "⚠️ Ще вирішити: ніч 30→31.01",
        pendingTodos.length ? `\n📌 Ще зробити:\n${pendingTodos.map(t => `• ${t.text}`).join("\n")}` : ""
      ];
      await copyText(lines.join("\n"), "✓ Скопійовано — вставляйте в чат.");
    });

    document.getElementById("btn-copy-link").addEventListener("click", async () => {
      const base = window.location.href.split("#")[0].split("?")[0];
      const shareUrl = `${base}#picks=${encodeURIComponent(JSON.stringify(state.picks))}`;
      await copyText(shareUrl, "✓ Посилання з вибором скопійовано.");
    });
  }

  async function copyText(text, okMessage) {
    const fb = document.getElementById("share-feedback");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    fb.textContent = okMessage;
    setTimeout(() => { fb.textContent = ""; }, 4500);
  }

  renderCountdown();
  renderHeroPicks();
  renderToday();
  renderBookings();
  renderCouples();
  renderPicksStrip();
  renderDays();
  renderUzhhorod();
  renderBackup();
  initBudgetInputs();
  renderBudget();
  renderPicksSummary();
  renderTodos();
  renderDataNotes();
  initMap();
  bindEvents();
  setupTabbar();
  if (todayDayId && (!window.location.hash || window.location.hash.includes("picks="))) {
    requestAnimationFrame(() => document.getElementById("today").scrollIntoView({ block: "start" }));
  }
})();
