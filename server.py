"""
Daybook - local planner server.

Runs a small web server on http://localhost:8765 that:
  * serves the app (the files in ./web), optionally to your phone (passcode protected)
  * stores your items and settings as JSON files in ./data
  * talks to Claude (Anthropic API) to read text, emails, files and screenshots
    and to write your daily briefing
  * keeps your Canvas assignments in sync through Canvas's calendar feed

Start it with start.bat (Windows) or:  python server.py
"""

import base64
import email
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
import zipfile
from datetime import date, datetime, timedelta, timezone
from email import policy
from html import unescape as html_unescape
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    import anthropic
except ImportError:  # app still works without AI
    anthropic = None

try:
    import qrcode
    import qrcode.image.svg
except ImportError:  # QR codes are a nicety; phone access works without them
    qrcode = None

try:
    from PIL import Image  # resizing / converting shared photos
    try:
        import pillow_heif  # iPhone photos (HEIC)
        pillow_heif.register_heif_opener()
    except ImportError:
        pillow_heif = None
except ImportError:
    Image = None
    pillow_heif = None

try:
    import icalendar  # other calendars (Outlook, Google): time zones, repeats and their exceptions
    import recurring_ical_events
except ImportError:
    icalendar = None
    recurring_ical_events = None

try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
DATA = Path(os.environ.get("DAYBOOK_DATA") or ROOT / "data")
# Only the copy using the real data folder sends phone notifications. A test copy (DAYBOOK_DATA set elsewhere)
# would otherwise send its own duplicates. DAYBOOK_ALLOW_NOTIFY=1 overrides this.
REAL_DATA = DATA.resolve() == (ROOT / "data").resolve() or os.environ.get("DAYBOOK_ALLOW_NOTIFY") == "1"
HOST = "127.0.0.1"
PORT = int(os.environ.get("DAYBOOK_PORT", "8765"))
MAX_BODY = 60 * 1024 * 1024  # 60 MB (base64 attachments)
BACKGROUND = "--background" in sys.argv  # started at sign-in, no window
STARTUP_DIR = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
STARTUP_LINK = STARTUP_DIR / "Daybook.lnk"
BACKUP_KEEP_DAYS = 14

DEFAULT_MODEL = "claude-opus-5-5"
# $ per million tokens (input, output) - used only to show you an estimated cost
PRICING = {
    "claude-opus-5-5": (4.00, 20.00),
    "claude-sonnet-5-5": (2.00, 10.00),
    "claude-haiku-5-5": (0.10, 0.50),
}
# Models that accept the server-side refusal fallback ("fallbacks": "default")
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5"}

DEFAULT_SETTINGS = {
    "name": "",
    "location": None,  # {"name": "...", "lat": .., "lon": ..}
    "units": "fahrenheit",
    "model": DEFAULT_MODEL,
    "model_extract": "",  # "" = use the main model
    "model_digest": "",
    "model_plan": "",
    "model_ask": "",
    "model_week": "",
    "week_plan_on": True,  # Sunday "plan your week" preview
    "week_plan_time": "18:00",
    "share_token": "",  # secret part of the iPhone Share link ("" = off)
    "auto_briefing": True,
    "api_key": "",
    "week_starts_monday": False,
    "phone_access": False,
    "passcode_hash": "",
    "passcode_salt": "",
    "canvas_feed_url": "",
    "canvas_last_sync": "",
    "canvas_last_result": "",
    "canvas_hidden": [],
    "backup_cloud": False,
    "notify_enabled": False,
    "notify_topic": "",
    "notify_server": "https://ntfy.sh",
    "notify_morning": "07:00",
    "notify_evening": "19:00",
    "notify_evening_on": True,
    "notify_soon_on": True,
    "notify_sessions_on": True,
    "notify_private": False,
    "canvas_courses": [],
    "cal_feed_token": "",  # secret part of the iPhone calendar link ("" = off)
    "cal_soon_on": True,
    "cal_sessions_on": True,
    "cal_daybefore_on": True,
    "cal_replaces_ntfy": False,
    "calendars": [],  # other calendar links: [{id, name, url, remind, last_sync, last_result}]
}

LOCK = threading.Lock()
FILE_LOCK = threading.RLock()  # one reader/writer at a time (Windows can't replace a file someone is reading)


# --------------------------------------------------------------------------- storage

def _path(name):
    return DATA / f"{name}.json"


def load(name, default):
    p = _path(name)
    with FILE_LOCK:
        if not p.exists():
            return default
        for attempt in range(6):
            try:
                text = p.read_text(encoding="utf-8")
                break
            except OSError:
                # Briefly locked (antivirus, OneDrive, backup tools). Wait - never treat this as "empty".
                if attempt == 5:
                    raise
                time.sleep(0.15)
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            # Truly damaged: keep a copy so nothing is silently lost, then start fresh.
            try:
                p.replace(p.with_suffix(f".broken-{datetime.now():%Y%m%d%H%M%S}.json"))
            except OSError:
                pass
            return default


def save(name, obj):
    DATA.mkdir(exist_ok=True)
    p = _path(name)
    tmp = p.with_suffix(".tmp")
    data = json.dumps(obj, indent=2, ensure_ascii=False)
    with FILE_LOCK:
        tmp.write_text(data, encoding="utf-8")
        for attempt in range(6):
            try:
                os.replace(tmp, p)
                return
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.15)


def get_settings():
    s = dict(DEFAULT_SETTINGS)
    s.update(load("settings", {}))
    return s


def public_settings():
    s = get_settings()
    for k in ("passcode_hash", "passcode_salt"):
        s.pop(k, None)
    s["cal_feed_on"] = bool(s.pop("cal_feed_token", ""))
    s["share_on"] = bool(s.pop("share_token", ""))
    s["calendars"] = [calendar_public(c) for c in s.get("calendars") or []]
    feed = s.pop("canvas_feed_url", "") or ""
    s["canvas_connected"] = bool(feed)
    s["canvas_feed_hint"] = urlparse(feed).netloc if feed else ""
    key = s.pop("api_key", "") or ""
    s["has_api_key"] = bool(key)
    s["api_key_hint"] = ("..." + key[-4:]) if len(key) > 8 else ""
    s["env_api_key"] = bool(os.environ.get("ANTHROPIC_API_KEY"))
    s["ai_library"] = anthropic is not None
    s["ai_ready"] = ai_ready()
    return s


# --------------------------------------------------------------------------- items

HHMM = r"(?:[01]\d|2[0-3]):[0-5]\d"  # a real 24-hour time, e.g. 09:30 (not 25:99)
ITEM_TYPES = ["event", "appointment", "class", "test", "assignment", "project", "reminder", "other"]
TEXT_FIELDS = ["title", "type", "date", "end_date", "start_time", "end_time", "location",
               "category", "description", "priority", "repeat", "repeat_until", "source",
               "ext_id", "ext_hash", "ext_type", "ext_ver"]


def clean_item(raw, existing=None):
    """Normalise an item coming from the browser or from Claude."""
    it = dict(existing or {})
    for f in TEXT_FIELDS:
        if f in raw:
            v = raw.get(f)
            it[f] = "" if v is None else str(v).strip()
    if "all_day" in raw:
        it["all_day"] = bool(raw.get("all_day"))
    if "done" in raw:
        it["done"] = bool(raw.get("done"))
    if "resources" in raw:
        it["resources"] = [str(r).strip() for r in (raw.get("resources") or []) if str(r).strip()]
    if "repeat_days" in raw:
        it["repeat_days"] = sorted({int(d) for d in (raw.get("repeat_days") or []) if str(d).isdigit() and 0 <= int(d) <= 6})
    if "subtasks" in raw:
        subs = []
        for s in raw.get("subtasks") or []:
            title = str(s.get("title", "")).strip()
            if not title:
                continue
            t = str(s.get("time") or "").strip()
            t = "0" + t if len(t) == 4 else t
            try:
                minutes = max(0, min(1440, int(s.get("minutes") or 0)))
            except (TypeError, ValueError):
                minutes = 0
            subs.append({
                "id": str(s.get("id") or uuid.uuid4().hex[:10])[:24],
                "title": title[:200],
                "date": str(s.get("date") or "").strip() if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(s.get("date") or "").strip()) else "",
                "time": t if re.fullmatch(HHMM, t) else "",
                "minutes": minutes,
                "details": str(s.get("details") or "").strip()[:800],
                "done": bool(s.get("done")),
            })
        it["subtasks"] = subs
    if "plan_context" in raw:
        it["plan_context"] = str(raw.get("plan_context") or "")[:20000]
    if "plan" in raw:
        it["plan"] = clean_plan(raw.get("plan"))
    if "files" in raw:
        it["files"] = [m for m in (clean_file_meta(f) for f in (raw.get("files") or [])) if m]

    it.setdefault("id", uuid.uuid4().hex)
    it.setdefault("title", "Untitled")
    if it.get("type") not in ITEM_TYPES:
        it["type"] = "other"
    if it.get("priority") not in ("low", "medium", "high"):
        it["priority"] = "medium"
    if it.get("repeat") not in ("none", "daily", "weekly", "monthly"):
        it["repeat"] = "none"
    for f in ("date", "end_date", "repeat_until"):
        if it.get(f) and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", it[f]):
            it[f] = ""
    for f in ("start_time", "end_time"):
        if it.get(f) and len(it[f]) == 4:
            it[f] = "0" + it[f]
        if it.get(f) and not re.fullmatch(HHMM, it[f]):
            it[f] = ""
    if not it.get("date"):
        it["date"] = date.today().isoformat()
    if it.get("end_date") and it["end_date"] <= it["date"]:
        it["end_date"] = ""
    if it.get("end_time") and it["end_time"] == it.get("start_time"):
        it["end_time"] = ""  # "4 PM - 4 PM" is just "4 PM"
    it["all_day"] = bool(it.get("all_day")) or not it.get("start_time")
    if it["all_day"]:
        it["start_time"] = ""
        it["end_time"] = ""
    for f, d in (("resources", []), ("subtasks", []), ("repeat_days", []), ("done", False),
                 ("location", ""), ("category", ""), ("description", ""), ("end_date", ""),
                 ("repeat_until", ""), ("source", "manual")):
        it.setdefault(f, d)
    now = datetime.now().isoformat(timespec="seconds")
    it.setdefault("created_at", now)
    it["updated_at"] = now
    return it


def _str_list(v, n=30, length=400):
    return [str(x).strip()[:length] for x in (v or []) if str(x).strip()][:n] if isinstance(v, list) else []


def clean_plan(p):
    if not isinstance(p, dict):
        return None
    try:
        hours = round(float(p.get("estimated_hours") or 0), 1)
    except (TypeError, ValueError):
        hours = 0
    return {
        "understanding": str(p.get("understanding") or "")[:3000],
        "requirements": _str_list(p.get("requirements")),
        "tips": _str_list(p.get("tips"), 10),
        "questions": _str_list(p.get("questions"), 10),
        "estimated_hours": hours,
        "generated_at": str(p.get("generated_at") or "")[:30],
    }


def clean_file_meta(f):
    if not isinstance(f, dict) or not re.fullmatch(r"[0-9a-f]{12}", str(f.get("id", ""))):
        return None
    ext = str(f.get("ext") or "")
    return {"id": f["id"], "name": str(f.get("name") or "file")[:120], "type": str(f.get("type") or "")[:80],
            "size": int(f.get("size") or 0), "ext": ext if re.fullmatch(r"\.[a-z0-9]{1,8}", ext) else ""}


# --------------------------------------------------------------------------- files you attach to an item

def item_files_dir(item_id):
    if not re.fullmatch(r"[\w-]{1,64}", item_id):
        raise ValueError("Bad item id.")
    return DATA / "files" / item_id


def store_file(item_id, f):
    raw = base64.b64decode(f.get("data") or "")
    if len(raw) > 25 * 1024 * 1024:
        raise ValueError(f"{f.get('name')} is too large (max 25 MB).")
    fid = uuid.uuid4().hex[:12]
    ext = os.path.splitext(f.get("name") or "")[1].lower()
    ext = ext if re.fullmatch(r"\.[a-z0-9]{1,8}", ext) else ""
    folder = item_files_dir(item_id)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (fid + ext)).write_bytes(raw)
    return {"id": fid, "name": str(f.get("name") or "file")[:120], "type": str(f.get("type") or "")[:80],
            "size": len(raw), "ext": ext}


def stored_file_payload(item_id, meta):
    path = item_files_dir(item_id) / (meta["id"] + meta.get("ext", ""))
    if not path.exists():
        return None
    return {"name": meta["name"], "type": meta.get("type", ""), "data": base64.b64encode(path.read_bytes()).decode()}


# --------------------------------------------------------------------------- change history (undo)
# Every change to your items is remembered for 30 days, grouped by what made it (you, Ask, Plan it, Canvas...),
# so any change can be undone. Files of deleted items wait in data/trash for 30 days for the same reason.

HISTORY_KEEP = 600
HISTORY_DAYS = 30
SYNC_SOURCES = ("canvas", "calendar")
_IGNORE_KEYS = {"updated_at"}


def _same(a, b):
    if a is None or b is None:
        return a is b
    return {k: v for k, v in a.items() if k not in _IGNORE_KEYS} == {k: v for k, v in b.items() if k not in _IGNORE_KEYS}


def record_history(source, pairs, group=None, label=""):
    """pairs = [(before or None, after or None)]. Call while holding LOCK."""
    pairs = [(b, a) for b, a in pairs if not _same(b, a)]
    if not pairs:
        return None
    hist = load("history", [])
    g = group or uuid.uuid4().hex[:10]
    now = datetime.now().isoformat(timespec="seconds")
    for b, a in pairs:
        it = a or b
        hist.append({"id": uuid.uuid4().hex[:10], "group": g, "at": now, "source": source, "label": label,
                     "op": "add" if b is None else "delete" if a is None else "update",
                     "item_id": it.get("id"), "title": it.get("title", ""), "before": b, "after": a})
    cutoff = (datetime.now() - timedelta(days=HISTORY_DAYS)).isoformat(timespec="seconds")
    hist = [h for h in hist if h["at"] >= cutoff][-HISTORY_KEEP:]
    save("history", hist)
    return g


FIELD_NAMES = {"title": "title", "date": "date", "end_date": "end date", "start_time": "time", "end_time": "end time",
               "done": "done", "type": "type", "location": "place", "description": "notes", "subtasks": "work sessions",
               "resources": "bring-list", "priority": "priority", "repeat": "repeat", "plan": "plan", "category": "category",
               "files": "files", "all_day": "all-day"}


def _changed_fields(b, a):
    return [FIELD_NAMES[k] for k in FIELD_NAMES if (b or {}).get(k) != (a or {}).get(k)]


def history_groups(limit=60):
    hist = load("history", [])
    with LOCK:
        current = {it["id"]: it for it in load("items", [])}
    groups, order = {}, []
    for h in reversed(hist):
        g = groups.get(h["group"])
        if g is None:
            g = groups[h["group"]] = {"group": h["group"], "at": h["at"], "source": h["source"], "label": h.get("label", ""),
                                      "undone": False, "changed_since": False, "entries": []}
            order.append(h["group"])
        g["undone"] = g["undone"] or bool(h.get("undone"))
        cur = current.get(h["item_id"])
        if h["op"] == "delete":
            changed = cur is not None
        else:
            changed = not _same(cur, h["after"]) if h["after"] is not None else cur is not None
        g["changed_since"] = g["changed_since"] or changed
        g["entries"].append({"op": h["op"], "title": h["title"], "item_id": h["item_id"],
                             "fields": _changed_fields(h["before"], h["after"]) if h["op"] == "update" else [],
                             "when": ((h["after"] or h["before"] or {}).get("date") or "")})
    out = []
    for gid in order[:limit]:
        g = groups[gid]
        g["can_undo"] = not g["undone"] and g["source"] not in SYNC_SOURCES and g["source"] != "undo"
        out.append(g)
    return out


def _trash_dir(item_id):
    return DATA / "trash" / re.sub(r"[^\w-]", "", str(item_id))


def trash_item_files(item_id):
    src = item_files_dir(item_id)
    if src.is_dir():
        dest = _trash_dir(item_id)
        shutil.rmtree(dest, ignore_errors=True)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))


def restore_item_files(item_id):
    src = _trash_dir(item_id)
    if src.is_dir() and not item_files_dir(item_id).exists():
        item_files_dir(item_id).parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(item_files_dir(item_id)))


def empty_old_trash():
    root = DATA / "trash"
    if root.is_dir():
        for d in root.iterdir():
            if d.is_dir() and time.time() - d.stat().st_mtime > HISTORY_DAYS * 86400:
                shutil.rmtree(d, ignore_errors=True)


def undo_group(gid):
    with LOCK:
        hist = load("history", [])
        entries = [h for h in hist if h["group"] == gid]
        if not entries:
            raise ValueError("That change is too old to undo.")
        if any(h.get("undone") for h in entries):
            raise ValueError("That was already undone.")
        items = load("items", [])
        by_id = {it["id"]: i for i, it in enumerate(items)}
        pairs = []
        for h in reversed(entries):
            i = by_id.get(h["item_id"])
            cur = items[i] if i is not None else None
            if h["op"] == "add":
                if cur is not None:
                    pairs.append((cur, None))
                    items[i] = None
                    trash_item_files(h["item_id"])
            elif h["op"] == "update":
                restored = dict(h["before"])
                restored["updated_at"] = datetime.now().isoformat(timespec="seconds")
                pairs.append((cur, restored))
                if i is not None:
                    items[i] = restored
                else:
                    items.append(restored)
                    by_id[restored["id"]] = len(items) - 1
            else:  # delete -> bring it back
                if cur is None:
                    items.append(h["before"])
                    by_id[h["item_id"]] = len(items) - 1
                    pairs.append((None, h["before"]))
                    restore_item_files(h["item_id"])
        items = [it for it in items if it is not None]
        save("items", items)
        for h in hist:
            if h["group"] == gid:
                h["undone"] = True
        save("history", hist)
        record_history("undo", pairs, label="Undo")
    return {"ok": True, "changes": len(pairs)}


# --------------------------------------------------------------------------- recurrence (same rules as the app)

def occurs_on(it, day):
    rep = it.get("repeat") or "none"
    if rep != "none":
        if day < it["date"] or (it.get("repeat_until") and day > it["repeat_until"]):
            return False
        d = date.fromisoformat(day)
        if rep == "daily":
            return True
        if rep == "weekly":
            days = it.get("repeat_days") or [date.fromisoformat(it["date"]).isoweekday() % 7]
            return d.isoweekday() % 7 in days
        if rep == "monthly":
            return d.day == date.fromisoformat(it["date"]).day
        return False
    end = it["end_date"] if (it.get("end_date") or "") > it["date"] else it["date"]
    return it["date"] <= day <= end


def _plus_minutes(hhmm, minutes):
    h, m = map(int, hhmm.split(":"))
    t = min(h * 60 + m + minutes, 24 * 60 - 1)
    return f"{t // 60:02d}:{t % 60:02d}"


def schedule_text(items, start_day, end_day, exclude_id=None):
    """Plain-text calendar of busy times and deadlines, used so plans fit around your life."""
    lines = []
    d = date.fromisoformat(start_day)
    last = min(date.fromisoformat(end_day), d + timedelta(days=60))
    while d <= last:
        ds = d.isoformat()
        busy, allday, due = [], [], []
        for it in items:
            if it.get("id") == exclude_id:
                continue
            if occurs_on(it, ds):
                kind, title = it.get("type"), it.get("title", "")
                if kind in ("assignment", "project"):
                    due.append(f"{title} ({it.get('category') or kind})" + (f" at {it['start_time']}" if it.get("start_time") else ""))
                elif it.get("all_day") or not it.get("start_time"):
                    (due if kind == "test" else allday).append(title + (" (test)" if kind == "test" else ""))
                else:
                    end = it.get("end_time") or _plus_minutes(it["start_time"], 60)
                    busy.append(f"{it['start_time']}-{end} {title} ({kind})")
            for st in it.get("subtasks") or []:
                if st.get("date") == ds and not st.get("done") and not it.get("done"):
                    if st.get("time"):
                        busy.append(f"{st['time']}-{_plus_minutes(st['time'], st.get('minutes') or 60)} planned work: {st['title']} (for {it.get('title')})")
                    else:
                        allday.append(f"planned work: {st['title']} (for {it.get('title')})")
        parts = [d.strftime("%a %b %d")]
        parts.append("busy " + "; ".join(sorted(busy)) if busy else "no fixed commitments")
        if due:
            parts.append("DUE/TESTS: " + "; ".join(due))
        if allday:
            parts.append("also: " + "; ".join(allday))
        lines.append(" | ".join(parts))
        d += timedelta(days=1)
    return "\n".join(lines)


