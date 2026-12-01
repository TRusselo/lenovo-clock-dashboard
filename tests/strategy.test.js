import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDashboard, roomsByFloor, findMediaPlayer, clockEntities } from "../kiosk-clock-strategy.js";

const P = "kiosk_satellite";
function fakeHass() {
  const devices = {
    clock: { id: "clock", name: "Bedroom Clock", manufacturer: "kiosk_satellite", area_id: "bed" },
    ma: { id: "ma", name: "Bedroom Clock", manufacturer: "Kiosk Satellite", model: "Kiosk Satellite" },
    cast: { id: "cast", name: "Bedroom clock", manufacturer: "LENOVO", model: "Lenovo Smart Clock" },
  };
  const entities = {};
  const states = {};
  const add = (entity_id, extra = {}, attrs = {}) => {
    entities[entity_id] = { entity_id, ...extra };
    states[entity_id] = { entity_id, state: "off", attributes: attrs };
  };
  for (const id of [
    `light.${P}_screen`, `switch.${P}_adaptive_brightness`, `switch.${P}_keep_screen_on`, `switch.${P}_screensaver_active`,
    `button.${P}_reload_page`, `button.${P}_stop_alarm`, `button.${P}_snooze_alarm`, `button.${P}_show_music_assistant`,
    `binary_sensor.${P}_alarm_ringing`, `sensor.${P}_next_alarm`, `sensor.${P}_alarm_snoozed_until`, `sensor.${P}_vs_next_timer`,
  ]) add(id, { device_id: "clock" });
  add("media_player.bedroom_clock_player", { device_id: "ma" });
  add("media_player.bedroom_clock_cast", { device_id: "cast" });
  add("light.bed_lamp", { area_id: "bed" });
  add("light.bed_ceiling", { area_id: "bed" });
  add("light.hidden_one", { area_id: "bed", hidden: true });
  add("light.kitchen", { area_id: "kitchen" });
  add("binary_sensor.basement_motion", { area_id: "basement" }, { device_class: "motion" });
  add("sensor.attic_temp", { area_id: "attic" }, { device_class: "temperature" });
  add("sensor.office_power", { area_id: "office" }, { device_class: "power" });
  add("weather.home");
  const areas = {
    bed: { area_id: "bed", name: "Bedroom", floor_id: "up" },
    kitchen: { area_id: "kitchen", name: "Kitchen", floor_id: "main" },
    basement: { area_id: "basement", name: "Basement", floor_id: "down" },
    attic: { area_id: "attic", name: "Attic", floor_id: null },
    office: { area_id: "office", name: "Office", floor_id: "main" },
  };
  const floors = {
    main: { floor_id: "main", name: "Main", level: 0 },
    down: { floor_id: "down", name: "Basement", level: -1 },
    up: { floor_id: "up", name: "Upstairs", level: 1 },
  };
  return { devices, entities, states, areas, floors };
}

test("finds the only Kiosk Satellite device without config", () => {
  const d = buildDashboard({ path: "clock" }, fakeHass());
  assert.deepEqual(d.views.map((v) => v.path), ["home", "rooms", "media", "screen", "forecast"]);
});

test("explains the problem when the named device is missing", () => {
  const d = buildDashboard({ device: "Nope" }, fakeHass());
  assert.equal(d.views.length, 1);
  assert.match(d.views[0].cards[0].content, /No device called "Nope"/);
});

test("asks for device when there are two clocks", () => {
  const h = fakeHass();
  h.devices.clock2 = { id: "clock2", name: "Kitchen Clock", manufacturer: "kiosk_satellite" };
  const d = buildDashboard({}, h);
  assert.match(d.views[0].cards[0].content, /Kitchen Clock/);
});

test("matches clock entities by suffix whatever the prefix", () => {
  const h = fakeHass();
  const c = clockEntities(h.devices.clock, h);
  assert.equal(c.screen, `light.${P}_screen`);
  assert.equal(c.nextTimer, `sensor.${P}_vs_next_timer`);
});

test("picks the Music Assistant player from the app, not Cast", () => {
  const h = fakeHass();
  assert.equal(findMediaPlayer({}, h.devices.clock, h), "media_player.bedroom_clock_player");
});

const homeTiles = (d) => d.views[0].cards[0].cards[1].cards[1].cards[0].cards;

test("whole-room light: several lights and no group falls back to an area control", () => {
  const d = buildDashboard({ path: "clock" }, fakeHass());
  const [light] = homeTiles(d);
  assert.equal(light.type, "area");
  assert.equal(light.area, "bed");
  assert.deepEqual(light.features[0].controls, ["light"]);
  const json = JSON.stringify(d.views[0]);
  assert.ok(!json.includes("light.hidden_one"));
  assert.ok(!json.includes(`"entity":"light.${P}_screen"`));
});

