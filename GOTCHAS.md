# Upstream API & Data Gotchas

Verified quirks encountered while building `poudre-river`:

1. **CDSS Water District 3 Duplicate & Non-Stream Records**
   - `telemetrystation/?waterDistrict=3` returns `MICDCPCO` (Michigan Ditch at Cameron Pass) twice — once under `JOE WRIGHT CREEK` (`streamMile=10.86`) and once under `MICHIGAN RIVER` (`streamMile=66.64`). Both `scripts/build_catalog.py` and `server.py` deduplicate by `abbrev`, preferring the Poudre-side `JOE WRIGHT CREEK` record.
   - Water District 3 also includes groundwater observation wells (`0305974A`, `0307919A`, `parameter=WLEVEL` in feet) and `HORTOOCO` (`parameter=STORAGE` in acre-feet). Groundwater wells are excluded from stream nodes, and `HORTOOCO` is paired as a storage readout on `HOROUTCO`.

2. **Non-Default CDSS Discharge Parameter Codes**
   - Most CDSS diversion stations use `parameter=DISCHRG`, but `LARNO2CO` (Larimer County #2 Canal) requires `parameter=DISCHRG2` and `NEWMERCO` (New Mercer Canal) requires `parameter=DISCHRG1`. Always use `node["parameter"]` from `data/stations_catalog.json`.

3. **CDSS `streamMile` Is Tributary-Local**
   - `CLANSECO` (`0.62` on North Fork), `CLASRKCO` (`10.2` on South Fork), `FOSOUTCO` (`3.89` on Fossil Creek), and `LAPTUNCO` (`38.02` on Laramie River, Water District 48) report miles local to their tributary. The catalog separates `native_stream_mile` from canonical mainstem `effective_river_mile` / `confluence_mile`.

4. **CDSS Raw vs Hourly Timestamp Field Names**
   - `telemetrytimeseriesraw` returns `measDateTime` (15-min), whereas `telemetrytimeserieshour` and `telemetrytimeseriesday` return `measDate`. `server.py` normalizes both into ISO-8601 Mountain Time (`America/Denver`).

5. **Seasonal Winter Shutdowns, Ice Flags, and Stale Transmitters**
   - High-elevation transbasin ditches (`GRNDRDCO`, `LAPTUNCO`, `BOBGLNCO`, `LAPLODCO`) and irrigation canals are routinely `0.0 cfs` or `null` in winter.
   - Mountain gauges (e.g., `CLASRKCO`) may report ice-affected winter readings (`flagA` = `Ice` / `*`). `OLGBYPCO` can stop transmitting for months. `server.py` surfaces `Ice`, `Provisional`, `Seasonal / Offline`, and `Stale >48h` badges rather than hiding them.

6. **USGS OGC Water Data API Nuances**
   - `CLAFTCCO` (USGS `06752000`) and `CLAGRECO` (USGS `06752500`) are queried from CDSS rather than USGS `latest-continuous`; USGS OGC fills live mainstem/tributary gaps (`06752260` Fort Collins, `06752280` Timnath, `06746110` Joe Wright, `06751145`/`06751150`/`06751490` North Fork).
   - USGS OGC `value` is a string and outages can report `-999999`; `parse_float()` filters non-finite values and values `<= -99999`.
   - Some USGS Poudre stations (e.g., `USGS-06752260` Fort Collins) log at 5-minute intervals (~8,640 pts per 30 days). Always request `limit=10000&skipGeometry=true` so 30-day queries aren't truncated at 12 days.

7. **NRCS AWDB Zero-Median Guard**
   - Early October and late summer SNOTEL dates return `median: 0.0` for `WTEQ`. Percentage-of-median is set to `null` whenever `median <= 0.05` inches.

8. **Leaflet Basemap Tile Limits**
   - Avoid CARTO basemaps (return HTTP 200 `"API KEY REQUIRED"` tiles). Use Esri Light Gray (`maxNativeZoom: 16`) and USGS National Map `USGSTopo` (`maxNativeZoom: 16, maxZoom: 18`) so zooming in cleanly overzooms without 404s.
