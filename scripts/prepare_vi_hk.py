"""Build the territory-wide visual-impaired (VI) heat-map dataset.

Usage: python3 scripts/prepare_vi_hk.py [output.json] [districts.geojson]

The government publishes no district-level counts of people with seeing
difficulty, so the model below is an estimate and is documented as one. It
combines two published official sources:

1. C&SD, Social data collected via the General Household Survey: Special
   Topics Report No. 63 "Persons with disabilities and chronic diseases"
   (December 2021, fieldwork Aug 2019 - Dec 2020). Published figures used:
   199,600 persons with seeing difficulty (2.7% of the population); by age,
   65-69: 23,800 and 70+: 122,900 (so 65+: 146,700, under 65: 52,900); by
   broad area of residence: Hong Kong Island 32,700, Kowloon East 43,300,
   Kowloon West 19,000, New Territories East 45,400, New Territories West
   59,100. (The five published area figures sum to 199,500; the 100 gap to
   the 199,600 headline is rounding in the publication.)
2. 2021 Population Census District Profiles (Table E2021I, DCD sheet,
   D5212109B2021XXXXB.xlsx): per-district total population, five age bands
   and public housing population. The embedded table below was transcribed
   from that xlsx and each row sums with the census land total
   (7,411,945; 65+: 1,451,444).

Model: prevalence in the 65+ band (146,700 / territory 65+ population) and
in the under-65 band (52,900 / territory under-65 population) is applied to
each district's census age bands, then raw district estimates inside each of
the five published broad areas are rescaled so the district estimates sum
exactly to the published area total. The model therefore reproduces every
published figure exactly and only distributes within areas; it assumes VI
prevalence varies with age only, not with district.

Organisations are a curated list of VI service organisations, each with its
official source. Coordinates are NOT geocoded addresses: markers are placed
at the district representative point (centroid of the largest simplified
boundary polygon) with a small deterministic offset where several
organisations share a district, and the UI says so. Retina Hong Kong is
excluded because its site (retina.org.hk / hkngo.hk) could not be verified.

Accessibility notes carry a source URL each; they are point-in-time studies,
not district scores. See the limitations in the emitted JSON and README.
"""
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

REPORT_63_URL = "https://www.censtatd.gov.hk/en/EIndexbySubject.html?pcode=C0000055&scode=380"
PRESS_URL = "https://www.info.gov.hk/gia/general/202112/17/P2021121700355.htm"
HKBU_URL = "https://www.hkbu.org.hk/en/knowledge/statistics/index"
CENSUS_URL = "https://www.census2021.gov.hk/en/district_profiles.html"
CSDI_URL = "https://portal.csdi.gov.hk/csdi-webpage/dataset/censtatd_rcd_1635932856094_19982"
SWD_URL = "https://www.swd.gov.hk/storage/asset/section/177/tc/List_of_Service_Unit_S_RC_bilingual_202412.pdf"
REHAB_SURVEY_URL = "https://www.rehabsociety.org.hk/zh-hant/%E9%A6%99%E6%B8%AF%E5%BE%A9%E5%BA%B7%E6%9C%83%E8%AA%BF%E6%9F%A5-%E5%A4%A7%E5%9E%8B%E5%95%86%E5%A0%B4%E9%81%8E%E5%8D%8A%E8%A8%AD%E6%96%BD%E6%9C%AA%E7%AC%A6%E5%90%88%E7%84%A1%E9%9A%9C%E7%A4%99/"
RTHK_SURVEY_URL = "https://news.rthk.hk/rthk/ch/component/k2/1783187-20241212.htm"
HSKB_TGP_URL = "https://www.hksb.org.hk/en/newsDetail/4133077/PromotingCommunityInclusionAStudyRespondingtotheHeightofTactileGuidePathsinHongKong/"
CITYGENI_URL = "https://gate.hkbu.org.hk/wp-content/uploads/2025/05/%E5%95%86%E5%A0%B4%E6%90%B5%E8%B7%AF%E9%9B%A3-%E5%A4%B1%E6%98%8E%E4%BA%BA%E5%8D%94%E9%80%B2%E6%9C%83%E8%88%87%E5%89%B5%E7%A7%91%E5%85%AC%E5%8F%B8%E6%8E%A8%E5%B0%8E%E8%88%AAapp-%E8%A6%96%E9%9A%9C%E4%BA%BA%E5%A3%AB%EF%BC%9A%E8%A1%8C%E5%B0%91%E5%A5%BD%E5%A4%9A%E5%86%A4%E6%9E%89%E8%B7%AF.pdf"
POF_DPARK_URL = "http://www.pof.org.hk/accessibility-info-place-detail.php?page=4&id=35"
FACILITIES_DATASET_URL = "https://data.gov.hk/tc-data/dataset/rehabsociety-access-accessibile-facilities"