test("whole-room light: a light group in the room wins, the biggest one", () => {
  const h = fakeHass();
  h.entities["light.bed_group"] = { entity_id: "light.bed_group", area_id: "bed" };
  h.states["light.bed_group"] = { state: "off", attributes: { entity_id: ["light.bed_lamp", "light.bed_ceiling"] } };
  h.entities["light.lamp_group"] = { entity_id: "light.lamp_group", area_id: "bed" };
  h.states["light.lamp_group"] = { state: "off", attributes: { entity_id: ["light.bed_lamp"] } };
  const [light] = homeTiles(buildDashboard({}, h));
  assert.equal(light.entity, "light.bed_group");
  assert.equal(light.tap_action.action, "toggle");
});

test("whole-room light: no group, the light named after the room wins", () => {
  const h = fakeHass();
  h.entities["light.bedroom_lights"] = { entity_id: "light.bedroom_lights", area_id: "bed" };
  h.states["light.bedroom_lights"] = { state: "off", attributes: {} };
  assert.equal(homeTiles(buildDashboard({}, h))[0].entity, "light.bedroom_lights");
});

test("whole-room light: one bulb that starts with the room name is not the whole room", () => {
  const h = fakeHass();
  h.entities["light.bedroom_ceiling_2"] = { entity_id: "light.bedroom_ceiling_2", area_id: "bed" };
  h.states["light.bedroom_ceiling_2"] = { state: "off", attributes: {} };
  assert.equal(homeTiles(buildDashboard({}, h))[0].type, "area");
});

test("whole-room light: the only light in the room is used directly", () => {
  const h = fakeHass();
  delete h.entities["light.bed_ceiling"];
  assert.equal(homeTiles(buildDashboard({}, h))[0].entity, "light.bed_lamp");
});

test("fan slot is blank when the room has no fan, so the grid keeps its place", () => {
  const tiles = homeTiles(buildDashboard({}, fakeHass()));
  assert.equal(tiles.length, 4);
  assert.equal(tiles[1].type, "markdown");
  assert.equal(tiles[2].entity, "media_player.bedroom_clock_player");
});

test("fan slot shows the room's fan", () => {
  const h = fakeHass();
  h.entities["fan.bed_fan"] = { entity_id: "fan.bed_fan", area_id: "bed" };
  h.states["fan.bed_fan"] = { state: "off", attributes: {} };
  const fan = homeTiles(buildDashboard({}, h))[1];
  assert.equal(fan.entity, "fan.bed_fan");
  assert.equal(fan.tap_action.action, "toggle");
});

test("light and fan options override detection; fan: false leaves it blank", () => {
  const h = fakeHass();
  h.entities["fan.bed_fan"] = { entity_id: "fan.bed_fan", area_id: "bed" };
  h.states["fan.bed_fan"] = { state: "off", attributes: {} };
  const t = homeTiles(buildDashboard({ light: "light.kitchen", fan: false }, h));
  assert.equal(t[0].entity, "light.kitchen");
  assert.equal(t[1].type, "markdown");
  assert.equal(homeTiles(buildDashboard({ lights: ["light.bed_lamp"] }, h))[0].entity, "light.bed_lamp");
});

test("rooms sort top floor first, loose areas last, irrelevant areas dropped", () => {
  const groups = roomsByFloor({}, fakeHass());
  assert.deepEqual(groups.map((g) => g.name), ["Upstairs", "Main", "Basement", "Other"]);
  assert.deepEqual(groups[1].areas.map((a) => a.area_id), ["kitchen"]);
  assert.deepEqual(groups[3].areas.map((a) => a.area_id), ["attic"]);
});

test("floor_order overrides levels", () => {
  const groups = roomsByFloor({ floor_order: ["down", "up"] }, fakeHass());
  assert.deepEqual(groups.map((g) => g.name).slice(0, 2), ["Basement", "Upstairs"]);
});

test("navigation targets the dashboard path", () => {
  const d = buildDashboard({ path: "my-clock" }, fakeHass());
  const buttons = d.views[0].cards[0].cards[0].cards;
  assert.deepEqual(buttons.map((b) => b.tap_action.navigation_path), [undefined, "/my-clock/rooms", "/my-clock/media", "/my-clock/screen"]);
  assert.equal(buttons[0].tap_action.action, "none");
});

test("alarm buttons only show while ringing", () => {
  const d = buildDashboard({ path: "c" }, fakeHass());
  const right = d.views[0].cards[0].cards[1].cards[1].cards;
  assert.equal(right[0].visibility[0].state_not, "on");
  assert.equal(right[1].visibility[0].state, "on");
  assert.equal(right[1].cards[0].tap_action.target.entity_id, `button.${P}_stop_alarm`);
});

test("no media view without a player", () => {
  const h = fakeHass();
  delete h.devices.ma;
  const d = buildDashboard({ path: "c" }, h);
  assert.ok(!d.views.some((v) => v.path === "media"));
});

