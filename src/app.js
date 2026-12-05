import { generateOFP, interpolatePoint } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';

const $ = id => document.getElementById(id);
const KG_PER_LB = 0.45359237;
const localAirports = {};
let aircraftData = {};
let airportData = localAirports;
let usePounds = false;
let lastDispatch = null;
let map, routeLayer;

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
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    maxZoom: 19
  }).addTo(map);
  routeLayer = L.layerGroup().addTo(map);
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
  updateAirportStatus();

  try {
    const response = await fetch('https://raw.githubusercontent.com/mwgg/Airports/master/airports.json');
    if (!response.ok) throw new Error(`Airport data request failed (${response.status}).`);
    const globalAirports = await response.json();
    for (const [key, airport] of Object.entries(globalAirports)) {
      const code = airport.icao || (key.length === 4 ? key : '');
      const normalized = normalizeAirport(code, airport);
      if (normalized && code.length === 4) airportData[code] = normalized;
    }
    updateAirportSuggestions();
    updateAirportStatus();
  } catch (error) {
    console.warn('Global airport data unavailable; using bundled airports.', error);
    $('airportStatus').textContent = 'Global airport list unavailable — using bundled airport data.';
  }
}

function updateAirportSuggestions() {
  $('airportSuggestions').innerHTML = Object.values(airportData)
    .slice(0, 1000)
    .map(airport => `<option value="${escapeHTML(airport.code)}">${escapeHTML(airport.name)}</option>`)
    .join('');
}

function airportFromInput(id) {
  const code = $(id).value.trim().toUpperCase();
  $(id).value = code;
  return airportData[code] || null;
}

function updateAirportStatus() {
  const codes = ['dep', 'arr', 'alt'];
  const entries = codes.map(id => {
    const code = $(id).value.trim().toUpperCase();
    return [id, code, code ? airportData[code] : null];
  });
  const missing = entries.filter(([, code, airport]) => code && !airport);
  const resolved = entries.filter(([, , airport]) => airport);
  if (missing.length) {
    $('airportStatus').textContent = `Unknown ICAO: ${missing.map(([, code]) => code).join(', ')}`;
    $('airportStatus').className = '-mt-2 text-[10px] text-amber-300';
  } else if (resolved.length) {
    $('airportStatus').textContent = entries.map(([, code, airport]) => airport ? `${code}: ${airport.name}` : '').filter(Boolean).join(' · ');
    $('airportStatus').className = '-mt-2 truncate text-[10px] text-emerald-300/80';
  }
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
  if (errors.length) {
    $('formError').textContent = errors.join(' ');
    $('formError').classList.remove('hidden');
    return null;
  }
  $('formError').classList.add('hidden');
  return { departure, arrival, alternate, airline, flightNumber };
}

async function getWeather(icao, kind) {
  if (!icao) return 'NOT SPECIFIED';
  const endpoint = kind === 'taf' ? 'taf' : 'metar';
  try {
    const response = await fetch(`https://aviationweather.gov/api/data/${endpoint}?ids=${encodeURIComponent(icao)}&format=raw`);
    if (!response.ok) throw new Error(`Weather service returned ${response.status}.`);
    const text = (await response.text()).trim();
    return text || `NO ${kind.toUpperCase()} AVAILABLE`;
  } catch (error) {
    console.warn(`${kind.toUpperCase()} unavailable for ${icao}.`, error);
    return `${kind.toUpperCase()} UNAVAILABLE`;
  }
}