SOURCES = [
    {"id": "report63", "title": "C&SD Special Topics Report No. 63: Persons with disabilities and chronic diseases (December 2021)", "url": REPORT_63_URL},
    {"id": "press63", "title": "Info.gov.hk press release: Statistics on persons with disabilities and chronic diseases in 2020", "url": PRESS_URL},
    {"id": "hkbu", "title": "Hong Kong Blind Union: statistics on visually impaired persons in Hong Kong", "url": HKBU_URL},
    {"id": "census2021", "title": "2021 Population Census District Profiles (Table E2021I, DCD sheet)", "url": CENSUS_URL},
    {"id": "csdi", "title": "CSDI: 2021 Population Census (Statistics and Boundaries of District Council Districts)", "url": CSDI_URL},
    {"id": "swd", "title": "SWD: List of Social and Recreational Centres for Persons with Disabilities (revised December 2024)", "url": SWD_URL},
    {"id": "rehab-survey", "title": "HK Society for Rehabilitation mall accessibility survey, August-October 2024 (with the barrier-free concern platform and Cllr CHAN Kwan-hing's office)", "url": REHAB_SURVEY_URL},
    {"id": "rthk-survey", "title": "RTHK: 26 malls surveyed, over 90% of accessible entrances lacked signage (12 December 2024)", "url": RTHK_SURVEY_URL},
    {"id": "hksb-tgp", "title": "HK Society for the Blind: study on the height of tactile guide paths in Hong Kong", "url": HSKB_TGP_URL},
    {"id": "citygeni", "title": "Hong Kong Blind Union x Mapxus CityGeni audio indoor-navigation app (150 indoor venues)", "url": CITYGENI_URL},
    {"id": "pof-dpark", "title": "People of Fortitude Intermational Mutual-aid Association: accessibility review of D·PARK Discovery Park, Tsuen Wan", "url": POF_DPARK_URL},
    {"id": "facilities-dataset", "title": "DATA.GOV.HK: HK Society for Rehabilitation accessible-facilities dataset", "url": FACILITIES_DATASET_URL},
]

# 2021 Population Census District Profiles, DCD sheet (D5212109B2021XXXXB.xlsx):
# {dc: [name, Chinese name, total population, 65+ population, public-housing population]}
CENSUS = {
    "11": ["Central and Western", "中西區", 235953, 45491, 8194],
    "12": ["Wan Chai", "灣仔區", 166695, 35379, 6221],
    "13": ["Eastern", "東區", 529603, 123707, 105260],
    "14": ["Southern", "南區", 263278, 56808, 71165],
    "23": ["Sham Shui Po", "深水埗區", 431090, 87935, 162079],
    "24": ["Kowloon City", "九龍城區", 410634, 82458, 88101],
    "25": ["Wong Tai Sin", "黃大仙區", 406802, 93411, 199740],
    "26": ["Kwun Tong", "觀塘區", 673166, 147741, 387749],
    "27": ["Yau Tsim Mong", "油尖旺區", 310647, 55568, 9269],
    "31": ["Kwai Tsing", "葵青區", 495798, 109466, 277243],
    "32": ["Tsuen Wan", "荃灣區", 320094, 58046, 59565],
    "33": ["Tuen Mun", "屯門區", 506879, 97955, 142075],
    "34": ["Yuen Long", "元朗區", 668080, 100366, 191056],
    "35": ["North", "北區", 309631, 55557, 64805],
    "36": ["Tai Po", "大埔區", 316470, 58502, 40869],
    "37": ["Sha Tin", "沙田區", 692806, 138485, 210197],
    "38": ["Sai Kung", "西貢區", 489037, 77273, 82037],
    "39": ["Islands", "離島區", 185282, 27296, 69735],
}
CENSUS_LAND_TOTAL_POP = 7411945
CENSUS_LAND_TOTAL_65PLUS = 1451444

