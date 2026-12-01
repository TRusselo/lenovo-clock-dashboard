/**
 * Kiosk Clock dashboard strategy for Home Assistant.
 *
 * Builds a small dashboard for a clock running Kiosk Satellite (Lenovo Smart Clock gen 1 and similar).
 * Finds the clock's entities through its device and the rooms through Home Assistant's floors and areas.
 * Uses built-in cards only.
 *
 *   strategy:
 *     type: custom:kiosk-clock
 *     device: Bedroom Clock        # optional when you have one Kiosk Satellite device
 *
 * Tapping the weather on Home opens a forecast view with a Back button.
 *
 * Optional keys: area, light (entity id), fan (entity id, or false), media_player, weather, rooms (true/false),
 * floor_order (list of floor ids, top first), exclude_areas (list of area ids), path (dashboard url path).
 */

const KIOSK_MANUFACTURER = "kiosk_satellite"; // ESPHome device from the Kiosk Satellite app
const MA_MODEL = "Kiosk Satellite"; // Music Assistant player that the app's provider adds

const lower = (s) => (s || "").toString().trim().toLowerCase();
const deviceName = (d) => d.name_by_user || d.name || "";

export function findClockDevice(config, hass) {
  const devices = Object.values(hass.devices || {});
  if (config.device) {
    const want = lower(config.device);
    // Music Assistant names its player device after the clock too, so prefer the Kiosk Satellite one.
    const named = devices.filter((d) => d.id === config.device || lower(deviceName(d)) === want);
    const hit = named.find((d) => lower(d.manufacturer) === KIOSK_MANUFACTURER) || named[0];
    if (hit) return { device: hit };
  }
  const kiosks = devices.filter((d) => lower(d.manufacturer) === KIOSK_MANUFACTURER);
  if (config.device) return { error: `No device called "${config.device}".`, candidates: kiosks.map(deviceName) };
  if (kiosks.length === 1) return { device: kiosks[0] };
  if (kiosks.length === 0) return { error: "No Kiosk Satellite device found.", candidates: [], missing: true };
  return { error: "More than one Kiosk Satellite device. Set `device:` to one of them.", candidates: kiosks.map(deviceName) };
}

/** The clock's own entities, matched by domain and the end of the entity id. */
export function clockEntities(device, hass) {
  const ids = Object.values(hass.entities || {})
    .filter((e) => e.device_id === device.id)
    .map((e) => e.entity_id);
  const pick = (domain, suffix) => ids.find((id) => id.startsWith(domain + ".") && id.endsWith("_" + suffix));
  return {
    screen: pick("light", "screen"),
    adaptive: pick("switch", "adaptive_brightness"),
    keepOn: pick("switch", "keep_screen_on"),
    screensaver: pick("switch", "screensaver_active"),
    reload: pick("button", "reload_page"),
    stopAlarm: pick("button", "stop_alarm"),
    snoozeAlarm: pick("button", "snooze_alarm"),
    showMusic: pick("button", "show_music_assistant"),
    alarmRinging: pick("binary_sensor", "alarm_ringing"),
    nextAlarm: pick("sensor", "next_alarm"),
    snoozedUntil: pick("sensor", "alarm_snoozed_until"),
    nextTimer: pick("sensor", "vs_next_timer"),
  };
}

/** Music Assistant adds the clock as its own device, with the same name and model "Kiosk Satellite". */
export function findMediaPlayer(config, device, hass) {
  if (config.media_player) return config.media_player;
  const name = lower(deviceName(device));
  const devices = Object.values(hass.devices || {}).filter((d) => d.model === MA_MODEL && d.id !== device.id);
  const match = devices.find((d) => lower(deviceName(d)) === name) || (devices.length === 1 ? devices[0] : null);
  if (!match) return undefined;
  const e = Object.values(hass.entities || {}).find(
    (x) => x.device_id === match.id && x.entity_id.startsWith("media_player.")
  );
  return e && e.entity_id;
}

