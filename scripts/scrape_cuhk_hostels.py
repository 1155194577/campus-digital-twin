"""Audit the student hostels of CUHK's nine colleges from their official websites.

Usage: python3 scripts/scrape_cuhk_hostels.py [cuhk-hostels.json]

For each of the nine CUHK colleges the script fetches the official hostel page,
checks that the expected hostel names and published capacity figures still
appear in the page text, and writes the audit snapshot public/data/cuhk-hostels.json.
Each source records its check time and fetch status. Hostel entries carry the
OpenStreetMap feature id of the mapped building when the hostel exists in the
campus snapshot, so the audit doubles as a coverage check: it shows which
official hostel blocks are mapped, which are only covered by their college
building, and which official figures back each entry. Where a page cannot be
fetched, the recorded figures come from that same official page as indexed by
site search and the fetch failure is recorded instead of silently dropped.

Facts (hostel names, place counts) are factual directory data from the college
websites; see DATA-LICENSE.md.
"""
import hashlib
import json
import re
import ssl
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

try:
    import certifi
    CAFILE = certifi.where()
except Exception:
    CAFILE = None

CONTEXT = ssl.create_default_context(cafile=CAFILE) if CAFILE else ssl.create_default_context()

# www.uc.cuhk.edu.hk serves its leaf cert without its Sectigo DV R36 intermediate;
# browsers chase the AIA URL. Pin its SHA-256 digest so TLS stays strictly verified.
INTERMEDIATE_CA_CERTS = (
    (
        "http://crt.sectigo.com/SectigoPublicServerAuthenticationCADVR36.crt",
        "8c54c334b66ba4e426772af4a3f9136c19a1aec729fdb28c535c07a5a4ef22e0",
    ),
)
_AIA_CONTEXT = None

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
RETRIES = 3

