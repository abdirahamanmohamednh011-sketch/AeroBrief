import { generateOFP } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';

let aircraftData = {}, airportData = {}, lastFPL = "", lastFilename = "flightplan.fpl";

async function init() {
  aircraftData = await (await fetch('./data/aircraft.json')).json();
  const acSel = document.getElementById('aircraft');
  Object.entries(aircraftData).forEach(([k, v]) => acSel.innerHTML += `<option value="${k}">${k} - ${v.name}</option>`);

  // Fetch global airport database (~29,000 ICAO airports)
  const res = await fetch('https://githubusercontent.com');
  airportData = await res.json();
}

async function getMetar(icao) {
  try {
    const res = await fetch(`https://aviationweather.gov{icao}&format=raw`);
    const text = await res.text();
    return text.trim() || "METAR unavailable";
  } catch {
    return "METAR unavailable";
  }
}

document.getElementById('dispatchBtn').onclick = async () => {
  const acKey = document.getElementById('aircraft').value;
  const depCode = document.getElementById('dep').value.toUpperCase().trim();
  const arrCode = document.getElementById('arr').value.toUpperCase().trim();
  const payloadPct = Number(document.getElementById('payload').value);
  const dep = airportData[depCode], arr = airportData[arrCode];

  if (!dep || !arr) return alert("Invalid ICAO code or airport database still loading.");

  document.getElementById('output').innerHTML = "Generating dispatch briefing & fetching live weather...";

  const ofp = generateOFP(aircraftData[acKey], dep, arr, payloadPct);
  const [depMetar, arrMetar] = await Promise.all([getMetar(depCode), getMetar(arrCode)]);

  lastFPL = buildFPL(depCode, dep, arrCode, arr);
  lastFilename = `${depCode}-${arrCode}.fpl`;

  document.getElementById('output').innerHTML = `
    <h3>OFP: ${depCode} (${dep.name}) ➔ ${arrCode} (${arr.name})</h3>
    <p><b>Aircraft:</b> ${aircraftData[acKey].name} | <b>Distance:</b> ${ofp.dist} NM | <b>Est. Time:</b> ${ofp.hrs} hrs</p>
    <hr style="border-color:#334155">
    <p><b>Block Fuel:</b> ${ofp.block} kg ➔ <b>IF Fuel Slider: ${ofp.fuelPct}%</b></p>
    <p><b>Payload:</b> ${ofp.payload} kg ➔ <b>IF Payload Slider: ${payloadPct}%</b></p>
    <p><b>Takeoff Weight:</b> ${ofp.tow} kg ${ofp.overweight ? '<span style="color:#f87171">[OVERWEIGHT / EXCEEDS MAX FUEL]</span>' : '<span style="color:#4ade80">[WITHIN LIMITS]</span>'}</p>
    <hr style="border-color:#334155">
    <p><b>${depCode} METAR:</b> <code>${depMetar}</code></p>
    <p><b>${arrCode} METAR:</b> <code>${arrMetar}</code></p>
  `;
  document.getElementById('downloadBtn').style.display = 'inline-block';
};

document.getElementById('downloadBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lastFPL], { type: 'application/xml' }));
  a.download = lastFilename;
  a.click();
};

init();
