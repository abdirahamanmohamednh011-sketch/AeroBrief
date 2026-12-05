import { IF_API_KEY } from '../config.js';

const API_ROOT = 'https://api.infiniteflight.com/public/v3';
const SERVER_NAMES = {
  expert: 'Expert Server',
  training: 'Training Server',
  casual: 'Casual Server'
};

function apiUrl(path) {
  const url = new URL(`${API_ROOT}${path}`);
  url.searchParams.set('apikey', IF_API_KEY);
  return url;
}

async function request(path) {
  const response = await fetch(apiUrl(path));
  if (!response.ok) throw new Error(`Infinite Flight API returned ${response.status}.`);
  const payload = await response.json();
  if (payload?.errorCode && payload.errorCode !== 0 && payload.errorCode !== '0') {
    throw new Error(payload.errorMessage || `Infinite Flight API error ${payload.errorCode}.`);
  }
  return payload?.result ?? payload;
}

function asList(value, collectionName) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.[collectionName])) return value[collectionName];
  if (Array.isArray(value?.data)) return value.data;
  return [];
}

function sessionName(session) {
  return String(session.name || session.sessionName || session.serverName || session.server || session.sessionType || session.type || '');
}

export async function fetchSessions() {
  return asList(await request('/sessions'), 'sessions');
}

export async function resolveSession(server) {
  const sessions = await fetchSessions();
  const serverNameFragment = server.toLowerCase().split(/\s+/)[0];
  const match = sessions.find(item => sessionName(item).toLowerCase().includes(serverNameFragment));
  const sessionId = match?.sessionId || match?.id;
  if (!sessionId) throw new Error(`${server} is not available in the active session list.`);
  return { ...match, sessionId, name: sessionName(match) || server };
}

export async function fetchAirportAtis(sessionId, airportIcao) {
  return request(`/sessions/${encodeURIComponent(sessionId)}/airport/${encodeURIComponent(airportIcao)}/atis`);
}

export async function fetchSessionNotams(sessionId) {
  return asList(await request(`/sessions/${encodeURIComponent(sessionId)}/notams`), 'notams');
}

function airportCode(notam) {
  return String(notam.airportIcao || notam.airportICAO || notam.airportICAOCode || notam.airport || notam.icao || '').toUpperCase();
}

function timestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isActiveNotam(notam, now = Date.now()) {
  const active = notam.isActive ?? notam.active;
  if ([false, 0, 'false', '0', 'no'].includes(typeof active === 'string' ? active.toLowerCase() : active)) return false;
  const cancelled = notam.isCancelled === true || String(notam.isCancelled).toLowerCase() === 'true';
  const expired = notam.isExpired === true || String(notam.isExpired).toLowerCase() === 'true';
  if (cancelled || expired || ['cancelled', 'canceled', 'expired', 'inactive'].includes(String(notam.status || '').toLowerCase())) return false;

  const start = timestamp(notam.startTime || notam.effectiveStart || notam.startDate || notam.startDateTime || notam.validFrom);
  const end = timestamp(notam.endTime || notam.effectiveEnd || notam.endDate || notam.endDateTime || notam.validTo || notam.validUntil || notam.expiresAt || notam.expirationTime || notam.expirationDate);
  return (start === null || start <= now) && (end === null || end >= now);
}

function notamText(notam) {
  const text = notam.notamText || notam.notamMessage || notam.rawText || notam.text || notam.message || notam.body || notam.description || notam.notam;
  return typeof text === 'string' ? text.trim() : '';
}

function readAtis(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const text = value.atis || value.text || value.message || value.information || value.raw;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return '';
}

function stableNumber(text, max) {
  let total = 0;
  for (const character of text) total += character.charCodeAt(0);
  return total % max;
}

export function simulatedAtis(airport) {
  const code = airport.code || 'XXXX';
  const letter = String.fromCharCode(65 + stableNumber(code, 26));
  const wind = String((stableNumber(code, 36) * 10) % 360).padStart(3, '0');
  const speed = 4 + stableNumber(code, 13);
  return `SIMULATED ATIS ${code} INFORMATION ${letter}. WIND ${wind}° AT ${speed} KT. VISIBILITY 10 KM. SIMULATED FLIGHT DATA ONLY.`;
}