/** Area of an entity: its own, else its device's. */
export function entityArea(entry, hass) {
  if (entry.area_id) return entry.area_id;
  const d = entry.device_id && (hass.devices || {})[entry.device_id];
  return (d && d.area_id) || null;
}

function visibleEntries(hass) {
  return Object.values(hass.entities || {}).filter((e) => !e.hidden && !e.entity_category);
}

const deviceClass = (hass, id) => ((hass.states[id] || {}).attributes || {}).device_class;

const slug = (s) => lower(s).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/**
 * The one control for the whole room in a domain ("light" or "fan"):
 * a group in the room (the biggest), else the only one, else the one named after the room
 * ("bedroom", "bedroom_lights"),
 * else { area } so the card can switch every one in the room together. null when the room has none.
 */
export function roomControl(domain, config, area, clock, hass) {
  const set = config[domain];
  if (set === false) return null;
  if (typeof set === "string") return { entity: set };
  if (domain === "light" && Array.isArray(config.lights) && config.lights.length) return { entity: config.lights[0] };
  if (!area) return null;
  const ids = visibleEntries(hass)
    .filter((e) => e.entity_id.startsWith(domain + ".") && e.entity_id !== clock.screen && entityArea(e, hass) === area)
    .map((e) => e.entity_id)
    .sort();
  if (!ids.length) return null;
  const members = (id) => {
    const m = ((hass.states[id] || {}).attributes || {}).entity_id;
    return Array.isArray(m) ? m.length : 0;
  };
  const groups = ids.filter((id) => members(id) > 0).sort((a, b) => members(b) - members(a) || a.localeCompare(b));
  if (groups.length) return { entity: groups[0] };
  if (ids.length === 1) return { entity: ids[0] };
  const name = slug(((hass.areas || {})[area] || {}).name || area);
  const named = ids.filter((id) => {
    const obj = id.split(".")[1];
    // "bedroom", "bedroom_light(s)", "bedroom_fan(s)", not one bulb like "bedroom_ceiling".
    return [name, `${name}_${domain}`, `${name}_${domain}s`].includes(obj);
  });
  if (named.length) return { entity: named.sort((a, b) => a.length - b.length)[0] };
  return { area };
}

/** Floors top to bottom, each with the areas worth showing. */
export function roomsByFloor(config, hass) {
  const exclude = new Set(config.exclude_areas || []);
  const entries = visibleEntries(hass);
  const interesting = new Set();
  for (const e of entries) {
    const area = entityArea(e, hass);
    if (!area) continue;
    const id = e.entity_id;
    const dc = deviceClass(hass, id);
    if (
      id.startsWith("light.") ||
      (id.startsWith("binary_sensor.") && ["motion", "occupancy", "presence", "window"].includes(dc)) ||
      (id.startsWith("sensor.") && dc === "temperature")
    ) {
      interesting.add(area);
    }
  }
  const areas = Object.values(hass.areas || {}).filter((a) => interesting.has(a.area_id) && !exclude.has(a.area_id));
  const floors = Object.values(hass.floors || {});
  const order = config.floor_order;
  const rank = (f) => (order ? (order.indexOf(f.floor_id) === -1 ? 1e6 : order.indexOf(f.floor_id)) : -(f.level ?? -1e6));
  floors.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const byName = (a, b) => a.name.localeCompare(b.name);
  const groups = floors
    .map((f) => ({ name: f.name, areas: areas.filter((a) => a.floor_id === f.floor_id).sort(byName) }))
    .filter((g) => g.areas.length);
  const known = new Set(floors.map((f) => f.floor_id));
  const loose = areas.filter((a) => !a.floor_id || !known.has(a.floor_id)).sort(byName);
  if (loose.length) groups.push({ name: groups.length ? "Other" : "Rooms", areas: loose });
  return groups;
}

// ---------- cards ----------