# --------------------------------------------------------------------------- file reading

IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
TEXT_EXT = {".txt", ".md", ".csv", ".json", ".text", ".log", ".rtf"}


def strip_html(html):
    html = re.sub(r"(?is)<(script|style|head)[^>]*>.*?</\1>", " ", html)
    html = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</li>|</h\d>", "\n", html)
    text = re.sub(r"<[^>]+>", " ", html)
    text = html_unescape(text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()


def read_eml(raw_bytes):
    msg = email.message_from_bytes(raw_bytes, policy=policy.default)
    parts = [f"Subject: {msg.get('subject', '')}",
             f"From: {msg.get('from', '')}",
             f"To: {msg.get('to', '')}",
             f"Sent: {msg.get('date', '')}", ""]
    body = msg.get_body(preferencelist=("plain", "html"))
    if body is not None:
        content = body.get_content()
        if body.get_content_type() == "text/html":
            content = strip_html(content)
        parts.append(content)
    attachments = [a.get_filename() for a in msg.iter_attachments() if a.get_filename()]
    if attachments:
        parts.append("\n[Attachments: " + ", ".join(attachments) + "]")
    return "\n".join(parts)


def read_docx(raw_bytes):
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as z:
        xml = z.read("word/document.xml").decode("utf-8", "ignore")
    xml = re.sub(r"</w:p>", "\n", xml)
    xml = re.sub(r"<w:tab/>", "\t", xml)
    return html_unescape(re.sub(r"<[^>]+>", "", xml)).strip()


def file_to_blocks(f):
    """Turn one uploaded file into Claude content blocks. Returns (blocks, note)."""
    name = f.get("name") or "file"
    mime = (f.get("type") or "").lower()
    data_b64 = f.get("data") or ""
    ext = os.path.splitext(name)[1].lower()
    raw = base64.b64decode(data_b64)

    if mime in IMAGE_TYPES or ext in (".png", ".jpg", ".jpeg", ".gif", ".webp"):
        if mime not in IMAGE_TYPES:
            mime = {".png": "image/png", ".gif": "image/gif", ".webp": "image/webp"}.get(ext, "image/jpeg")
        return [{"type": "text", "text": f"[Image: {name}]"},
                {"type": "image", "source": {"type": "base64", "media_type": mime, "data": data_b64}}], None
    if mime == "application/pdf" or ext == ".pdf":
        return [{"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": data_b64},
                 "title": name}], None
    if ext == ".eml" or mime == "message/rfc822":
        return [{"type": "text", "text": f"[Email file: {name}]\n{read_eml(raw)}"}], None
    if ext == ".docx":
        return [{"type": "text", "text": f"[Word document: {name}]\n{read_docx(raw)}"}], None
    if ext in (".html", ".htm") or mime == "text/html":
        return [{"type": "text", "text": f"[Web page / HTML: {name}]\n{strip_html(raw.decode('utf-8', 'ignore'))}"}], None
    if ext in TEXT_EXT or mime.startswith("text/"):
        return [{"type": "text", "text": f"[File: {name}]\n{raw.decode('utf-8', 'ignore')}"}], None
    return [], f"Skipped {name}: this file type isn't supported (try PDF, image, .eml, .docx or .txt)."


# --------------------------------------------------------------------------- .ics import

def _ics_unescape(v):
    return v.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def _ics_dt(val, params):
    """Return (YYYY-MM-DD, HH:MM or '') in local time."""
    val = val.strip()
    if params.get("VALUE") == "DATE" or re.fullmatch(r"\d{8}", val):
        d = datetime.strptime(val[:8], "%Y%m%d")
        return d.strftime("%Y-%m-%d"), ""
    is_utc = val.endswith("Z")
    dt = datetime.strptime(val.rstrip("Z")[:15], "%Y%m%dT%H%M%S")
    if is_utc:
        dt = dt.replace(tzinfo=timezone.utc).astimezone()
    elif params.get("TZID") and ZoneInfo is not None:
        try:
            dt = dt.replace(tzinfo=ZoneInfo(params["TZID"].strip('"'))).astimezone()
        except Exception:
            pass
    return dt.strftime("%Y-%m-%d"), dt.strftime("%H:%M")


ICS_DAYS = {"SU": 0, "MO": 1, "TU": 2, "WE": 3, "TH": 4, "FR": 5, "SA": 6}


def parse_ics(text):
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    unfolded = []
    for line in lines:
        if line[:1] in (" ", "\t") and unfolded:
            unfolded[-1] += line[1:]
        else:
            unfolded.append(line)

    items, cur, kind = [], None, None
    for line in unfolded:
        up = line.strip().upper()
        if up in ("BEGIN:VEVENT", "BEGIN:VTODO"):
            cur, kind = {}, up.split(":")[1]
            continue
        if up in ("END:VEVENT", "END:VTODO"):
            if cur is not None:
                try:
                    items.append(_ics_to_item(cur, kind))
                except Exception:
                    pass
            cur = None
            continue
        if cur is None or ":" not in line:
            continue
        key, val = line.split(":", 1)
        name, *params = key.split(";")
        p = {}
        for x in params:
            if "=" in x:
                k, v = x.split("=", 1)
                p[k.upper()] = v
        cur.setdefault(name.upper(), (val, p))
    return items


def _ics_to_item(ev, kind):
    item = {"title": _ics_unescape(ev.get("SUMMARY", ("Untitled", {}))[0]).strip(),
            "location": _ics_unescape(ev.get("LOCATION", ("", {}))[0]),
            "description": _ics_unescape(ev.get("DESCRIPTION", ("", {}))[0])[:2000],
            "type": "event", "source": "ics"}
    if ev.get("UID"):
        item["ext_id"] = "ics:" + ev["UID"][0].strip()
    if ev.get("URL"):
        item["url"] = ev["URL"][0].strip()
    start = ev.get("DTSTART") or ev.get("DUE")
    if not start:
        raise ValueError("no date")
    d, t = _ics_dt(*start)
    item["date"], item["start_time"] = d, t
    item["all_day"] = not t
    if kind == "VTODO":
        item["type"] = "assignment"
    end = ev.get("DTEND")
    if end:
        ed, et = _ics_dt(*end)
        if t:
            item["end_time"] = et if ed == d else ""
            if ed != d:
                item["end_date"] = ed
        else:  # all-day DTEND is exclusive
            last = (datetime.strptime(ed, "%Y-%m-%d") - timedelta(days=1)).strftime("%Y-%m-%d")
            if last > d:
                item["end_date"] = last
    rrule = ev.get("RRULE")
    if rrule:
        rr = dict(x.split("=", 1) for x in rrule[0].split(";") if "=" in x)
        freq = rr.get("FREQ", "").upper()
        item["repeat"] = {"DAILY": "daily", "WEEKLY": "weekly", "MONTHLY": "monthly"}.get(freq, "none")
        if rr.get("BYDAY") and item["repeat"] == "weekly":
            item["repeat_days"] = [ICS_DAYS[x[-2:]] for x in rr["BYDAY"].split(",") if x[-2:] in ICS_DAYS]
        if rr.get("UNTIL"):
            item["repeat_until"] = _ics_dt(rr["UNTIL"], {})[0]
    item["type"] = guess_type(item["title"], item["type"])
    return item


TYPE_WORDS = [
    (r"\b(exams?|quiz(zes)?|tests?|midterms?|finals)\b", "test"),
    (r"\bprojects?\b", "project"),
    (r"\b(due|homework|hw|assignments?|essay|paper|lab report|problem set)\b", "assignment"),
    (r"\b(appointment|appt|doctor|dentist|orthodontist|therapy|check-?up)\b", "appointment"),
    (r"\b(lecture|class|recitation|seminar)\b", "class"),
]


def guess_type(title, default):
    """Pick a type from whole words in the title ("Final Project" is a project, not a test)."""
    low = title.lower()
    for pattern, typ in TYPE_WORDS:
        if re.search(pattern, low):
            return typ
    return default


# --------------------------------------------------------------------------- Claude

def api_key():
    return get_settings().get("api_key") or os.environ.get("ANTHROPIC_API_KEY", "")


def ai_ready():
    return anthropic is not None and bool(api_key())


class AIError(Exception):
    pass


def model_for(task=None):
    """The model chosen for a task (reading, briefing, plans), or the main one."""
    s = get_settings()
    m = (s.get(f"model_{task}") if task else "") or s.get("model") or DEFAULT_MODEL
    return m if m in PRICING else DEFAULT_MODEL


def ask_claude(system, content, schema, effort="medium", max_tokens=16000, task=None):
    """One structured-output call to Claude. Returns (parsed_json, usage_info)."""
    try:
        out = _ask_claude(system, content, schema, effort, max_tokens, task)
        record_job("ai", True)
        return out
    except AIError as e:
        record_job("ai", False, str(e))
        raise


def _ask_claude(system, content, schema, effort="medium", max_tokens=16000, task=None):
    if anthropic is None:
        raise AIError("The 'anthropic' Python library isn't installed. Run start.bat again to install it.")
    key = api_key()
    if not key:
        raise AIError("No Claude API key yet. Add one in Settings to turn on AI features.")
    model = model_for(task)
    client = anthropic.Anthropic(api_key=key, timeout=180.0)

    params = dict(
        model=model,
        max_tokens=max_tokens,
        system=system,
        messages=[{"role": "user", "content": content}],
        output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
    )
    try:
        if model in FALLBACK_MODELS:
            try:
                # If a safety classifier wrongly declines, the API retries on a fallback model.
                resp = client.beta.messages.create(
                    betas=["server-side-fallback-2026-07-01"], fallbacks="default", **params)
            except anthropic.BadRequestError as e:
                if "fallback" not in str(e).lower():
                    raise
                resp = client.messages.create(**params)
        else:
            resp = client.messages.create(**params)
    except anthropic.AuthenticationError:
        raise AIError("Your Claude API key was rejected. Check it in Settings.")
    except anthropic.PermissionDeniedError:
        raise AIError("Your API key doesn't have permission for this model.")
    except anthropic.NotFoundError:
        raise AIError(f"Model '{model}' wasn't found. Pick another model in Settings.")
    except anthropic.RateLimitError:
        raise AIError("Claude is rate-limiting requests right now. Wait a minute and try again.")
    except anthropic.BadRequestError as e:
        msg = str(e)
        if "credit" in msg.lower() or "billing" in msg.lower():
            raise AIError("Your Anthropic account is out of credits. Add credits at console.anthropic.com.")
        raise AIError(f"Claude couldn't process that request: {msg[:300]}")
    except anthropic.APIStatusError as e:
        raise AIError(f"Claude had a server problem ({e.status_code}). Try again shortly.")
    except anthropic.APIConnectionError:
        raise AIError("Couldn't reach Claude. Check your internet connection.")

    if resp.stop_reason == "refusal":
        raise AIError("Claude declined to process this content.")
    if resp.stop_reason == "max_tokens":
        raise AIError("The response was too long. Try sending less at once.")
    text = next((b.text for b in resp.content if getattr(b, "type", "") == "text"), "")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise AIError("Claude's reply couldn't be read. Please try again.")

    u = resp.usage
    pin, pout = PRICING.get(model, (4.0, 20.0))
    in_tok = (u.input_tokens or 0) + (getattr(u, "cache_read_input_tokens", 0) or 0) + (getattr(u, "cache_creation_input_tokens", 0) or 0)
    cost = in_tok / 1e6 * pin + (u.output_tokens or 0) / 1e6 * pout
    record_usage(task, model, in_tok, u.output_tokens or 0, cost)
    return data, {"model": getattr(resp, "model", model), "input_tokens": in_tok,
                  "output_tokens": u.output_tokens, "est_cost_usd": round(cost, 4)}


USAGE_LOCK = threading.Lock()
USAGE_TASKS = {"extract": "Reading (+ Add & iPhone Share)", "digest": "Morning briefing", "plan": "Plan it",
               "ask": "Ask Daybook", "week": "Sunday week plan", "other": "Connection tests"}


def record_usage(task, model, in_tok, out_tok, cost):
    """Keep a running monthly total per task (an estimate; the Anthropic Console has the real bill)."""
    try:
        month = date.today().strftime("%Y-%m")
        with USAGE_LOCK:
            u = load("ai_usage", {})
            row = u.setdefault(month, {}).setdefault(task if task in USAGE_TASKS else "other",
                                                     {"calls": 0, "cost": 0.0, "input_tokens": 0, "output_tokens": 0, "models": {}})
            row["calls"] += 1
            row["cost"] = round(row["cost"] + cost, 6)
            row["input_tokens"] += in_tok
            row["output_tokens"] += out_tok
            row["models"][model] = row["models"].get(model, 0) + 1
            for old in sorted(u)[:-13]:  # keep about a year
                u.pop(old, None)
            save("ai_usage", u)
    except Exception as e:  # never let bookkeeping break an AI feature
        sys.stderr.write(f"[usage] {e}\n")


def usage_status():
    u = load("ai_usage", {})
    today = date.today()
    this_m = today.strftime("%Y-%m")
    last_m = (today.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")

    def month(m):
        rows = u.get(m, {})
        tasks = [{"task": k, "label": USAGE_TASKS[k], **rows[k]} for k in USAGE_TASKS if k in rows]
        return {"month": m, "cost": round(sum(r["cost"] for r in tasks), 6),
                "calls": sum(r["calls"] for r in tasks), "tasks": tasks}

    cur = month(this_m)
    days = today.day
    import calendar as _cal
    in_month = _cal.monthrange(today.year, today.month)[1]
    cur["projected"] = round(cur["cost"] / days * in_month, 6) if days else 0
    return {"this_month": cur, "last_month": month(last_m),
            "all_time": round(sum(r["cost"] for m in u.values() for r in m.values()), 6)}


def _str(desc=None):
    s = {"type": "string"}
    if desc:
        s["description"] = desc
    return s


EXTRACT_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": _str("One short sentence describing what you found."),
        "notes_for_user": _str("Anything ambiguous or assumed (e.g. a guessed year or time). Empty string if none."),
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": _str("Short, specific title, e.g. 'Bio 101 Midterm (Ch. 4-7)'."),
                    "type": {"type": "string", "enum": ITEM_TYPES},
                    "date": _str("YYYY-MM-DD. For assignments/projects this is the due date."),
                    "end_date": _str("YYYY-MM-DD for multi-day items, else empty string."),
                    "all_day": {"type": "boolean"},
                    "start_time": _str("HH:MM 24-hour, or empty string. For deadlines use the due time."),
                    "end_time": _str("HH:MM 24-hour, or empty string."),
                    "location": _str(),
                    "category": _str("Class, course, client or area of life, e.g. 'CHEM 210', 'Work', 'Health'."),
                    "description": _str("Key details copied or summarised from the source: requirements, topics, instructions, links, contact info."),
                    "resources": {"type": "array", "items": {"type": "string"},
                                  "description": "Things to bring, have ready, or study: materials, documents, links, logins."},
                    "subtasks": {
                        "type": "array",
                        "description": "Preparation steps with suggested dates on or before the item date (never before today).",
                        "items": {
                            "type": "object",
                            "properties": {"title": _str(), "date": _str("YYYY-MM-DD or empty string")},
                            "required": ["title", "date"],
                            "additionalProperties": False,
                        },
                    },
                    "priority": {"type": "string", "enum": ["low", "medium", "high"]},
                    "repeat": {"type": "string", "enum": ["none", "daily", "weekly", "monthly"]},
                    "repeat_days": {"type": "array", "items": {"type": "integer"},
                                    "description": "For weekly repeats: weekdays 0=Sunday..6=Saturday. Empty otherwise."},
                    "repeat_until": _str("YYYY-MM-DD last date of a repeating series, or empty string."),
                },
                "required": ["title", "type", "date", "end_date", "all_day", "start_time", "end_time", "location",
                             "category", "description", "resources", "subtasks", "priority", "repeat",
                             "repeat_days", "repeat_until"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["summary", "notes_for_user", "items"],
    "additionalProperties": False,
}

EXTRACT_SYSTEM = """You turn messy real-world input into calendar and to-do items for a personal planner.
The input may be a typed description, a forwarded email, a syllabus, a PDF, a flyer, or a screenshot of a text, chat, website or portal.

How to work:
- Find every distinct event, appointment, class, test/quiz/exam, assignment, project, deadline or reminder that the user would want on their calendar. Ignore signatures, ads, legal footers and anything already in the past unless the user clearly wants it recorded.
- Resolve relative dates ("next Friday", "tomorrow", "in two weeks", "the 5th") against the current date given to you. If a year is missing, choose the next upcoming occurrence.
- Use 24-hour HH:MM times. If there is no time, set all_day to true and leave times empty. A deadline like "due 11:59 pm Friday" becomes an assignment on Friday with start_time 23:59.
- A recurring class or meeting ("MWF 10-10:50 until Dec 12") is ONE item with repeat "weekly", repeat_days and repeat_until.
- Pick the most specific type. Tests/quizzes/exams/midterms/finals -> test. Homework, essays, labs, submissions -> assignment. Multi-week work -> project. Doctor/dentist/advisor/haircut/interview -> appointment.
- resources: practical things to bring or have ready (e.g. calculator, photo ID, insurance card, laptop & charger, printed essay, study guide, the link to submit). Use what the source says first, then add a few sensible ones. Keep each under 60 characters.
- subtasks: for tests, assignments and projects, suggest 2-5 concrete prep steps spread out on sensible dates between today and the due date (e.g. "Review chapters 4-5", "Draft outline", "Final proofread"). For simple events and appointments, leave it empty or add at most one (e.g. "Confirm appointment").
- priority: high for exams, big deadlines and anything due within 2 days; low for optional things.
- description: keep the important specifics from the source (topics covered, page counts, room numbers, instructions, phone numbers, URLs). Do not invent facts.
- Put anything you had to guess in notes_for_user so the user can double-check it.
- If there is truly nothing to schedule, return an empty items list and explain why in notes_for_user."""


def extract_items(body):
    text = (body.get("text") or "").strip()
    files = body.get("files") or []
    now_str = body.get("now") or datetime.now().isoformat(timespec="minutes")
    tz = body.get("tz") or ""

    # .ics calendar files never need AI
    ics_items, other_files, notes = [], [], []
    for f in files:
        if (f.get("name") or "").lower().endswith(".ics") or f.get("type") == "text/calendar":
            try:
                ics_items += parse_ics(base64.b64decode(f["data"]).decode("utf-8", "ignore"))
            except Exception as e:
                notes.append(f"Couldn't read {f.get('name')}: {e}")
        else:
            other_files.append(f)

    result = {"items": ics_items, "summary": "", "notes_for_user": "", "usage": None}
    if ics_items:
        result["summary"] = f"Imported {len(ics_items)} item(s) from calendar file."

    if text or other_files:
        blocks = []
        for f in other_files:
            try:
                b, note = file_to_blocks(f)
            except Exception as e:
                b, note = [], f"Couldn't read {f.get('name')}: {e}"
            blocks += b
            if note:
                notes.append(note)
        try:
            when = datetime.fromisoformat(now_str)
            when_txt = when.strftime("%A, %B %d, %Y at %I:%M %p").replace(" 0", " ")
        except ValueError:
            when_txt = now_str
        intro = f"Current date and time: {when_txt}" + (f" (time zone {tz})" if tz else "") + "."
        if text:
            blocks.append({"type": "text", "text": "What the user typed or pasted:\n" + text})
        if not blocks:
            raise AIError(" ".join(n for n in notes if n) or "Nothing readable was provided.")
        blocks.insert(0, {"type": "text", "text": intro})
        blocks.append({"type": "text", "text": "Extract the items to track."})
        data, usage = ask_claude(EXTRACT_SYSTEM, blocks, EXTRACT_SCHEMA, effort="medium", task="extract")
        for it in data.get("items", []):
            it["source"] = "ai"
        result["items"] += data.get("items", [])
        result["summary"] = " ".join(x for x in (result["summary"], data.get("summary", "")) if x)
        notes.append(data.get("notes_for_user", ""))
        result["usage"] = usage

    result["notes_for_user"] = "\n".join(n for n in notes if n)
    return result


