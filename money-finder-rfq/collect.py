"""Read-only collector for explicitly approved public RFQ Atom/RSS feeds.

Only enabled sources whose terms_status is "approved" are polled. The collector
stores public record identifiers, titles, canonical links, and publication dates;
it never submits offers or captures buyer PII.
"""
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
API_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
MAX_FEED_BYTES = 5_000_000
MAX_ENTRIES = 5_000
USER_AGENT = "JBRO-Money-Finder-RFQ/2.0 (+read-only public feed collection)"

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


def load_sources():
    query = urllib.parse.urlencode({
        "select": "source,feed_url,feed_host",
        "enabled": "eq.true",
        "terms_status": "eq.approved",
        "order": "source.asc",
    })
    _, rows = supabase("GET", "mf_rfq_source_registry?" + query)
    return rows or []


def load_feed_state(source):
    query = urllib.parse.urlencode({
        "select": "etag,last_modified",
        "source": "eq." + source,
        "limit": "1",
    })
    _, rows = supabase("GET", "mf_rfq_feed_state?" + query)
    return rows[0] if rows else {}


def local_name(tag):
    return tag.rsplit("}", 1)[-1].lower()


def child_text(node, names):
    wanted = set(names)
    for child in list(node):
        if local_name(child.tag) in wanted and child.text:
            return child.text.strip()
    return None


def entry_link(entry, atom):
    if atom:
        for child in list(entry):
            if local_name(child.tag) == "link":
                rel = (child.attrib.get("rel") or "alternate").lower()
                if rel == "alternate" and child.attrib.get("href"):
                    return child.attrib["href"].strip()
        return None
    return child_text(entry, {"link"})


def canonical_public_url(value, expected_host):
    if not value:
        return None
    parsed = urllib.parse.urlparse(value)
    host = (parsed.hostname or "").lower().rstrip(".")
    if (
        parsed.scheme.lower() != "https"
        or host != expected_host
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
    ):
        return None
    # Drop tracking parameters and fragments from stored public record links.
    return urllib.parse.urlunparse(("https", host, parsed.path or "/", "", "", ""))


def parse_feed(data, source, feed_host):
    root = ET.fromstring(data)
    root_kind = local_name(root.tag)
    atom = root_kind == "feed" or "atom" in root.tag.lower()
    if not atom and root_kind != "rss":
        raise RuntimeError("Unsupported feed format; expected Atom or RSS 2.0")

    entries = []
    if atom:
        entries = [node for node in list(root) if local_name(node.tag) == "entry"]
    else:
        channel = next(
            (node for node in list(root) if local_name(node.tag) == "channel"),
            None,
        )
        if channel is not None:
            entries = [node for node in list(channel) if local_name(node.tag) == "item"]

    if len(entries) > MAX_ENTRIES:
        raise RuntimeError("Feed exceeded the 5,000-entry safety limit")

    rows = {}
    for entry in entries:
        external_id = child_text(entry, {"id", "guid"})
        title = child_text(entry, {"title"})
        link = canonical_public_url(entry_link(entry, atom), feed_host)
        if not external_id or not title or not link:
            continue
        rows[external_id] = {
            "source": source,
            "external_id": external_id.strip(),
            "title": title.strip(),
            "source_url": link,
            "published_at": child_text(
                entry, {"published", "updated", "pubdate", "date"}
            ),
            "last_seen_at": datetime.now(timezone.utc).isoformat(),
        }
    return list(rows.values())


class SameHostRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, expected_host):
        super().__init__()
        self.expected_host = expected_host

    def redirect_request(self, request, response, code, message, headers, new_url):
        destination = urllib.parse.urlparse(new_url)
        host = (destination.hostname or "").lower().rstrip(".")
        if destination.scheme.lower() != "https" or host != self.expected_host:
            raise RuntimeError("Feed redirected outside its approved HTTPS host")
        return super().redirect_request(
            request, response, code, message, headers, new_url
        )


def fetch_feed(feed_url, feed_host, state):
    headers = {
        "Accept": "application/atom+xml, application/rss+xml, application/xml, text/xml",
        "User-Agent": USER_AGENT,
    }
    if state.get("etag"):
        headers["If-None-Match"] = state["etag"]
    if state.get("last_modified"):
        headers["If-Modified-Since"] = state["last_modified"]

    request = urllib.request.Request(feed_url, headers=headers)
    try:
        opener = urllib.request.build_opener(SameHostRedirectHandler(feed_host))
        with opener.open(request, timeout=30) as response:
            payload = response.read(MAX_FEED_BYTES + 1)
            if len(payload) > MAX_FEED_BYTES:
                raise RuntimeError("Feed exceeded the 5 MB safety limit")
            return (
                response.status,
                payload,
                response.headers.get("ETag"),
                response.headers.get("Last-Modified"),
            )
    except urllib.error.HTTPError as error:
        if error.code == 304:
            return (
                304,
                b"",
                state.get("etag"),
                state.get("last_modified"),
            )
        if error.code == 429:
            retry_after = error.headers.get("Retry-After", "unspecified")
            raise RuntimeError(
                "Source rate limited this poll; Retry-After=" + retry_after
            ) from error
        raise


def save_state(source, etag, last_modified, status, count):
    row = {
        "source": source,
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


def upsert_items(rows):
    if not rows:
        return
    query = urllib.parse.urlencode({"on_conflict": "source,external_id"})
    supabase(
        "POST",
        "mf_rfq_items?" + query,
        rows,
        prefer="resolution=merge-duplicates,return=minimal",
    )


def validated_source(source):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,49}", source or ""):
        raise RuntimeError("Invalid source identifier in registry")
    return source


def process_source(source_row):
    source = validated_source(source_row.get("source"))
    feed_url = source_row.get("feed_url")
    feed_host = (source_row.get("feed_host") or "").lower().rstrip(".")
    parsed_feed = urllib.parse.urlparse(feed_url or "")
    if (
        parsed_feed.scheme.lower() != "https"
        or (parsed_feed.hostname or "").lower().rstrip(".") != feed_host
        or parsed_feed.username
        or parsed_feed.password
        or parsed_feed.port not in (None, 443)
    ):
        raise RuntimeError("Registry feed URL must use HTTPS on its approved host")

    state = load_feed_state(source)
    status, payload, etag, last_modified = fetch_feed(feed_url, feed_host, state)
    if status == 304:
        save_state(source, etag, last_modified, status, 0)
        print(source + ": unchanged (HTTP 304); no RFQ records written.")
        return

    rows = parse_feed(payload, source, feed_host)
    upsert_items(rows)
    save_state(
        source,
        etag or state.get("etag"),
        last_modified or state.get("last_modified"),
        status,
        len(rows),
    )
    print(source + ": HTTP", status, "- upserted", len(rows), "public RFQs.")


def main():
    sources = load_sources()
    if not sources:
        raise RuntimeError("No enabled, terms-approved RFQ feeds are registered")

    failures = []
    for source_row in sources:
        source = source_row.get("source", "unknown")
        try:
            process_source(source_row)
        except Exception as error:
            failures.append(source + ": " + str(error))
            print("ERROR", failures[-1])

    if failures:
        raise RuntimeError("One or more RFQ feeds failed: " + "; ".join(failures))


if __name__ == "__main__":
    main()