function showRoute(dispatch) {
  routeLayer.clearLayers();
  const allPoints = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  const latLngs = allPoints.map(point => [point.lat, point.lon]);
  L.polyline(latLngs, { color: '#38bdf8', weight: 3, opacity: .9, dashArray: '7 7' }).addTo(routeLayer);
  allPoints.forEach((point, index) => {
    const color = index === 0 ? '#38bdf8' : index === allPoints.length - 1 ? '#34d399' : '#a78bfa';
    L.circleMarker([point.lat, point.lon], { radius: index === 0 || index === allPoints.length - 1 ? 7 : 5, color, fillColor: color, fillOpacity: 1, weight: 2 })
      .bindPopup(`<strong>${escapeHTML(point.code)}</strong><br>${escapeHTML(point.name)}`)
      .addTo(routeLayer);
  });
  if (dispatch.alternate) {
    L.circleMarker([dispatch.alternate.lat, dispatch.alternate.lon], { radius: 6, color: '#fbbf24', fillColor: '#fbbf24', fillOpacity: 1 })
      .bindPopup(`<strong>ALTN ${escapeHTML(dispatch.alternate.code)}</strong><br>${escapeHTML(dispatch.alternate.name)}`)
      .addTo(routeLayer);
    L.polyline([[dispatch.arrival.lat, dispatch.arrival.lon], [dispatch.alternate.lat, dispatch.alternate.lon]], { color: '#fbbf24', weight: 2, opacity: .7, dashArray: '3 6' }).addTo(routeLayer);
  }
  const bounds = L.latLngBounds(latLngs);
  if (dispatch.alternate) bounds.extend([dispatch.alternate.lat, dispatch.alternate.lon]);
  map.fitBounds(bounds, { padding: [35, 35], maxZoom: 6 });
  $('mapCaption').textContent = `${dispatch.departure.code} → ${dispatch.arrival.code}${dispatch.alternate ? ` · ALTN ${dispatch.alternate.code}` : ''} · ${dispatch.ofp.distance.toLocaleString()} NM`;
  window.setTimeout(() => map.invalidateSize(), 50);
}

