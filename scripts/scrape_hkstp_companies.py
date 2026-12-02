"""Scrape the HKSTP company directory into a static snapshot.

Usage: python3 scripts/scrape_hkstp_companies.py [output.json]

The page at https://www.hkstp.org/en/directory renders its company list
client-side from a Sitecore CognitiveSearch endpoint. The script reads the
endpoint path and its data-query-* parameters straight out of the directory
page HTML, then walks the search API page by page (the server caps pageSize
at 16) and stores every company's name, technology-cluster tags and profile
path. Names are de-duplicated and sorted case-insensitively.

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
from datetime import datetime, timezone
from pathlib import Path

DIRECTORY_URL = "https://www.hkstp.org/en/directory"
ORIGIN = "https://www.hkstp.org"
PAGE_SIZE = 16
RETRIES = 3
DELAY_SECONDS = 0.3
BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": DIRECTORY_URL,
    "X-Requested-With": "XMLHttpRequest",
}

# The search endpoint is declared on the page as data attributes of the
# directory filter component: data-key plus data-query-<name>=<value>.
ATTRIBUTE_PATTERN = re.compile(r'data-([a-z-]+)="([^"]*)"')


def fetch(url: str) -> bytes:
    last_error: Exception | None = None
    for attempt in range(RETRIES):
        try:
            request = urllib.request.Request(url, headers=BROWSER_HEADERS)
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
    page_html = fetch(DIRECTORY_URL).decode("utf-8", "replace")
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
                "url": ORIGIN + str(entry.get("url", "")).split("?")[0] if entry.get("url") else None,
            })
        if total is not None and len(companies) >= int(total):
            break
        page += 1
        time.sleep(DELAY_SECONDS)
    return sorted(companies.values(), key=lambda company: company["name"].casefold())


def main() -> None:
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent.parent / "public/data/hkstp-companies.json"
    companies = scrape_companies()
    snapshot = {
        "id": "hkstp-companies",
        "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": DIRECTORY_URL,
        "attribution": "\u00a9 Hong Kong Science & Technology Parks Corporation, https://www.hkstp.org/en/directory",
        "companies": companies,
    }
    output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    categories: dict[str, int] = {}
    for company in companies:
        for category in company["categories"]:
            categories[category] = categories.get(category, 0) + 1
    print(f"{len(companies)} companies written to {output}")
    for category, count in sorted(categories.items(), key=lambda item: -item[1]):
        print(f"  {count:5d}  {category}")


if __name__ == "__main__":
    main()
