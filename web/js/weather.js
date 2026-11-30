// Weather from Open-Meteo (free, no API key needed).
import { state, todayYmd } from './core.js';

const CACHE_KEY = 'daybook.weather';
const MAX_AGE = 20 * 60 * 1000; // 20 minutes

const CODES = {
  0: ['Clear', '☀️', '🌙'], 1: ['Mostly clear', '🌤️', '🌙'], 2: ['Partly cloudy', '⛅', '☁️'], 3: ['Overcast', '☁️', '☁️'],
  45: ['Fog', '🌫️'], 48: ['Freezing fog', '🌫️'],
  51: ['Light drizzle', '🌦️'], 53: ['Drizzle', '🌦️'], 55: ['Heavy drizzle', '🌧️'],
  56: ['Freezing drizzle', '🌧️'], 57: ['Freezing drizzle', '🌧️'],
  61: ['Light rain', '🌦️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'],
  66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'],
  71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'], 77: ['Snow grains', '🌨️'],
  80: ['Rain showers', '🌦️'], 81: ['Rain showers', '🌧️'], 82: ['Violent showers', '⛈️'],
  85: ['Snow showers', '🌨️'], 86: ['Heavy snow showers', '❄️'],
  95: ['Thunderstorms', '⛈️'], 96: ['Storms with hail', '⛈️'], 99: ['Storms with hail', '⛈️'],
};

export function wxInfo(code, isDay = 1) {
  const c = CODES[code] || ['—', '🌡️'];
  return { label: c[0], icon: !isDay && c[2] ? c[2] : c[1] };
}

const isSnow = (c) => [71, 73, 75, 77, 85, 86].includes(c);
const isStorm = (c) => c >= 95;
const isIce = (c) => [48, 56, 57, 66, 67].includes(c);

export async function getWeather(force = false) {
  const loc = state.settings.location;
  if (!loc) return null;
  const units = state.settings.units === 'celsius' ? 'celsius' : 'fahrenheit';
  const key = `${loc.lat},${loc.lon},${units}`;
  if (!force) {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (c && c.key === key && Date.now() - c.at < MAX_AGE) return c.data;
    } catch { /* ignore */ }
  }
  const imperial = units === 'fahrenheit';
  const params = new URLSearchParams({
    latitude: loc.lat, longitude: loc.lon,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day,precipitation',
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,uv_index_max,wind_speed_10m_max',
    temperature_unit: units, wind_speed_unit: imperial ? 'mph' : 'kmh', precipitation_unit: imperial ? 'inch' : 'mm',
    timezone: 'auto', forecast_days: '14',
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!res.ok) throw new Error('Weather service unavailable');
  const data = await res.json();
  data._units = { temp: imperial ? '°F' : '°C', wind: imperial ? 'mph' : 'km/h', imperial };
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ key, at: Date.now(), data })); } catch { /* ignore */ }
  return data;
}

export function cachedWeather() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')?.data || null; } catch { return null; }
}

export async function searchCity(q) {
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: q, count: 6, language: 'en', format: 'json' })}`);
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: [r.name, r.admin1, r.country_code].filter(Boolean).join(', '),
    lat: +r.latitude.toFixed(4), lon: +r.longitude.toFixed(4),
  }));
}

export function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available in this browser.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ name: 'My location', lat: +p.coords.latitude.toFixed(4), lon: +p.coords.longitude.toFixed(4) }),
      () => reject(new Error('Location permission was denied. You can type your city instead.')),
      { timeout: 12000 },
    );
  });
}

export function dayIndex(wx, day) {
  return wx?.daily?.time?.indexOf(day) ?? -1;
}

export function dailyFor(wx, day) {
  const i = dayIndex(wx, day);
  if (i < 0) return null;
  const d = wx.daily;
  return {
    code: d.weather_code[i], hi: Math.round(d.temperature_2m_max[i]), lo: Math.round(d.temperature_2m_min[i]),
    pop: d.precipitation_probability_max[i] ?? 0, uv: d.uv_index_max[i] ?? 0, wind: Math.round(d.wind_speed_10m_max[i] ?? 0),
    sunrise: d.sunrise[i]?.slice(11, 16), sunset: d.sunset[i]?.slice(11, 16),
  };
}

// Hourly entries for a given day (optionally only from `fromHour` on).
export function hourlyFor(wx, day, fromHour = 0, count = 24) {
  if (!wx?.hourly) return [];
  const h = wx.hourly;
  const out = [];
  for (let i = 0; i < h.time.length && out.length < count; i++) {
    const t = h.time[i];
    if (t.slice(0, 10) !== day) continue;
    const hour = +t.slice(11, 13);
    if (hour < fromHour) continue;
    out.push({ hour, temp: Math.round(h.temperature_2m[i]), pop: h.precipitation_probability[i] ?? 0, code: h.weather_code[i], isDay: h.is_day[i] });
  }
  return out;
}

export function weatherTips(wx, day) {
  const d = dailyFor(wx, day);
  if (!d) return [];
  const f = wx._units.imperial;
  const cold = f ? 40 : 4, chilly = f ? 55 : 13, hot = f ? 85 : 29, windy = f ? 20 : 32;
  const tips = [];
  if (isStorm(d.code)) tips.push('⛈️ Thunderstorms expected — plan indoor routes and check for delays.');
  if (isSnow(d.code)) tips.push('🥾 Snow in the forecast — wear boots and leave extra travel time.');
  if (isIce(d.code)) tips.push('🧊 Possible ice — roads and sidewalks may be slick.');
  if (d.pop >= 50) tips.push(`☔ ${d.pop}% chance of rain — bring an umbrella or rain jacket.`);
  else if (d.pop >= 30) tips.push(`🌂 ${d.pop}% chance of rain — a compact umbrella wouldn't hurt.`);
  if (d.lo <= cold) tips.push(`🧥 Cold start (${d.lo}${wx._units.temp}) — heavy coat, gloves and a hat.`);
  else if (d.lo <= chilly) tips.push(`🧥 Cool (${d.lo}${wx._units.temp} low) — bring a jacket or layers.`);
  if (d.hi >= hot) tips.push(`🥤 Hot (${d.hi}${wx._units.temp}) — stay hydrated and dress light.`);
  if (d.uv >= 6) tips.push(`🧴 High UV (${Math.round(d.uv)}) — sunscreen and sunglasses.`);
  if (d.wind >= windy) tips.push(`💨 Windy (gusts near ${d.wind} ${wx._units.wind}).`);
  if (!tips.length) tips.push('👍 No weather surprises — a good day to be out and about.');
  return tips;
}

// Compact weather summary to send to Claude for the briefing.
export function weatherForAI(wx, day) {
  const d = dailyFor(wx, day);
  if (!d) return null;
  const hours = hourlyFor(wx, day, 6, 18).filter((_, i) => i % 3 === 0)
    .map((h) => `${h.hour}:00 ${h.temp}${wx._units.temp} ${wxInfo(h.code).label}, ${h.pop}% rain`);
  return {
    location: state.settings.location?.name, units: wx._units.temp,
    conditions: wxInfo(d.code).label, high: d.hi, low: d.lo, rain_chance: d.pop, uv_index: d.uv,
    max_wind: `${d.wind} ${wx._units.wind}`, sunrise: d.sunrise, sunset: d.sunset, through_the_day: hours,
    ...(day === todayYmd() && wx.current ? { now: `${Math.round(wx.current.temperature_2m)}${wx._units.temp}, feels like ${Math.round(wx.current.apparent_temperature)}` } : {}),
  };
}