COLLEGES = [
    {
        "college": "Chung Chi College",
        "collegeZh": "崇基學院",
        "sources": ["https://www.ccc.cuhk.edu.hk/en/content.php?wid=121"],
        "verify": [
            "There are ten blocks of student hostels at Chung Chi College",
            "accommodate a total of 1,448 residents",
            "Hua Lien Tang", "Lee Shu Pui Hall", "Madam S.H. Ho Hall",
            "Ming Hua Tang", "Pentecostal Mission Hall", "Theology Building",
            "Wen Chih Tang", "Wen Lin Tang", "Ying Lin Tang",
        ],
        "capacity": {"places": 1448, "text": "ten blocks, 1,448 residents (official Hostel Information table)"},
        "hostels": [
            {"name": "Hua Lien Tang", "nameZh": "華連堂", "osmId": "way/135021152", "places": 99},
            {"name": "Lee Shu Pui Hall", "nameZh": "利樹培堂", "osmId": "way/135021155", "places": 291},
            {"name": "Madam S.H. Ho Hall", "nameZh": "何善衡夫人宿舍", "osmId": "way/135018853", "places": 200},
            {"name": "Ming Hua Tang", "nameZh": "明華堂", "osmId": "way/135018848", "places": 108},
            {"name": "Pentecostal Mission Hall Complex (High Block)", "nameZh": "五旬節會樓高座", "osmId": "way/107139028", "places": 211},
            {"name": "Pentecostal Mission Hall Complex (Low Block)", "nameZh": "五旬節會樓低座", "osmId": "way/107139029", "places": 203},
            {"name": "Theology Building", "nameZh": "神學樓", "osmId": "way/135311810", "places": 66},
            {"name": "Wen Chih Tang", "nameZh": "文質堂", "osmId": "way/135018845", "places": 111},
            {"name": "Wen Lin Tang", "nameZh": "文林堂", "osmId": "way/135313705", "places": 57},
            {"name": "Ying Lin Tang", "nameZh": "應林堂", "osmId": "way/135018852", "places": 102},
        ],
    },
    {
        "college": "Morningside College",
        "collegeZh": "晨興書院",
        "sources": [
            "https://www.morningside.cuhk.edu.hk/student-life/housing/",
            "https://www.morningside.cuhk.edu.hk/about/people/staff",
        ],
        "verify": [
            "Morningside College has two hostels housing a total of 300 students in double rooms",
            "Maurice R. Greenberg Building",
            "Tower Block",
        ],
        "capacity": {"places": 300, "text": "two hostels, 300 students in double rooms (official Housing page)"},
        "hostels": [
            {
                "name": "Maurice R. Greenberg Building",
                "nameZh": "格林伯格樓",
                "osmId": "way/193128663",
                "note": "One of Morningside College's two hostels (resident tutors cover 2/F–4/F; 300 places shared across both hostels).",
            },
            {
                "name": "Tower Block",
                "nameZh": "晨興書院高座",
                "osmId": "way/230185998",
                "note": "The second Morningside College hostel (resident tutors cover 2/F–10/F; 300 places shared with Maurice R. Greenberg Building). Not separately mapped in OSM; covered by the Morningside College feature.",
            },
        ],
        "notes": ["Fully residential college: all undergraduates live on campus in two hostels sharing 300 places."],
    },
    {
        "college": "New Asia College",
        "collegeZh": "新亞書院",
        "sources": ["https://www.na.cuhk.edu.hk/college-life/facilities-and-hostels/student-hostels/"],
        "verify": [
            "No. of Places", "Chih Hsing Hall", "Xuesi Hall", "Grace Tien Hall",
            "Daisy Li Hall", "Mei Yun Tang",
        ],
        "capacity": {"places": 1470, "text": "five hostels, 1,470 places (official Student Hostels table)"},
        "hostels": [
            {"name": "Chih Hsing Hall (Male)", "nameZh": "知行樓", "osmId": "way/134408687", "places": 345},
            {"name": "Xuesi Hall (Female)", "nameZh": "學思樓", "osmId": "way/174133712", "places": 226},
            {"name": "Grace Tien Hall (Co-ed)", "nameZh": "志文樓", "osmId": "way/134409115", "places": 284},
            {"name": "Daisy Li Hall (Co-ed)", "nameZh": "紫霞樓", "osmId": "way/134409111", "places": 315},
            {"name": "Mei Yun Tang (Co-ed)", "nameZh": "梅雲堂", "osmId": "way/1243363293", "places": 300},
        ],
    },
    {
        "college": "United College",
        "collegeZh": "聯合書院",
        "sources": [
            "https://www.uc.cuhk.edu.hk/student-hostels/",
            "https://www.uc.cuhk.edu.hk/student-hostels/adam-schall-residence/",
            "https://www.uc.cuhk.edu.hk/student-hostels/bethlehem-hall/",
            "https://www.uc.cuhk.edu.hk/student-hostels/chan-chun-ha-hostel/",
            "https://www.uc.cuhk.edu.hk/student-hostels/hang-seng-hall/",
            "https://www.uc.cuhk.edu.hk/student-hostels/choi-kai-yau-residence/",
        ],
        "verify": [
            "There are five student hostels in United College",
            "a total of 1,551 hostel places",
            "Adam Schall Residence", "Bethlehem Hall", "Chan Chun Ha Hostel",
            "Hang Seng Hall", "Choi Kai Yau Residence",
            "445 hostel places", "228 hostel places", "342 hostel places",
            "286 hostel places", "250 student hostel places",
        ],
        "capacity": {"places": 1551, "text": "five hostels, 1,551 places (official Student Hostels pages)"},
        "hostels": [
            {"name": "Adam Schall Residence", "nameZh": "湯若望宿舍", "osmId": "relation/2325105/135191899", "places": 445},
            {"name": "Bethlehem Hall", "nameZh": "伯利衡宿舍", "osmId": "way/135191897", "places": 228},
            {"name": "Chan Chun Ha Hostel", "nameZh": "陳震夏宿舍", "osmId": "way/135193165", "places": 342},
            {"name": "Hang Seng Hall", "nameZh": "恒生樓", "osmId": "way/135193917", "places": 286},
            {"name": "Choi Kai Yau Residence", "nameZh": "蔡繼有宿舍", "osmId": "way/1344748884", "places": 250},
        ],
    },
    {
        "college": "Shaw College",
        "collegeZh": "逸夫書院",
        "sources": [
            "https://www.shaw.cuhk.edu.hk/node/427",
            "https://www.shaw.cuhk.edu.hk/en/content/buildings_facilities",
        ],
        "verify": [
            "Kuo Mou Hall", "Student Hostel II", "Mona Shaw Hall", "Yat Sen Hall",
            "1,511 hostel places", "576 hostel places", "635 hostel places", "300 hostel places",
        ],
        "capacity": {"places": 1511, "text": "three hostels, 1,511 hostel places (official Hostel Information page)"},
        "hostels": [
            {"name": "Kuo Mou Hall", "nameZh": "國楙樓", "osmId": "way/135904508", "places": 576},
            {
                "name": "Student Hostel II (Low Block)",
                "nameZh": "第二學生宿舍（低座）",
                "osmId": "way/135904006",
                "note": "635 places shared across Student Hostel II (High Block / Yat Sen Hall and Low Block).",
            },
            {
                "name": "Yat Sen Hall (Student Hostel II High Block)",
                "nameZh": "逸仙樓",
                "osmId": "way/135904004",
                "note": "635 places shared across Student Hostel II (High Block / Yat Sen Hall and Low Block).",
            },
            {"name": "Mona Shaw Hall", "nameZh": "逸華樓", "osmId": "way/1567530041", "places": 300},
        ],
        "notes": [
            "Student Hostel II comprises the Low Block and Yat Sen Hall (High Block), sharing 635 places. Kuo Mou Hall's high and low blocks are mapped as one OpenStreetMap way.",
            "The nearby Wen Lan Tang 文瀾堂 (way/135904506) is an academic and college facilities building (classrooms, labs, gallery, activity rooms), not a student hostel.",
        ],
    },
    {
        "college": "S.H. Ho College",
        "collegeZh": "善衡書院",
        "sources": ["https://www.shho.cuhk.edu.hk/residence-dining/hostel-life/location-and-facilities/"],
        "verify": [
            "The College comprises of two hostels, namely Ho Tim Hall and Lee Quo Wei Hall",
            "Each provides 300 hostel places",
        ],
        "capacity": {"places": 600, "text": "two hostels, 300 places each (official Location and Facilities page)"},
        "hostels": [
            {"name": "Ho Tim Hall", "nameZh": "何添堂", "osmId": "way/174133698", "places": 300},
            {"name": "Lee Quo Wei Hall", "nameZh": "利國偉堂", "osmId": "way/174133703", "places": 300},
        ],
        "notes": ["All S.H. Ho undergraduates live on campus in one of the two hostels."],
    },
    {
        "college": "C.W. Chu College",
        "collegeZh": "敬文書院",
        "sources": [
            "https://cwchu.cuhk.edu.hk/current-students/general-information-for-all-students/hostel/full-residence/",
            "https://cwchu.cuhk.edu.hk/current-students/general-information-for-all-students/hostel/hostel-facilities/",
        ],
        "verify": ["Fully Residential and Communal Dining", "hostel accommodation"],
        "capacity": None,
        "hostels": [
            {
                "name": "C.W. Chu College Student Hostel",
                "nameZh": "敬文書院學生宿舍",
                "osmId": "way/194547399",
                "note": "Fully residential college: the college premises (Feng Yu Building) are the student hostel, labelled C.W. Chu College Student Hostel on the official CUHK campus map.",
            },
        ],
    },
    {
        "college": "Lee Woo Sing College",
        "collegeZh": "和聲書院",
        "sources": ["https://www.ws.cuhk.edu.hk/hostel/"],
        "verify": ["Dorothy and Ti-Hua KOO Building", "North Block", "536", "96"],
        "capacity": {"places": 632, "text": "536 double-occupancy and 96 triple-occupancy places (official Residential Experience page)"},
        "hostels": [
            {"name": "Dorothy and Ti-Hua KOO Building (South Block)", "nameZh": "顧鐵華費肇芬伉儷樓", "osmId": "way/194547402"},
            {"name": "North Block", "nameZh": "和聲書院北座", "osmId": "way/194547400"},
        ],
        "notes": ["The South Block is the Dorothy and Ti-Hua KOO Building, so both hostel blocks are mapped."],
    },
    {
        "college": "Wu Yee Sun College",
        "collegeZh": "伍宜孫書院",
        "sources": ["https://wys.cuhk.edu.hk/cms/hostel-introduction"],
        "verify": ["604 students in 302 twin rooms", "East Block", "West Block"],
        "capacity": {"places": 604, "text": "604 students in 302 twin rooms (official Hostel Introduction)"},
        "hostels": [
            {"name": "Wu Yee Sun College Student Hostel East Block", "nameZh": "伍宜孫書院學生宿舍東座", "osmId": None},
            {"name": "Wu Yee Sun College Student Hostel West Block", "nameZh": "伍宜孫書院學生宿舍西座", "osmId": None},
        ],
        "notes": [
            "The hostel blocks are labelled on the official CUHK campus map but are not separately mapped in OpenStreetMap; they are covered by the college feature way/194547401. A further hostel with about 250 places is planned for 2027 (college admission page).",
            "The nearby 如日坊 House of Sunny Living (way/544797036) is a college wellness programme venue, not a hostel.",
        ],
    },
]


