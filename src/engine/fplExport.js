function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, character => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
  })[character]);
}

function waypointXml(point, type) {
  return `    <waypoint>
      <identifier>${escapeXml(point.code)}</identifier>
      <type>${type}</type>
      <lat>${Number(point.lat).toFixed(6)}</lat>
      <lon>${Number(point.lon).toFixed(6)}</lon>
    </waypoint>`;
}

export function buildFPL(departure, routePoints, arrival, alternate) {
  const route = [departure, ...routePoints, arrival];
  const waypoints = [
    waypointXml(departure, 'AIRPORT'),
    ...routePoints.map(point => waypointXml(point, point.isAirport ? 'AIRPORT' : 'USER WAYPOINT')),
    waypointXml(arrival, 'AIRPORT'),
    ...(alternate ? [waypointXml(alternate, 'AIRPORT')] : [])
  ];
  const routePointsXml = route.map(point => `    <route-point>
      <waypoint-identifier>${escapeXml(point.code)}</waypoint-identifier>
      <waypoint-type>${point.isAirport ? 'AIRPORT' : 'USER WAYPOINT'}</waypoint-type>
    </route-point>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<flight-plan xmlns="http://garmin.com">
  <waypoint-table>
${waypoints.join('\n')}
  </waypoint-table>
  <route>
    <route-name>${escapeXml(`${departure.code} TO ${arrival.code}`)}</route-name>
${routePointsXml}
  </route>
</flight-plan>`;
}
