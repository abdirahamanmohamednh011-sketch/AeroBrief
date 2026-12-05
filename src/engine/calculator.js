export function calcDistNM(lat1, lon1, lat2, lon2) {
  const R = 3440.065, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function generateOFP(ac, dep, arr, payloadPct) {
  const dist = calcDistNM(dep.lat, dep.lon, arr.lat, arr.lon);
  const hrs = dist / ac.tas;
  const trip = Math.ceil(hrs * ac.burn);
  const cont = Math.ceil(trip * 0.05);
  const resv = Math.ceil(ac.burn * 0.75);
  const block = trip + cont + resv + ac.taxi;
  const payload = Math.round(ac.maxPayload * (payloadPct / 100));
  const tow = ac.oew + payload + block - ac.taxi;
  return {
    dist: Math.round(dist),
    hrs: hrs.toFixed(2),
    trip, cont, resv, block, payload, tow,
    fuelPct: Math.min(100, Math.round((block / ac.maxFuel) * 100)),
    overweight: tow > ac.mtow || block > ac.maxFuel
  };
}
