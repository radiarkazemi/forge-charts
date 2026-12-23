#!/usr/bin/env python3
"""Cross-device Forge profile sync (layouts, favorites, candle styles).

HTTP (port FORGE_PROFILE_PORT, default 8010):
  GET  /health
  GET  /v1/profile          Authorization: Bearer <syncKey>
  PUT  /v1/profile          Authorization: Bearer <syncKey>
       body: { "accountKey": "<sha256 hex>", "updatedAt": <ms>, "payload": { ... } }

accountKey = SHA-256(lowercase username)
syncKey    = SHA-256(username + "\\n" + password)   # derived client-side at login

Stored in Mongo db `forge` collection `profiles`.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import time

import aiohttp
from aiohttp import web

import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from profile_summary import summarize_profile  # noqa: E402
from pymongo import MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

LOG = logging.getLogger("forge.profile_sync")

MONGO_URI = os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27017/")
MONGO_DB = os.environ.get("FORGE_PROFILE_DB", "forge")
MONGO_COLL = os.environ.get("FORGE_PROFILE_COLL", "profiles")
HOST = os.environ.get("FORGE_PROFILE_HOST", "127.0.0.1")
PORT = int(os.environ.get("FORGE_PROFILE_PORT", "8010"))
MAX_PAYLOAD_BYTES = int(os.environ.get("FORGE_PROFILE_MAX_BYTES", str(8 * 1024 * 1024)))
ACCESS_ME = os.environ.get("FORGE_ACCESS_ME_URL", "https://forgechart.ir/api/forge-access/v1/me")
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._%+\-@]{2,63}$")

_client: MongoClient | None = None
# An open chart used to download the whole layout every 1.5s. Serve the blob
# at most this often per account; the timestamp check is always allowed.
_FULL_MIN_SEC = 15.0
_last_full: dict[str, float] = {}
_GET_IP: dict[str, list[float]] = {}
_PUT_IP: dict[str, list[float]] = {}
_PRESENCE_IP: dict[str, list[float]] = {}


def _client_ip(request: web.Request) -> str:
    forwarded = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    return forwarded or request.remote or "0.0.0.0"


def _ip_burst_ok(bucket: dict[str, list[float]], ip: str, window: float, burst: int) -> bool:
    now = time.monotonic()
    recent = [stamp for stamp in bucket.get(ip, []) if now - stamp < window]
    if len(recent) >= burst:
        bucket[ip] = recent
        return False
    recent.append(now)
    bucket[ip] = recent[-burst * 2 :]
    return True


def mongo():
    global _client
    if _client is None:
        _client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=4_000)
    return _client[MONGO_DB]


def coll():
    return mongo()[MONGO_COLL]


def people_coll():
    return mongo()["people"]


def bearer(request: web.Request) -> str | None:
    raw = request.headers.get("Authorization") or ""
    if raw.lower().startswith("bearer "):
        tok = raw[7:].strip()
        return tok or None
    return (request.headers.get("X-Forge-Sync-Key") or "").strip() or None


def valid_hex(value: str, size: int = 64) -> bool:
    if len(value) != size:
        return False
    try:
        int(value, 16)
        return True
    except ValueError:
        return False


async def health(_: web.Request) -> web.Response:
    try:
        coll().database.client.admin.command("ping")
        return web.json_response({"status": "ok", "mongo": True})
    except Exception as exc:  # noqa: BLE001
        return web.json_response({"status": "degraded", "mongo": False, "error": str(exc)}, status=503)


async def get_profile(request: web.Request) -> web.Response:
    if not _ip_burst_ok(_GET_IP, _client_ip(request), 1.0, 8):
        return web.json_response({"error": "too_many_requests"}, status=429)
    sync_key = bearer(request)
    account_key = (request.rel_url.query.get("accountKey") or "").strip().lower()
    if not sync_key or not valid_hex(sync_key) or not valid_hex(account_key):
        return web.json_response({"error": "unauthorized"}, status=401)
    doc = coll().find_one({"_id": account_key})
    if not doc:
        return web.json_response({"updatedAt": 0, "payload": None, "casVersion": 1})
    # Wrong password / other user's key — never return payload (no account enumeration).
    if doc.get("syncKey") != sync_key:
        return web.json_response({"error": "forbidden"}, status=403)
    # Only the matching accountKey document is returned — never another profile.
    if str(doc.get("_id") or "").lower() != account_key:
        return web.json_response({"error": "forbidden"}, status=403)
    updated_at = int(doc.get("updatedAt") or 0)
    # The open chart asks this often. meta=1 is the timestamp only, so a quiet
    # account does not ship the whole layout blob on every check.
    if (request.rel_url.query.get("meta") or "") == "1":
        return web.json_response({"updatedAt": updated_at, "accountKey": account_key, "casVersion": 1})
    now_mono = time.monotonic()
    last_full = _last_full.get(account_key, 0.0)
    if now_mono - last_full < _FULL_MIN_SEC:
        if request.headers.get("X-Forge-Profile-CAS") == "1":
            # Never mistake a throttled body for a missing profile. The new
            # client waits/retries without PUT; legacy GET behavior stays intact.
            return web.json_response({"error": "profile_body_throttled"}, status=429,
                                     headers={"Retry-After": str(max(1, int(_FULL_MIN_SEC - (now_mono-last_full)) + 1))})
        return web.json_response({"updatedAt": updated_at, "payload": None, "accountKey": account_key, "casVersion": 1})
    _last_full[account_key] = now_mono
    return web.json_response(
        {
            "updatedAt": updated_at,
            "casVersion": 1,
            "payload": doc.get("payload"),
            "accountKey": account_key,
        }
    )


async def put_profile(request: web.Request) -> web.Response:
    if not _ip_burst_ok(_PUT_IP, _client_ip(request), 10.0, 4):
        return web.json_response({"error": "too_many_requests"}, status=429)
    sync_key = bearer(request)
    if not sync_key or not valid_hex(sync_key):
        return web.json_response({"error": "unauthorized"}, status=401)
    import json as _json

    try:
        raw = await request.read()
        if len(raw) > MAX_PAYLOAD_BYTES + 64_000:
            return web.json_response({"error": "payload_too_large"}, status=413)
        body = _json.loads(raw.decode("utf-8"))
    except Exception:  # noqa: BLE001
        return web.json_response({"error": "invalid_json"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "invalid_body"}, status=400)

    account_key = str(body.get("accountKey") or "").strip().lower()
    if not valid_hex(account_key):
        return web.json_response({"error": "bad_account"}, status=400)

    payload = body.get("payload")
    if payload is None or not isinstance(payload, dict):
        return web.json_response({"error": "bad_payload"}, status=400)

    encoded = _json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_PAYLOAD_BYTES:
        return web.json_response({"error": "payload_too_large"}, status=413)

    username = str(body.get("username") or "").strip().lower()
    named = bool(USERNAME_RE.match(username)) and hashlib.sha256(username.encode("utf-8")).hexdigest() == account_key
    expected = body.get("expectedUpdatedAt")
    has_expected = "expectedUpdatedAt" in body
    max_revision = 2**53 - 1
    if has_expected and (type(expected) is not int or not 0 <= expected < max_revision):
        return web.json_response({"error": "bad_revision"}, status=400)
    try:
        client_updated = int(body.get("updatedAt") or 0)
    except (ValueError, TypeError, OverflowError):
        return web.json_response({"error": "bad_revision"}, status=400)
    if not 0 <= client_updated < max_revision:
        return web.json_response({"error": "bad_revision"}, status=400)
    now = int(time.time() * 1000)
    legacy_revision = client_updated or now

    collection = coll()
    existing = collection.find_one({"_id": account_key})

    def conflict(doc):
        # Recheck the same account/key before returning any payload, including
        # after a duplicate-key insert or a failed compare-and-set race.
        if doc and doc.get("syncKey") != sync_key:
            return web.json_response({"error": "forbidden"}, status=403)
        return web.json_response({
            "error": "stale", "casVersion": 1,
            "updatedAt": int((doc or {}).get("updatedAt") or 0),
            "payload": doc.get("payload") if doc else None,
        }, status=409)

    if existing and existing.get("syncKey") and existing.get("syncKey") != sync_key:
        return web.json_response({"error": "forbidden"}, status=403)
    revision = int((existing or {}).get("updatedAt") or 0)
    old_payload = (existing or {}).get("payload")
    cas_required = isinstance(old_payload, dict) and old_payload.get("_forgeCasRequired") is True
    if cas_required and not has_expected:
        return web.json_response({"error": "reload_required", "casVersion": 1}, status=428)
    stale = (expected != revision or (expected == 0 and existing is not None)) if has_expected else (existing is not None and revision > legacy_revision)
    if stale or revision >= max_revision - 1:
        return conflict(existing)
    safe_payload = dict(payload)
    safe_payload.pop("_forgeCasRequired", None)
    if has_expected or cas_required:
        safe_payload["_forgeCasRequired"] = True
    fields = {
        "syncKey": sync_key,
        "updatedAt": max(now, revision + 1),
        "payload": safe_payload,
        "bytes": len(_json.dumps(safe_payload, separators=(",", ":")).encode("utf-8")),
    }
    if fields["bytes"] > MAX_PAYLOAD_BYTES:
        return web.json_response({"error": "payload_too_large"}, status=413)
    # Preserve the existing name authorization behavior.
    if named:
        fields["username"] = username
    if existing is None:
        # A concurrent creator must not overwrite the winning account or leak
        # that account's data when the supplied sync key does not match.
        try:
            collection.insert_one({"_id": account_key, **fields})
        except DuplicateKeyError:
            return conflict(collection.find_one({"_id": account_key}))
    else:
        # Exact revision + existing sync key in the atomic filter. Missing
        # legacy fields are matched explicitly rather than treated as any value.
        where = {"_id": account_key}
        for field in ("updatedAt", "syncKey"):
            where[field] = existing[field] if field in existing else {"$exists": False}
        doc = collection.find_one_and_update(
            where,
            {"$set": fields},
            upsert=False,
            return_document=ReturnDocument.AFTER,
        )
        if doc is None:
            return conflict(collection.find_one({"_id": account_key}))
    return web.json_response({"ok": True, "updatedAt": fields["updatedAt"], "casVersion": 1})


async def caller_role(request: web.Request) -> str | None:
    token = bearer(request)
    if not token or len(token) > 200:
        return None
    timeout = aiohttp.ClientTimeout(total=4)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(
                ACCESS_ME,
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            ) as resp:
                if resp.status != 200:
                    return None
                data = await resp.json()
    except Exception:  # noqa: BLE001
        LOG.warning("access check failed")
        return None
    role = data.get("role") if isinstance(data, dict) else None
    return role if isinstance(role, str) else None


async def presence(request: web.Request) -> web.Response:
    """Record a sign-up or a sign-in. No password and no safety answers."""
    if not _ip_burst_ok(_PRESENCE_IP, _client_ip(request), 600.0, 40):
        return web.json_response({"error": "too_many_requests"}, status=429)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        return web.json_response({"error": "invalid_json"}, status=400)
    if not isinstance(body, dict):
        return web.json_response({"error": "invalid_body"}, status=400)
    username = "".join(str(body.get("username") or "").split()).lower()[:64]
    if not USERNAME_RE.match(username):
        return web.json_response({"error": "bad_username"}, status=400)
    event = body.get("event")
    if event not in ("signup", "login"):
        return web.json_response({"error": "bad_event"}, status=400)
    site = "development" if body.get("site") == "development" else "product"
    display = str(body.get("displayName") or "").replace("\n", " ").strip()[:48]
    now = int(time.time() * 1000)
    update: dict = {
        "$set": {"lastSeen": now, "site": site},
        "$setOnInsert": {"createdAt": now, "username": username},
        "$inc": {"signups": 1 if event == "signup" else 0, "logins": 1 if event == "login" else 0},
    }
    if display:
        update["$set"]["displayName"] = display
    people_coll().update_one({"_id": username}, update, upsert=True)
    account_key = hashlib.sha256(username.encode("utf-8")).hexdigest()
    coll().update_one({"_id": account_key}, {"$set": {"username": username}})
    return web.json_response({"ok": True})


async def list_people(request: web.Request) -> web.Response:
    """Accounts that signed up or signed in. Chart titles are not accounts."""
    if await caller_role(request) != "owner":
        return web.json_response({"error": "owner_only"}, status=403)
    people = []
    for doc in people_coll().find({}).sort("lastSeen", -1).limit(500):
        people.append(
            {
                "username": str(doc.get("_id") or ""),
                "displayName": str(doc.get("displayName") or ""),
                "site": str(doc.get("site") or "product"),
                "createdAt": int(doc.get("createdAt") or 0),
                "lastSeen": int(doc.get("lastSeen") or 0),
                "signups": int(doc.get("signups") or 0),
                "logins": int(doc.get("logins") or 0),
            }
        )
    return web.json_response({"people": people})


async def directory(request: web.Request) -> web.Response:
    """Product profiles for the owner. Chart bodies and safety answers are omitted."""
    if await caller_role(request) != "owner":
        return web.json_response({"error": "owner_only"}, status=403)
    profiles = []
    for doc in coll().find({}, {"syncKey": 0}).sort("updatedAt", -1).limit(500):
        profiles.append(
            {
                "site": "product",
                "username": str(doc.get("username") or ""),
                "accountKey": str(doc.get("_id") or ""),
                "updatedAt": int(doc.get("updatedAt") or 0),
                **summarize_profile(doc.get("payload")),
            }
        )
    return web.json_response({"profiles": profiles})


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    app = web.Application(client_max_size=MAX_PAYLOAD_BYTES + 64_000)
    app.router.add_get("/health", health)
    app.router.add_get("/v1/directory", directory)
    app.router.add_get("/v1/people", list_people)
    app.router.add_post("/v1/presence", presence)
    app.router.add_get("/v1/profile", get_profile)
    app.router.add_put("/v1/profile", put_profile)
    LOG.info("Forge profile sync on %s:%s", HOST, PORT)
    web.run_app(app, host=HOST, port=PORT, print=None)


if __name__ == "__main__":
    main()
