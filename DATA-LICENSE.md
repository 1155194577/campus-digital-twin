# Geographic data license

The derived geographic snapshots in `public/data/hkstp.json`, `public/data/cuhk.json` and `public/data/csw.json` contain data from OpenStreetMap and are made available under the Open Database License (ODbL) 1.0.

**© OpenStreetMap contributors**

- Source and contributor attribution: https://www.openstreetmap.org/copyright
- License: https://opendatacommons.org/licenses/odbl/1-0/
- Original map API: https://api.openstreetmap.org/api/0.6/map

The included conversion script records each snapshot retrieval time in `fetchedAt` and preserves OSM feature identifiers. Inferred building heights and local projected coordinates are derived transformations, not surveyed measurements.

The CUHK and HKSTP pedestrian graph snapshots in `public/data/*-pedestrian-graph.json` derive topology and mapped attributes from the same OpenStreetMap data (ODbL, attribution above) and ground elevation/grade from the Lands Department DTM below.

The tactile reference images in `public/data/*-print.webp` also derive from OpenStreetMap, via Touch Mapper. The attribution above applies to both comparison panels and to the Campus Atlas renders in `public/showcase/`.

The sponge campus page (/sponge) derives its runoff channels, ponding candidates and surface-mix figures in the browser from the terrain, building and OpenStreetMap snapshots above; its rainfall figure is the Hong Kong Observatory 1991–2020 climatological normal (2,431.2 mm/year, Observatory Headquarters), published by HKO. Harvest estimates are roof area × rainfall × 85% efficiency — model estimates, not surveyed or designed figures.

## Terrain elevation

The campus terrain grids (`public/data/*-terrain.bin`) are resampled from the [5 m Digital Terrain Model](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm), separate from the OpenStreetMap snapshots. Source: Lands Department, Government of the Hong Kong Special Administrative Region, via DATA.GOV.HK. © Government of the Hong Kong Special Administrative Region and the relevant organisations. The source and grids are subject to the [DATA.GOV.HK Terms of Use](https://data.gov.hk/en/terms-and-conditions).

## Aerial ground

The aerial ground images (`public/data/*-aerial.webp`) are cropped and resampled to about 0.5 m per pixel from the 2025 [True Digital Orthophoto](https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1701762716904_4826) sheets T7-NE-C and T7-SE-A (HKSTP and CUHK) and T11-NW-A and T11-NW-B (Cheung Sha Wan) (0.25 m, Hong Kong 1980 Grid) with `scripts/prepare_aerial.py`. Source: CSDI Portal, Lands Department, Government of the Hong Kong SAR. © Government of the Hong Kong SAR and the relevant organisations. The source and images are subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC).

## LiDAR surface points

