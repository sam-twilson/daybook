"""
Daybook's automatic checks. Run them from the Daybook folder with:

    .venv\\Scripts\\python -m unittest discover -s tests -v

They use a temporary data folder (never your real data), never call Claude (a stand-in answers),
and never send anything to your phone.
"""

import base64
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

TMP = Path(tempfile.mkdtemp(prefix="daybook-tests-"))
os.environ["DAYBOOK_DATA"] = str(TMP)
os.environ.pop("DAYBOOK_ALLOW_NOTIFY", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server as S  # noqa: E402

TODAY = date.today()
D = lambda n: (TODAY + timedelta(days=n)).isoformat()  # noqa: E731


def reset(items=None, **settings):
    for f in TMP.glob("*.json"):
        f.unlink()
    shutil.rmtree(TMP / "trash", ignore_errors=True)
    shutil.rmtree(TMP / "files", ignore_errors=True)
    S.save("items", items or [])
    S.save("settings", settings)
    S.TS_CACHE.update(at=time_now(), info={"installed": False, "dns": "", "https_ready": False, "serving": False, "url": ""})


def time_now():
    import time
    return time.time()


def item(**kw):
    base = {"title": "Thing", "type": "event", "date": D(0)}
    base.update(kw)
    return S.clean_item(base)


class FakeClaude:
    """Stands in for Claude: returns canned answers by schema, and counts calls."""

    def __init__(self):
        self.calls = []
        self.answers = {}

    def __call__(self, system, content, schema, effort="medium", max_tokens=16000, task=None):
        self.calls.append(task)
        data = self.answers.get(task)
        if callable(data):
            data = data(content)
        return data, {"model": "fake", "input_tokens": 0, "output_tokens": 0, "est_cost_usd": 0}


class Base(unittest.TestCase):
    def setUp(self):
        reset()
        self.fake = FakeClaude()
        self._orig = (S.ask_claude, S.ai_ready)
        S.ask_claude = self.fake
        S.ai_ready = lambda: True

    def tearDown(self):
        S.ask_claude, S.ai_ready = self._orig


# ----------------------------------------------------------------------------- items

class ItemTests(Base):
    def test_times_are_cleaned(self):
        it = S.clean_item({"title": "x", "date": D(1), "start_time": "9:30", "end_time": "25:99"})
        self.assertEqual(it["start_time"], "09:30")
        self.assertEqual(it["end_time"], "")
        self.assertFalse(it["all_day"])
        it = S.clean_item({"title": "x", "date": D(1), "start_time": "16:00", "end_time": "16:00"})
        self.assertEqual(it["end_time"], "")

    def test_weekly_repeat(self):
        monday = TODAY - timedelta(days=TODAY.weekday())
        it = item(date=monday.isoformat(), repeat="weekly", repeat_days=[1, 3])  # Mon, Wed
        self.assertTrue(S.occurs_on(it, monday.isoformat()))
        self.assertTrue(S.occurs_on(it, (monday + timedelta(days=2)).isoformat()))
        self.assertFalse(S.occurs_on(it, (monday + timedelta(days=1)).isoformat()))

    def test_ics_import_and_type_guessing(self):
        ics = ("BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\nSUMMARY:Final Project presentation\nDTSTART;VALUE=DATE:20270105\nEND:VEVENT\n"
               "BEGIN:VEVENT\nUID:2\nSUMMARY:Midterm exam\nDTSTART:20270106T150000Z\nDTEND:20270106T163000Z\nEND:VEVENT\nEND:VCALENDAR\n")
        a, b = S.parse_ics(ics)
        self.assertEqual(a["type"], "project")
        self.assertEqual(b["type"], "test")
        self.assertTrue(b["start_time"])


# ----------------------------------------------------------------------------- iPhone calendar + reminders

class FeedTests(Base):
    def test_feed_alarms(self):
        exam = item(title="Exam 3", type="test", date=D(2), start_time="10:00")
        hw = item(title="HW", type="assignment", date=D(2), start_time="23:59")
        final = item(title="Paper", type="project", date=D(3))
        text, alarms = S.build_feed([exam, hw, final], {"notify_evening": "19:00"}, datetime.now())
        lines = text.split("\r\n")
        self.assertTrue(all(len(l.encode()) <= 75 for l in lines))
        self.assertIn("TRIGGER:-PT60M", text)               # 1 hour before the exam
        self.assertIn(f"TRIGGER:-PT{600 + 300}M", text)     # 7 PM the evening before the 10 AM exam
        self.assertIn("TRIGGER:-PT120M", text)              # 2 hours before a timed deadline
        self.assertIn("TRIGGER:-PT300M", text)              # 7 PM the evening before an all-day deadline
        self.assertIn(f"soon:{exam['id']}:{D(2)}", alarms)

    def test_notifications_only_from_real_data(self):
        reset([item(title="Exam", type="test", date=D(0), start_time=(datetime.now() + timedelta(minutes=30)).strftime("%H:%M"))],
              notify_enabled=True, notify_topic="t", notify_soon_on=True, notify_morning="")
        self.assertFalse(S.REAL_DATA)
        self.assertEqual(S.notify_tick(), [])  # a test copy never sends by itself

    def test_avoid_doubles_with_iphone_calendar(self):
        start = (datetime.now() + timedelta(minutes=30)).strftime("%H:%M")
        if start < datetime.now().strftime("%H:%M"):
            self.skipTest("too close to midnight")
        exam = item(title="Exam", type="test", date=D(0), start_time=start)
        reset([exam], notify_enabled=True, notify_topic="t", notify_soon_on=True, notify_morning="",
              cal_feed_token="x" * 32, cal_replaces_ntfy=True)
        sent = []
        S.notify_tick(datetime.now(), send=lambda *m: sent.append(m))
        self.assertEqual(len(sent), 1)
        S.save("notify_log", {})
        _, alarms = S.build_feed([exam], S.get_settings())
        S.feed_checked_in(alarms, "iPhone")
        sent.clear()
        S.notify_tick(datetime.now(), send=lambda *m: sent.append(m))
        self.assertEqual(sent, [])  # the phone has it


# ----------------------------------------------------------------------------- other calendars

OUTLOOK = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTIMEZONE
TZID:Central Standard Time
BEGIN:STANDARD
DTSTART:16011104T020000
RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11
TZOFFSETFROM:-0500
TZOFFSETTO:-0600
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010311T020000
RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3
TZOFFSETFROM:-0600
TZOFFSETTO:-0500
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:weekly-1
SUMMARY:Club meeting
DTSTART;TZID=Central Standard Time:{d0}T160000
DTEND;TZID=Central Standard Time:{d0}T170000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=Central Standard Time:{d7}T160000
LOCATION:Teams
DESCRIPTION:Join https://teams.microsoft.com/l/meetup-join/abc123 now
END:VEVENT
BEGIN:VEVENT
UID:gone
SUMMARY:Canceled: Lunch
STATUS:CANCELLED
DTSTART;TZID=Central Standard Time:{d1}T120000
DTEND;TZID=Central Standard Time:{d1}T130000
END:VEVENT
END:VCALENDAR
"""


class CalendarTests(Base):
    @unittest.skipIf(S.icalendar is None, "calendar reader not installed")
    def test_repeats_exceptions_cancellations(self):
        d0 = TODAY + timedelta(days=1)
        raw = OUTLOOK.replace("{d0}", d0.strftime("%Y%m%d")).replace("{d7}", (d0 + timedelta(days=7)).strftime("%Y%m%d")) \
                     .replace("{d1}", (d0 + timedelta(days=1)).strftime("%Y%m%d")).encode()
        evs = S.calendar_events(raw, {"id": "abcd1234", "name": "Outlook"})
        self.assertEqual(len(evs), 3)  # 4 weekly, minus 1 skipped; the cancelled lunch is dropped
        self.assertTrue(all(e["category"] == "Outlook" for e in evs))
        self.assertTrue(evs[0]["description"].startswith("Join: https://teams.microsoft.com/"))
        self.assertEqual(len({e["ext_id"] for e in evs}), 3)

    def test_quiet_calendar_left_out_of_reminders(self):
        reset(calendars=[{"id": "abcd1234", "name": "Outlook", "url": "https://x", "remind": False}])
        it = item(title="Meeting", date=D(1), start_time="10:00")
        it["ext_id"] = "cal:abcd1234:x"
        text, alarms = S.build_feed([it], S.get_settings())
        self.assertNotIn("Meeting", text)
        self.assertNotIn("calendars", json.dumps(S.public_settings()["calendars"][0].get("url", "")))


# ----------------------------------------------------------------------------- history / undo

class HistoryTests(Base):
    def test_undo_add_update_delete(self):
        a = item(title="A")
        with S.LOCK:
            S.save("items", [a])
            S.record_history("you", [(None, a)], "g-add")
        b = dict(a, title="A2")
        with S.LOCK:
            S.save("items", [b])
            S.record_history("ask", [(a, b)], "g-upd")
        groups = S.history_groups()
        self.assertEqual([g["group"] for g in groups], ["g-upd", "g-add"])
        self.assertEqual(groups[0]["entries"][0]["fields"], ["title"])
        S.undo_group("g-upd")
        self.assertEqual(S.load("items", [])[0]["title"], "A")
        with self.assertRaises(ValueError):
            S.undo_group("g-upd")  # only once
        with S.LOCK:
            cur = S.load("items", [])[0]
            S.save("items", [])
            S.record_history("you", [(cur, None)], "g-del")
        S.undo_group("g-del")
        self.assertEqual(len(S.load("items", [])), 1)
        S.undo_group("g-add")
        self.assertEqual(S.load("items", []), [])

    def test_sync_changes_are_listed_not_undoable(self):
        a = item(title="From Canvas")
        with S.LOCK:
            S.record_history("canvas", [(None, a)], label="Canvas sync")
        self.assertFalse(S.history_groups()[0]["can_undo"])


# ----------------------------------------------------------------------------- health

class HealthTests(Base):
    def test_health_and_alert_once_a_day(self):
        reset(canvas_feed_url="https://x/feeds/calendars/a.ics", canvas_last_sync="", notify_enabled=True, notify_topic="t")
        S.record_job("canvas", False, "Canvas returned an error (404).")
        h = S.health_status()
        canvas = next(c for c in h["checks"] if c["key"] == "canvas")
        self.assertEqual(canvas["status"], "error")
        self.assertGreater(h["problems"], 0)
        sent = []
        S.health_tick(datetime.now(), send=lambda *m: sent.append(m))
        S.health_tick(datetime.now(), send=lambda *m: sent.append(m))
        self.assertEqual(len(sent), 1)
        self.assertIn("Canvas", sent[0][1])
        S.record_job("canvas", True)
        canvas = next(c for c in S.health_status()["checks"] if c["key"] == "canvas")
        self.assertNotEqual(canvas["status"], "error")


# ----------------------------------------------------------------------------- week plan, Ask, Share, usage

WEEK = {"headline": "Busy", "overview": "Exam Thursday.", "start_early": [{"item_id": "nope", "title": "x", "why": "", "next_step": ""}],
        "days": [], "watch_out": []}


class AITests(Base):
    def test_week_range(self):
        sunday = TODAY + timedelta(days=(6 - TODAY.weekday()))
        s, e = S.week_range(sunday)
        self.assertEqual(s.weekday(), 0)
        self.assertEqual((e - s).days, 6)
        wed = sunday - timedelta(days=4)
        s, e = S.week_range(wed)
        self.assertEqual((s, e.weekday()), (wed, 6))

    def test_week_tick_sunday_once(self):
        reset([item(title="Exam", type="test", date=D(3))], week_plan_on=True, week_plan_time="18:00",
              notify_enabled=True, notify_topic="t")
        self.fake.answers["week"] = WEEK
        sunday = datetime.combine(TODAY + timedelta(days=(6 - TODAY.weekday())), datetime.min.time()).replace(hour=18, minute=5)
        sent = []
        entry = S.week_tick(sunday, send=lambda *m: sent.append(m))
        self.assertEqual(entry["data"]["start_early"], [])  # made-up ids are dropped
        self.assertIsNone(S.week_tick(sunday, send=lambda *m: sent.append(m)))
        self.assertEqual(len(sent), 1)
        self.assertIsNone(S.week_tick(sunday - timedelta(days=1), send=lambda *m: sent.append(m)))  # Saturday: nothing

    def test_ask_drops_unknown_ids(self):
        real = item(title="HW")
        reset([real])
        act = {"op": "complete", "label": "", "item_id": real["id"], "session_id": "", "title": "", "type": "", "date": "",
               "start_time": "", "end_time": "", "minutes": 0, "location": "", "note": ""}
        self.fake.answers["ask"] = {"reply": "ok", "actions": [act, {**act, "item_id": "made-up"}, {**act, "op": "update", "start_time": "9:15"}]}
        out = S.ask_daybook({"question": "mark it done"})
        self.assertEqual(len(out["actions"]), 2)
        self.assertEqual(out["actions"][1]["start_time"], "09:15")

    @unittest.skipIf(S.Image is None, "photo libraries not installed")
    def test_share_photo(self):
        reset()
        img = S.Image.new("RGB", (2600, 1800), (10, 120, 200))
        buf = io.BytesIO()
        img.save(buf, "HEIF" if S.pillow_heif else "PNG")
        self.fake.answers["extract"] = {"summary": "s", "notes_for_user": "", "items": [
            {"title": "Quiz", "type": "test", "date": D(2), "start_time": "10:00"}]}
        entry = S.share_receive(buf.getvalue(), "image/heic")
        self.assertEqual(len(S.load("inbox", [])), 1)
        self.assertIn("Found 1", S.share_reply_text(entry))

    def test_usage_totals(self):
        S.record_usage("plan", "claude-sonnet-5-5", 1000, 100, 0.05)
        S.record_usage("plan", "claude-sonnet-5-5", 1000, 100, 0.05)
        u = S.usage_status()["this_month"]
        self.assertAlmostEqual(u["cost"], 0.1)
        self.assertEqual(u["tasks"][0]["calls"], 2)


# ----------------------------------------------------------------------------- the web server

class HttpTests(Base):
    @classmethod
    def setUpClass(cls):
        cls.httpd = S.DaybookServer(("127.0.0.1", 0), S.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def req(self, path, method="GET", body=None, headers=None):
        h = {"X-Daybook": "1", "Content-Type": "application/json", **(headers or {})}
        r = urllib.request.Request(f"http://localhost:{self.port}{path}", method=method, headers=h,
                                   data=json.dumps(body).encode() if body is not None else None)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, json.loads(resp.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, None

    def test_items_history_undo_over_http(self):
        code, out = self.req("/api/items", "POST", {"items": [{"title": "New", "date": D(1)}]},
                             {"X-Daybook-Source": "ask", "X-Daybook-Group": "grp-1234"})
        self.assertEqual(code, 200)
        iid = out["added"][0]["id"]
        self.assertEqual(self.req(f"/api/items/{iid}", "PUT", {"title": "Renamed"})[0], 200)
        groups = self.req("/api/history")[1]
        self.assertEqual(groups[1]["source"], "ask")
        self.assertEqual(self.req("/api/history/grp-1234/undo", "POST", {})[0], 200)
        self.assertEqual(self.req("/api/items")[1], [])

    def test_needs_header_and_blocks_other_devices(self):
        self.assertEqual(self.req("/api/items", headers={"X-Daybook": "0"})[0], 403)
        # through `tailscale serve` (another device): passcode required
        self.assertEqual(self.req("/api/items", headers={"X-Forwarded-For": "100.1.2.3"})[0], 403)  # phone access is off

    def test_health_endpoint(self):
        code, h = self.req("/api/health")
        self.assertEqual(code, 200)
        self.assertIn(h["overall"], ("ok", "warn", "error"))


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