# Special Topics Report No. 63 published figures (persons with seeing difficulty).
PUBLISHED_TOTAL = 199600
VI_65PLUS = 146700
VI_UNDER_65 = 52900
PUBLISHED_AREAS = {
    "Hong Kong Island": 32700,
    "Kowloon East": 43300,
    "Kowloon West": 19000,
    "New Territories East": 45400,
    "New Territories West": 59100,
}
AREA_OF = {
    "11": "Hong Kong Island", "12": "Hong Kong Island", "13": "Hong Kong Island", "14": "Hong Kong Island",
    "24": "Kowloon East", "25": "Kowloon East", "26": "Kowloon East",
    "23": "Kowloon West", "27": "Kowloon West",
    "37": "New Territories East", "38": "New Territories East", "36": "New Territories East", "35": "New Territories East",
    "32": "New Territories West", "31": "New Territories West", "33": "New Territories West", "34": "New Territories West", "39": "New Territories West",
}
AREA_ZH = {
    "Hong Kong Island": "香港島",
    "Kowloon East": "九龍東",
    "Kowloon West": "九龍西",
    "New Territories East": "新界東",
    "New Territories West": "新界西",
}

SWD_CENTRES_URL = "https://www.swd.gov.hk/storage/asset/section/177/tc/List_of_Service_Unit_S_RC_bilingual_202412.pdf"
SWD_SOURCE = [SWD_CENTRES_URL]
ORG_DEFS = [
    {"id": "hksb-hq", "en": "HK Society for the Blind — Headquarters", "zh": "香港盲人輔導會（總辦事處）", "dc": "23", "category": "services", "categoryZh": "復康服務", "address": "248 Nam Cheong Street, Sham Shui Po, Kowloon", "zhAddress": "九龍深水埗南昌街248號", "sources": ["https://www.hksb.org.hk/en/contactus/index"]},
    {"id": "hksb-jcfrc", "en": "HK Society for the Blind — Jockey Club Family Resource Centre", "zh": "香港盲人輔導會 — 賽馬會家庭資源中心", "dc": "23", "category": "family services", "categoryZh": "家庭服務", "address": "Room M1, M/F, Maintown Plaza, 223–227 Nam Cheong Street, Sham Shui Po, Kowloon", "zhAddress": "九龍深水埗南昌街223–227號美居中心M字樓M1室", "sources": ["https://www.hksb.org.hk/en/contactus/index"]},
    {"id": "lutheran-skm", "en": "Lutheran Centre for the Blind", "zh": "基督教香港信義會失明人中心", "dc": "23", "category": "social & recreational", "categoryZh": "社交及康樂中心", "address": "Units 135–140, G/F, Block 21, Shek Kip Mei Estate, Sham Shui Po, Kowloon", "zhAddress": "九龍深水埗石硤尾邨第21座地下135–140室", "sources": SWD_SOURCE},
    {"id": "hkbu-oiman", "en": "Hong Kong Blind Union — Oi Man Services Centre", "zh": "香港失明人協進會 — 愛民服務中心", "dc": "24", "category": "social & recreational", "categoryZh": "社交及康樂中心", "address": "Units 621–624, Karman House, Oi Man Estate, Homantin, Kowloon", "zhAddress": "九龍何文田愛民邨嘉民樓621–624室", "sources": SWD_SOURCE},
    {"id": "hkfb-shunlee", "en": "HK Federation of the Blind — Shun Lee Centre", "zh": "香港盲人福利協進會 — 順利中心", "dc": "26", "category": "social & recreational", "categoryZh": "社交及康樂中心", "address": "G/F, Shun Lee Community Centre, 2 Shun Chi Street, Kwun Tong, Kowloon", "zhAddress": "九龍觀塘順緻街2號順利社區中心地下", "sources": SWD_SOURCE},
    {"id": "hkgda-jcetc", "en": "HK Guide Dogs Association — Jockey Club Education & Training Centre", "zh": "香港導盲犬協會 — 賽馬會教育及培訓中心", "dc": "26", "category": "guide dogs", "categoryZh": "導盲犬", "address": "Platform 1, Tsui Ping South Carpark Building, 18 Tsui Ping Road, Kwun Tong, Kowloon", "zhAddress": "九龍觀塘翠屏道18號翠屏南村停車場平台1", "sources": ["https://www.guidedogs.org.hk/en/contactus"]},
    {"id": "ebenezer-school", "en": "Ebenezer School & Home for the Visually Impaired", "zh": "心光學校暨心光院", "dc": "11", "category": "education & residential", "categoryZh": "教育及院舍", "address": "131 Pokfulam Road, Hong Kong", "zhAddress": "香港薄扶林道131號", "sources": ["https://www.ebenezer.org.hk/en/contactus"]},
    {"id": "ebenezer-newhope", "en": "Ebenezer New Hope School", "zh": "心光恩望學校", "dc": "11", "category": "education", "categoryZh": "學校", "address": "131 Pokfulam Road, Hong Kong (same campus as Ebenezer School)", "zhAddress": "香港薄扶林道131號（與心光學校同校園）", "sources": ["https://www.ebenezer.org.hk/en/contactus"]},
    {"id": "hkgda-hq", "en": "HK Guide Dogs Association — Headquarters", "zh": "香港導盲犬協會（總辦事處）", "dc": "34", "category": "guide dogs", "categoryZh": "導盲犬", "address": "1 Shan Tung Street, Lau Fau Shan, Yuen Long, New Territories", "zhAddress": "新界元朗流浮山山東街1號", "sources": ["https://www.guidedogs.org.hk/en/contactus"]},
    {"id": "hkseds", "en": "HK Seeing Eye Dog Services", "zh": "香港導盲犬服務中心", "dc": "35", "category": "guide dogs", "categoryZh": "導盲犬", "address": "300 Lin Ma Hang Road, Ta Kwu Ling, New Territories", "zhAddress": "新界打鼓嶺蓮麻坑路300號", "sources": ["https://www.seeingeyedog.org.hk/en/contact.php"]},
]