function notamForBriefing(notam) {
  return {
    airport: airportCode(notam),
    text: notamText(notam),
    startTime: notam.startTime || notam.effectiveStart || notam.startDate || notam.startDateTime || notam.validFrom || null,
    endTime: notam.endTime || notam.effectiveEnd || notam.endDate || notam.endDateTime || notam.validTo || notam.validUntil || notam.expiresAt || notam.expirationTime || notam.expirationDate || null
  };
}

export async function getFlightLiveData({ server, departure, arrival, alternate }) {
  const airports = [departure, arrival];
  const notamAirports = [departure, arrival, ...(alternate ? [alternate] : [])];
  if (!IF_API_KEY) {
    return {
      mode: 'simulated',
      server: SERVER_NAMES[server] || server,
      session: null,
      airports: airports.map(airport => ({
        code: airport.code,
        atis: simulatedAtis(airport),
        source: 'simulated'
      })),
      notams: [],
      notamsStatus: 'simulated'
    };
  }

  let session;
  try {
    session = await resolveSession(SERVER_NAMES[server] || server);
  } catch (error) {
    console.warn('Infinite Flight session lookup failed; using simulated ATIS.', error);
    return {
      mode: 'simulated',
      server: SERVER_NAMES[server] || server,
      session: null,
      airports: airports.map(airport => ({
        code: airport.code,
        atis: simulatedAtis(airport),
        source: 'simulated'
      })),
      notams: [],
      notamsStatus: 'unavailable',
      notamsError: error.message
    };
  }

  const [atisResults, notamResult] = await Promise.all([
    Promise.all(airports.map(async airport => {
      try {
        const liveAtis = readAtis(await fetchAirportAtis(session.sessionId, airport.code));
        return {
          code: airport.code,
          atis: liveAtis || simulatedAtis(airport),
          source: liveAtis ? 'live' : 'simulated'
        };
      } catch (error) {
        console.warn(`Infinite Flight ATIS unavailable for ${airport.code}.`, error);
        return { code: airport.code, atis: simulatedAtis(airport), source: 'simulated' };
      }
    })),
    fetchSessionNotams(session.sessionId).then(
      notams => ({ status: 'fulfilled', notams }),
      error => ({ status: 'rejected', error })
    )
  ]);

  const requestedCodes = new Set(notamAirports.map(airport => airport.code.toUpperCase()));
  let notams = [];
  let notamsStatus = 'live';
  let notamsError = null;
  if (notamResult.status === 'fulfilled') {
    notams = notamResult.notams
      .filter(notam => requestedCodes.has(airportCode(notam)) && isActiveNotam(notam))
      .map(notamForBriefing)
      .filter(notam => notam.text);
  } else {
    console.warn('Infinite Flight session NOTAMs unavailable.', notamResult.error);
    notamsStatus = 'unavailable';
    notamsError = notamResult.error.message;
  }

  return {
    mode: atisResults.every(item => item.source === 'live') ? 'live' : 'mixed',
    server: session.name,
    session,
    airports: atisResults,
    notams,
    notamsStatus,
    notamsError
  };
}

export async function findFlightByCallsign(sessionId, callsign) {
  const flights = asList(await request(`/sessions/${encodeURIComponent(sessionId)}/flights`), 'flights');
  const target = String(callsign).replace(/\s+/g, '').toUpperCase();
  const flight = flights.find(item => {
    const flightCallsign = item.callsign || item.callSign || item.flightPlan?.callsign || item.flightPlan?.callSign;
    return String(flightCallsign || '').replace(/\s+/g, '').toUpperCase() === target;
  });
  if (!flight) throw new Error(`Callsign ${callsign} was not found in the selected Infinite Flight session.`);
  if (!flight.flightId || !flight.aircraftId) {
    throw new Error(`The Infinite Flight flight matching ${callsign} did not include a flightId and aircraftId.`);
  }
  return flight;
}

export async function fetchAircraftPosition(aircraftId) {
  const value = await request(`/live/aircraft/${encodeURIComponent(aircraftId)}/position`);
  const position = value.position || value;
  const latitude = Number(position.latitude ?? position.lat);
  const longitude = Number(position.longitude ?? position.lon ?? position.lng);
  const altitude = Number(position.altitude);
  const heading = Number(position.heading);
  const groundSpeed = Number(position.groundSpeed ?? position.groundspeed ?? position.speed);
  if (![latitude, longitude, altitude, heading, groundSpeed].every(Number.isFinite)) {
    throw new Error('Infinite Flight returned an incomplete aircraft position.');
  }
  return { latitude, longitude, altitude, heading, groundSpeed };
}
