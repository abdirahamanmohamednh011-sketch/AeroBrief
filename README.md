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
  METAR/TAF requests, and a Leaflet/CARTO route map.
- Downloadable Garmin XML `.fpl` route.

Aircraft figures are representative planning estimates, not certified
performance data. Weather and global airport lookups require an internet
connection; the bundled airport sample remains available if the remote dataset
cannot be reached.
