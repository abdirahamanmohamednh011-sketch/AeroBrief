import { generateOFP, interpolatePoint } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';
import { fetchAircraftPosition, findFlightByCallsign, getFlightLiveData } from './engine/ifApi.js';
import { downloadOFP } from './engine/ofpPdf.js';

const $ = id => document.getElementById(id);
const KG_PER_LB = 0.45359237;
const localAirports = {};
let aircraftData = {};
let airportData = localAirports;
let usePounds = false;
let lastDispatch = null;
let map, tileLayer, routeLayer, alternateLayer, waypointLayer, trackedAircraftLayer;
let trackingEnabled = false;
let trackingTimer = null;
let trackingInFlight = false;
let trackedFlight = null;
let trackedPosition = null;
let trackingError = '';
let trackingGeneration = 0;

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function weight(value) {
  return Math.round(usePounds ? value / KG_PER_LB : value).toLocaleString('en-US');
}

function unit() {
  return usePounds ? 'LB' : 'KG';
}

function formatTime(hours) {
  const totalMinutes = Math.round(hours * 60);
  return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, '0')}`;
}

function initMap() {
  map = L.map('map', { zoomControl: true, scrollWheelZoom: false }).setView([35, -20], 2);
  setMapTiles();
  routeLayer = L.layerGroup().addTo(map);
  alternateLayer = L.layerGroup().addTo(map);
  waypointLayer = L.layerGroup().addTo(map);
  trackedAircraftLayer = L.layerGroup().addTo(map);
}

function setMapTiles() {
  const lightTheme = document.documentElement.dataset.theme === 'light';
  const url = lightTheme
    ? 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
    : 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
  const nextTileLayer = L.tileLayer(url, {
    attribution: lightTheme
      ? '&copy; OpenStreetMap contributors'
      : 'Tiles &copy; Esri',
    maxNativeZoom: lightTheme ? 19 : 16,
    maxZoom: 19
  }).addTo(map);
  if (tileLayer) map.removeLayer(tileLayer);
  tileLayer = nextTileLayer;
}

function normalizeAirport(code, airport) {
  const lat = Number(airport.lat), lon = Number(airport.lon);
  if (!code || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const elevationFt = Number(airport.elevation ?? airport.elev ?? airport.altitude ?? airport.alt);
  return {
    code: code.toUpperCase(),
    name: airport.name || airport.city || code,
    lat,
    lon,
    elevationFt: Number.isFinite(elevationFt) ? elevationFt : 0,
    isAirport: true
  };
}

async function loadAirportData() {
  const localResponse = await fetch('./data/airports.json');
  if (!localResponse.ok) throw new Error('The bundled airport file could not be loaded.');
  const bundled = await localResponse.json();
  for (const [code, airport] of Object.entries(bundled)) {
    const normalized = normalizeAirport(code, airport);
    if (normalized) localAirports[code] = normalized;
  }
  airportData = localAirports;
  updateAirportSuggestions();
  updateAirportNames();

  try {
    const response = await fetch('https://raw.githubusercontent.com/mwgg/Airports/master/airports.json');
    if (!response.ok) throw new Error(`Airport data request failed (${response.status}).`);
    const globalAirports = await response.json();
    for (const [key, airport] of Object.entries(globalAirports)) {
      const code = airport.icao || (key.length === 4 ? key : '');
      const normalized = normalizeAirport(code, airport);
      if (normalized && normalized.code.length === 4) airportData[normalized.code] = normalized;
    }
    updateAirportSuggestions();
    updateAirportNames();
    updatePreview();
    if (lastDispatch) renderMap(lastDispatch);
  } catch (error) {
    console.warn('Global airport data unavailable; using bundled airports.', error);
    $('airportStatus').textContent = 'BUNDLED DATA';
  }
}

function updateAirportSuggestions() {
  $('airportSuggestions').innerHTML = Object.values(airportData)
    .slice(0, 1200)
    .map(airport => `<option value="${escapeHTML(airport.code)}">${escapeHTML(airport.name)}</option>`)
    .join('');
}

function airportFromInput(id) {
  const code = $(id).value.trim().toUpperCase();
  $(id).value = code;
  return airportData[code] || null;
}

function updateAirportNames() {
  for (const [inputId, labelId] of [['dep', 'depName'], ['arr', 'arrName'], ['alt', 'altName']]) {
    const code = $(inputId).value.trim().toUpperCase();
    const airport = airportData[code];
    const label = $(labelId);
    label.textContent = airport ? airport.name : (code ? 'ICAO NOT FOUND' : 'OPTIONAL');
    label.classList.toggle('valid', Boolean(airport));
  }
  const allCodesValid = ['dep', 'arr', 'alt'].every(id => {
    const code = $(id).value.trim().toUpperCase();
    return !code || Boolean(airportData[code]);
  });
  $('airportStatus').textContent = allCodesValid ? 'ICAO VALIDATION' : 'CHECK ICAO';
  $('airportStatus').style.color = allCodesValid ? 'var(--cyan)' : 'var(--amber)';
}

function updateCallsign() {
  $('airline').value = $('airline').value.toUpperCase();
  $('callsign').value = `${$('airline').value.trim()}${$('flightNumber').value.trim()}`;
}

function setAircraftOptions() {
  $('aircraft').innerHTML = Object.entries(aircraftData)
    .map(([code, aircraft]) => `<option value="${escapeHTML(code)}">${escapeHTML(code)} — ${escapeHTML(aircraft.name)}</option>`)
    .join('');
  $('aircraft').value = 'A320';
  updateAircraftSpecs();
}

function updateAircraftSpecs() {
  const aircraft = aircraftData[$('aircraft').value];
  if (!aircraft) return;
  $('aircraftSpecs').textContent = `OEW ${weight(aircraft.oew)} ${unit()} · MTOW ${weight(aircraft.mtow)} ${unit()} · ${aircraft.cruiseMach.toFixed(2)}M / ${aircraft.tas}KTAS`;
}

function chooseFlightLevel(departure, arrival) {
  const selected = $('flightLevel').value;
  if (selected !== 'auto') return Number(selected);
  const eastbound = ((arrival.lon - departure.lon + 540) % 360) - 180 > 0;
  return eastbound ? 350 : 360;
}

function resolveRoutePoints(rawRoute, departure, arrival) {
  const codes = rawRoute.toUpperCase().match(/[A-Z0-9]{2,8}/g) || [];
  const usableCodes = codes.filter(code => code !== departure.code && code !== arrival.code);
  return usableCodes.map((code, index) => {
    const known = airportData[code];
    const point = known || interpolatePoint(departure, arrival, (index + 1) / (usableCodes.length + 1));
    return { ...point, code, name: known?.name || 'Interpolated route fix', isAirport: Boolean(known) };
  });
}

function getPreview() {
  const departure = airportFromInput('dep');
  const arrival = airportFromInput('arr');
  if (!departure || !arrival || !aircraftData[$('aircraft').value]) return null;
  const alternateCode = $('alt').value.trim().toUpperCase();
  const aircraft = aircraftData[$('aircraft').value];
  const taxiMinutes = Number($('taxiTime').value);
  return generateOFP(aircraft, departure, arrival, Number($('payload').value), {
    routePoints: resolveRoutePoints($('route').value, departure, arrival),
    alternate: alternateCode ? airportData[alternateCode] : null,
    extraFuelMinutes: Number($('extraFuel').value),
    taxiMinutes: Number.isFinite(taxiMinutes) ? taxiMinutes : 15,
    cruiseFL: chooseFlightLevel(departure, arrival)
  });
}

function updatePreview() {
  const payloadPct = Number($('payload').value);
  $('payloadLabel').textContent = `${payloadPct}%`;
  $('payloadPreview').textContent = `${payloadPct}%`;
  const preview = getPreview();
  $('fuelPreview').textContent = preview ? `${preview.fuelPct}%` : '—%';
}

function validateForm() {
  const departure = airportFromInput('dep');
  const arrival = airportFromInput('arr');
  const alternateCode = $('alt').value.trim().toUpperCase();
  $('alt').value = alternateCode;
  const alternate = alternateCode ? airportData[alternateCode] : null;
  const airline = $('airline').value.trim().toUpperCase();
  $('airline').value = airline;
  const flightNumber = $('flightNumber').value.trim();
  const errors = [];
  if (!departure) errors.push('Enter a valid departure ICAO.');
  if (!arrival) errors.push('Enter a valid arrival ICAO.');
  if (alternateCode && !alternate) errors.push('Enter a valid alternate ICAO or leave it blank.');
  if (departure && arrival && departure.code === arrival.code) errors.push('Departure and arrival must be different airports.');
  if (!/^[A-Z0-9]{2,3}$/.test(airline)) errors.push('Airline ICAO must contain 2–3 letters or numbers.');
  if (!flightNumber) errors.push('Enter a flight number.');
  const extraFuel = Number($('extraFuel').value), taxiTime = Number($('taxiTime').value);
  if (!Number.isFinite(extraFuel) || extraFuel < 0 || extraFuel > 120) errors.push('Extra fuel must be between 0 and 120 minutes.');
  if (!Number.isFinite(taxiTime) || taxiTime < 0 || taxiTime > 60) errors.push('Taxi time must be between 0 and 60 minutes.');
  if (errors.length) {
    $('formError').textContent = errors.join(' ');
    $('formError').classList.add('visible');
    return null;
  }
  $('formError').classList.remove('visible');
  return { departure, arrival, alternate, airline, flightNumber };
}

async function getWeather(icao, kind = 'metar') {
  if (!icao) return 'NOT SPECIFIED';
  try {
    const response = await fetch(`https://aviationweather.gov/api/data/${kind}?ids=${encodeURIComponent(icao)}&format=raw`);
    if (!response.ok) throw new Error(`Weather service returned ${response.status}.`);
    const text = (await response.text()).trim();
    return text || `NO ${kind.toUpperCase()} AVAILABLE`;
  } catch (error) {
    console.warn(`${kind.toUpperCase()} unavailable for ${icao}.`, error);
    return `${kind.toUpperCase()} UNAVAILABLE`;
  }
}

