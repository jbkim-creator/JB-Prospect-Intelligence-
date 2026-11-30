"""Read-only NetROQ RFQ feed collector with conditional requests."""
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

SOURCE = "netroq"
FEED = "https://netroq.com/feed/rfq.xml"
SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
API_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
if not API_KEY:
    raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY is required")

def api_headers(*, prefer=None):
    headers = {"apikey": API_KEY, "Content-Type": "application/json"}
    # Supabase legacy JWT keys require Authorization; sb_secret_* keys do not.
    if not API_KEY.startswith("sb_secret_"):
        headers["Authorization"] = "Bearer " + API_KEY
    if prefer:
        headers["Prefer"] = prefer
    return headers

def supabase(method, table_query, payload=None, *, prefer=None):
    url = SUPABASE_URL + "/rest/v1/" + table_query
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url, data=data, headers=api_headers(prefer=prefer), method=method
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read()
        return response.status, json.loads(body) if body else None

def load_feed_state():
    query = urllib.parse.urlencode({
        "select": "etag,last_modified",
        "source": "eq." + SOURCE,
        "limit": "1",
    })
    _, rows = supabase("GET", "mf_rfq_feed_state?" + query)
    return rows[0] if rows else {}

def parse_feed(data):
    root = ET.fromstring(data)
    ns = {"a": "http://www.w3.org/2005/Atom"}
    rows = {}
    for entry in root.findall("a:entry", ns):
        external_id = entry.findtext("a:id", namespaces=ns)
        title = entry.findtext("a:title", namespaces=ns)
        link_node = entry.find("a:link", ns)
        link = link_node.get("href") if link_node is not None else None
        if not external_id or not title or not link:
            continue
        parsed = urllib.parse.urlparse(link)
        if parsed.scheme != "https" or parsed.hostname != "netroq.com" or not parsed.path.startswith("/rfq/"):
            continue
        rows[external_id] = {
            "source": SOURCE,
            "external_id": external_id,
            "title": title.strip(),
            "source_url": link,
            "published_at": entry.findtext("a:published", namespaces=ns),
            "last_seen_at": datetime.now(timezone.utc).isoformat(),
        }
    return list(rows.values())

def fetch_feed(state):
    headers = {
        "Accept": "application/atom+xml",
        "User-Agent": "JBRO-Money-Finder-RFQ/1.1",
    }
    if state.get("etag"):
        headers["If-None-Match"] = state["etag"]
    if state.get("last_modified"):
        headers["If-Modified-Since"] = state["last_modified"]
    request = urllib.request.Request(FEED, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read(5_000_001)
            if len(payload) > 5_000_000:
                raise RuntimeError("NetROQ feed exceeded the 5 MB safety limit")
            return response.status, payload, response.headers.get("ETag"), response.headers.get("Last-Modified")
    except urllib.error.HTTPError as error:
        if error.code == 304:
            return 304, b"", state.get("etag"), state.get("last_modified")
        if error.code == 429:
            retry_after = error.headers.get("Retry-After", "unspecified")
            raise RuntimeError("NetROQ rate limited this poll; Retry-After=" + retry_after) from error
        raise

def save_state(etag, last_modified, status, count):
    row = {
        "source": SOURCE,
        "etag": etag,
        "last_modified": last_modified,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "last_status": status,
        "last_item_count": count,
    }
    supabase(
        "POST",
        "mf_rfq_feed_state?on_conflict=source",
        [row],
        prefer="resolution=merge-duplicates,return=minimal",
    )

def main():
    state = load_feed_state()
    status, payload, etag, last_modified = fetch_feed(state)
    if status == 304:
        save_state(etag, last_modified, status, 0)
        print("NetROQ feed unchanged (HTTP 304); no RFQ records written.")
        return

    rows = parse_feed(payload)
    if rows:
        query = urllib.parse.urlencode({
            "on_conflict": "source,external_id",
        })
        supabase(
            "POST",
            "mf_rfq_items?" + query,
            rows,
            prefer="resolution=merge-duplicates,return=minimal",
        )
    save_state(
        etag or state.get("etag"),
        last_modified or state.get("last_modified"),
        status,
        len(rows),
    )
    print("NetROQ feed HTTP", status, "- upserted", len(rows), "public RFQs.")

if __name__ == "__main__":
    main()