TSUEN_WAN_NOTE = {
    "text": "Case study (point-in-time reviews, not a district score): accessibility reviews of D·PARK Discovery Park, a major Tsuen Wan mall connected to MTR Tsuen Wan Station, record no tactile guide path in the mall or on the connecting footbridge, no braille signage or tactile lift buttons, and no audio announcements; the mall is among the 150 indoor venues covered by the Blind Union x Mapxus CityGeni audio indoor-navigation app.",
    "sourceIds": ["pof-dpark", "citygeni"],
}

LIMITATIONS = [
    "No government publishes district-level counts of persons with seeing difficulty; district figures here are model estimates, not survey data.",
    "The model applies age-band prevalence (65+ vs under-65) from C&SD Special Topics Report No. 63 to 2021 Census district age bands, then rescales within the five published broad areas so their totals are preserved exactly.",
    "Report No. 63 covers persons with seeing difficulty residing in domestic households and residential institutions; district age bands come from the 2021 Population Census.",
    "The five published area figures sum to 199,500 against the 199,600 headline; the model preserves the area totals, so its territory total is 199,500.",
    "Organisation markers are placed at district representative points, not geocoded street addresses; use the addresses shown in the panel.",
    "Mall and infrastructure findings are point-in-time studies (e.g. the HK Society for Rehabilitation's 26-mall survey, August-October 2024), not a scored district accessibility index.",
    "Retina Hong Kong is excluded because its website could not be verified during data collection.",
    "Figures reflect the 2021 census snapshot; the VI population has grown since (Report No. 63 reported 2.7% of the population in 2020).",
]