const VIEWS = [
  ["home", "Home", "mdi:clock-outline"],
  ["rooms", "Rooms", "mdi:floor-plan"],
  ["media", "Media", "mdi:music"],
  ["screen", "Screen", "mdi:brightness-6"],
];

function nav(base, current, enabled) {
  // Big buttons rather than heading badges: badges are too small to read or hit on a 4" screen.
  return {
    type: "grid",
    columns: enabled.length,
    square: false,
    cards: VIEWS.filter((v) => enabled.includes(v[0])).map(([p, name, icon]) => ({
      type: "button",
      name: p === current ? `• ${name}` : name,
      icon,
      show_name: true,
      show_icon: true,
      icon_height: "22px",
      tap_action: p === current ? { action: "none" } : { action: "navigate", navigation_path: `${base}/${p}` },
    })),
  };
}

const press = (entity) => ({ action: "perform-action", perform_action: "button.press", target: { entity_id: entity } });

/** The big clock, taken from Home Assistant rather than the device's own clock. */
function clockMarkdown() {
  // The clock's webview ships an outdated timezone database, so the built-in clock card
  // (which reads the device's clock) shows the wrong local time. A markdown card renders
  // its template server-side, so now() is Home Assistant's local time, not the device's,
  // and the server re-renders it at the start of every minute.
  // The markdown card drops style attributes, so the size comes from tags it keeps:
  // <font size="7"> is the largest fixed size (48px) and each <big> adds 20% on top of it,
  // so three of them give about 83px. With a small AM/PM that is the most that fits
  // "12:59 PM" in half of the clock's 533px-wide (CSS) screen.
  return {
    type: "markdown",
    text_only: true,
    content:
      `{% set t = now() %}<center><font size="7"><big><big><big>{{ t.strftime('%-I:%M') }}</big></big></big></font>` +
      `<font size="4"> {{ t.strftime('%p') }}</font></center>`,
  };
}

// Emoji, because the markdown card fixes <ha-icon> at 24px while an emoji grows with the text.
const WEATHER_ICONS = {
  "clear-night": "🌙",
  cloudy: "☁️",
  exceptional: "⚠️",
  fog: "🌫️",
  hail: "🌨️",
  lightning: "🌩️",
  "lightning-rainy": "⛈️",
  partlycloudy: "⛅",
  pouring: "🌧️",
  rainy: "🌦️",
  snowy: "❄️",
  "snowy-rainy": "🌨️",
  sunny: "☀️",
  windy: "💨",
  "windy-variant": "💨",
};

// The markdown card sanitises each block on its own, so a lone <center> block before the
// headings and </center> after them still wrap them once the blocks are joined.
const centred = (lines) => ["<center>", ...lines, "</center>"].join("\n\n");

function infoMarkdown(c) {
  const ts = (id) => `as_datetime(states('${id}'))`;
  // Markdown headings are the only way to size text in a built-in card without card-mod.
  // Sized for a 4" screen: date and alarm under the clock, weather in its own card below.
  const lines = [`# {{ now().strftime('%a, %b %-d') }}`];
  if (c.nextTimer) {
    lines.push(
      `{% set t = ${ts(c.nextTimer)} %}{% if t and t > now() %}### ⏳ Timer ends {{ (t | as_local).strftime('%-I:%M %p') }}{% endif %}`
    );
  }
  if (c.nextAlarm || c.snoozedUntil) {
    const z = c.snoozedUntil ? ts(c.snoozedUntil) : "none";
    const a = c.nextAlarm ? ts(c.nextAlarm) : "none";
    lines.push(
      `{% set z = ${z} %}{% set a = ${a} %}` +
        `{% if z and z > now() %}### 💤 Snoozed until {{ (z | as_local).strftime('%-I:%M %p') }}` +
        `{% elif a and a > now() %}### ⏰ {{ (a | as_local).strftime('%a %-I:%M %p') }}{% endif %}`
    );
  }
  return { type: "markdown", text_only: true, content: centred(lines) };
}

