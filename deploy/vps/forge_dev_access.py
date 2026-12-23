#!/usr/bin/env python3
"""Who may open the development charts (/dev/ and /team/), and their profiles.

Runs on the dev host only. Product sign-in at forgechart.ir/chart/ never calls it.
Standard library only (http.server + sqlite3).

HTTP on FORGE_ACCESS_PORT (default 8020), behind nginx:
  /api/forge-access/  -> /
  /api/forge-dev-profile/ -> /       (same /v1/profile protocol as forge_profile_sync.py)

  POST   /v1/login            {username, password, invite?}      -> {token, username, displayName, role}
  GET    /v1/me               Bearer <token>                      -> {username, displayName, role}
  POST   /v1/logout           Bearer <token>
  GET    /v1/admins           owner                               -> {admins: [...]}
  GET    /v1/users            owner                               -> {users: [...]}  accounts + sign-in requests
  GET    /v1/directory        owner                               -> {profiles: [...]}  dev chart summaries, no safety data
  POST   /v1/admins           owner {username, displayName?}      -> {username, invite?}
  DELETE /v1/admins?username= owner
  POST   /v1/signout-all      owner                               -> {signedOut}
  GET    /v1/profile          Bearer <syncKey>, X-Forge-Access <token>
  PUT    /v1/profile          Bearer <syncKey>, X-Forge-Access <token>

Only the owner grants and revokes. An admin who has no password here yet signs
in once with the invite code the owner was shown; that sets their password.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from profile_summary import summarize_profile  # noqa: E402

LOG = logging.getLogger("forge.dev_access")

DB_PATH = os.environ.get("FORGE_ACCESS_DB", "/var/lib/forge-access/access.db")
HOST = os.environ.get("FORGE_ACCESS_HOST", "127.0.0.1")
PORT = int(os.environ.get("FORGE_ACCESS_PORT", "8020"))
MAX_PAYLOAD_BYTES = int(os.environ.get("FORGE_PROFILE_MAX_BYTES", str(8 * 1024 * 1024)))
SESSION_DAYS = 30
NEW_HASH_ITERATIONS = 310_000

OWNER_USERNAME = "radiarkazemi@gmail.com"
# The same PBKDF2 hashes the chart ships with, so these two can sign in here
# with the passwords they already use. Nobody else has a password until invited.
SEEDED = {
    OWNER_USERNAME: (
        "Radiar",
        "pbkdf2$120000$JomrF2F0EQ+29BSwT0rNkw==$UWehN8xXdjBPS9e0DQOyyF1LBhtvZqzyqxV6xTNcFMQ=",
    ),
    "forge-dev": (
        "Forge",
        "pbkdf2$120000$2NgSkTqyrfGI1rSw7v9aVQ==$mJ/TXM/+B4A87ecNujkL5mmtrm05gyxP/sG8U+nmon0=",
    ),
}

_lock = threading.Lock()
_fails: dict[str, list[float]] = {}
_FAIL_WINDOW = 600.0
_FAIL_LIMIT = 8


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize(raw: str) -> str:
    value = "".join(str(raw or "").split()).lower()
    return value[:64] if "@" in value else value[:32]


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    bits = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, NEW_HASH_ITERATIONS, 32)
    return f"pbkdf2${NEW_HASH_ITERATIONS}${base64.b64encode(salt).decode()}${base64.b64encode(bits).decode()}"


def verify_password(password: str, stored: str | None) -> bool:
    parts = (stored or "").split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2":
        return False
    try:
        iterations = int(parts[1])
        salt = base64.b64decode(parts[2])
        expected = base64.b64decode(parts[3])
    except ValueError:
        return False
    if iterations < 10_000:
        return False
    bits = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, len(expected))
    return hmac.compare_digest(bits, expected)


@contextmanager
def db() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    try:
        yield conn
    finally:
        conn.close()


def init_db() -> None:
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS accounts (
                username TEXT PRIMARY KEY,
                display_name TEXT NOT NULL DEFAULT '',
                password_hash TEXT,
                role TEXT NOT NULL DEFAULT 'user',
                invite_hash TEXT,
                granted_by TEXT,
                granted_at INTEGER,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS access_requests (
                username TEXT PRIMARY KEY,
                display_name TEXT NOT NULL DEFAULT '',
                first_seen INTEGER NOT NULL,
                last_seen INTEGER NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS profiles (
                account_key TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                sync_key TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                payload TEXT NOT NULL
            );
            """
        )
        for username, (display, pw_hash) in SEEDED.items():
            conn.execute(
                "INSERT OR IGNORE INTO accounts (username, display_name, password_hash, role, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (username, display, pw_hash, "owner" if username == OWNER_USERNAME else "user", now_ms()),
            )
        conn.execute("UPDATE accounts SET role='owner' WHERE username=?", (OWNER_USERNAME,))


USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._%+\-@]{2,63}$")
# Anyone can type a name at the dev sign-in, so the list stays bounded.
MAX_REQUESTS = 500


def note_request(conn: sqlite3.Connection, username: str, display: str = "") -> None:
    """Remember who tried to sign in without access, so the owner can grant them."""
    if not USERNAME_RE.match(username):
        return
    stamp = now_ms()
    conn.execute(
        "INSERT INTO access_requests (username, display_name, first_seen, last_seen) VALUES (?, ?, ?, ?)"
        " ON CONFLICT(username) DO UPDATE SET last_seen=excluded.last_seen, attempts=attempts+1,"
        " display_name=CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE display_name END",
        (username, display[:48], stamp, stamp),
    )
    conn.execute(
        "DELETE FROM access_requests WHERE username NOT IN"
        " (SELECT username FROM access_requests ORDER BY last_seen DESC LIMIT ?)",
        (MAX_REQUESTS,),
    )


def too_many_fails(key: str) -> bool:
    stamp = time.monotonic()
    with _lock:
        recent = [t for t in _fails.get(key, []) if stamp - t < _FAIL_WINDOW]
        _fails[key] = recent
        return len(recent) >= _FAIL_LIMIT


def note_fail(key: str) -> None:
    with _lock:
        _fails.setdefault(key, []).append(time.monotonic())


def is_admin(role: str | None) -> bool:
    return role in ("owner", "admin")


def new_session(conn: sqlite3.Connection, username: str) -> str:
    token = secrets.token_urlsafe(32)
    created = now_ms()
    conn.execute(
        "INSERT INTO sessions (token_hash, username, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (sha256_hex(token), username, created, created + SESSION_DAYS * 86_400_000),
    )
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (created,))
    return token


def session_account(conn: sqlite3.Connection, token: str | None) -> sqlite3.Row | None:
    if not token or len(token) > 200:
        return None
    row = conn.execute(
        "SELECT a.* FROM sessions s JOIN accounts a ON a.username = s.username"
        " WHERE s.token_hash = ? AND s.expires_at > ?",
        (sha256_hex(token), now_ms()),
    ).fetchone()
    if not row or not is_admin(row["role"]):
        return None
    return row


def public(row: sqlite3.Row) -> dict:
    return {"username": row["username"], "displayName": row["display_name"], "role": row["role"]}