function renderDispatch(dispatch) {
  const { ofp, aircraft, flightId, cruiseFL } = dispatch;
  const overLimit = ofp.overweight;
  const statusClass = overLimit ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
  const statusText = overLimit ? 'CHECK WEIGHT / FUEL LIMITS' : 'WITHIN AIRFRAME LIMITS';
  const airportLabel = point => `${escapeHTML(point.code)} · ${escapeHTML(point.name)}`;
  const summaryMetric = (label, value, suffix = '') => `<div class="rounded-xl border border-slate-800 bg-slate-950/70 p-3"><p class="text-[9px] font-bold tracking-[.12em] text-slate-500">${label}</p><p class="mt-1 text-sm font-bold text-white mono">${value}<span class="ml-1 text-[9px] font-medium text-slate-500">${suffix}</span></p></div>`;
  const tableRow = (label, value, highlight = false) => `<div class="flex justify-between gap-3 py-1.5 ${highlight ? 'border-t border-slate-800 pt-2 font-bold text-sky-300' : 'text-slate-300'}"><span>${label}</span><span class="text-right text-white">${value}</span></div>`;

  $('output').innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
      <div><p class="text-[10px] font-bold tracking-[.18em] text-sky-400">OPERATIONAL FLIGHT PLAN · AEROBRIEF</p>
        <h2 class="mt-1 text-2xl font-extrabold tracking-tight text-white mono">${escapeHTML(flightId)}</h2>
        <p class="mt-0.5 text-[10px] uppercase tracking-[.12em] text-slate-500">CALLSIGN ${escapeHTML(dispatch.callsign || flightId)}</p>
        <p class="mt-1 text-xs text-slate-400">${escapeHTML(aircraft.name)} <span class="text-slate-600">/</span> ${escapeHTML(dispatch.departure.code)} → ${escapeHTML(dispatch.arrival.code)}${dispatch.alternate ? ` <span class="text-slate-600">/</span> ALTN ${escapeHTML(dispatch.alternate.code)}` : ''}</p>
      </div><span class="rounded-lg border px-3 py-2 text-[10px] font-bold tracking-wide ${statusClass}">${statusText}</span>
    </div>
    <div class="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
      ${summaryMetric('AIR DISTANCE', ofp.distance.toLocaleString(), 'NM')}
      ${summaryMetric('BLOCK TIME', formatTime(ofp.hours + 0.25), 'HH:MM')}
      ${summaryMetric('CRUISE', `FL${cruiseFL}`, 'AUTO / MANUAL')}
      ${summaryMetric('AIRFRAME', aircraft.cruiseMach.toFixed(2), 'MACH')}
    </div>
    <div class="mt-4 rounded-xl border border-sky-500/25 bg-gradient-to-r from-sky-950/60 to-indigo-950/40 p-4">
      <div class="flex flex-wrap items-center justify-between gap-2"><div><p class="text-[10px] font-bold tracking-[.14em] text-sky-300">INFINITE FLIGHT QUICK-SET</p><p class="mt-1 text-[10px] text-slate-400">Set these sliders in Weight &amp; Balance before loading the flight.</p></div><span class="rounded-md border border-sky-400/20 bg-slate-950/50 px-2 py-1 text-[9px] mono text-sky-200">IF SIM SETUP</span></div>
      <div class="mt-3 grid grid-cols-2 gap-3">
        <div class="rounded-lg bg-slate-950/60 p-3"><p class="text-[9px] text-slate-400">FUEL SLIDER</p><p class="mt-1 text-2xl font-bold text-sky-300 mono">${ofp.fuelPct}<span class="text-sm">%</span></p><p class="text-[10px] text-slate-500 mono">${weight(ofp.block)} ${unit()} BLOCK</p></div>
        <div class="rounded-lg bg-slate-950/60 p-3"><p class="text-[9px] text-slate-400">PAYLOAD SLIDER</p><p class="mt-1 text-2xl font-bold text-indigo-300 mono">${ofp.payloadPct}<span class="text-sm">%</span></p><p class="text-[10px] text-slate-500 mono">${weight(ofp.payload)} ${unit()} PAYLOAD</p></div>
      </div>
    </div>
    <div class="mt-5 grid gap-4 lg:grid-cols-2">
      <div class="rounded-xl border border-slate-800 bg-slate-950/65 p-4">
        <div class="mb-2 flex items-center justify-between"><h3 class="text-[10px] font-bold tracking-[.14em] text-slate-400">FUEL PLAN</h3><span class="text-[9px] mono text-slate-500">${unit()}</span></div>
        ${tableRow('TRIP', weight(ofp.trip))}${tableRow('CONT 5%', weight(ofp.contingency))}${tableRow('ALTN', weight(ofp.alternateFuel))}${tableRow('FINRES 45 MIN', weight(ofp.finalReserve))}${tableRow('TAXI', weight(ofp.taxi))}${tableRow('EXTRA', weight(ofp.extra))}${tableRow('BLOCK FUEL', weight(ofp.block), true)}
      </div>
      <div class="rounded-xl border border-slate-800 bg-slate-950/65 p-4">
        <div class="mb-2 flex items-center justify-between"><h3 class="text-[10px] font-bold tracking-[.14em] text-slate-400">WEIGHT SUMMARY</h3><span class="text-[9px] mono text-slate-500">${unit()}</span></div>
        ${tableRow('OEW', weight(aircraft.oew))}${tableRow('PAYLOAD', weight(ofp.payload))}${tableRow('ZFW', weight(ofp.zeroFuelWeight))}${tableRow('TOW', weight(ofp.takeoffWeight))}${tableRow('LAW', weight(ofp.landingWeight))}${tableRow('MTOW / MLW', `${weight(aircraft.mtow)} / ${weight(aircraft.mlw)}`)}
      </div>
    </div>
    <div class="mt-5">
      <div class="mb-2 flex items-center justify-between"><h3 class="text-[10px] font-bold tracking-[.14em] text-slate-400">NAVIGATION LOG</h3><span class="text-[9px] mono text-slate-500">${dispatch.routePoints.length} ROUTE FIXES · FL${cruiseFL}</span></div>
      <div class="scrollbar overflow-x-auto rounded-xl border border-slate-800">
        <table class="w-full min-w-[700px] text-left text-[10px] mono">
          <thead class="bg-slate-950 text-[9px] text-slate-500"><tr><th class="px-3 py-2.5">WAYPOINT</th><th class="px-3 py-2.5">ALT</th><th class="px-3 py-2.5">LAT / LON</th><th class="px-3 py-2.5">LEG NM</th><th class="px-3 py-2.5">ETE</th><th class="px-3 py-2.5">REM FUEL</th></tr></thead>
          <tbody>${ofp.legs.map(leg => `<tr class="border-t border-slate-800/80 text-slate-300"><td class="px-3 py-2.5 font-bold text-sky-300">${escapeHTML(leg.waypoint.code)}</td><td class="px-3 py-2.5">FL${cruiseFL}</td><td class="px-3 py-2.5">${leg.waypoint.lat.toFixed(3)} / ${leg.waypoint.lon.toFixed(3)}</td><td class="px-3 py-2.5">${leg.distance}</td><td class="px-3 py-2.5">${leg.eteMinutes} MIN</td><td class="px-3 py-2.5">${weight(leg.remainingFuel)} ${unit()}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </div>
    <div class="mt-5 rounded-xl border border-slate-800 bg-slate-950/65 p-4">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 class="text-[10px] font-bold tracking-[.14em] text-slate-400">LIVE AVIATION WEATHER</h3><span class="text-[9px] text-slate-500">AVIATIONWEATHER.GOV</span></div>
      <div class="grid gap-3 xl:grid-cols-3">${dispatch.weather.map(item => `<div class="min-w-0"><p class="mb-1 text-[10px] font-bold text-sky-300 mono">${escapeHTML(item.code)} · ${escapeHTML(item.label)}</p><p class="text-[10px] leading-relaxed text-slate-300 mono break-words">${escapeHTML(item.metar)}</p><p class="mt-1 text-[10px] leading-relaxed text-slate-500 mono break-words">${escapeHTML(item.taf)}</p></div>`).join('')}</div>
    </div>
    <p class="mt-4 text-[9px] leading-relaxed text-slate-600">Planning estimates are not certified dispatch data. Confirm aircraft limits, weather, route and fuel in Infinite Flight before departure.</p>`;
}

async function dispatchFlight(event) {
  event.preventDefault();
  const input = validateForm();
  if (!input) return;
  const aircraft = aircraftData[$('aircraft').value];
  const routePoints = resolveRoutePoints($('route').value, input.departure, input.arrival);
  const cruiseFL = chooseFlightLevel(input.departure, input.arrival);
  const ofp = generateOFP(aircraft, input.departure, input.arrival, Number($('payload').value), {
    routePoints,
    alternate: input.alternate,
    extraFuelMinutes: Number($('extraFuel').value),
    cruiseFL
  });
  const flightId = `${input.airline}${input.flightNumber}`;
  const airports = [
    { code: input.departure.code, label: 'DEPARTURE' },
    { code: input.arrival.code, label: 'ARRIVAL' },
    ...(input.alternate ? [{ code: input.alternate.code, label: 'ALTERNATE' }] : [])
  ];
  $('dispatchBtn').disabled = true;
  $('dispatchBtn').textContent = 'BUILDING BRIEFING…';
  $('output').innerHTML = '<div class="py-12 text-center text-sm text-sky-300 mono">CALCULATING ROUTE · FETCHING METAR / TAF…</div>';
  try {
    const weather = await Promise.all(airports.map(async airport => {
      const [metar, taf] = await Promise.all([getWeather(airport.code, 'metar'), getWeather(airport.code, 'taf')]);
      return { ...airport, metar, taf };
    }));
    lastDispatch = {
      ...input, callsign: $('callsign').value.trim().toUpperCase(), aircraft, routePoints, cruiseFL, ofp, flightId, weather,
      fpl: buildFPL(input.departure, routePoints, input.arrival, input.alternate)
    };
    showRoute(lastDispatch);
    renderDispatch(lastDispatch);
    $('downloadBtn').classList.remove('hidden');
  } finally {
    $('dispatchBtn').disabled = false;
    $('dispatchBtn').innerHTML = 'GENERATE OFP <span aria-hidden="true">→</span>';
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
  URL.revokeObjectURL(url);
}

function updateUnitToggle() {
  usePounds = !usePounds;
  $('unitToggle').setAttribute('aria-checked', String(usePounds));
  $('unitKnob').classList.toggle('translate-x-4', usePounds);
  $('kgLabel').className = usePounds ? 'text-slate-500' : 'font-bold text-sky-300';
  $('lbLabel').className = usePounds ? 'font-bold text-sky-300' : 'text-slate-500';
  updateAircraftSpecs();
  if (lastDispatch) renderDispatch(lastDispatch);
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
  $('aircraft').addEventListener('change', updateAircraftSpecs);
  ['dep', 'arr', 'alt'].forEach(id => $(id).addEventListener('input', updateAirportStatus));
  $('payload').addEventListener('input', () => { $('payloadLabel').textContent = `${$('payload').value}%`; });
  $('extraFuel').addEventListener('input', () => { $('extraFuelLabel').textContent = `${$('extraFuel').value} MIN`; });
  $('dispatchForm').addEventListener('submit', dispatchFlight);
  $('downloadBtn').addEventListener('click', downloadFPL);
  $('unitToggle').addEventListener('click', updateUnitToggle);
  await loadAirportData();
  updateAirportStatus();
}

init().catch(error => {
  console.error('AeroBrief could not start.', error);
  $('formError').textContent = `AeroBrief could not start: ${error.message}`;
  $('formError').classList.remove('hidden');
});