NOTES = [
    {
        "text": "In 2020 an estimated 199,600 persons (2.7% of the population) had seeing difficulty; 61.6% of them were aged 70+ and 73.5% were 65+. 37.7% lived in public rental housing.",
        "sourceIds": ["report63", "hkbu"],
    },
    {
        "text": "A 2024 survey by the HK Society for Rehabilitation with the barrier-free concern platform and Cllr CHAN Kwan-hing walked 26 large malls in 13 elderly-dense districts (35 walkthroughs by wheelchair and cane users): every mall had at least half of its surveyed facilities below the Design Manual: Barrier Free Access 2008 minimum standards; 55% of entrances lacked tactile guide paths and 58.3% of information counters lacked a low counter; over 90% of accessible entrances had no signage directing to them.",
        "sourceIds": ["rehab-survey", "rthk-survey"],
    },
    {
        "text": "The HK Society for the Blind studies tactile guide path heights as a road-safety concern and participated in the Buildings Department's 2024-2025 review of the Design Manual: Barrier Free Access 2008.",
        "sourceIds": ["hksb-tgp"],
    },
    {
        "text": "The Hong Kong Blind Union and Mapxus operate CityGeni, an audio indoor-navigation app covering 150 public and private indoor venues, developed with visually impaired testers.",
        "sourceIds": ["citygeni"],
    },
    {
        "text": "The Social Welfare Department lists exactly three social and recreational centres for visually impaired persons (Blind Union Oi Man, HK Federation of the Blind Shun Lee, Lutheran Shek Kip Mei); all are in urban Kowloon.",
        "sourceIds": ["swd"],
    },
    {
        "text": "An open dataset of accessible facilities in hotels, dining areas, tourist spots and malls is maintained by the HK Society for Rehabilitation on DATA.GOV.HK.",
        "sourceIds": ["facilities-dataset"],
    },
]

MARKER_OFFSETS = [(0.0, 0.0), (0.010, 0.007), (-0.010, 0.006), (0.009, -0.009)]


def ring_area(ring):
    total = 0.0
    for index in range(len(ring) - 1):
        x1, y1 = ring[index]
        x2, y2 = ring[index + 1]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


def point_in_ring(lon, lat, ring):
    inside = False
    for index in range(len(ring) - 1):
        x1, y1 = ring[index]
        x2, y2 = ring[index + 1]
        if (y1 > lat) != (y2 > lat):
            x_cross = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
            if lon < x_cross:
                inside = not inside
    return inside


def point_in_polygon(lon, lat, polygon):
    if not point_in_ring(lon, lat, polygon[0]):
        return False
    return not any(point_in_ring(lon, lat, hole) for hole in polygon[1:])


def representative_point(geometry):
    polygons = geometry["coordinates"]
    largest = max(polygons, key=lambda poly: ring_area(poly[0]))
    ring = largest[0]
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    centroid = (sum(xs) / len(xs), sum(ys) / len(ys))
    if point_in_polygon(centroid[0], centroid[1], largest):
        return centroid
    bbox_center = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
    if point_in_polygon(bbox_center[0], bbox_center[1], largest):
        return bbox_center
    nearest = min(ring, key=lambda p: (p[0] - centroid[0]) ** 2 + (p[1] - centroid[1]) ** 2)
    return tuple(nearest)


