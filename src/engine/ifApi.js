const API_ROOT = 'https://api.infiniteflight.com/public/v3';
const SERVER_NAMES = {
  expert: 'Expert Server',
  training: 'Training Server',
  casual: 'Casual Server'
};

function apiUrl(path, apiKey) {
  const url = new URL(`${API_ROOT}${path}`);
  url.searchParams.set('apikey', apiKey);
  return url;
}

async function request(path, apiKey) {
  const response = await fetch(apiUrl(path, apiKey));
  if (!response.ok) throw new Error(`Infinite Flight API returned ${response.status}.`);
  const payload = await response.json();
  if (payload?.errorCode && payload.errorCode !== 0 && payload.errorCode !== '0') {
    throw new Error(payload.errorMessage || `Infinite Flight API error ${payload.errorCode}.`);
  }
  return payload?.result ?? payload;
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.sessions)) return value.sessions;
  return [];
}

function sessionName(session) {
  return String(session.name || session.sessionName || session.serverName || session.server || '');
}

export async function fetchSessions(apiKey) {
  const result = await request('/sessions', apiKey);
  return asList(result);
}

export async function resolveSession(server, apiKey) {
  const sessions = await fetchSessions(apiKey);
  const match = sessions.find(item => sessionName(item).toLowerCase().includes(server.toLowerCase()));
  const sessionId = match?.sessionId || match?.id;
  if (!sessionId) throw new Error(`${server} is not available in the active session list.`);
  return { ...match, sessionId, name: sessionName(match) || server };
}

export async function fetchAirportInfo(airportIcao, apiKey) {
  return request(`/airport/${encodeURIComponent(airportIcao)}`, apiKey);
}

export async function fetchAirportAtis(sessionId, airportIcao, apiKey) {
  return request(`/sessions/${encodeURIComponent(sessionId)}/airport/${encodeURIComponent(airportIcao)}/atis`, apiKey);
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

function readAtis(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const text = value.atis || value.text || value.message || value.information || value.raw;
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return '';
}

export async function getFlightLiveData({ server, apiKey, departure, arrival }) {
  const airports = [departure, arrival];
  if (!apiKey) {
    return {
      mode: 'simulated',
      server: SERVER_NAMES[server] || server,
      session: null,
      airports: airports.map(airport => ({
        code: airport.code,
        info: null,
        atis: simulatedAtis(airport),
        source: 'simulated'
      }))
    };
  }

  const [sessionResult, ...infoResults] = await Promise.all([
    resolveSession(SERVER_NAMES[server] || server, apiKey).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason })
    ),
    ...airports.map(airport => fetchAirportInfo(airport.code, apiKey).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason })
    ))
  ]);
  const airportInfo = infoResults.map((result, index) => {
    if (result.status === 'rejected') {
      console.warn(`Infinite Flight airport data unavailable for ${airports[index].code}.`, result.reason);
      return null;
    }
    return result.value;
  });

  if (sessionResult.status === 'rejected') {
    console.warn('Infinite Flight session lookup failed; using simulated ATIS.', sessionResult.reason);
    return {
      mode: 'simulated',
      server: SERVER_NAMES[server] || server,
      session: null,
      airports: airports.map((airport, index) => ({
        code: airport.code,
        info: airportInfo[index],
        atis: simulatedAtis(airport),
        source: 'simulated'
      }))
    };
  }

  const session = sessionResult.value;
  const results = await Promise.all(airports.map(async (airport, index) => {
    try {
      const atisResult = await fetchAirportAtis(session.sessionId, airport.code, apiKey);
      const liveAtis = readAtis(atisResult);
      return {
        code: airport.code,
        info: airportInfo[index],
        atis: liveAtis || simulatedAtis(airport),
        source: liveAtis ? 'live' : 'simulated'
      };
    } catch (error) {
      console.warn(`Infinite Flight ATIS unavailable for ${airport.code}.`, error);
      return {
        code: airport.code,
        info: airportInfo[index],
        atis: simulatedAtis(airport),
        source: 'simulated'
      };
    }
  }));
  return {
    mode: results.every(result => result.source === 'live') ? 'live' : 'mixed',
    server: session.name,
    session,
    airports: results
  };
}
