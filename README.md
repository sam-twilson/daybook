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
2. Go to **Billing** and add credit. $5 lasts a long time: reading one screenshot is roughly 2 to 5 cents,
   and a daily briefing is about 1 to 3 cents with the default model.
3. Go to **Settings → API keys → Create key**, then copy it (it starts with `sk-ant-`).
4. In Daybook, open **Settings → AI**, paste the key, and click **Save**. It runs a quick test automatically.

Tips:
- Want it cheaper? In Settings, switch the model to **Claude Sonnet 5.5** (about half the price) or **Claude Haiku 5.5** (the cheapest).
- In the Anthropic Console, set a **monthly spend limit** so there are never surprises.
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
- Tip: with AI turned on, open a big Canvas assignment and paste its instructions into **+ Add** to get prep steps planned out for you.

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

**Phone can't connect?**
- Make sure the phone is on the same Wi-Fi, not mobile data.
- In Windows: **Settings → Network & internet → Wi-Fi → (your network)** and set it to **Private network**.
- In **Windows Security → Firewall & network protection → Allow an app through firewall**, find **Python** and tick **Private**.
- School and public Wi-Fi usually block devices from reaching each other, so use Tailscale there.
- To stop your computer from sleeping: **Settings → System → Power → Screen and sleep**, then set sleep to **Never** when plugged in.
- Locked out after wrong passcodes? Wait 10 minutes, or close and re-run `start.bat`.

## 6. Using it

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

## 7. Make it your morning routine

- **Desktop shortcut:** right-click `start.bat` → *Show more options* → *Send to* → *Desktop (create shortcut)*.
- **Open automatically when you log in:** press **Win + R**, type `shell:startup`, press Enter,
  and put a shortcut to `start.bat` in the folder that opens.
- **Already running?** Just bookmark **http://localhost:8765**. Running `start.bat` again just opens the page.
- On your phone, tap the Daybook icon on your home screen (see section 5).

## 8. Your data

- Everything lives in the `data` folder: `items.json` (your stuff), `settings.json`, `digests.json`, and `sessions.json` (signed-in phones).
- **Settings → Download backup** saves everything into one file. Do this now and then.
- **Settings → Export .ics** lets you load your Daybook into Google Calendar, Outlook or Apple Calendar.
- "Delete all items" and "Restore" both save a safety copy in `data` first.

## Files in this folder

```
start.bat          double-click to run
server.py          the app's engine (storage + talks to Claude)
web/               the app's screens (HTML, CSS, JavaScript, icons)
requirements.txt   Python libraries it needs
.venv/             private Python setup (created automatically)
data/              YOUR data (created on first run)
```

## Troubleshooting

- **Page says it can't reach the server:** the black `start.bat` window was closed. Run `start.bat` again.
- **"API key was rejected":** paste the key again in Settings (no spaces), or create a new one.
- **"Out of credits":** add credit in the Anthropic Console under Billing.
- **Weather not showing:** set your location in Settings. Weather comes from Open-Meteo (free, no key needed).
- **Outlook `.msg` files:** these can't be read. In Outlook use *File → Save As → .eml*, or just copy and paste the text.
- **Canvas sync fails:** copy the Calendar Feed link from Canvas again (it changes if you reset it), then paste it in Settings.
- **Port already in use:** another program is using port 8765. Set `DAYBOOK_PORT=8790` before running `server.py`.
