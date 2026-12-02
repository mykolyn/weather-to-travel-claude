# Weather to Travel

**The forecast for your whole drive.** Pick a start, a destination and a departure time. Weather to Travel finds the route, works out when you'll reach each town along it, and pulls that town's forecast for that hour. Then it scores the drive and shows the best time to leave in the next 72 hours.

A ground-up rebuild of the original [Weather-to-travel](https://github.com/mykolyn/Weather-to-travel) bootcamp project.

## What it does

- **The answer first.** Results open with a call: go as planned, leave at a specific better hour, or take the other road, with one button to apply it. The road score, a confidence label (lower the further ahead the drive is) and a "no live traffic" caveat back it up.
- **Saved drives.** Save a plan and the app re-scores it on your next visit, showing "82 → 61, forecast got worse" when it changed. A calendar reminder (.ics) links back to the drive. Everything stays in the browser; there's no account or server.
- **Arrival-time forecasts.** The route is split into up to 15 checkpoints. Each one is matched to the hourly forecast for the moment you'll pass through it.
- **Road score (0–100).** Rain, snow, ice (freezing temps plus moisture), thunderstorms, fog and visibility, and wind gusts are combined into one score with a plain-language verdict.
- **When to leave.** A 72-hour chart scores every departure hour, with a day/night strip for the starting point and stripes on hours too far out to trust. The suggested hour is the nearest clearly better one, in daylight when there's a choice. Tap any hour, or use the arrow keys, to re-plan instantly.
- **Compare routes.** When there's a real alternative (e.g. I-80 vs US-50 to Tahoe), each route gets its own forecast and road score. Route cards are tagged "Fastest" and "Best weather", and alternatives appear as dashed lines you can click on the map.
- **Rest stops.** Choose no breaks, 15 min every 2 h, or 30 min every 3 h. Arrival times, the score and the "when to leave" chart all shift accordingly, and the breaks appear in the timeline.
- **Official alerts.** Active US National Weather Service alerts (winter storm, dense fog, high wind, flood…) are checked at every checkpoint. An alert counts only if it's in effect when you pass through. It's factored into the score and shown as a heads-up.
- **Sunrise & sunset.** The timeline marks where on the road you'll lose (or regain) the light.
- **Trip posters.** One tap renders a shareable 1080×1350 image of the drive in the site's isometric pen style.
- **Works offline.** It's an installable web app. Any trip you've opened still loads with no signal, using the last good forecast.
- **Local times.** Every time is shown in the local time of the place it refers to, with a zone label where the clock changes (Los Angeles → Phoenix arrives in MST). A typed departure means that time at the starting point.
- **"Why this score?"** An expandable breakdown shows what was subtracted from 100: the roughest point, and average conditions over the rest of the drive.
- **Heads-up and packing.** Ice risk, storms, crosswinds, big temperature swings, night driving, "bring a jacket", and so on.
- **Live map.** The route is coloured by the weather along each stretch, with temperature pins and popups. The map is linked to the timeline in both directions.
- **Shareable links.** Every plan is encoded in the URL.
- **Quality of life.** °F/°C toggle, light and dark mode, recent trips, "use my location", keyboard-accessible place search, and reduced-motion support.

## Data (all free, no API keys)

| Purpose | Service |
| --- | --- |
| Place search & town names | [Photon](https://photon.komoot.io/) (OpenStreetMap), with [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) as a fallback |
| Driving routes, alternatives, per-segment travel time | [OSRM](https://project-osrm.org/) public server |
| Hourly forecast (8 days, many points in one request) | [Open-Meteo](https://open-meteo.com/) |
| Official weather alerts (US) | [National Weather Service API](https://www.weather.gov/documentation/services-web-api) |
| Basemap | [OpenFreeMap](https://openfreemap.org/) vector tiles via [MapLibre GL JS](https://maplibre.org/) (bundled in `assets/vendor`, BSD-3 licence) |

The original app hard-coded Google and OpenWeather keys and relied on the now-defunct `cors-anywhere` proxy. This version has no secrets and no backend.

## Design

- **Type:** *Bricolage Grotesque* for display (a variable grotesque whose width and optical size are tuned per use), *Instrument Sans* for UI and body text, and *JetBrains Mono* for times, temperatures and data, styled like an instrument cluster.
- **Colour:** warm paper and ink, one signal orange (road-sign hi-vis), and a weather spectrum (sun, cloud, fog, rain, snow/ice, storm) used the same way on the map, the timeline and the glyphs.
- **Illustration:** isometric pen-and-ink drawings with ink outlines, crosshatch shading and colour only as a spot accent (the orange car and flag, yellow sun, blue rain). The hero diorama shows one road with three skies (sun over a town, cloud over a forest, rain over the mountains) while a car drives through. The "how it works" vignettes match. They're generated by `tools/build_art.py` (true isometric projection plus painter's-order sorting) and injected inline, so they follow light and dark mode.
- **Icons and motion:** pen-style animated weather glyphs (rays turn, rain falls, lightning flickers), a UI icon sprite, the route drawing itself on the map, a count-up road score and staggered reveals. All motion respects `prefers-reduced-motion`.

## Reliability

- Routing falls back from the public OSRM server to the FOSSGIS mirror (`routing.openstreetmap.de`). Place search falls back from Photon to Open-Meteo geocoding.
- **Performance:** the hero drawing is split into still and moving layers, and the moving ones get their own compositor layers. The scene pauses off-screen or in a background tab, and its ambient detail settles after 12 s without interaction. Weather icons animate only on hover. An idle page uses about 1–2% of the main thread, and a test fails if anything starts looping in the background.
- **Light on the free services:** recent answers are reused instead of asked for again (forecasts 20 min, alerts 10 min, routes 6 h, town names 30 days), so re-planning a trip makes no new forecast or route requests.
- Requests have time limits. A slow or failed service always ends in a clear message with **Try again**, never an endless spinner. A 45-second safety net backs this up.
- The page keeps the last good answer for each request, so trips you've opened work offline. `sw.js` caches the app's files and map tiles but deliberately doesn't relay live API calls (on iOS Safari that could leave requests hanging).

## Tests

End-to-end and accessibility tests use Playwright and axe, in desktop Chrome, a phone-sized Chrome and Safari's engine (WebKit, iPhone profile). They replay recorded API responses (`tests/fixtures/api.har`) with the clock pinned to the moment of recording, so they're fast, deterministic and don't depend on the free services being up.

```bash
npm install
npx playwright install chromium webkit   # first time only
npm test
```

They run on every push and pull request (`.github/workflows/pages.yml`), and the site only deploys when they pass. To refresh the fixtures, run `npm run serve` in one terminal and `npm run test:record` in another.

## Analytics (visitor tracking)

Privacy-friendly [GoatCounter](https://www.goatcounter.com/) is built in. It uses no cookies, collects no personal data and needs no consent banner. It stays off until a site code is set.

1. Create a free account at goatcounter.com and pick a code, e.g. `weathertotravel`. Your dashboard will be `https://weathertotravel.goatcounter.com`.
2. Put the code in **both** `index.html` and `case-study.html`:
   ```html
   <meta name="wtt-goatcounter" content="weathertotravel">
   ```
3. Push to `main`. The deploy picks it up.

What gets counted: page views (by page only), referrers, rough location, browser and screen size, plus product events: `plan`, `switch-route`, `breaks-*`, `poster` and `opened-shared-link`. Trip links contain the places people search for, so only the page path is ever sent, never the query string (`assets/js/analytics.js`; covered by `tests/analytics.spec.mjs`).

## Testing with people

[`docs/user-test.md`](docs/user-test.md) is a 15-minute script for testing the recommendation with five people on real drives, and for checking the forecast against what happened.

## Case study

[`case-study.html`](case-study.html) covers the before and after, the core insight, and the design and engineering decisions.

## Run it

It's a static site with no build step.

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

**Deploy:** `.github/workflows/pages.yml` publishes the site to GitHub Pages on every push to `main` (or run it by hand from the Actions tab). One-time setup: **Settings → Pages → Source: GitHub Actions**. Live at https://mykolyn.github.io/weather-to-travel-claude/

## Structure

```
index.html            markup, UI icon sprite, hero illustration
assets/css/styles.css design tokens, layout, motion, light/dark themes
assets/js/api.js      Photon / OSRM / Open-Meteo clients
assets/js/model.js    route sampling, ETA → forecast lookup, hazard scoring
assets/js/icons.js    animated weather glyphs
assets/js/app.js      UI: planner, results, optimizer, timeline, map
assets/js/poster.js   trip poster renderer (canvas)
sw.js                 offline + install support
case-study.html       the case study
tests/                Playwright + axe tests and recorded API fixtures
tools/build_art.py    generates the isometric illustrations into index.html
```

To tweak the illustrations, edit `tools/build_art.py` and run `python3 tools/build_art.py`.

## Original team

[Hebah](https://github.com/HebahM) · [Jennifer](https://github.com/jenniferchan2267) · [Michael](https://github.com/mykolyn) · [Tyler](https://github.com/tsully1990)

*Drive times exclude stops and traffic. Always check official road conditions before you travel.*
