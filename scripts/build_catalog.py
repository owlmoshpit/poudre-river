#!/usr/bin/env python3
"""Build data/stations_catalog.json from curated Poudre River topology + live CDSS/USGS/NRCS metadata.

Stdlib Python 3.12 only.
"""

from __future__ import annotations

import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
USER_AGENT = "poudre-river-dashboard/1.0"

CDSS_WD3_URL = (
    "https://dwr.state.co.us/Rest/GET/api/v2/telemetrystations/telemetrystation/"
    "?format=json&waterDistrict=3&pageSize=500"
)
CDSS_LAPTUN_URL = (
    "https://dwr.state.co.us/Rest/GET/api/v2/telemetrystations/telemetrystation/"
    "?format=json&abbrev=LAPTUNCO"
)
USGS_LOCS_URL = (
    "https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items"
    "?id={ids}&f=json"
)
NRCS_SNOTEL_URL = (
    "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations"
    "?stationTriplets=*:CO:SNTL&hucs=10190007&activeOnly=true"
)

REACHES = [
    {
        "id": "headwaters",
        "label": "Headwaters & Imports",
        "subtitle": "Poudre Pass, Chambers Lake, Joe Wright & Transbasin Imports",
        "mile_start": 98.0,
        "mile_end": 78.0,
        "up_gauge": None,
        "down_gauge": None,
    },
    {
        "id": "canyon",
        "label": "Poudre Canyon & Forks",
        "subtitle": "South Fork, Munroe Canal, North Fork (Halligan/Seaman) to Canyon Mouth",
        "mile_start": 78.0,
        "mile_end": 55.81,
        "up_gauge": None,
        "down_gauge": "CLAFTCCO",
    },
    {
        "id": "fort_collins",
        "label": "Laporte & Fort Collins",
        "subtitle": "Canyon Mouth through major irrigation headgates to Boxelder / Timnath",
        "mile_start": 55.81,
        "mile_end": 38.6,
        "up_gauge": "CLAFTCCO",
        "down_gauge": "USGS-06752280",
    },
    {
        "id": "timnath_windsor",
        "label": "Timnath & Windsor",
        "subtitle": "New Cache, Whitney, B.H. Eaton, Jones, Greeley #3 & augmentation returns",
        "mile_start": 38.6,
        "mile_end": 16.01,
        "up_gauge": "USGS-06752280",
        "down_gauge": "CLARIVCO",
    },
    {
        "id": "greeley",
        "label": "Greeley to Confluence",
        "subtitle": "Greeley WWTP, Ogilvy Ditch & lower Poudre gauge near South Platte",
        "mile_start": 16.01,
        "mile_end": 0.0,
        "up_gauge": "CLARIVCO",
        "down_gauge": "CLAGRECO",
    },
]