async function fetchWeather(dispatch) {
  if (!$('prefMetars').checked) {
    return [dispatch.departure, dispatch.arrival, ...(dispatch.alternate ? [dispatch.alternate] : [])]
      .map((airport, index) => ({ code: airport.code, label: ['DEPARTURE', 'ARRIVAL', 'ALTERNATE'][index], metar: 'LIVE METARS DISABLED' }));
  }
  const airports = [
    { airport: dispatch.departure, label: 'DEPARTURE' },
    { airport: dispatch.arrival, label: 'ARRIVAL' },
    ...(dispatch.alternate ? [{ airport: dispatch.alternate, label: 'ALTERNATE' }] : [])
  ];
  return Promise.all(airports.map(async ({ airport, label }) => ({
    code: airport.code,
    label,
    metar: await getWeather(airport.code)
  })));
}

function greatCircleSegment(start, end, samples = 32) {
  return Array.from({ length: samples + 1 }, (_, index) => {
    const point = interpolatePoint(start, end, index / samples);
    return [point.lat, point.lon];
  });
}

function mapTag(point, alternate = false) {
  const code = escapeHTML(point.code);
  return L.divIcon({
    className: '',
    html: `<span class="map-icao-tag${alternate ? ' alternate' : ''}">${code}</span>`,
    iconSize: [code.length * 8 + 14, 24],
    iconAnchor: [code.length * 4 + 7, 12]
  });
}

function renderMap(dispatch) {
  routeLayer.clearLayers();
  alternateLayer.clearLayers();
  waypointLayer.clearLayers();
  const waypoints = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  const routeLatLngs = [];
  waypoints.slice(1).forEach((point, index) => {
    const arc = greatCircleSegment(waypoints[index], point);
    routeLatLngs.push(...(index ? arc.slice(1) : arc));
  });
  L.polyline(routeLatLngs, { color: '#06b6d4', weight: 9, opacity: .12 }).addTo(routeLayer);
  L.polyline(routeLatLngs, { color: '#06b6d4', weight: 2.5, opacity: .95 }).addTo(routeLayer);

  waypoints.forEach((point, index) => {
    L.marker([point.lat, point.lon], { icon: mapTag(point) })
      .bindPopup(`<strong>${escapeHTML(point.code)}</strong><br>${escapeHTML(point.name)}`)
      .addTo(waypointLayer);
  });
  if (dispatch.alternate) {
    L.polyline(greatCircleSegment(dispatch.arrival, dispatch.alternate), { color: '#f59e0b', weight: 2, opacity: .9, dashArray: '6 7' }).addTo(alternateLayer);
    L.marker([dispatch.alternate.lat, dispatch.alternate.lon], { icon: mapTag(dispatch.alternate, true) })
      .bindPopup(`<strong>ALTN ${escapeHTML(dispatch.alternate.code)}</strong><br>${escapeHTML(dispatch.alternate.name)}`)
      .addTo(alternateLayer);
  }
  const bounds = L.latLngBounds(routeLatLngs);
  if (dispatch.alternate) bounds.extend([dispatch.alternate.lat, dispatch.alternate.lon]);
  map.fitBounds(bounds, { padding: [55, 55], maxZoom: 6 });
  window.setTimeout(() => map.invalidateSize(), 50);
  applyMapLayers();
  if (trackingEnabled && trackedPosition) updateTrackedAircraftMap(trackedPosition);
}

function distanceNm(start, end) {
  const radians = degrees => degrees * Math.PI / 180;
  const lat1 = radians(start.lat), lat2 = radians(end.lat);
  const deltaLat = lat2 - lat1, deltaLon = radians(end.lon - start.lon);
  const arc = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return 3440.065 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
}

