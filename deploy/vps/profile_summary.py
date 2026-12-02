"""Fields an owner may see from a synced chart profile.

Chart drawings, safety answers, and passwords are not included.
"""

from __future__ import annotations


def _text(value: object, limit: int) -> str:
    return str(value or "").strip()[:limit]


def summarize_profile(payload: object) -> dict:
    keys = payload.get("keys") if isinstance(payload, dict) else None
    if not isinstance(keys, dict):
        keys = {}
    settings = keys.get("forge.settings.v1")
    if not isinstance(settings, dict):
        settings = {}
    charts = []
    raw_charts = keys.get("forge.tv.charts")
    if isinstance(raw_charts, list):
        for item in raw_charts[:40]:
            if not isinstance(item, dict):
                continue
            charts.append(
                {
                    "name": _text(item.get("name") or "Untitled", 80),
                    "symbol": _text(item.get("symbol"), 40),
                    "resolution": _text(item.get("resolution"), 16),
                    "updatedAt": int(item.get("timestamp") or 0),
                }
            )
    drawings = keys.get("forge.tv.drawingTemplates")
    return {
        "language": _text(settings.get("language"), 8),
        "lastSymbol": _text(settings.get("lastSymbol"), 40),
        "theme": _text(settings.get("theme"), 16),
        "charts": charts,
        "drawingTools": len(drawings) if isinstance(drawings, dict) else 0,
    }