DIGEST_SCHEMA = {
    "type": "object",
    "properties": {
        "headline": _str("A short, upbeat one-line headline for the day (max 12 words)."),
        "overview": _str("2-4 sentences: what the day looks like, the busiest stretch, and what matters most."),
        "priorities": {"type": "array", "items": {"type": "string"},
                       "description": "Top 1-4 things to focus on today, most important first."},
        "item_tips": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": _str("The id of the schedule item this tip is for."),
                    "tip": _str("One or two sentences of genuinely useful, specific advice for this item."),
                    "bring": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["id", "tip", "bring"],
                "additionalProperties": False,
            },
        },
        "weather_tip": _str("What the weather means for the day (clothes, umbrella, travel time). Empty if no weather."),
        "look_ahead": {"type": "array", "items": {"type": "string"},
                       "description": "Brief heads-ups about upcoming deadlines/tests in the next week and what to start now."},
        "closing": _str("One short encouraging sentence."),
    },
    "required": ["headline", "overview", "priorities", "item_tips", "weather_tip", "look_ahead", "closing"],
    "additionalProperties": False,
}

DIGEST_SYSTEM = """You write a personal morning briefing for a daily planner app. The reader opens it first thing in the morning.
Be warm but efficient - like a sharp personal assistant. Be specific to the actual items; never pad with generic filler.
- overview: summarise the shape of the day (e.g. "Three classes back-to-back until 2, then a free afternoon to prep for Thursday's exam").
- priorities: the few things that most need attention today, including prep tasks and anything overdue.
- item_tips: for each schedule item that benefits from it, give a practical tip (when to leave, what to review, what to double-check) and a short 'bring' list. Use the item ids given. Skip items where you have nothing useful to add.
- weather_tip: concrete advice tied to the forecast and the day's plans.
- look_ahead: the upcoming tests/deadlines worth acting on today, with a suggested small next step.
Keep every string concise. Do not invent events that aren't in the data."""


DIGEST_LOCK = threading.Lock()


def make_digest(body):
    date_key = body.get("date") or date.today().isoformat()
    schedule = body.get("schedule") or {}
    weather = body.get("weather")
    mode = body.get("generate", "never")  # auto | force | never
    h = hashlib.sha256(json.dumps(schedule, sort_keys=True).encode()).hexdigest()[:16]

    with LOCK:
        digests = load("digests", {})
    cached = digests.get(date_key)
    if mode != "force":
        if cached:
            return {"data": cached["data"], "stale": cached.get("hash") != h,
                    "generated_at": cached.get("generated_at"), "usage": None}
        if mode != "auto" or not ai_ready():
            return {"data": None, "stale": False, "generated_at": None, "usage": None}

    # Phone and computer may both ask at the same moment: only one writes it, the other waits and reuses it.
    with DIGEST_LOCK:
        if mode == "auto":
            with LOCK:
                cached = load("digests", {}).get(date_key)
            if cached:
                return {"data": cached["data"], "stale": cached.get("hash") != h,
                        "generated_at": cached.get("generated_at"), "usage": None}
        name = get_settings().get("name") or ""
        payload = {"date": date_key, "reader_name": name, "schedule": schedule, "weather": weather}
        content = [{"type": "text", "text": "Write the briefing for this day. Data:\n" + json.dumps(payload, indent=1)}]
        data, usage = ask_claude(DIGEST_SYSTEM, content, DIGEST_SCHEMA, effort="low", max_tokens=8000, task="digest")
        gen_at = datetime.now().isoformat(timespec="minutes")
        with LOCK:
            digests = load("digests", {})
            digests[date_key] = {"hash": h, "data": data, "generated_at": gen_at}
            for k in sorted(digests)[:-21]:  # keep three weeks
                digests.pop(k, None)
            save("digests", digests)
    return {"data": data, "stale": False, "generated_at": gen_at, "usage": usage}


PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "understanding": _str("2-4 plain sentences: what this assignment/test actually asks for and how it will be judged."),
        "requirements": {"type": "array", "items": {"type": "string"},
                         "description": "Concrete deliverables and rubric points to check off (format, length, sections, topics)."},
        "estimated_hours": {"type": "number", "description": "Realistic total hours of work."},
        "steps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": _str("Short action, e.g. 'Practice set: queueing problems 1-8'."),
                    "date": _str("YYYY-MM-DD"),
                    "start_time": _str("HH:MM 24-hour, placed in a free gap."),
                    "minutes": {"type": "integer"},
                    "details": _str("Exactly what to do in this session."),
                },
                "required": ["title", "date", "start_time", "minutes", "details"],
                "additionalProperties": False,
            },
        },
        "resources": {"type": "array", "items": {"type": "string"}, "description": "Materials to have ready."},
        "tips": {"type": "array", "items": {"type": "string"}},
        "questions": {"type": "array", "items": {"type": "string"},
                      "description": "Things worth asking the instructor because the instructions are unclear. Often empty."},
        "notes_for_user": _str("Warnings (e.g. not enough time left) or assumptions. Empty string if none."),
    },
    "required": ["understanding", "requirements", "estimated_hours", "steps", "resources", "tips", "questions", "notes_for_user"],
    "additionalProperties": False,
}

PLAN_SYSTEM = """You are a sharp academic coach who turns an assignment, project or test into a realistic work plan that fits the student's real calendar.

Read everything provided: the item, the student's own notes, any attached instructions/rubrics/slides/screenshots, and their calendar.
- understanding: explain what is really being asked, in plain words, including how it will be graded if that is known.
- requirements: a checklist of concrete deliverables and rubric points. Only list things supported by the material; do not invent rubric items.
- estimated_hours: be realistic for a university student, and honor any estimate the student gives.
- steps: concrete work sessions (usually 30-120 minutes each) that together finish the work.
  * Schedule each session on a specific date and start_time inside a FREE gap: never overlap a busy time, and stay inside the student's allowed daily window.
  * Never schedule anything before the current date/time. The first session should be today if a reasonable gap is left today.
  * Finish the main work at least a day before the deadline when there is time, and keep the last session for review / proofreading / submitting.
  * Avoid stacking work on days that already have tests or other deadlines; use lighter days.
  * For tests: spread practice out (spaced repetition, practice problems, a timed practice test near the end), not one cram session.
  * Respect any daily maximum the student gives.
  * details: say exactly what to do (which chapters, problems, sections, or deliverable parts).
- resources: what to have ready (files, notes, software, logins, calculator).
- tips: 2-4 specific, useful tips. questions: only genuine ambiguities worth asking the instructor.
- If there is not enough time left, do your best and say so in notes_for_user."""


def make_plan(body):
    iid = str(body.get("item_id") or "")
    item_files_dir(iid)  # validates the id
    context = str(body.get("context") or "").strip()[:20000]
    prefs = body.get("prefs") or {}
    day_start = prefs.get("day_start") if re.fullmatch(HHMM, str(prefs.get("day_start") or "")) else "08:00"
    day_end = prefs.get("day_end") if re.fullmatch(HHMM, str(prefs.get("day_end") or "")) else "22:00"
    try:
        max_minutes = max(0, int(prefs.get("max_minutes") or 0))
    except (TypeError, ValueError):
        max_minutes = 0
    try:
        now = datetime.fromisoformat(str(body.get("now")))
    except (TypeError, ValueError):
        now = datetime.now()

    with LOCK:
        items = load("items", [])
        if not any(x.get("id") == iid for x in items):
            raise ValueError("That item no longer exists.")
    new_meta = [store_file(iid, f) for f in (body.get("files") or [])]
    # Save your notes and files on the item right away, so they're kept even if planning fails.
    with LOCK:
        items = load("items", [])
        idx = next(i for i, x in enumerate(items) if x.get("id") == iid)
        items[idx] = clean_item({"plan_context": context, "files": (items[idx].get("files") or []) + new_meta}, items[idx])
        it = items[idx]
        save("items", items)

    today = now.date().isoformat()
    due = max(it.get("end_date") or it["date"], today)
    steps_now = [f"- {'[done] ' if s.get('done') else ''}{s['title']}" + (f" ({s['date']})" if s.get("date") else "")
                 for s in it.get("subtasks") or []]
    item_text = "\n".join([
        f"Title: {it['title']}",
        f"Type: {it['type']}",
        f"Course/category: {it.get('category') or '-'}",
        f"Due/date: {it['date']}" + (f" at {it['start_time']}" if it.get("start_time") else " (no time given)")
        + (f" through {it['end_date']}" if it.get("end_date") else ""),
        f"Location: {it.get('location') or '-'}",
        f"Description from the calendar/Canvas:\n{(it.get('description') or '-')[:8000]}",
        "Existing steps:\n" + ("\n".join(steps_now) if steps_now else "none"),
    ])
    blocks = [{"type": "text", "text":
               f"Current date and time: {now.strftime('%A, %B %d, %Y %H:%M')}.\n"
               f"Student's allowed work window each day: {day_start} to {day_end}."
               + (f" Maximum {max_minutes} minutes of work per day on this." if max_minutes else "")},
              {"type": "text", "text": "THE ITEM\n" + item_text}]
    if context:
        blocks.append({"type": "text", "text": "THE STUDENT'S OWN NOTES ABOUT IT\n" + context})
    notes = []
    for meta in it.get("files") or []:
        payload = stored_file_payload(iid, meta)
        if not payload:
            continue
        try:
            b, note = file_to_blocks(payload)
        except Exception as e:
            b, note = [], f"Couldn't read {meta['name']}: {e}"
        blocks += b
        if note:
            notes.append(note)
    blocks.append({"type": "text", "text": "THE STUDENT'S CALENDAR FROM TODAY TO THE DUE DATE\n"
                   + schedule_text(items, today, due, exclude_id=iid)})
    blocks.append({"type": "text", "text": "Make the plan."})

    data, usage = ask_claude(PLAN_SYSTEM, blocks, PLAN_SCHEMA, effort="medium", max_tokens=16000, task="plan")

    # Keep sessions sane: inside today..due, valid times, sensible lengths.
    steps = []
    for st in data.get("steps") or []:
        d = st.get("date") if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(st.get("date") or "")) else today
        d = min(max(d, today), due)
        t = st.get("start_time") if re.fullmatch(HHMM, str(st.get("start_time") or "")) else ""
        steps.append({"title": str(st.get("title") or "Work session")[:200], "date": d, "start_time": t,
                      "minutes": max(10, min(480, int(st.get("minutes") or 60))), "details": str(st.get("details") or "")[:800]})
    data["steps"] = sorted(steps, key=lambda x: (x["date"], x["start_time"] or "99"))
    if notes:
        data["notes_for_user"] = "\n".join([data.get("notes_for_user") or ""] + notes).strip()
    return {"plan": data, "usage": usage, "item": it}


