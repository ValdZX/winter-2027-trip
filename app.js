(() => {
  const DATA = window.TRIP_DATA;
  if (!DATA) return;

  const STORAGE_KEYS = {
    picks: "trip2027_picks_v1",
    todos: "trip2027_todos_v1",
    uzh: "trip2027_uzh_v1",
    voter: "trip2027_voter_v1",
    calc: "trip2027_calc_v2"
  };

  const VOTE_LABELS = {
    chany: "🔥 26.01 Чани",
    mountains: "🏂 27.01 Гори (підйомник + сніг)",
    thermal: "♨️ 28.01 Термали",
    quads: "🚜 30.01 Квадроцикли"
  };

  const compactQuery = window.matchMedia("(max-width: 640px)");
  const touchFirst = (window.L && L.Browser.mobile) || window.matchMedia("(pointer: coarse)").matches;
  const todayDayId = getTodayDayId();
  const ORIGIN_SPOTS = new Set(["lviv-apartment", "ternopil-stop"]);

  let state = {
    openDays: initialOpenDays(),
    openRoutes: new Set(),
    planMode: "A",
    activeCategory: "all",
    picks: loadPicks(),
    todos: loadTodos(),
    uzhDone: loadJSON(STORAGE_KEYS.uzh, {}),
    voter: localStorage.getItem(STORAGE_KEYS.voter) || "Влад та Альона",
    calc: { ...DATA.pricing.defaults, ...loadJSON(STORAGE_KEYS.calc, {}) }
  };

  let map;
  let markersLayer;
  let routesLayer;
  let activeRouteLayer;
  let routeRenderToken = 0;
  const markerById = new Map();
  const routeCache = new Map();

  function getNow() {
    const override = new URLSearchParams(window.location.search).get("today");
    if (override && /^\d{4}-\d{2}-\d{2}$/.test(override)) {
      const d = new Date(`${override}T12:00:00+02:00`);
      if (!Number.isNaN(d.getTime())) return d;
    }
    return new Date();
  }

  function getTodayDayId() {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" })
        .formatToParts(getNow())
        .map(p => [p.type, p.value])
    );
    if (parts.year !== DATA.meta.startDateISO.slice(0, 4)) return null;
    const day = DATA.days.find(d => d.date === `${parts.day}.${parts.month}`);
    return day ? day.id : null;
  }

  function initialOpenDays() {
    if (todayDayId) return new Set([todayDayId]);
    if (compactQuery.matches) return new Set();
    return new Set(DATA.days.slice(3, 8).map(d => d.id));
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
      // ignore storage errors
    }
  }

  function loadPicks() {
    const defaults = {
      chany: "chan-lovachka",
      mountains: "pylypets-hymba",
      thermal: "kosyno",
      quads: "quad-polyana"
    };
    const fromStorage = loadJSON(STORAGE_KEYS.picks, {});
    const fromHash = parsePicksFromHash();
    return { ...defaults, ...fromStorage, ...fromHash };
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
    const saved = loadJSON(STORAGE_KEYS.todos, null);
    if (Array.isArray(saved) && saved.length > 0) return saved;
    return DATA.initialTodos.map(t => ({ ...t }));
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

  function formatDuration(seconds) {
    const mins = Math.round(seconds / 60);
    if (mins < 60) return `${mins} хв`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h} год ${m} хв` : `${h} год`;
  }

  function getPrecomputedRoute(routeKey, fallbackPoints) {
    const pre = window.TRIP_ROUTES && window.TRIP_ROUTES[routeKey];
    if (pre && Array.isArray(pre.coords) && pre.coords.length > 1) {
      return {
        latLngs: pre.coords,
        distanceKm: pre.distanceKm,
        durationSec: pre.durationSec
      };
    }
    return { latLngs: fallbackPoints, distanceKm: null, durationSec: null, fallback: true };
  }

  function drawRoadPolyline(targetLayer, latLngs, color, options = {}) {
    const { weight = 4.5, opacity = 0.9, tooltip = "", onClick = null } = options;
    L.polyline(latLngs, { color: "#ffffff", weight: weight + 3.5, opacity: 0.9, lineCap: "round", lineJoin: "round" }).addTo(targetLayer);
    const poly = L.polyline(latLngs, { color, weight, opacity, lineCap: "round", lineJoin: "round" }).addTo(targetLayer);
    if (tooltip) {
      poly.bindTooltip(tooltip, { sticky: true, direction: "top", opacity: 0.95 });
    }
    if (onClick) {
      poly.on("click", onClick);
    }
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

  function wazeUrl(coords) {
    const [lat, lng] = coords;
    return `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
  }

  function cleanTel(phone) {
    const digits = phone.replace(/[^\d+]/g, "");
    if (digits.startsWith("0")) return `+38${digits}`;
    return digits;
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
    return found ? found.color : "#1e5631";
  }

  function getAllMapSpots() {
    const spots = [];
    for (const day of DATA.days) {
      for (const loc of day.locations || []) {
        spots.push({ ...loc, dayDate: day.date, dayTitle: day.title });
      }
    }
    for (const b of DATA.backupSpots) {
      spots.push({ ...b, dayDate: "План Б", dayTitle: "Запасна ідея" });
    }
    return spots;
  }

  // 1. COUNTDOWN
  function renderCountdown() {
    const el = document.getElementById("countdown-pill");
    const target = new Date(DATA.meta.startDateISO).getTime();
    const now = getNow().getTime();
    const diffDays = Math.ceil((target - now) / (1000 * 60 * 60 * 24));
    if (diffDays > 0) {
      el.textContent = `⏳ До старту: ${diffDays} дн.`;
    } else if (diffDays >= -8) {
      el.textContent = "🎉 Відпустка вже триває!";
    } else {
      el.textContent = "❄️ Архів поїздки Зима 2027";
    }
  }

  // 2. BOOKINGS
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
          <span>👥 <strong>Гості:</strong> ${escapeHTML(b.who)}</span>
          <span>🅿️ <strong>Парковка:</strong> ${escapeHTML(b.parking)}</span>
          <span>💳 <strong>Умови:</strong> ${escapeHTML(b.paymentNote)}</span>
        </div>
        <div class="booking-alert">
          <strong>${b.alert ? "⚠️ Важливо для маршруту:" : "💡 Нагадування:"}</strong> ${escapeHTML(b.important)}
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

  // 3. COUPLES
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

  // 4. MAP (LEAFLET + PRECOMPUTED REAL ROAD ROUTING)
  function initMap() {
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
      { "🗺️ Карта (OSM)": osmLayer, "⛰️ Рельєф Карпат": topoLayer, "🛰️ Супутник": satelliteLayer },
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

    row.addEventListener("click", e => {
      const btn = e.target.closest("[data-cat]");
      if (!btn) return;
      state.activeCategory = btn.dataset.cat;
      row.querySelectorAll(".chip").forEach(c => c.classList.toggle("active", c === btn));
      updateMapMarkers(state.activeCategory);
    });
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
    const baseCoords = DATA.meta.baseCoords;
    const isFromOrigin = spot.id === "lviv-apartment" || spot.id === "ternopil-stop";
    const waypoints = isFromOrigin ? [spot.coords, baseCoords] : [baseCoords, spot.coords];
    const color = getCategoryColor(spot.category);
    const route = getPrecomputedRoute(spot.id, waypoints);

    activeRouteLayer.clearLayers();
    const tip = route.distanceKm
      ? `${spot.name}: ${route.distanceKm.toFixed(1)} км (~${formatDuration(route.durationSec)})`
      : spot.name;
    const poly = drawRoadPolyline(activeRouteLayer, route.latLngs, color, {
      weight: 5.5,
      opacity: 0.98,
      tooltip: tip
    });

    const metaText = route.distanceKm
      ? `🛣️ ${route.distanceKm.toFixed(1)} км по дорогах • ⏱️ ~${formatDuration(route.durationSec)} на авто`
      : `📍 ${spot.driveFromBase || "Маршрут побудовано"}`;

    updateRouteBar({
      title: isFromOrigin ? `🚗 ${spot.name} → Мукачево (вул. Пушкіна, 3)` : `🚗 Мукачево (вул. Пушкіна, 3) → ${spot.name}`,
      meta: metaText,
      gmapsHref: gmapsUrl(waypoints[1], spot.name, waypoints[0]),
      wazeHref: wazeUrl(spot.coords)
    });

    map.fitBounds(poly.getBounds(), { padding: [45, 45], maxZoom: 13 });
  }

  function updateMapMarkers(category) {
    markersLayer.clearLayers();
    routesLayer.clearLayers();
    activeRouteLayer.clearLayers();
    markerById.clear();

    const allSpots = getAllMapSpots();
    const filtered = category === "all"
      ? allSpots.filter(s => s.id !== "lviv-apartment" && s.id !== "ternopil-stop")
      : allSpots.filter(s => s.category === category || s.id === "mukachevo-base");

    const baseCoords = DATA.meta.baseCoords;
    const bounds = [];

    for (const spot of filtered) {
      const isBase = spot.id === "mukachevo-base";
      const color = getCategoryColor(spot.category);
      const marker = L.marker(spot.coords, { icon: makePinIcon(color, isBase) }).addTo(markersLayer);

      const phoneHtml = spot.phone
        ? `<div>📞 <a href="tel:${cleanTel(spot.phone.split("•")[0])}">${escapeHTML(spot.phone)}</a></div>`
        : "";

      const originForLink = isBase ? null : baseCoords;
      const routeInfo = !isBase ? getPrecomputedRoute(spot.id, [baseCoords, spot.coords]) : null;
      const distLine = routeInfo && routeInfo.distanceKm
        ? `🛣️ ${routeInfo.distanceKm.toFixed(1)} км • ~${formatDuration(routeInfo.durationSec)}`
        : (spot.driveFromBase || "");

      marker.bindPopup(`
        <div class="popup-title">${escapeHTML(spot.name)}</div>
        <div class="popup-meta">${escapeHTML(spot.dayDate)} • ${escapeHTML(distLine)}</div>
        <div>${escapeHTML(spot.desc)}</div>
        ${phoneHtml}
        <div class="popup-links">
          <a href="${gmapsUrl(spot.coords, spot.name, originForLink)}" target="_blank" rel="noopener">Google Maps</a>
          <a class="waze" href="${wazeUrl(spot.coords)}" target="_blank" rel="noopener">Waze</a>
        </div>
      `);

      marker.on("click", () => {
        if (!isBase) drawHighlightedRoute(spot);
      });

      markerById.set(spot.id, marker);
      bounds.push(spot.coords);
    }

    // 1. Uzhhorod view: driving route from Mukachevo + walking loop inside Uzhhorod
    if (category === "uzhhorod") {
      const uzhSpots = allSpots.filter(s => s.category === "uzhhorod");
      const uzhPoints = uzhSpots.map(s => s.coords);
      const driveToUzh = getPrecomputedRoute("uzh-castle", [baseCoords, uzhPoints[0]]);
      const walkLoop = getPrecomputedRoute("uzhhorod-walk", uzhPoints.slice(0, 5));

      drawRoadPolyline(routesLayer, driveToUzh.latLngs, "#7c3aed", {
        weight: 4.5,
        opacity: 0.85,
        tooltip: `🚗 Мукачево → Ужгород: ${driveToUzh.distanceKm} км (~${formatDuration(driveToUzh.durationSec)})`
      });
      const walkPoly = drawRoadPolyline(activeRouteLayer, walkLoop.latLngs, "#d95d39", {
        weight: 5,
        opacity: 0.95,
        tooltip: `🚶 Піший маршрут центром Ужгорода: ${walkLoop.distanceKm} км`
      });

      updateRouteBar({
        title: "🏰 День в Ужгороді: авто з Мукачева + піший маршрут центром",
        meta: `🚗 До Ужгорода: ${driveToUzh.distanceKm} км (~${formatDuration(driveToUzh.durationSec)}) • 🚶 Пішки центром: ${walkLoop.distanceKm} км`,
        gmapsHref: gmapsMultiUrl(uzhPoints.slice(0, 5), "walking"),
        wazeHref: wazeUrl(uzhPoints[0])
      });

      map.fitBounds(walkPoly.getBounds(), { padding: [55, 55], maxZoom: 14 });
      return;
    }

    // 2. Long-distance road view: Lviv → Mukachevo & Ternopil → Mukachevo
    if (category === "base") {
      const lviv = allSpots.find(s => s.id === "lviv-apartment");
      const ternopil = allSpots.find(s => s.id === "ternopil-stop");
      const rLviv = lviv ? getPrecomputedRoute("lviv-apartment", [lviv.coords, baseCoords]) : null;
      const rTern = ternopil ? getPrecomputedRoute("ternopil-stop", [ternopil.coords, baseCoords]) : null;

      if (rLviv) {
        drawRoadPolyline(routesLayer, rLviv.latLngs, "#1e5631", {
          weight: 5,
          tooltip: `🚗 Влад + Альона (Львів → Мукачево): ${rLviv.distanceKm} км (~${formatDuration(rLviv.durationSec)})`,
          onClick: () => drawHighlightedRoute(lviv)
        });
      }
      if (rTern) {
        drawRoadPolyline(routesLayer, rTern.latLngs, "#d95d39", {
          weight: 5,
          tooltip: `🚙 Ярик + Віка (Тернопіль → Мукачево): ${rTern.distanceKm} км (~${formatDuration(rTern.durationSec)})`,
          onClick: () => drawHighlightedRoute(ternopil)
        });
      }

      updateRouteBar({
        title: "🚗 Дорога обох екіпажів на базу (Мукачево, вул. Пушкіна, 3)",
        meta: `Львів→Мукачево: ${rLviv?.distanceKm} км (~${formatDuration(rLviv?.durationSec || 0)}) • Тернопіль→Мукачево: ${rTern?.distanceKm} км (~${formatDuration(rTern?.durationSec || 0)})`,
        gmapsHref: gmapsUrl(baseCoords, "Мукачево", lviv ? lviv.coords : null),
        wazeHref: wazeUrl(baseCoords)
      });

      if (bounds.length > 0) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 9 });
      return;
    }

    // 3. All Zakarpattia or specific day category: draw real precomputed road routes instantaneously!
    const targets = category === "all"
      ? [
          allSpots.find(s => s.id === state.picks.chany),
          allSpots.find(s => s.id === state.picks.mountains),
          allSpots.find(s => s.id === state.picks.thermal),
          allSpots.find(s => s.id === "uzh-castle"),
          allSpots.find(s => s.id === state.picks.quads)
        ].filter(Boolean)
      : filtered.filter(s => s.id !== "mukachevo-base");

    const routeBounds = [baseCoords];
    for (const spot of targets) {
      const route = getPrecomputedRoute(spot.id, [baseCoords, spot.coords]);
      const color = getCategoryColor(spot.category);
      const tip = route.distanceKm
        ? `${spot.name}: ${route.distanceKm.toFixed(1)} км (~${formatDuration(route.durationSec)})`
        : spot.name;
      drawRoadPolyline(routesLayer, route.latLngs, color, {
        weight: category === "all" ? 4.2 : 4.8,
        opacity: 0.9,
        tooltip: tip,
        onClick: () => drawHighlightedRoute(spot)
      });
      routeBounds.push(...route.latLngs);
    }

    const primary = targets.find(s => Object.values(state.picks).includes(s.id)) || targets[0];
    const primaryRoute = primary ? getPrecomputedRoute(primary.id, [baseCoords, primary.coords]) : null;

    if (category === "all") {
      updateRouteBar({
        title: "🗺️ Усі головні автомаршрути Закарпаття від Мукачева (вул. Пушкіна, 3)",
        meta: "Наведіть або клікніть на будь-який маршрут чи маркер, щоб побачити точний кілометраж і відкрити в Google Maps",
        gmapsHref: primary ? gmapsUrl(primary.coords, primary.name, baseCoords) : gmapsUrl(baseCoords, "Мукачево"),
        wazeHref: primary ? wazeUrl(primary.coords) : wazeUrl(baseCoords)
      });
    } else if (primary && primaryRoute?.distanceKm) {
      updateRouteBar({
        title: `🚗 Мукачево (вул. Пушкіна, 3) → ${primary.name}`,
        meta: `🛣️ ${primaryRoute.distanceKm.toFixed(1)} км по дорогах • ⏱️ ~${formatDuration(primaryRoute.durationSec)} (клікніть інший маркер для порівняння)`,
        gmapsHref: gmapsUrl(primary.coords, primary.name, baseCoords),
        wazeHref: wazeUrl(primary.coords)
      });
    }

    if (routeBounds.length > 1) {
      map.fitBounds(routeBounds, { padding: [36, 36], maxZoom: 12 });
    }
  }

  function focusSpotOnMap(spotId, fallbackCoords) {
    document.getElementById("map-section").scrollIntoView({ behavior: "smooth", block: "start" });
    if (state.activeCategory !== "all" && !markerById.has(spotId)) {
      state.activeCategory = "all";
      renderMapFilters();
      updateMapMarkers("all");
    }
    const spot = getAllMapSpots().find(s => s.id === spotId);
    const marker = markerById.get(spotId);
    if (marker && spot) {
      drawHighlightedRoute(spot);
      setTimeout(() => marker.openPopup(), 350);
    } else if (fallbackCoords) {
      map.setView(fallbackCoords, 14, { animate: true });
    }
  }

  // 5. SCHEDULE
  function renderDays() {
    const root = document.getElementById("days-list");
    root.innerHTML = DATA.days.map(day => {
      const openAttr = state.openDays.has(day.id) ? "open" : "";
      const isToday = day.id === todayDayId;
      const warningHtml = day.bookingWarning
        ? `<div class="booking-alert"><strong>⚠️ Важливий нюанс по бронюванню:</strong> ${escapeHTML(day.bookingWarning)}</div>`
        : "";

      const planBClass = state.planMode === "B" ? "plan-b-box highlight" : "plan-b-box";
      const planBHtml = `
        <div class="${planBClass}">
          <strong>🌧️ План Б (якщо погода чи плани зміняться):</strong> ${escapeHTML(day.planB)}
        </div>
      `;

      const locsHtml = day.locations && day.locations.length > 0
        ? `<div class="locations-grid">${day.locations.map(loc => renderLocationCard(loc, day.voteGroup)).join("")}</div>`
        : "";

      return `
        <details class="day-item${isToday ? " is-today" : ""}" id="${day.id}" ${openAttr}>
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
            <div class="day-drive">🚗 <strong>Логістика:</strong> ${escapeHTML(day.driveInfo)}</div>
            ${warningHtml}
            ${state.planMode === "B" ? planBHtml : ""}
            ${locsHtml}
            ${state.planMode === "A" ? planBHtml : ""}
          </div>
        </details>
      `;
    }).join("");
  }

  function renderLocationCard(loc, voteGroup) {
    const isSelected = voteGroup && state.picks[voteGroup] === loc.id;
    const priceInfo = DATA.pricing?.bySpotId?.[loc.id];
    const phoneBtn = loc.phone
      ? `<a class="btn btn-sm btn-outline btn-phone" href="tel:${cleanTel(loc.phone.split("•")[0])}">📞 ${escapeHTML(loc.phone.split("•")[0].trim())}</a>`
      : "";
    const voteBtn = voteGroup
      ? `<button type="button" class="btn btn-sm btn-secondary btn-vote ${isSelected ? "voted" : ""}" data-vote-group="${voteGroup}" data-vote-id="${loc.id}">${isSelected ? "✓ Обрано" : "Обрати"}</button>`
      : "";
    const actionsHtml = voteBtn || phoneBtn
      ? `<div class="loc-actions">${voteBtn}${phoneBtn}</div>`
      : "";

    return `
      <article class="loc-card ${isSelected ? "selected" : ""}" id="card-${loc.id}">
        <div class="loc-top">
          <h3 class="loc-name">${escapeHTML(loc.name)}</h3>
          ${loc.recommended ? '<span class="rec-badge">Топ вибір</span>' : ""}
        </div>
        <div class="loc-meta">
          ${loc.driveFromBase ? `<span>🚗 ${escapeHTML(loc.driveFromBase)}</span>` : ""}
          ${priceInfo ? `<span>💰 <strong>~${formatUAH(priceInfo.pricePair)}</strong> / пару (${escapeHTML(priceInfo.priceNote)})</span>` : ""}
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

  function getSpotRoute(spot) {
    const base = DATA.meta.baseCoords;
    const fromOrigin = ORIGIN_SPOTS.has(spot.id);
    const waypoints = fromOrigin ? [spot.coords, base] : [base, spot.coords];
    return { fromOrigin, waypoints, route: getPrecomputedRoute(spot.id, waypoints) };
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
    const { fromOrigin, route } = getSpotRoute(spot);
    const metaText = route.distanceKm
      ? `${route.distanceKm.toFixed(1)} км • ~${formatDuration(route.durationSec)}`
      : (spot.driveFromBase || "");
    const fromText = fromOrigin
      ? `Маршрут на карті: ${spot.name.split(" — ")[0].split(" (")[0]} → Мукачево (вул. Пушкіна, 3)`
      : "Маршрут на карті: від квартири (Мукачево, вул. Пушкіна, 3)";
    const destCoords = fromOrigin ? DATA.meta.baseCoords : spot.coords;
    return `
      <details class="loc-route" data-route-id="${spot.id}" ${state.openRoutes.has(spot.id) ? "open" : ""}>
        <summary>
          <span class="loc-route-title">🗺️ Маршрут</span>
          <span class="loc-route-meta">${escapeHTML(metaText)}</span>
        </summary>
        <div class="loc-route-body">
          <div class="loc-route-map" aria-label="Міні-карта маршруту"></div>
          <p class="loc-route-from">${escapeHTML(fromText)}. Навігація в Google Maps і Waze стартує від вашого місця.</p>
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
    const spot = getAllMapSpots().find(s => s.id === details.dataset.routeId);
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

  // 6. UZHHOROD SECTION
  function renderUzhhorod() {
    const uzhDay = DATA.days.find(d => d.id === "day-29");
    const stopsRoot = document.getElementById("uzhhorod-stops");
    stopsRoot.innerHTML = uzhDay.locations.map(stop => `
      <div class="uzh-stop">
        <h3>${escapeHTML(stop.name)}</h3>
        <p>${escapeHTML(stop.desc)}</p>
      </div>
    `).join("");

    const listRoot = document.getElementById("uzhhorod-checklist");
    listRoot.innerHTML = DATA.uzhhorodChecklist.map((item, idx) => {
      const checked = Boolean(state.uzhDone[idx]);
      return `
        <li class="${checked ? "done" : ""}">
          <input type="checkbox" id="uzh-chk-${idx}" data-uzh-idx="${idx}" ${checked ? "checked" : ""}>
          <label for="uzh-chk-${idx}">${escapeHTML(item)}</label>
        </li>
      `;
    }).join("");
  }

  // 7. BACKUP SPOTS
  function renderBackup() {
    const root = document.getElementById("backup-grid");
    root.innerHTML = DATA.backupSpots.map(b => `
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

  // 7.5 BUDGET & FUEL CALCULATOR
  function formatUAH(val) {
    return `${Math.round(val).toLocaleString("uk-UA")} грн`;
  }

  function calcFuel(km) {
    const liters = (km * state.calc.fuelConsumption) / 100;
    const cost = liters * state.calc.fuelPrice;
    return { km, liters, cost };
  }

  function computeBudgetData() {
    const P = DATA.pricing;
    const byId = P.bySpotId;

    const pickChan = byId[state.picks.chany] || byId["chan-lovachka"];
    const pickMountain = byId[state.picks.mountains] || byId["pylypets-hymba"];
    const pickThermal = byId[state.picks.thermal] || byId["kosyno"];
    const pickUzh = byId["uzh-castle"];
    const pickQuad = byId[state.picks.quads] || byId["quad-polyana"];

    // 1. Zakarpattia trips (round-trip from Pushkina 3)
    const zakTrips = [
      { label: `26.01 Чани (${getSpotNameById(state.picks.chany)})`, km: pickChan.roundTripKm },
      { label: `27.01 Гори (${getSpotNameById(state.picks.mountains)})`, km: pickMountain.roundTripKm },
      { label: `28.01 Термали (${getSpotNameById(state.picks.thermal)})`, km: pickThermal.roundTripKm },
      { label: "29.01 Ужгород (замок, центр + Деца у нотаря)", km: pickUzh.roundTripKm },
      { label: `30.01 Квадроцикли (${getSpotNameById(state.picks.quads)})`, km: pickQuad.roundTripKm },
      { label: "По Мукачеву (Паланок, Шенборни, магазини)", km: P.localReserveKm }
    ].map(t => ({ ...t, ...calcFuel(t.km) }));

    const zakTotalKm = zakTrips.reduce((s, t) => s + t.km, 0);
    const zakOneCarLiters = zakTrips.reduce((s, t) => s + t.liters, 0);
    const zakOneCarCost = zakTrips.reduce((s, t) => s + t.cost, 0);
    const zakFuelPerPair = state.calc.sharedCarOnTrips ? zakOneCarCost / 2 : zakOneCarCost;
    const zakLitersPerPair = state.calc.sharedCarOnTrips ? zakOneCarLiters / 2 : zakOneCarLiters;

    // 2. Long-distance roads
    const vladRoadLegs = [
      { label: "23.01 • Дорога до Львова", km: Number(state.calc.vladHomeToLvivKm) || 0 },
      { label: "25.01 • Львів → Мукачево (М06)", km: 235 },
      { label: "31.01 • Мукачево → додому", km: Number(state.calc.vladReturnKm) || 0 }
    ].map(l => ({ ...l, ...calcFuel(l.km) }));

    const yarikRoadLegs = P.yarikRoadLegs.map(l => ({ ...l, ...calcFuel(l.km) }));

    const vladRoadCost = vladRoadLegs.reduce((s, l) => s + l.cost, 0);
    const vladRoadLiters = vladRoadLegs.reduce((s, l) => s + l.liters, 0);
    const vladRoadKm = vladRoadLegs.reduce((s, l) => s + l.km, 0);

    const yarikRoadCost = yarikRoadLegs.reduce((s, l) => s + l.cost, 0);
    const yarikRoadLiters = yarikRoadLegs.reduce((s, l) => s + l.liters, 0);
    const yarikRoadKm = yarikRoadLegs.reduce((s, l) => s + l.km, 0);

    // 3. Shared Zakarpattia accommodation + activities + food (per pair)
    const mukachevoStayPair = 12150 / 2; // 6075
    const extraNightPair = state.calc.includeExtraNight ? state.calc.extraNightTotal / 2 : 0;
    const zakFoodPair = state.calc.foodPerCoupleDay * 6; // 25–31.01 (6 днів)

    const activityRows = [
      { name: "🏨 Житло Мукачево (25–30.01, Booking)", sub: "Підтверджено: 12 150 грн за 5 ночей", pair: mukachevoStayPair },
      ...(state.calc.includeExtraNight
        ? [{ name: "🏨 Ніч 30→31.01 (Поляна або +1 ніч Мукачево)", sub: "Орієнтовна оцінка на 4-х", pair: extraNightPair }]
        : []),
      { name: `🔥 26.01 Чани — ${getSpotNameById(state.picks.chany)}`, sub: pickChan.priceNote, pair: pickChan.pricePair },
      { name: `🏂 27.01 Гори — ${getSpotNameById(state.picks.mountains)}`, sub: pickMountain.priceNote, pair: pickMountain.pricePair },
      { name: `♨️ 28.01 Термали — ${getSpotNameById(state.picks.thermal)}`, sub: pickThermal.priceNote, pair: pickThermal.pricePair },
      { name: "🏰 29.01 Ужгород (Замок, Скансен, кава/торт)", sub: pickUzh.priceNote, pair: pickUzh.pricePair },
      { name: `🚜 30.01 Квадроцикли — ${getSpotNameById(state.picks.quads)}`, sub: pickQuad.priceNote, pair: pickQuad.pricePair },
      { name: "🍽️ Харчування на Закарпатті (6 днів)", sub: `${formatUAH(state.calc.foodPerCoupleDay)}/день на пару`, pair: zakFoodPair },
      {
        name: "⛽ Паливо на поїздки по Закарпаттю",
        sub: state.calc.sharedCarOnTrips
          ? `1 авто на 4-х (~${zakLitersPerPair.toFixed(1)} л з пари)`
          : `Окреме авто (~${zakLitersPerPair.toFixed(1)} л з пари)`,
        pair: zakFuelPerPair
      }
    ];

    const sharedTotalPair = activityRows.reduce((s, r) => s + r.pair, 0);

    // Full trip totals per couple (including Lviv / Ternopil + long roads)
    const vladExtra = 3500 + state.calc.foodPerCoupleDay * 2 + vladRoadCost; // Lviv Booking + 2 days food + road fuel
    const yarikExtra = state.calc.ternopilNight + state.calc.foodPerCoupleDay * 1 + yarikRoadCost; // Ternopil + 1 road day food + road fuel

    return {
      activityRows,
      sharedTotalPair,
      vladTotal: sharedTotalPair + vladExtra,
      vladExtra,
      yarikTotal: sharedTotalPair + yarikExtra,
      yarikExtra,
      zakTrips,
      zakTotalKm,
      zakOneCarLiters,
      zakOneCarCost,
      zakFuelPerPair,
      vladRoadLegs,
      vladRoadKm,
      vladRoadLiters,
      vladRoadCost,
      yarikRoadLegs,
      yarikRoadKm,
      yarikRoadLiters,
      yarikRoadCost
    };
  }

  function renderBudget() {
    const b = computeBudgetData();

    // KPI summary cards
    document.getElementById("budget-summary-cards").innerHTML = `
      <div class="kpi-card accent">
        <span class="kpi-label">🏔️ Спільне Закарпаття (на 1 пару)</span>
        <span class="kpi-value">${formatUAH(b.sharedTotalPair)}</span>
        <span class="kpi-sub">Житло + усі активності + їжа + паливо по Закарпаттю (${formatUAH(b.sharedTotalPair * 2)} на 4-х)</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">🚗 Влад та Альона (повний тур 23–31.01)</span>
        <span class="kpi-value">${formatUAH(b.vladTotal)}</span>
        <span class="kpi-sub">Включно зі Львовом (3 500 грн + 2 дні їжі) та дорогою (${b.vladRoadKm} км / ~${b.vladRoadLiters.toFixed(0)} л)</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">🚙 Ярик та Віка (повний тур 25–31.01)</span>
        <span class="kpi-value">${formatUAH(b.yarikTotal)}</span>
        <span class="kpi-sub">Включно з Тернополем (~2 000 грн) та дорогою з Черкас (${b.yarikRoadKm} км / ~${b.yarikRoadLiters.toFixed(0)} л)</span>
      </div>
    `;

    // Activities table
    document.getElementById("activities-budget-body").innerHTML =
      b.activityRows.map(r => `
        <tr>
          <td>
            <strong>${escapeHTML(r.name)}</strong>
            <span class="table-sub">${escapeHTML(r.sub)}</span>
          </td>
          <td class="num">${formatUAH(r.pair)}</td>
          <td class="num">${formatUAH(r.pair * 2)}</td>
        </tr>
      `).join("") + `
        <tr class="total-row">
          <td>Разом по Закарпаттю</td>
          <td class="num">${formatUAH(b.sharedTotalPair)}</td>
          <td class="num">${formatUAH(b.sharedTotalPair * 2)}</td>
        </tr>
      `;

    // Zakarpattia fuel table
    document.getElementById("fuel-zakarpattia-note").textContent = state.calc.sharedCarOnTrips
      ? `Режим: 1 авто на чотирьох (${state.calc.fuelConsumption} л/100 км × ${state.calc.fuelPrice} грн/л) — витрати ділимо навпіл (~${formatUAH(b.zakFuelPerPair)} з пари).`
      : `Режим: кожна пара на своєму авто (${state.calc.fuelConsumption} л/100 км × ${state.calc.fuelPrice} грн/л) — по ${formatUAH(b.zakFuelPerPair)} з кожного авто.`;

    document.getElementById("fuel-zakarpattia-body").innerHTML =
      b.zakTrips.map(t => `
        <tr>
          <td>${escapeHTML(t.label)}</td>
          <td class="num">${t.km} км</td>
          <td class="num">${t.liters.toFixed(1)} л</td>
          <td class="num">${formatUAH(t.cost)}</td>
        </tr>
      `).join("") + `
        <tr class="total-row">
          <td>Разом на 1 авто по Закарпаттю</td>
          <td class="num">${b.zakTotalKm} км</td>
          <td class="num">${b.zakOneCarLiters.toFixed(1)} л</td>
          <td class="num">${formatUAH(b.zakOneCarCost)}</td>
        </tr>
      `;

    // Vlad road fuel table
    document.getElementById("fuel-vlad-body").innerHTML =
      b.vladRoadLegs.map(l => `
        <tr>
          <td>${escapeHTML(l.label)}</td>
          <td class="num">${l.km} км</td>
          <td class="num">${l.liters.toFixed(1)} л</td>
          <td class="num">${formatUAH(l.cost)}</td>
        </tr>
      `).join("") + `
        <tr class="total-row">
          <td>Разом дорога (Влад + Альона)</td>
          <td class="num">${b.vladRoadKm} км</td>
          <td class="num">${b.vladRoadLiters.toFixed(1)} л</td>
          <td class="num">${formatUAH(b.vladRoadCost)}</td>
        </tr>
      `;

    // Yarik road fuel table
    document.getElementById("fuel-yarik-body").innerHTML =
      b.yarikRoadLegs.map(l => `
        <tr>
          <td>${escapeHTML(l.label)}</td>
          <td class="num">${l.km} км</td>
          <td class="num">${l.liters.toFixed(1)} л</td>
          <td class="num">${formatUAH(l.cost)}</td>
        </tr>
      `).join("") + `
        <tr class="total-row">
          <td>Разом дорога (Ярик + Віка)</td>
          <td class="num">${b.yarikRoadKm} км</td>
          <td class="num">${b.yarikRoadLiters.toFixed(1)} л</td>
          <td class="num">${formatUAH(b.yarikRoadCost)}</td>
        </tr>
      `;
  }

  function initBudgetInputs() {
    const l100 = document.getElementById("calc-l100");
    const price = document.getElementById("calc-fuel-price");
    const food = document.getElementById("calc-food");
    const carMode = document.getElementById("calc-car-mode");
    const extraNight = document.getElementById("calc-extra-night");
    const vladToLviv = document.getElementById("calc-vlad-to-lviv");
    const vladReturn = document.getElementById("calc-vlad-return");

    l100.value = state.calc.fuelConsumption;
    price.value = state.calc.fuelPrice;
    food.value = state.calc.foodPerCoupleDay;
    carMode.value = state.calc.sharedCarOnTrips ? "shared" : "two";
    extraNight.checked = Boolean(state.calc.includeExtraNight);
    vladToLviv.value = state.calc.vladHomeToLvivKm;
    vladReturn.value = state.calc.vladReturnKm;

    const onUpdate = () => {
      state.calc.fuelConsumption = Math.max(1, parseFloat(l100.value) || 8.5);
      state.calc.fuelPrice = Math.max(1, parseFloat(price.value) || 90);
      state.calc.foodPerCoupleDay = Math.max(0, parseFloat(food.value) || 1400);
      state.calc.sharedCarOnTrips = carMode.value === "shared";
      state.calc.includeExtraNight = extraNight.checked;
      state.calc.vladHomeToLvivKm = Math.max(0, parseFloat(vladToLviv.value) || 0);
      state.calc.vladReturnKm = Math.max(0, parseFloat(vladReturn.value) || 0);
      saveJSON(STORAGE_KEYS.calc, state.calc);
      renderBudget();
    };

    [l100, price, food, carMode, extraNight, vladToLviv, vladReturn].forEach(el => {
      el.addEventListener("input", onUpdate);
      el.addEventListener("change", onUpdate);
    });
  }

  // 8. PICKS SUMMARY & TODOS
  function getSpotNameById(id) {
    const spot = getAllMapSpots().find(s => s.id === id);
    return spot ? spot.name : "Не обрано";
  }

  function renderPicksSummary() {
    const root = document.getElementById("picks-summary");
    root.innerHTML = Object.entries(VOTE_LABELS).map(([group, label]) => `
      <div class="pick-row">
        <span>${label}</span>
        <strong>${escapeHTML(getSpotNameById(state.picks[group]))}</strong>
      </div>
    `).join("");
  }

  function renderTodos() {
    const root = document.getElementById("todo-list");
    const doneCount = state.todos.filter(t => t.done).length;
    document.getElementById("todo-progress").textContent = `${doneCount} / ${state.todos.length}`;

    root.innerHTML = state.todos.map(t => `
      <li class="${t.done ? "done" : ""}">
        <input type="checkbox" id="${escapeHTML(t.id)}" data-todo-id="${escapeHTML(t.id)}" ${t.done ? "checked" : ""}>
        <label for="${escapeHTML(t.id)}">
          ${escapeHTML(t.text)}
          ${t.group ? `<span class="todo-group-tag">${escapeHTML(t.group)}</span>` : ""}
        </label>
      </li>
    `).join("");
  }

  // EVENTS
  function bindEvents() {
    // Global click delegation for map focus & voting
    document.addEventListener("click", e => {
      const voteBtn = e.target.closest("[data-vote-group]");
      if (voteBtn) {
        const group = voteBtn.dataset.voteGroup;
        const id = voteBtn.dataset.voteId;
        state.picks[group] = id;
        saveJSON(STORAGE_KEYS.picks, state.picks);
        renderDays();
        renderPicksSummary();
        renderBudget();
        if (state.activeCategory === "all") updateMapMarkers("all");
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

    const todayBtn = document.getElementById("btn-today");
    if (todayDayId) {
      todayBtn.hidden = false;
      todayBtn.addEventListener("click", () => scrollToToday("smooth"));
    }

    // Plan A / Plan B toggle
    document.querySelectorAll(".plan-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        state.planMode = btn.dataset.planMode;
        document.querySelectorAll(".plan-btn").forEach(b => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderDays();
      });
    });

    // Expand / Collapse all
    document.getElementById("btn-expand-all").addEventListener("click", () => {
      document.querySelectorAll("#days-list details").forEach(d => { d.open = true; });
    });
    document.getElementById("btn-collapse-all").addEventListener("click", () => {
      document.querySelectorAll("#days-list details").forEach(d => { d.open = false; });
    });

    // Map quick focus buttons
    document.getElementById("btn-focus-zakarpattia").addEventListener("click", () => {
      state.activeCategory = "all";
      renderMapFilters();
      updateMapMarkers("all");
      map.setView([48.52, 22.88], 9);
    });
    document.getElementById("btn-focus-uzhhorod").addEventListener("click", () => {
      state.activeCategory = "uzhhorod";
      renderMapFilters();
      updateMapMarkers("uzhhorod");
    });
    document.getElementById("btn-uzhhorod-map").addEventListener("click", () => {
      state.activeCategory = "uzhhorod";
      renderMapFilters();
      updateMapMarkers("uzhhorod");
      document.getElementById("map-section").scrollIntoView({ behavior: "smooth" });
    });
    document.getElementById("btn-focus-roads").addEventListener("click", () => {
      state.activeCategory = "base";
      renderMapFilters();
      updateMapMarkers("base");
    });

    // Uzhhorod checklist
    document.getElementById("uzhhorod-checklist").addEventListener("change", e => {
      const idx = e.target.dataset.uzhIdx;
      if (idx === undefined) return;
      state.uzhDone[idx] = e.target.checked;
      saveJSON(STORAGE_KEYS.uzh, state.uzhDone);
      renderUzhhorod();
    });

    // Todos toggle
    document.getElementById("todo-list").addEventListener("change", e => {
      const id = e.target.dataset.todoId;
      if (!id) return;
      const item = state.todos.find(t => t.id === id);
      if (item) {
        item.done = e.target.checked;
        saveJSON(STORAGE_KEYS.todos, state.todos);
        renderTodos();
      }
    });

    // Add custom todo
    document.getElementById("todo-form").addEventListener("submit", e => {
      e.preventDefault();
      const input = document.getElementById("todo-input");
      const text = input.value.trim();
      if (!text) return;
      state.todos.push({
        id: `todo-custom-${Date.now()}`,
        text,
        group: "Додано",
        done: false
      });
      saveJSON(STORAGE_KEYS.todos, state.todos);
      input.value = "";
      renderTodos();
    });

    // Voter select
    const voterSelect = document.getElementById("voter-name");
    voterSelect.value = state.voter;
    voterSelect.addEventListener("change", () => {
      state.voter = voterSelect.value;
      try { localStorage.setItem(STORAGE_KEYS.voter, state.voter); } catch {}
    });

    // Copy chat summary
    document.getElementById("btn-copy-chat").addEventListener("click", async () => {
      const pendingTodos = state.todos.filter(t => !t.done).slice(0, 5);
      const b = computeBudgetData();
      const lines = [
        `❄️ Відпустка Зима 2027 (23–31 січня)`,
        `🗳️ Вибір від: ${state.voter}`,
        ``,
        ...Object.entries(VOTE_LABELS).map(([k, label]) => `${label}: ${getSpotNameById(state.picks[k])}`),
        `🏰 29.01 Ужгород: Замок + Скансен + Корзо + Липова алея + Деца у нотаря`,
        ``,
        `💰 Орієнтовний бюджет (Закарпаття на 1 пару): ~${formatUAH(b.sharedTotalPair)} (паливо по Закарпаттю: ${b.zakTotalKm} км / ~${b.zakOneCarLiters.toFixed(1)} л)`,
        `🏨 Житло (Booking): Львів (23–25.01) ✓, Мукачево вул. Пушкіна, 3 (25–30.01) ✓`,
        `⚠️ Нагадування: вирішити ніч 30→31.01 (Поляна або +1 ніч у Мукачеві)`,
        pendingTodos.length ? `\n📌 Ще в планах:\n` + pendingTodos.map(t => `• ${t.text}`).join("\n") : ""
      ];
      await copyText(lines.join("\n"), "✓ Готово! Скопійовано — можна вставляти в Telegram / чат.");
    });

    // Copy shareable link with picks encoded in hash
    document.getElementById("btn-copy-link").addEventListener("click", async () => {
      const base = window.location.href.split("#")[0];
      const encoded = encodeURIComponent(JSON.stringify(state.picks));
      const shareUrl = `${base}#picks=${encoded}`;
      await copyText(shareUrl, "✓ Посилання з вашим вибором скопійовано!");
    });
  }

  function scrollToToday(behavior) {
    const el = todayDayId && document.getElementById(todayDayId);
    if (!el) return;
    if (!el.open) el.open = true;
    el.scrollIntoView({ behavior, block: "start" });
  }

  async function copyText(text, okMessage) {
    const fb = document.getElementById("share-feedback");
    try {
      await navigator.clipboard.writeText(text);
      fb.textContent = okMessage;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      fb.textContent = okMessage;
    }
    setTimeout(() => { fb.textContent = ""; }, 4500);
  }

  // INIT
  renderCountdown();
  renderBookings();
  renderCouples();
  renderDays();
  renderUzhhorod();
  renderBackup();
  initBudgetInputs();
  renderBudget();
  renderPicksSummary();
  renderTodos();
  initMap();
  bindEvents();
  if (todayDayId && (!window.location.hash || window.location.hash.includes("picks="))) {
    requestAnimationFrame(() => scrollToToday("auto"));
  }
})();
