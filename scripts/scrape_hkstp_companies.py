"""Scrape the HKSTP company directory into a static snapshot.

Usage: python3 scripts/scrape_hkstp_companies.py [output.json]

The page at https://www.hkstp.org/en/directory renders its company list
client-side from a Sitecore CognitiveSearch endpoint. The script reads the
endpoint path and its data-query-* parameters straight out of the directory
page HTML, then walks the search API page by page (the server caps pageSize
at 16) and stores every company's name, technology-cluster tags and profile
path. Names are de-duplicated and sorted case-insensitively.

Each company profile page is then fetched to record the contact address
shown on the page, and the HKSTP building is extracted from it ("Building
19W", "InnoCentre", ...). Addresses are self-reported by the companies and
unverified. The full address text is kept so nothing is lost by the parse.

The result is a static snapshot, not live data; membership of the park
changes over time. Source: HKSTP company directory,
(c) Hong Kong Science & Technology Parks Corporation; see DATA-LICENSE.md.
"""
import html as html_module
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

DIRECTORY_URL = "https://www.hkstp.org/en/directory"
ORIGIN = "https://www.hkstp.org"
PAGE_SIZE = 16
RETRIES = 3
DELAY_SECONDS = 0.3
PROFILE_WORKERS = 8
BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": DIRECTORY_URL,
    "X-Requested-With": "XMLHttpRequest",
}
HTML_HEADERS = {**BROWSER_HEADERS, "Accept": "text/html"}

# The search endpoint is declared on the page as data attributes of the
# directory filter component: data-key plus data-query-<name>=<value>.
ATTRIBUTE_PATTERN = re.compile(r'data-([a-z-]+)="([^"]*)"')
ADDRESS_PATTERN = re.compile(
    r't-company-contact address"[^>]*>\s*<i class="icon"[^>]*></i><span[^>]*>(.*?)</span>', re.S
)
BUILDING_PATTERN = re.compile(r"Building\s+([0-9]+[A-Z]|[A-Z]+)", re.I)
KNOWN_BUILDINGS = ("InnoCentre", "InnoCell", "Charles K. Kao Auditorium")


def fetch(url: str, headers: dict[str, str] = BROWSER_HEADERS) -> bytes:
    last_error: Exception | None = None
    for attempt in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except Exception as error:  # noqa: BLE001 - retry any transport failure
            last_error = error
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Could not fetch {url}: {last_error}")


def search_settings(page_html: str) -> tuple[str, dict[str, str]]:
    match = re.search(r'x-data="globalFilter"[^>]*', page_html)
    if not match:
        raise RuntimeError("The directory filter component was not found on the page.")
    attributes = dict(ATTRIBUTE_PATTERN.findall(match.group(0)))
    endpoint = attributes.get("key")
    if not endpoint:
        raise RuntimeError("The directory search endpoint (data-key) was not found.")
    dynamic = {
        name[len("query-"):].replace("-", ""): value
        for name, value in attributes.items()
        if name.startswith("query-")
    }
    return endpoint, dynamic


def scrape_companies() -> list[dict]:
    page_html = fetch(DIRECTORY_URL, HTML_HEADERS).decode("utf-8", "replace")
    endpoint, dynamic = search_settings(page_html)
    companies: dict[str, dict] = {}
    page = 1
    total = None
    while True:
        params: dict[str, str] = {"page": str(page), "pageSize": str(PAGE_SIZE), "alphabet": "all", **dynamic}
        payload = json.loads(fetch(f"{ORIGIN}{endpoint}?{urllib.parse.urlencode(params)}").decode("utf-8", "replace"))
        results = payload.get("results") or []
        total = payload.get("totalCount", total)
        if not results:
            break
        for entry in results:
            name = html_module.unescape(str(entry.get("title", ""))).strip()
            if not name:
                continue
            companies.setdefault(name, {
                "name": name,
                "categories": sorted({str(tag.get("label", "")).strip() for tag in entry.get("tags", []) if tag.get("label")}),
                "url": ORIGIN + urllib.parse.quote(str(entry.get("url", "")).split("?")[0]) if entry.get("url") else None,
            })
        if total is not None and len(companies) >= int(total):
            break
        page += 1
        time.sleep(DELAY_SECONDS)
    return sorted(companies.values(), key=lambda company: company["name"].casefold())


def extract_building(address: str) -> str | None:
    for known in KNOWN_BUILDINGS:
        if known.lower() in address.lower():
            return known
    for match in BUILDING_PATTERN.finditer(address):
        token = match.group(1)
        if not re.fullmatch(r"no\.?", token, re.I):
            return f"Building {token.upper()}"
    return None


def fetch_address(company: dict) -> None:
    company["address"] = None
    company["building"] = None
    if not company["url"]:
        return
    try:
        profile = fetch(company["url"], HTML_HEADERS).decode("utf-8", "replace")
    except RuntimeError:
        return
    match = ADDRESS_PATTERN.search(profile)
    if not match:
        return
    address = html_module.unescape(re.sub(r"<[^>]+>", " ", match.group(1)))
    address = re.sub(r"\s+,", ",", re.sub(r",\s*", ", ", re.sub(r"\s+", " ", address))).strip().rstrip(",")
    company["address"] = address or None
    company["building"] = extract_building(address) if address else None


def main() -> None:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent.parent / "public/data/hkstp-companies.json"
    companies = scrape_companies()
    with ThreadPoolExecutor(max_workers=PROFILE_WORKERS) as pool:
        for index, _ in enumerate(pool.map(fetch_address, companies)):
            if (index + 1) % 100 == 0:
                print(f"  profiles {index + 1}/{len(companies)}")
    snapshot = {
        "id": "hkstp-companies",
        "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": DIRECTORY_URL,
        "attribution": "\u00a9 Hong Kong Science & Technology Parks Corporation, https://www.hkstp.org/en/directory",
        "companies": companies,
    }
    output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    categories: dict[str, int] = {}
    buildings: dict[str, int] = {}
    for company in companies:
        for category in company["categories"]:
            categories[category] = categories.get(category, 0) + 1
        if company["building"]:
            buildings[company["building"]] = buildings.get(company["building"], 0) + 1
    addressed = sum(1 for company in companies if company["address"])
    print(f"{len(companies)} companies ({addressed} with address) written to {output}")
    for category, count in sorted(categories.items(), key=lambda item: -item[1]):
        print(f"  {count:5d}  {category}")
    for building, count in sorted(buildings.items(), key=lambda item: -item[1]):
        print(f"  {count:5d}  {building}")


if __name__ == "__main__":
    main()