/** Current weather with its icon. Tapping it opens the forecast view (markdown tap_action: HA 2026.4+). */
function weatherMarkdown(base, weather) {
  const icons = JSON.stringify(WEATHER_ICONS);
  return {
    type: "markdown",
    text_only: true,
    content: centred([
      `{% set w = states.${weather} %}{% if w %}{% set icons = ${icons} %}` +
        `# <big>{{ icons[w.state] if w.state in icons else '' }} {{ w.attributes.temperature | round(0) | int }}°</big>` +
        `<font size="4"> {{ w.state | replace('partlycloudy','partly cloudy') | replace('clear-night','clear') | replace('-',' ') }}</font>{% endif %}`,
    ]),
    tap_action: { action: "navigate", navigation_path: `${base}/forecast` },
    hold_action: { action: "more-info", entity: weather },
  };
}

// Keeps a grid cell empty so the buttons after it stay in place.
const BLANK = { type: "markdown", text_only: true, content: "&nbsp;" };

function controlCard(ctl, domain) {
  if (!ctl) return BLANK;
  if (ctl.entity) {
    return { type: "tile", entity: ctl.entity, vertical: true, tap_action: { action: "toggle" }, hold_action: { action: "more-info" } };
  }
  // No single entity covers the room: the area card's control switches all of them together.
  return {
    type: "area",
    area: ctl.area,
    display_type: "compact",
    features: [{ type: "area-controls", controls: [domain] }],
    features_position: "inline",
  };
}

function homeView(base, c, light, fan, player, weather, enabled) {
  const tiles = [controlCard(light, "light"), controlCard(fan, "fan")];
  if (player) {
    tiles.push({
      type: "tile",
      entity: player,
      vertical: true,
      icon_tap_action: { action: "perform-action", perform_action: "media_player.media_play_pause", target: { entity_id: player } },
      tap_action: { action: "perform-action", perform_action: "media_player.media_play_pause", target: { entity_id: player } },
      hold_action: { action: "more-info" },
    });
  }
  if (c.screensaver) {
    tiles.push({
      type: "tile",
      entity: c.screensaver,
      name: "Screensaver",
      icon: "mdi:sleep",
      vertical: true,
      tap_action: { action: "perform-action", perform_action: "switch.turn_on", target: { entity_id: c.screensaver } },
    });
  }
  const notRinging = c.alarmRinging ? [{ condition: "state", entity: c.alarmRinging, state_not: "on" }] : [];
  const ringing = c.alarmRinging ? [{ condition: "state", entity: c.alarmRinging, state: "on" }] : null;
  const right = [{ type: "grid", columns: 2, square: false, cards: tiles.slice(0, 4), visibility: notRinging }];
  if (ringing && c.stopAlarm) {
    right.push({
      type: "grid",
      columns: 1,
      square: false,
      visibility: ringing,
      cards: [
        { type: "tile", entity: c.stopAlarm, name: "Stop alarm", icon: "mdi:alarm-off", color: "red", vertical: true, tap_action: press(c.stopAlarm) },
        ...(c.snoozeAlarm
          ? [{ type: "tile", entity: c.snoozeAlarm, name: "Snooze", icon: "mdi:alarm-snooze", color: "amber", vertical: true, tap_action: press(c.snoozeAlarm) }]
          : []),
      ],
    });
  }
  return {
    title: "Home",
    path: "home",
    icon: "mdi:clock-outline",
    type: "panel",
    cards: [
      {
        type: "vertical-stack",
        cards: [
          nav(base, "home", enabled),
          {
            type: "horizontal-stack",
            cards: [
              {
                type: "vertical-stack",
                cards: [clockMarkdown(), infoMarkdown(c), ...(weather ? [weatherMarkdown(base, weather)] : [])],
              },
              { type: "vertical-stack", cards: right },
            ],
          },
        ],
      },
    ],
  };
}

