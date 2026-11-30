"""Read-only collector for terms-approved public RFQ feeds.

NetROQ uses Atom. OROBO uses its documented public RFQ RSS feed.
All imports start in a human review route; the collector never submits offers
or stores buyer contact details.
"""
import html
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
API_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
MAX_FEED_BYTES = 5_000_000
MAX_ENTRIES = 5_000
USER_AGENT = "JBRO-Money-Finder-RFQ/3.0 (+read-only public feed collection)"
OROBO_INITIAL_SINCE = "2026-11-06T00:00:00Z"

if not API_KEY:
    raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY is required")


def api_headers(*, prefer=None):
    headers = {"apikey": API_KEY, "Content-Type": "application/json"}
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
        "select": "etag,last_modified,cursor,last_error,consecutive_failures,successful_polls",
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


def country_value(value):
    if isinstance(value, dict):
        value = value.get("name") or value.get("country") or value.get("code")
    if isinstance(value, str):
        return value.strip() or None
    return None


def parse_date_value(value):
    if not value or not isinstance(value, str):
        return None
    value = value.strip()
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).date()
    except ValueError:
        try:
            return parsedate_to_datetime(value).date()
        except (TypeError, ValueError, OverflowError):
            return None


def triage_priority(deadline):
    if deadline is None:
        return 5
    today = datetime.now(timezone.utc).date()
    days_left = (deadline - today).days
    if days_left < 0:
        return 5
    if days_left <= 3:
        return 1
    if days_left <= 7:
        return 2
    if days_left <= 30:
        return 3
    return 4


def canonical_public_url(value, expected_host):
    if not value:
        return None
    value = urllib.parse.urljoin("https://" + expected_host + "/", str(value).strip())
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
    return urllib.parse.urlunparse(("https", host, parsed.path or "/", "", "", ""))


def make_record(source, external_id, title, link, published, deadline, country, host, quantity=None):
    external_id = str(external_id or "").strip()
    title = html.unescape(str(title or "")).strip()
    quantity = str(quantity).strip() if isinstance(quantity, (str, int, float)) and not isinstance(quantity, bool) else ""
    if not re.search(r"[1-9]", quantity) or len(quantity) > 100:
        quantity = ""
    source_url = canonical_public_url(link, host)
    if not external_id or not title or not source_url:
        return None

    deadline_date = parse_date_value(str(deadline)) if deadline else None
    route = "excluded" if deadline_date and deadline_date < datetime.now(timezone.utc).date() else "review"
    priority = triage_priority(deadline_date)
    missing = []
    if deadline_date is None:
        missing.append("deadline")
    if not country:
        missing.append("destination country")
    return {
        "item": {
            "source": source,
            "external_id": external_id,
            "title": title,
            "feed_quantity": quantity or None,
            "source_url": source_url,
            "published_at": str(published).strip() if published else None,
            "last_seen_at": datetime.now(timezone.utc).isoformat(),
        },
        "qualification": {
            "source": source,
            "external_id": external_id,
            "deadline": deadline_date.isoformat() if deadline_date else None,
            "country": country,
            "preferred_route": route,
            "priority": priority,
            "private_verified": False,
            "stock_verified": False,
            "partner_approved": False,
            "export_cleared": False,
        },
        "route": {
            "source": source,
            "external_id": external_id,
            "route": route,
            "dnc_checked": False,
            "fee_confirmed": False,
            "consent_confirmed": False,
            "notes": "Auto-imported from an approved public feed. No supplier outreach is authorized. Missing fields: "
                     + (", ".join(missing) if missing else "none"),
        },
    }


def parse_atom_rss(data, source, feed_host):
    root = ET.fromstring(data)
    root_kind = local_name(root.tag)
    atom = root_kind == "feed" or "atom" in root.tag.lower()
    if not atom and root_kind != "rss":
        raise RuntimeError("Unsupported feed format; expected Atom or RSS 2.0")

    if atom:
        entries = [node for node in list(root) if local_name(node.tag) == "entry"]
    else:
        channel = next(
            (node for node in list(root) if local_name(node.tag) == "channel"),
            None,
        )
        entries = (
            [node for node in list(channel) if local_name(node.tag) == "item"]
            if channel is not None else []
        )
    if len(entries) > MAX_ENTRIES:
        raise RuntimeError("Feed exceeded the 5,000-entry safety limit")

    records = []
    for entry in entries:
        link = None
        if atom:
            for child in list(entry):
                if local_name(child.tag) == "link":
                    rel = (child.attrib.get("rel") or "alternate").lower()
                    if rel == "alternate" and child.attrib.get("href"):
                        link = child.attrib["href"].strip()
                        break
        else:
            link = child_text(entry, {"link"})

        record = make_record(
            source=source,
            external_id=child_text(entry, {"id", "guid"}),
            title=child_text(entry, {"title"}),
            link=link,
            published=child_text(entry, {"published", "updated", "pubdate", "date"}),
            deadline=child_text(entry, {"deadline", "closing_date", "closingdate", "expires"}),
            country=country_value(child_text(entry, {"country", "delivery_country", "destination_country"})),
            host=feed_host,
            quantity=child_text(entry, {"quantity", "qty", "requested_quantity"}),
        )
        if record:
            records.append(record)
    return records, None


