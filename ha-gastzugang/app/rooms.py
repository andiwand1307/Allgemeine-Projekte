"""Räume für ha-gastzugang: Gruppierung der Gast-Geräte und Zeitfenster.

Die Räume kommen als JSON aus der Add-on-Option ``raeume`` (Umgebungsvariable
RAEUME). Ein Raum mit ``von``/``bis`` ist nur in diesem Zeitfenster sichtbar
und schaltbar. Geräte, die in keinem Raum stehen, gelten immer.
"""
import json
import logging
import os
from datetime import datetime, time as dtime
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

_TZ = ZoneInfo(os.environ.get("ZEITZONE", "Europe/Berlin"))


def _parse_time(value: str | None) -> dtime | None:
    if not value:
        return None
    try:
        h, m = value.strip().split(":")[:2]
        return dtime(int(h), int(m))
    except Exception:
        logger.warning("Ungültige Uhrzeit in Raum-Konfiguration: %r", value)
        return None


def _load() -> list[dict]:
    raw = os.environ.get("RAEUME", "").strip()
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        logger.error("RAEUME ist kein gültiges JSON")
        return []
    rooms = []
    for r in data:
        geraete = r.get("geraete", [])
        if isinstance(geraete, str):
            geraete = [g.strip() for g in geraete.split(",") if g.strip()]
        # "entity_id=Anzeigename" erlaubt eigene Namen auf der Gastseite
        namen = {}
        ids = []
        for g in geraete:
            if "=" in g:
                eid, nm = g.split("=", 1)
                eid = eid.strip()
                namen[eid] = nm.strip()
                ids.append(eid)
            else:
                ids.append(g)
        geraete = ids
        rooms.append({
            "namen": namen,
            "name": str(r.get("name", "Raum")),
            "icon": str(r.get("icon") or "home"),
            "geraete": geraete,
            "von": _parse_time(r.get("von")),
            "bis": _parse_time(r.get("bis")),
        })
    return rooms


ROOMS = _load()


def _is_open(room: dict, now: datetime) -> bool:
    von, bis = room["von"], room["bis"]
    if von is None or bis is None:
        return True
    t = now.time()
    if von <= bis:
        return von <= t < bis
    return t >= von or t < bis  # über Mitternacht


def now_local() -> datetime:
    return datetime.now(_TZ)


def allowed_now(token_entities: list[str], now: datetime | None = None) -> list[str]:
    """Token-Geräte, die gerade sichtbar und schaltbar sind."""
    now = now or now_local()
    in_room: dict[str, bool] = {}
    for room in ROOMS:
        open_ = _is_open(room, now)
        for eid in room["geraete"]:
            in_room[eid] = in_room.get(eid, False) or open_
    return [e for e in token_entities if in_room.get(e, True)]


def rooms_for(token_entities: list[str], now: datetime | None = None) -> list[dict]:
    """Räume mit ihren (erlaubten) Geräten für die Gastseite."""
    now = now or now_local()
    tok = set(token_entities)
    result = []
    placed: set[str] = set()
    for room in ROOMS:
        if not _is_open(room, now):
            placed.update(room["geraete"])
            continue
        ents = [e for e in room["geraete"] if e in tok]
        placed.update(room["geraete"])
        if ents:
            result.append({
                "name": room["name"],
                "icon": room["icon"],
                "entities": ents,
                "names": {e: room["namen"][e] for e in ents if e in room["namen"]},
                "von": room["von"].strftime("%H:%M") if room["von"] else None,
                "bis": room["bis"].strftime("%H:%M") if room["bis"] else None,
            })
    rest = [e for e in token_entities if e not in placed]
    if rest:
        result.append({"name": "Weitere", "icon": "home", "entities": rest, "names": {}, "von": None, "bis": None})
    return result