def main() -> None:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("public/data/vi-hk.json")
    districts_geo = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("public/data/hk-districts-simplified.geojson")
    geo = json.loads(districts_geo.read_text())
    geo_by_dc = {str(feature["properties"]["dc"]): feature for feature in geo["features"]}
    missing = set(CENSUS) - set(geo_by_dc)
    if missing:
        raise SystemExit(f"districts missing from boundaries geojson: {sorted(missing)}")

    territory_65plus = sum(row[3] for row in CENSUS.values())
    territory_total = sum(row[2] for row in CENSUS.values())
    if territory_65plus != CENSUS_LAND_TOTAL_65PLUS or territory_total != CENSUS_LAND_TOTAL_POP:
        raise SystemExit(
            f"embedded census table sums ({territory_total}, {territory_65plus}) "
            f"do not match the published land totals ({CENSUS_LAND_TOTAL_POP}, {CENSUS_LAND_TOTAL_65PLUS})"
        )
    rate_65plus = VI_65PLUS / territory_65plus
    rate_under_65 = VI_UNDER_65 / (territory_total - territory_65plus)

    raw = {}
    for dc, (_, _, pop, age65, _) in CENSUS.items():
        raw[dc] = age65 * rate_65plus + (pop - age65) * rate_under_65

    scale = {}
    for area, total in PUBLISHED_AREAS.items():
        members = [dc for dc in raw if AREA_OF[dc] == area]
        scale[area] = total / sum(raw[dc] for dc in members)

    estimates = {}
    for dc in CENSUS:
        estimates[dc] = round(raw[dc] * scale[AREA_OF[dc]])
    for area, total in PUBLISHED_AREAS.items():
        members = [dc for dc in estimates if AREA_OF[dc] == area]
        drift = total - sum(estimates[dc] for dc in members)
        if drift:
            biggest = max(members, key=lambda dc: raw[dc])
            estimates[biggest] += drift

    orgs_by_dc = {}
    for org in ORG_DEFS:
        orgs_by_dc.setdefault(org["dc"], []).append(org)

    districts = []
    for dc in sorted(CENSUS, key=int):
        en, zh, pop, age65, pub = CENSUS[dc]
        rep_lon, rep_lat = representative_point(geo_by_dc[dc]["geometry"])
        orgs = []
        for index, org in enumerate(orgs_by_dc.get(dc, [])):
            dlon, dlat = MARKER_OFFSETS[min(index, len(MARKER_OFFSETS) - 1)]
            orgs.append({
                **org,
                "markerPlacement": "district representative point",
                "marker": {"lon": round(rep_lon + dlon, 4), "lat": round(rep_lat + dlat, 4)},
            })
        districts.append({
            "dc": int(dc),
            "en": en,
            "zh": zh,
            "broadArea": AREA_OF[dc],
            "broadAreaZh": AREA_ZH[AREA_OF[dc]],
            "population": pop,
            "age65Plus": age65,
            "age65PlusShare": round(age65 / pop, 4),
            "publicHousingPop": pub,
            "publicHousingShare": round(pub / pop, 4),
            "estimatedVi": estimates[dc],
            "viRatePercent": round(estimates[dc] / pop * 100, 4),
            "representativePoint": {"lon": round(rep_lon, 4), "lat": round(rep_lat, 4)},
            "orgs": orgs,
            "notes": [TSUEN_WAN_NOTE] if dc == "32" else [],
        })

    data = {
        "meta": {
            "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "model": (
                "District VI estimate = (65+ population x 65+ prevalence + under-65 population x under-65 prevalence) "
                "from Special Topics Report No. 63 applied to 2021 Census district age bands, rescaled within each "
                "published broad area of residence so area totals are preserved exactly."
            ),
            "sources": SOURCES,
            "limitations": LIMITATIONS,
            "notes": NOTES,
        },
        "published": {
            "totalVi": PUBLISHED_TOTAL,
            "vi65Plus": VI_65PLUS,
            "viUnder65": VI_UNDER_65,
            "areas": PUBLISHED_AREAS,
            "publicRentalHousingVi": 75200,
            "publicRentalHousingSharePercent": 37.7,
        },
        "districts": districts,
    }

    total_estimate = sum(estimates.values())
    for area, total in PUBLISHED_AREAS.items():
        area_sum = sum(estimates[dc] for dc in estimates if AREA_OF[dc] == area)
        if area_sum != total:
            raise SystemExit(f"{area}: estimate {area_sum} != published {total}")
    if total_estimate != sum(PUBLISHED_AREAS.values()):
        raise SystemExit(f"total estimate {total_estimate} != sum of published areas")

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {output}: {len(districts)} districts, {total_estimate} estimated VI, {output.stat().st_size} bytes")
    for district in sorted(districts, key=lambda d: -d["estimatedVi"])[:6]:
        print(f"  {district['en']}: {district['estimatedVi']} ({district['viRatePercent']}%)")


if __name__ == "__main__":
    main()