// weather entity supported_features: 1 daily, 2 hourly, 4 twice daily.
function forecastTypes(hass, weather) {
  const f = ((hass.states[weather] || {}).attributes || {}).supported_features || 0;
  const types = [];
  if (f & 1) types.push("daily");
  else if (f & 4) types.push("twice_daily");
  if (f & 2) types.push("hourly");
  return types.length ? types : ["daily"];
}

/** Opened by tapping the weather on Home. Not in the nav row; Back, or a tap on a forecast, returns Home. */
function forecastView(base, weather, hass) {
  const home = { action: "navigate", navigation_path: `${base}/home` };
  // A heading card: a slim Back row instead of a full-height button.
  const back = { type: "heading", heading: "Back", icon: "mdi:arrow-left", heading_style: "title", tap_action: home };
  // Tapping a forecast goes back too; its default (more-info) repeats what the card already shows.
  const forecast = (type, current) => ({
    type: "weather-forecast",
    entity: weather,
    show_current: current,
    show_forecast: true,
    forecast_type: type,
    forecast_slots: 5,
    tap_action: home,
  });
  const [first, second] = forecastTypes(hass, weather);
  const cards = [back, forecast(first, true)];
  if (second) cards.push(forecast(second, false));
  return { title: "Forecast", path: "forecast", icon: "mdi:weather-partly-cloudy", type: "panel", subview: true, cards: [{ type: "vertical-stack", cards }] };
}

function roomsView(base, groups, enabled) {
  const cards = [nav(base, "rooms", enabled)];
  for (const g of groups) {
    cards.push({ type: "heading", heading: g.name, heading_style: "subtitle" });
    cards.push({
      type: "grid",
      columns: 3,
      square: false,
      cards: g.areas.map((a) => ({
        type: "area",
        area: a.area_id,
        display_type: "compact",
        alert_classes: ["motion", "occupancy", "presence", "window"],
        sensor_classes: ["temperature"],
        features: [{ type: "area-controls", controls: ["light"] }],
        features_position: "inline",
      })),
    });
  }
  return { title: "Rooms", path: "rooms", icon: "mdi:floor-plan", type: "panel", cards: [{ type: "vertical-stack", cards }] };
}

function mediaView(base, c, player, enabled) {
  const cards = [nav(base, "media", enabled), { type: "media-control", entity: player }];
  cards.push({ type: "tile", entity: player, features: [{ type: "media-player-volume-slider" }], features_position: "inline" });
  if (c.showMusic) {
    cards.push({ type: "tile", entity: c.showMusic, name: "Open Music Assistant", icon: "mdi:music-box-multiple", tap_action: press(c.showMusic) });
  }
  return { title: "Media", path: "media", icon: "mdi:music", type: "panel", cards: [{ type: "vertical-stack", cards }] };
}

function screenView(base, c, enabled) {
  const tiles = [];
  if (c.adaptive) tiles.push({ type: "tile", entity: c.adaptive, name: "Auto brightness", vertical: true, tap_action: { action: "toggle" } });
  if (c.keepOn) tiles.push({ type: "tile", entity: c.keepOn, name: "Keep screen on", vertical: true, tap_action: { action: "toggle" } });
  if (c.screensaver)
    tiles.push({
      type: "tile",
      entity: c.screensaver,
      name: "Screensaver now",
      icon: "mdi:sleep",
      vertical: true,
      tap_action: { action: "perform-action", perform_action: "switch.turn_on", target: { entity_id: c.screensaver } },
    });
  if (c.reload) tiles.push({ type: "tile", entity: c.reload, name: "Reload page", icon: "mdi:refresh", vertical: true, tap_action: press(c.reload) });
  const cards = [nav(base, "screen", enabled)];
  if (c.screen) cards.push({ type: "tile", entity: c.screen, name: "Screen brightness", features: [{ type: "light-brightness" }], features_position: "inline", tap_action: { action: "none" } });
  cards.push({ type: "grid", columns: 2, square: false, cards: tiles });
  return { title: "Screen", path: "screen", icon: "mdi:brightness-6", type: "panel", cards: [{ type: "vertical-stack", cards }] };
}

