# Daybook: your personal planner

Daybook keeps track of events, appointments, classes, tests, assignments and projects.
Type things the way you'd text a friend, or paste in emails, PDFs and screenshots, and it puts them on a calendar.
It can also bring in your **Canvas** assignments automatically, and you can open it on your **phone**.
Each morning it shows a **daily digest** with your schedule, what to bring, upcoming deadlines and the weather.

It runs **on your own computer**. Your data stays in the `data` folder here.

---

## 1. Start it

Double-click **`start.bat`**.

- The first time, it sets itself up. This takes about a minute and only happens once.
- A black window opens (that's the app's engine), and your browser opens to **http://localhost:8765**.
- Keep the black window open while you use Daybook. Closing it stops the app.

> If you see "Python was not found": install Python from https://www.python.org/downloads/
> and tick **"Add python.exe to PATH"** during setup. (Python is already installed on this computer.)

## 2. First-time setup (2 minutes)

Open the **Settings** tab and:

1. **Enter your first name**, which is used for the morning greeting.
2. **Set your location** for the weather. Search for your city, or click "Use my current location".
3. **Optional but recommended: turn on AI.** See below.

## 3. Turn on AI (to read screenshots, emails and files)

Without AI, Daybook still works fully. You can add things by hand, and it understands simple typed lines like
"Bio quiz Friday 10am in Room 204". With AI (Claude) it can also:

- read **screenshots** (texts, Canvas/portal pages, flyers, group chats)
- read **emails** (paste the text, or drop a saved `.eml` file), **PDFs** (syllabi!) and **Word documents**
- pick out *every* date in a long document, set up recurring classes, and suggest prep steps and what to bring
- write a **personalized morning briefing** with tips for each item

How to get a key:

1. Go to **https://console.anthropic.com** and create an account.
2. Go to **Billing** and add credit. $5 lasts a long time: with Claude Haiku 5.5, a screenshot or a daily briefing
   costs about a tenth of a cent (Opus 5.5: roughly 2 to 5 cents for a screenshot, 1 to 3 cents for a briefing).
3. Go to **Settings → API keys → Create key**, then copy it (it starts with `sk-ant-`).
4. In Daybook, open **Settings → AI**, paste the key, and click **Save**. It runs a quick test automatically.

Tips:
- **Pick a model per task** in Settings → AI → *Model for each task*: reading (+ Add), the morning briefing, and Plan it can
  each use a different model, or "Same as main model". A good mix: Haiku 5.5 for reading and the briefing, Sonnet 5.5 or Opus 5.5
  for Plan it (the hardest job). Prices per million tokens in/out: Haiku $0.10/$0.50, Sonnet $2/$10, Opus $4/$20.
- In the Anthropic Console, set a **monthly spend limit** so there are never surprises.
- **💵 AI spending** in Settings → AI shows this month's cost so far, a projection for the month, and last month, split by task
  and model. It's Daybook's own estimate; the Console's **Usage** page is the real bill.
- Your key is stored only in `data/settings.json` on this computer. Don't share that file.

## 4. Connect Canvas (recommended)

Daybook can pull every Canvas assignment, quiz and due date in by itself, and keep them updated.

1. Log in to Canvas in a web browser on your computer.
2. Click **Calendar** in the left menu.
3. At the bottom of the right-hand column, click **Calendar Feed** and copy the link.
4. In Daybook, go to **Settings → Canvas**, paste the link, and click **Connect Canvas**.

