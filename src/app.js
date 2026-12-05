import { generateOFP } from './engine/calculator.js';
import { buildFPL } from './engine/fplExport.js';

let aircraftData = {}, airportData = {}, lastFPL = "", lastFilename = "flightplan.fpl";

async function init() {
  aircraftData = await (await fetch('./data/aircraft.json')).json();
  airportData = await (await fetch('./data/airports.json')).json();
  const acSel = document.getElementById('aircraft');
  Object.entries(aircraftData).forEach(([k, v]) => acSel.innerHTML += `<option value="${k}">${k} - ${v.name}</option>`);
}

document.getElementById('dispatchBtn').onclick = () => {
  const acKey = document.getElementById('aircraft').value;
  const depCode = document.getElementById('dep').value.toUpperCase().trim();
  const arrCode = document.getElementById('arr').value.toUpperCase().trim();
  const payloadPct = Number(document.getElementById('payload').value);
  const dep = airportData[depCode], arr = airportData[arrCode];
  if (!dep || !arr) return alert("Airport not in starter DB. Try: EGLL, KJFK, OMDB, KLAX, EHAM, RJTT");

  const ofp = generateOFP(aircraftData[acKey], dep, arr, payloadPct);
  lastFPL = buildFPL(depCode, dep, arrCode, arr);
  lastFilename = `${depCode}-${arrCode}.fpl`;

  document.getElementById('output').innerHTML = `
    <h3>OFP: ${depCode} ➔ ${arrCode} (${acKey})</h3>
    <p><b>Distance:</b> ${ofp.dist} NM | <b>Est. Time:</b> ${ofp.hrs} hrs</p>
    <p><b>Block Fuel:</b> ${ofp.block} kg (IF Fuel Slider: <b>${ofp.fuelPct}%</b>)</p>
    <p><b>Payload:</b> ${ofp.payload} kg (IF Payload Slider: <b>${payloadPct}%</b>)</p>
    <p><b>Takeoff Weight:</b> ${ofp.tow} kg ${ofp.overweight ? '<span style="color:#f87171">[OVERWEIGHT/MAX FUEL]</span>' : '<span style="color:#4ade80">[OK]</span>'}</p>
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
