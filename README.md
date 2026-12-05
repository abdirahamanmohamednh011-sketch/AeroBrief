# AeroBrief

A browser-based dispatch planner for Infinite Flight. It runs as a static site
on GitHub Pages with no build step.

## Run locally

Serve this directory over HTTP (ES modules and `fetch()` do not work from a
`file://` URL), for example with `python3 -m http.server 8000`, then open
`http://localhost:8000`.

## Features

- Flight setup for the bundled commercial and regional aircraft profiles.
- Airport lookup from the bundled sample, enhanced by the mwgg/Airports dataset.
- Great-circle route estimates, interpolated user fixes, fuel/weight planning,
  METAR requests, and a Leaflet route map.
- Downloadable Garmin XML `.fpl` route.
- Infinite Flight Live API v3 server sessions, departure/arrival ATIS, and
  active session NOTAMs. Add an API key to the ignored `src/config.js` file
  (`export const IF_API_KEY = "…";`) to enable live data. Without a key,
  AeroBrief clearly labels simulated ATIS and remains usable.
- Optional callsign-based live aircraft tracking with 15-second position
  updates, route distance remaining, and a top-of-descent alert.
- Two-page AeroBrief OFP PDF with dispatch release, ATIS, session NOTAMs,
  navigation log, and the route-map image.
- Briefing actions for editing the dispatch, downloading the PDF and `.fpl`,
  copying IF ATC remarks, and viewing indicative takeoff/landing performance.

Aircraft figures are representative planning estimates, not certified
performance data. Weather and global airport lookups require an internet
connection; the bundled airport sample remains available if the remote dataset
cannot be reached.