The `public/data/*-point-cloud.bin` grids and matching `*-point-cloud.laz` downloads for CSW, CUHK, HKSTP and the combined view sample the [2020 airborne LiDAR Digital Surface Model](https://portal.csdi.gov.hk/csdi-webpage/dataset/cedd_rcd_1629267205233_87895) at about 1 m and take their colours from the 2025 orthophotos above. They contain one elevation per valid cell, including roofs and vegetation, not raw LiDAR returns. Source: Civil Engineering and Development Department and Lands Department, Government of the Hong Kong SAR, via CSDI Portal. © Government of the Hong Kong SAR and the relevant organisations. Both sources and the derived assets are subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC).

The web viewer uses CSP1: four magic bytes (`CSP1`), then little-endian uint16 column and row counts, then row-major cells of little-endian int16 height and uint16 RGB565. For column `c` and row `r`, the centre is `x = ((c + 0.5) / cols - 0.5) × width` metres east and `s = ((r + 0.5) / rows - 0.5) × depth` metres south of the campus centre. The height integer is in decimetres above Hong Kong Principal Datum (HKPD), with −32768 marking a missing sample. Colour uses 5 red, 6 green and 5 blue bits.

The LAZ exports are compressed LAS 1.4 point format 7, with easting/northing in Hong Kong 1980 Grid (EPSG:2326, with a WKT1 CRS record), Z in metres above HKPD, and RGB scaled from RGB565 to 16 bits per channel. They omit missing cells. Regenerate the CSP1 and LAZ files with `python -B scripts/prepare_csw_point_cloud.py --campus csw cuhk hkstp combined`. Add `--export-existing` to convert the existing CSP1 grids without fetching source tiles, and `--las-output /path/to/exports` to also write uncompressed LAS, which is too large for static hosting here.

## Photo-textured buildings

The Real appearance uses building geometry and photo textures from the Lands Department's [3D Visualisation Map (Individualised models)](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-3d-visualisation-map-individualised-models), via DATA.GOV.HK. © Government of the Hong Kong Special Administrative Region and the relevant organisations. The source and derived assets are subject to the [DATA.GOV.HK Terms of Use](https://data.gov.hk/en/terms-and-conditions).

Supplementary building footprints and roof-to-base heights for Cheung Sha Wan, CUHK, HKSTP and the combined view (`public/data/csw-buildings.json`, `public/data/cuhk-buildings.json`, `public/data/hkstp-buildings.json`, `public/data/combined-buildings.json`) are from the Lands Department [iB1000 Building layer](https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497). Source: Lands Department, Government of the Hong Kong SAR, via CSDI Portal (queried through the public [Open Data Explorer](https://open-data.hk/csdi-datasets/landsd_rcd_1637223748322_25497/table/building)). © Government of the Hong Kong SAR and the relevant organisations. Subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC). Regenerate with `python -B scripts/prepare_csw_buildings.py --campus csw cuhk hkstp combined` (NumPy, pyproj, Shapely; the iB1000 crop uses urllib, no curl). Where iB1000 does not provide a usable height, mapped OSM heights or levels take precedence over estimates from the 2020 LiDAR surface minus the DTM. `scripts/refresh_osm_heights.py` re-checks the live OSM API for new `height`/`building:levels` tags and updates only the height provenance of the base snapshots; supplement entries still outrank the blind 14 m fallback but never replace a mapped or surveyed height.

`python -B scripts/prepare_landsd_buildings.py` reads building entries from the intersecting 1:1,000 glTF map sheet archives (sheets 7-NE-* for HKSTP and CUHK, 11-NW-7A–8D and 11-NW-12A–13B for Cheung Sha Wan), matches them spatially to the campus footprints, projects the origins from Hong Kong 1980 Grid to the campus scene coordinates, and repackages them into compressed campus assets. The original Cheung Sha Wan tiles cap raw geometry per cluster at 200 KB. The viewer replaces a footprint only if bundled models cover at least 75% of it. With terrain enabled, a taller model that covers a substantial portion can appear above the aerial-roofed fallback instead of hiding the whole podium, and a buried model cannot replace visible fallback geometry. Regeneration requires NumPy, Pillow, pyproj, and Node.js/npm for glTF Transform.

After preparing the iB1000 footprint supplement, run `python -B scripts/prepare_landsd_buildings.py csw-stations` to make the two additional photo-mesh tiles for the Cheung Sha Wan, Lai Chi Kok and Mei Foo station areas.

Run `python -B scripts/prepare_landsd_buildings.py csw-facades` with the existing CSW tiles present to build the façade supplement from the same public map sheets. It prioritizes previously unmatched footprints, then station-area candidates, and admits only source models with complete photo textures. For HKSTP and CUHK, `python -B scripts/prepare_landsd_buildings.py campus-facades` uses the existing campus mesh tiles and iB1000 footprint supplements to add photo meshes from the 7-NE sheets. Real mode uses procedural walls with windows and floors scaled to the building where photo meshes are unavailable, tinted from the aerial imagery just inside the roof edge. Those walls are visual estimates, not photographs of the building sides.

The New Asia and United College water towers (君子塔 and 淑女塔) are force-included regardless of the budget, at full 512 px texture size, so the two landmark towers always show their real photogrammetric shape. The Gate of Wisdom 仲門, the Shaw College "Woman's Leg" sign and the Sir Charles Kao statue have no individualised Lands Department mesh at sculpture scale, so they stay labelled footprint features (OpenStreetMap, ODbL) — the Sir Charles Kao statue anchor, on the podium of the Ho Sin-Hang Engineering Building, is approximate because no open dataset records the exact spot. The New Asia Concourse 圓形廣場 (OSM way/230182600) is paved ground, so it has no Lands Department mesh either; it is added from its OpenStreetMap square polygon as a low platform feature with category "plaza", and it is excluded from the New Asia tactile sheet's building list.

## HKSTP company directory

`public/data/hkstp-companies.json` is a snapshot of the [HKSTP company directory](https://www.hkstp.org/en/directory), retrieved by `scripts/scrape_hkstp_companies.py` from the directory's public search API. It stores each company's name, technology-cluster tags and profile page link — no contact details, logos or personal data. Source: HKSTP, © Hong Kong Science & Technology Parks Corporation; the snapshot is for reference only, park membership changes over time, and the directory remains the authoritative list; check with HKSTP before redistributing beyond this snapshot.

## CUHK directory supplements

- [University Station](https://www.openstreetmap.org/node/5098496689) is an OpenStreetMap point and uses the same ODbL attribution.
- Exit points are from the [iB1000 Digital Topographic Map, RailwayEntrance layer](https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637223748322_25497), transformed from Hong Kong 1980 Grid to WGS 84 — University Station for CUHK and the Cheung Sha Wan, Lai Chi Kok and Mei Foo stations for Cheung Sha Wan. Source: CSDI Portal, Lands Department, Government of the Hong Kong SAR. © Government of the Hong Kong SAR and the relevant organisations. These points are separate from the OSM snapshots and available under [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC).
- Building codes refer to the [official CUHK campus map](https://www.cuhk.edu.hk/english/campus/cuhk-campus-map.html). Exit letters can be checked against the [MTR station map](https://www.mtr.com.hk/archive/en/services/maps/uni.pdf).
- OpenStreetMap accessibility devices in `public/data/cuhk-accessibility.json` (lifts, escalators, accessible toilets and entrances, tactile crossings and kerbs) and the building wheelchair tags are extracted from the same OpenStreetMap snapshots by `scripts/scrape_cuhk_accessibility.py` and carry the ODbL attribution above. They are a snapshot, not surveyed accessibility data; verify on site before relying on them.
- Community-reported ramps with working/broken status are merged into the same snapshot by `scripts/scrape_access5yee.py` from the publicly readable database of [Access5yee 伍易上斜](https://fypwys.web.app/), a CUHK Wu Yee Sun College student accessibility project whose audience submits and reviews facility reports. Only factual facility facts (location, type, status, description) are used; each community device records its `status`, `note` and `reportedAt` for auditability. Community reports are unverified — verify on site before relying on them.
- Building names come from the [Lands Department "Building" dataset](https://portal.csdi.gov.hk/geoportal/?datasetId=landsd_rcd_1637211194312_35158) and OpenStreetMap. `scripts/supplement_cuhk_names.py` matches Lands Department names to the base campus snapshots. For Cheung Sha Wan, `scripts/prepare_csw_buildings.py` also generates cleaned labels for the base and supplementary footprints using Lands Department names, mapped OSM names and addresses, or descriptive labels based on nearby mapped streets. Run it with `--name-report /path/to/report.csv` to audit replacements. Source: CSDI Portal, Lands Department, Government of the Hong Kong SAR. © Government of the Hong Kong SAR and the relevant organisations. Subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC); OSM data carries the ODbL attribution above.
- Cheung Sha Wan MTR station locations come from OpenStreetMap nodes (ODbL) and each station links to the official MTR street map PDF for its station code ([example: Cheung Sha Wan](https://www.mtr.com.hk/archive/en/services/maps/csw.pdf)).

## Bus stops

The CUHK, HKSTP and Cheung Sha Wan bus stop and interchange snapshots (`public/data/cuhk-bus.json`, `public/data/hkstp-bus.json`, `public/data/csw-bus.json`) are extracted from the same OpenStreetMap areas as the campus snapshots with `scripts/scrape_bus_stops.py`, so they carry the ODbL attribution above. Each stop records its OSM identifier, mapped routes and descriptive tags. Timetables and real-time arrivals are not included.

### CUHK campus shuttle routes

The CUHK snapshot additionally merges the campus shuttle network of the CUHK Transport Unit as compiled by [AnsonCheng03/CUBus](https://github.com/AnsonCheng03/CUBus) (`src/initDatas/Route.json`, `gps.json`, `translation.json`). CUBus publishes no license; only factual station locations, platform directions and route numbers are used, merged into OSM stops via `scripts/supplement_cuhk_bus.py`. Direction-variant route IDs (a trailing `#` in the source) are folded into their base route without discarding their platform direction. Stop names and coordinates remain untouched OSM data; official provenance is recorded per stop as `official` and at snapshot level as `officialSource`/`officialCheckedAt`.

## Canteens and food places

The CUHK and HKSTP canteen and food place snapshots (`public/data/cuhk-food.json`, `public/data/hkstp-food.json`) are extracted from the same OpenStreetMap areas with `scripts/scrape_cuhk_food.py`, so they carry the ODbL attribution above. Each place records its OSM identifier, food amenity kind and descriptive tags (cuisine, opening hours, takeaway, outdoor seating, operator, brand, wheelchair, level). The New Asia College print sheet marks the college canteens and the Pavilion of Harmony (合一亭, OSM way/230177223); the view description printed there is derived from Wikimedia Commons photographs of the pavilion ("Pavilion of Harmony 201607.jpg", © Wpcpey, CC BY 4.0; "HK CUHK ... 天人合一 Infinity edge pool ... ZR2 09.jpg", © Zhim woods Tian, CC BY-SA 4.0). Opening hours and access details are mapper-entered, not live data; verify on site.

## Traffic cameras

Real-time traffic cameras around CUHK and HKSTP (`public/data/td-cctv.json`) use the Transport Department [Traffic snapshot images](https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images) dataset on DATA.GOV.HK. The location snapshot is generated by `scripts/scrape_td_cctv.py` from the department's camera-location lists (camera keys, names, districts and coordinates). The live 320 × 240 JPEG snapshots shown in the app are requested by your browser directly from `https://tdcctv.data.one.gov.hk/<KEY>.JPG`; they are © Transport Department, Government of the Hong Kong SAR, and are subject to the [DATA.GOV.HK Terms of Use](https://data.gov.hk/en/terms-and-conditions). Images are provided for traffic-information reference; the department may suspend dissemination at any time, and no snapshot imagery is stored in this repository.

## MTR station indoor map

The indoor map of University Station (`public/data/cuhk-mtr-indoor.json`) comes from the Lands Department [3D Indoor MTR Station Map](https://portal.csdi.gov.hk/csdi-webpage/apidoc/3d-indoor-mtr-station-map) on the CSDI Portal, retrieved with `scripts/scrape_mtr_indoor.py`. Map from Lands Department. © Government of the Hong Kong SAR and the relevant organisations. The source and snapshot are subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC). It is a static snapshot of station levels, units, openings, amenities and occupants, not live data.

## CUHK indoor floor plans

`public/data/cuhk-indoor.json` is a static snapshot of the indoor floor plans published by the [CUHK Library](https://www.lib.cuhk.edu.hk/en/floorplan/), retrieved with `scripts/scrape_cuhk_indoor.py` from the Mapxus-powered floor-plan viewer. It covers the ten CUHK indoor venues available there (University Library — including Lee Quo Wei Law Library — Graduate Law Centre Legal Resources Centre, Elisabeth Luce Moore Library, Ch'ien Mu Library, Wu Chung Library, Architecture Library, Li Ping Medical Library, The Learning Commons, Yasumoto International Academic Park and Pommerenke Student Centre) with per-floor slabs, rooms and fixtures, gates, and labelled places.

Indoor geometry, labels and points of interest are **© Mapxus and The Chinese University of Hong Kong**. The snapshot is included for display within this project only; it is not openly licensed like the OpenStreetMap data above. Consult Mapxus and CUHK before any other use or redistribution.

The tactile sheets (`*-tactile.svg`) and tactile plates (`*-tactile.stl`) offered by the indoor plan viewer are derived artifacts generated in the browser from these two indoor snapshots, and inherit their display-only licensing. Braille on them is UEB grade 1 transcribing sheet titles and feature numbers; no braille source data is used.

## Student hostels

`public/data/cuhk-hostels.json` audits the student hostels of the nine CUHK colleges against their official hostel pages with `scripts/scrape_cuhk_hostels.py`. Only factual directory data is used (hostel names, place counts, published capacity statements); each college entry records its source page and check time, and every scrape re-verifies that the recorded names and figures still appear on the official pages. Hostel names and place counts are © The Chinese University of Hong Kong and its colleges.

`scripts/supplement_cuhk_hostels.py` applies the audit to `public/data/cuhk.json` as dormitory categories and location notes on the existing OpenStreetMap features, which keep the ODbL attribution above. Where a college's hostel blocks are not separately mapped in OpenStreetMap (Wu Yee Sun East/West Block, Morningside's Tower Block), the college feature carries a locationNote instead of invented geometry.

## Visual impairment heat map

`public/data/vi-hk.json` is generated by `scripts/prepare_vi_hk.py` from two published official sources: C&SD [Special Topics Report No. 63](https://www.censtatd.gov.hk/en/EIndexbySubject.html?pcode=C0000055&scode=380) (persons with disabilities and chronic diseases, December 2021) and the [2021 Population Census District Profiles](https://www.census2021.gov.hk/en/district_profiles.html) (Table E2021I), both © Census and Statistics Department, Government of the Hong Kong SAR, and subject to the [DATA.GOV.HK Terms of Use](https://data.gov.hk/en/terms-and-conditions). District boundaries come from the [CSDI 2021 Census district dataset](https://portal.csdi.gov.hk/csdi-webpage/dataset/censtatd_rcd_1635932856094_19982) under the same terms. Organisation names and addresses are factual directory data from each organisation's official website and the Social Welfare Department's list of social and recreational centres for persons with disabilities; study findings quote point-in-time published reports with links in the data itself.