test("a device name shared with the Music Assistant player still finds the clock", () => {
  const h = fakeHass();
  // Music Assistant's device listed first, same name as the clock
  h.devices = { ma: h.devices.ma, clock: h.devices.clock, cast: h.devices.cast };
  const d = buildDashboard({ device: "bedroom clock", path: "c" }, h);
  assert.ok(JSON.stringify(d).includes(`light.${P}_screen`));
});

const leftColumn = (d) => d.views[0].cards[0].cards[1].cards[0].cards;

test("home date and alarm are centred headings", () => {
  const d = buildDashboard({ path: "c", weather: "weather.home" }, fakeHass());
  const lines = leftColumn(d)[1].content.split("\n\n");
  assert.equal(lines[0], "<center>");
  assert.match(lines[1], /^# /);
  assert.equal(lines.at(-1), "</center>");
  assert.ok(!leftColumn(d)[1].content.includes("states.weather"));
});

test("home weather is centred, has an icon and opens the forecast", () => {
  const d = buildDashboard({ path: "c", weather: "weather.home" }, fakeHass());
  const w = leftColumn(d)[2];
  assert.equal(w.type, "markdown");
  assert.match(w.content, /^<center>\n\n\{% set w = states\.weather\.home %\}/);
  assert.match(w.content, /\{% if w %\}\{% set icons = .*%\}# <big>\{\{ icons\[w\.state\]/);
  assert.ok(w.content.includes('"partlycloudy":"⛅"'));
  assert.deepEqual(w.tap_action, { action: "navigate", navigation_path: "/c/forecast" });
});

test("forecast view: Back returns Home, hidden from the nav row", () => {
  const h = fakeHass();
  h.states["weather.home"].attributes = { supported_features: 3 };
  const d = buildDashboard({ path: "c" }, h);
  const f = d.views.find((v) => v.path === "forecast");
  assert.equal(f.subview, true);
  const [back, daily, hourly] = f.cards[0].cards;
  assert.equal(back.type, "heading");
  assert.equal(back.heading, "Back");
  assert.deepEqual(back.tap_action, { action: "navigate", navigation_path: "/c/home" });
  assert.deepEqual(daily.tap_action, back.tap_action);
  assert.deepEqual(hourly.tap_action, back.tap_action);
  assert.equal(daily.type, "weather-forecast");
  assert.equal(daily.forecast_type, "daily");
  assert.equal(hourly.forecast_type, "hourly");
  assert.equal(hourly.show_current, false);
  const nav = d.views[0].cards[0].cards[0].cards;
  assert.ok(!nav.some((b) => (b.tap_action.navigation_path || "").endsWith("/forecast")));
});

test("forecast view shows only the forecasts the weather entity supports", () => {
  const h = fakeHass();
  h.states["weather.home"].attributes = { supported_features: 1 };
  const f = buildDashboard({ path: "c" }, h).views.find((v) => v.path === "forecast");
  assert.equal(f.cards[0].cards.length, 2);
  assert.equal(f.cards[0].cards[1].forecast_type, "daily");
});

test("no weather entity: no weather card and no forecast view", () => {
  const h = fakeHass();
  delete h.states["weather.home"];
  delete h.entities["weather.home"];
  const d = buildDashboard({ path: "c" }, h);
  assert.equal(leftColumn(d).length, 2);
  assert.ok(!d.views.some((v) => v.path === "forecast"));
});

test("home clock is Home Assistant's time, not the device's", () => {
  const d = buildDashboard({ path: "c" }, fakeHass());
  const clock = d.views[0].cards[0].cards[1].cards[0].cards[0];
  assert.equal(clock.type, "markdown");
  assert.ok(clock.content.includes("now()"));
  assert.ok(clock.content.includes("<center>"));
  assert.ok(clock.content.includes('font size="7"><big><big><big>'));
  assert.ok(!clock.content.includes("%S"));
  assert.ok(!JSON.stringify(d.views[0]).includes('"type":"clock"'));
});

test("error card shows the pencil's config, with no strategy line", () => {
  const h = fakeHass();
  h.devices.clock2 = { id: "clock2", name: "Kitchen Clock", manufacturer: "kiosk_satellite" };
  const content = buildDashboard({}, h).views[0].cards[0].content;
  assert.match(content, /Edit dashboard/);
  assert.match(content, /type: custom:kiosk-clock\ndevice: Bedroom Clock/);
  assert.doesNotMatch(content, /strategy:/);
});

test("a wrong device name lists the clocks that were found", () => {
  const content = buildDashboard({ device: "Nope" }, fakeHass()).views[0].cards[0].content;
  assert.match(content, /Kiosk Satellite devices: Bedroom Clock/);
});

test("no clock at all points to ESPHome", () => {
  const h = fakeHass();
  delete h.devices.clock;
  const content = buildDashboard({}, h).views[0].cards[0].content;
  assert.match(content, /No Kiosk Satellite device found/);
  assert.match(content, /ESPHome/);
});
