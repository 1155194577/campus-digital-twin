export type DatasetCategory =
  | "campuses"
  | "buildings_supplement"
  | "food"
  | "transit"
  | "accessibility"
  | "companies"
  | "hostels"
  | "timetable"
  | "indoor"
  | "pedestrian_graph"
  | "cctv"
  | "visual_impairment"
  | "braille"
  | "terrain"
  | "point_clouds"
  | "3d_models"
  | "aerial_imagery";

export type DatasetEntry = {
  filename: string;
  category: DatasetCategory;
  campus: "cuhk" | "hkstp" | "csw" | "combined" | "hk";
  format: "json" | "geojson" | "bin" | "laz" | "glb" | "webp" | "txt";
  description: string;
  license: string;
  recommendedTool: string;
  readableAsResource: boolean;
};

const OSM_LICENSE = "ODbL 1.0 (© OpenStreetMap contributors)";
const CSDI_LICENSE = "CSDI Portal Terms (© Government of the HKSAR, LandsD)";
const DATAGOV_LICENSE = "DATA.GOV.HK Terms (© Government of the HKSAR)";

export const MCP_DATASETS: readonly DatasetEntry[] = [
  // Campus base snapshots
  {
    filename: "cuhk.json",
    category: "campuses",
    campus: "cuhk",
    format: "json",
    description: "CUHK campus 3D map snapshot: buildings, roads, parks, water, coastline, walkDetails.",
    license: OSM_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },
  {
    filename: "hkstp.json",
    category: "campuses",
    campus: "hkstp",
    format: "json",
    description: "HKSTP campus 3D map snapshot: buildings, roads, parks, water, coastline, walkDetails.",
    license: OSM_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },
  {
    filename: "csw.json",
    category: "campuses",
    campus: "csw",
    format: "json",
    description: "Cheung Sha Wan 3D map snapshot: buildings, roads, parks, water, walkDetails.",
    license: OSM_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },

  // LandsD iB1000 supplementary building footprints & heights
  {
    filename: "cuhk-buildings.json",
    category: "buildings_supplement",
    campus: "cuhk",
    format: "json",
    description: "LandsD iB1000 supplementary building footprints and roof-to-base heights for CUHK.",
    license: CSDI_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },
  {
    filename: "hkstp-buildings.json",
    category: "buildings_supplement",
    campus: "hkstp",
    format: "json",
    description: "LandsD iB1000 supplementary building footprints and roof-to-base heights for HKSTP.",
    license: CSDI_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },
  {
    filename: "csw-buildings.json",
    category: "buildings_supplement",
    campus: "csw",
    format: "json",
    description: "LandsD iB1000 supplementary building footprints, heights, and cleaned labels for Cheung Sha Wan.",
    license: CSDI_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },
  {
    filename: "combined-buildings.json",
    category: "buildings_supplement",
    campus: "combined",
    format: "json",
    description: "LandsD iB1000 supplementary building footprints and heights for the combined CUHK + HKSTP view.",
    license: CSDI_LICENSE,
    recommendedTool: "search_buildings",
    readableAsResource: true,
  },

  // Food places
  {
    filename: "cuhk-food.json",
    category: "food",
    campus: "cuhk",
    format: "json",
    description: "CUHK canteens, cafes, restaurants, and food amenities with cuisine, hours, and wheelchair tags.",
    license: OSM_LICENSE,
    recommendedTool: "search_food",
    readableAsResource: true,
  },
  {
    filename: "hkstp-food.json",
    category: "food",
    campus: "hkstp",
    format: "json",
    description: "HKSTP canteens, cafes, restaurants, and food amenities.",
    license: OSM_LICENSE,
    recommendedTool: "search_food",
    readableAsResource: true,
  },

  // Bus stops & CUHK campus shuttles
  {
    filename: "cuhk-bus.json",
    category: "transit",
    campus: "cuhk",
    format: "json",
    description: "CUHK bus stops and interchanges merged with CUHK Transport Unit campus shuttle routes.",
    license: OSM_LICENSE,
    recommendedTool: "search_bus_stops",
    readableAsResource: true,
  },
  {
    filename: "hkstp-bus.json",
    category: "transit",
    campus: "hkstp",
    format: "json",
    description: "HKSTP bus stops and interchanges with routes and accessibility tags.",
    license: OSM_LICENSE,
    recommendedTool: "search_bus_stops",
    readableAsResource: true,
  },
  {
    filename: "csw-bus.json",
    category: "transit",
    campus: "csw",
    format: "json",
    description: "Cheung Sha Wan bus stops and interchanges with routes and accessibility tags.",
    license: OSM_LICENSE,
    recommendedTool: "search_bus_stops",
    readableAsResource: true,
  },

  // Accessibility
  {
    filename: "cuhk-accessibility.json",
    category: "accessibility",
    campus: "cuhk",
    format: "json",
    description: "CUHK OSM accessibility devices, per-building wheelchair ratings, and Access5yee community ramp reports.",
    license: `${OSM_LICENSE} + Access5yee community reports`,
    recommendedTool: "search_accessibility",
    readableAsResource: true,
  },

  // HKSTP Companies
  {
    filename: "hkstp-companies.json",
    category: "companies",
    campus: "hkstp",
    format: "json",
    description: "HKSTP company directory snapshot (1,290 companies with technology cluster categories and profile URLs).",
    license: "© Hong Kong Science & Technology Parks Corporation (reference snapshot)",
    recommendedTool: "search_hkstp_companies",
    readableAsResource: true,
  },

  // CUHK Hostels
  {
    filename: "cuhk-hostels.json",
    category: "hostels",
    campus: "cuhk",
    format: "json",
    description: "Student hostels across all nine CUHK colleges with OSM IDs, place counts, and official sources.",
    license: "© The Chinese University of Hong Kong and its colleges (factual directory)",
    recommendedTool: "query_cuhk_hostels",
    readableAsResource: true,
  },

  // CUHK Timetable
  {
    filename: "cuhk-timetable.json",
    category: "timetable",
    campus: "cuhk",
    format: "json",
    description: "CUHK course timetable: 63 venues, 424 rooms, 4,432 courses, 11,927 meetings across 16 terms.",
    license: "CUHK public timetable snapshot",
    recommendedTool: "query_cuhk_timetable",
    readableAsResource: true,
  },

  // Indoor floor plans
  {
    filename: "cuhk-indoor.json",
    category: "indoor",
    campus: "cuhk",
    format: "json",
    description: "CUHK Library & campus indoor floor plans across 10 venues (4,723 floor/unit/gate/place features).",
    license: "© Mapxus and The Chinese University of Hong Kong (display only)",
    recommendedTool: "query_indoor_maps",
    readableAsResource: true,
  },
  {
    filename: "cuhk-mtr-indoor.json",
    category: "indoor",
    campus: "cuhk",
    format: "json",
    description: "University MTR Station 3D indoor map (levels, units, openings, gates, amenities).",
    license: CSDI_LICENSE,
    recommendedTool: "query_indoor_maps",
    readableAsResource: true,
  },

  // Walkable pedestrian graphs
  {
    filename: "cuhk-pedestrian-graph.json",
    category: "pedestrian_graph",
    campus: "cuhk",
    format: "json",
    description: "CUHK walkable pedestrian network (6,296 nodes, 6,685 edges with elevation, grade %, crossings, tactile paving).",
    license: `${OSM_LICENSE} + ${DATAGOV_LICENSE}`,
    recommendedTool: "query_pedestrian_graph",
    readableAsResource: true,
  },
  {
    filename: "hkstp-pedestrian-graph.json",
    category: "pedestrian_graph",
    campus: "hkstp",
    format: "json",
    description: "HKSTP walkable pedestrian network (1,989 nodes, 2,154 edges with elevation, grade %, crossings, tactile paving).",
    license: `${OSM_LICENSE} + ${DATAGOV_LICENSE}`,
    recommendedTool: "query_pedestrian_graph",
    readableAsResource: true,
  },

  // Traffic cameras
  {
    filename: "td-cctv.json",
    category: "cctv",
    campus: "combined",
    format: "json",
    description: "Transport Department live traffic camera locations around CUHK & HKSTP with snapshot JPEG URLs.",
    license: DATAGOV_LICENSE,
    recommendedTool: "query_hk_datasets",
    readableAsResource: true,
  },

  // Visual impairment heat map & HK districts
  {
    filename: "vi-hk.json",
    category: "visual_impairment",
    campus: "hk",
    format: "json",
    description: "Hong Kong visual impairment heat map statistics across 18 districts, organisations, and C&SD Report No. 63 figures.",
    license: DATAGOV_LICENSE,
    recommendedTool: "query_hk_datasets",
    readableAsResource: true,
  },
  {
    filename: "hk-districts-simplified.geojson",
    category: "visual_impairment",
    campus: "hk",
    format: "geojson",
    description: "Simplified WGS84 GeoJSON boundaries of all 18 Hong Kong districts (2021 Census).",
    license: CSDI_LICENSE,
    recommendedTool: "query_hk_datasets",
    readableAsResource: true,
  },

  // Braille & Cantonese Jyutping dictionaries
  {
    filename: "braille-dictionary.json",
    category: "braille",
    campus: "hk",
    format: "json",
    description: "Unified English Braille (UEB Grade 1) dictionary and transcription audit rules for campus tactile maps.",
    license: "Project-derived UEB Grade 1 reference",
    recommendedTool: "query_hk_datasets",
    readableAsResource: true,
  },
  {
    filename: "cantonese-jyutping.json",
    category: "braille",
    campus: "hk",
    format: "json",
    description: "30,199 Chinese character to LSHK Jyutping readings for Cantonese Braille translation.",
    license: "BSD-2-Clause (to-jyutping, Cantonese Computational Linguistics Infrastructure Development Workgroup)",
    recommendedTool: "query_hk_datasets",
    readableAsResource: true,
  },
  {
    filename: "cantonese-jyutping-LICENSE.txt",
    category: "braille",
    campus: "hk",
    format: "txt",
    description: "BSD-2-Clause license text for cantonese-jyutping.json.",
    license: "BSD-2-Clause",
    recommendedTool: "list_datasets",
    readableAsResource: true,
  },

  // Terrain DTM binary grids (5m grid, int16 decimetres above HKPD)
  {
    filename: "cuhk-terrain.bin",
    category: "terrain",
    campus: "cuhk",
    format: "bin",
    description: "CUHK 5m Digital Terrain Model grid (little-endian int16 decimetres above HKPD).",
    license: DATAGOV_LICENSE,
    recommendedTool: "get_terrain_elevation",
    readableAsResource: false,
  },
  {
    filename: "hkstp-terrain.bin",
    category: "terrain",
    campus: "hkstp",
    format: "bin",
    description: "HKSTP 5m Digital Terrain Model grid (little-endian int16 decimetres above HKPD).",
    license: DATAGOV_LICENSE,
    recommendedTool: "get_terrain_elevation",
    readableAsResource: false,
  },
  {
    filename: "csw-terrain.bin",
    category: "terrain",
    campus: "csw",
    format: "bin",
    description: "Cheung Sha Wan 5m Digital Terrain Model grid (little-endian int16 decimetres above HKPD).",
    license: DATAGOV_LICENSE,
    recommendedTool: "get_terrain_elevation",
    readableAsResource: false,
  },
  {
    filename: "combined-terrain.bin",
    category: "terrain",
    campus: "combined",
    format: "bin",
    description: "Combined CUHK + HKSTP 5m Digital Terrain Model grid (little-endian int16 decimetres above HKPD).",
    license: DATAGOV_LICENSE,
    recommendedTool: "get_terrain_elevation",
    readableAsResource: false,
  },

  // LiDAR surface point clouds (CSP1 binary & LAS 1.4 LAZ)
  {
    filename: "cuhk-point-cloud.bin",
    category: "point_clouds",
    campus: "cuhk",
    format: "bin",
    description: "CUHK ~1m LiDAR DSM colored surface grid (CSP1 binary format).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "cuhk-point-cloud.laz",
    category: "point_clouds",
    campus: "cuhk",
    format: "laz",
    description: "CUHK ~1m LiDAR DSM point cloud (LAS 1.4 LAZ, EPSG:2326 HK80 Grid, RGB).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "hkstp-point-cloud.bin",
    category: "point_clouds",
    campus: "hkstp",
    format: "bin",
    description: "HKSTP ~1m LiDAR DSM colored surface grid (CSP1 binary format).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "hkstp-point-cloud.laz",
    category: "point_clouds",
    campus: "hkstp",
    format: "laz",
    description: "HKSTP ~1m LiDAR DSM point cloud (LAS 1.4 LAZ, EPSG:2326 HK80 Grid, RGB).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "csw-point-cloud.bin",
    category: "point_clouds",
    campus: "csw",
    format: "bin",
    description: "Cheung Sha Wan ~1m LiDAR DSM colored surface grid (CSP1 binary format).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "csw-point-cloud.laz",
    category: "point_clouds",
    campus: "csw",
    format: "laz",
    description: "Cheung Sha Wan ~1m LiDAR DSM point cloud (LAS 1.4 LAZ, EPSG:2326 HK80 Grid, RGB).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "combined-point-cloud.bin",
    category: "point_clouds",
    campus: "combined",
    format: "bin",
    description: "Combined CUHK + HKSTP ~1m LiDAR DSM colored surface grid (CSP1 binary format).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "combined-point-cloud.laz",
    category: "point_clouds",
    campus: "combined",
    format: "laz",
    description: "Combined CUHK + HKSTP ~1m LiDAR DSM point cloud (LAS 1.4 LAZ, EPSG:2326 HK80 Grid, RGB).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },

  // 3D Photo-textured building models & landmarks (GLB)
  {
    filename: "gate-of-wisdom.glb",
    category: "3d_models",
    campus: "cuhk",
    format: "glb",
    description: "3D GLB model of the Gate of Wisdom (仲門) sculpture at CUHK.",
    license: "Campus Digital Twin 3D landmark model",
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-cuhk-north.glb",
    category: "3d_models",
    campus: "cuhk",
    format: "glb",
    description: "LandsD 3D photo-textured building models for CUHK North.",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-cuhk-south.glb",
    category: "3d_models",
    campus: "cuhk",
    format: "glb",
    description: "LandsD 3D photo-textured building models for CUHK South.",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-cuhk-facades-a.glb",
    category: "3d_models",
    campus: "cuhk",
    format: "glb",
    description: "LandsD 3D photo-textured facade supplement A for CUHK.",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-cuhk-facades-b.glb",
    category: "3d_models",
    campus: "cuhk",
    format: "glb",
    description: "LandsD 3D photo-textured facade supplement B for CUHK.",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-hkstp.glb",
    category: "3d_models",
    campus: "hkstp",
    format: "glb",
    description: "LandsD 3D photo-textured building models for HKSTP (also covers adjacent CUHK boundary).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-hkstp-facades.glb",
    category: "3d_models",
    campus: "hkstp",
    format: "glb",
    description: "LandsD 3D photo-textured facade supplement for HKSTP.",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-a.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan (tile A).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-b.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan (tile B).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-c.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan (tile C).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-d.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan (tile D).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-e.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan station areas (tile E).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-f.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured building models for Cheung Sha Wan station areas (tile F).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "landsd-buildings-csw-g.glb",
    category: "3d_models",
    campus: "csw",
    format: "glb",
    description: "LandsD 3D photo-textured facade supplement for Cheung Sha Wan (tile G).",
    license: DATAGOV_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },

  // Aerial orthophotos & tactile print references
  {
    filename: "cuhk-aerial.webp",
    category: "aerial_imagery",
    campus: "cuhk",
    format: "webp",
    description: "CUHK 2025 True Digital Orthophoto (~0.5 m/px WebP).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "hkstp-aerial.webp",
    category: "aerial_imagery",
    campus: "hkstp",
    format: "webp",
    description: "HKSTP 2025 True Digital Orthophoto (~0.5 m/px WebP).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "csw-aerial.webp",
    category: "aerial_imagery",
    campus: "csw",
    format: "webp",
    description: "Cheung Sha Wan 2025 True Digital Orthophoto (~0.5 m/px WebP).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "combined-aerial.webp",
    category: "aerial_imagery",
    campus: "combined",
    format: "webp",
    description: "Combined CUHK + HKSTP 2025 True Digital Orthophoto (~0.5 m/px WebP).",
    license: CSDI_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "cuhk-print.webp",
    category: "aerial_imagery",
    campus: "cuhk",
    format: "webp",
    description: "CUHK tactile print reference image (via Touch Mapper / OSM).",
    license: OSM_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
  {
    filename: "hkstp-print.webp",
    category: "aerial_imagery",
    campus: "hkstp",
    format: "webp",
    description: "HKSTP tactile print reference image (via Touch Mapper / OSM).",
    license: OSM_LICENSE,
    recommendedTool: "list_datasets",
    readableAsResource: false,
  },
];

export const DATASET_BY_FILENAME = new Map<string, DatasetEntry>(
  MCP_DATASETS.map(entry => [entry.filename, entry]),
);
