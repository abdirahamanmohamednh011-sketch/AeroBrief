const EARTH_RADIUS_NM = 3440.065;
const toRadians = degrees => degrees * Math.PI / 180;

export function calcDistNM(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_NM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function interpolatePoint(start, end, fraction) {
  const lat1 = toRadians(start.lat), lon1 = toRadians(start.lon);
  const lat2 = toRadians(end.lat), lon2 = toRadians(end.lon);
  const distance = 2 * Math.asin(Math.sqrt(
    Math.sin((lat2 - lat1) / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2
  ));
  if (!distance) return { lat: start.lat, lon: start.lon };
  const a = Math.sin((1 - fraction) * distance) / Math.sin(distance);
  const b = Math.sin(fraction * distance) / Math.sin(distance);
  const x = a * Math.cos(lat1) * Math.cos(lon1) + b * Math.cos(lat2) * Math.cos(lon2);
  const y = a * Math.cos(lat1) * Math.sin(lon1) + b * Math.cos(lat2) * Math.sin(lon2);
  const z = a * Math.sin(lat1) + b * Math.sin(lat2);
  return {
    lat: Math.atan2(z, Math.sqrt(x * x + y * y)) * 180 / Math.PI,
    lon: Math.atan2(y, x) * 180 / Math.PI
  };
}

export function generateOFP(aircraft, departure, arrival, payloadPct, options = {}) {
  const points = [departure, ...(options.routePoints || []), arrival];
  const legs = points.slice(1).map((point, index) => ({
    from: points[index],
    to: point,
    distance: calcDistNM(points[index].lat, points[index].lon, point.lat, point.lon)
  }));
  const distance = legs.reduce((total, leg) => total + leg.distance, 0);
  const hours = distance / aircraft.tas;
  const trip = Math.ceil(hours * aircraft.burn);
  const contingency = Math.ceil(trip * 0.05);
  const alternateDistance = options.alternate
    ? calcDistNM(arrival.lat, arrival.lon, options.alternate.lat, options.alternate.lon)
    : 0;
  const alternateFuel = Math.ceil(alternateDistance / aircraft.tas * aircraft.burn);
  const finalReserve = Math.ceil(aircraft.burn * 0.75);
  const taxiMinutes = Number(options.taxiMinutes);
  const taxi = Number.isFinite(taxiMinutes)
    ? Math.ceil(aircraft.burn * Math.max(0, taxiMinutes) / 60)
    : aircraft.taxi;
  const extra = Math.ceil(aircraft.burn * (Number(options.extraFuelMinutes) || 0) / 60);
  const block = trip + contingency + alternateFuel + finalReserve + taxi + extra;
  const payload = Math.round(aircraft.maxPayload * payloadPct / 100);
  const zeroFuelWeight = aircraft.oew + payload;
  const takeoffWeight = zeroFuelWeight + block - taxi;
  const landingWeight = takeoffWeight - trip;
  let remainingFuel = block - taxi;
  const navlog = legs.map((leg, index) => {
    const legFuel = Math.ceil(leg.distance / aircraft.tas * aircraft.burn);
    const legHours = leg.distance / aircraft.tas;
    remainingFuel -= legFuel;
    return {
      waypoint: leg.to,
      distance: Math.round(leg.distance),
      eteMinutes: Math.round(legHours * 60),
      remainingFuel: Math.max(0, remainingFuel),
      flightLevel: Number(options.cruiseFL) || null,
      legNumber: index + 1
    };
  });

  return {
    distance: Math.round(distance),
    hours,
    trip,
    contingency,
    alternateFuel,
    alternateDistance: Math.round(alternateDistance),
    finalReserve,
    taxi,
    extra,
    block,
    payload,
    zeroFuelWeight,
    takeoffWeight,
    landingWeight,
    fuelPct: Math.min(100, Math.round(block / aircraft.maxFuel * 100)),
    payloadPct,
    overweight: takeoffWeight > aircraft.mtow || landingWeight > aircraft.mlw || block > aircraft.maxFuel,
    legs: navlog
  };
}