class Handler(BaseHTTPRequestHandler):
    server_version = "ForgeDevAccess/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:  # noqa: D401
        LOG.info("%s %s", self.client_ip(), fmt % args)

    def client_ip(self) -> str:
        forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        return forwarded or self.client_address[0]

    def bearer(self) -> str | None:
        raw = self.headers.get("Authorization") or ""
        if raw.lower().startswith("bearer "):
            return raw[7:].strip() or None
        return None

    def access_token(self) -> str | None:
        return (self.headers.get("X-Forge-Access") or "").strip() or None

    def send(self, status: int, body: dict) -> None:
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self, limit: int = 64_000) -> dict | None:
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if size <= 0 or size > limit:
            return None
        try:
            parsed = json.loads(self.rfile.read(size).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None
        return parsed if isinstance(parsed, dict) else None

    def route(self) -> tuple[str, dict[str, str]]:
        parts = urlsplit(self.path)
        query = {k: v[0] for k, v in parse_qs(parts.query).items() if v}
        return parts.path.rstrip("/") or "/", query

    def do_GET(self) -> None:  # noqa: N802
        path, query = self.route()
        if path == "/health":
            return self.send(200, {"status": "ok"})
        with db() as conn:
            if path == "/v1/me":
                row = session_account(conn, self.bearer())
                return self.send(200, public(row)) if row else self.send(401, {"error": "signed_out"})
            if path == "/v1/admins":
                return self.list_admins(conn)
            if path == "/v1/users":
                return self.list_users(conn)
            if path == "/v1/directory":
                return self.directory(conn)
            if path == "/v1/profile":
                return self.get_profile(conn, query)
        self.send(404, {"error": "not_found"})

    def do_POST(self) -> None:  # noqa: N802
        path, _ = self.route()
        with db() as conn:
            if path == "/v1/login":
                return self.login(conn)
            if path == "/v1/logout":
                token = self.bearer()
                if token:
                    conn.execute("DELETE FROM sessions WHERE token_hash = ?", (sha256_hex(token),))
                return self.send(200, {"ok": True})
            if path == "/v1/admins":
                return self.grant(conn)
            if path == "/v1/signout-all":
                return self.signout_all(conn)
        self.send(404, {"error": "not_found"})

    def do_PUT(self) -> None:  # noqa: N802
        path, _ = self.route()
        if path == "/v1/profile":
            with db() as conn:
                return self.put_profile(conn)
        self.send(404, {"error": "not_found"})

    def do_DELETE(self) -> None:  # noqa: N802
        path, query = self.route()
        if path == "/v1/admins":
            with db() as conn:
                return self.revoke(conn, query)
        self.send(404, {"error": "not_found"})

    def login(self, conn: sqlite3.Connection) -> None:
        body = self.body()
        if body is None:
            return self.send(400, {"error": "invalid_body"})
        username = normalize(body.get("username") or "")
        password = str(body.get("password") or "")
        invite = "".join(str(body.get("invite") or "").split()).upper()
        ip_key = f"ip:{self.client_ip()}"
        user_key = f"user:{username}"
        if too_many_fails(ip_key) or too_many_fails(user_key):
            return self.send(429, {"error": "too_many_attempts"})
        if not username or not password or len(password) > 128:
            return self.send(401, {"error": "invalid"})
        row = conn.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
        if row and row["password_hash"]:
            if not verify_password(password, row["password_hash"]):
                note_fail(ip_key)
                note_fail(user_key)
                return self.send(401, {"error": "invalid"})
            if not is_admin(row["role"]):
                note_request(conn, username, row["display_name"])
                return self.send(403, {"error": "not_admin"})
            if int(row["password_hash"].split("$")[1]) < NEW_HASH_ITERATIONS:
                conn.execute(
                    "UPDATE accounts SET password_hash = ? WHERE username = ?",
                    (hash_password(password), username),
                )
        elif row and is_admin(row["role"]) and row["invite_hash"]:
            if not invite:
                return self.send(403, {"error": "invite_required"})
            if not hmac.compare_digest(sha256_hex(invite), row["invite_hash"]):
                note_fail(ip_key)
                note_fail(user_key)
                return self.send(403, {"error": "invite_invalid"})
            if len(password) < 8:
                return self.send(400, {"error": "weak_password"})
            display = str(body.get("displayName") or "").strip()[:48] or row["display_name"]
            conn.execute(
                "UPDATE accounts SET password_hash = ?, invite_hash = NULL, display_name = ? WHERE username = ?",
                (hash_password(password), display, username),
            )
        else:
            # Unknown names and plain users read the same as a wrong password.
            note_fail(ip_key)
            note_request(conn, username, str(body.get("displayName") or "").strip())
            return self.send(403, {"error": "not_admin"})
        row = conn.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
        token = new_session(conn, username)
        self.send(200, {**public(row), "token": token})

    def owner(self, conn: sqlite3.Connection) -> sqlite3.Row | None:
        row = session_account(conn, self.bearer())
        return row if row and row["role"] == "owner" else None

    def list_admins(self, conn: sqlite3.Connection) -> None:
        if not self.owner(conn):
            return self.send(403, {"error": "owner_only"})
        rows = conn.execute(
            "SELECT a.*, (SELECT COUNT(*) FROM sessions s WHERE s.username = a.username AND s.expires_at > ?)"
            " AS live FROM accounts a WHERE a.role IN ('owner', 'admin') ORDER BY a.role DESC, a.granted_at",
            (now_ms(),),
        ).fetchall()
        self.send(
            200,
            {
                "admins": [
                    {
                        **public(r),
                        "grantedBy": r["granted_by"],
                        "grantedAt": r["granted_at"],
                        "invitePending": bool(r["invite_hash"]) and not r["password_hash"],
                        "sessions": r["live"],
                    }
                    for r in rows
                ]
            },
        )

    def list_users(self, conn: sqlite3.Connection) -> None:
        if not self.owner(conn):
            return self.send(403, {"error": "owner_only"})
        live: dict[str, int] = {}
        signed_in: dict[str, int] = {}
        for name, count, newest in conn.execute(
            "SELECT username, COUNT(*), MAX(created_at) FROM sessions WHERE expires_at > ? GROUP BY username", (now_ms(),)
        ).fetchall():
            live[name] = count
            signed_in[name] = newest
        users = []
        for r in conn.execute("SELECT * FROM accounts").fetchall():
            pending = bool(r["invite_hash"]) and not r["password_hash"]
            status = r["role"] if r["role"] in ("owner", "admin") else "user"
            users.append(
                {
                    **public(r),
                    "status": "invite" if status == "admin" and pending else status,
                    "grantedAt": r["granted_at"],
                    "seenAt": signed_in.get(r["username"]),
                    "attempts": 0,
                    "sessions": live.get(r["username"], 0),
                }
            )
        known = {u["username"] for u in users}
        for r in conn.execute("SELECT * FROM access_requests ORDER BY last_seen DESC").fetchall():
            if r["username"] in known:
                for u in users:
                    if u["username"] == r["username"]:
                        u["seenAt"] = max(u["seenAt"] or 0, r["last_seen"])
                        u["attempts"] = r["attempts"]
                continue
            users.append(
                {
                    "username": r["username"],
                    "displayName": r["display_name"],
                    "role": "user",
                    "status": "requested",
                    "grantedAt": None,
                    "seenAt": r["last_seen"],
                    "attempts": r["attempts"],
                    "sessions": 0,
                }
            )
        order = {"owner": 0, "admin": 1, "invite": 2, "requested": 3, "user": 4}
        users.sort(key=lambda u: (order.get(u["status"], 9), -(u["seenAt"] or 0)))
        self.send(200, {"users": users})

    def directory(self, conn: sqlite3.Connection) -> None:
        """Development profiles the owner can review. Safety answers stay out."""
        if not self.owner(conn):
            return self.send(403, {"error": "owner_only"})
        profiles = []
        rows = conn.execute(
            "SELECT account_key, username, updated_at, payload FROM profiles ORDER BY updated_at DESC LIMIT 500"
        ).fetchall()
        for row in rows:
            try:
                payload = json.loads(row["payload"])
            except (TypeError, ValueError):
                payload = {}
            profiles.append(
                {
                    "site": "development",
                    "username": row["username"],
                    "accountKey": row["account_key"],
                    "updatedAt": row["updated_at"],
                    **summarize_profile(payload),
                }
            )
        self.send(200, {"profiles": profiles})

    def grant(self, conn: sqlite3.Connection) -> None:
        me = self.owner(conn)
        if not me:
            return self.send(403, {"error": "owner_only"})
        body = self.body() or {}
        username = normalize(body.get("username") or "")
        if not USERNAME_RE.match(username):
            return self.send(400, {"error": "bad_username"})
        display = str(body.get("displayName") or "").strip()[:48] or username.split("@")[0]
        row = conn.execute("SELECT * FROM accounts WHERE username = ?", (username,)).fetchone()
        if row and row["role"] == "owner":
            return self.send(400, {"error": "already_owner"})
        invite = None
        invite_hash = None
        if not (row and row["password_hash"]):
            invite = secrets.token_hex(5).upper()
            invite_hash = sha256_hex(invite)
        if row:
            conn.execute(
                "UPDATE accounts SET role='admin', granted_by=?, granted_at=?,"
                " invite_hash=COALESCE(?, invite_hash) WHERE username=?",
                (me["username"], now_ms(), invite_hash, username),
            )
        else:
            conn.execute(
                "INSERT INTO accounts (username, display_name, role, invite_hash, granted_by, granted_at, created_at)"
                " VALUES (?, ?, 'admin', ?, ?, ?, ?)",
                (username, display, invite_hash, me["username"], now_ms(), now_ms()),
            )
        conn.execute("DELETE FROM access_requests WHERE username = ?", (username,))
        self.send(200, {"username": username, "invite": invite})

    def revoke(self, conn: sqlite3.Connection, query: dict[str, str]) -> None:
        if not self.owner(conn):
            return self.send(403, {"error": "owner_only"})
        username = normalize(query.get("username") or "")
        row = conn.execute("SELECT role FROM accounts WHERE username = ?", (username,)).fetchone()
        if not row:
            return self.send(404, {"error": "not_found"})
        if row["role"] == "owner":
            return self.send(400, {"error": "owner_stays"})
        conn.execute("UPDATE accounts SET role='user', invite_hash=NULL WHERE username = ?", (username,))
        conn.execute("DELETE FROM sessions WHERE username = ?", (username,))
        self.send(200, {"ok": True})

    def signout_all(self, conn: sqlite3.Connection) -> None:
        if not self.owner(conn):
            return self.send(403, {"error": "owner_only"})
        keep = sha256_hex(self.bearer() or "")
        cur = conn.execute("DELETE FROM sessions WHERE token_hash != ?", (keep,))
        self.send(200, {"signedOut": cur.rowcount})

    def profile_owner(self, conn: sqlite3.Connection, account_key: str) -> sqlite3.Row | None:
        row = session_account(conn, self.access_token())
        if not row or sha256_hex(row["username"]) != account_key:
            return None
        return row

    def get_profile(self, conn: sqlite3.Connection, query: dict[str, str]) -> None:
        sync_key = self.bearer() or ""
        account_key = (query.get("accountKey") or "").strip().lower()
        if len(sync_key) != 64 or len(account_key) != 64:
            return self.send(401, {"error": "unauthorized"})
        if not self.profile_owner(conn, account_key):
            return self.send(403, {"error": "forbidden"})
        doc = conn.execute("SELECT * FROM profiles WHERE account_key = ?", (account_key,)).fetchone()
        if not doc:
            return self.send(200, {"updatedAt": 0, "payload": None, "casVersion": 1})
        if not hmac.compare_digest(doc["sync_key"], sync_key):
            return self.send(403, {"error": "forbidden"})
        if query.get("meta") == "1":
            return self.send(200, {"updatedAt": doc["updated_at"], "accountKey": account_key, "casVersion": 1})
        self.send(
            200,
            {"updatedAt": doc["updated_at"], "payload": json.loads(doc["payload"]), "accountKey": account_key, "casVersion": 1},
        )

    def put_profile(self, conn: sqlite3.Connection) -> None:
        sync_key = self.bearer() or ""
        if len(sync_key) != 64:
            return self.send(401, {"error": "unauthorized"})
        body = self.body(MAX_PAYLOAD_BYTES + 64_000)
        if body is None:
            return self.send(400, {"error": "invalid_body"})
        account_key = str(body.get("accountKey") or "").strip().lower()
        owner = self.profile_owner(conn, account_key)
        if not owner:
            return self.send(403, {"error": "forbidden"})
        payload = body.get("payload")
        if not isinstance(payload, dict):
            return self.send(400, {"error": "bad_payload"})
        encoded = json.dumps(payload, separators=(",", ":"))
        if len(encoded) > MAX_PAYLOAD_BYTES:
            return self.send(413, {"error": "payload_too_large"})
        # Presence matters: expectedUpdatedAt=0 means create only if absent.
        expected = body.get("expectedUpdatedAt")
        has_expected = "expectedUpdatedAt" in body
        max_revision = 2**53 - 1
        if has_expected and (type(expected) is not int or not 0 <= expected < max_revision):
            return self.send(400, {"error": "bad_revision"})
        try:
            client_updated = int(body.get("updatedAt") or 0)
        except (ValueError, TypeError, OverflowError):
            return self.send(400, {"error": "bad_revision"})
        if not 0 <= client_updated < max_revision:
            return self.send(400, {"error": "bad_revision"})
        # The old endpoint used the client's future timestamp as the revision.
        # Keep legacy comparison semantics, but stamp exclusively on the server.
        legacy_revision = client_updated or now_ms()
        conn.execute("BEGIN IMMEDIATE")
        try:
            # Recheck the existing authorization under the same transaction:
            # a revoked session cannot publish while waiting on another write.
            owner = self.profile_owner(conn, account_key)
            if not owner:
                status, result = 403, {"error": "forbidden"}
            else:
                doc = conn.execute("SELECT * FROM profiles WHERE account_key = ?", (account_key,)).fetchone()
                revision = int(doc["updated_at"]) if doc else 0
                old_payload = json.loads(doc["payload"]) if doc else None
                cas_required = isinstance(old_payload, dict) and old_payload.get("_forgeCasRequired") is True
                stale = (expected != revision or (expected == 0 and doc is not None)) if has_expected else (doc is not None and revision > legacy_revision)
                if cas_required and not has_expected:
                    status, result = 428, {"error": "reload_required", "casVersion": 1}
                elif stale:
                    status, result = 409, {"error": "stale", "updatedAt": revision,
                                           "payload": old_payload, "casVersion": 1}
                elif revision >= max_revision - 1:
                    status, result = 409, {"error": "revision_exhausted", "updatedAt": revision,
                                           "payload": old_payload, "casVersion": 1}
                else:
                    stamp = max(now_ms(), revision + 1)
                    # Server-owned marker lives in the existing payload; no DB
                    # schema change. A successful strict CAS opts this account
                    # in. Ignore any marker supplied directly by a client.
                    safe_payload = dict(payload)
                    safe_payload.pop("_forgeCasRequired", None)
                    if has_expected or cas_required:
                        safe_payload["_forgeCasRequired"] = True
                    safe_encoded = json.dumps(safe_payload, separators=(",", ":"))
                    if len(safe_encoded) > MAX_PAYLOAD_BYTES:
                        status, result = 413, {"error": "payload_too_large"}
                    else:
                        # Preserve existing session-authorized password change behavior.
                        conn.execute(
                            "INSERT INTO profiles (account_key, username, sync_key, updated_at, payload) VALUES (?, ?, ?, ?, ?)"
                            " ON CONFLICT(account_key) DO UPDATE SET sync_key=excluded.sync_key,"
                            " updated_at=excluded.updated_at, payload=excluded.payload",
                            (account_key, owner["username"], sync_key, stamp, safe_encoded),
                        )
                        status, result = 200, {"ok": True, "updatedAt": stamp, "casVersion": 1}
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        # Release the DB transaction before writing the HTTP response.
        return self.send(status, result)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    LOG.info("Forge dev access on %s:%s (%s)", HOST, PORT, DB_PATH)
    server.serve_forever()


if __name__ == "__main__":
    main()
