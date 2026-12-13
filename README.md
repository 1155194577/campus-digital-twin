# meshPotato and Campus Atlas

A Next.js technology showcase for meshPotato, with a Three.js geographic digital twin for Hong Kong Science Park (HKSTP) and The Chinese University of Hong Kong (CUHK).

- `/` is the static company showcase. Project imagery is served locally, with attribution for OpenStreetMap-derived previews.
- `/explore` opens Campus Atlas. Existing root links that encode a campus, selected place, or walking plan continue to open the viewer.

The Sustainability section uses the [United Nations’ goal icons](https://sdgs.un.org/goals) for informational purposes under the [UN icon usage guidelines](https://www.un.org/sustainabledevelopment/news/communications-material/).

## Run

Requires Node.js 20.9+ and npm. On the Devin VM, first run `. /home/ubuntu/.nvm/nvm.sh`.

```sh
npm install
npm run dev
```

Open http://localhost:3000. Production: `npm run build && npm start`.

```sh
npm run typecheck
npm run lint
npm run build
```

No API keys, database, backend service or pre-commit hooks are required.

## Features

- Real OpenStreetMap building footprints, roads, green spaces and water.
- HKSTP, CUHK and Cheung Sha Wan campus switching, plus a combined HKSTP + CUHK view that joins both snapshots on one ground, with bilingual building-name search and inspection.
- CUHK course timetable by date, Hong Kong time, and building or venue, with mapped buildings highlighted.
- A shareable walking-plan estimate using selected features or map points. The mapped path can include steps or crossings, and is not accessibility-verified.
- Map-style navigation: drag to pan, right-drag or two fingers to rotate, zoom toward the cursor, double-click or double-tap to zoom in, and animated focus, reset and top-down transitions.
- Side-by-side comparison with the full-detail HKSTP and CUHK tactile STLs, north up at the same geographic extent.
- Local STL and self-contained GLB viewing, with a 50 MB file limit.
- GeoJSON export and responsive building directory.
- Prepare a tactile map for a selected place or walking plan: copy its bounds and a local Touch Mapper command, or download area GeoJSON with any planned endpoints and mapped path.
- Download New Asia College as a print-ready sheet (browser print dialog → Save as PDF): A4 landscape with Chinese building names, on-map braille numbering, a braille legend, roads and open space, plus accessibility devices, bus stops and canteens when those snapshots exist, and a note on the Pavilion of Harmony (合一亭) lookout.
- Indoor plan viewer (CUHK): pick one of the ten mapped library venues or University Station, switch floors, and read rooms, walkways, stairs, lifts, escalators, washrooms, gates and points of interest on a scale-correct per-floor plan.
- Student hostels for all nine CUHK colleges, audited against each college's official website: mapped hostel buildings carry their official place counts when selected.
- A [wind turbine studio](/wind-turbine): a real 2D lattice-Boltzmann (D2Q9) computational fluid dynamics solver running in the browser, simulating a vertical-axis Savonius rotor for sustainable energy. The blades rasterise into the grid every step, moving bounce-back couples them to the flow, and momentum-exchange sampling integrates the shaft torque; the page renders the flow field, sweeps the power coefficient curve Cp(λ), and estimates annual energy from a Rayleigh wind distribution. It is an honest reduced-Reynolds 2D model — it reproduces the wake, self-starting direction and torque ripple, not field-scale absolute Cp.
- A [light mask studio](/light-mask): physically based optical simulation for luminaire design. Rays sample the apparent disk of a spherical Lambertian bulb from the wall, accounting for its solid angle and the angle of incidence. A pierced thin-mask approximation gives penumbrae and spill around the plate. An optimiser scores candidate petal/ring/spiral patterns for symmetry, contrast and coverage, and the winning mask exports as a manifold-checked binary STL (shade plate plus bulb collar) within the 220 × 220 × 250 mm print bed. A wave mode defines the lampshade itself as a cylindrical-coordinate parametric surface — r(θ, z) = R0(z) + A·sin(nθ + kz) on the sinusoidal waist R0(z) = Rbase + B·sin(πz/H) — with live sliders for waist, integer wave count, flute amplitude and helical twist. The studio checks the wall lean against a 45° support-free limit and exports the wavy 3 mm-wall tube with its mounting flange and socket collar as a manifold-checked binary STL. The flange can still need support. A moiré mode nests a second wavy shell at a guaranteed clearance and cuts matching slit lattices whose beat sweeps rotating moiré arms of light onto the wall — projected analytically by marching rays from the bulb's apparent disk through both shells — and the studio lays the parameter panel on the left of the live 3D model, rendered with soft PCF shadow mapping so the point light casts the shade's true shadow pattern.
- A [campus point cloud tile streamer](/point-tiles): the CUHK LiDAR snapshot (3.45 million points, decimated to 1.73 million) converted into an OGC 3D Tiles 1.1 octree with pointcloud2Tiles + entwine2tiles (both Apache-2.0) and streamed with 3d-tiles-renderer (Apache-2.0), so only the tiles in view load, at the detail the camera needs. The tileset keeps its real WGS84 geolocation (ECEF transform at the snapshot centre); the viewer reorients it into a y-up frame around the origin for orbiting. Rebuild `public/tiles/cuhk-3dtiles` from `public/data/cuhk-point-cloud.laz` with `scripts/build_point_tiles.sh` (user-space micromamba, no root).
- An [acoustic metasurface studio](/acoustic-metasurface): orbit the exact printable labyrinth tile and play or scrub through an acoustic pulse in five pressure slices. A 3D finite-difference solver models one repeating tile unit with rigid channel walls and absorbing ends; it does not model diffraction around the edges of a finite tile. The separate 2D solver provides the heat map and frequency-domain transmission spectrum used to compare straight channels and rank designs. The default labyrinth folds a ~91 mm path into a 9 mm panel with ~3% frontal open area in the 2D cross-section. Export a manifold-checked binary STL tile within the 220 × 220 × 250 mm print bed. Neither model accounts for channel losses, print tolerances, or mounting.
- A [Cantonese braille translator](/braille): type Chinese on the left and read Hong Kong Cantonese Braille (粵語點字) on the right. Characters are looked up in a 30,199-entry Jyutping snapshot, converted syllable-by-syllable with the documented initial/rime/tone cells and the entering-tone, j-/w- elision and two-cell minimum rules, and can be copied, downloaded as Unicode braille text, or exported as standard Braille ASCII (.brf) for embossers and refreshable displays. An optional Jyutping interlinear view supports proofreading, and the reference section documents the mapping and its sources.
- A [printing agent](/printing-agent) chat on the landing page: tell it which part of the CUHK campus to print and it builds a real STL in your browser. It resolves the nine colleges (English or Chinese names), University Station, or any named building ("around" widens to the neighbourhood), clips building footprints to the selection, extrudes them onto the Lands Department 5 m terrain over a solid 4 mm base, resizes to your chosen maximum size (80/120/160 mm) within the 220 × 220 × 250 mm K1C build volume, drops structures below a 1.5 mm printable-detail floor, and offers the binary STL for download. When the optional agent backend is configured, a language model streams the conversation and calls the same tools (`list_colleges`, `resolve_selection`, `build_stl`); only the chat text ever leaves the browser — geometry and STL files are built and stay on your device. Without the backend the page falls back to the same deterministic on-device matching. The page is a split view: the chat sits on the left and an interactive 3D preview (`components/print-viewer.tsx`, three.js + OrbitControls + STLLoader) sits on the right — every model the agent builds is parsed in the browser and shown there, rotatable by drag, zoomable by scroll and pannable by right-drag, sized and framed automatically on a ground grid. No account, print-shop connection or file upload is involved. A mic toggle adds voice input: speech is segmented on-device by voice-activity detection, each segment is transcribed by the optional voice backend (`/api/voice/asr`, for example a self-hosted Qwen3-ASR server — audio leaves the browser only while voice mode is on), and replies are read aloud with the browser's speech synthesis, which pauses when you start talking again.
- SQL portal: query the loaded campus snapshots with read-only SQLite in the browser, with example queries and CSV download, including the HKSTP company directory (`hkstp_companies` table).
- Live traffic CCTV around CUHK and HKSTP: a "Traffic cameras" layer with 31 Transport Department cameras on the Tolo Highway, Ma Liu Shui interchange, University Avenue, Tai Po Road and Tate's Cairn Highway approaches, each opening a card with the live snapshot image that refreshes about every two minutes.
- A [visual impairment heat map](/vi-heat) of all 18 Hong Kong districts: modelled district VI estimates, the location of VI service organisations with their official sources, and district-level accessibility findings.

## Data provenance and limitations

The compact snapshots in `public/data` were retrieved from the OpenStreetMap map API. They are a geographic snapshot, **not live sensor data**. Attribution: **© OpenStreetMap contributors**, available under the [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). These derived geographic databases remain subject to ODbL; see [DATA-LICENSE.md](DATA-LICENSE.md).

Buildings without a mapped OSM name in `public/data/cuhk.json` carry names from the Lands Department "Building" open-data dataset, matched by footprint with `scripts/supplement_cuhk_names.py`; see [DATA-LICENSE.md](DATA-LICENSE.md).

Famous campus landmarks that the building/water/road classification skips are appended to `public/data/cuhk.json` by `scripts/supplement_cuhk_landmarks.py` (run it after `prepare_campuses.py`; see [DATA-LICENSE.md](DATA-LICENSE.md)): the New Asia and United College water towers 君子塔 and 淑女塔 (rendered from their real Lands Department photogrammetric meshes in the Real appearance), the Gate of Wisdom 仲門 on the Beacon in front of the University Library, the Shaw College sign sculpture nicknamed Woman's Leg 女人腳, the Sir Charles Kao statue 高錕銅像 by the Ho Sin-Hang Engineering Building podium, and the New Asia Concourse 圓形廣場 amphitheatre, mapped as a low plaza platform from its OpenStreetMap square polygon.

Student hostels for the nine CUHK colleges are audited in `public/data/cuhk-hostels.json` by `scripts/scrape_cuhk_hostels.py` from the colleges' official hostel pages (hostel names, place counts and source page per college; each scrape re-verifies the pages). `scripts/supplement_cuhk_hostels.py` applies the audit to `public/data/cuhk.json`: the C.W. Chu College premises are a dormitory, and mapped hostel buildings carry their official place counts as location notes shown in the building panel. The Wu Yee Sun East/West hostel blocks and Morningside's Tower Block are not separately mapped in OpenStreetMap (Morningside's Maurice R. Greenberg Building is mapped), so their college features carry a hostel locationNote instead; 如日坊 House of Sunny Living and Shaw College's Wen Lan Tang 文瀾堂 are non-hostel college facilities buildings. See [DATA-LICENSE.md](DATA-LICENSE.md).

`public/data/cuhk-indoor.json` is a snapshot of the CUHK Library indoor floor plans (per-floor rooms, gates and places for ten CUHK indoor venues), scraped by `scripts/scrape_cuhk_indoor.py` from the Mapxus-powered library viewer. Indoor geometry and labels are © Mapxus / The Chinese University of Hong Kong; see [DATA-LICENSE.md](DATA-LICENSE.md).

| Snapshot | WGS84 bounds (west, south, east, north) |
| --- | --- |
| HKSTP | 114.205, 22.421, 114.216, 22.431 |
| CUHK | 114.198, 22.410, 114.21515, 22.42845 |

The bounds include surrounding buildings. The snapshot has no terrain or slope model. Building heights use mapped height values, or levels × 3.5 m, or a 14 m default; inferred values are labeled. Complex stitched multipolygon outer rings and polygon holes are not reconstructed. The walking planner uses OSM ways that are plausibly walkable and shares a graph junction only where the ways share an OSM node. It does not verify endpoint connections, crossings, current access, or accessibility. This is not a survey-grade, structural or navigation system.

Accessibility devices mapped around CUHK (lifts, escalators, accessible toilets and entrances, tactile crossings and kerbs) are shown on the map from `public/data/cuhk-accessibility.json`, extracted from the same OSM snapshot by `scripts/scrape_cuhk_accessibility.py`. Ramps with community-reported working/broken status come from [Access5yee 伍易上斜](https://fypwys.web.app/), a CUHK student accessibility project, merged by `scripts/scrape_access5yee.py`. Refreshing OSM preserves the existing Access5yee reports and their provenance; run `scripts/scrape_access5yee.py` to refresh the community reports separately. These are mapper-contributed data, not surveyed accessibility information; verify on site before relying on them.

In the CUHK or HKSTP explorer, enable **Pedestrian network** to see mapped connections and stairs in either view. Use **Plan route** to select points and optionally avoid mapped stairs. The SQL portal exposes `pedestrian_nodes` and `pedestrian_edges` for these two campuses.

Rebuild the pedestrian snapshots with `python3 scripts/prepare_pedestrian_graphs.py` after refreshing campus data. Nodes use OSM IDs and local `[x,z]` meters (east/south) relative to each snapshot's center. Each edge is bidirectional, stores its source way and horizontal length, and has a signed DTM ground grade in the stored node order when both elevations are in bounds. These estimates are not the slope of bridges, ramps, stairs or indoor routes, and do not influence routing. Crossing and tactile tags and exact-ID CUHK lift/escalator matches are included where mapped; separately reported ramps and lifts do not create inferred connections. Components are numbered largest first; unmapped joins are not fabricated.

The indoor map of University Station (`public/data/cuhk-mtr-indoor.json`) is a static snapshot from the Lands Department 3D Indoor MTR Station Map, retrieved by `scripts/scrape_mtr_indoor.py`. Map from Lands Department, © Government of the Hong Kong SAR, subject to the [CSDI terms](https://portal.csdi.gov.hk/csdi-webpage/doc/TNC); see [DATA-LICENSE.md](DATA-LICENSE.md).

CUHK and HKSTP bus stops and interchanges (`public/data/cuhk-bus.json`, `public/data/hkstp-bus.json`) come from the same OpenStreetMap snapshot areas, extracted by `scripts/scrape_bus_stops.py` with the ODbL attribution above. They include mapped routes, operators and stop facilities, not live arrival data. For CUHK, the 23 campus shuttle stations and their route sets are cross-checked against the CUHK Transport Unit network compiled by [AnsonCheng03/CUBus](https://github.com/AnsonCheng03/CUBus). Matches are within 30 m and use the mapped platform direction where available; routes without a verified platform are shown separately as station routes. Provenance is recorded per stop as `official` and at snapshot level as `officialSource`/`officialCheckedAt`. To regenerate the shuttle data, run `python3 scripts/supplement_cuhk_bus.py <snapshot.json>` on the OSM-only CUHK snapshot produced by the scraper.

Buildings without a mapped name are shown with an honest category label ("Village house", "Shelter", "Mapped building") instead of a fabricated name. A second naming pass against the Lands Department CSDI `csdi:Building` dataset and a refreshed OpenStreetMap extract found no further names: the remaining unnamed footprints are village houses and minor structures (shelters, kiosks, grandstands) that both sources leave unnamed, and CSDI and OpenStreetMap footprints disagree too much for reliable overlap matching (verified same-building pairs overlap by 26–76%). The New Asia College print sheet therefore lists named buildings only.

CUHK and HKSTP canteens, restaurants, cafés and other food places (`public/data/cuhk-food.json`, `public/data/hkstp-food.json`) are extracted from the same OpenStreetMap snapshot areas by `scripts/scrape_cuhk_food.py` with the ODbL attribution above. Each place records its OSM identifier, kind (restaurant, fast food, café, food court, bar, pub, ice cream) and descriptive tags such as cuisine, opening hours, takeaway and wheelchair access; opening hours are mapper-entered and may change. The New Asia College print sheet also marks the college canteens and the Pavilion of Harmony (合一亭, OSM way/230177223) lookout, whose view description was derived from Wikimedia Commons photos (CC BY 4.0 / CC BY-SA 4.0, credited on the sheet).

Real-time traffic cameras around CUHK and HKSTP (`public/data/td-cctv.json`) come from the Transport Department "Traffic snapshot images" open dataset on DATA.GOV.HK, extracted by `scripts/scrape_td_cctv.py`. The snapshot stores only camera locations and names (English and Traditional Chinese) for the 31 cameras within ~500 m of the two campus bounding boxes; the live 320 × 240 JPEG snapshots are fetched by your browser directly from `tdcctv.data.one.gov.hk` and refresh about every two minutes. Availability follows the Transport Department's dissemination service; if a camera image cannot be loaded, the rest of the map is unaffected. See [DATA-LICENSE.md](DATA-LICENSE.md).

The braille dictionary (`public/data/braille-dictionary.json`) is a standalone resource for New Asia College building names and shared campus terms; the app does not load it. It maps English labels to Traditional Chinese and uncontracted UEB braille. Run `node scripts/build_braille_dictionary.mjs` to regenerate it; `scripts/braille-dictionary.test.mjs` compares the entries, rule descriptions and audit metadata against the generated values. Braille transcribes the English label, not the Traditional Chinese name, which is provided for visual reference. Building names come from the OpenStreetMap snapshot under the ODbL attribution above.

The Cantonese braille translator (`/braille`) uses `lib/cantonese-braille.ts` with readings from `public/data/cantonese-jyutping.json`, a committed snapshot of the [to-jyutping](https://www.npmjs.com/package/to-jyutping) dictionary (BSD-2-Clause, Cantonese Computational Linguistics Infrastructure Development Workgroup) reduced to one first-choice reading per character, including simplified forms and extension-plane characters. Regenerate it with `node scripts/build_cantonese_braille_dict.mjs`; `scripts/cantonese-braille.test.mjs` checks the syllable cells against published examples (學 hok6 = ⠓⠻⠄ = machine code `h]'`), the four documented Jyutping→braille differences, every dictionary entry and the page wiring. Because readings are per-character first choices, 多音字 and colloquial tone changes (變調) can require manual correction; proofread before embossing.

When CUHK labels change, refresh the bundled Chinese webfont with FontTools: download [Noto Sans TC 2.004](https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/Variable/TTF/Subset/NotoSansTC-VF.ttf) and run `python scripts/prepare_na_print_font.py NotoSansTC-VF.ttf`. The subset retains existing glyphs and adds the characters used by the CUHK building names and print sheet, so those labels render in the map details card and the PDF without installed Chinese fonts.

Unit tests (Node.js 22.18+): `node --test scripts/*.test.mjs`.

To refresh snapshots, download the XML extracts, then run:

```sh
curl -fL 'https://api.openstreetmap.org/api/0.6/map?bbox=114.205,22.421,114.216,22.431' -o hkstp.osm
curl -fL 'https://api.openstreetmap.org/api/0.6/map?bbox=114.198,22.410,114.21515,22.42845' -o cuhk.osm
curl -fL 'https://api.openstreetmap.org/api/0.6/map?bbox=114.136,22.331,114.158,22.344' -o csw.osm
python3 scripts/prepare_campuses.py hkstp.osm cuhk.osm csw.osm
```

Surveyed Lands Department values (iB1000) win, followed by OSM-tagged `height` or `building:levels`, DSM samples, and storey-count defaults. Run `python3 scripts/refresh_osm_heights.py` to re-check the live OSM API for new height tags. It leaves names and geometry alone, skips features with LandsD or DSM provenance, and rewrites a snapshot only when a height or level changes. If you use `--cache DIR`, also pass `--refresh-cache` to fetch fresh XML instead of reusing the saved extracts.

The Cheung Sha Wan snapshot (`public/data/csw.json`, bbox 114.136, 22.331, 114.158, 22.344) covers Cheung Sha Wan station through Un Chau Estate and Lai Chi Kok to Mei Foo. It includes 5 m terrain, 0.55 m aerial imagery, photo-textured Lands Department building meshes, OSM bus stops, and three MTR stations with 20 mapped iB1000 exits. The iB1000 Building layer supplements the OSM snapshot with missing blocks, podiums, wings and surveyed heights. In **Real** mode, buildings without a usable model keep their extruded footprints and aerial-photo roofs. A taller, partial model can render above the fallback without making the whole podium disappear. See [DATA-LICENSE.md](DATA-LICENSE.md) for sources, regeneration, and estimated-height fallbacks. The snapshot is not part of the combined view and has no accessibility or indoor snapshots yet.

Local 3D files are processed in the browser and never uploaded. Models are normalized to fit the viewer; display scale is not a physical measurement. GLBs must embed their resources; external-resource loading is blocked. The existing [map-generation](https://github.com/1155194577/py-touch-mapper-hk) and [3D-print](https://github.com/1155194577/3d-print) projects are linked for context, not connected as services.

### Indoor plan viewer

The **Indoor plan** button (CUHK only) opens a per-floor viewer over the two indoor snapshots already in `public/data`: the ten Mapxus-sourced library venues and the Lands Department University Station indoor map. Venues are normalized into a common shape model (floor slabs, unit polygons, gate segments and point places), grouped by level ordinal, and projected to local metres with the same equirectangular formula as the 3D scene, so plan dimensions are scale-correct (the footer shows the floor's extent in metres). The legend explains the category colors and dashed gate lines. Hover or tap a named place, or use the **Room or amenity** selector to read its name and highlight it. Coverage is limited to the venues those sources have digitized — most CUHK buildings have no indoor data — and the plans are static snapshots, not live occupancy.

Every drawable floor of every indoor venue also has a **tactile version**, built in the browser by `lib/indoor-tactile.ts`. **Tactile sheet (SVG)** downloads an A4 landscape sheet (297 × 210 mm) with the floor drawn in black strokes, shaped symbols for lifts and escalators (■), stairs (▲), washrooms (●) and entrances (◆), a braille title, and numbered badges and legend entries for up to 44 features. **Tactile plate (STL)** downloads a single Z-up solid in millimetres, sized to the floor's proportions within the 220 × 220 × 250 mm K1C build volume. It uses a 3 mm base with raised outline walls (2 mm), unit walls (1 mm), gate ridges (1.6 mm), symbol posts, and up to 80 braille feature numbers, sampled on a grid no coarser than 0.25 mm. The sheet and plate share their feature numbering with the complete on-screen list. Both artifacts are generated from the same indoor snapshots as the on-screen plan and are not surveyed accessibility data. Braille is UEB grade 1 for the sheet title and feature numbers.

After refreshing the indoor snapshots, check the bundled Chinese glyphs with `python scripts/prepare_indoor_plan_font.py --check` (requires FontTools). To refresh the subset, download [Noto Sans CJK TC Regular 2.004](https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTF/TraditionalChinese/NotoSansCJKtc-Regular.otf) and run `python scripts/prepare_indoor_plan_font.py --source NotoSansCJKtc-Regular.otf`. Both font subsets use the license in `public/fonts/na-print-chinese-OFL.txt`.

### Campus terrain elevation

The `/explore` map starts flat. Turn on **Terrain elevation** to view HKSTP or CUHK on the Hong Kong Lands Department's [5 m Digital Terrain Model](https://data.gov.hk/en-data/dataset/hk-landsd-openmap-5m-grid-dtm). Elevations are in metres above Hong Kong Principal Datum and are shown without vertical exaggeration. The DTM has a stated vertical accuracy of ±5 m at 90% confidence and can include elevated roads, bridges and vegetation. Building dimensions are still from OpenStreetMap or estimated; building foundations, roads and paths are placed using the terrain, not surveyed feature elevations.

Elevation data: Lands Department, Government of the Hong Kong Special Administrative Region, via DATA.GOV.HK. © Government of the Hong Kong Special Administrative Region and the relevant organisations. Licensed under the [DATA.GOV.HK Terms of Use](https://data.gov.hk/en/terms-and-conditions); see [DATA-LICENSE.md](DATA-LICENSE.md).

The app downloads only its bundled campus grid on demand. To regenerate, download [the official LandsD ZIP](https://www.landsd.gov.hk/landsd_psi_data/SMO/data/Whole_HK_DTM_5m.zip), install NumPy 2.2.6 and pyproj 3.7.1 in a Python environment, then run:

```sh
python scripts/prepare_terrain.py /path/to/Whole_HK_DTM_5m.zip
```

The script resamples Hong Kong 1980 Grid (EPSG:2326) data to the campus map's local coordinates at about 5 m spacing and writes signed little-endian decimetres, row-major from the north-west corner. The grids are 228 × 224 (102,144 bytes) for HKSTP, 354 × 412 (291,696 bytes) for CUHK, and 372 × 469 (348,936 bytes) for the combined view, which covers the union of both snapshot bounds (114.198, 22.410, 114.216, 22.431).

In HKSTP, CUHK, the combined view and Cheung Sha Wan, **LiDAR surface points** turns on the aerial photo and terrain and adds a 1 m point grid coloured from the photo. Switch off **Buildings** to see the sampled rooftops without the Lands Department meshes. The points come from CEDD's public 2020 LiDAR-derived surface model, not raw returns, and the 2025 aerial photo can show changes since the survey. The Lands Department iB1000 Building layer and 2020 LiDAR DSM also supplement missing building footprints, podiums and roof heights across all campuses. See [DATA-LICENSE.md](DATA-LICENSE.md) for attribution and regeneration.

### CUHK course timetable

The timetable uses the [November 2026 CUHK course-data snapshot](https://github.com/cutopia-labs/cuhk-course-data/tree/427933d410e071917791b246fe1a17012e481e93). It is not a live feed. The generated file contains only course codes and titles, terms, sections, venues, and dated meeting times; unscheduled meetings and those without a venue are omitted. Unmatched venues remain searchable without a building highlight.

To regenerate `public/data/cuhk-timetable.json`, check out the linked commit in a separate directory and run:

```sh
python3 scripts/prepare_cuhk_timetable.py /path/to/cuhk-course-data
```

The source lists dates at section level. The conversion associates dates with meetings by weekday; it cannot distinguish different dates for two meetings of the same section and weekday. If a source entry lists a date range, it is expanded on the listed weekday(s). Verify rooms and dates with CUHK before relying on the timetable.

### Visual impairment heat map

The [VI heat map](/vi-heat) page draws an SVG choropleth of the 18 District Council districts (boundaries from the CSDI 2021 Census district dataset, simplified by `scripts/simplify_hk_districts.py`) with the estimated number of persons with seeing difficulty per district and the location of curated VI service organisations (each with its official source). District figures are **model estimates, not survey data**: no government publishes district-level VI counts. `scripts/prepare_vi_hk.py` applies age-band prevalence from C&SD Special Topics Report No. 63 (persons with seeing difficulty, 2020 estimate) to the 2021 Census district age bands, then rescales within the report's five published broad areas of residence so those published totals are preserved exactly. The published area figures sum to 199,500 against the 199,600 headline (rounding in the publication); the model preserves the area totals. Report No. 63 covers persons residing in domestic households and residential institutions. Organisation markers are placed at district representative points, not geocoded addresses. Mall and infrastructure findings (the HK Society for Rehabilitation's 2024 26-mall survey, the D·PARK tactile-guide-path case, the Blind Union x Mapxus CityGeni app) are point-in-time studies with source links, not a district accessibility score. Retina Hong Kong is excluded because its website could not be verified during data collection.

### Rain and the sponge campus 海綿城市

The [sponge campus](/sponge) page turns the same terrain and building snapshots into a 海綿城市 (sponge city) view of CUHK, computed entirely in the browser by `lib/sponge-city.ts`. A D8 flow model on the Lands Department 5 m DTM draws runoff channels (wider where the contributing area is larger) and ponding candidates (interior terrain sinks that collect water from ≥60 cells ≈ 0.15 ha, with sea-level harbour cells excluded). Rainfall figures use the Hong Kong Observatory 1991–2020 climate normal of 2,431.2 mm/year measured at the Observatory Headquarters: roof-harvest estimates are roof area × rainfall × an explicit 85% collection efficiency (first-flush and losses), ranked per building and aggregated per college via the same college-region mapping as the scene. Roof overlaps are attributed to the larger footprint first and counted only once. The surface-mix bar clips mapped OSM polygons and strips along road centerlines to the campus frame before summing their areas. The strips use assumed widths of 2, 5 or 8 m by road category; unclassified surfaces are not measured and non-roof features can overlap. All figures are model estimates for orientation, not hydraulic design: real flooding depends on drains the model cannot see, and Sha Tin receives somewhat less rain than the Observatory normal. Framing follows DSD's blue-green infrastructure 藍綠建設 practice.

### SQL portal

The SQL portal (Explore campus → "SQL portal" button) sends one read-only `SELECT` or `WITH` query per request to `/api/sql`. The Worker queries the selected campus's public snapshots in the dedicated `campus-digital-twin-sql` D1 database: `buildings`, `food_places`, `bus_stops`, `accessibility_devices`, `hkstp_companies`, `campus`, and the pedestrian tables where available. No other database should be bound to this public endpoint. It returns at most 500 rows and stops waiting for a response after four seconds; results can be downloaded as CSV.

The `hkstp_companies` table holds the HKSTP company directory (company name, technology clusters and profile link), scraped by `scripts/scrape_hkstp_companies.py` from the [HKSTP directory](https://www.hkstp.org/en/directory) search API into `public/data/hkstp-companies.json`. It is a static snapshot, not live data: park membership changes over time; re-run the scraper to refresh it. See [DATA-LICENSE.md](DATA-LICENSE.md).

When the endpoint is unavailable, the portal rebuilds the database in the browser using [sql.js](https://sql.js.org/) and the same snapshots. The Worker continues to serve `/sql-wasm.wasm` and `/data/hkstp-companies.json` from R2 for this fallback and existing data consumers. The portal does not use Postgres.

Generate a fresh D1 seed from the committed snapshots with Node.js 22.18+:

```sh
node scripts/export-campus-sql.mjs > "$HOME/campus-digital-twin-sql.seed.sql"
npx --yes wrangler@4.167.0 d1 execute campus-digital-twin-sql --local --file "$HOME/campus-digital-twin-sql.seed.sql"
```

Use the same command with `--remote` in place of `--local` to refresh the deployed database (requires D1 write access). The seed replaces the rows in the dedicated campus tables; it does not read or write any external database. Seed D1 before deploying the Worker and refresh D1 whenever the source snapshots change.

### MCP server

The Cloudflare Worker (`worker/agent.ts` → `lib/mcp-server.ts`) exposes a read-only **Streamable HTTP MCP server** at `/mcp` and `/api/mcp` (`https://campus-digital-twin.1155194577.workers.dev/api/mcp`). It serves all datasets in `public/data/` via 14 query tools (`list_datasets`, `list_campuses`, `search_buildings`, `get_building`, `search_food`, `search_bus_stops`, `search_accessibility`, `search_hkstp_companies`, `query_cuhk_hostels`, `query_cuhk_timetable`, `query_indoor_maps`, `query_pedestrian_graph`, `get_terrain_elevation`, `query_hk_datasets`) and MCP resources (`campus-twin://datasets`, `campus-twin://data/{filename}`), with direct download URLs for point clouds, 3D GLB models, terrain grids, and aerial orthophotos.

```json
{
  "mcpServers": {
    "campus-digital-twin": {
      "url": "https://campus-digital-twin.1155194577.workers.dev/api/mcp"
    }
  }
}
```

### Tactile print references

**Compare print** uses images rendered from the [full-detail, slicer-checked Touch Mapper STLs](https://app.devin.ai/sessions/1a5ad4ae3862445fadd972f9d076d408), not the separate named-roads-only exports. The campus panel is clipped to the original generation bounds; outlines and paths can differ because it uses a separate OSM snapshot and does not simulate print relief.

| Reference | Print scale | Generation bounds (west, south, east, north) |
| --- | --- | --- |
| HKSTP | 1:4,000 | 114.20745, 22.4228, 114.2151, 22.42955 |
| CUHK | 1:9,500 | 114.1987, 22.41165, 114.21515, 22.42845 |

To regenerate an image, run `python scripts/render_tactile_reference.py map.stl public/data/<campus>-print.webp` with NumPy and Pillow installed. The site serves the reference images, not the printable files.

## Render the landing-page flyover

Run the site with `npm run dev`, then run `node scripts/render-flyover.mjs` with Node.js 22+, FFmpeg (H.264, VP9 and WebP), and a WebGL-enabled Chrome with remote debugging enabled. The script connects to `CHROME_CDP` (default `http://localhost:29229`) and captures `FLYOVER_ORIGIN` (default `http://localhost:3000`). It writes the two video formats and poster to `public/showcase/`. Set `FLYOVER_STILLS` to a directory to capture review images instead of encoding the film.

## Deploy on Vercel

Import this repository, choose the **Next.js** framework preset, and use the default install/build settings. No environment variables are needed. The initial production deployment may be created from the implementation branch while its PR remains open; merging the PR can then make `main` the ongoing production source.

Vercel deployments exclude GLB models, terrain and LiDAR binaries, LAZ downloads, aerial WebP images, the landing-page flyover videos, and the two SQL portal files above. Requests for those paths are proxied to `https://johnny-co.tech` so Vercel previews use the deployed data without making cross-origin browser requests. Leave Vercel's default system environment variables enabled: `VERCEL=1` enables the proxy and removes these files from the Git build's public folder. For an asset added or updated on a branch, the preview uses the version currently served by the production Worker until the corresponding R2 object is uploaded.

## Deploy on Cloudflare Workers

The Cloudflare deployment serves the static site and runs the optional chat proxy in a Worker. With Node.js 22.12 or newer:

```sh
npm ci
npm run cf-build
node scripts/upload-assets-r2.mjs --local
npm run preview
```

Open http://localhost:8787. The Cloudflare build exports to `out/` and omits the R2 files listed above. Wrangler preview reads those files from its local R2 bucket; rerun the local upload when any of them change. Ordinary `npm run dev` still serves the committed copies from `public/` without R2. Run `npm run cf-build` again before previewing or deploying any changes.

### Provision the R2 bucket before deploying

Enable R2 in the Cloudflare account and create a private bucket named `campus-digital-twin-assets`. A token with Workers access alone may not be able to create the bucket or upload objects; use the account dashboard to create it, or run the following with a token granted the necessary R2 permissions:

```sh
npx --yes wrangler@4.167.0 r2 bucket create campus-digital-twin-assets
node scripts/upload-assets-r2.mjs --dry-run
node scripts/upload-assets-r2.mjs --remote
```

Seed the bucket **before merging** this change because pushes to `main` deploy automatically. Upload again whenever the migrated files change; deployments do not upload them. The Worker reads the private bucket through its `LARGE_ASSETS` binding and serves the existing URLs, including MCP downloads and terrain lookups. No public bucket, DNS changes, or bucket CORS rule is required. For a different hosting setup, `NEXT_PUBLIC_ASSET_BASE_URL` can optionally point browser requests at an asset origin serving the same paths (set it at build time, without `/data`); cross-origin hosts must allow public GET/HEAD requests with CORS, as the Worker does.

The `worker/agent.ts` script exposes `POST /api/agent`, a streaming proxy to the Mistral chat-completions API (fixed model, forced streaming, 256 KiB body cap, no conversation logging). The Worker requires a matching `Origin` header to block cross-site browser requests; this is not authentication or rate limiting. To enable chat, set `MISTRAL_API_KEY` as a Worker secret with `npx wrangler secret put MISTRAL_API_KEY`. For public deployments, configure a rate limit on this route or a provider usage limit before enabling it. Without the secret the endpoint answers 503 and the printing agent falls back to deterministic on-device matching.

To enable production deployment, make sure the target account has a `workers.dev` subdomain, then add `CLOUDFLARE_API_TOKEN` (with Workers Scripts Edit permission on the target account) and `CLOUDFLARE_ACCOUNT_ID` as GitHub Actions secrets. The **Deploy to Cloudflare** workflow deploys on pushes to `main` and can also be run manually from `main` after the secrets are set. It skips deployment if either secret is missing. For a manual CLI deploy, set the same values in your shell environment, then run `npm run cf-build && npm run deploy`.