def _aia_verified_context():
    global _AIA_CONTEXT
    if _AIA_CONTEXT is not None:
        return _AIA_CONTEXT
    ctx = ssl.create_default_context(cafile=CAFILE) if CAFILE else ssl.create_default_context()
    for url, expected_sha256 in INTERMEDIATE_CA_CERTS:
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(request, timeout=30) as response:
            der = response.read()
        actual_sha256 = hashlib.sha256(der).hexdigest()
        if actual_sha256 != expected_sha256:
            raise ssl.SSLError(f"Intermediate CA digest mismatch for {url}: {actual_sha256}")
        ctx.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(der))
    _AIA_CONTEXT = ctx
    return ctx


def fetch(url):
    last_error = None
    contexts = [CONTEXT]
    for _ in range(RETRIES):
        for ctx in list(contexts):
            try:
                request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(request, timeout=60, context=ctx) as response:
                    return response.read()
            except urllib.request.URLError as error:
                last_error = error
                reason = getattr(error, "reason", None)
                if isinstance(reason, ssl.SSLCertVerificationError) and len(contexts) == 1:
                    contexts.append(_aia_verified_context())
                    break
                time.sleep(2)
            except Exception as error:
                last_error = error
                time.sleep(2)
    raise last_error


def page_text(url):
    raw = fetch(url)
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        html = raw.decode("latin-1")
    html = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", html, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", html)
    replacements = {"&nbsp;": " ", "&#160;": " ", "&amp;": "&", "&#8211;": "-", "&ndash;": "-",
                    "&#8217;": "'", "&#39;": "'", "&eacute;": "é", "&quot;": '"'}
    for entity, value in replacements.items():
        text = text.replace(entity, value)
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        raise RuntimeError("empty page text (possible bot challenge)")
    return text


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data/cuhk-hostels.json")
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    colleges = []
    failures = 0
    for entry in COLLEGES:
        checked = []
        merged_text = ""
        for url in entry["sources"]:
            try:
                merged_text += " " + page_text(url)
                checked.append({"url": url, "checkedAt": fetched_at, "ok": True})
            except Exception as error:
                failures += 1
                checked.append({"url": url, "checkedAt": fetched_at, "ok": False, "error": f"{type(error).__name__}: {error}"})
        if merged_text:
            missing = [needle for needle in entry["verify"] if needle not in merged_text]
            if missing:
                raise SystemExit(f"{entry['college']}: official page no longer contains {missing}")
        record = {
            "college": entry["college"],
            "collegeZh": entry["collegeZh"],
            "hostels": entry["hostels"],
            "capacity": entry.get("capacity"),
            "sources": checked,
        }
        if entry.get("notes"):
            record["notes"] = entry["notes"]
        colleges.append(record)
        print(f"{entry['college']}: {len(entry['hostels'])} hostels, "
              f"{sum(1 for source in checked if source['ok'])}/{len(checked)} sources fetched")

    snapshot = {
        "fetchedAt": fetched_at,
        "description": "Student hostels of the nine CUHK colleges, audited against each college's official website.",
        "colleges": colleges,
    }
    path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n")
    total = sum(len(record["hostels"]) for record in colleges)
    print(f"wrote {path} with {len(colleges)} colleges, {total} hostel entries, {failures} fetch failures")


if __name__ == "__main__":
    main()
