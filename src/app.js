import { generateOFP } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';

let aircraftData = {}, airportData = {}, lastFPL = "", lastFilename = "flightplan.fpl";

const map = L.map('map').setView([35, -20], 2);
L.tileLayer('https://{s}about:sanitized{z}/{x}/{y}{r}.png', {
  attribution: '&copy; OpenStreetMap &copy; CARTO'
}).addTo(map);
let routeLayer = L.layerGroup().addTo(map);

async function init() {
  aircraftData = await (await fetch('./data/aircraft.json')).json();
  const acSel = document.getElementById('aircraft');
  Object.entries(aircraftData).forEach(([k, v]) => acSel.innerHTML += `<option value="${k}">${k} — ${v.name}</option>`);

  const res = await fetch('https://githubusercontent.com');
  airportData = await res.json();
}

async function getMetar(icao) {
  try {
    const res = await fetch(`https://aviationweather.gov{icao}&format=raw`);
    const text = await res.text();
    return text.trim() || "NO METAR AVAILABLE";
  } catch {
    return "METAR FETCH UNAVAILABLE";
  }
}

document.getElementById('dispatchBtn').onclick = async () => {
  const acKey = document.getElementById('aircraft').value;
  const depCode = document.getElementById('dep').value.toUpperCase().trim();
  const arrCode = document.getElementById('arr').value.toUpperCase().trim();
  const payloadPct = Number(document.getElementById('payload').value);
  const dep = airportData[depCode], arr = airportData[arrCode];

  if (!dep || !arr) return alert("Invalid ICAO code or global airport database still loading.");

  document.getElementById('output').innerHTML = `<div class="text-center py-6 mono text-sky-400 animate-pulse">CALCULATING PERFORMANCE & FETCHING LIVE METARS...</div>`;

  const ofp = generateOFP(aircraftData[acKey], dep, arr, payloadPct);
  const [depMetar, arrMetar] = await Promise.all([getMetar(depCode), getMetar(arrCode)]);

  routeLayer.clearLayers();
  const depLatLng = [dep.lat, dep.lon], arrLatLng = [arr.lat, arr.lon];
  L.circleMarker(depLatLng, { radius: 6, color: '#38bdf8', fillOpacity: 1 }).bindPopup(`<b>DEP: ${depCode}</b>`).addTo(routeLayer);
  L.circleMarker(arrLatLng, { radius: 6, color: '#34d399', fillOpacity: 1 }).bindPopup(`<b>ARR: ${arrCode}</b>`).addTo(routeLayer);
  const line = L.polyline([depLatLng, arrLatLng], { color: '#38bdf8', weight: 3, dashArray: '8, 6' }).addTo(routeLayer);
  map.fitBounds(line.getBounds(), { padding: [40, 40] });

  lastFPL = buildFPL(depCode, dep, arrCode, arr);
  lastFilename = `${depCode}-${arrCode}.fpl`;

  document.getElementById('output').innerHTML = `
    <div class="flex flex-wrap items-center justify-between border-b border-slate-800 pb-4 mb-5 gap-2">
      <div>
        <span class="text-xs font-bold uppercase tracking-wider text-sky-400">OPERATIONAL FLIGHT PLAN</span>
        <h3 class="text-2xl font-bold text-white mono">${depCode} <span class="text-slate-500">➔</span> ${arrCode}</h3>
        <p class="text-xs text-slate-400">${dep.name} to ${arr.name}</p>
      </div>
      <div class="px-3 py-1.5 rounded-lg text-xs font-bold mono ${ofp.overweight ? 'bg-red-500/20 text-red-400 border border-red-500/40' : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'}">
        ${ofp.overweight ? '⚠ OVER MTOW / MAX FUEL' : '✓ PERFORMANCE NOMINAL'}
      </div>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
      <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-3.5">
        <div class="text-[11px] text-slate-400 font-semibold">DISTANCE</div>
        <div class="text-xl font-bold text-white mono mt-1">${ofp.dist} <span class="text-xs text-slate-500">NM</span></div>
      </div>
      <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-3.5">
        <div class="text-[11px] text-slate-400 font-semibold">EST. ENROUTE</div>
        <div class="text-xl font-bold text-white mono mt-1">${ofp.hrs} <span class="text-xs text-slate-500">HRS</span></div>
      </div>
      <div class="bg-sky-950/40 border border-sky-500/30 rounded-xl p-3.5">
        <div class="text-[11px] text-sky-300 font-semibold">IF FUEL SLIDER</div>
        <div class="text-xl font-bold text-sky-400 mono mt-1">${ofp.fuelPct}% <span class="text-xs text-sky-300/70">(${ofp.block}kg)</span></div>
      </div>
      <div class="bg-indigo-950/40 border border-indigo-500/30 rounded-xl p-3.5">
        <div class="text-[11px] text-indigo-300 font-semibold">IF PAYLOAD SLIDER</div>
        <div class="text-xl font-bold text-indigo-400 mono mt-1">${payloadPct}% <span class="text-xs text-indigo-300/70">(${ofp.payload}kg)</span></div>
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6 text-xs mono">
      <div class="bg-slate-950/70 border border-slate-800/80 rounded-xl p-4 space-y-1.5">
        <div class="text-slate-400 font-bold mb-2">FUEL BREAKDOWN (KG)</div>
        <div class="flex justify-between"><span>TRIP BURN:</span><span class="text-white">${ofp.trip} kg</span></div>
        <div class="flex justify-between"><span>CONTINGENCY (5%):</span><span class="text-white">${ofp.cont} kg</span></div>
        <div class="flex justify-between"><span>FINAL RESERVE:</span><span class="text-white">${ofp.resv} kg</span></div>
        <div class="flex justify-between border-t border-slate-800 pt-1.5 text-sky-400 font-bold"><span>BLOCK FUEL:</span><span>${ofp.block} kg</span></div>
      </div>
      <div class="bg-slate-950/70 border border-slate-800/80 rounded-xl p-4 space-y-1.5">
        <div class="text-slate-400 font-bold mb-2">WEIGHT SUMMARY (KG)</div>
        <div class="flex justify-between"><span>AIRCRAFT OEW:</span><span class="text-white">${aircraftData[acKey].oew} kg</span></div>
        <div class="flex justify-between"><span>PAYLOAD:</span><span class="text-white">${ofp.payload} kg</span></div>
        <div class="flex justify-between"><span>EST. TOW:</span><span class="text-white">${ofp.tow} kg</span></div>
        <div class="flex justify-between border-t border-slate-800 pt-1.5 text-slate-400"><span>MAX TOW:</span><span>${aircraftData[acKey].mtow} kg</span></div>
      </div>
    </div>
    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-4 space-y-2 text-xs mono">
      <div class="text-slate-400 font-bold">LIVE AVIATION WEATHER (METAR)</div>
      <div><span class="text-sky-400 font-bold">${depCode}:</span> <span class="text-slate-300">${depMetar}</span></div>
      <div><span class="text-emerald-400 font-bold">${arrCode}:</span> <span class="text-slate-300">${arrMetar}</span></div>
    </div>
  `;
  document.getElementById('downloadBtn').style.display = 'block';
};

document.getElementById('downloadBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lastFPL], { type: 'application/xml' }));
  a.download = lastFilename;
  a.click();
};

init();
