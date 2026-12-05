import { generateOFP, interpolatePoint } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';
import { getFlightLiveData } from './engine/ifApi.js';
import { downloadOFP } from './engine/ofpPdf.js';

const $ = id => document.getElementById(id);
const KG_PER_LB = 0.45359237;
const API_KEY_STORAGE = 'aerobrief.if.liveApiKey';
const localAirports = {};
let aircraftData = {};
let airportData = localAirports;
let usePounds = false;
let lastDispatch = null;
let map, tileLayer, routeLayer, alternateLayer, waypointLayer;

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
  return { code: code.toUpperCase(), name: airport.name || airport.city || code, lat, lon, isAirport: true };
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
    <p class="brief-disclaimer">Dispatch figures are representative planning estimates, not certified performance data. Verify aircraft limits, fuel and weather before flight.</p>`;
  $('output').querySelectorAll('[data-brief-action]').forEach(button => button.addEventListener('click', () => {
    handleBriefingAction(button.dataset.briefAction);
  }));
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
    const apiKey = $('ifApiKey').value.trim();
    saveApiKey(apiKey);
    const server = $('ifServer').value;
    const [weather, liveData] = await Promise.all([
      fetchWeather(shell),
      getFlightLiveData({ server, apiKey, departure: input.departure, arrival: input.arrival })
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

function saveApiKey(value) {
  try {
    if (value) localStorage.setItem(API_KEY_STORAGE, value);
    else localStorage.removeItem(API_KEY_STORAGE);
  } catch (error) {
    console.warn('Could not save the Infinite Flight API key in local storage.', error);
    showToast('API key could not be saved in this browser.');
  }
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
  const button = $('output').querySelector('[data-brief-action="pdf"]');
  if (button) button.disabled = true;
  try {
    await downloadOFP(lastDispatch, $('map'), usePounds, map);
    showToast('AeroBrief OFP PDF downloaded.');
  } catch (error) {
    console.error('Could not generate the AeroBrief PDF.', error);
    showToast(error.message || 'PDF generation failed.');
  } finally {
    if (button) button.disabled = false;
  }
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

function resetDispatch() {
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
  $('drawerStatus').textContent = 'AWAITING DISPATCH';
  $('output').innerHTML = '<div class="briefing-empty"><strong>Dispatch briefing not generated</strong><span>Generate an OFP to populate performance, fuel, navigation and weather data.</span></div>';
  lastDispatch = null;
  closePerformance();
  routeLayer.clearLayers();
  alternateLayer.clearLayers();
  waypointLayer.clearLayers();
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
  try {
    $('ifApiKey').value = localStorage.getItem(API_KEY_STORAGE) || '';
  } catch (error) {
    console.warn('Could not read the Infinite Flight API key from local storage.', error);
  }
  $('ifApiKey').addEventListener('change', () => saveApiKey($('ifApiKey').value.trim()));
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