After that:
- Daybook checks Canvas every 3 hours, and whenever you open it. Use **Sync now** in Settings to check right away.
- Quizzes and exams are marked as **tests** (high priority). Everything else due in Canvas is an **assignment**, with the course as its category.
- If a teacher moves a due date, Daybook moves it too. Your checkmarks, prep steps and bring-lists stay.
- If something is deleted in Canvas, it disappears from Daybook too (unless you've already checked it off or added prep steps).
- Class meetings show as "COURSE class", multi-day events (like breaks) are joined into one item, and course codes are shortened (e.g. "ISE 4230").
- Too much clutter? In **Settings → Canvas**, untick calendars you don't want (like a department or club calendar).
- Treat the feed link like a password: anyone who has it can see your Canvas calendar.
- Tip: click **✨ Plan** next to any Canvas assignment, test or project to get a work plan for it (see section 6).

### 📆 Other calendars (Outlook, Google, work schedules)

In **Settings → Other calendars**, paste a calendar's private ICS link and click **Connect calendar**. Daybook checks it every hour
and keeps the past 2 weeks and next 6 months in sync (repeating meetings, moved or cancelled ones included). The events count as
busy time for **Plan it** and **Ask**. Something you already added yourself at the same date and time isn't added twice.

- **Outlook (Mizzou):** outlook.office.com → ⚙️ Settings → Calendar → Shared calendars → **Publish a calendar** → Calendar,
  *Can view all details* → Publish → copy the **ICS** link.
- **Google:** calendar.google.com → ⚙️ Settings → your calendar → Integrate calendar → **Secret address in iCal format**.
- **Reminders** for these events are off by default (Outlook already reminds you). Tick *Remind me about these too* to get
  ntfy reminders and put them on your iPhone Daybook calendar.
- It's read-only: change events in Outlook/Google. Removing a calendar takes its events out of Daybook.
- Treat the link like a password. It's stored only in `data/settings.json`.

## 5. Use it on your phone

Your computer runs Daybook, and your phone opens it in its web browser. Your computer has to be **on, awake, and running `start.bat`**.

1. On your computer, go to **Settings → Phone access** and choose a passcode (at least 6 characters).
2. Click **Turn on phone access**. Windows may ask whether Python can use the network. Click **Allow** (Private networks).
3. A **QR code** appears. With your phone on the **same Wi-Fi**, point the camera at it, or type the address shown.
4. Enter your passcode. Your phone stays signed in.
5. Put it on your home screen like an app. iPhone: Safari → Share → **Add to Home Screen**. Android: Chrome → ⋮ → **Add to Home screen**.

On the phone you get the same tabs, as a bottom tab bar. The **+ Add** tab has a **📷 Take a photo** button for handouts, flyers and whiteboards.
To protect you, a phone **can't** change your API key, phone access or Canvas link. Do those on the computer.

**Away from home (school, mobile data):** install the free **Tailscale** app on your computer *and* your phone, and sign in
to the same account on both. A second "Tailscale" address and QR code will show up in Settings. It works from anywhere and is encrypted.

### 🔒 Secure address: Daybook on your phone even when the computer is off

With Tailscale installed, **Settings → Phone access** offers **Turn on secure address**. It gives Daybook a private https address on
your Tailscale (like `https://your-computer.tailXXXX.ts.net`). Because it's https, your phone keeps a saved copy of Daybook:
when your computer is off or unreachable, Daybook still opens and shows your schedule, tracker and last briefing with an
**📴 Offline** bar (view only; changes need the computer). It also stops the iPhone's SSL warnings.

- The first time, Tailscale asks you to allow **HTTPS certificates** for your account. Daybook shows the link: click **Enable** there, then press the button again.
  This puts your computer's Tailscale name in public certificate logs (only the name).
- It runs `tailscale serve`, which stays on after restarts. Turn it off in the same place.
- Nothing is opened to the internet. Only your Tailscale devices can reach it, and the passcode is still required.
- Afterwards, delete the old Home Screen icon and add Daybook again from the new https address (sign in once more).

**Phone can't connect?**
- Make sure the phone is on the same Wi-Fi, not mobile data.
- In Windows: **Settings → Network & internet → Wi-Fi → (your network)** and set it to **Private network**.
- In **Windows Security → Firewall & network protection → Allow an app through firewall**, find **Python** and tick **Private**.
- School and public Wi-Fi usually block devices from reaching each other, so use Tailscale there.
- To stop your computer from sleeping: **Settings → System → Power → Screen and sleep**, then set sleep to **Never** when plugged in.
- Locked out after wrong passcodes? Wait 10 minutes, or close and re-run `start.bat`.

## 6. ✨ Plan it: AI work plans (needs AI turned on)

Click **✨ Plan** next to a test, assignment or project in the **Tracker**, in Today's **Coming up**, or in the item's editor.

1. **Tell Daybook about it.** Paste the instructions or rubric, or describe it in your own words: what it covers,
   who's on your team, where you're weak, when you want it finished.
2. **Add files:** the assignment PDF, rubric, study guide, slides, a screenshot of the Canvas page, or a photo of a handout.
   On a computer you can also paste a screenshot with **Ctrl+V**.
3. Choose the hours you're willing to work (for example 8 AM–10 PM) and, if you like, a daily maximum.
4. Click **Make my plan**. Daybook reads everything, *plus your calendar* (classes, events, other deadlines and sessions
   you've already planned), and gives you:
   - **What it's asking** in plain words, plus a **checklist** of requirements.
   - An **hour estimate** and **work sessions with times**, placed in your free gaps, spread out before the due date.
   - What to have ready, tips, and questions worth asking your instructor.
5. Change anything (dates, times, lengths, untick sessions), then **Save plan**.

Your notes and files are saved on the item, so **Re-plan** later (after you add more context, or when things change) uses them again.
Sessions show up on **Today → Your plan for today** (with "now" and "in 45 min" labels) and in the **week view** as dashed blocks,
and they're included in your morning briefing. A plan costs well under 1¢ with Claude Haiku 5.5, and a few cents with Opus 5.5.

### 📅 Sunday week plan

Every Sunday (default 6 PM) Daybook writes a preview of the coming week: a one-line headline, how heavy each day is
(🟢 light / 🟡 moderate / 🔴 heavy), what to **start early** (with a small first step), and anything to **watch out** for, like two
deadlines on one day or a big project with no plan yet. It appears on the **Today** tab and, if notifications are on, as a
notification. Mid-week, tap **✨ Plan my week** on Today for the rest of the week, or **↻** to rewrite it after changes.
Turn it off or change the time and model in **Settings → AI**. About 1–5¢ a week.

### 💬 Ask Daybook

Tap **💬 Ask** at the top (computer or phone) and ask about your schedule in plain words: *"What's due this week?"*,
*"When's my next exam?"*, *"What should I work on tonight?"*. It can also make changes, like *"I'm sick today, push my work
sessions to tomorrow"* or *"Mark HW 5 done"*. Changes are listed with checkboxes, and **nothing changes until you press
Make changes**. It won't move Canvas due dates or repeating classes. Pick its model in Settings → AI (Haiku for questions,
Sonnet if you often ask it to rearrange your week).

### 📤 Share from iPhone

Add **Daybook** to your iPhone's Share button so screenshots, photos, PDFs and text go straight to Daybook.

1. **Settings → 📤 Share from iPhone → Set up iPhone Share** (needs Phone access and AI on).
2. With Tailscale on, scan the code with your iPhone. The page that opens has your private link and step-by-step instructions
   for a 6-step Shortcut (Shortcuts app → + → *Show in Share Sheet* → **Get Contents of URL**: POST, Request Body *File* =
   *Shortcut Input* → **Show Notification**).
3. Share something → **Daybook**. A few seconds later a notification shows what it found. Open Daybook → **+ Add** (it has a badge) to review and save.

Nothing is added without your review. iPhone photos (HEIC) are converted automatically. Share one item at a time. Your computer
must be on with Daybook running. If the link ever leaks, use **Switch to a new link** and paste the new one into the shortcut.

## 7. Phone notifications (ntfy)

In **Settings → Phone notifications**, click **Set up notifications**, then:

1. Install the free **ntfy** app on your phone ([iPhone](https://apps.apple.com/app/ntfy/id1625396347) · [Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy)).
2. In the app tap **+** and subscribe to the topic name shown in Settings (it starts with `daybook-`).
3. Click **Send a test**.

You'll get:
- A **morning summary** (default 7:00): weather, today's schedule, work sessions, what's coming up, and anything overdue.
- An **evening heads-up** (default 7:00 PM) about tomorrow's tests, deadlines and appointments, with what to bring.
- **Reminders:** 1 hour before tests, appointments and events; 2 hours before timed deadlines; and when a planned work session starts.

Each one can be turned off, and the times can be changed.

What it shares: messages go through ntfy's free public relay (ntfy.sh) to your private, randomly named channel. Anyone who knew
that name could read them, so keep it to yourself. You can switch to a new channel any time. Turn on **Private mode** to send
only counts ("2 things today, 1 deadline soon") with no titles. Your computer sends these, so it needs to be on with Daybook running (see section 8).

### iPhone calendar alerts (work even when your computer is off)

In **Settings → iPhone calendar alerts** (needs Phone access on), click **Set up iPhone calendar**, then on your iPhone:

1. Make sure Tailscale is connected, and scan the code with the camera. It opens a page in Safari.
2. Tap **Subscribe in Calendar** → **Subscribe**. If it says it can't connect using SSL, tap **Continue** (Tailscale already encrypts the connection).
3. **Turn OFF "Remove Alerts"** on the next screen, then tap **Add**. This matters: with it on, the iPhone throws the alerts away.
   (Fix it later in Settings → Apps → Calendar → Calendar Accounts → Subscribed Calendars → Daybook.)
4. Check it: open Calendar, tap an upcoming exam or deadline, and look for **Alert**.

A "Daybook" calendar appears with your classes, events, deadlines and planned work sessions (2 weeks back to 4 months ahead), with alerts
the evening before every exam (and 1 hour before it), 1 hour before appointments and events, 2 hours before timed deadlines, the evening
before deadlines with no time, and when work sessions start. The phone keeps its own copy, so **the alerts go off even when your computer is off**. Changes reach the phone the next time it
checks the link (roughly hourly) while your computer is on. It is read-only on the phone: make changes in Daybook.

Once you've confirmed alerts show up on the iPhone, tick **Avoid doubles** so ntfy stops sending the same reminders. ntfy still sends the
morning and evening summaries, plus any reminder that changed after your phone last updated. If your phone hasn't checked in for 2 days,
ntfy takes over the reminders again automatically.

The link is secret (no passcode, because the Calendar app can't type one) and only works over Tailscale or your home Wi-Fi.
**Switch to a new link** if it ever gets out.

## 8. Run it automatically, and backups

In **Settings → This computer**:

- **Start Daybook automatically when I sign in to Windows.** This adds a "Daybook" shortcut to your Windows Startup folder.
  Each time you sign in, Daybook starts quietly in the background, with no black window. Here's what that means:
  - Your phone, Canvas syncing, backups and notifications work whenever the computer is on and you're signed in.
  - It uses about 40–60 MB of memory and almost no processor time while idle.
  - With phone access on, Daybook is reachable (with your passcode) over your Wi-Fi or Tailscale whenever the computer is on.
  - Sleep or shutdown pauses everything. Reminders that are still relevant go out when the computer wakes.
  - There's no window, so use **Restart** / **Stop** on this card. Messages are written to `data\daybook.log`.
  - To undo, untick the box. It also shows in Task Manager → Startup apps as "pythonw".
- **Daily backups** happen automatically. Daybook copies your items, settings and attached files into
  `data\backups\<date>` and keeps 14 days. Use **Back up now** and **Open backups folder** when you need them.
  - Optional: **Also keep a copy of my items in OneDrive.** This protects you if your computer dies. Only your items are copied,
    never your settings, API key, Canvas link or passcode. Since it's your school OneDrive, move the copies before you graduate.
  - To restore: **Import & export → Restore from backup…**, then pick `items.json` from a dated backup folder.
- **After an update:** click **Restart Daybook** (in background mode), or close the start.bat window and run it again.

## 9. Using it

| Tab | What it's for |
|---|---|
| **Today** | Your daily digest: greeting, weather and hourly forecast, AI briefing, the day's schedule with countdowns, what to bring, prep steps, overdue items, what's coming up this week, and a peek at tomorrow. Use ‹ › to look at other days. |
| **Calendar** | Month and week views. Click a day to see details, double-click a day to add something, click any item to edit it. Weather icons appear on upcoming days. |
| **Tracker** | Everything you need to get done, grouped into Overdue / Today / This week / Later, with progress bars for prep steps. Check things off here. |
| **+ Add** | Type, paste, drop files, or press **Ctrl+V** to paste a screenshot (this works from any tab). Click **Understand**, review what it found, fix anything, then click **Add**. |
| **Settings** | Name, location, units, AI key and model, plus import/export and backups. |

**Getting stuff in fast**
- Screenshot anything with **Win + Shift + S**, then click into Daybook and press **Ctrl+V**.
- Forward-style emails: copy the whole email text and paste it into the Add box.
- School or Google calendar: export an `.ics` file and drop it into the Add tab. This works without AI.
- Big assignments and tests get **prep steps** spread out before the due date. They show up on the Today page on the day you should do them.

## 10. Make it your morning routine

- Turn on auto-start (section 8) and bookmark **http://localhost:8765** in your browser, or set it as your browser's home page.
- **Desktop shortcut:** right-click `start.bat` → *Show more options* → *Send to* → *Desktop (create shortcut)*.
  Running `start.bat` while Daybook is already running just opens the page.
- On your phone, tap the Daybook icon on your home screen (section 5), and let the 7:00 summary come to you (section 7).

## 🩺 Health check and 🕘 Recent changes

**Settings → Health** shows at a glance whether everything is working: auto-start, backups, AI, Canvas, your other
calendars, notifications, the iPhone calendar and phone access, each with what to do if it isn't. An orange dot appears on
the **Settings** tab when something needs a look. If something important stays broken (Canvas or Outlook failing to sync,
no backup for 2 days, your iPhone not updating its calendar for 3 days, your API key rejected), Daybook sends **one**
notification a day about it.

**Settings → Recent changes** lists everything that changed your items in the last 30 days, grouped by who made the change:
you, Ask, Plan it, + Add, iPhone Share, Canvas or a calendar sync. **↩ Undo** puts a change back exactly as it was. Deleted
items, including their attached files, can come back for 30 days. Ask also shows an **Undo** link right after it makes changes.
Canvas and calendar syncs are listed for reference only; change those in Canvas or the calendar itself.

## 11. Your data

- Everything lives in the `data` folder: `items.json` (your stuff), `settings.json`, `digests.json`, `sessions.json` (signed-in phones),
  `files\` (files attached to plans), `backups\` (daily backups) and `notify_log.json` (which reminders were already sent).
- **Settings → Download backup** saves everything into one file. Do this now and then.
- **Settings → Export .ics** lets you load your Daybook into Google Calendar, Outlook or Apple Calendar.
- "Delete all items" and "Restore" both save a safety copy in `data` first.

## Files in this folder

```
start.bat          double-click to run
server.py          the app's engine (storage + talks to Claude)
web/               the app's screens (HTML, CSS, JavaScript, icons)
tests/             automatic checks (see Version history)
requirements.txt   Python libraries it needs
.venv/             private Python setup (created automatically)
data/              YOUR data (created on first run; never included in version history)
.git/              version history of the app's code (see below)
```

## Version history

The app's code is tracked with **git**, so every change is a saved checkpoint that can be undone. Your `data` folder
(items, API key, Canvas link, passcode) and `.venv` are deliberately **excluded**.

- See the history: open a terminal in this folder and run `git log --oneline`.
- Undo uncommitted code changes to a file: `git restore server.py`.
- Go back to an earlier version of everything: `git log --oneline`, then `git checkout <id> -- .` (and restart Daybook).

Each time Claude changes the app, it saves a new checkpoint with a description of what changed.

**Automatic checks:** the `tests` folder holds checks for the important parts (reminders, the iPhone calendar, Outlook
syncing, undo, the health check, the week plan, Ask, Share). They use a temporary folder, a stand-in for Claude, and never
touch your data or your phone. Run them after any change:

```
.venv\Scripts\python -m unittest discover -s tests -v
```

## Troubleshooting

- **Page says it can't reach the server:** Daybook isn't running (the start.bat window was closed, it was stopped, or the computer just woke up). Run `start.bat` again.
- **No notifications:** check the computer is on and Daybook is running, the ntfy app is subscribed to the exact topic name, and phone notifications are allowed for ntfy. Use **Send a test**.
- **Plan it says no API key:** add one in Settings → AI. Your notes and files are kept on the item in the meantime.
- **"API key was rejected":** paste the key again in Settings (no spaces), or create a new one.
- **"Out of credits":** add credit in the Anthropic Console under Billing.
- **Weather not showing:** set your location in Settings. Weather comes from Open-Meteo (free, no key needed).
- **Outlook `.msg` files:** these can't be read. In Outlook use *File → Save As → .eml*, or just copy and paste the text.
- **Canvas sync fails:** copy the Calendar Feed link from Canvas again (it changes if you reset it), then paste it in Settings.
- **Port already in use:** another program is using port 8765. Set `DAYBOOK_PORT=8790` before running `server.py`.