# Curated hydrologic topology for Cache la Poudre River from Headwaters to Greeley.
# Native coordinates, WDIDs, stream miles, and official URLs are populated from CDSS / USGS APIs.
CURATED_NODES: list[dict[str, Any]] = [
    # --- REACH 1: HEADWATERS & TRANSBASIN IMPORTS ---
    {
        "id": "GRNDRDCO",
        "short_label": "Grand River Ditch",
        "source": "cdss",
        "cdss_abbrev": "GRNDRDCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "transbasin_import",
        "reach": "headwaters",
        "branch": "headwaters_south",
        "confluence_mile": 96.5,
        "effective_river_mile": 96.5,
        "seasonal_note": "Transbasin import from Upper Colorado basin across La Poudre Pass; operated May-Sep, closed in winter.",
        "caveat": "Flows into La Poudre Pass Creek above Long Draw Reservoir (measured again at LAPLODCO).",
    },
    {
        "id": "LAPLODCO",
        "short_label": "Long Draw Outflow",
        "source": "cdss",
        "cdss_abbrev": "LAPLODCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "headwaters",
        "branch": "headwaters_south",
        "confluence_mile": 93.0,
        "effective_river_mile": 93.0,
        "seasonal_note": "High-elevation gauge below Long Draw Reservoir (~9,950 ft); often seasonal/ice-affected in winter.",
        "caveat": "Includes Grand River Ditch imports stored/released from Long Draw Reservoir.",
    },
    {
        "id": "MICDCPCO",
        "short_label": "Michigan Ditch",
        "source": "cdss",
        "cdss_abbrev": "MICDCPCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "transbasin_import",
        "reach": "headwaters",
        "branch": "joe_wright",
        "confluence_mile": 91.5,
        "effective_river_mile": 91.5,
        "seasonal_note": "Transbasin import from Michigan River (North Platte basin) across Cameron Pass into Joe Wright Creek.",
        "caveat": "Enters above Joe Wright Reservoir; also captured downstream at Chambers Reservoir outflow.",
    },
    {
        "id": "USGS-06746110",
        "short_label": "Joe Wright Blw Res",
        "source": "usgs",
        "usgs_id": "USGS-06746110",
        "parameter": "00060",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "headwaters",
        "branch": "joe_wright",
        "confluence_mile": 89.5,
        "effective_river_mile": 89.5,
        "seasonal_note": "Release from Joe Wright Reservoir into Joe Wright Creek above Chambers Lake.",
        "caveat": "Upstream of Chambers Reservoir (JWCCHACO).",
    },
    {
        "id": "JWCCHACO",
        "short_label": "Chambers Res Outflow",
        "source": "cdss",
        "cdss_abbrev": "JWCCHACO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "headwaters",
        "branch": "joe_wright",
        "confluence_mile": 86.5,
        "effective_river_mile": 86.5,
        "seasonal_note": "Joe Wright Creek outflow below Chambers Lake Reservoir joining upper mainstem Poudre.",
        "caveat": "Integrates upper Joe Wright Creek and Michigan Ditch storage releases.",
    },
    {
        "id": "LAPTUNCO",
        "short_label": "Laramie-Poudre Tunnel",
        "source": "cdss",
        "cdss_abbrev": "LAPTUNCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "transbasin_import",
        "reach": "headwaters",
        "branch": "headwaters_north",
        "confluence_mile": 83.5,
        "effective_river_mile": 83.5,
        "seasonal_note": "Transbasin tunnel importing Laramie River water into the upper Cache la Poudre; typically runs May-Sep.",
        "caveat": "Reported under CDSS Water District 48 (Laramie River).",
    },
    {
        "id": "BOBGLNCO",
        "short_label": "Bob Creek Ditch",
        "source": "cdss",
        "cdss_abbrev": "BOBGLNCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "transbasin_import",
        "reach": "headwaters",
        "branch": "headwaters_north",
        "confluence_mile": 80.5,
        "effective_river_mile": 80.5,
        "seasonal_note": "High-elevation ditch near Deadman Mountain delivering into Roaring Creek / upper Poudre; seasonal.",
        "caveat": "Offline during winter freeze.",
    },

    # --- REACH 2: POUDRE CANYON & MAJOR FORKS ---
    {
        "id": "CLASRKCO",
        "short_label": "South Fork Poudre",
        "source": "cdss",
        "cdss_abbrev": "CLASRKCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "tributary",
        "reach": "canyon",
        "branch": "south_fork",
        "confluence_mile": 76.5,
        "effective_river_mile": 76.5,
        "seasonal_note": "Major mountain tributary draining Pingree Park and Comanche Peak Wilderness.",
        "caveat": "Winter readings can be ice-affected; check CDSS flag before interpreting winter spikes.",
    },
    {
        "id": "MUNCANCO",
        "short_label": "Munroe Canal",
        "source": "cdss",
        "cdss_abbrev": "MUNCANCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "canyon",
        "branch": "mainstem",
        "confluence_mile": 61.51,
        "effective_river_mile": 61.51,
        "seasonal_note": "North Poudre Supply (Munroe) Canal diverting from Poudre Canyon above the North Fork confluence.",
        "caveat": None,
    },
    {
        "id": "USGS-06751145",
        "short_label": "N. Fork Abv Halligan",
        "source": "usgs",
        "usgs_id": "USGS-06751145",
        "parameter": "00060",
        "role": "inflow",
        "inflow_kind": "tributary",
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 60.4,
        "seasonal_note": "Upper North Fork Cache la Poudre entering Halligan Reservoir.",
        "caveat": "North Fork sub-network; joins mainstem via Seaman Reservoir (CLANSECO).",
    },
    {
        "id": "USGS-06751150",
        "short_label": "N. Fork Blw Halligan",
        "source": "usgs",
        "usgs_id": "USGS-06751150",
        "parameter": "00060",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 59.8,
        "seasonal_note": "Outflow below Halligan Reservoir on the North Fork.",
        "caveat": "North Fork sub-network; upstream of North Poudre Canal.",
    },
    {
        "id": "NPRCANCO",
        "short_label": "North Poudre Canal",
        "source": "cdss",
        "cdss_abbrev": "NPRCANCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 59.2,
        "seasonal_note": "Diverts from North Fork below Halligan Reservoir toward Wellington/Northern plains.",
        "caveat": "Diversion on North Fork tributary (CDSS North Fork mile 18.36).",
    },
    {
        "id": "USGS-06751490",
        "short_label": "N. Fork at Livermore",
        "source": "usgs",
        "usgs_id": "USGS-06751490",
        "parameter": "00060",
        "role": "inflow",
        "inflow_kind": "tributary",
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 58.6,
        "seasonal_note": "Mid-reach North Fork gauge at Livermore, above Seaman Reservoir.",
        "caveat": "North Fork sub-network.",
    },
    {
        "id": "WOROUTCO",
        "short_label": "Worster Res Outlet",
        "source": "cdss",
        "cdss_abbrev": "WOROUTCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 58.1,
        "seasonal_note": "Sheep Creek tributary release below Worster (Eaton) Reservoir feeding the North Fork.",
        "caveat": "Enters North Fork tributary.",
    },
    {
        "id": "CLANSECO",
        "short_label": "North Fork Blw Seaman",
        "source": "cdss",
        "cdss_abbrev": "CLANSECO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "tributary",
        "reach": "canyon",
        "branch": "north_fork",
        "confluence_mile": 57.5,
        "effective_river_mile": 57.5,
        "seasonal_note": "Final North Fork discharge below Milton Seaman Reservoir just above the mainstem confluence.",
        "caveat": "Primary measured inflow from the entire North Fork sub-basin into mainstem Poudre.",
    },
    {
        "id": "CLAFTCCO",
        "short_label": "Canyon Mouth",
        "source": "cdss",
        "cdss_abbrev": "CLAFTCCO",
        "parameter": "DISCHRG",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "canyon",
        "branch": "mainstem",
        "confluence_mile": 55.81,
        "effective_river_mile": 55.81,
        "seasonal_note": "Index mainstem gauge at Poudre Canyon Mouth (USGS 06752000) above nearly all plains irrigation diversions.",
        "caveat": "Primary snowmelt runoff index gauge for the Poudre River.",
    },

    # --- REACH 3: LAPORTE & FORT COLLINS ---
    {
        "id": "HOROUTCO",
        "short_label": "Horsetooth Outflow",
        "source": "cdss",
        "cdss_abbrev": "HOROUTCO",
        "parameter": "DISCHRG",
        "storage_pair_id": "HORTOOCO",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "fort_collins",
        "branch": "cbt_supply",
        "confluence_mile": 54.7,
        "effective_river_mile": 54.7,
        "seasonal_note": "Horsetooth Reservoir (C-BT Project) outflow telemetry; Hansen Supply Canal delivers C-BT water into the Poudre near Bellvue/Laporte.",
        "caveat": "HOROUTCO measures Dixon Creek/Horsetooth outflow; total C-BT Hansen Supply deliveries to Poudre are operated by Northern Water and may exceed this gauge.",
    },
    {
        "id": "PVLCANCO",
        "short_label": "Pleasant Valley Canal",
        "source": "cdss",
        "cdss_abbrev": "PVLCANCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 54.49,
        "effective_river_mile": 54.49,
        "seasonal_note": "Pleasant Valley & Lake Canal diversion near Bellvue; typically active Apr-Oct.",
        "caveat": None,
    },
    {
        "id": "LACDITCO",
        "short_label": "Larimer County Canal",
        "source": "cdss",
        "cdss_abbrev": "LACDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 53.32,
        "effective_river_mile": 53.32,
        "seasonal_note": "Major irrigation canal heading north/east across Larimer & Weld counties.",
        "caveat": None,
    },
    {
        "id": "JAKDITCO",
        "short_label": "Jackson Ditch",
        "source": "cdss",
        "cdss_abbrev": "JAKDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 51.11,
        "effective_river_mile": 51.11,
        "seasonal_note": "Irrigation diversion near Laporte.",
        "caveat": None,
    },
    {
        "id": "LARNO2CO",
        "short_label": "Larimer Co. #2 Canal",
        "source": "cdss",
        "cdss_abbrev": "LARNO2CO",
        "parameter": "DISCHRG2",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 49.98,
        "effective_river_mile": 50.05,
        "seasonal_note": "Larimer County #2 Canal at 12 ft Parshall flume (CDSS parameter DISCHRG2).",
        "caveat": None,
    },
    {
        "id": "LTCDITCO",
        "short_label": "Little Cache Ditch",
        "source": "cdss",
        "cdss_abbrev": "LTCDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 49.98,
        "effective_river_mile": 49.98,
        "seasonal_note": "Little Cache la Poudre Ditch near Laporte.",
        "caveat": None,
    },
    {
        "id": "NEWMERCO",
        "short_label": "New Mercer Canal",
        "source": "cdss",
        "cdss_abbrev": "NEWMERCO",
        "parameter": "DISCHRG1",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 49.98,
        "effective_river_mile": 49.91,
        "seasonal_note": "New Mercer Canal near Laporte (CDSS parameter DISCHRG1).",
        "caveat": None,
    },
    {
        "id": "TAGDITCO",
        "short_label": "Taylor & Gill Ditch",
        "source": "cdss",
        "cdss_abbrev": "TAGDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 49.79,
        "effective_river_mile": 49.79,
        "seasonal_note": "Irrigation diversion west of Fort Collins.",
        "caveat": None,
    },
    {
        "id": "ARTCANCO",
        "short_label": "Arthur Ditch",
        "source": "cdss",
        "cdss_abbrev": "ARTCANCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 47.36,
        "effective_river_mile": 47.36,
        "seasonal_note": "Arthur / Fort Collins Irrigation Canal entering central Fort Collins.",
        "caveat": None,
    },
    {
        "id": "LAWIRRCO",
        "short_label": "Larimer & Weld Canal",
        "source": "cdss",
        "cdss_abbrev": "LAWIRRCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 47.02,
        "effective_river_mile": 47.02,
        "seasonal_note": "Major Eaton/Larimer & Weld Irrigation Company canal (30 ft Parshall flume).",
        "caveat": None,
    },
    {
        "id": "USGS-06752260",
        "short_label": "Fort Collins (Lincoln)",
        "source": "usgs",
        "usgs_id": "USGS-06752260",
        "parameter": "00060",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 45.2,
        "effective_river_mile": 45.2,
        "seasonal_note": "Urban mainstem gauge at Lincoln Street in Fort Collins (USGS 06752260).",
        "caveat": "Downstream of most Laporte/Fort Collins ditch headgates.",
    },
    {
        "id": "BOXDITCO",
        "short_label": "Boxelder Ditch",
        "source": "cdss",
        "cdss_abbrev": "BOXDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 40.43,
        "effective_river_mile": 40.43,
        "seasonal_note": "Irrigation diversion on east edge of Fort Collins.",
        "caveat": None,
    },
    {
        "id": "USGS-06752280",
        "short_label": "Abv Boxelder (Timnath)",
        "source": "usgs",
        "usgs_id": "USGS-06752280",
        "parameter": "00060",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "fort_collins",
        "branch": "mainstem",
        "confluence_mile": 38.6,
        "effective_river_mile": 38.6,
        "seasonal_note": "Mainstem gauge above Boxelder Creek near Timnath (USGS 06752280).",
        "caveat": "Captures urban Fort Collins runoff and Mulberry WWTP return upstream.",
    },

    # --- REACH 4: TIMNATH & WINDSOR ---
    {
        "id": "FOSOUTCO",
        "short_label": "Fossil Creek Outlet",
        "source": "cdss",
        "cdss_abbrev": "FOSOUTCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "reservoir_release",
        "reach": "timnath_windsor",
        "branch": "tributary",
        "confluence_mile": 37.8,
        "effective_river_mile": 37.8,
        "seasonal_note": "Fossil Creek Reservoir / creek return inflow near Timnath.",
        "caveat": None,
    },
    {
        "id": "CLAIRRCO",
        "short_label": "New Cache Canal",
        "source": "cdss",
        "cdss_abbrev": "CLAIRRCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 32.69,
        "effective_river_mile": 32.69,
        "seasonal_note": "New Cache la Poudre (Greeley No. 2) Canal near Timnath — one of the largest plains diversions.",
        "caveat": None,
    },
    {
        "id": "CLARIVCO",
        "short_label": "Below New Cache",
        "source": "cdss",
        "cdss_abbrev": "CLARIVCO",
        "parameter": "DISCHRG",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 32.65,
        "effective_river_mile": 32.65,
        "seasonal_note": "Mainstem gauge immediately below the New Cache la Poudre Canal headgate.",
        "caveat": None,
    },
    {
        "id": "WHITNYCO",
        "short_label": "Whitney Ditch",
        "source": "cdss",
        "cdss_abbrev": "WHITNYCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 28.73,
        "effective_river_mile": 28.73,
        "seasonal_note": "Whitney Ditch irrigation diversion near Windsor.",
        "caveat": None,
    },
    {
        "id": "BHEATNCO",
        "short_label": "B.H. Eaton Ditch",
        "source": "cdss",
        "cdss_abbrev": "BHEATNCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 28.61,
        "effective_river_mile": 28.61,
        "seasonal_note": "B.H. Eaton irrigation diversion near Windsor.",
        "caveat": None,
    },
    {
        "id": "BHERTNCO",
        "short_label": "B.H. Eaton Return",
        "source": "cdss",
        "cdss_abbrev": "BHERTNCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "return_flow",
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 27.78,
        "effective_river_mile": 27.78,
        "seasonal_note": "Measured augmentation return flow entering Poudre below B.H. Eaton.",
        "caveat": None,
    },
    {
        "id": "JONESDCO",
        "short_label": "Jones Ditch",
        "source": "cdss",
        "cdss_abbrev": "JONESDCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 19.57,
        "effective_river_mile": 19.57,
        "seasonal_note": "Jones Ditch irrigation diversion west of Greeley.",
        "caveat": None,
    },
    {
        "id": "CENJNZCO",
        "short_label": "Jones Ditch Aug Return",
        "source": "cdss",
        "cdss_abbrev": "CENJNZCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "return_flow",
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 18.43,
        "effective_river_mile": 18.43,
        "seasonal_note": "CCWCD Jones Ditch augmentation return inflow.",
        "caveat": None,
    },
    {
        "id": "WHWRTNCO",
        "short_label": "Whitney West Return",
        "source": "cdss",
        "cdss_abbrev": "WHWRTNCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "return_flow",
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 17.65,
        "effective_river_mile": 17.65,
        "seasonal_note": "Whitney Ditch West augmentation return inflow.",
        "caveat": None,
    },
    {
        "id": "CANAL3CO",
        "short_label": "Greeley Canal #3",
        "source": "cdss",
        "cdss_abbrev": "CANAL3CO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "timnath_windsor",
        "branch": "mainstem",
        "confluence_mile": 16.01,
        "effective_river_mile": 16.01,
        "seasonal_note": "Greeley Canal No. 3 irrigation diversion entering Greeley.",
        "caveat": None,
    },

    # --- REACH 5: GREELEY TO SOUTH PLATTE CONFLUENCE ---
    {
        "id": "CLAWASCO",
        "short_label": "At Greeley WWTP",
        "source": "cdss",
        "cdss_abbrev": "CLAWASCO",
        "parameter": "DISCHRG",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "greeley",
        "branch": "mainstem",
        "confluence_mile": 5.28,
        "effective_river_mile": 5.28,
        "seasonal_note": "Mainstem Poudre River gauge at Greeley Wastewater Plant.",
        "caveat": None,
    },
    {
        "id": "GREWASCO",
        "short_label": "Greeley WWTP Effluent",
        "source": "cdss",
        "cdss_abbrev": "GREWASCO",
        "parameter": "DISCHRG",
        "role": "inflow",
        "inflow_kind": "effluent",
        "reach": "greeley",
        "branch": "mainstem",
        "confluence_mile": 5.17,
        "effective_river_mile": 5.17,
        "seasonal_note": "Treated municipal wastewater effluent returning to the lower Poudre at Greeley.",
        "caveat": "Telemetry occasionally reports null; steady municipal return contributes to lower-reach gains.",
    },
    {
        "id": "OLGBYPCO",
        "short_label": "Ogilvy Bypass",
        "source": "cdss",
        "cdss_abbrev": "OLGBYPCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "greeley",
        "branch": "mainstem",
        "confluence_mile": 4.75,
        "effective_river_mile": 4.75,
        "seasonal_note": "Ogilvy Bypass channel near Greeley.",
        "caveat": "Telemetry transmitter may be inactive/stale; flagged automatically when >48h old.",
    },
    {
        "id": "OGIDITCO",
        "short_label": "Ogilvy Ditch",
        "source": "cdss",
        "cdss_abbrev": "OGIDITCO",
        "parameter": "DISCHRG",
        "role": "diversion",
        "inflow_kind": None,
        "reach": "greeley",
        "branch": "mainstem",
        "confluence_mile": 4.66,
        "effective_river_mile": 4.66,
        "seasonal_note": "Lowest major irrigation diversion on the Cache la Poudre above Greeley gauge.",
        "caveat": None,
    },
    {
        "id": "CLAGRECO",
        "short_label": "Near Greeley",
        "source": "cdss",
        "cdss_abbrev": "CLAGRECO",
        "parameter": "DISCHRG",
        "role": "mainstem",
        "inflow_kind": None,
        "reach": "greeley",
        "branch": "mainstem",
        "confluence_mile": 2.87,
        "effective_river_mile": 2.87,
        "seasonal_note": "Terminal mainstem index gauge near Greeley (USGS 06752500), 2.9 miles above South Platte confluence.",
        "caveat": "Strongly influenced by alluvial groundwater return flows in autumn/winter.",
    },
]


