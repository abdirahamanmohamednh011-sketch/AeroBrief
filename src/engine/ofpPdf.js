import { interpolatePoint } from './calculator.js';

const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN = 34;
const INK = [26, 39, 51];
const MUTED = [94, 111, 124];
const CYAN = [0, 142, 165];
const AMBER = [194, 123, 19];
const PALE = [238, 244, 246];
const KG_PER_LB = 0.45359237;

function formatWeight(value, usePounds) {
  return Math.round(usePounds ? value / KG_PER_LB : value).toLocaleString('en-US');
}

function fitText(doc, text, maxWidth) {
  return doc.splitTextToSize(String(text || '—'), maxWidth);
}

function line(doc, x1, y1, x2, y2, color = [211, 220, 225], width = 0.6) {
  doc.setDrawColor(...color);
  doc.setLineWidth(width);
  doc.line(x1, y1, x2, y2);
}

function sectionTitle(doc, text, x, y, width) {
  doc.setFont('courier', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...CYAN);
  doc.text(text.toUpperCase(), x, y);
  line(doc, x, y + 5, x + width, y + 5, CYAN, 1);
}

function keyValue(doc, label, value, x, y, width, options = {}) {
  doc.setFont('courier', options.bold ? 'bold' : 'normal');
  doc.setFontSize(options.size || 8);
  doc.setTextColor(...(options.color || MUTED));
  doc.text(label, x, y);
  doc.setTextColor(...INK);
  doc.text(String(value), x + width, y, { align: 'right' });
}

