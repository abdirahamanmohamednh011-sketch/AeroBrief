export function buildFPL(depCode, dep, arrCode, arr) {
  return `<?xml version="1.0" encoding="utf-8"?>
<flight-plan xmlns="http://garmin.com">
  <waypoint-table>
    <waypoint><identifier>${depCode}</identifier><type>AIRPORT</type><lat>${dep.lat.toFixed(6)}</lat><lon>${dep.lon.toFixed(6)}</lon></waypoint>
    <waypoint><identifier>${arrCode}</identifier><type>AIRPORT</type><lat>${arr.lat.toFixed(6)}</lat><lon>${arr.lon.toFixed(6)}</lon></waypoint>
  </waypoint-table>
  <route>
    <route-name>${depCode} TO ${arrCode}</route-name>
    <route-point><waypoint-identifier>${depCode}</waypoint-identifier><waypoint-type>AIRPORT</waypoint-type></route-point>
    <route-point><waypoint-identifier>${arrCode}</waypoint-identifier><waypoint-type>AIRPORT</waypoint-type></route-point>
  </route>
</flight-plan>`;
}