def parse_orobo_changes(data, feed_host):
    payload = json.loads(data.decode("utf-8"))
    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise RuntimeError("OROBO changes response did not contain an items array")
    items = payload["items"]
    if len(items) > MAX_ENTRIES:
        raise RuntimeError("OROBO changes response exceeded the 5,000-item safety limit")

    records = []
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").lower()
        if kind and not kind.startswith("rfq"):
            continue
        record = make_record(
            source="orobo",
            external_id=item.get("id") or item.get("rfq_id") or item.get("external_id"),
            title=item.get("title") or item.get("summary") or item.get("name"),
            link=item.get("url") or item.get("link") or item.get("source_url"),
            published=item.get("published_at") or item.get("created_at") or item.get("date"),
            deadline=item.get("deadline") or item.get("closing_date") or item.get("needed_by"),
            country=country_value(
                item.get("country") or item.get("delivery_country") or item.get("destination_country")
            ),
            host=feed_host,
            quantity=item.get("quantity") or item.get("qty") or item.get("requested_quantity"),
        )
        if record:
            records.append(record)
    cursor = payload.get("next_since")
    if not isinstance(cursor, str) or not cursor.strip():
        raise RuntimeError("OROBO changes response did not provide next_since")
    return records, cursor.strip()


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


def source_request_url(source, feed_url, state):
    if source != "orobo":
        return feed_url
    parsed = urllib.parse.urlparse(feed_url)
    if not parsed.path.endswith("/api/v1/changes.json"):
        return feed_url
    params = urllib.parse.parse_qs(parsed.query)
    params["kinds"] = ["rfq"]
    params["since"] = [state.get("cursor") or OROBO_INITIAL_SINCE]
    return urllib.parse.urlunparse(
        parsed._replace(query=urllib.parse.urlencode(params, doseq=True))
    )


class SourceRateLimited(RuntimeError):
    status_code = 429


def fetch_feed(source, feed_url, feed_host, state):
    request_url = source_request_url(source, feed_url, state)
    headers = {
        "Accept": "application/json" if urllib.parse.urlparse(request_url).path.endswith("/api/v1/changes.json") else
                  "application/atom+xml, application/rss+xml, application/xml, text/xml",
        "User-Agent": USER_AGENT,
    }
    if state.get("etag"):
        headers["If-None-Match"] = state["etag"]
    if state.get("last_modified"):
        headers["If-Modified-Since"] = state["last_modified"]

    request = urllib.request.Request(request_url, headers=headers)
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
            return 304, b"", state.get("etag"), state.get("last_modified")
        if error.code == 429:
            retry_after = error.headers.get("Retry-After", "unspecified")
            raise SourceRateLimited(
                "Source rate limited this poll; Retry-After=" + retry_after
            ) from error
        raise


def upsert_rows(table, rows, conflict, *, resolution="resolution=merge-duplicates"):
    if not rows:
        return
    query = urllib.parse.urlencode({"on_conflict": conflict})
    supabase(
        "POST",
        table + "?" + query,
        rows,
        prefer=resolution + ",return=minimal",
    )


def ensure_review_rows(records):
    if not records:
        return
    # A feed can repeat an entry within one poll. Postgres expects unique conflict keys.
    records = list({(row["item"]["source"], row["item"]["external_id"]): row for row in records}.values())
    upsert_rows(
        "mf_rfq_items",
        [record["item"] for record in records],
        "source,external_id",
    )
    # Do not overwrite human qualification or route decisions on later polls.
    upsert_rows(
        "mf_rfq_qualification",
        [record["qualification"] for record in records],
        "source,external_id",
        resolution="resolution=ignore-duplicates",
    )
    upsert_rows(
        "mf_rfq_routes",
        [record["route"] for record in records],
        "source,external_id",
        resolution="resolution=ignore-duplicates",
    )


def save_state(source, previous, etag, last_modified, status, count, cursor=None):
    now = datetime.now(timezone.utc).isoformat()
    row = {
        "source": source,
        "etag": etag or previous.get("etag"),
        "last_modified": last_modified or previous.get("last_modified"),
        "cursor": cursor or previous.get("cursor"),
        "checked_at": now,
        "last_status": status,
        "last_item_count": count,
        "last_error": None,
        "consecutive_failures": 0,
        "last_success_at": now,
        "successful_polls": int(previous.get("successful_polls") or 0) + 1,
    }
    upsert_rows("mf_rfq_feed_state", [row], "source")


def save_failure(source, error):
    previous = load_feed_state(source)
    status = (
        error.code if isinstance(error, urllib.error.HTTPError)
        else getattr(error, "status_code", None)
    )
    row = {
        "source": source,
        "etag": previous.get("etag"),
        "last_modified": previous.get("last_modified"),
        "cursor": previous.get("cursor"),
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "last_status": status,
        "last_item_count": 0,
        "last_error": (str(error) or type(error).__name__)[:1000],
        "consecutive_failures": int(previous.get("consecutive_failures") or 0) + 1,
        "last_success_at": previous.get("last_success_at"),
        "successful_polls": int(previous.get("successful_polls") or 0),
    }
    upsert_rows("mf_rfq_feed_state", [row], "source")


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
    status, payload, etag, last_modified = fetch_feed(source, feed_url, feed_host, state)
    if status == 304:
        save_state(source, state, etag, last_modified, status, 0)
        print(source + ": unchanged (HTTP 304); no RFQ records written.")
        return

    if urllib.parse.urlparse(feed_url).path.endswith("/api/v1/changes.json"):
        records, cursor = parse_orobo_changes(payload, feed_host)
    else:
        records, cursor = parse_atom_rss(payload, source, feed_host)

    ensure_review_rows(records)
    save_state(source, state, etag, last_modified, status, len(records), cursor)
    print(source + ": HTTP", status, "- processed", len(records), "public RFQs.")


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
            message = source + ": " + str(error)
            try:
                save_failure(source, error)
            except Exception as state_error:
                message += " (could not persist health state: " + str(state_error) + ")"
            failures.append(message)
            print("ERROR", message)

    if failures:
        raise RuntimeError("One or more RFQ feeds failed: " + "; ".join(failures))


if __name__ == "__main__":
    main()
