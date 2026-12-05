#!/usr/bin/env python3
"""Publish the current build to the product chart, and the sign-in art.

VIP indicators stay off the product. The same bundle registers them only when
the page is /dev/ or /team/. This does not replace those chart pages.
It publishes /chart/, /charts/, /dev/, and /team/ from this build.
VIP studies other than Watermark and Forge Sessions stay off the product.
It also publishes the login images under /charts/brand/ and the landing and admin files.
"""

from __future__ import annotations

import io
import os
import re
import shlex
import socket
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BRAND = (
    "forge-mobile-v2-form.webp",
    "forge-signin-fa.webp",
    "forge-signup-form.webp",
    "forge-background-hi-fast.webp",
    "forge-mobile-v2-background.webp",
    "forge-f.png",
)

REMOTE = r"""
import os, sys, pwd, grp, tarfile
web = os.environ.get("WEB", "/var/www/forge-web")
uid = pwd.getpwnam("www-data").pw_uid
gid = grp.getgrnam("www-data").gr_gid

def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as out:
        out.write(data)
    os.chmod(path, 0o644)
    try:
        os.chown(path, uid, gid)
    except OSError:
        pass

tf = tarfile.open(fileobj=sys.stdin.buffer, mode="r|")
count = 0
for member in tf:
    name = member.name.lstrip("./")
    if not member.isfile():
        continue
    src = tf.extractfile(member)
    if src is None:
        continue
    data = src.read()
    dests = []
    if name.startswith("assets/"):
        dests.append(os.path.join(web, "assets", "forge-dev", name[len("assets/"):]))
    elif name.startswith("brand/"):
        dests.append(os.path.join(web, "charts", "brand", name[len("brand/"):]))
    elif name.startswith("landing/"):
        dests.append(os.path.join(web, "dev", name))
        dests.append(os.path.join(web, "team", name))
    elif name == "index.html":
        dests.append(os.path.join(web, "product-chart", "index.html"))
        dests.append(os.path.join(web, "charts", "index.html"))
        dests.append(os.path.join(web, "dev", "index.html"))
        dests.append(os.path.join(web, "team", "index.html"))
    for dest in dests:
        write(dest, data)
        count += 1
print("wrote", count)
"""


def bundle() -> bytes:
    html = (ROOT / "dist" / "index.html").read_text().replace("/assets/forge/", "/assets/forge-dev/")
    if "forge-main-v" not in html:
        raise SystemExit("dist/index.html is missing the chart bundle")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        data = html.encode()
        info = tarfile.TarInfo("index.html")
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
        assets = ROOT / "dist" / "assets"
        for path in sorted(assets.iterdir()):
            if path.is_file():
                tf.add(path, arcname=f"assets/{path.name}")
        for name in BRAND:
            tf.add(ROOT / "public" / "brand" / name, arcname=f"brand/{name}")
        landing = ROOT / "deploy" / "dev-site" / "landing"
        for path in sorted(landing.rglob("*")):
            if path.is_file():
                tf.add(path, arcname=f"landing/{path.relative_to(landing).as_posix()}")
    return buf.getvalue()


def mask(text: str) -> str:
    return re.sub(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", "[host]", text)


def hosts() -> list[str]:
    named = os.environ.get("VPS_HOST", "").strip()
    if named:
        return [named]
    return sorted({item[4][0] for item in socket.getaddrinfo("forgechart.ir", 22)})


def main() -> None:
    payload = bundle()
    env = os.environ.copy()
    env["WEB"] = os.environ.get("REMOTE_FORGE_WEB", "/var/www/forge-web")
    port = os.environ.get("VPS_SSH_PORT", "").strip()
    ports = [int(port)] if port else [22, 2222]
    user = os.environ.get("VPS_USER", "root")
    remote = "WEB=" + shlex.quote(env["WEB"]) + " python3 -c " + shlex.quote(REMOTE)
    for host_index, ip in enumerate(hosts()):
        last = None
        for attempt in ports:
            cmd = [
                "sshpass", "-e", "ssh",
                "-o", f"HostKeyAlias=forgehost{host_index}",
                "-o", "StrictHostKeyChecking=accept-new",
                "-o", "ConnectTimeout=25",
                "-p", str(attempt),
                f"{user}@{ip}",
                remote,
            ]
            if not env.get("SSHPASS"):
                cmd = [part for part in cmd if part not in ("sshpass", "-e")]
            result = subprocess.run(cmd, input=payload, env=env, capture_output=True)
            out = mask((result.stdout + result.stderr).decode("utf-8", "replace"))
            last = (attempt, result.returncode, out)
            if result.returncode == 0:
                print(f"--- host {host_index} port {attempt} exit 0")
                print(out[-600:])
                break
            if "timed out" not in out and "Connection refused" not in out and "Connection closed" not in out:
                print(f"--- host {host_index} port {attempt} exit {result.returncode}")
                print(out[-1200:])
                raise SystemExit(result.returncode)
        else:
            attempt, code, out = last
            print(f"--- host {host_index} failed port {attempt} exit {code}")
            print(out[-1200:])
            raise SystemExit(code or 1)


if __name__ == "__main__":
    main()