function errorDashboard(found) {
  const names = found.candidates || [];
  const list = names.length ? "\n\nKiosk Satellite devices: " + names.join(", ") : "";
  // A Kiosk Satellite clock reaches Home Assistant as an ESPHome device; without it there is nothing to pick.
  const missing = found.missing
    ? "\n\nAdd the clock to Home Assistant first: **Settings > Devices & services > ESPHome**, or **Add integration > ESPHome** with the clock's IP address and port 6053. Or set `device:` to the clock's name as Home Assistant shows it."
    : "";
  const example = names[0] || "Bedroom Clock";
  // The dashboard's pencil (Edit dashboard) shows the strategy's own config, without a `strategy:` line.
  const how = `\n\nTo set it, select the pencil (**Edit dashboard**) at the top right and add a \`device:\` line:\n\n\`\`\`yaml\ntype: custom:kiosk-clock\ndevice: ${example}\n\`\`\``;
  return {
    views: [
      {
        title: "Kiosk Clock",
        cards: [{ type: "markdown", content: `## Kiosk Clock\n\n${found.error}${list}${missing}${how}` }],
      },
    ],
  };
}

/** Pure: config + hass in, Lovelace dashboard config out. */
export function buildDashboard(config, hass) {
  config = config || {};
  const found = findClockDevice(config, hass);
  if (!found.device) return errorDashboard(found);
  const device = found.device;
  const c = clockEntities(device, hass);
  const area = config.area || device.area_id || null;
  const light = roomControl("light", config, area, c, hass);
  const fan = roomControl("fan", config, area, c, hass);
  const player = findMediaPlayer(config, device, hass);
  const weather =
    config.weather || Object.keys(hass.states || {}).filter((id) => id.startsWith("weather.")).sort()[0];
  const groups = config.rooms === false ? [] : roomsByFloor(config, hass);
  const enabled = ["home"];
  if (groups.length) enabled.push("rooms");
  if (player) enabled.push("media");
  if (c.screen || c.adaptive || c.keepOn) enabled.push("screen");
  const base = "/" + (config.path || (typeof location !== "undefined" ? location.pathname.split("/")[1] : "kiosk-clock"));
  const views = [homeView(base, c, light, fan, player, weather, enabled)];
  if (enabled.includes("rooms")) views.push(roomsView(base, groups, enabled));
  if (enabled.includes("media")) views.push(mediaView(base, c, player, enabled));
  if (enabled.includes("screen")) views.push(screenView(base, c, enabled));
  if (weather) views.push(forecastView(base, weather, hass));
  if (config.theme) views.forEach((v) => (v.theme = config.theme));
  return { views };
}

if (typeof customElements !== "undefined" && !customElements.get("ll-strategy-dashboard-kiosk-clock")) {
  class KioskClockStrategy extends HTMLElement {
    static async generate(config, hass) {
      return buildDashboard(config, hass);
    }
  }
  customElements.define("ll-strategy-dashboard-kiosk-clock", KioskClockStrategy);
}

// Offer the strategy in Home Assistant's "Add dashboard" dialog (frontends that support custom strategies there).
if (typeof window !== "undefined") {
  window.customStrategies = window.customStrategies || [];
  if (!window.customStrategies.some((s) => s.type === "kiosk-clock")) {
    window.customStrategies.push({
      type: "kiosk-clock",
      strategyType: "dashboard",
      name: "Kiosk Clock",
      description: "Small dashboard for a Lenovo Smart Clock running Kiosk Satellite",
      documentationURL: "https://github.com/TRusselo/lenovo-clock-dashboard",
    });
  }
}