def fetch_json(url: str, timeout: int = 25) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_catalog() -> dict[str, Any]:
    cdss_wd3 = fetch_json(CDSS_WD3_URL).get("ResultList", [])
    cdss_laptun = fetch_json(CDSS_LAPTUN_URL).get("ResultList", [])
    cdss_by_abbrev: dict[str, dict[str, Any]] = {}
    for rec in cdss_wd3 + cdss_laptun:
        ab = rec.get("abbrev")
        if not ab:
            continue
        # Deduplicate MICDCPCO: prefer the Joe Wright Creek (Poudre-side) record
        if ab in cdss_by_abbrev:
            existing_src = (cdss_by_abbrev[ab].get("waterSource") or "").upper()
            new_src = (rec.get("waterSource") or "").upper()
            if "JOE WRIGHT" in new_src and "JOE WRIGHT" not in existing_src:
                cdss_by_abbrev[ab] = rec
            continue
        cdss_by_abbrev[ab] = rec

    usgs_ids = [n["usgs_id"] for n in CURATED_NODES if n["source"] == "usgs"]
    usgs_url = USGS_LOCS_URL.format(ids=urllib.parse.quote(",".join(usgs_ids)))
    usgs_feats = fetch_json(usgs_url).get("features", [])
    usgs_by_id: dict[str, dict[str, Any]] = {}
    for feat in usgs_feats:
        props = feat.get("properties") or {}
        fid = props.get("id")
        if fid:
            usgs_by_id[fid] = feat

    nodes: list[dict[str, Any]] = []
    for spec in CURATED_NODES:
        entry = dict(spec)
        if spec["source"] == "cdss":
            rec = cdss_by_abbrev.get(spec["cdss_abbrev"])
            if not rec:
                raise RuntimeError(f"CDSS station {spec['cdss_abbrev']} not found in upstream API")
            entry["name"] = rec.get("stationName") or spec["short_label"]
            entry["lat"] = round(float(rec["latitude"]), 6)
            entry["lon"] = round(float(rec["longitude"]), 6)
            entry["native_stream_mile"] = rec.get("streamMile")
            entry["water_source"] = rec.get("waterSource")
            entry["wdid"] = rec.get("wdid")
            entry["usgs_id"] = f"USGS-{rec['usgsStationId']}" if rec.get("usgsStationId") else None
            entry["station_type"] = rec.get("stationType")
            entry["source_url"] = (
                rec.get("moreInformation")
                or f"https://dwr.state.co.us/Tools/Stations/{spec['cdss_abbrev']}"
            )
            entry["data_source"] = "Colorado DWR (CDSS)"
        else:
            feat = usgs_by_id.get(spec["usgs_id"])
            if not feat:
                raise RuntimeError(f"USGS station {spec['usgs_id']} not found in upstream API")
            props = feat.get("properties") or {}
            coords = (feat.get("geometry") or {}).get("coordinates") or [None, None]
            entry["name"] = props.get("monitoring_location_name") or spec["short_label"]
            entry["lat"] = round(float(coords[1]), 6)
            entry["lon"] = round(float(coords[0]), 6)
            entry["native_stream_mile"] = None
            entry["water_source"] = "CACHE LA POUDRE BASIN"
            entry["wdid"] = None
            entry["cdss_abbrev"] = None
            entry["station_type"] = "Stream Gage"
            site_num = spec["usgs_id"].replace("USGS-", "")
            entry["source_url"] = f"https://waterdata.usgs.gov/monitoring-location/{site_num}/"
            entry["data_source"] = "USGS Water Data"

        nodes.append(entry)

    # Sort descending by effective_river_mile (Headwaters -> Greeley)
    nodes.sort(key=lambda x: -float(x["effective_river_mile"]))

    # Official NRCS HUC8 10190007 SNOTEL stations
    snotel_raw = fetch_json(NRCS_SNOTEL_URL)
    snotel_stations = []
    for st in sorted(snotel_raw, key=lambda x: -(x.get("elevation") or 0)):
        triplet = st.get("stationTriplet")
        if not triplet:
            continue
        site_id = triplet.split(":")[0]
        snotel_stations.append(
            {
                "triplet": triplet,
                "name": st.get("name"),
                "elevation_ft": int(round(float(st.get("elevation") or 0))),
                "lat": round(float(st["latitude"]), 5),
                "lon": round(float(st["longitude"]), 5),
                "huc": st.get("huc"),
                "source_url": f"https://wcc.sc.egov.usda.gov/nwcc/site?sitenum={site_id}",
            }
        )

    return {
        "basin": {
            "name": "Cache la Poudre River",
            "huc8": "10190007",
            "water_division": 1,
            "water_district": 3,
            "span": "Headwaters (La Poudre Pass / Cameron Pass) to Greeley (South Platte Confluence)",
        },
        "reaches": REACHES,
        "nodes": nodes,
        "snotel_stations": snotel_stations,
    }


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    catalog = build_catalog()
    out_path = DATA_DIR / "stations_catalog.json"
    out_path.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    print(
        f"Wrote {out_path} ({len(catalog['nodes'])} river nodes, "
        f"{len(catalog['snotel_stations'])} SNOTEL stations)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
