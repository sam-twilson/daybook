// Offline, rule-based parser used when no AI key is set.
// Handles things like "Bio quiz Friday at 10am in room 204" or "Essay due 12/5 11:59pm".
import { todayYmd, addDays, ymd, parseYmd, pad, blankItem } from './core.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAY_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';

const TYPE_WORDS = [
  [/\b(exam|midterm|final exam|quiz|test)\b/i, 'test'],
  [/\b(essay|homework|hw|assignment|worksheet|lab report|paper|problem set|pset|due)\b/i, 'assignment'],
  [/\b(project|presentation)\b/i, 'project'],
  [/\b(doctor|dentist|appointment|appt|orthodontist|therapy|checkup|check-up|interview|haircut|advisor|vet)\b/i, 'appointment'],
  [/\b(class|lecture|lab|seminar|recitation|practice)\b/i, 'class'],
  [/\b(remind|reminder|remember to|don't forget|call|pay|renew)\b/i, 'reminder'],
  [/\b(party|game|concert|meeting|dinner|lunch|event|match|tournament|birthday|wedding)\b/i, 'event'],
];

function futureDate(month, day, year) {
  const today = parseYmd(todayYmd());
  let y = year ? (year < 100 ? 2000 + year : year) : today.getFullYear();
  let d = new Date(y, month, day);
  if (!year && d < today) d = new Date(y + 1, month, day);
  return ymd(d);
}

function findDate(s) {
  const today = todayYmd();
  const rules = [
    [/\b(today|tonight|this (?:morning|afternoon|evening))\b/i, () => today],
    [/\b(tomorrow|tmrw|tmr)\b/i, () => addDays(today, 1)],
    [/\bday after tomorrow\b/i, () => addDays(today, 2)],
    [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => `${m[1]}-${m[2]}-${m[3]}`],
    [/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, (m) => futureDate(+m[1] - 1, +m[2], m[3] && +m[3])],
    [new RegExp(`\\b${MON_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, 'i'),
      (m) => futureDate(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2], m[3] && +m[3])],
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}(?:,?\\s+(\\d{4}))?\\b`, 'i'),
      (m) => futureDate(MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1], m[3] && +m[3])],
    [/\bin (\d+|a|one|two|three) (day|week)s?\b/i, (m) => {
      const n = { a: 1, one: 1, two: 2, three: 3 }[m[1].toLowerCase()] ?? +m[1];
      return addDays(today, m[2].toLowerCase() === 'week' ? n * 7 : n);
    }],
    [/\bnext week\b/i, () => addDays(today, 7)],
    [new RegExp(`\\b(next|this|on|by|due)?\\s*${DAY_RE}\\b`, 'i'), (m) => {
      const target = DAYS.indexOf(m[2].slice(0, 3).toLowerCase());
      const cur = parseYmd(today).getDay();
      let diff = (target - cur + 7) % 7;
      // "next Tuesday" said on a Monday means the Tuesday of next week
      if (m[1] && m[1].toLowerCase() === 'next' && (diff === 0 || target > cur)) diff += 7;
      return addDays(today, diff);
    }],
    [/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i, (m) => {
      const t = parseYmd(today);
      let d = new Date(t.getFullYear(), t.getMonth(), +m[1]);
      if (d < t) d = new Date(t.getFullYear(), t.getMonth() + 1, +m[1]);
      return ymd(d);
    }],
  ];
  for (const [re, fn] of rules) {
    const m = s.match(re);
    if (m) return { date: fn(m), match: m[0] };
  }
  return null;
}

function to24(h, m, ap) {
  h = +h; m = +(m || 0);
  ap = (ap || '').toLowerCase().replace(/\./g, '');
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (!ap && h >= 1 && h <= 6) h += 12; // "at 3" almost always means 3 PM
  return `${pad(h)}:${pad(m)}`;
}

function findTime(s) {
  let m = s.match(/\b(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/i);
  if (m) return { start: to24(m[1], m[2], m[3] || m[6]), end: to24(m[4], m[5], m[6]), match: m[0] };
  m = s.match(/\b(?:at\s+|@\s*|by\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/i);
  if (m) return { start: to24(m[1], m[2], m[3]), match: m[0] };
  m = s.match(/\b(?:at\s+)?(noon|midday|midnight)\b/i);
  if (m) return { start: /mid(night)/i.test(m[1]) ? '23:59' : '12:00', match: m[0] };
  m = s.match(/\b(?:at\s+|@\s*)([01]?\d|2[0-3]):([0-5]\d)\b/i);
  if (m) return { start: to24(m[1], m[2], +m[1] > 12 ? '' : null), match: m[0] };
  return null;
}

function findLocation(s) {
  const m = s.match(/\b(?:at|in|@)\s+((?:room|rm\.?|building|bldg\.?|hall)\s+[\w-]+|[A-Z][\w'.&-]*(?:\s+(?:[A-Z0-9][\w'.&-]*|of|the|and))*(?:\s+[A-Z0-9][\w'.&-]*)?)/);
  if (!m) return null;
  const loc = m[1].replace(/\s+(of|the|and)$/i, '');
  if (/^(noon|midnight|today|tomorrow)$/i.test(loc)) return null;
  if (new RegExp(`^${DAY_RE}$`, 'i').test(loc) || new RegExp(`^${MON_RE}`, 'i').test(loc)) return null;
  return { location: loc, match: m[0] };
}

export function parseLine(line) {
  let rest = ` ${line.trim()} `;
  const it = blankItem({ source: 'parser' });
  const notes = [];

  for (const [re, t] of TYPE_WORDS) if (re.test(line)) { it.type = t; break; }

  const t = findTime(rest);
  if (t) { it.start_time = t.start; it.end_time = t.end || ''; it.all_day = false; rest = rest.replace(t.match, ' '); }

  const d = findDate(rest);
  if (d) { it.date = d.date; rest = rest.replace(d.match, ' '); }
  else notes.push(`No date found in "${line.trim()}" — set to today.`);

  const loc = findLocation(rest);
  if (loc) { it.location = loc.location; rest = rest.replace(loc.match, ' '); }

  let title = rest
    .replace(/\b(on|at|by|due|is|this|next|from|for)\s*$/i, ' ')
    .replace(/\s+(on|at|by)\s+(?=[,.;!]|$)/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '')
    .replace(/\s+(on|at|by|due)$/i, '');
  if (/\bdue\b/i.test(line) && !/\bdue\b/i.test(title)) title = title.trim();
  it.title = title ? title[0].toUpperCase() + title.slice(1) : line.trim();
  if (it.type === 'test') it.priority = 'high';
  return { item: it, notes };
}

export function parseText(text) {
  const lines = text.split(/\n|;/).map((l) => l.replace(/^\s*(?:[•*\-–]|\d+[.)])\s+/, '').trim()).filter((l) => l.length > 2);
  const items = [];
  const notes = [];
  for (const l of lines) {
    const r = parseLine(l);
    items.push(r.item);
    notes.push(...r.notes);
  }
  return { items, notes_for_user: notes.join('\n'), summary: `Found ${items.length} item${items.length === 1 ? '' : 's'} (basic mode).` };
}