ASK_SCHEMA = {
    "type": "object",
    "properties": {
        "reply": _str("Your answer to the user, short and friendly. Plain text, use line breaks for lists."),
        "actions": {
            "type": "array",
            "description": "Changes to make. Empty if the user only asked a question. The user confirms them before anything changes.",
            "items": {
                "type": "object",
                "properties": {
                    "op": {"type": "string", "enum": ["add", "update", "delete", "complete", "uncomplete",
                                                      "move_session", "add_session", "complete_session", "delete_session"]},
                    "label": _str("One short line describing this change for the user, e.g. 'Move \"Draft intro\" to Thu 3 PM'."),
                    "item_id": _str("Existing item id, or empty string for add."),
                    "session_id": _str("Existing work-session id, or empty string."),
                    "title": _str("New/changed title, or empty string to leave unchanged."),
                    "type": {"type": "string", "enum": ITEM_TYPES + [""]},
                    "date": _str("YYYY-MM-DD, or empty string to leave unchanged."),
                    "start_time": _str("HH:MM 24-hour, 'none' to make it all-day/untimed, or empty string to leave unchanged."),
                    "end_time": _str("HH:MM 24-hour, 'none' to clear, or empty string to leave unchanged."),
                    "minutes": {"type": "integer", "description": "Work-session length in minutes, or 0 to leave unchanged."},
                    "location": _str("Location, or empty string to leave unchanged."),
                    "note": _str("Text to add to the item's notes/description, or empty string."),
                },
                "required": ["op", "label", "item_id", "session_id", "title", "type", "date", "start_time",
                             "end_time", "minutes", "location", "note"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["reply", "actions"],
    "additionalProperties": False,
}

ASK_SYSTEM = """You are Daybook's assistant: a student's personal planner. You can answer questions about their schedule and propose changes.
You get the current date/time, their items (classes, tests, assignments, projects, events, appointments, reminders) and planned work sessions, each with an id.

Answering:
- Answer from the data only. Never invent items, dates or details. If something isn't in the data, say so.
- Be concise and concrete: dates as "Thu Dec 3", times as "10 AM". Lists are fine.
- "This week" means today through the coming Sunday unless they say otherwise.

Changing things (only when the user asks for a change, or clearly implies one like "I'm sick today, push everything"):
- Put each change in actions; the user reviews and confirms them, so describe the plan in reply ("Here's what I'd move:").
- Use existing ids exactly. For new items use op "add" with title, type, date and times.
- Work sessions belong to an item: use move_session / complete_session / delete_session with item_id AND session_id, or add_session with item_id, title, date, start_time, minutes.
- When moving work, pick free times: avoid overlaps with timed items and other sessions, keep sessions before the item's due date, stay between 8 AM and 10 PM unless told otherwise.
- Don't change dates of repeating items (classes); explain instead.
- Canvas items (marked [canvas]) get their due dates from Canvas: don't move those deadlines; you may mark them done or move their work sessions.
- Leave fields you aren't changing as empty strings (and minutes 0)."""


def _ask_context(items, today):
    first = (date.fromisoformat(today) - timedelta(days=14)).isoformat()
    lines = []
    for it in sorted(items, key=lambda x: (x.get("date") or "", x.get("start_time") or "")):
        repeating = (it.get("repeat") or "none") != "none"
        last_day = it.get("repeat_until") if repeating else (it.get("end_date") or it.get("date") or "")
        if it.get("done") and (it.get("date") or "") < first:
            continue
        if repeating and last_day and last_day < today:
            continue
        if not repeating and (last_day or "") < first and (it.get("done") or it.get("type") not in ("assignment", "project", "reminder")):
            continue  # long over (unfinished homework stays, so "what's overdue?" works)
        when = it.get("date", "")
        if it.get("end_date"):
            when += f" to {it['end_date']}"
        if it.get("start_time"):
            when += f" {it['start_time']}" + (f"-{it['end_time']}" if it.get("end_time") else "")
        if repeating:
            days = ",".join("SMTWTFS"[d] for d in it.get("repeat_days") or [])
            when = f"repeats {it['repeat']}" + (f" on {days}" if days else "") + f" from {it['date']}" + (
                f" until {it['repeat_until']}" if it.get("repeat_until") else "") + (f" at {it['start_time']}" if it.get("start_time") else "")
        flags = " [done]" if it.get("done") else ""
        flags += " [canvas]" if str(it.get("ext_id", "")).startswith("canvas:") else ""
        extra = " | ".join(x for x in (it.get("category"), it.get("location")) if x)
        lines.append(f"- id={it['id']} | {it.get('type')} | {it.get('title')} | {when}{flags}" + (f" | {extra}" if extra else ""))
        for st in it.get("subtasks") or []:
            if st.get("date") or not st.get("done"):
                lines.append(f"    session id={st['id']} | {st.get('title')} | {st.get('date') or 'no date'}"
                             + (f" {st['time']}" if st.get("time") else "") + (f" ({st['minutes']} min)" if st.get("minutes") else "")
                             + (" [done]" if st.get("done") else ""))
    return "\n".join(lines) or "(no items)"


def ask_daybook(body):
    question = str(body.get("question") or "").strip()[:4000]
    if not question:
        raise ValueError("Type a question first.")
    now_str = body.get("now") or datetime.now().isoformat(timespec="minutes")
    try:
        now = datetime.fromisoformat(now_str)
    except ValueError:
        now = datetime.now()
    with LOCK:
        items = load("items", [])
    history = []
    for m in (body.get("history") or [])[-8:]:
        if m.get("role") in ("user", "assistant") and m.get("text"):
            history.append(f"{'User' if m['role'] == 'user' else 'You'}: {str(m['text'])[:1500]}")
    content = [{"type": "text", "text":
                f"Now: {now.strftime('%A, %B %d, %Y, %I:%M %p').replace(' 0', ' ')} (today = {now.date().isoformat()}).\n\n"
                f"Items and work sessions:\n{_ask_context(items, now.date().isoformat())}\n\n"
                + (("Conversation so far:\n" + "\n".join(history) + "\n\n") if history else "")
                + f"User: {question}"}]
    data, usage = ask_claude(ASK_SYSTEM, content, ASK_SCHEMA, effort="medium", max_tokens=12000, task="ask")
    ids = {it["id"]: it for it in items}
    good = []
    for a in data.get("actions") or []:
        if a.get("op") != "add" and a.get("item_id") not in ids:
            continue  # never act on an id that doesn't exist
        if a.get("op") in ("move_session", "complete_session", "delete_session") and not any(
                st.get("id") == a.get("session_id") for st in ids[a["item_id"]].get("subtasks") or []):
            continue
        for f in ("date",):
            if a.get(f) and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", a[f]):
                a[f] = ""
        for f in ("start_time", "end_time"):
            if a.get(f) and a[f] != "none":
                v = "0" + a[f] if len(a[f]) == 4 else a[f]
                a[f] = v if re.fullmatch(HHMM, v) else ""
        good.append(a)
    return {"reply": data.get("reply") or "", "actions": good, "usage": usage}


WEEK_SCHEMA = {
    "type": "object",
    "properties": {
        "headline": _str("One short, specific line about the week, e.g. 'Exam-heavy week: ISE 4210 on Thu, paper due Fri'."),
        "overview": _str("2-3 sentences: what matters most and how to approach the week."),
        "days": {"type": "array", "description": "One entry per day in the range, in order.", "items": {
            "type": "object",
            "properties": {"date": _str("YYYY-MM-DD"), "load": {"type": "string", "enum": ["light", "moderate", "heavy"]},
                           "summary": _str("Short: the key things that day, and what to use free time for.")},
            "required": ["date", "load", "summary"], "additionalProperties": False}},
        "start_early": {"type": "array", "description": "Up to 5 things to start before their due week gets busy.", "items": {
            "type": "object",
            "properties": {"item_id": _str("Id of the item, from the data."), "title": _str(), "why": _str(),
                           "next_step": _str("A small concrete first step and when to do it.")},
            "required": ["item_id", "title", "why", "next_step"], "additionalProperties": False}},
        "watch_out": {"type": "array", "items": {"type": "string"},
                      "description": "Clashes, back-to-back crunches, things with no plan yet, early starts. Empty if none."},
    },
    "required": ["headline", "overview", "days", "start_early", "watch_out"],
    "additionalProperties": False,
}

WEEK_SYSTEM = """You are a sharp, encouraging academic coach writing a student's weekly preview, read on Sunday evening (or mid-week).
Use ONLY the data given: their calendar (classes, meetings, tests, deadlines), planned work sessions, and what's due soon after the week.
- Rate each day's load from fixed commitments plus deadlines and planned work. Call out the heaviest days.
- start_early: tests/projects/assignments due this week or early next week that need work before then, especially ones with no planned work sessions. Use their item ids.
- watch_out: real problems only (two deadlines the same day, an exam right after a late meeting, a big item with no plan). Suggest using "Plan it" for big items with no plan.
- Be concrete (days, times, course codes). Keep every string short. Never invent events."""


def week_range(today=None):
    """On Sunday: the coming Monday-Sunday. Otherwise: today through Sunday."""
    today = today or date.today()
    if today.weekday() == 6:
        start = today + timedelta(days=1)
    else:
        start = today
    end = start + timedelta(days=6 - start.weekday())
    return start, end


def week_key(start):
    return (start - timedelta(days=start.weekday())).isoformat()


def make_week(force=False, today=None):
    start, end = week_range(today)
    key = week_key(start)
    with LOCK:
        weeks = load("weekly", {})
    if weeks.get(key) and not force:
        return {**weeks[key], "key": key, "usage": None}
    if not ai_ready():
        raise AIError("The week plan needs AI. Add an API key in Settings.")
    with LOCK:
        items = load("items", [])
    later = (end + timedelta(days=7)).isoformat()
    upcoming = []
    for it in items:
        if it.get("done") or (it.get("repeat") or "none") != "none" or it.get("type") not in ("test", "assignment", "project"):
            continue
        if start.isoformat() <= it["date"] <= later or (it["date"] < start.isoformat() and it.get("type") != "test" and it["date"] >= (start - timedelta(days=14)).isoformat()):
            open_sessions = [st for st in it.get("subtasks") or [] if not st.get("done")]
            upcoming.append(f"- id={it['id']} | {it['type']} | {it['title']} | due {it['date']}"
                            + (f" {it['start_time']}" if it.get("start_time") else "") + (f" | {it.get('category')}" if it.get("category") else "")
                            + (f" | {len(open_sessions)} planned work sessions" if open_sessions else " | NO work planned yet")
                            + (" | OVERDUE" if it["date"] < date.today().isoformat() else ""))
    content = [{"type": "text", "text":
                f"Today: {(today or date.today()).strftime('%A, %B %d, %Y')}. Week: {start.isoformat()} to {end.isoformat()}.\n\n"
                f"Day by day (busy times, deadlines, planned work):\n{schedule_text(items, start.isoformat(), end.isoformat())}\n\n"
                f"Tests, assignments and projects due this week, next week, or overdue:\n" + ("\n".join(upcoming) or "(none)")}]
    data, usage = ask_claude(WEEK_SYSTEM, content, WEEK_SCHEMA, effort="medium", max_tokens=8000, task="week")
    ids = {it["id"] for it in items}
    data["start_early"] = [x for x in data.get("start_early") or [] if x.get("item_id") in ids][:5]
    entry = {"generated_at": datetime.now().isoformat(timespec="minutes"), "start": start.isoformat(), "end": end.isoformat(), "data": data}
    with LOCK:
        weeks = load("weekly", {})
        weeks[key] = entry
        for old in sorted(weeks)[:-8]:
            weeks.pop(old, None)
        save("weekly", weeks)
    return {**entry, "key": key, "usage": usage}


def week_message(entry):
    d = entry["data"]
    icons = {"light": "🟢", "moderate": "🟡", "heavy": "🔴"}
    lines = [d.get("overview", "")]
    for day in d.get("days") or []:
        try:
            name = date.fromisoformat(day["date"]).strftime("%a")
        except ValueError:
            continue
        lines.append(f"{icons.get(day.get('load'), '•')} {name}: {day.get('summary', '')}")
    if d.get("start_early"):
        lines.append("Start early: " + "; ".join(f"{x['title']} ({x['next_step']})" for x in d["start_early"][:3]))
    return f"📅 Your week: {d.get('headline', '')}"[:250], "\n".join(l for l in lines if l)


def week_tick(now=None, send=None):
    """Sunday at the chosen time: write next week's plan and send it to the phone."""
    s = get_settings()
    now = now or datetime.now()
    if now.weekday() != 6 or not s.get("week_plan_on") or not ai_ready():
        return None
    if now.strftime("%H:%M") < (s.get("week_plan_time") or "18:00"):
        return None
    if send is None and not REAL_DATA:
        return None
    start, _ = week_range(now.date())
    key = f"week:{week_key(start)}"
    with LOCK:
        log = load("notify_log", {})
    if key in log:
        return None
    with LOCK:
        log = load("notify_log", {})
        log[key] = now.isoformat(timespec="minutes")  # mark first, so a failure doesn't retry every 30 seconds
        save("notify_log", log)
    entry = make_week(today=now.date())
    if s.get("notify_enabled") and s.get("notify_topic"):
        title, body = week_message(entry)
        (send or (lambda t, m, p: ntfy_send(t, m, p, click=open_url(), settings=s)))(title, body, 3)
    return entry


def test_key():
    data, usage = ask_claude("Reply with the requested JSON.", [{"type": "text", "text": "Say ok."}],
                             {"type": "object", "properties": {"ok": {"type": "string"}},
                              "required": ["ok"], "additionalProperties": False},
                             effort="low", max_tokens=2000)
    return {"ok": True, "usage": usage}


# --------------------------------------------------------------------------- phone access

SESSION_COOKIE = "daybook_session"
SESSION_DAYS = 180
FAILED_LOGINS = {}  # ip -> [timestamps]
SERVER = {"httpd": None, "host": None, "restart": False}


def is_loopback(ip):
    try:
        return ipaddress.ip_address(ip.split("%")[0]).is_loopback or ip.startswith("::ffff:127.")
    except ValueError:
        return False


def hash_passcode(code, salt_hex):
    return hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), bytes.fromhex(salt_hex), 200_000).hex()


def check_passcode(code):
    s = get_settings()
    if not s.get("passcode_hash") or not code:
        return False
    return hmac.compare_digest(hash_passcode(code, s["passcode_salt"]), s["passcode_hash"])


def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(device):
    token = secrets.token_urlsafe(32)
    now = time.time()
    with LOCK:
        sessions = {k: v for k, v in load("sessions", {}).items()
                    if now - v.get("last_seen", 0) < SESSION_DAYS * 86400}
        sessions[_token_hash(token)] = {"created": now, "last_seen": now, "device": device[:160]}
        save("sessions", sessions)
    return token


def valid_session(token):
    if not token:
        return False
    h = _token_hash(token)
    now = time.time()
    with LOCK:
        sessions = load("sessions", {})
        sess = sessions.get(h)
        if not sess or now - sess.get("last_seen", 0) > SESSION_DAYS * 86400:
            return False
        if now - sess["last_seen"] > 3600:
            sess["last_seen"] = now
            save("sessions", sessions)
    return True


def end_session(token):
    if not token:
        return
    with LOCK:
        sessions = load("sessions", {})
        if sessions.pop(_token_hash(token), None):
            save("sessions", sessions)


def login_blocked(ip):
    now = time.time()
    FAILED_LOGINS[ip] = [t for t in FAILED_LOGINS.get(ip, []) if now - t < 600]
    return len(FAILED_LOGINS[ip]) >= 5


def network_addresses():
    """IPv4 addresses a phone could use to reach this computer, best first."""
    primary = None
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; this just picks the main network card
        primary = s.getsockname()[0]
        s.close()
    except OSError:
        pass
    ips = set([primary] if primary else [])
    try:
        ips |= {i[4][0] for i in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    except OSError:
        pass
    out = []
    for ip in ips:
        a = ipaddress.ip_address(ip)
        if a.is_loopback or a.is_link_local:
            continue
        if a in ipaddress.ip_network("100.64.0.0/10"):
            out.append((1, ip, "Tailscale - works anywhere (home, school, mobile data)"))
        elif ip == primary:
            out.append((0, ip, "Same Wi-Fi as this computer"))
        elif a.is_private:
            out.append((2, ip, "Other network adapter (try this only if the first one doesn't work)"))
    return [{"ip": ip, "label": label} for _, ip, label in sorted(out)]


def qr_svg(text):
    if qrcode is None:
        return ""
    try:
        img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, box_size=10, border=2)
        svg = img.to_string(encoding="unicode")
        return re.sub(r'width="[^"]+" height="[^"]+" ', "", svg, count=1)  # let CSS size it
    except Exception:
        return ""


def phone_status():
    s = get_settings()
    listening_all = SERVER.get("host") == "0.0.0.0"
    addrs = []
    if s.get("phone_access") and listening_all:
        for a in network_addresses():
            url = f"http://{a['ip']}:{PORT}/"
            addrs.append({**a, "url": url, "qr": qr_svg(url)})
    with LOCK:
        phones = len(load("sessions", {}))
    ts = tailscale_info()
    if ts.get("url") and s.get("phone_access"):
        addrs.insert(0, {"ip": ts["dns"], "label": "Secure address (https) - works anywhere, and Daybook opens even when this computer is off",
                         "url": ts["url"], "qr": qr_svg(ts["url"]), "secure": True})
    return {"enabled": bool(s.get("phone_access")), "has_passcode": bool(s.get("passcode_hash")),
            "listening_all": listening_all, "addresses": addrs, "phones_signed_in": phones, "tailscale": ts}


TS_CACHE = {"at": 0, "info": None}


def tailscale_exe():
    for c in (shutil.which("tailscale"), r"C:\Program Files\Tailscale\tailscale.exe",
              r"C:\Program Files (x86)\Tailscale\tailscale.exe", "/usr/bin/tailscale",
              "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
        if c and os.path.exists(c):
            return c
    return None


def _ts(*args, timeout=10):
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    return subprocess.run([tailscale_exe(), *args], capture_output=True, text=True, timeout=timeout,
                          creationflags=flags, encoding="utf-8", errors="ignore")


def tailscale_info(fresh=False):
    """Is Tailscale here, and is the secure (https) address for Daybook switched on?"""
    if not fresh and TS_CACHE["info"] and time.time() - TS_CACHE["at"] < 60:
        return TS_CACHE["info"]
    info = {"installed": False, "dns": "", "https_ready": False, "serving": False, "url": ""}
    if tailscale_exe():
        info["installed"] = True
        try:
            st = json.loads(_ts("status", "--json").stdout or "{}")
            info["dns"] = ((st.get("Self") or {}).get("DNSName") or "").rstrip(".")
            info["https_ready"] = bool(st.get("CertDomains"))
            serve = _ts("serve", "status", "--json").stdout or "{}"
            info["serving"] = bool(re.search(rf"(127\.0\.0\.1|localhost):{PORT}\b", serve))
            if info["serving"] and info["dns"]:
                info["url"] = f"https://{info['dns']}/"
        except Exception:
            pass
    TS_CACHE.update(at=time.time(), info=info)
    return info


def set_secure_address(enable):
    if not tailscale_exe():
        raise ValueError("Tailscale isn't installed on this computer.")
    if not enable:
        _ts("serve", "--https=443", "off")
        return {"ok": True, **tailscale_info(fresh=True)}
    flags = 0x08000000 if os.name == "nt" else 0
    proc = subprocess.Popen([tailscale_exe(), "serve", "--bg", f"http://127.0.0.1:{PORT}"], stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, creationflags=flags, encoding="utf-8", errors="ignore")
    out = []

    def read():
        for line in proc.stdout:
            out.append(line)
    threading.Thread(target=read, daemon=True).start()
    try:
        proc.wait(timeout=25)
    except subprocess.TimeoutExpired:
        proc.kill()
    text = "".join(out)
    m = re.search(r"https://login\.tailscale\.com/\S+", text)
    info = tailscale_info(fresh=True)
    if info["serving"]:
        return {"ok": True, **info}
    if m:
        return {"ok": False, "approve_url": m.group(0), **info}
    raise ValueError("Tailscale said: " + (text.strip()[:300] or "no answer"))


def phone_bases():
    """Addresses a phone can use, best first: the secure Tailscale address, then plain ones."""
    out = []
    ts = tailscale_info()
    if ts.get("url") and get_settings().get("phone_access"):
        out.append((ts["url"], "Secure Tailscale address (https) - works anywhere"))
    if get_settings().get("phone_access") and SERVER.get("host") == "0.0.0.0":
        for a in sorted(network_addresses(), key=lambda a: not a["ip"].startswith("100.")):
            out.append((f"http://{a['ip']}:{PORT}/", a["label"]))
    return out


def bind_host():
    return "0.0.0.0" if get_settings().get("phone_access") else HOST


def schedule_restart():
    """Re-open the server on a different network setting without closing the app."""
    def go():
        time.sleep(0.7)
        SERVER["restart"] = True
        if SERVER["httpd"]:
            SERVER["httpd"].shutdown()
    threading.Thread(target=go, daemon=True).start()


LOGIN_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#4f46e5"><link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<title>Daybook - sign in</title>
<style>
 body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1117;color:#e8eaf1;
   font:16px/1.5 "Segoe UI",system-ui,-apple-system,Roboto,sans-serif;padding:1rem;box-sizing:border-box}
 .box{box-sizing:border-box;width:min(360px,100%);background:#171a23;border:1px solid #2a2f3d;border-radius:18px;padding:1.6rem}
 img{width:56px;height:56px;border-radius:14px} h1{font-size:1.4rem;margin:.6rem 0 .2rem}
 p{color:#9aa1b5;margin:.2rem 0 1rem} input{width:100%;box-sizing:border-box;font-size:1.1rem;padding:.7rem .8rem;
   border-radius:10px;border:1px solid #2a2f3d;background:#0f1117;color:#e8eaf1;letter-spacing:.1em}
 button{width:100%;margin-top:.8rem;font-size:1rem;font-weight:600;padding:.75rem;border:0;border-radius:10px;
   background:#818cf8;color:#0f1117} .err{color:#f87171;font-weight:600}
</style></head><body><form class="box" method="post" action="/login">
<img src="/icons/icon-192.png" alt=""><h1>Daybook</h1><p>Enter the passcode you set on your computer.</p>
{msg}<input name="passcode" type="password" autocomplete="current-password" autofocus required
 placeholder="Passcode"><button type="submit">Sign in</button></form></body></html>"""

OFF_HTML = """<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Daybook</title></head><body style="font-family:system-ui;padding:2rem;background:#0f1117;color:#e8eaf1">
<h1>Phone access is off</h1><p>Turn it on in Daybook &rarr; Settings &rarr; Phone access, on your computer.</p></body></html>"""

WRONG_CODE = '<p class="err">That passcode didn&#39;t match.</p>'
TOO_MANY = '<p class="err">Too many wrong tries. Wait 10 minutes.</p>'


# --------------------------------------------------------------------------- Canvas

CANVAS_LOCK = threading.Lock()
CANVAS_SYNC_HOURS = 3
CANVAS_SHAPE_VERSION = "2"  # bump when canvas_shape changes, so existing items get re-shaped once
CANVAS_FIELDS = ("title", "date", "end_date", "start_time", "end_time", "all_day", "location", "description", "category")
TERM_RE = r"\s*[-_ ]?\b(19|20)\d{2}\s*(FS|SP|SS|WS|FA|SU|WI|Fall|Spring|Summer|Winter)\b|\b(Fall|Spring|Summer|Winter)\s+\d{2,4}\b"


def check_canvas_url(url):
    url = (url or "").strip()
    u = urlparse(url)
    if u.scheme == "webcal":
        url = "https" + url[len("webcal"):]
        u = urlparse(url)
    if u.scheme != "https" or not u.netloc:
        raise ValueError("Paste the full Calendar Feed link from Canvas (it starts with https://).")
    if "/feeds/calendars/" not in u.path and not u.path.endswith(".ics"):
        raise ValueError("That doesn't look like a Canvas Calendar Feed link. In Canvas: Calendar, then Calendar Feed (bottom right).")
    return url


def _nice_words(text):
    small = {"of", "and", "the", "for", "in", "on", "to", "a", "an", "&"}
    words = re.sub(r"[_]+", " ", text).split()
    return " ".join(w.lower() if i and w.lower() in small else w[:1].upper() + w[1:].lower()
                    for i, w in enumerate(words))


def course_info(raw):
    """'ISE-4230-01-58157-2026FS-STOCHASTIC MODELS' -> ('ISE 4230', 'ISE4230');
    'COLUM-ORG-TRULASKE_MASTER'S_PROGRAMS' -> ("Trulaske Master's Programs", None)."""
    raw = (raw or "").strip()
    m = re.match(r"^([A-Za-z]{2,10})[-_ ]?(\d{3,4}[A-Za-z]?)(?![0-9])", raw)
    if m:
        return f"{m.group(1).upper()} {m.group(2).upper()}", (m.group(1) + m.group(2)).upper()
    if "-ORG-" in raw.upper():
        name = raw[raw.upper().index("-ORG-") + 5:]
        name = re.sub(r"(?i)[_ ]resources$", "", name)
        return _nice_words(name), None
    return re.sub(TERM_RE, "", raw, flags=re.I).strip(" -_") or raw, None


def canvas_shape(ev):
    """Make a Canvas feed event look like a Daybook item."""
    uid = ev.get("ext_id", "").removeprefix("ics:")
    m = re.match(r"^(.*?)\s*\[([^\]]+)\]\s*$", ev["title"])
    code = None
    if m:
        ev["title"] = m.group(1).strip()
        ev["category"], code = course_info(m.group(2))
    is_assignment = "assignment" in uid
    if is_assignment:
        ev["type"] = guess_type(ev["title"], "assignment")
        if ev["type"] not in ("test", "project"):
            ev["type"] = "assignment"
        if ev.get("start_time"):
            ev["end_time"] = ""  # a due time, not a span
            ev.pop("end_date", None)
    elif code:
        # A calendar event named after the course itself ("2026FS-ENGINR-2200-02") is a class meeting.
        compact = re.sub(r"[^A-Z0-9]", "", ev["title"].upper())  # "2026FSENGINR220002"
        leftover = re.sub(r"[^A-Z]", "", compact.replace(code, "")) if code in compact else None
        if leftover is not None and re.fullmatch(r"(FS|SP|SS|WS|FA|SU|WI)?", leftover):
            ev["type"] = "class"
            ev["title"] = f"{ev['category']} class"
    desc = ev.get("description") or ""
    if "<" in desc and ">" in desc:
        desc = strip_html(desc)
    if ev.get("url"):
        desc = (desc + "\n\n" if desc else "") + "Open in Canvas: " + ev["url"]
    ev["description"] = desc.strip()[:3000]
    ev["ext_id"] = "canvas:" + uid
    ev["ext_type"] = ev["type"]
    ev["ext_ver"] = CANVAS_SHAPE_VERSION
    ev["source"] = "canvas"
    ev["priority"] = "high" if ev["type"] == "test" else "medium"
    return ev


def merge_multiday(events):
    """Canvas lists a 10-day break as 10 separate all-day events. Join back-to-back days into one item.
    Returns (events, ids that were folded into another item)."""
    out, absorbed, groups = [], set(), {}
    for ev in events:
        if ev.get("all_day") and ev.get("type") != "assignment" and not ev.get("end_date"):
            groups.setdefault((ev["title"].lower(), ev.get("category", "")), []).append(ev)
        else:
            out.append(ev)
    for evs in groups.values():
        evs.sort(key=lambda e: e["date"])
        run = [evs[0]]
        for e in evs[1:] + [None]:
            if e is not None and e["date"] == (date.fromisoformat(run[-1]["date"]) + timedelta(days=1)).isoformat():
                run.append(e)
                continue
            first = run[0]
            if len(run) > 1:
                first["end_date"] = run[-1]["date"]
                absorbed.update(x["ext_id"] for x in run[1:])
            out.append(first)
            run = [e]
    return out, absorbed


def canvas_sync():
    try:
        out = _canvas_sync()
        record_job("canvas", True)
        return out
    except Exception as e:
        record_job("canvas", False, str(e))
        raise


def _canvas_sync():
    settings = get_settings()
    url = settings.get("canvas_feed_url")
    if not url:
        raise ValueError("Canvas isn't connected yet.")
    hidden = set(settings.get("canvas_hidden") or [])
    with CANVAS_LOCK:
        req = urllib.request.Request(url, headers={"User-Agent": "Daybook/1.0 (personal planner)"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read(20 * 1024 * 1024).decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            raise ValueError(f"Canvas returned an error ({e.code}). The feed link may have changed - copy it again from Canvas.")
        except (urllib.error.URLError, TimeoutError, OSError):
            raise ValueError("Couldn't reach Canvas. Check your internet connection.")
        if "BEGIN:VCALENDAR" not in raw:
            raise ValueError("That link didn't return a calendar. Make sure you copied the Calendar Feed link.")

        today = date.today().isoformat()
        cutoff = (date.today() - timedelta(days=14)).isoformat()
        shaped = [canvas_shape(e) for e in parse_ics(raw) if e.get("ext_id")]
        events, absorbed = merge_multiday(shaped)
        events = [e for e in events if (e.get("end_date") or e["date"]) >= cutoff]
        courses = sorted({e.get("category", "") for e in shaped if e.get("category")} | hidden)
        events = [e for e in events if e.get("category", "") not in hidden]
        feed_ids = {e["ext_id"] for e in events}
        added = updated = removed = 0

        with LOCK:
            items = load("items", [])
            before_ids = {it["id"]: it for it in items}
            keep = []
            for it in items:
                ext = str(it.get("ext_id", ""))
                if ext.startswith("canvas:") and ext not in feed_ids:
                    gone = (ext in absorbed
                            or it.get("category", "") in hidden
                            or ((it.get("end_date") or it["date"]) >= today and not it.get("done") and not it.get("subtasks")))
                    if gone:  # merged, hidden, or deleted in Canvas (unless you'd started working on it)
                        removed += 1
                        continue
                keep.append(it)
            items = keep
            index = {it.get("ext_id"): i for i, it in enumerate(items) if it.get("ext_id")}
            for ev in events:
                fingerprint = hashlib.sha256(json.dumps({k: ev.get(k) for k in CANVAS_FIELDS + ("ext_type", "ext_ver")},
                                                        sort_keys=True).encode()).hexdigest()[:16]
                ev["ext_hash"] = fingerprint
                i = index.get(ev["ext_id"])
                if i is None:
                    if (ev.get("end_date") or ev["date"]) < today:
                        ev["done"] = True  # already in the past when it first arrived: don't call it overdue
                    items.append(clean_item(ev))
                    index[ev["ext_id"]] = len(items) - 1
                    added += 1
                elif items[i].get("ext_hash") != fingerprint:
                    # Canvas changed it (new due date, renamed...). Keep your checkmarks, steps and bring-lists.
                    cur = items[i]
                    patch = {k: ev.get(k, "") for k in CANVAS_FIELDS}
                    patch.update(ext_hash=fingerprint, ext_ver=CANVAS_SHAPE_VERSION)
                    if cur.get("type") == cur.get("ext_type", cur.get("type")):  # you haven't changed the type yourself
                        patch.update(type=ev["type"], ext_type=ev["type"], priority=ev["priority"])
                    if cur.get("ext_ver") != CANVAS_SHAPE_VERSION and (ev.get("end_date") or ev["date"]) < today:
                        patch["done"] = True  # one-time cleanup of items imported before this rule existed
                    items[i] = clean_item(patch, cur)
                    updated += 1
            save("items", items)
            after_ids = {it["id"]: it for it in items}
            record_history("canvas", [(before_ids.get(k), after_ids.get(k)) for k in set(before_ids) | set(after_ids)
                                      if before_ids.get(k) is not after_ids.get(k)], label="Canvas sync")
            s = get_settings()
            s["canvas_last_sync"] = datetime.now().isoformat(timespec="minutes")
            s["canvas_courses"] = courses
            parts = [f"{len(events)} current items", f"{added} new", f"{updated} updated"]
            if removed:
                parts.append(f"{removed} removed")
            s["canvas_last_result"] = ", ".join(parts)
            save("settings", s)
    return {"added": added, "updated": updated, "removed": removed, "in_feed": len(events)}


# --------------------------------------------------------------------------- other calendars (Outlook, Google, ...)
# A private "ICS" link to another calendar. Daybook checks it every hour and keeps the next few months in sync,
# so meetings and appointments show up and count as busy time when Plan it / Ask schedule your work.

CAL_PAST_DAYS = 14
CAL_AHEAD_DAYS = 180
CAL_SYNC_MINUTES = 60
CAL_LOCK = threading.Lock()
JOIN_RE = re.compile(r"https://(?:teams\.microsoft\.com/l/meetup-join|[\w.-]*zoom\.us/j|meet\.google\.com|[\w.-]*webex\.com)/[^\s<>\"')\]]+")


def check_calendar_url(url):
    url = (url or "").strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[len("webcal://"):]
    u = urlparse(url)
    if u.scheme != "https" or not u.netloc:
        raise ValueError("Paste the full calendar link (it starts with https:// or webcal://).")
    return url


def calendar_public(c):
    """What the app may see about a calendar (never the secret link itself)."""
    return {k: c.get(k) for k in ("id", "name", "remind", "last_sync", "last_result", "last_error")} | {
        "host": urlparse(c.get("url") or "").netloc}


def _cal_of(it, s=None):
    ext = str(it.get("ext_id", ""))
    if not ext.startswith("cal:"):
        return None
    cid = ext.split(":")[1]
    return next((c for c in (s or get_settings()).get("calendars") or [] if c.get("id") == cid), None)


def quiet_item(it, s=None):
    """Items from another calendar whose reminders you turned off (that calendar's own app already reminds you)."""
    c = _cal_of(it, s)
    return bool(c) and not c.get("remind")


def _occurrence_item(ev, cal):
    start = ev.get("DTSTART").dt
    end = ev.get("DTEND").dt if ev.get("DTEND") else None
    if end is None and ev.get("DURATION"):
        end = start + ev.get("DURATION").dt
    timed = isinstance(start, datetime)
    title = str(ev.get("SUMMARY") or "").strip() or "Busy"
    item = {"title": title[:300], "location": str(ev.get("LOCATION") or "").strip()[:300],
            "category": cal.get("name") or "Calendar", "source": "calendar",
            "type": guess_type(title, "event")}
    if item["type"] == "class" and "class" not in title.lower():
        item["type"] = "event"
    if timed:
        start = start.astimezone() if start.tzinfo else start
        item.update(date=start.date().isoformat(), start_time=start.strftime("%H:%M"), all_day=False)
        if isinstance(end, datetime):
            end = end.astimezone() if end.tzinfo else end
            if end.date() > start.date():
                item["end_date"] = end.date().isoformat()
            item["end_time"] = end.strftime("%H:%M") if end > start else ""
        key = start.isoformat(timespec="minutes")
    else:
        item.update(date=start.isoformat(), start_time="", all_day=True)
        if end and isinstance(end, date) and (end - start).days > 1:
            item["end_date"] = (end - timedelta(days=1)).isoformat()
        key = start.isoformat()
    desc = str(ev.get("DESCRIPTION") or "")
    if "<" in desc and ">" in desc:
        desc = strip_html(desc)
    desc = re.sub(r"_{8,}|-{8,}", "", desc).strip()
    join = JOIN_RE.search(desc + " " + item["location"] + " " + str(ev.get("URL") or ""))
    if join:
        desc = f"Join: {join.group(0)}\n\n{desc}"
    item["description"] = desc[:1500].strip()
    item["ext_id"] = f"cal:{cal['id']}:{hashlib.sha1((str(ev.get('UID')) + key).encode()).hexdigest()[:20]}"
    return item


def calendar_events(raw, cal):
    if icalendar is None:
        raise ValueError("Daybook needs to install its calendar reader: close Daybook and run start.bat once.")
    try:
        parsed = icalendar.Calendar.from_ical(raw)
    except Exception:
        raise ValueError("That link didn't return a readable calendar.")
    first = date.today() - timedelta(days=CAL_PAST_DAYS)
    occ = recurring_ical_events.of(parsed).between(first, date.today() + timedelta(days=CAL_AHEAD_DAYS))
    out = []
    for ev in occ:
        title = str(ev.get("SUMMARY") or "")
        if str(ev.get("STATUS") or "").upper() == "CANCELLED" or re.match(r"(?i)^(canceled|cancelled):", title):
            continue
        try:
            out.append(_occurrence_item(ev, cal))
        except Exception:
            continue
    return out


def calendar_sync(cal_id):
    s = get_settings()
    cal = next((c for c in s.get("calendars") or [] if c.get("id") == cal_id), None)
    if not cal:
        raise ValueError("That calendar isn't connected.")
    with CAL_LOCK:
        req = urllib.request.Request(cal["url"], headers={"User-Agent": "Daybook/1.0 (personal planner)"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read(30 * 1024 * 1024)
        except urllib.error.HTTPError as e:
            raise ValueError(f"The calendar returned an error ({e.code}). The link may have been turned off or changed.")
        except (urllib.error.URLError, TimeoutError, OSError):
            raise ValueError("Couldn't reach that calendar. Check your internet connection.")
        if b"BEGIN:VCALENDAR" not in raw[:5000].upper():
            raise ValueError("That link didn't return a calendar. Copy the ICS link again.")
        events = calendar_events(raw, cal)
        today = date.today().isoformat()
        prefix = f"cal:{cal_id}:"
        added = updated = removed = dupes = 0
        with LOCK:
            items = load("items", [])
            before_ids = {it["id"]: it for it in items}
            feed_ids = {e["ext_id"] for e in events}
            keep = []
            for it in items:
                ext = str(it.get("ext_id", ""))
                if ext.startswith(prefix) and ext not in feed_ids and (it.get("end_date") or it["date"]) >= today \
                        and not it.get("subtasks"):
                    removed += 1  # cancelled, moved or deleted in the other calendar
                    continue
                keep.append(it)
            items = keep
            index = {it.get("ext_id"): i for i, it in enumerate(items) if it.get("ext_id")}
            # Something you already added yourself at the same date and time? Don't add it twice.
            mine = {(it["date"], it.get("start_time")) for it in items
                    if it.get("start_time") and not str(it.get("ext_id", "")).startswith(prefix)}
            for ev in events:
                fp = hashlib.sha256(json.dumps({k: ev.get(k) for k in CANVAS_FIELDS + ("type",)}, sort_keys=True).encode()).hexdigest()[:16]
                ev["ext_hash"] = fp
                i = index.get(ev["ext_id"])
                if i is None:
                    if ev.get("start_time") and (ev["date"], ev["start_time"]) in mine:
                        dupes += 1
                        continue
                    if (ev.get("end_date") or ev["date"]) < today:
                        ev["done"] = True
                    ev["ext_type"] = ev["type"]
                    items.append(clean_item(ev))
                    index[ev["ext_id"]] = len(items) - 1
                    added += 1
                elif items[i].get("ext_hash") != fp:
                    cur = items[i]
                    patch = {k: ev.get(k, "") for k in CANVAS_FIELDS}
                    patch["ext_hash"] = fp
                    if cur.get("type") == cur.get("ext_type", cur.get("type")):
                        patch.update(type=ev["type"], ext_type=ev["type"])
                    items[i] = clean_item(patch, cur)
                    updated += 1
            save("items", items)
            after_ids = {it["id"]: it for it in items}
            record_history("calendar", [(before_ids.get(k), after_ids.get(k)) for k in set(before_ids) | set(after_ids)
                                        if before_ids.get(k) is not after_ids.get(k)], label=f"{cal.get('name')} sync")
            s = get_settings()
            for c in s.get("calendars") or []:
                if c.get("id") == cal_id:
                    c["last_sync"] = datetime.now().isoformat(timespec="minutes")
                    parts = [f"{len(events)} events", f"{added} new", f"{updated} updated"]
                    if removed:
                        parts.append(f"{removed} removed")
                    if dupes:
                        parts.append(f"{dupes} skipped (you already had them)")
                    c["last_result"] = ", ".join(parts)
                    c["last_error"] = ""
            save("settings", s)
    return {"added": added, "updated": updated, "removed": removed, "duplicates": dupes, "in_feed": len(events)}


def calendars_due():
    """Sync any calendar that hasn't been checked for an hour (runs from the background loop)."""
    for c in get_settings().get("calendars") or []:
        last = c.get("last_sync")
        try:
            stale = not last or datetime.now() - datetime.fromisoformat(last) >= timedelta(minutes=CAL_SYNC_MINUTES)
        except ValueError:
            stale = True
        if not stale:
            continue
        try:
            calendar_sync(c["id"])
        except Exception as e:
            with LOCK:
                s = get_settings()
                for x in s.get("calendars") or []:
                    if x.get("id") == c["id"]:
                        x["last_error"] = str(e)[:300]
                        x["last_sync"] = datetime.now().isoformat(timespec="minutes")  # try again in an hour
                save("settings", s)


# --------------------------------------------------------------------------- health check
# A quick "is everything working?" view, plus one phone alert when something stays broken.

HEALTH_LOCK = threading.Lock()


def record_job(name, ok, error=""):
    try:
        with HEALTH_LOCK:
            h = load("health", {})
            j = h.setdefault(name, {})
            now = datetime.now().isoformat(timespec="minutes")
            if ok:
                j["ok_at"] = now
            else:
                j["err_at"], j["err"] = now, str(error)[:300]
            save("health", h)
    except Exception:
        pass


def _age_h(iso):
    try:
        return (datetime.now() - datetime.fromisoformat(iso)).total_seconds() / 3600
    except (TypeError, ValueError):
        return None


def _ago(iso):
    h = _age_h(iso)
    if h is None:
        return "never"
    if h < 1:
        return f"{max(1, round(h * 60))} min ago"
    if h < 48:
        return f"{round(h)} h ago"
    return f"{round(h / 24)} days ago"


def _job_failing(h, name):
    j = h.get(name) or {}
    return bool(j.get("err_at")) and (j.get("err_at") or "") > (j.get("ok_at") or "")


def health_status():
    s = get_settings()
    h = load("health", {})
    checks = []

    def add(key, label, status, detail, fix="", alert=False):
        checks.append({"key": key, "label": label, "status": status, "detail": detail, "fix": fix, "alert": alert})

    # Daybook itself
    if os.name == "nt":
        if STARTUP_LINK.exists():
            add("autostart", "Starts with Windows", "ok", "Daybook starts by itself when you sign in.")
        else:
            add("autostart", "Starts with Windows", "warn", "Auto-start is off, so Daybook stops when its window closes.",
                "Settings → This computer → tick Start automatically.")
    # backups
    info = backup_info()
    age = _age_h(info.get("last"))
    if age is None or age > 50:
        add("backup", "Daily backup", "warn", f"Last backup: {_ago(info.get('last'))}.", "Settings → This computer → Back up now.", alert=True)
    else:
        add("backup", "Daily backup", "ok", f"Last backup {_ago(info.get('last'))} ({info.get('count')} days kept)"
            + (", plus OneDrive" if info.get("cloud_enabled") else "") + ".")
    # AI
    if ai_ready():
        if _job_failing(h, "ai"):
            err = h["ai"]["err"]
            serious = any(w in err.lower() for w in ("rejected", "credits", "permission", "wasn't found"))
            add("ai", "AI (Claude)", "error" if serious else "warn", f"Last AI request failed: {err}",
                "Check your key and credits at console.anthropic.com." if serious else "Usually temporary.", alert=serious)
        else:
            add("ai", "AI (Claude)", "ok", "Working" + (f" (last used {_ago((h.get('ai') or {}).get('ok_at'))})" if (h.get("ai") or {}).get("ok_at") else "") + ".")
    else:
        add("ai", "AI (Claude)", "off", "No API key, so AI features are off.", "Settings → AI.")
    # Canvas
    if s.get("canvas_feed_url"):
        age = _age_h(s.get("canvas_last_sync"))
        if _job_failing(h, "canvas"):
            add("canvas", "Canvas", "error", f"Sync failing: {h['canvas']['err']}", "Settings → Canvas → Sync now. If it keeps failing, copy the feed link again.", alert=True)
        elif age is None or age > 12:
            add("canvas", "Canvas", "warn", f"Last synced {_ago(s.get('canvas_last_sync'))}.", "Settings → Canvas → Sync now.", alert=age is None or age > 24)
        else:
            add("canvas", "Canvas", "ok", f"Synced {_ago(s.get('canvas_last_sync'))}.")
    # other calendars
    for c in s.get("calendars") or []:
        if c.get("last_error"):
            add(f"cal-{c['id']}", f"{c.get('name')} calendar", "error", f"Sync failing: {c['last_error']}",
                "Settings → Other calendars → Sync now, or publish the calendar again and reconnect.", alert=True)
        else:
            add(f"cal-{c['id']}", f"{c.get('name')} calendar", "ok", f"Synced {_ago(c.get('last_sync'))}. {c.get('last_result') or ''}".strip())
    # notifications
    if s.get("notify_enabled"):
        if _job_failing(h, "ntfy"):
            add("ntfy", "Phone notifications", "error", f"Sending failed: {h['ntfy']['err']}", "Settings → Phone notifications → Send a test.")
        else:
            j = h.get("ntfy") or {}
            add("ntfy", "Phone notifications", "ok", f"Last sent {_ago(j.get('ok_at'))}." if j.get("ok_at") else "On (nothing sent yet).")
    else:
        add("ntfy", "Phone notifications", "off", "Off.", "Settings → Phone notifications.")
    # iPhone calendar
    if s.get("cal_feed_token"):
        st = load("calfeed_state", {})
        age = _age_h(st.get("fetched"))
        if age is None:
            add("feed", "iPhone calendar", "warn", "Your iPhone hasn't subscribed yet.", "Settings → iPhone calendar alerts.")
        elif age > 48:
            add("feed", "iPhone calendar", "warn", f"Your iPhone last updated {_ago(st.get('fetched'))}, so its alerts may be out of date.",
                "Make sure Tailscale is on on your iPhone and the Daybook calendar is still subscribed.", alert=age > 72)
        else:
            add("feed", "iPhone calendar", "ok", f"Your iPhone updated {_ago(st.get('fetched'))} ({len(st.get('alarms') or {})} alerts).")
    # phone access / secure address
    if s.get("phone_access"):
        ts = tailscale_info()
        if ts.get("installed") and not ts.get("dns"):
            add("tailscale", "Tailscale", "error", "Tailscale isn't connected on this computer, so your phone can't reach Daybook away from home.",
                "Open the Tailscale app on this computer and connect.", alert=True)
        elif ts.get("url"):
            add("tailscale", "Phone access", "ok", f"Secure address on: {ts['url']}")
        elif ts.get("installed"):
            add("tailscale", "Phone access", "warn", "On, but the secure (https) address is off, so the phone can't open Daybook offline.",
                "Settings → Phone access → Turn on secure address.")
        else:
            add("tailscale", "Phone access", "ok", "On (home Wi-Fi only; install Tailscale for anywhere).")
    # waiting shares
    inbox = load("inbox", [])
    if inbox:
        oldest = min(e["at"] for e in inbox)
        add("inbox", "Shared from iPhone", "warn" if (_age_h(oldest) or 0) > 48 else "ok",
            f"{len(inbox)} waiting for review in + Add.", "Open + Add and review them.")
    order = {"error": 0, "warn": 1, "ok": 2, "off": 3}
    checks.sort(key=lambda c: order[c["status"]])
    worst = checks[0]["status"] if checks else "ok"
    return {"overall": worst if worst in ("error", "warn") else "ok", "checks": checks,
            "problems": sum(c["status"] in ("error", "warn") for c in checks), "checked_at": datetime.now().isoformat(timespec="minutes")}


HEALTH_STATE = {"last": 0.0}


def health_tick(now=None, send=None):
    """Every 15 minutes: if something important stays broken, tell the phone once a day."""
    if time.time() - HEALTH_STATE["last"] < 15 * 60 and now is None:
        return []
    HEALTH_STATE["last"] = time.time()
    s = get_settings()
    if not s.get("notify_enabled") or not s.get("notify_topic") or (send is None and not REAL_DATA):
        return []
    now = now or datetime.now()
    bad = [c for c in health_status()["checks"] if c["alert"] and c["status"] in ("error", "warn")]
    with LOCK:
        log = load("notify_log", {})
    fresh = [c for c in bad if (_age_h(log.get(f"health:{c['key']}")) or 999) >= 24]
    if not fresh:
        return []
    send = send or (lambda t, m, p: ntfy_send(t, m, p, click=open_url(), settings=s))
    body = "\n".join(f"• {c['label']}: {c['detail']}" + (f" → {c['fix']}" if c["fix"] else "") for c in fresh)
    send("⚠️ Daybook needs attention", body[:3500], 4)
    with LOCK:
        log = load("notify_log", {})
        for c in fresh:
            log[f"health:{c['key']}"] = now.isoformat(timespec="minutes")
        save("notify_log", log)
    return fresh


# --------------------------------------------------------------------------- this computer: auto-start, backups

def cloud_folder():
    """Your OneDrive folder, if this computer has one."""
    for var in ("OneDrive", "OneDriveCommercial", "OneDriveConsumer"):
        v = os.environ.get(var)
        if v and Path(v).is_dir():
            return Path(v)
    return None


def _ps_quote(text):
    return "'" + str(text).replace("'", "''") + "'"


def set_autostart(enabled):
    if os.name != "nt":
        raise ValueError("Auto-start is only set up for Windows.")
    if not enabled:
        STARTUP_LINK.unlink(missing_ok=True)
        return
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    if not pythonw.exists():
        raise ValueError("Couldn't find pythonw.exe next to Python. Run start.bat once, then try again.")
    script = ";".join([
        f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut({_ps_quote(STARTUP_LINK)})",
        f"$s.TargetPath={_ps_quote(pythonw)}",
        f"$s.Arguments={_ps_quote(chr(34) + str(ROOT / 'server.py') + chr(34) + ' --background --no-browser')}",
        f"$s.WorkingDirectory={_ps_quote(ROOT)}",
        f"$s.IconLocation={_ps_quote(str(WEB / 'icons' / 'daybook.ico') + ',0')}",
        "$s.Description='Daybook planner (runs in the background)'",
        "$s.WindowStyle=7",
        "$s.Save()",
    ])
    STARTUP_DIR.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                       capture_output=True, text=True, timeout=60,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if r.returncode != 0 or not STARTUP_LINK.exists():
        raise ValueError("Windows didn't let Daybook create the startup shortcut: " + (r.stderr or "").strip()[:200])


def backups_dir():
    return DATA / "backups"


def backup_now():
    """Copy your items and settings into data/backups/<date>/ (and optionally OneDrive). Keeps the last 14 days."""
    today = date.today().isoformat()
    folder = backups_dir() / today
    folder.mkdir(parents=True, exist_ok=True)
    with LOCK, FILE_LOCK:
        for name in ("items", "settings"):
            src = _path(name)
            if src.exists():
                shutil.copy2(src, folder / src.name)
        files = DATA / "files"
        if files.is_dir():
            shutil.copytree(files, folder / "files", dirs_exist_ok=True)
    days = sorted(d for d in backups_dir().iterdir() if d.is_dir() and re.fullmatch(r"\d{4}-\d{2}-\d{2}", d.name))
    for old in days[:-BACKUP_KEEP_DAYS]:
        shutil.rmtree(old, ignore_errors=True)
    s = get_settings()
    cloud = cloud_folder()
    if s.get("backup_cloud") and cloud:
        # Only your items go to the cloud copy - never settings.json (API key, Canvas link, passcode).
        dest = cloud / "Daybook Backups"
        dest.mkdir(exist_ok=True)
        if _path("items").exists():
            shutil.copy2(_path("items"), dest / f"items-{today}.json")
        olds = sorted(dest.glob("items-*.json"))
        for old in olds[:-30]:
            old.unlink(missing_ok=True)
    with LOCK:
        s = get_settings()
        s["last_backup"] = datetime.now().isoformat(timespec="minutes")
        save("settings", s)
    return backup_info()


def backup_info():
    d = backups_dir()
    days = sorted(x.name for x in d.iterdir() if x.is_dir()) if d.is_dir() else []
    cloud = cloud_folder()
    return {"last": get_settings().get("last_backup", ""), "count": len(days), "oldest": days[0] if days else "",
            "folder": str(d), "cloud_available": bool(cloud), "cloud_name": cloud.name if cloud else "",
            "cloud_enabled": bool(get_settings().get("backup_cloud"))}


def system_status():
    return {"autostart": STARTUP_LINK.exists(), "background": BACKGROUND, "windows": os.name == "nt",
            "folder": str(ROOT), "log": str(DATA / "daybook.log") if BACKGROUND else "", "backups": backup_info()}


def open_folder(path):
    if os.name == "nt":
        os.startfile(str(path))  # opens File Explorer on this computer


def schedule_stop(respawn=False):
    def go():
        time.sleep(0.7)
        SERVER["restart"] = False
        SERVER["respawn"] = respawn
        if SERVER["httpd"]:
            SERVER["httpd"].shutdown()
    threading.Thread(target=go, daemon=True).start()


def scheduler_loop():
    """Background jobs: Canvas sync every few hours, daily backup (and later: notifications)."""
    last_canvas_check = 0.0
    while True:
        try:
            if not (backups_dir() / date.today().isoformat()).exists():
                backup_now()
                empty_old_trash()
        except Exception as e:
            sys.stderr.write(f"[backup] failed: {e}\n")
        if time.time() - last_canvas_check > 15 * 60:
            last_canvas_check = time.time()
            try:
                st = get_settings()
                last = st.get("canvas_last_sync")
                if st.get("canvas_feed_url") and (not last or datetime.now() - datetime.fromisoformat(last) >= timedelta(hours=CANVAS_SYNC_HOURS)):
                    canvas_sync()
            except Exception as e:
                sys.stderr.write(f"[canvas] sync failed: {e}\n")
            try:
                calendars_due()
            except Exception as e:
                sys.stderr.write(f"[calendars] sync failed: {e}\n")
        for job in EXTRA_JOBS:
            try:
                job()
            except Exception as e:
                sys.stderr.write(f"[{getattr(job, '__name__', 'job')}] failed: {e}\n")
        time.sleep(30)


# --------------------------------------------------------------------------- phone notifications (ntfy)

WMO = {0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Freezing fog",
       51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
       61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
       71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Showers", 81: "Showers",
       82: "Heavy showers", 85: "Snow showers", 86: "Heavy snow showers", 95: "Thunderstorms", 96: "Storms with hail", 99: "Storms with hail"}
SOON_TYPES = ("test", "appointment", "event")


def ntfy_send(title, message, priority=3, click=None, settings=None):
    s = settings or get_settings()
    topic = s.get("notify_topic")
    if not topic:
        raise ValueError("Notifications aren't set up yet.")
    base = (s.get("notify_server") or "https://ntfy.sh").rstrip("/")
    payload = {"topic": topic, "title": title[:250], "message": (message or " ")[:3800], "priority": priority}
    if click:
        payload["click"] = click
    req = urllib.request.Request(base + "/", data=json.dumps(payload).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "Daybook/1.0 (personal planner)"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            r.read()
        record_job("ntfy", True)
    except urllib.error.HTTPError as e:
        record_job("ntfy", False, f"refused ({e.code})")
        raise ValueError(f"The notification service refused the message ({e.code}).")
    except (urllib.error.URLError, TimeoutError, OSError):
        record_job("ntfy", False, "couldn't reach ntfy")
        raise ValueError("Couldn't reach the notification service. Check the internet connection.")


def open_url():
    """Link a notification opens: your Daybook, if your phone can reach it."""
    if not get_settings().get("phone_access"):
        return None
    if tailscale_info().get("url"):
        return tailscale_info()["url"]
    if SERVER.get("host") != "0.0.0.0":
        return None
    addrs = network_addresses()
    tail = [a for a in addrs if a["ip"].startswith("100.")]
    pick = (tail or addrs or [None])[0]
    return f"http://{pick['ip']}:{PORT}/" if pick else None


def weather_line(day):
    loc = get_settings().get("location")
    if not loc:
        return ""
    f = get_settings().get("units") != "celsius"
    q = urllib.parse.urlencode({
        "latitude": loc["lat"], "longitude": loc["lon"], "timezone": "auto", "start_date": day, "end_date": day,
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
        "temperature_unit": "fahrenheit" if f else "celsius"})
    try:
        with urllib.request.urlopen(f"https://api.open-meteo.com/v1/forecast?{q}", timeout=10) as r:
            d = json.loads(r.read())["daily"]
        rain = d["precipitation_probability_max"][0] or 0
        return (f"{round(d['temperature_2m_max'][0])}°/{round(d['temperature_2m_min'][0])}° "
                f"{WMO.get(d['weather_code'][0], '')}" + (f", {rain}% rain" if rain >= 20 else ""))
    except Exception:
        return ""


def _t12(hhmm):
    h, m = map(int, hhmm.split(":"))
    if (h, m) == (23, 59):
        return "11:59 PM"
    return f"{h % 12 or 12}{':%02d' % m if m else ''} {'PM' if h >= 12 else 'AM'}"


def _mins(hhmm):
    h, m = map(int, hhmm.split(":"))
    return h * 60 + m


def _clean_time(t):
    return t if t and re.fullmatch(HHMM, t) else ""


def agenda(items, day):
    """What's on a given day: calendar items (not done) and planned work sessions."""
    occ = [{**it, "start_time": _clean_time(it.get("start_time"))} for it in items
           if occurs_on(it, day) and not it.get("done")]
    occ.sort(key=lambda it: (bool(it.get("start_time")), it.get("start_time") or ""))
    sessions = [(it, {**st, "time": _clean_time(st.get("time"))}) for it in items if not it.get("done")
                for st in (it.get("subtasks") or []) if st.get("date") == day and not st.get("done")]
    sessions.sort(key=lambda x: x[1].get("time") or "99")
    return occ, sessions


def morning_message(items, day):
    s = get_settings()
    occ, sessions = agenda(items, day)
    d = date.fromisoformat(day)
    upcoming = sorted([it for it in items if (it.get("repeat") or "none") == "none" and not it.get("done")
                       and it.get("type") in ("test", "assignment", "project")
                       and day < it["date"] <= (d + timedelta(days=4)).isoformat()], key=lambda it: it["date"])
    overdue = [it for it in items if (it.get("repeat") or "none") == "none" and not it.get("done")
               and it.get("type") in ("assignment", "project", "reminder") and (it.get("end_date") or it["date"]) < day]
    wx = weather_line(day)
    title = f"☀️ {d.strftime('%A')}" + (f" · {wx}" if wx else "")
    has_test = any(it.get("type") == "test" for it in occ)
    if s.get("notify_private"):
        bits = [f"{len(occ)} thing{'s' if len(occ) != 1 else ''} today"]
        if sessions:
            bits.append(f"{len(sessions)} work session{'s' if len(sessions) != 1 else ''}")
        if upcoming:
            bits.append(f"{len(upcoming)} deadline{'s' if len(upcoming) != 1 else ''} soon")
        if overdue:
            bits.append(f"{len(overdue)} overdue")
        return title, ", ".join(bits) + ". Tap to open Daybook.", (4 if has_test else 3)
    lines = []
    digest = load("digests", {}).get(day)
    if digest and digest.get("data", {}).get("headline"):
        lines.append("✨ " + digest["data"]["headline"])
    for it in occ[:8]:
        if it.get("type") in ("assignment", "project"):
            when = f"Due {_t12(it['start_time'])}" if it.get("start_time") else "Due today"
        else:
            when = _t12(it["start_time"]) if it.get("start_time") else "All day"
        lines.append(f"{when} · {it['title']}" + (" 📝" if it.get("type") == "test" else ""))
    if len(occ) > 8:
        lines.append(f"…and {len(occ) - 8} more")
    for it, st in sessions[:4]:
        lines.append(f"📖 {_t12(st['time']) if st.get('time') else 'Today'} · {st['title']}"
                     + (f" ({st['minutes']} min)" if st.get("minutes") else ""))
    if not occ and not sessions:
        lines.append("Nothing scheduled today. 🎉")
    if upcoming:
        lines.append("Coming up: " + ", ".join(f"{it['title']} {date.fromisoformat(it['date']).strftime('%a')}" for it in upcoming[:4]))
    if overdue:
        lines.append(f"⚠️ {len(overdue)} overdue")
    return title, "\n".join(lines), (4 if has_test else 3)


def evening_message(items, day):
    s = get_settings()
    tomorrow = (date.fromisoformat(day) + timedelta(days=1)).isoformat()
    occ, sessions = agenda(items, tomorrow)
    important = [it for it in occ if it.get("type") in ("test", "assignment", "project", "appointment")]
    if not important and not sessions:
        return None
    tests = [it for it in important if it.get("type") == "test"]
    if s.get("notify_private"):
        txt = f"Tomorrow: {len(important)} thing{'s' if len(important) != 1 else ''} to be ready for" + (
            " (including a test)" if tests else "") + (f", {len(sessions)} work sessions" if sessions else "") + "."
        return "🌙 Heads-up for tomorrow", txt, (4 if tests else 3)
    head = important[0]["title"] if important else sessions[0][1]["title"]
    more = len(important) + (0 if important else len(sessions)) - 1
    title = f"🌙 Tomorrow: {head}" + (f" + {more} more" if more > 0 else "")
    lines = []
    for it in important:
        when = _t12(it["start_time"]) if it.get("start_time") else ("due" if it.get("type") in ("assignment", "project") else "all day")
        lines.append(f"{'📝 ' if it.get('type') == 'test' else ''}{it['title']} — {when}")
        if it.get("type") == "test" and it.get("resources"):
            lines.append("   Bring: " + ", ".join(it["resources"][:4]))
    for it, st in sessions[:4]:
        lines.append(f"📖 {_t12(st['time']) if st.get('time') else ''} {st['title']}".strip())
    return title, "\n".join(lines), (4 if tests else 3)


def notify_tick(now=None, send=None):
    """Runs every 30 seconds. Sends anything that's due, once."""
    s = get_settings()
    if not s.get("notify_enabled") or not s.get("notify_topic"):
        return []
    if send is None and not REAL_DATA:
        return []  # a test copy of Daybook (other data folder) must never send to your phone
    now = now or datetime.now()
    send = send or (lambda t, m, p: ntfy_send(t, m, p, click=open_url(), settings=s))
    day, hhmm, now_m = now.date().isoformat(), now.strftime("%H:%M"), now.hour * 60 + now.minute
    with LOCK:
        log = load("notify_log", {})
        items = load("items", [])
    cutoff = (now - timedelta(days=3)).isoformat()
    week_cut = (now - timedelta(days=10)).isoformat()
    log = {k: v for k, v in log.items() if v >= cutoff or (k.startswith(("week:", "health:")) and v >= week_cut)}
    due = []
    if s.get("notify_morning") and s["notify_morning"] <= hhmm < "12:00" and f"morning:{day}" not in log:
        due.append((f"morning:{day}", morning_message(items, day)))
    if s.get("notify_evening_on") and s.get("notify_evening") and hhmm >= s["notify_evening"] and f"evening:{day}" not in log:
        due.append((f"evening:{day}", evening_message(items, day)))
    occ, sessions = agenda(items, day)
    feed = load("calfeed_state", {}) if s.get("cal_replaces_ntfy") else {}
    if s.get("notify_soon_on"):
        for it in occ:
            if not it.get("start_time") or quiet_item(it, s):
                continue
            left = _mins(it["start_time"]) - now_m
            key = f"soon:{it['id']}:{day}"
            window = 60 if it.get("type") in SOON_TYPES else 120 if it.get("type") in DEADLINE_TYPES else 0
            if 0 < left <= window and key not in log and phone_has_alarm(key, it["start_time"], s, feed, now):
                due.append((key, None))  # the iPhone calendar alerts for this one itself
                continue
            if it.get("type") in SOON_TYPES and 0 < left <= 60 and key not in log:
                msg = None if s.get("notify_private") else " · ".join(x for x in (it.get("location"), it.get("category")) if x)
                title = ("⏰ Starting soon" if s.get("notify_private") else f"⏰ In {left} min: {it['title']}")
                due.append((key, (title, msg or "Open Daybook for details.", 4 if it.get("type") == "test" else 3)))
            elif it.get("type") in ("assignment", "project") and 0 < left <= 120 and key not in log:
                title = "⏳ Something is due soon" if s.get("notify_private") else f"⏳ Due in {left // 60 and f'{left // 60} h ' or ''}{left % 60 and f'{left % 60} min' or ''}".rstrip() + f": {it['title']}"
                due.append((key, (title, "Don't forget to submit." if not s.get("notify_private") else "Open Daybook for details.", 4)))
    if s.get("notify_sessions_on"):
        for it, st in sessions:
            if not st.get("time"):
                continue
            late = now_m - _mins(st["time"])
            key = f"session:{st['id']}:{day}"
            if 0 <= late < 10 and key not in log and phone_has_alarm(key, st["time"], s, feed, now):
                due.append((key, None))
                continue
            if 0 <= late < 10 and key not in log:
                if s.get("notify_private"):
                    due.append((key, ("📖 Time for a work session", "Open Daybook to see what's planned.", 3)))
                else:
                    body = (st.get("details") or "") + (f"\nFor: {it['title']}" if it.get("title") else "")
                    due.append((key, (f"📖 Time to work: {st['title']}" + (f" ({st['minutes']} min)" if st.get("minutes") else ""), body.strip(), 3)))
    sent = []
    for key, msg in due:
        if msg:
            send(*msg)
            sent.append(msg)
        log[key] = now.isoformat(timespec="minutes")
    if due:
        with LOCK:
            save("notify_log", log)
    return sent


def notify_status():
    s = get_settings()
    base = (s.get("notify_server") or "https://ntfy.sh").rstrip("/")
    url = f"{base}/{s['notify_topic']}" if s.get("notify_topic") else ""
    return {k: s.get(k) for k in ("notify_enabled", "notify_topic", "notify_server", "notify_morning", "notify_evening",
                                  "notify_evening_on", "notify_soon_on", "notify_sessions_on", "notify_private")} | {
        "subscribe_url": url, "qr": qr_svg(url) if url else "", "click_url": open_url()}


def new_topic():
    return "daybook-" + secrets.token_urlsafe(15).replace("_", "x").replace("-", "y").lower()


# --------------------------------------------------------------------------- iPhone Share (Shortcut)
# The iPhone Share button sends a screenshot, photo, PDF or text here; Claude reads it and the results
# wait in the + Add tab for you to review.

def sniff_upload(raw, ctype="", name=""):
    """Work out what an upload is from its first bytes. Returns (mime, extension)."""
    ctype = (ctype or "").split(";")[0].strip().lower()
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png", ".png"
    if raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg", ".jpg"
    if raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif", ".gif"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp", ".webp"
    if raw[4:8] == b"ftyp" and raw[8:12] in (b"heic", b"heix", b"hevc", b"heim", b"heis", b"mif1", b"msf1", b"avif"):
        return "image/heic", ".heic"
    if raw[:5] == b"%PDF-":
        return "application/pdf", ".pdf"
    if raw[:2] == b"PK" and (name.lower().endswith(".docx") or b"word/" in raw[:4000]):
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"
    if raw[:15].lower().startswith((b"begin:vcalendar", b"\xef\xbb\xbfbegin:vcal")):
        return "text/calendar", ".ics"
    if ctype in ("message/rfc822",) or name.lower().endswith(".eml"):
        return "message/rfc822", ".eml"
    return "text/plain", ".txt"


def prepare_image(raw, mime):
    """Convert iPhone photos (HEIC) to JPEG and shrink big images. Returns (bytes, mime)."""
    if Image is None:
        if mime == "image/heic":
            raise ValueError("This is an iPhone photo (HEIC). Run start.bat once so Daybook can install the photo reader.")
        return raw, mime
    if mime not in ("image/heic",) and len(raw) < 1_500_000:
        return raw, mime
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except Exception:
        if mime == "image/heic":
            raise ValueError("Couldn't read that iPhone photo.")
        return raw, mime
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    img.thumbnail((2000, 2000))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=85)
    return out.getvalue(), "image/jpeg"


def share_receive(raw, ctype="", name=""):
    if not raw:
        raise ValueError("Nothing was shared.")
    mime, ext = sniff_upload(raw, ctype, name)
    if mime.startswith("image/"):
        raw, mime = prepare_image(raw, mime)
        ext = ".jpg" if mime == "image/jpeg" else ext
    fname = (re.sub(r"[^\w.\- ]", "", name)[:80] or f"shared-{datetime.now():%H%M%S}")
    if not fname.lower().endswith(ext):
        fname = os.path.splitext(fname)[0] + ext
    if mime == "text/plain":
        text = raw.decode("utf-8", "ignore").strip()
        body = {"text": text, "files": []}
        what = (text[:60] + "...") if len(text) > 60 else text
    else:
        body = {"text": "", "files": [{"name": fname, "type": mime, "data": base64.b64encode(raw).decode()}]}
        what = fname
    if not ai_ready() and mime != "text/calendar":
        raise ValueError("Daybook's AI is off. Add an API key in Settings on your computer.")
    body["now"] = datetime.now().isoformat(timespec="minutes")
    res = extract_items(body)
    entry = {"id": uuid.uuid4().hex[:12], "at": datetime.now().isoformat(timespec="seconds"), "what": what,
             "summary": res.get("summary") or "", "notes_for_user": res.get("notes_for_user") or "",
             "items": res.get("items") or [], "usage": res.get("usage")}
    if entry["items"]:
        with LOCK:
            inbox = load("inbox", [])
            inbox.append(entry)
            save("inbox", inbox[-50:])
    return entry


def share_reply_text(entry):
    items = entry["items"]
    if not items:
        return "Daybook didn't find anything to schedule in that." + (f"\n{entry['notes_for_user']}" if entry["notes_for_user"] else "")
    lines = []
    for it in items[:5]:
        try:
            d = date.fromisoformat(it.get("date") or "").strftime("%a %b %d").replace(" 0", " ")
        except ValueError:
            d = ""
        t = _t12(it["start_time"]) if re.fullmatch(HHMM, it.get("start_time") or "") else ""
        lines.append(f"• {it.get('title')} – {d} {t}".strip())
    more = f"\n…and {len(items) - 5} more" if len(items) > 5 else ""
    return (f"Found {len(items)}:\n" + "\n".join(lines) + more + "\n\nOpen Daybook → + Add to review and save.")


def share_status():
    s = get_settings()
    token = s.get("share_token") or ""
    links = []
    if token:
        for base, label in phone_bases():
            page = f"{base}share/{token}"
            links.append({"label": label, "page": page, "qr": qr_svg(page) if not links else ""})
    return {"enabled": bool(token), "phone_access": bool(s.get("phone_access")), "links": links,
            "ai_ready": ai_ready(), "photo_support": pillow_heif is not None}


SHARE_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Daybook Share</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;max-width:32rem;margin:0 auto;padding:1.5rem;line-height:1.5;color:#1f2430}
.url{background:#eef1ff;border-radius:.6rem;padding:.7rem;word-break:break-all;font-family:ui-monospace,monospace;font-size:.85rem}
button{display:block;width:100%;background:#4f6bed;color:#fff;border:0;padding:.9rem;border-radius:.8rem;font-weight:600;font-size:1.05rem;margin:.8rem 0 1.4rem}
li{margin-bottom:.7rem}b.a{background:#f1f1f4;padding:0 .3rem;border-radius:.3rem}.tip{color:#666;font-size:.9rem}</style></head>
<body><h1>📤 Share to Daybook</h1>
<p>This adds <b>Daybook</b> to your iPhone's Share button. Share a screenshot, photo, PDF or text, and Daybook reads it and saves what it finds for you to review.</p>
<p><b>1. Copy your private link:</b></p>
<div class="url" id="u">{url}</div>
<button onclick="navigator.clipboard.writeText(document.getElementById('u').textContent).then(()=>{this.textContent='Copied ✓'})">Copy link</button>
<p><b>2. Make the shortcut</b> (one time, about 2 minutes). Open the <b>Shortcuts</b> app → tap <b>+</b>:</p>
<ol>
<li>Tap the name at the top → rename it <b>Daybook</b>. Tap the <b>ⓘ</b> (or the name's menu) → turn on <b>Show in Share Sheet</b>.</li>
<li>At the top it now says <i>Receive <b>Any</b> input from Share Sheet</i>. Tap <b>Any</b> and leave just <b>Images</b>, <b>PDFs</b>, <b>Text</b> and <b>Files</b> (optional).</li>
<li>Search actions for <b class="a">Get Contents of URL</b> and add it. Tap <b>URL</b> → paste your link.</li>
<li>Tap the <b>›</b> arrow on that action: <b>Method</b> = <b>POST</b>, <b>Request Body</b> = <b>File</b>, and set <b>File</b> to <b>Shortcut Input</b>.</li>
<li>Add the action <b class="a">Show Notification</b> (or <b class="a">Show Result</b>) and set it to <b>Contents of URL</b>.</li>
<li>Tap <b>Done</b>.</li>
</ol>
<p><b>3. Try it:</b> take a screenshot → tap it → Share (□↑) → <b>Daybook</b>. After a few seconds you'll see what it found. Then open Daybook → <b>+ Add</b> to review and save.</p>
<p class="tip">Tailscale must be on (it is, if this page opened). Share one screenshot at a time. Keep the link private: anyone with it could send things into your Daybook's review list.</p>
</body></html>"""


# --------------------------------------------------------------------------- iPhone calendar feed
# A private calendar link your phone's Calendar app subscribes to. The phone keeps its own copy,
# so the alerts built into it go off even when this computer is off.

FEED_PAST_DAYS = 14
FEED_AHEAD_DAYS = 120
FEED_TRUST_HOURS = 48  # how long to trust "the phone already has this alert" after its last check-in
DEADLINE_TYPES = ("assignment", "project")
DAY_BEFORE_TYPES = ("test", "assignment", "project")


def _ics_text(s):
    return (str(s or "").replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
            .replace("\r\n", "\n").replace("\n", "\\n"))


def _ics_fold(line):
    """Lines may be at most 75 bytes; longer ones continue on the next line after a space."""
    out, cur, n = [], "", 0
    for ch in line:
        b = len(ch.encode("utf-8"))
        if n + b > 73:
            out.append(cur)
            cur, n = " ", 1
        cur += ch
        n += b
    out.append(cur)
    return "\r\n".join(out)


def _utc(dt):
    """A local (this computer's time zone) datetime -> iCalendar UTC time."""
    return dt.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _at(day, hhmm):
    return datetime.fromisoformat(f"{day}T{hhmm}")


def _alarm(minutes_before, text):
    trig = f"-PT{minutes_before}M" if minutes_before > 0 else "PT0M"
    return ["BEGIN:VALARM", "ACTION:DISPLAY", _ics_fold("DESCRIPTION:" + _ics_text(text)),
            f"TRIGGER:{trig}", "END:VALARM"]


def build_feed(items, s=None, now=None):
    """The calendar file the phone downloads, plus which reminders it contains
    (so ntfy doesn't send the same one again)."""
    s = s or get_settings()
    now = now or datetime.now()
    first = (now.date() - timedelta(days=FEED_PAST_DAYS)).isoformat()
    last = (now.date() + timedelta(days=FEED_AHEAD_DAYS)).isoformat()
    stamp = _utc(now)
    soon_on, sess_on, eve_on = s.get("cal_soon_on", True), s.get("cal_sessions_on", True), s.get("cal_daybefore_on", True)
    evening = _clean_time(s.get("notify_evening")) or "19:00"
    before_midnight = 24 * 60 - _mins(evening)  # "the evening before" for all-day items
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Daybook//Planner//EN", "CALSCALE:GREGORIAN",
             "METHOD:PUBLISH", "X-WR-CALNAME:Daybook", "X-WR-CALDESC:Your Daybook planner",
             "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"]
    alarms = {}

    def event(uid, summary, start_lines, desc, alarm_list):
        lines.extend(["BEGIN:VEVENT", f"UID:{uid}", f"DTSTAMP:{stamp}", *start_lines,
                      _ics_fold("SUMMARY:" + _ics_text(summary))])
        if desc:
            lines.append(_ics_fold("DESCRIPTION:" + _ics_text(desc)))
        for a in alarm_list:
            lines.extend(a)
        lines.append("END:VEVENT")

    for it in items:
        if it.get("done") or not it.get("date") or quiet_item(it, s):
            continue
        typ = it.get("type") or "other"
        st, et = _clean_time(it.get("start_time")), _clean_time(it.get("end_time"))
        timed = bool(st) and not it.get("all_day")
        repeating = (it.get("repeat") or "none") != "none"
        if repeating:
            days, d = [], date.fromisoformat(max(first, it["date"]))
            while d.isoformat() <= last:
                if occurs_on(it, d.isoformat()):
                    days.append(d.isoformat())
                d += timedelta(days=1)
        elif it["date"] <= last and (it.get("end_date") or it["date"]) >= first:
            days = [it["date"]]
        else:
            days = []
        title = ("Due: " if typ in DEADLINE_TYPES else "") + (it.get("title") or "Untitled")
        desc = "\n".join(x for x in (
            it.get("category"),
            ("Bring: " + ", ".join(it["resources"][:8])) if it.get("resources") else "",
            (it.get("description") or "")[:1500]) if x)
        for day in days:
            uid = f"{it['id']}-{day.replace('-', '')}@daybook" if repeating else f"{it['id']}@daybook"
            span_end = it.get("end_date") if (not repeating and (it.get("end_date") or "") > day) else day
            al = []
            if timed:
                start = _at(day, st)
                if et and (span_end > day or et > st):
                    end = _at(span_end, et)
                elif typ in DEADLINE_TYPES:
                    end = start
                else:
                    end = start + timedelta(hours=1)
                when = [f"DTSTART:{_utc(start)}", f"DTEND:{_utc(end)}"]
                if eve_on and typ == "test":  # exams: a heads-up the evening before, too
                    al.append(_alarm(_mins(st) + before_midnight,
                                     f"Tomorrow {_t12(st)}: {it.get('title')}"))
                if soon_on and typ in SOON_TYPES:
                    al.append(_alarm(60, f"In 1 hour: {it.get('title')}"))
                    alarms[f"soon:{it['id']}:{day}"] = st
                elif soon_on and typ in DEADLINE_TYPES:
                    al.append(_alarm(120, f"Due in 2 hours: {it.get('title')}"))
                    alarms[f"soon:{it['id']}:{day}"] = st
            else:
                after = (date.fromisoformat(span_end) + timedelta(days=1)).strftime("%Y%m%d")
                when = [f"DTSTART;VALUE=DATE:{day.replace('-', '')}", f"DTEND;VALUE=DATE:{after}"]
                if eve_on and typ in DAY_BEFORE_TYPES:
                    al.append(_alarm(before_midnight, ("Due tomorrow: " if typ in DEADLINE_TYPES else "Tomorrow: ")
                                     + (it.get("title") or "Untitled")))
            if it.get("location"):
                when.append(_ics_fold("LOCATION:" + _ics_text(it["location"])))
            event(uid, title, when, desc, al)

        for sub in it.get("subtasks") or []:
            t = _clean_time(sub.get("time"))
            if sub.get("done") or not t or not (first <= (sub.get("date") or "") <= last):
                continue
            start = _at(sub["date"], t)
            end = start + timedelta(minutes=sub.get("minutes") or 60)
            al = []
            if sess_on:
                al.append(_alarm(0, f"Time to work: {sub.get('title')}"))
                alarms[f"session:{sub['id']}:{sub['date']}"] = t
            desc2 = "\n".join(x for x in (sub.get("details"), f"For: {it.get('title')}") if x)
            event(f"{it['id']}-s-{sub['id']}@daybook", "📖 " + (sub.get("title") or "Work session"),
                  [f"DTSTART:{_utc(start)}", f"DTEND:{_utc(end)}"], desc2, al)
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n", alarms


def feed_checked_in(alarms, device):
    with LOCK:
        save("calfeed_state", {"fetched": datetime.now().isoformat(timespec="seconds"),
                               "device": (device or "")[:160], "alarms": alarms})


def phone_has_alarm(key, hhmm, s, state, now):
    """True if the phone calendar (as of its last check-in) will already alert for this, at this time."""
    if not s.get("cal_feed_token") or not s.get("cal_replaces_ntfy"):
        return False
    try:
        fetched = datetime.fromisoformat(state.get("fetched") or "")
    except ValueError:
        return False
    if now - fetched > timedelta(hours=FEED_TRUST_HOURS):
        return False
    return (state.get("alarms") or {}).get(key) == hhmm


def feed_status():
    s = get_settings()
    token = s.get("cal_feed_token") or ""
    reachable = bool(s.get("phone_access")) and SERVER.get("host") == "0.0.0.0"
    state = load("calfeed_state", {}) if token else {}
    links = []
    if token:
        for base, label in phone_bases():
            page = f"{base}feed/{token}"
            links.append({"label": label, "page": page, "ip": base, "qr": qr_svg(page) if not links else ""})
    reachable = reachable or bool(links)
    return {"enabled": bool(token), "reachable": reachable, "phone_access": bool(s.get("phone_access")),
            "links": links, "last_fetch": state.get("fetched"), "device": state.get("device"),
            "alarms": len(state.get("alarms") or {}),
            "soon_on": s.get("cal_soon_on", True), "sessions_on": s.get("cal_sessions_on", True),
            "daybefore_on": s.get("cal_daybefore_on", True), "replaces_ntfy": bool(s.get("cal_replaces_ntfy")),
            "evening": s.get("notify_evening") or "19:00", "notify_enabled": bool(s.get("notify_enabled"))}


FEED_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Daybook calendar</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;max-width:30rem;margin:0 auto;padding:1.5rem;line-height:1.5;color:#1f2430}
a.btn{display:block;text-align:center;background:#4f6bed;color:#fff;padding:.9rem;border-radius:.8rem;text-decoration:none;font-weight:600;font-size:1.1rem;margin:1.2rem 0}
li{margin-bottom:.6rem}.warn{background:#fff4d6;border-radius:.6rem;padding:.6rem .8rem}code{word-break:break-all}</style></head>
<body><h1>📅 Daybook on your iPhone Calendar</h1>
<a class="btn" href="{webcal}">Subscribe in Calendar</a>
<ol>
<li>Tap <b>Subscribe in Calendar</b>, then <b>Subscribe</b>.</li>
<li>If it says it can't connect using SSL, tap <b>Continue</b>. (The connection goes through Tailscale, which already encrypts it.)</li>
<li class="warn"><b>Important:</b> on the next screen, turn <b>OFF</b> &ldquo;<b>Remove Alerts</b>&rdquo;. Otherwise your iPhone throws the reminders away. Then tap <b>Add</b> (or Done).</li>
<li>Check it worked: open the Calendar app, tap an upcoming exam or deadline, and look for <b>Alert</b>.</li>
</ol>
<p>Missed the switch? Settings &rarr; Apps &rarr; Calendar &rarr; Calendar Accounts &rarr; Subscribed Calendars &rarr; Daybook &rarr; turn off <b>Remove Alerts</b>.</p>
<p style="color:#666;font-size:.9rem">Keep this link private. Anyone who has it (and can reach your computer) can see your calendar. You can switch to a new link in Daybook's Settings.</p>
</body></html>"""


EXTRA_JOBS = [notify_tick, health_tick, week_tick]


# --------------------------------------------------------------------------- HTTP

class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
        ".html": "text/html", ".svg": "image/svg+xml", ".json": "application/json",
        ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
    }

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or "") and not str(args[1] if len(args) > 1 else "").startswith("2"):
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    # -- who is asking?
    @property
    def proxied(self):
        """Came through `tailscale serve` (the secure address): that's another device, not this computer."""
        return is_loopback(self.client_address[0]) and bool(
            self.headers.get("Tailscale-User-Login") or self.headers.get("X-Forwarded-For"))

    @property
    def is_local(self):
        return is_loopback(self.client_address[0]) and not self.proxied

    @property
    def change_source(self):
        v = (self.headers.get("X-Daybook-Source") or "you").lower()
        return v if v in ("you", "ask", "plan", "add", "share") else "you"

    @property
    def change_group(self):
        v = self.headers.get("X-Daybook-Group") or ""
        return v if re.fullmatch(r"[\w-]{4,40}", v) else None

    @property
    def client_ip(self):
        if self.proxied:
            return (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip() or "proxy"
        return self.client_address[0]

    def _cookie(self):
        try:
            c = SimpleCookie(self.headers.get("Cookie") or "")
            return c[SESSION_COOKIE].value if SESSION_COOKIE in c else ""
        except Exception:
            return ""

    def _gate(self, path):
        """True if the request may go ahead; otherwise a response has already been sent."""
        if self.is_local:
            # Requests from this computer must use localhost (blocks DNS-rebinding tricks by websites).
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
            if host in ("127.0.0.1", "localhost", "::1"):
                return True
            self.send_error(403)
            return False
        # From another device (your phone)
        if not get_settings().get("phone_access"):
            self._html(OFF_HTML, 403)
            return False
        if path in ("/login", "/manifest.webmanifest") or path.startswith(("/icons/", "/feed/", "/share/")):
            return True  # /feed/ and /share/ check their own secret link
        if valid_session(self._cookie()):
            return True
        if path.startswith("/api/"):
            self._json({"error": "Please sign in again."}, 401)
        else:
            self._redirect("/login")
        return False

    # -- responses
    def _json(self, obj, status=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _html(self, html, status=200, cookie=None):
        body = html.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, where, cookie=None):
        self.send_response(303)
        self.send_header("Location", where)
        self.send_header("Content-Length", "0")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("Upload too large (limit 60 MB).")
        return json.loads(self.rfile.read(n) or b"{}")

    def _local_only(self):
        if not self.is_local:
            raise PermissionError("For safety, this can only be changed on your computer.")

    # -- login (phones only)
    def _login(self):
        if self.is_local:
            return self._redirect("/")
        ip = self.client_ip
        if login_blocked(ip):
            return self._html(LOGIN_HTML.replace("{msg}", TOO_MANY), 429)
        n = min(int(self.headers.get("Content-Length") or 0), 4096)
        form = parse_qs(self.rfile.read(n).decode("utf-8", "ignore"))
        code = (form.get("passcode") or [""])[0].strip()
        if check_passcode(code):
            FAILED_LOGINS.pop(ip, None)
            token = new_session(self.headers.get("User-Agent") or "phone")
            cookie = f"{SESSION_COOKIE}={token}; Path=/; Max-Age={SESSION_DAYS * 86400}; HttpOnly; SameSite=Lax" + (
                "; Secure" if self.proxied else "")
            return self._redirect("/", cookie)
        FAILED_LOGINS.setdefault(ip, []).append(time.time())
        return self._html(LOGIN_HTML.replace("{msg}", WRONG_CODE), 401)

    # -- iPhone calendar subscription (secret link, no passcode: the Calendar app can't type one)
    def _feed(self, path):
        m = re.fullmatch(r"/feed/([A-Za-z0-9_-]{20,64})(\.ics)?", path)
        token = get_settings().get("cal_feed_token") or ""
        if not m or not token or not hmac.compare_digest(m.group(1), token):
            return self.send_error(404)
        if not m.group(2):
            host = self.headers.get("Host") or ""
            if not re.fullmatch(r"[A-Za-z0-9.\-]+(:\d{1,5})?", host):
                host = f"localhost:{PORT}"
            return self._html(FEED_PAGE.replace("{webcal}", f"webcal://{host}/feed/{token}.ics"))
        with LOCK:
            items = load("items", [])
        text, alarms = build_feed(items)
        if not self.is_local:
            feed_checked_in(alarms, self.headers.get("User-Agent"))
        body = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/calendar; charset=utf-8")
        self.send_header("Content-Disposition", 'inline; filename="daybook.ics"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # -- methods
    def do_GET(self):
        path = urlparse(self.path).path
        if not self._gate(path):
            return
        if path == "/login":
            if self.is_local or valid_session(self._cookie()):
                return self._redirect("/")
            return self._html(LOGIN_HTML.replace("{msg}", ""))
        if path == "/logout":
            end_session(self._cookie())
            return self._redirect("/login", f"{SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax")
        if path.startswith("/feed/"):
            return self._feed(path)
        if path.startswith("/share/"):
            token = self._share_token(path)
            if not token:
                return self.send_error(404)
            host = self.headers.get("Host") or ""
            if not re.fullmatch(r"[A-Za-z0-9.\-]+(:\d{1,5})?", host):
                host = f"localhost:{PORT}"
            scheme = "https" if self.proxied else "http"
            return self._html(SHARE_PAGE.replace("{url}", f"{scheme}://{host}/share/{token}"))
        if not path.startswith("/api/"):
            if path != "/" and path.endswith("/"):
                return self.send_error(404)
            return super().do_GET()
        if self.headers.get("X-Daybook") != "1":
            return self._json({"error": "forbidden"}, 403)
        try:
            if path == "/api/items":
                with LOCK:
                    return self._json(load("items", []))
            if path == "/api/settings":
                return self._json({**public_settings(), "is_local": self.is_local})
            if path == "/api/phone":
                self._local_only()
                return self._json(phone_status())
            if path == "/api/system":
                self._local_only()
                return self._json(system_status())
            if path == "/api/notify":
                self._local_only()
                return self._json(notify_status())
            if path == "/api/calfeed":
                self._local_only()
                return self._json(feed_status())
            if path == "/api/share":
                self._local_only()
                return self._json(share_status())
            if path == "/api/inbox":
                with LOCK:
                    return self._json(load("inbox", []))
            if path == "/api/ai-usage":
                return self._json(usage_status())
            if path == "/api/health":
                return self._json(health_status())
            if path == "/api/history":
                return self._json(history_groups())
            if path == "/api/week":
                start, end = week_range()
                with LOCK:
                    entry = load("weekly", {}).get(week_key(start))
                return self._json({**(entry or {}), "key": week_key(start), "range": [start.isoformat(), end.isoformat()],
                                   "exists": bool(entry)})
            if path == "/api/backup":
                with LOCK:
                    return self._json({"app": "daybook", "version": 1,
                                       "exported_at": datetime.now().isoformat(timespec="seconds"),
                                       "items": load("items", [])})
        except PermissionError as e:
            return self._json({"error": str(e)}, 403)
        return self._json({"error": "not found"}, 404)

    def _share_token(self, path):
        m = re.fullmatch(r"/share/([A-Za-z0-9_-]{20,64})", path)
        token = get_settings().get("share_token") or ""
        return token if (m and token and hmac.compare_digest(m.group(1), token)) else None

    def _text(self, text, status=200):
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _share_post(self, path):
        if not self._share_token(path):
            return self.send_error(404)
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            return self._text("That's too big to send (limit 60 MB).")
        raw = self.rfile.read(n)
        name = (parse_qs(urlparse(self.path).query).get("name") or [""])[0]
        try:
            entry = share_receive(raw, self.headers.get("Content-Type") or "", name)
            return self._text(share_reply_text(entry))
        except (AIError, ValueError) as e:
            return self._text(f"Daybook couldn't read that: {e}")
        except Exception as e:
            sys.stderr.write(f"[share] {e!r}\n")
            return self._text("Daybook hit a problem reading that. Try again, or add it in Daybook directly.")

    def do_POST(self):
        if urlparse(self.path).path.startswith("/share/"):
            if self._gate(urlparse(self.path).path):
                self._share_post(urlparse(self.path).path)
            return
        if urlparse(self.path).path == "/login":
            if self._gate("/login"):
                self._login()
            return
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method):
        path = urlparse(self.path).path
        if not self._gate(path):
            return
        # Other websites can't send this header, so they can't use your Daybook behind your back.
        if self.headers.get("X-Daybook") != "1":
            return self._json({"error": "forbidden"}, 403)
        try:
            body = self._body() if method in ("POST", "PUT") else {}
            out = self._route(method, path, body)
            if out is None:
                return self._json({"error": "not found"}, 404)
            return self._json(out)
        except PermissionError as e:
            return self._json({"error": str(e)}, 403)
        except (AIError, ValueError) as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:  # keep the server alive no matter what
            import traceback
            traceback.print_exc()
            return self._json({"error": f"Unexpected error: {e}"}, 500)

    def _route(self, method, path, body):
        # ---- items
        if path == "/api/items" and method == "POST":
            new = body.get("items") if isinstance(body, dict) and "items" in body else [body]
            with LOCK:
                items = load("items", [])
                added = [clean_item(x) for x in new]
                items += added
                save("items", items)
                record_history(self.change_source, [(None, x) for x in added], self.change_group)
            return {"added": added}
        if path == "/api/items/delete-all" and method == "POST":
            with LOCK:
                items = load("items", [])
                if items:
                    save(f"items-backup-{datetime.now():%Y%m%d-%H%M%S}", items)
                save("items", [])
                save("digests", {})
                record_history(self.change_source, [(x, None) for x in items], label="Delete all items")
            for x in items:
                trash_item_files(x["id"])
            return {"ok": True}
        m = re.fullmatch(r"/api/items/([\w-]+)/files/([0-9a-f]{12})", path)
        if m and method == "DELETE":
            iid, fid = m.groups()
            with LOCK:
                items = load("items", [])
                idx = next((i for i, x in enumerate(items) if x.get("id") == iid), None)
                if idx is None:
                    raise ValueError("That item no longer exists.")
                metas = items[idx].get("files") or []
                gone = [f for f in metas if f["id"] == fid]
                items[idx] = clean_item({"files": [f for f in metas if f["id"] != fid]}, items[idx])
                save("items", items)
            for f in gone:
                (item_files_dir(iid) / (f["id"] + f.get("ext", ""))).unlink(missing_ok=True)
            return {"item": items[idx]}
        m = re.fullmatch(r"/api/items/([\w-]+)", path)
        if m and method in ("PUT", "DELETE"):
            iid = m.group(1)
            with LOCK:
                items = load("items", [])
                idx = next((i for i, x in enumerate(items) if x.get("id") == iid), None)
                if idx is None:
                    raise ValueError("That item no longer exists.")
                if method == "PUT":
                    before = items[idx]
                    items[idx] = clean_item(body, items[idx])
                    save("items", items)
                    record_history(self.change_source, [(before, items[idx])], self.change_group)
                    return {"item": items[idx]}
                removed = items.pop(idx)
                save("items", items)
                record_history(self.change_source, [(removed, None)], self.change_group)
            trash_item_files(iid)  # kept 30 days so the delete can be undone
            return {"deleted": removed["id"]}
        if path == "/api/restore" and method == "POST":
            incoming = body.get("items")
            if not isinstance(incoming, list):
                raise ValueError("That file doesn't look like a Daybook backup.")
            with LOCK:
                items = load("items", [])
                if items:
                    save(f"items-backup-{datetime.now():%Y%m%d-%H%M%S}", items)
                existing = {x["id"]: x for x in items}
                pairs = []
                for x in incoming:
                    before = existing.get(x.get("id"))
                    it = clean_item(x, before)
                    existing[it["id"]] = it
                    pairs.append((before, it))
                save("items", list(existing.values()))
                record_history(self.change_source, pairs, label="Restore from backup")
            return {"ok": True, "count": len(incoming)}

        # ---- settings
        if path == "/api/settings" and method == "PUT":
            if "api_key" in body:
                self._local_only()
            with LOCK:
                s = get_settings()
                for k in ("model", "model_extract", "model_digest", "model_plan", "model_ask", "model_week"):
                    if k in body and body[k] not in PRICING and not (k != "model" and body[k] == ""):
                        raise ValueError("Unknown model.")
                for k in ("name", "location", "units", "model", "model_extract", "model_digest", "model_plan",
                          "model_ask", "model_week", "week_plan_on", "auto_briefing", "week_starts_monday"):
                    if k in body:
                        s[k] = body[k]
                if "week_plan_time" in body:
                    if not re.fullmatch(HHMM, str(body["week_plan_time"])):
                        raise ValueError("Pick a valid time.")
                    s["week_plan_time"] = body["week_plan_time"]
                if "api_key" in body:
                    s["api_key"] = (body["api_key"] or "").strip()
                save("settings", s)
            return {**public_settings(), "is_local": self.is_local}
        if path == "/api/test-key" and method == "POST":
            return test_key()

        # ---- phone access (computer only)
        if path == "/api/phone" and method == "POST":
            self._local_only()
            with LOCK:
                s = get_settings()
                code = str(body.get("passcode") or "").strip()
                if code:
                    if len(code) < 6:
                        raise ValueError("Use at least 6 characters for your passcode.")
                    s["passcode_salt"] = secrets.token_hex(16)
                    s["passcode_hash"] = hash_passcode(code, s["passcode_salt"])
                    save("sessions", {})  # a new passcode signs out every phone
                if "enabled" in body:
                    if body["enabled"] and not s.get("passcode_hash"):
                        raise ValueError("Choose a passcode first.")
                    s["phone_access"] = bool(body["enabled"])
                save("settings", s)
            restarting = bind_host() != SERVER.get("host")
            if restarting:
                schedule_restart()
            return {**phone_status(), "restarting": restarting}
        if path == "/api/phone/signout-all" and method == "POST":
            self._local_only()
            with LOCK:
                save("sessions", {})
            return phone_status()

        # ---- this computer
        if path == "/api/system" and method == "POST":
            self._local_only()
            if "autostart" in body:
                set_autostart(bool(body["autostart"]))
            if "backup_cloud" in body:
                with LOCK:
                    s = get_settings()
                    s["backup_cloud"] = bool(body["backup_cloud"]) and cloud_folder() is not None
                    save("settings", s)
                if s["backup_cloud"]:
                    backup_now()
            return system_status()
        if path == "/api/backup-now" and method == "POST":
            self._local_only()
            backup_now()
            return system_status()
        if path == "/api/open-folder" and method == "POST":
            self._local_only()
            which = body.get("which")
            target = {"backups": backups_dir(), "app": ROOT,
                      "cloud": (cloud_folder() / "Daybook Backups") if cloud_folder() else None}.get(which)
            if not target or not Path(target).exists():
                raise ValueError("That folder doesn't exist yet.")
            open_folder(target)
            return {"ok": True}
        if path == "/api/quit" and method == "POST":
            self._local_only()
            schedule_stop()
            return {"ok": True}
        if path == "/api/restart" and method == "POST":
            self._local_only()
            schedule_stop(respawn=True)
            return {"ok": True}

        # ---- phone notifications (computer only)
        if path == "/api/notify" and method == "POST":
            self._local_only()
            with LOCK:
                s = get_settings()
                if body.get("enabled") and not s.get("notify_topic"):
                    s["notify_topic"] = new_topic()
                if body.get("new_topic"):
                    s["notify_topic"] = new_topic()
                for k in ("notify_morning", "notify_evening"):
                    v = body.get(k.replace("notify_", ""))
                    if v is not None:
                        if not re.fullmatch(HHMM, str(v)):
                            raise ValueError("Pick a valid time.")
                        s[k] = v
                for k in ("enabled", "evening_on", "soon_on", "sessions_on", "private"):
                    if k in body:
                        s["notify_" + k] = bool(body[k])
                if "server" in body:
                    srv = str(body["server"] or "").strip().rstrip("/") or "https://ntfy.sh"
                    u = urlparse(srv)
                    if u.scheme != "https" and u.hostname not in ("127.0.0.1", "localhost"):
                        raise ValueError("The notification server must use https://")
                    s["notify_server"] = srv
                save("settings", s)
            return notify_status()
        if path == "/api/notify/test" and method == "POST":
            self._local_only()
            what = body.get("what", "test")
            with LOCK:
                items = load("items", [])
            today = date.today().isoformat()
            if what == "morning":
                title, msg, prio = morning_message(items, today)
            elif what == "evening":
                msg_t = evening_message(items, today)
                title, msg, prio = msg_t or ("🌙 Tomorrow", "Nothing important tomorrow. 🎉", 3)
            else:
                title, msg, prio = "✅ Daybook notifications work!", "You'll get your morning summary and reminders here.", 3
            ntfy_send(title, msg, prio, click=open_url())
            return {"ok": True, "title": title, "message": msg}

        # ---- iPhone Share (computer only to set up)
        if path == "/api/share" and method == "POST":
            self._local_only()
            with LOCK:
                s = get_settings()
                if "enabled" in body:
                    s["share_token"] = secrets.token_urlsafe(24) if body["enabled"] else ""
                if body.get("new_link") and s.get("share_token"):
                    s["share_token"] = secrets.token_urlsafe(24)
                save("settings", s)
            return share_status()
        if path.startswith("/api/inbox/") and method == "DELETE":
            eid = path.rsplit("/", 1)[1]
            with LOCK:
                inbox = load("inbox", [])
                save("inbox", [e for e in inbox if e.get("id") != eid])
            return {"ok": True}

        # ---- secure address (tailscale serve)
        if path == "/api/secure-address" and method == "POST":
            self._local_only()
            return set_secure_address(bool(body.get("enabled")))

        # ---- iPhone calendar feed (computer only)
        if path == "/api/calfeed" and method == "POST":
            self._local_only()
            with LOCK:
                s = get_settings()
                if "enabled" in body:
                    s["cal_feed_token"] = secrets.token_urlsafe(24) if body["enabled"] else ""
                    if not body["enabled"]:
                        s["cal_replaces_ntfy"] = False
                    save("calfeed_state", {})
                if body.get("new_link") and s.get("cal_feed_token"):
                    s["cal_feed_token"] = secrets.token_urlsafe(24)
                    save("calfeed_state", {})
                for k in ("soon_on", "sessions_on", "daybefore_on", "replaces_ntfy"):
                    if k in body:
                        s["cal_" + k] = bool(body[k])
                save("settings", s)
            return feed_status()

        # ---- other calendars
        if path == "/api/calendars" and method == "POST":
            self._local_only()
            url = check_calendar_url(body.get("url"))
            name = str(body.get("name") or "").strip()[:60] or "Outlook"
            with LOCK:
                s = get_settings()
                if any(c.get("url") == url for c in s.get("calendars") or []):
                    raise ValueError("That calendar is already connected.")
                cal = {"id": uuid.uuid4().hex[:8], "name": name, "url": url, "remind": False,
                       "last_sync": "", "last_result": "", "last_error": ""}
                s["calendars"] = (s.get("calendars") or []) + [cal]
                save("settings", s)
            try:
                result = calendar_sync(cal["id"])
            except Exception:
                with LOCK:  # didn't work: don't keep a broken link
                    s = get_settings()
                    s["calendars"] = [c for c in s.get("calendars") or [] if c.get("id") != cal["id"]]
                    save("settings", s)
                raise
            return {"result": result, "calendars": [calendar_public(c) for c in get_settings()["calendars"]]}
        m = re.fullmatch(r"/api/calendars/([0-9a-f]{8})", path)
        if m and method == "POST":
            cid = m.group(1)
            result = None
            if body.get("remove"):
                self._local_only()
                removed = 0
                with LOCK:
                    s = get_settings()
                    s["calendars"] = [c for c in s.get("calendars") or [] if c.get("id") != cid]
                    save("settings", s)
                    items = load("items", [])
                    keep = [it for it in items if not (str(it.get("ext_id", "")).startswith(f"cal:{cid}:") and not it.get("subtasks"))]
                    removed = len(items) - len(keep)
                    save("items", keep)
                result = {"removed": removed}
            else:
                if "name" in body or "remind" in body:
                    with LOCK:
                        s = get_settings()
                        for c in s.get("calendars") or []:
                            if c.get("id") == cid:
                                if "name" in body and str(body["name"]).strip():
                                    c["name"] = str(body["name"]).strip()[:60]
                                    c["last_sync"] = ""  # re-label its events on the next sync
                                if "remind" in body:
                                    c["remind"] = bool(body["remind"])
                        save("settings", s)
                if body.get("sync") or "name" in body:
                    result = calendar_sync(cid)
            return {"result": result, "calendars": [calendar_public(c) for c in get_settings().get("calendars") or []]}

        # ---- Canvas
        if path == "/api/canvas" and method == "POST":
            self._local_only()
            url = check_canvas_url(body.get("url"))
            with LOCK:
                s = get_settings()
                old = s.get("canvas_feed_url", "")
                s["canvas_feed_url"] = url
                save("settings", s)
            try:
                return canvas_sync()
            except Exception:
                with LOCK:
                    s = get_settings()
                    s["canvas_feed_url"] = old
                    save("settings", s)
                raise
        if path == "/api/canvas/sync" and method == "POST":
            return canvas_sync()
        if path == "/api/canvas/courses" and method == "POST":
            hidden = [str(c) for c in (body.get("hidden") or []) if str(c).strip()]
            with LOCK:
                s = get_settings()
                s["canvas_hidden"] = hidden
                save("settings", s)
            return canvas_sync()
        if path == "/api/canvas/disconnect" and method == "POST":
            self._local_only()
            removed = 0
            with LOCK:
                s = get_settings()
                s["canvas_feed_url"] = ""
                s["canvas_last_sync"] = ""
                s["canvas_last_result"] = ""
                s["canvas_courses"] = []
                save("settings", s)
                if body.get("remove_items"):
                    items = load("items", [])
                    keep = [it for it in items if not str(it.get("ext_id", "")).startswith("canvas:")]
                    removed = len(items) - len(keep)
                    save("items", keep)
            return {"ok": True, "removed": removed}

        # ---- AI
        if path == "/api/extract" and method == "POST":
            return extract_items(body)
        if path == "/api/plan" and method == "POST":
            return make_plan(body)
        if path == "/api/ask" and method == "POST":
            return ask_daybook(body)
        if path == "/api/week" and method == "POST":
            return make_week(force=bool(body.get("force")))
        m = re.fullmatch(r"/api/history/([\w-]{4,40})/undo", path)
        if m and method == "POST":
            return undo_group(m.group(1))
        if path == "/api/digest" and method == "POST":
            return make_digest(body)
        return None


class DaybookServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"
    exclusive = True  # on Windows, refuse to share the port with a second copy of the app

    def server_bind(self):
        if os.name == "nt" and self.exclusive and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def banner(host):
    print("=" * 60)
    print(f"  Daybook is running at http://localhost:{PORT}/")
    if host == "0.0.0.0":
        addrs = network_addresses()
        if addrs:
            print("  Phone access is ON. On your phone open:")
            for a in addrs:
                print(f"     http://{a['ip']}:{PORT}/   ({a['label'].split(' (')[0].split(' - ')[0]})")
    if BACKGROUND:
        print("  Running in the background (no window). Stop it from Settings.")
    else:
        print("  Keep this window open while you use the app.")
        print("  Close it (or press Ctrl+C) to stop.")
    if anthropic is None:
        print("  NOTE: 'anthropic' library missing - AI features off.")
    print("=" * 60, flush=True)


def _log_to_file():
    """In background mode there's no window, so messages go to data/daybook.log."""
    log = DATA / "daybook.log"
    try:
        if log.exists() and log.stat().st_size > 1_000_000:
            log.replace(DATA / "daybook.old.log")
        f = open(log, "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = f
        print(f"\n--- started {datetime.now():%Y-%m-%d %H:%M} ---")
    except OSError:
        pass


def main():
    DATA.mkdir(exist_ok=True)
    if BACKGROUND or sys.stdout is None:
        _log_to_file()
    first = True
    wait_for_port = "--wait-for-port" in sys.argv
    try:
        while True:
            host = bind_host()
            httpd = None
            for _ in range(40 if (not first or wait_for_port) else 1):
                try:
                    DaybookServer.exclusive = first
                    httpd = DaybookServer((host, PORT), Handler)
                    break
                except OSError:
                    if first and not wait_for_port:
                        break
                    time.sleep(0.5)
            if httpd is None:
                if first:
                    url = f"http://localhost:{PORT}/"
                    print(f"Daybook already seems to be running at {url}")
                    if "--no-browser" not in sys.argv:
                        webbrowser.open(url)
                    return
                print("Couldn't switch network mode - staying on this computer only.")
                host = HOST
                httpd = DaybookServer((host, PORT), Handler)
            SERVER.update(httpd=httpd, host=host, restart=False)
            banner(host)
            if first:
                if "--no-browser" not in sys.argv:
                    threading.Timer(0.8, lambda: webbrowser.open(f"http://localhost:{PORT}/")).start()
                threading.Thread(target=scheduler_loop, daemon=True).start()
            first = False
            httpd.serve_forever()
            httpd.server_close()
            if not SERVER["restart"]:
                break
            print("Switching network mode...", flush=True)
    except KeyboardInterrupt:
        print("\nStopped.")
        return
    if SERVER.get("respawn"):
        # Restart: start a fresh copy in the background (it waits for this one to let go of the port).
        exe = Path(sys.executable).with_name("pythonw.exe") if os.name == "nt" else Path(sys.executable)
        exe = exe if exe.exists() else Path(sys.executable)
        subprocess.Popen([str(exe), str(ROOT / "server.py"), "--background", "--no-browser", "--wait-for-port"],
                         cwd=str(ROOT), creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
        print("Daybook restarted in the background. You can close this window.")
    else:
        print("Daybook stopped.")


if __name__ == "__main__":
    main()