function drawHeader(doc, dispatch, pageLabel) {
  doc.setFillColor(12, 24, 35);
  doc.rect(0, 0, PAGE_WIDTH, 83, 'F');
  doc.setFillColor(...CYAN);
  doc.rect(0, 83, PAGE_WIDTH, 3, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(105, 226, 239);
  doc.text('AEROBRIEF  /  INFINITE FLIGHT DISPATCH', MARGIN, 25);
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(19);
  doc.text('FLIGHT RELEASE', MARGIN, 49);
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  doc.text(`${dispatch.flightId}   ${dispatch.departure.code}  >  ${dispatch.arrival.code}${dispatch.alternate ? `  /  ALTN ${dispatch.alternate.code}` : ''}`, MARGIN, 67);
  doc.setFontSize(8);
  doc.text(`${dispatch.serverName}  |  ${dispatch.aircraft.code || dispatch.aircraft.name}  |  ${pageLabel}`, PAGE_WIDTH - MARGIN, 29, { align: 'right' });
  doc.text('FOR INFINITE FLIGHT SIMULATION ONLY', PAGE_WIDTH - MARGIN, 48, { align: 'right' });
}

function drawFuelAndWeights(doc, dispatch, usePounds) {
  const { ofp, aircraft } = dispatch;
  const y = 110, colGap = 24, colWidth = (PAGE_WIDTH - MARGIN * 2 - colGap) / 2;
  const leftX = MARGIN, rightX = MARGIN + colWidth + colGap;
  sectionTitle(doc, `Planned fuel / ${usePounds ? 'LB' : 'KG'}`, leftX, y, colWidth);
  sectionTitle(doc, `Weight summary / ${usePounds ? 'LB' : 'KG'}`, rightX, y, colWidth);
  const fuelRows = [
    ['TRIP', ofp.trip], ['CONT 5%', ofp.contingency], ['ALTN', ofp.alternateFuel],
    ['FINRES', ofp.finalReserve], ['TAXI', ofp.taxi], ['BLOCK FUEL', ofp.block]
  ];
  const weightRows = [
    ['OEW', aircraft.oew], ['PAYLOAD', ofp.payload], ['ZFW', ofp.zeroFuelWeight],
    ['TOW', ofp.takeoffWeight], ['LAW', ofp.landingWeight]
  ];
  fuelRows.forEach(([label, amount], index) => {
    const rowY = y + 20 + index * 16;
    if (label === 'BLOCK FUEL') doc.setTextColor(...CYAN);
    keyValue(doc, label, formatWeight(amount, usePounds), leftX, rowY, colWidth, { bold: label === 'BLOCK FUEL' });
    line(doc, leftX, rowY + 4, leftX + colWidth, rowY + 4, [229, 235, 238], 0.35);
  });
  weightRows.forEach(([label, amount], index) => {
    const rowY = y + 20 + index * 19;
    keyValue(doc, label, formatWeight(amount, usePounds), rightX, rowY, colWidth);
    line(doc, rightX, rowY + 4, rightX + colWidth, rowY + 4, [229, 235, 238], 0.35);
  });

  const sliderY = y + 126;
  doc.setFillColor(...PALE);
  doc.roundedRect(MARGIN, sliderY, PAGE_WIDTH - MARGIN * 2, 39, 4, 4, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  doc.text('INFINITE FLIGHT  /  WEIGHT & BALANCE TARGETS', MARGIN + 12, sliderY + 14);
  doc.setFontSize(12);
  doc.setTextColor(...CYAN);
  doc.text(`FUEL  ${ofp.fuelPct}%`, PAGE_WIDTH / 2 + 5, sliderY + 25);
  doc.setTextColor(...AMBER);
  doc.text(`PAYLOAD  ${ofp.payloadPct}%`, PAGE_WIDTH - MARGIN - 12, sliderY + 25, { align: 'right' });
}

function drawNavlog(doc, dispatch, usePounds) {
  const x = MARGIN, width = PAGE_WIDTH - MARGIN * 2;
  const titleY = 280, headerY = 294, tableBottom = 396;
  sectionTitle(doc, 'Waypoint navigation log', x, titleY, width);
  const columns = [
    { title: 'FIX', x: x + 5 }, { title: 'FL', x: x + 135 }, { title: 'LAT / LON', x: x + 195 },
    { title: 'LEG NM', x: x + 355 }, { title: 'ETE', x: x + 435 }, { title: `REM FUEL ${usePounds ? 'LB' : 'KG'}`, x: x + 500 }
  ];
  doc.setFillColor(...PALE);
  doc.rect(x, headerY - 9, width, 15, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...MUTED);
  columns.forEach(column => doc.text(column.title, column.x, headerY));
  const legs = dispatch.ofp.legs;
  const rowHeight = Math.min(13, (tableBottom - headerY - 7) / Math.max(legs.length, 1));
  doc.setFont('courier', 'normal');
  doc.setFontSize(Math.max(5.4, Math.min(7.5, rowHeight * 0.58)));
  legs.forEach((leg, index) => {
    const y = headerY + 13 + index * rowHeight;
    doc.setTextColor(...CYAN);
    doc.text(String(leg.waypoint.code), columns[0].x, y);
    doc.setTextColor(...INK);
    doc.text(`FL${dispatch.cruiseFL}`, columns[1].x, y);
    doc.text(`${leg.waypoint.lat.toFixed(2)} / ${leg.waypoint.lon.toFixed(2)}`, columns[2].x, y);
    doc.text(String(leg.distance), columns[3].x, y);
    doc.text(`${leg.eteMinutes} MIN`, columns[4].x, y);
    doc.text(formatWeight(leg.remainingFuel, usePounds), columns[5].x, y);
    line(doc, x, y + 3, x + width, y + 3, [229, 235, 238], 0.3);
  });
}

function drawAtisBlock(doc, title, item, x, y, width) {
  doc.setFillColor(248, 250, 251);
  doc.roundedRect(x, y, width, 88, 4, 4, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...AMBER);
  doc.text(title, x + 9, y + 14);
  doc.setFontSize(6.7);
  doc.setTextColor(...MUTED);
  const source = item?.source === 'live' ? 'INFINITE FLIGHT LIVE ATIS' : 'SIMULATED FLIGHT ONLY';
  doc.text(source, x + width - 9, y + 14, { align: 'right' });
  doc.setFont('courier', 'normal');
  doc.setTextColor(...INK);
  const text = item?.atis || 'SIMULATED ATIS NOT AVAILABLE';
  const maxTextWidth = width - 18;
  doc.setFontSize(7);
  const lines = fitText(doc, text, maxTextWidth);
  const fontSize = Math.max(4.2, Math.min(7, 52 / (Math.max(lines.length, 1) * 1.25)));
  doc.setFontSize(fontSize);
  doc.text(lines, x + 9, y + 29, { lineHeightFactor: 1.25 });
}

function drawNotamBlock(doc, dispatch, x, y, width, height) {
  const notams = dispatch.liveData?.notams || [];
  const status = dispatch.liveData?.notamsStatus;
  const content = status === 'unavailable'
    ? `SESSION NOTAMS UNAVAILABLE${dispatch.liveData?.notamsError ? `: ${dispatch.liveData.notamsError}` : ''}`
    : status === 'simulated'
      ? 'SESSION NOTAMS REQUIRE A LIVE INFINITE FLIGHT API SESSION.'
    : notams.length
      ? notams.map(notam => `${notam.airport} · ${notam.text}`).join('\n')
      : 'No active session NOTAMs affect the departure, arrival or alternate airports.';
  doc.setFillColor(248, 250, 251);
  doc.roundedRect(x, y, width, height, 4, 4, 'F');
  doc.setFont('courier', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...AMBER);
  doc.text('ACTIVE INFINITE FLIGHT SESSION NOTAMS', x + 9, y + 13);
  doc.setFont('courier', 'normal');
  doc.setTextColor(...INK);
  const lines = fitText(doc, content, width - 18);
  const availableHeight = height - 29;
  const fontSize = Math.max(3.2, Math.min(6.2, availableHeight / (Math.max(lines.length, 1) * 1.2)));
  doc.setFontSize(fontSize);
  doc.text(lines, x + 9, y + 25, { lineHeightFactor: 1.2 });
}

function drawFooter(doc, pageNumber, totalPages) {
  line(doc, MARGIN, PAGE_HEIGHT - 25, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 25, [203, 213, 220]);
  doc.setFont('courier', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...MUTED);
  doc.text('AEROBRIEF  ·  PLANNING ESTIMATES — VERIFY BEFORE FLIGHT', MARGIN, PAGE_HEIGHT - 13);
  doc.text(`${pageNumber} / ${totalPages}`, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 13, { align: 'right' });
}

function mapPointToPage(point, bounds, box) {
  const lonSpan = Math.max(bounds.east - bounds.west, 0.001);
  const north = Math.max(-85, Math.min(85, bounds.north));
  const south = Math.max(-85, Math.min(85, bounds.south));
  const mercator = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const top = mercator(north), bottom = mercator(south);
  const verticalSpan = Math.max(top - bottom, 0.001);
  const longitude = point.lon;
  return {
    x: box.x + ((longitude - bounds.west) / lonSpan) * box.width,
    y: box.y + ((top - mercator(point.lat)) / verticalSpan) * box.height
  };
}

function drawVectorWindChart(doc, dispatch, box) {
  const points = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  const allPoints = [...points, ...(dispatch.alternate ? [dispatch.alternate] : [])];
  const bounds = {
    west: Math.min(...allPoints.map(point => point.lon)) - 5,
    east: Math.max(...allPoints.map(point => point.lon)) + 5,
    south: Math.min(...allPoints.map(point => point.lat)) - 5,
    north: Math.max(...allPoints.map(point => point.lat)) + 5
  };
  doc.setFillColor(242, 247, 249);
  doc.rect(box.x, box.y, box.width, box.height, 'F');
  doc.setDrawColor(213, 224, 229);
  doc.setLineWidth(.3);
  for (let index = 1; index < 6; index++) {
    const gx = box.x + box.width * index / 6;
    const gy = box.y + box.height * index / 5;
    doc.line(gx, box.y, gx, box.y + box.height);
    doc.line(box.x, gy, box.x + box.width, gy);
  }
  const projectedRoute = [];
  points.slice(1).forEach((point, index) => {
    for (let sample = index ? 1 : 0; sample <= 24; sample++) {
      const intermediate = interpolatePoint(points[index], point, sample / 24);
      projectedRoute.push(mapPointToPage(intermediate, bounds, box));
    }
  });
  doc.setDrawColor(...CYAN);
  doc.setLineWidth(2);
  for (let index = 1; index < projectedRoute.length; index++) {
    doc.line(projectedRoute[index - 1].x, projectedRoute[index - 1].y, projectedRoute[index].x, projectedRoute[index].y);
  }
  points.forEach(point => {
    const pos = mapPointToPage(point, bounds, box);
    doc.setFillColor(...CYAN);
    doc.circle(pos.x, pos.y, 3.2, 'F');
    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...INK);
    doc.text(point.code, pos.x + 5, pos.y - 5);
  });
  if (dispatch.alternate) {
    const arrival = mapPointToPage(dispatch.arrival, bounds, box);
    const alternate = mapPointToPage(dispatch.alternate, bounds, box);
    doc.setDrawColor(...AMBER);
    doc.setLineDashPattern([4, 4], 0);
    doc.line(arrival.x, arrival.y, alternate.x, alternate.y);
    doc.setLineDashPattern([], 0);
    doc.setFont('courier', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...AMBER);
    doc.text(dispatch.alternate.code, alternate.x + 5, alternate.y - 5);
  }
  doc.setFont('courier', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...MUTED);
  doc.text('ILLUSTRATIVE WIND FIELD · SIMULATED 260° / 12 KT', box.x + 10, box.y + 16);
  for (let index = 0; index < 4; index++) {
    const x = box.x + box.width * (0.18 + index * 0.2);
    const y = box.y + box.height * (0.28 + (index % 2) * 0.4);
    doc.setDrawColor(...AMBER);
    doc.setLineWidth(1);
    doc.line(x, y, x + 12, y - 5);
    doc.line(x + 5, y - 2, x + 7, y + 3);
  }
}

function drawMapWindBarbs(doc, dispatch, leafletMap, mapElement, box) {
  if (!leafletMap || !mapElement) return;
  const points = [dispatch.departure, ...dispatch.routePoints, dispatch.arrival];
  const candidates = points.slice(1).map((point, index) => interpolatePoint(points[index], point, .5));
  const mapSize = leafletMap.getSize();
  candidates.forEach((point, index) => {
    const local = leafletMap.latLngToContainerPoint([point.lat, point.lon]);
    const x = box.x + local.x / mapSize.x * box.width;
    const y = box.y + local.y / mapSize.y * box.height;
    if (x < box.x + 14 || x > box.x + box.width - 14 || y < box.y + 28 || y > box.y + box.height - 14) return;
    const angle = -Math.PI / 5;
    const dx = Math.cos(angle) * 13, dy = Math.sin(angle) * 13;
    doc.setDrawColor(...AMBER);
    doc.setLineWidth(1.2);
    doc.line(x - dx / 2, y - dy / 2, x + dx / 2, y + dy / 2);
    doc.line(x + dx * .18, y + dy * .18, x + dx * .18 - 4, y + dy * .18 - 5);
    if (index % 2 === 0) doc.line(x - dx * .12, y - dy * .12, x - dx * .12 - 4, y - dy * .12 - 5);
  });
}

async function captureMap(mapElement) {
  if (!window.html2canvas || !mapElement) return null;
  try {
    return await window.html2canvas(mapElement, {
      backgroundColor: '#f2f7f9',
      useCORS: true,
      allowTaint: false,
      scale: 1.5,
      logging: false
    });
  } catch (error) {
    console.warn('Map screenshot unavailable; using the PDF route chart fallback.', error);
    return null;
  }
}

export async function downloadOFP(dispatch, mapElement, usePounds = false, leafletMap = null) {
  const JsPDF = window.jspdf?.jsPDF || window.jsPDF;
  if (!JsPDF) throw new Error('PDF library failed to load. Check your connection and try again.');
  const doc = new JsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true });
  const mapCanvas = await captureMap(mapElement);
  drawHeader(doc, dispatch, '01 · DISPATCH RELEASE');
  drawFuelAndWeights(doc, dispatch, usePounds);
  drawNavlog(doc, dispatch, usePounds);

  const atisStart = 407;
  const atisWidth = (PAGE_WIDTH - MARGIN * 2 - 12) / 2;
  const departureAtis = dispatch.liveData?.airports.find(item => item.code === dispatch.departure.code);
  const arrivalAtis = dispatch.liveData?.airports.find(item => item.code === dispatch.arrival.code);
  drawAtisBlock(doc, `DEPARTURE · ${dispatch.departure.code}`, departureAtis, MARGIN, atisStart, atisWidth);
  drawAtisBlock(doc, `ARRIVAL · ${dispatch.arrival.code}`, arrivalAtis, MARGIN + atisWidth + 12, atisStart, atisWidth);
  drawNotamBlock(doc, dispatch, MARGIN, 501, PAGE_WIDTH - MARGIN * 2, 61);
  drawFooter(doc, 1, 2);

  doc.addPage('a4', 'landscape');
  drawHeader(doc, dispatch, '02 · ROUTE & WIND CHART');
  const mapBox = { x: MARGIN, y: 105, width: PAGE_WIDTH - MARGIN * 2, height: 440 };
  if (mapCanvas) {
    try {
      doc.addImage(mapCanvas.toDataURL('image/jpeg', 0.88), 'JPEG', mapBox.x, mapBox.y, mapBox.width, mapBox.height, undefined, 'FAST');
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(mapBox.x + 8, mapBox.y + 8, 205, 20, 3, 3, 'F');
      doc.setFont('courier', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(...INK);
      doc.text('WIND CHART · SIMULATED 260° / 12 KT', mapBox.x + 15, mapBox.y + 21);
      drawMapWindBarbs(doc, dispatch, leafletMap, mapElement, mapBox);
    } catch (error) {
      console.warn('Could not embed Leaflet map image; drawing route chart instead.', error);
      drawVectorWindChart(doc, dispatch, mapBox);
    }
  } else {
    drawVectorWindChart(doc, dispatch, mapBox);
  }
  doc.setFont('courier', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  doc.text(`${dispatch.departure.code}  >  ${dispatch.arrival.code}${dispatch.alternate ? `  /  ALTN ${dispatch.alternate.code}` : ''}   ·   ${dispatch.ofp.distance.toLocaleString()} NM   ·   FL${dispatch.cruiseFL}`, MARGIN, 562);
  drawFooter(doc, 2, 2);
  doc.save(`${dispatch.flightId}-${dispatch.departure.code}-${dispatch.arrival.code}-OFP.pdf`);
}