function remainingRouteDistance(position, dispatch) {
  const route = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  if (route.length < 2) return distanceNm(position, dispatch.arrival);
  let closestSegment = 0;
  let closestDistance = Infinity;
  const longitudeDelta = value => ((value + 540) % 360) - 180;

  for (let index = 0; index < route.length - 1; index++) {
    const start = route[index], end = route[index + 1];
    const meanLatitude = (start.lat + end.lat + position.lat) / 3 * Math.PI / 180;
    const xScale = 60 * Math.cos(meanLatitude), yScale = 60;
    const dx = longitudeDelta(end.lon - start.lon) * xScale, dy = (end.lat - start.lat) * yScale;
    const px = longitudeDelta(position.lon - start.lon) * xScale, py = (position.lat - start.lat) * yScale;
    const fraction = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    const crossTrack = Math.hypot(px - dx * fraction, py - dy * fraction);
    if (crossTrack < closestDistance) {
      closestDistance = crossTrack;
      closestSegment = index;
    }
  }

  let remaining = distanceNm(position, route[closestSegment + 1]);
  for (let index = closestSegment + 1; index < route.length - 1; index++) {
    remaining += distanceNm(route[index], route[index + 1]);
  }
  return remaining;
}

function updateTrackedAircraftMap(position) {
  const icon = L.divIcon({
    className: 'tracked-aircraft-icon',
    html: `<span style="transform:rotate(${position.heading}deg)">✈</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17]
  });
  if (!trackedAircraftLayer) return;
  trackedAircraftLayer.clearLayers();
  L.marker([position.latitude, position.longitude], { icon, zIndexOffset: 1000 })
    .bindPopup(`<strong>${escapeHTML(lastDispatch.callsign)}</strong><br>ALT ${Math.round(position.altitude).toLocaleString()} FT · HDG ${Math.round(position.heading)}°`)
    .addTo(trackedAircraftLayer);
  map.setView([position.latitude, position.longitude], Math.max(map.getZoom(), 6));
}

function updateTrackingDisplay() {
  const output = $('liveTrackDetails');
  if (!output || !lastDispatch) return;
  if (!trackingEnabled) {
    output.innerHTML = '<div class="weather-text">Tracking is off. Enable “Track Live Flight” to locate this callsign and monitor the route.</div>';
    return;
  }
  if (!trackedFlight) {
    output.innerHTML = `<div class="weather-text">Looking for ${escapeHTML(lastDispatch.callsign)} in ${escapeHTML(lastDispatch.liveData?.server || lastDispatch.serverName)}…</div>`;
    return;
  }
  if (!trackedPosition) {
    output.innerHTML = `<div class="weather-text">${escapeHTML(trackingError || 'Waiting for the aircraft position…')}</div>`;
    return;
  }

  const position = trackedPosition;
  const remaining = remainingRouteDistance(
    { lat: position.latitude, lon: position.longitude },
    lastDispatch
  );
  const targetElevation = Number(lastDispatch.arrival.elevationFt || 0);
  const todDistance = Math.max(0, (position.altitude - targetElevation) / 1000 * 3);
  const todText = remaining <= todDistance ? 'TOD REACHED' : `TOD IN ${Math.round(remaining - todDistance)} NM`;
  const arrivalAtis = lastDispatch.liveData?.airports.find(item => item.code === lastDispatch.arrival.code);
  const aheadCodes = new Set([lastDispatch.arrival.code, ...(lastDispatch.alternate ? [lastDispatch.alternate.code] : [])]);
  const aheadNotams = (lastDispatch.liveData?.notams || []).filter(notam => aheadCodes.has(notam.airport));
  const notamContent = lastDispatch.liveData?.notamsStatus === 'unavailable'
    ? `NOTAM data unavailable${lastDispatch.liveData.notamsError ? `: ${escapeHTML(lastDispatch.liveData.notamsError)}` : ''}`
    : lastDispatch.liveData?.notamsStatus === 'simulated'
      ? 'Session NOTAMs require a live Infinite Flight API session.'
    : aheadNotams.length
      ? aheadNotams.map(notam => `<div class="weather-text"><strong>${escapeHTML(notam.airport)}</strong> · ${escapeHTML(notam.text)}</div>`).join('')
      : 'No active arrival or alternate NOTAMs ahead.';

  output.innerHTML = `<div class="live-track-metrics">
      <div><span class="brief-label">DISTANCE REMAINING</span><strong>${Math.round(remaining).toLocaleString()} NM</strong></div>
      <div><span class="brief-label">TOP OF DESCENT</span><strong>${escapeHTML(todText)}</strong></div>
      <div><span class="brief-label">LIVE POSITION</span><strong>${Math.round(position.altitude).toLocaleString()} FT · HDG ${Math.round(position.heading)}° · GS ${Math.round(position.groundSpeed)} KT</strong></div>
    </div>
    <div class="weather-grid">
      <div class="weather-card"><div class="weather-title">ARRIVAL ATIS · ${escapeHTML(lastDispatch.arrival.code)}</div><div class="weather-text">${escapeHTML(arrivalAtis?.atis || 'ATIS unavailable')}</div></div>
      <div class="weather-card"><div class="weather-title">ACTIVE NOTAMS AHEAD</div>${notamContent}</div>
    </div>
    ${trackingError ? `<div class="weather-text mt-2">${escapeHTML(trackingError)}</div>` : ''}`;
}

function applyMapLayers() {
  for (const button of document.querySelectorAll('.map-layer')) {
    const enabled = button.getAttribute('aria-pressed') === 'true';
    const layer = { route: routeLayer, alternate: alternateLayer, waypoints: waypointLayer }[button.dataset.layer];
    if (enabled && !map.hasLayer(layer)) map.addLayer(layer);
    if (!enabled && map.hasLayer(layer)) map.removeLayer(layer);
  }
}

function formatWeightFuel(number) {
  return `${weight(number)} ${unit()}`;
}

function renderDispatch(dispatch) {
  const { ofp, aircraft, flightId, cruiseFL } = dispatch;
  const statusClass = ofp.overweight ? 'brief-status over' : 'brief-status';
  const status = ofp.overweight ? 'CHECK WEIGHT / FUEL LIMITS' : 'WITHIN AIRFRAME LIMITS';
  const row = (label, value, total = false) => `<div class="brief-row${total ? ' total' : ''}"><span>${label}</span><strong>${value}</strong></div>`;
  const stat = (label, value, suffix) => `<div class="brief-stat"><div class="brief-label">${label}</div><div class="brief-value">${value}<small class="ml-1 text-[8px] text-slate-500">${suffix}</small></div></div>`;
  const routeLabel = `${dispatch.departure.code} → ${dispatch.arrival.code}${dispatch.alternate ? ` / ALTN ${dispatch.alternate.code}` : ''}`;
  const navlog = $('prefNavlog').checked ? `
    <section class="brief-section">
      <div class="brief-section-title"><span>WAYPOINT NAVIGATION LOG</span><span>${dispatch.routePoints.length} ROUTE FIXES · FL${cruiseFL}</span></div>
      <div class="brief-table-wrap scrollbar"><table class="brief-table"><thead><tr><th>WAYPOINT</th><th>ALT</th><th>LAT / LON</th><th>LEG NM</th><th>ETE</th><th>REM FUEL</th></tr></thead>
      <tbody>${ofp.legs.map(leg => `<tr><td>${escapeHTML(leg.waypoint.code)}</td><td>FL${cruiseFL}</td><td>${leg.waypoint.lat.toFixed(3)} / ${leg.waypoint.lon.toFixed(3)}</td><td>${leg.distance}</td><td>${leg.eteMinutes} MIN</td><td>${formatWeightFuel(leg.remainingFuel)}</td></tr>`).join('')}</tbody></table></div>
    </section>` : '';
  const weather = dispatch.weather?.length ? dispatch.weather : [];
  const liveAtis = dispatch.liveData?.airports || [];
  const modeLabel = dispatch.liveData?.mode === 'live' ? 'LIVE API CONNECTED' : dispatch.liveData?.mode === 'mixed' ? 'LIVE / SIMULATED FALLBACK' : 'SIMULATED DATA';
  const toolbar = `<div class="brief-actions" role="toolbar" aria-label="Flight briefing actions">
    <button class="brief-action" type="button" data-brief-action="edit">⚙ Edit Flight</button>
    <button class="brief-action" type="button" data-brief-action="pdf">📄 View PDF</button>
    <button class="brief-action" type="button" data-brief-action="prefile">☁ Prefile</button>
    <button class="brief-action" type="button" data-brief-action="takeoff">🛫 Takeoff</button>
    <button class="brief-action" type="button" data-brief-action="landing">🛬 Landing</button>
  </div>
  <div class="api-banner live-data-banner">SIMULATED FLIGHT ONLY — INFINITE FLIGHT LIVE DATA <span class="float-right">${escapeHTML(modeLabel)} · ${escapeHTML(dispatch.liveData?.server || dispatch.serverName)}</span></div>`;
  const notams = dispatch.liveData?.notams || [];
  const notamStatus = dispatch.liveData?.notamsStatus;
  const notamContent = notamStatus === 'unavailable'
    ? `SESSION NOTAMs UNAVAILABLE${dispatch.liveData?.notamsError ? `: ${escapeHTML(dispatch.liveData.notamsError)}` : ''}`
    : notamStatus === 'simulated'
      ? 'SESSION NOTAMs REQUIRE A LIVE INFINITE FLIGHT API SESSION.'
    : notams.length
      ? notams.map(notam => `<div class="weather-card"><div class="weather-title">${escapeHTML(notam.airport)} · ACTIVE SESSION NOTAM</div><div class="weather-text">${escapeHTML(notam.text)}</div></div>`).join('')
      : 'No active session NOTAMs affecting the departure, arrival or alternate airports.';

  $('drawerStatus').textContent = `${flightId} · ${routeLabel}`;
  $('output').innerHTML = `${toolbar}
    <div class="brief-head">
      <div><div class="brief-kicker">OPERATIONAL FLIGHT PLAN · AEROBRIEF</div><div class="brief-flight">${escapeHTML(flightId)}</div>
        <div class="brief-route">${escapeHTML(dispatch.callsign)} · ${escapeHTML(aircraft.name)} · ${escapeHTML(routeLabel)}</div></div>
      <span class="${statusClass}">${status}</span>
    </div>
    <div class="brief-stats">
      ${stat('AIR DISTANCE', ofp.distance.toLocaleString(), 'NM')}
      ${stat('BLOCK TIME', formatTime(ofp.hours + Number($('taxiTime').value || 0) / 60), 'HH:MM')}
      ${stat('CRUISE LEVEL', `FL${cruiseFL}`, 'CRUISE')}
      ${stat('AIRFRAME', aircraft.cruiseMach.toFixed(2), 'MACH')}
    </div>
    <div class="quick-set">
      <div class="quick-title">INFINITE FLIGHT · WEIGHT &amp; BALANCE TARGETS</div>
      <div class="mt-1 text-[9px] text-slate-500">Enter these exact slider percentages in the aircraft setup before departure.</div>
      <div class="quick-grid">
        <div class="quick-metric"><div class="brief-label">FUEL SLIDER</div><div class="quick-num">${ofp.fuelPct}%</div><div class="brief-label">${formatWeightFuel(ofp.block)} BLOCK FUEL</div></div>
        <div class="quick-metric"><div class="brief-label">PAYLOAD SLIDER</div><div class="quick-num">${ofp.payloadPct}%</div><div class="brief-label">${formatWeightFuel(ofp.payload)} PAYLOAD</div></div>
      </div>
    </div>
    <div class="brief-columns">
      <div class="brief-panel"><div class="brief-panel-title">FUEL PLAN · ${unit()}</div>
        ${row('TRIP', weight(ofp.trip))}${row('CONT 5%', weight(ofp.contingency))}${row('ALTN', weight(ofp.alternateFuel))}${row('FINRES 45 MIN', weight(ofp.finalReserve))}${row('TAXI', weight(ofp.taxi))}${row('EXTRA', weight(ofp.extra))}${row('BLOCK FUEL', weight(ofp.block), true)}
      </div>
      <div class="brief-panel"><div class="brief-panel-title">WEIGHT SUMMARY · ${unit()}</div>
        ${row('OEW', weight(aircraft.oew))}${row('PAYLOAD', weight(ofp.payload))}${row('ZFW', weight(ofp.zeroFuelWeight))}${row('TOW', weight(ofp.takeoffWeight))}${row('LAW', weight(ofp.landingWeight))}${row('MTOW / MLW', `${weight(aircraft.mtow)} / ${weight(aircraft.mlw)}`, true)}
      </div>
    </div>
    <div class="brief-section-title mt-3"><span>DISPATCH FLAGS</span><span>${$('prefEtops').checked ? 'ETOPS REQUESTED' : 'STANDARD'} · ${$('prefStepClimbs').checked ? 'STEP CLIMBS ON' : 'STEP CLIMBS OFF'}</span></div>
    ${navlog}
    <section class="brief-section">
      <div class="brief-section-title"><span>LIVE DEPARTURE / ARRIVAL / ALTERNATE METARS</span><span>${$('prefMetars').checked ? 'AVIATIONWEATHER.GOV' : 'DISABLED'}</span></div>
      <div class="weather-grid">${weather.map(item => `<div class="weather-card"><div class="weather-title">${escapeHTML(item.code)} · ${escapeHTML(item.label)}</div><div class="weather-text">${escapeHTML(item.metar)}</div></div>`).join('')}</div>
    </section>
    <section class="brief-section">
      <div class="brief-section-title"><span>INFINITE FLIGHT ATIS</span><span>${escapeHTML(dispatch.liveData?.server || dispatch.serverName)}</span></div>
      <div class="weather-grid">${liveAtis.map(item => `<div class="weather-card"><div class="weather-title">${escapeHTML(item.code)} · ${item.source === 'live' ? 'LIVE IF ATIS' : 'SIMULATED IF ATIS'}</div><div class="weather-text">${escapeHTML(item.info?.name || item.info?.airportName || item.code)}<br>${escapeHTML(item.atis)}</div></div>`).join('')}</div>
    </section>
    <section class="brief-section">
      <div class="brief-section-title"><span>INFINITE FLIGHT SESSION NOTAMS</span><span>${notamStatus === 'live' ? 'ACTIVE' : notamStatus === 'unavailable' ? 'UNAVAILABLE' : 'SIMULATED'}</span></div>
      <div class="weather-grid">${notamContent}</div>
    </section>
    <section class="brief-section">
      <div class="brief-section-title"><span>LIVE FLIGHT TRACKING</span><span>${trackingEnabled ? 'TRACKING' : 'STANDBY · 15 SEC UPDATES'}</span></div>
      <div id="liveTrackDetails" class="live-track-details"></div>
    </section>
    <p class="brief-disclaimer">Dispatch figures are representative planning estimates, not certified performance data. Verify aircraft limits, fuel and weather before flight.</p>`;
  $('output').querySelectorAll('[data-brief-action]').forEach(button => button.addEventListener('click', () => {
    handleBriefingAction(button.dataset.briefAction);
  }));
  $('trackLiveBtn').disabled = false;
  $('trackLiveBtn').setAttribute('aria-pressed', String(trackingEnabled));
  updateTrackingDisplay();
}

function openDrawer(open = true) {
  $('ofpDrawer').classList.toggle('open', open);
  $('drawerBackdrop').classList.toggle('open', open);
  $('ofpDrawer').setAttribute('aria-expanded', String(open));
  $('drawerToggle').textContent = open ? '⌄' : '⌃';
  if (open) window.setTimeout(() => map.invalidateSize(), 320);
}

async function generateDispatch(event) {
  event?.preventDefault();
  const input = validateForm();
  if (!input) return;
  stopLiveTracking();
  $('trackLiveBtn').disabled = true;
  const aircraft = aircraftData[$('aircraft').value];
  const routePoints = resolveRoutePoints($('route').value, input.departure, input.arrival);
  const cruiseFL = chooseFlightLevel(input.departure, input.arrival);
  const ofp = generateOFP(aircraft, input.departure, input.arrival, Number($('payload').value), {
    routePoints,
    alternate: input.alternate,
    extraFuelMinutes: Number($('extraFuel').value),
    taxiMinutes: Number($('taxiTime').value),
    cruiseFL
  });
  const flightId = `${input.airline}${input.flightNumber}`;
  const button = $('generateTopBtn');
  button.disabled = true;
  button.textContent = 'BUILDING OFP…';
  try {
    const shell = { ...input, callsign: $('callsign').value, aircraft, routePoints, cruiseFL, ofp, flightId };
    const server = $('ifServer').value;
    const [weather, liveData] = await Promise.all([
      fetchWeather(shell),
      getFlightLiveData({ server, departure: input.departure, arrival: input.arrival, alternate: input.alternate })
    ]);
    const serverName = liveData.server;
    lastDispatch = {
      ...shell, weather, liveData, serverName,
      fpl: buildFPL(input.departure, routePoints, input.arrival, input.alternate)
    };
    renderMap(lastDispatch);
    renderDispatch(lastDispatch);
    $('downloadBtn').disabled = false;
    openDrawer(true);
  } finally {
    button.disabled = false;
    button.textContent = 'GENERATE OFP';
    $('trackLiveBtn').disabled = !lastDispatch;
  }
}

function downloadFPL() {
  if (!lastDispatch) return;
  const file = new Blob([lastDispatch.fpl], { type: 'application/xml;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${lastDispatch.departure.code}-${lastDispatch.arrival.code}.fpl`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function editFlight() {
  openDrawer(false);
  $('dispatchForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('airline').focus({ preventScroll: true });
}

async function prefileFlight() {
  if (!lastDispatch) return;
  downloadFPL();
  const route = [lastDispatch.departure.code, ...lastDispatch.routePoints.map(point => point.code), lastDispatch.arrival.code].join(' ');
  const remarks = `IF ATC FLIGHT PLAN ${lastDispatch.flightId} ${lastDispatch.aircraft.name} ${lastDispatch.departure.code}-${lastDispatch.arrival.code} ROUTE ${route} FL${lastDispatch.cruiseFL} FUEL ${lastDispatch.ofp.fuelPct}% PAYLOAD ${lastDispatch.ofp.payloadPct}%`;
  try {
    await navigator.clipboard.writeText(remarks);
    showToast('Infinite Flight .FPL downloaded; ATC flight plan remarks copied.');
  } catch (error) {
    const temporary = document.createElement('textarea');
    temporary.value = remarks;
    temporary.setAttribute('readonly', '');
    temporary.style.position = 'fixed';
    temporary.style.opacity = '0';
    document.body.append(temporary);
    temporary.select();
    const copied = document.execCommand('copy');
    temporary.remove();
    if (copied) showToast('Infinite Flight .FPL downloaded; ATC flight plan remarks copied.');
    else {
      console.warn('Clipboard access was denied for the IF flight plan remarks.', error);
      showToast('The .FPL was downloaded, but remarks could not be copied. Check clipboard permissions.');
    }
  }
}

async function viewPdf() {
  if (!lastDispatch) return;
  if (!window.jspdf?.jsPDF) {
    openPrintableOFP(lastDispatch);
    return;
  }
  const button = $('output').querySelector('[data-brief-action="pdf"]');
  if (button) button.disabled = true;
  try {
    await downloadOFP(lastDispatch, $('map'), usePounds, map);
    showToast('AeroBrief OFP PDF downloaded.');
  } catch (error) {
    console.error('Could not generate the AeroBrief PDF.', error);
    openPrintableOFP(lastDispatch);
  } finally {
    if (button) button.disabled = false;
  }
}

function openPrintableOFP(dispatch) {
  const printWindow = window.open('', '_blank');
  const { ofp, aircraft } = dispatch;
  const formatWeight = value => `${weight(value)} ${unit()}`;
  const esc = escapeHTML;
  const fuelRows = [
    ['TRIP', ofp.trip], ['CONT 5%', ofp.contingency], ['ALTN', ofp.alternateFuel],
    ['FINRES', ofp.finalReserve], ['TAXI', ofp.taxi], ['BLOCK FUEL', ofp.block]
  ];
  const weightRows = [
    ['OEW', aircraft.oew], ['PAYLOAD', ofp.payload], ['ZFW', ofp.zeroFuelWeight],
    ['TOW', ofp.takeoffWeight], ['LAW', ofp.landingWeight]
  ];
  const atisFor = code => dispatch.liveData?.airports.find(item => item.code === code);
  const atisBlock = (title, code) => {
    const item = atisFor(code);
    return `<section class="panel"><h2>${esc(title)} · ${esc(code)}</h2><p class="source">${item?.source === 'live' ? 'INFINITE FLIGHT LIVE ATIS' : 'SIMULATED FLIGHT ONLY'}</p><pre>${esc(item?.atis || 'SIMULATED ATIS NOT AVAILABLE')}</pre></section>`;
  };
  const notams = dispatch.liveData?.notams || [];
  const notamText = dispatch.liveData?.notamsStatus === 'unavailable'
    ? `SESSION NOTAMS UNAVAILABLE${dispatch.liveData.notamsError ? `: ${dispatch.liveData.notamsError}` : ''}`
    : dispatch.liveData?.notamsStatus === 'simulated'
      ? 'SESSION NOTAMS REQUIRE A LIVE INFINITE FLIGHT API SESSION.'
    : notams.length
      ? notams.map(notam => `${notam.airport} · ${notam.text}`).join('\n')
      : 'No active session NOTAMs affect the departure, arrival or alternate airports.';
  const notamBlock = `<section class="panel"><h2>Active Infinite Flight Session NOTAMs</h2><p class="source">${dispatch.liveData?.notamsStatus === 'live' ? 'SESSION DATA' : 'DATA STATUS'}</p><pre>${esc(notamText)}</pre></section>`;
  const navRows = ofp.legs.map(leg => `<tr><td>${esc(leg.waypoint.code)}</td><td>FL${dispatch.cruiseFL}</td><td>${leg.waypoint.lat.toFixed(3)} / ${leg.waypoint.lon.toFixed(3)}</td><td>${leg.distance}</td><td>${leg.eteMinutes} MIN</td><td>${formatWeight(leg.remainingFuel)}</td></tr>`).join('');
  const routeFixes = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  const chartPoints = routeFixes.map((point, index) => {
    const x = 70 + index * (760 / Math.max(routeFixes.length - 1, 1));
    const y = 185 + Math.sin(index / Math.max(routeFixes.length - 1, 1) * Math.PI) * -90;
    return { ...point, x, y };
  });
  const chartPath = chartPoints.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
  const mapChart = `<svg viewBox="0 0 900 340" role="img" aria-label="Schematic route chart"><defs><pattern id="grid" width="45" height="34" patternUnits="userSpaceOnUse"><path d="M 45 0 L 0 0 0 34" fill="none" stroke="#dbe4e8" stroke-width="1"/></pattern></defs><rect width="900" height="340" fill="#f3f7f8"/><rect width="900" height="340" fill="url(#grid)"/><text x="20" y="26" fill="#64748b" font-size="12" font-family="monospace">ROUTE SCHEMATIC · NOT FOR NAVIGATION</text><path d="${chartPath}" fill="none" stroke="#06b6d4" stroke-width="4"/>${chartPoints.map(point => `<circle cx="${point.x}" cy="${point.y}" r="6" fill="#06b6d4"/><text x="${point.x + 10}" y="${point.y - 10}" fill="#111827" font-size="13" font-weight="bold" font-family="monospace">${esc(point.code)}</text>`).join('')}${dispatch.alternate ? `<path d="M ${chartPoints.at(-1).x} ${chartPoints.at(-1).y} L 800 240" fill="none" stroke="#f59e0b" stroke-width="3" stroke-dasharray="8 7"/><circle cx="800" cy="240" r="6" fill="#f59e0b"/><text x="812" y="236" fill="#92400e" font-size="13" font-weight="bold" font-family="monospace">${esc(dispatch.alternate.code)}</text>` : ''}</svg>`;
  const printable = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(dispatch.flightId)} AeroBrief OFP</title><style>
    *{box-sizing:border-box}body{margin:0;background:#e8edf0;color:#17212b;font:12px "Courier New",monospace}.page{width:100%;max-width:1100px;min-height:760px;margin:18px auto;padding:34px;background:#fff;box-shadow:0 6px 25px #0f172a22;page-break-after:always}.page:last-child{page-break-after:auto}.masthead{padding:18px 20px;background:#0c1823;color:white;border-bottom:4px solid #06b6d4}.brand{color:#67e8f9;font-size:11px;letter-spacing:2px}.masthead h1{margin:12px 0 5px;font-size:24px}.muted{color:#aab8c2;font-size:11px}.meta{display:flex;justify-content:space-between;gap:12px;margin-top:8px;color:#d4dde2;font-size:11px}.columns{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:18px}.panel{position:relative;margin:0 0 12px;padding:13px;border:1px solid #d5dee3;border-radius:6px;break-inside:avoid}.panel h2{margin:0 0 10px;padding-bottom:7px;border-bottom:2px solid #0891b2;color:#087c91;font-size:12px;text-transform:uppercase;letter-spacing:1px}.panel .source{position:absolute;top:14px;right:13px;margin:0;color:#a16207;font-size:9px}.row{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #e8edf0}.row:last-child{border:0}.row strong{color:#17212b}.quick{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:4px 0 15px;padding:14px;border:1px solid #0891b255;background:#f0fbfd;border-radius:6px}.quick strong{display:block;margin-top:5px;color:#087c91;font-size:20px}.quick div:last-child strong{color:#b45309}pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55}.table-wrap{overflow:hidden;border:1px solid #d5dee3;border-radius:5px}table{width:100%;border-collapse:collapse;font-size:10px}th{text-align:left;color:#64748b;background:#eff4f6}td,th{padding:7px;border-bottom:1px solid #e4eaed}td:first-child{color:#087c91;font-weight:bold}.foot{margin-top:14px;padding-top:8px;border-top:1px solid #cbd5e1;color:#64748b;font-size:9px}.chart{margin-top:20px;padding:15px;border:1px solid #d5dee3;border-radius:6px}.chart svg{display:block;width:100%;height:auto}.wind{margin:14px 0;color:#a16207;font-weight:bold}.notice{margin-top:12px;color:#64748b;font-size:10px}
    @media print{body{background:#fff}.page{width:100%;max-width:none;min-height:0;margin:0;padding:24px;box-shadow:none}.panel{break-inside:avoid}@page{size:A4 landscape;margin:10mm}}
  </style></head><body>
    <article class="page"><header class="masthead"><div class="brand">AEROBRIEF / INFINITE FLIGHT DISPATCH</div><h1>FLIGHT RELEASE</h1><div>${esc(dispatch.flightId)} · ${esc(dispatch.departure.code)} → ${esc(dispatch.arrival.code)}${dispatch.alternate ? ` / ALTN ${esc(dispatch.alternate.code)}` : ''}</div><div class="meta"><span>${esc(aircraft.name)} · ${esc(dispatch.serverName)}</span><span>${ofp.distance.toLocaleString()} NM · FL${dispatch.cruiseFL}</span></div></header>
    <div class="columns"><section class="panel"><h2>Planned Fuel · ${unit()}</h2>${fuelRows.map(([label, amount]) => `<div class="row"><span>${label}</span><strong>${formatWeight(amount)}</strong></div>`).join('')}</section><section class="panel"><h2>Weight Summary · ${unit()}</h2>${weightRows.map(([label, amount]) => `<div class="row"><span>${label}</span><strong>${formatWeight(amount)}</strong></div>`).join('')}</section></div>
    <section class="quick"><div>INFINITE FLIGHT · FUEL SLIDER<strong>${ofp.fuelPct}%</strong></div><div>INFINITE FLIGHT · PAYLOAD SLIDER<strong>${ofp.payloadPct}%</strong></div></section>
    <section class="panel"><h2>Waypoint Navigation Log · FL${dispatch.cruiseFL}</h2><div class="table-wrap"><table><thead><tr><th>FIX</th><th>ALT</th><th>LAT / LON</th><th>LEG NM</th><th>ETE</th><th>REM FUEL</th></tr></thead><tbody>${navRows}</tbody></table></div></section>
    <div class="columns">${atisBlock('DEPARTURE INFINITE FLIGHT ATIS', dispatch.departure.code)}${atisBlock('ARRIVAL INFINITE FLIGHT ATIS', dispatch.arrival.code)}</div>${notamBlock}<p class="notice">Planning estimates only. Verify aircraft limits, fuel and weather before flight.</p><footer class="foot">AEROBRIEF · FOR INFINITE FLIGHT SIMULATION ONLY · PAGE 1 / 2</footer></article>
    <article class="page"><header class="masthead"><div class="brand">AEROBRIEF / ROUTE & WIND CHART</div><h1>${esc(dispatch.flightId)} · ${esc(dispatch.departure.code)} → ${esc(dispatch.arrival.code)}</h1><div class="meta"><span>${esc(aircraft.name)}</span><span>${ofp.distance.toLocaleString()} NM · FL${dispatch.cruiseFL}</span></div></header><div class="chart">${mapChart}</div><p class="wind">ILLUSTRATIVE WIND FIELD · SIMULATED 260° / 12 KT</p><p class="notice">Route diagram is schematic and not for navigation.</p><footer class="foot">AEROBRIEF · FOR INFINITE FLIGHT SIMULATION ONLY · PAGE 2 / 2</footer></article>
    <script>window.addEventListener('load',()=>setTimeout(()=>window.print(),250));</script></body></html>`;
  if (printWindow) {
    printWindow.document.open();
    printWindow.document.write(printable);
    printWindow.document.close();
    return;
  }

  const overlay = document.createElement('div');
  overlay.id = 'printFallbackOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2000;background:#090d16;';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = 'Close printable OFP';
  closeButton.style.cssText = 'position:absolute;z-index:1;top:10px;right:16px;padding:8px 12px;border:0;border-radius:6px;background:#06b6d4;color:#04242b;font-weight:bold;cursor:pointer;';
  closeButton.addEventListener('click', () => overlay.remove());
  const frame = document.createElement('iframe');
  frame.title = 'Printable AeroBrief flight plan';
  frame.style.cssText = 'width:100%;height:100%;border:0;background:white;';
  overlay.append(closeButton, frame);
  document.body.append(overlay);
  frame.contentDocument.open();
  frame.contentDocument.write(printable);
  frame.contentDocument.close();
}

function showPerformance(kind) {
  if (!lastDispatch) return;
  const { ofp, aircraft } = lastDispatch;
  const isTakeoff = kind === 'takeoff';
  $('performanceTitle').textContent = isTakeoff ? 'TAKEOFF PERFORMANCE' : 'LANDING PERFORMANCE';
  let metrics;
  if (isTakeoff) {
    const loadFactor = Math.sqrt(Math.min(1, ofp.takeoffWeight / aircraft.mtow));
    const v1 = Math.round(Math.max(90, aircraft.tas * .49 * loadFactor));
    const vr = Math.round(Math.max(v1 + 3, aircraft.tas * .51 * loadFactor));
    const v2 = Math.round(Math.max(vr + 5, aircraft.tas * .54 * loadFactor));
    const flaps = ofp.takeoffWeight / aircraft.mtow > .85 ? 'FLAPS 1' : 'FLAPS 2';
    metrics = [
      ['TAKEOFF WEIGHT', `${weight(ofp.takeoffWeight)} ${unit()}`],
      ['FLAP SETTING', flaps],
      ['V1', `${v1} KT`], ['VR', `${vr} KT`], ['V2', `${v2} KT`],
      ['IF FUEL SLIDER', `${ofp.fuelPct}%`], ['IF PAYLOAD SLIDER', `${ofp.payloadPct}%`]
    ];
  } else {
    const margin = aircraft.mlw - ofp.landingWeight;
    const loadFactor = Math.sqrt(Math.max(.1, Math.min(1, ofp.landingWeight / aircraft.mlw)));
    const vref = Math.round(Math.max(80, aircraft.tas * .43 * loadFactor));
    const arrivalAtis = lastDispatch.liveData.airports.find(item => item.code === lastDispatch.arrival.code);
    metrics = [
      ['ESTIMATED LANDING WEIGHT', `${weight(ofp.landingWeight)} ${unit()}`],
      ['MLW MARGIN', `${weight(margin)} ${unit()} ${margin < 0 ? 'OVER' : 'BELOW'}`],
      ['VREF', `${vref} KT`],
      ['ARRIVAL ATIS', arrivalAtis?.atis || 'SIMULATED ATIS UNAVAILABLE']
    ];
  }
  $('performanceBody').innerHTML = `<div class="performance-grid">${metrics.map(([label, value]) => `<div class="performance-metric"><div class="brief-label">${escapeHTML(label)}</div><div class="performance-value">${escapeHTML(value)}</div></div>`).join('')}</div>
    <p class="brief-disclaimer">Indicative simulator planning speeds only. Verify against the selected aircraft and conditions in Infinite Flight.</p>`;
  $('performanceModal').classList.add('open');
  $('performanceClose').focus();
}

function closePerformance() {
  $('performanceModal').classList.remove('open');
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('visible');
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove('visible'), 4200);
}

function handleBriefingAction(action) {
  if (action === 'edit') editFlight();
  if (action === 'pdf') viewPdf();
  if (action === 'prefile') prefileFlight();
  if (action === 'takeoff') showPerformance('takeoff');
  if (action === 'landing') showPerformance('landing');
}

async function toggleLiveWeather() {
  if (!lastDispatch) return;
  lastDispatch.weather = await fetchWeather(lastDispatch);
  renderDispatch(lastDispatch);
}

async function pollTrackedPosition() {
  if (!trackingEnabled || !trackedFlight || trackingInFlight) return;
  const generation = trackingGeneration;
  const aircraftId = trackedFlight.aircraftId;
  trackingInFlight = true;
  try {
    const position = await fetchAircraftPosition(aircraftId);
    if (!trackingEnabled || generation !== trackingGeneration) return;
    trackedPosition = position;
    trackingError = '';
    updateTrackedAircraftMap(trackedPosition);
  } catch (error) {
    if (generation !== trackingGeneration) return;
    trackingError = error.message || 'Live aircraft position is unavailable.';
    console.warn('Infinite Flight aircraft position update failed.', error);
  } finally {
    if (generation === trackingGeneration) {
      trackingInFlight = false;
      updateTrackingDisplay();
    }
  }
}

function stopLiveTracking() {
  trackingGeneration++;
  if (trackingTimer !== null) window.clearInterval(trackingTimer);
  trackingTimer = null;
  trackingEnabled = false;
  trackingInFlight = false;
  trackedFlight = null;
  trackedPosition = null;
  trackingError = '';
  if (trackedAircraftLayer) trackedAircraftLayer.clearLayers();
  const button = $('trackLiveBtn');
  if (button) {
    button.disabled = !lastDispatch;
    button.textContent = '📡 Track Live Flight';
    button.setAttribute('aria-pressed', 'false');
  }
  updateTrackingDisplay();
}

async function toggleLiveTracking() {
  if (trackingEnabled) {
    stopLiveTracking();
    showToast('Live flight tracking stopped.');
    return;
  }
  if (!lastDispatch) return;
  const sessionId = lastDispatch.liveData?.session?.sessionId;
  if (!sessionId) {
    showToast('Live tracking requires an Infinite Flight API key and an available server session.');
    return;
  }

  trackingEnabled = true;
  const generation = ++trackingGeneration;
  trackingError = '';
  $('trackLiveBtn').setAttribute('aria-pressed', 'true');
  $('trackLiveBtn').textContent = '📡 Stop Live Flight';
  updateTrackingDisplay();
  try {
    const flight = await findFlightByCallsign(sessionId, lastDispatch.callsign);
    if (!trackingEnabled || generation !== trackingGeneration) return;
    trackedFlight = flight;
    updateTrackingDisplay();
    await pollTrackedPosition();
    if (trackingEnabled) trackingTimer = window.setInterval(pollTrackedPosition, 15000);
  } catch (error) {
    console.warn('Could not start Infinite Flight aircraft tracking.', error);
    stopLiveTracking();
    showToast(error.message || 'Could not find this callsign in the Infinite Flight session.');
  }
}

function resetDispatch() {
  stopLiveTracking();
  $('dispatchForm').reset();
  $('airline').value = 'ET';
  $('flightNumber').value = '700';
  $('callsign').value = 'ET700';
  $('dep').value = 'HAAB';
  $('arr').value = 'EGLL';
  $('alt').value = 'EGCC';
  $('aircraft').value = 'A320';
  $('payload').value = '80';
  $('extraFuel').value = '20';
  $('taxiTime').value = '15';
  $('unitSelect').value = 'kg';
  $('flightLevel').value = 'auto';
  $('prefNavlog').checked = true;
  $('prefEtops').checked = false;
  $('prefStepClimbs').checked = false;
  $('prefMetars').checked = true;
  $('ifServer').value = 'expert';
  updateCallsign();
  updateAircraftSpecs();
  updateAirportNames();
  updatePreview();
  $('formError').classList.remove('visible');
  $('downloadBtn').disabled = true;
  $('trackLiveBtn').disabled = true;
  $('trackLiveBtn').textContent = '📡 Track Live Flight';
  $('drawerStatus').textContent = 'AWAITING DISPATCH';
  $('output').innerHTML = '<div class="briefing-empty"><strong>Dispatch briefing not generated</strong><span>Generate an OFP to populate performance, fuel, navigation and weather data.</span></div>';
  lastDispatch = null;
  closePerformance();
  routeLayer.clearLayers();
  alternateLayer.clearLayers();
  waypointLayer.clearLayers();
  trackedAircraftLayer.clearLayers();
  map.setView([35, -20], 2);
  openDrawer(false);
}

function toggleTheme() {
  const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = nextTheme;
  $('themeIcon').textContent = nextTheme === 'dark' ? '☼' : '☾';
  $('themeToggle').setAttribute('aria-label', `Switch to ${nextTheme === 'dark' ? 'light' : 'dark'} theme`);
  setMapTiles();
  if (lastDispatch) renderMap(lastDispatch);
}

function updateZuluClock() {
  const now = new Date();
  $('zuluClock').textContent = `${now.toISOString().slice(11, 19)}Z`;
}

async function init() {
  if (!window.L) {
    $('map').textContent = 'Map service failed to load. Check your connection and reload.';
    throw new Error('Leaflet did not load.');
  }
  initMap();
  const aircraftResponse = await fetch('./data/aircraft.json');
  if (!aircraftResponse.ok) throw new Error('The bundled aircraft data could not be loaded.');
  aircraftData = await aircraftResponse.json();
  setAircraftOptions();
  $('airline').addEventListener('input', updateCallsign);
  $('flightNumber').addEventListener('input', updateCallsign);
  ['dep', 'arr', 'alt', 'route'].forEach(id => $(id).addEventListener('input', () => {
    updateAirportNames();
    updatePreview();
  }));
  ['payload', 'extraFuel', 'taxiTime', 'flightLevel', 'aircraft'].forEach(id => {
    $(id).addEventListener('input', () => {
      updateAircraftSpecs();
      updatePreview();
    });
    $(id).addEventListener('change', () => {
      updateAircraftSpecs();
      updatePreview();
    });
  });
  $('unitSelect').addEventListener('change', () => {
    usePounds = $('unitSelect').value === 'lb';
    updateAircraftSpecs();
    updatePreview();
    if (lastDispatch) renderDispatch(lastDispatch);
  });
  $('prefNavlog').addEventListener('change', () => { if (lastDispatch) renderDispatch(lastDispatch); });
  $('prefEtops').addEventListener('change', () => { if (lastDispatch) renderDispatch(lastDispatch); });
  $('prefStepClimbs').addEventListener('change', () => { if (lastDispatch) renderDispatch(lastDispatch); });
  $('prefMetars').addEventListener('change', toggleLiveWeather);
  $('performanceClose').addEventListener('click', closePerformance);
  $('performanceModal').addEventListener('click', event => {
    if (event.target === $('performanceModal')) closePerformance();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closePerformance();
  });
  $('dispatchForm').addEventListener('submit', generateDispatch);
  $('generateTopBtn').addEventListener('click', generateDispatch);
  $('downloadBtn').addEventListener('click', downloadFPL);
  $('trackLiveBtn').addEventListener('click', toggleLiveTracking);
  $('ofpSheetBtn').addEventListener('click', () => openDrawer(true));
  $('resetBtn').addEventListener('click', resetDispatch);
  $('drawerHead').addEventListener('click', () => openDrawer(!$('ofpDrawer').classList.contains('open')));
  $('drawerToggle').addEventListener('click', event => {
    event.stopPropagation();
    openDrawer(!$('ofpDrawer').classList.contains('open'));
  });
  $('drawerBackdrop').addEventListener('click', () => openDrawer(false));
  $('themeToggle').addEventListener('click', toggleTheme);
  document.querySelectorAll('.map-layer').forEach(button => button.addEventListener('click', () => {
    const enabled = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(enabled));
    applyMapLayers();
  }));
  updateZuluClock();
  window.setInterval(updateZuluClock, 1000);
  await loadAirportData();
  updateAirportNames();
  updateCallsign();
  updatePreview();
}

init().catch(error => {
  console.error('AeroBrief could not start.', error);
  $('formError').textContent = `AeroBrief could not start: ${error.message}`;
  $('formError').classList.add('visible');
});
