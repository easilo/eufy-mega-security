// Exercise the live view card's request flow without a browser.
//
// tests/test_live_card.py runs this file with Node's test runner. The card
// module is loaded from its source text, so no package.json or DOM is needed.

import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../custom_components/eufy_event_gateway/frontend/eufy-live-card.js", import.meta.url), "utf8");
const card = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const text = card.strings(undefined);

function fakeHass() {
  const entities = {};
  const states = {};
  const add = (entityId, translationKey, device, state = "unknown", extra = {}) => {
    entities[entityId] = { entity_id: entityId, platform: "eufy_event_gateway", device_id: device, translation_key: translationKey, ...extra };
    states[entityId] = { entity_id: entityId, state, attributes: { friendly_name: extra.name ?? entityId } };
  };
  add("camera.office", undefined, "s350", "idle", { name: "Office" });
  add("camera.office_event_image", "event_image", "s350", "idle", { name: "Office Event image", hidden: true });
  for (const dir of ["left", "right", "up", "down"]) add(`button.office_${dir}`, `nvr_${dir}`, "s350");
  for (const level of [1, 2, 3]) add(`button.office_zoom_${level}`, `nvr_zoom_${level}`, "s350");
  add("select.office_night", "camera_night_vision", "s350", "auto_infrared");
  add("button.office_tracking_on", "camera_ai_tracking_on", "s350");
  add("button.office_tracking_off", "camera_ai_tracking_off", "s350");
  add("button.office_preset_2", "camera_preset", "s350", "unknown", { name: "Office Preset 2" });
  add("button.office_preset_10", "camera_preset", "s350", "unknown", { name: "Office Preset 10" });
  add("button.office_home", "camera_preset_default", "s350", "unknown", { name: "Office Home" });
  add("camera.drive", undefined, "s4", "streaming", { name: "Drive" });
  add("button.drive_left", "nvr_left", "s4");
  add("button.drive_zoom_2", "nvr_zoom_2", "s4", "unavailable");
  add("select.drive_view", "nvr_camera_view", "s4", "movable");
  add("siren.drive", "camera_siren", "s4");
  add("switch.drive_ai", "camera_ai_tracking", "s4", "off");
  entities["button.other"] = { entity_id: "button.other", platform: "demo", device_id: "s350", translation_key: "nvr_left" };
  states["button.other"] = { entity_id: "button.other", state: "unknown", attributes: {} };
  add("camera.not_loaded", undefined, "x");
  delete states["camera.not_loaded"];
  return { entities, states };
}

function clock() {
  let time = 0;
  return { now: () => time, wait: async (ms) => { time += ms; } };
}

function controller(overrides = {}) {
  const calls = [];
  const events = [];
  const time = clock();
  const instance = new card.LiveController({
    callService: async (...args) => {
      calls.push(args);
      if (overrides.callService) return overrides.callService(...args);
    },
    cameraState: overrides.cameraState ?? (() => "idle"),
    startVideo: () => events.push("start"),
    stopVideo: () => events.push("stop"),
    onChange: () => {},
    text,
    wait: overrides.wait ?? time.wait,
    now: time.now,
  });
  return { instance, calls, events, time };
}

test("finds only this camera's available controls by translation key", () => {
  const hass = fakeHass();
  const office = card.findControls(hass, "camera.office");
  assert.deepEqual(office.pan, { left: "button.office_left", right: "button.office_right", up: "button.office_up", down: "button.office_down" });
  assert.deepEqual(office.zoom, { 1: "button.office_zoom_1", 2: "button.office_zoom_2", 3: "button.office_zoom_3" });
  assert.equal(office.night, "select.office_night");
  assert.equal(office.trackingOn, "button.office_tracking_on");
  assert.equal(office.view, undefined);
  assert.deepEqual(office.presets.map((preset) => preset.entityId), ["button.office_home", "button.office_preset_2", "button.office_preset_10"]);

  const drive = card.findControls(hass, "camera.drive");
  assert.deepEqual(drive.pan, { left: "button.drive_left" });
  assert.deepEqual(drive.zoom, {}, "an unavailable zoom (Fixed lens) is not offered");
  assert.equal(drive.view, "select.drive_view");
  assert.equal(drive.siren, "siren.drive");
  assert.equal(drive.tracking, "switch.drive_ai");
  assert.deepEqual(card.findControls(hass, "camera.missing"), { pan: {}, zoom: {}, presets: [] });
});

test("lists main Eufy cameras only, by name", () => {
  assert.deepEqual(card.eufyCameras(fakeHass()), ["camera.drive", "camera.office"]);
});

test("reads failure codes from the integration's error wording", () => {
  assert.equal(card.failureCode({ message: "NVR control busy" }), "busy");
  assert.equal(card.failureCode({ message: "Could not change night-vision mode: NVR control outcome_unknown" }), "outcome_unknown");
  assert.equal(card.failureCode({ message: "Request outcome is unknown. Check Eufy before trying again." }), "outcome_unknown");
  assert.equal(card.failureCode({ message: "Movement outcome is unknown. Check the camera before trying again." }), "outcome_unknown");
  assert.equal(card.failureCode({ message: "Gateway returned HTTP 500" }), null);
  assert.equal(card.failureCode(undefined), null);
});

test("an accepted movement is reported as sent, never as moved", () => {
  const moved = card.describeOutcome("move", undefined, text);
  assert.equal(moved.tone, "sent");
  assert.match(moved.text, /^Request sent\. Check the picture to confirm/);
  assert.equal(card.describeOutcome("zoom", undefined, text).tone, "sent");
  assert.equal(card.describeOutcome("move", { message: "NVR control outcome_unknown" }, text).text, text.unknown_move);
  assert.equal(card.describeOutcome("setting", { message: "NVR control outcome_unknown" }, text).text, text.unknown_setting);
  assert.equal(card.describeOutcome("move", { message: "NVR control busy" }, text).text, text.busy);
  assert.equal(card.describeOutcome("setting", undefined, text, { name: "Night vision", value: "Infrared" }).text, "Night vision: Infrared");
  assert.equal(card.describeOutcome("action", { message: "boom" }, text).text, "That did not work: boom");
});

test("one request at a time, then the gateway's action gap", async () => {
  let release;
  const waits = [];
  const { instance, calls } = controller({
    callService: () => new Promise((resolve) => { release = resolve; }),
    wait: async (ms) => { waits.push(ms); },
  });
  const first = instance.press("move", "button.office_left");
  assert.equal(instance.busy, true);
  assert.equal(await instance.press("move", "button.office_right"), false, "a second press is refused while one runs");
  assert.equal(calls.length, 1);
  release();
  assert.equal(await first, true);
  assert.deepEqual(waits, [card.ACTION_GAP_MS]);
  assert.equal(instance.busy, false);
  assert.equal(instance.status.tone, "sent");
});

test("an unknown outcome is shown once and never retried", async () => {
  const { instance, calls } = controller({ callService: () => { throw { message: "NVR control outcome_unknown" }; } });
  await instance.press("move", "button.drive_left");
  assert.equal(calls.length, 1);
  assert.equal(instance.status.tone, "unknown");
});

test("a zoom level is remembered as requested only after acceptance", async () => {
  let fail = false;
  const { instance } = controller({ callService: () => { if (fail) throw { message: "NVR control outcome_unknown" }; } });
  await instance.press("zoom", "button.office_zoom_2", { zoomLevel: 2, camera: "camera.office" });
  assert.equal(instance.requestedZoom.get("camera.office"), 2);
  fail = true;
  await instance.press("zoom", "button.office_zoom_3", { zoomLevel: 3, camera: "camera.office" });
  assert.equal(instance.requestedZoom.has("camera.office"), false, "no level is claimed after an unknown outcome");
  await instance.press("zoom", "button.office_zoom_2", { zoomLevel: 2, camera: "camera.office" });
  instance.reset();
  assert.equal(instance.requestedZoom.size, 0);
});

test("the S4 lens change closes video, waits for idle, sends once, restarts", async () => {
  let polls = 0;
  const { instance, calls, events } = controller({ cameraState: () => (polls++ < 3 ? "streaming" : "idle") });
  assert.equal(await instance.changeLens("select.drive_view", "fixed", "Fixed"), true);
  assert.deepEqual(events, ["stop", "start"]);
  assert.deepEqual(calls, [["select", "select_option", { entity_id: "select.drive_view", option: "fixed" }]]);
  assert.equal(instance.status.tone, "done");
  assert.equal(instance.busy, false);
});

test("the lens change repeats only after busy, which changes nothing", async () => {
  let attempts = 0;
  const { instance, calls } = controller({ callService: () => { if (++attempts < 3) throw { message: "NVR control busy" }; } });
  assert.equal(await instance.changeLens("select.drive_view", "fixed", "Fixed"), true);
  assert.equal(calls.length, 3);

  const unknown = controller({ callService: () => { throw { message: "NVR control outcome_unknown" }; } });
  assert.equal(await unknown.instance.changeLens("select.drive_view", "fixed", "Fixed"), false);
  assert.equal(unknown.calls.length, 1);
  assert.equal(unknown.instance.status.tone, "unknown");
  assert.deepEqual(unknown.events, ["stop", "start"]);
});

test("a camera held by another viewer gives up at the cap and restarts video", async () => {
  const { instance, calls, events, time } = controller({ cameraState: () => "streaming" });
  assert.equal(await instance.changeLens("select.drive_view", "fixed", "Fixed"), false);
  assert.equal(calls.length, 0);
  assert.equal(instance.status.text, text.lens_busy);
  assert.deepEqual(events, ["stop", "start"]);
  assert.ok(time.now() >= card.LENS_WAIT_MS);

  const held = controller({ callService: () => { throw { message: "NVR control busy" }; } });
  assert.equal(await held.instance.changeLens("select.drive_view", "fixed", "Fixed"), false);
  assert.equal(held.instance.status.text, text.lens_busy);
});

test("switching camera mid-change leaves the new camera's video alone", async () => {
  let instanceRef;
  let polls = 0;
  const { instance, events } = controller({
    cameraState: () => {
      if (polls++ === 1) instanceRef.reset();
      return "streaming";
    },
  });
  instanceRef = instance;
  assert.equal(await instance.changeLens("select.drive_view", "fixed", "Fixed"), false);
  assert.deepEqual(events, ["stop"]);
});

test("keeps the picture's shape while video is closed", () => {
  assert.equal(card.cssRatio(undefined), "16 / 9");
  assert.equal(card.cssRatio("4:3"), "4 / 3");
  assert.equal(card.cssRatio("16x9"), "16 / 9");
  assert.equal(card.cssRatio("56.25%"), "100 / 56.25");
  assert.equal(card.cssRatio("1.78"), "1.78");
  assert.equal(card.cssRatio("tall"), "16 / 9");
  assert.equal(card.cssRatio("0:9"), "16 / 9");
});

test("a finished status clears on time even while other entities keep re-rendering", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const element = Object.create(card.EufyLiveCard.prototype);
  const status = { tone: "done", text: "Showing both lenses. Starting live video…" };
  element._controller = { status, busy: false };
  element._statusTimer = null;
  let renders = 0;
  element._render = () => { renders++; };
  for (let second = 0; second < 5; second++) {
    element._scheduleStatusClear();
    context.mock.timers.tick(1000);
  }
  assert.equal(element._controller.status, status, "still shown before 6 s");
  context.mock.timers.tick(1000);
  assert.equal(element._controller.status, null, "cleared 6 s after it appeared");
  assert.equal(renders, 1);
});

test("Both is one 8:9 picture, cover-fitted; other views keep the configured shape", () => {
  assert.deepEqual(card.pictureLayout("both", "4:3"), { stacked: true, aspectRatio: "8:9", fitMode: "cover" });
  assert.deepEqual(card.pictureLayout("movable", "4:3"), { stacked: false, aspectRatio: "4:3", fitMode: "contain" });
  assert.deepEqual(card.pictureLayout("fixed", undefined), { stacked: false, aspectRatio: "16:9", fitMode: "contain" });
  assert.deepEqual(card.pictureLayout(undefined, ""), { stacked: false, aspectRatio: "16:9", fitMode: "contain" });
  assert.equal(card.cssRatio(card.pictureLayout("both").aspectRatio), "8 / 9");
});

test("changing to Both says so and restarts video on the Both view", async () => {
  const starts = [];
  const time = clock();
  const instance = new card.LiveController({
    callService: async () => {},
    cameraState: () => "idle",
    startVideo: (view) => starts.push(view),
    stopVideo: () => {},
    onChange: () => {},
    text,
    wait: time.wait,
    now: time.now,
  });
  assert.equal(await instance.changeLens("select.drive_view", "both", "Both"), true);
  assert.equal(instance.status.text, text.both_done);
  assert.deepEqual(starts, ["both"]);
  assert.equal(await instance.changeLens("select.drive_view", "movable", "Movable"), true);
  assert.equal(instance.status.text, card.format(text.lens_done, { lens: "Movable" }));
  assert.deepEqual(starts, ["both", "movable"]);
});

test("the S350 and S4 offer their two lenses, 1x and 3x", () => {
  const zoom = { 1: "button.z1", 2: "button.z2", 3: "button.z3" };
  for (const model of ["T8416", "T8E00"]) {
    assert.deepEqual(card.lensChips(model, zoom), [
      { label: "1x", level: 1, entityId: "button.z1" },
      { label: "3x", level: 2, entityId: "button.z2" },
    ]);
  }
  assert.deepEqual(card.lensChips("T8E00", { 1: "button.z1" }), [{ label: "1x", level: 1, entityId: "button.z1" }], "a withdrawn step is not offered");
  assert.deepEqual(card.lensChips("T9999", zoom).map((chip) => chip.label), ["1x", "2x", "3x"]);
  assert.deepEqual(card.lensChips(undefined, {}), []);
});

// Removing the card must retire a lens change before its next service call.
test("disconnect cancels a waiting lens change and removes owned video", async () => {
  const element = new card.EufyLiveCard();
  let resume;
  let selected = 0;
  let starts = 0;
  let cleared = 0;
  let state = "streaming";
  element._videoHost = { replaceChildren: () => { cleared += 1; } };
  element._videoEl = {};
  element._controller.cameraState = () => state;
  element._controller.wait = () => new Promise(resolve => { resume = resolve; });
  element._controller.callService = async () => { selected += 1; };
  element._controller.startVideo = () => { starts += 1; };
  const pending = element._controller.changeLens("select.synthetic_view", "fixed", "Fixed");
  element.disconnectedCallback();
  state = "idle";
  resume();
  assert.equal(await pending, false);
  assert.equal(selected, 0);
  assert.equal(starts, 0);
  assert.equal(element._videoEl, null);
  assert.ok(cleared >= 1);
});

// Model just the shadow tree and document events used by the card. The player's
// identity and every write to its host are observable, even across fast toggles.
function fakeClassList() {
  const names = new Set();
  return {
    toggle: (name, on) => on ? names.add(name) : names.delete(name),
    contains: (name) => names.has(name),
  };
}

function fakeDocument() {
  const doc = new EventTarget();
  doc.fullscreenElement = null;
  doc.defaultView = new EventTarget();
  doc.documentElement = { clientWidth: 390, clientHeight: 800 };
  let owner;
  doc.setOwner = (el) => {
    if (owner) owner.shadowRoot.fullscreenElement = null;
    owner = el;
    if (el) el.shadowRoot.fullscreenElement = el._card;
    doc.fullscreenElement = el ?? null; // The document sees the shadow host.
    doc.dispatchEvent(new Event("fullscreenchange"));
  };
  doc.exitFullscreen = async () => doc.setOwner(null);
  return doc;
}

async function mountCard(t, { doc = fakeDocument(), hass = fakeHass(), config = {} } = {}) {
  const el = new card.EufyLiveCard();
  const calls = [];
  const writes = [];
  hass.callService = async (domain, service, data) => { calls.push(data.entity_id); };
  el._controller.wait = async () => {};
  el.ownerDocument = doc;
  el.isConnected = true;
  const attrs = new Map();
  const container = {
    classList: fakeClassList(),
    style: { background: "" },
    offsetHeight: 219,
    contains: (node) => node === container,
    hasAttribute: (name) => attrs.has(name),
    setAttribute: (name, value) => attrs.set(name, value),
    removeAttribute: (name) => attrs.delete(name),
    requestFullscreen: async () => doc.setOwner(el),
  };
  const videoNode = {
    style: { transform: "", setProperty() {} },
    offsetWidth: 400,
    offsetHeight: 225,
    getBoundingClientRect() {
      const { scale, x, y } = el._zoom;
      const width = this.offsetWidth * scale;
      const height = this.offsetHeight * scale;
      const cx = this.offsetWidth / 2 + x;
      const cy = this.offsetHeight / 2 + y;
      return { left: cx - width / 2, top: cy - height / 2, width, height, right: cx + width / 2, bottom: cy + height / 2 };
    },
    replaceChildren: (...items) => writes.push(items),
  };
  const nodes = {
    ".frame": { style: {} },
    "ha-card": container,
    ".stage": Object.assign(new EventTarget(), { classList: fakeClassList(), style: { transform: "" } }),
    ".video": videoNode,
    ".overlay": new EventTarget(),
    ".zoom-pill": { classList: fakeClassList(), textContent: "" },
  };
  el.attachShadow = () => {
    el.shadowRoot = {
      fullscreenElement: null,
      querySelector: (selector) => nodes[selector],
      elementFromPoint: () => container,
    };
    return el.shadowRoot;
  };
  function disconnect() {
    el.isConnected = false;
    el.disconnectedCallback();
  }
  t.after(() => { if (el.isConnected) disconnect(); });
  el.setConfig({ entity: "camera.office", ...config });
  el.hass = hass;
  el.connectedCallback();
  await Promise.resolve();
  const player = el._videoEl;
  assert.ok(player);
  function checkPlayer() {
    assert.equal(el._videoEl, player);
    assert.deepEqual(writes, [[player]]);
  }
  function click(action, entity) {
    const button = [...el._overlay.innerHTML.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag)
      .find(tag => tag.includes(`data-action="${action}"`) && (!entity || tag.includes(`data-entity="${entity}"`)));
    assert.ok(button, `missing ${entity ?? action}`);
    assert.doesNotMatch(button, /\bdisabled\b/);
    return el._onClick({ target: { closest: () => ({ dataset: { action, entity } }) } });
  }
  return { el, doc, attrs, container, calls, checkPlayer, click, disconnect };
}

test("fullscreen", async (t) => {
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  globalThis.window = { loadCardHelpers: async () => ({ createCardElement: (config) => ({ config }) }) };

  await t.test("button toggles native mode and external exit restores the same player", async (t) => {
    const { el, doc, container, checkPlayer, click } = await mountCard(t);
    for (const external of [false, true]) {
      assert.match(el._overlay.innerHTML, /data-action="fullscreen" title="Enter fullscreen" aria-label="Fullscreen" aria-pressed="false"/);
      await click("fullscreen");
      assert.equal(el._fullscreen, "native");
      assert.equal(el._frame.style.minHeight, "219px");
      assert.ok(container.classList.contains("fullscreen"));
      assert.match(el._overlay.innerHTML, /data-action="fullscreen" title="Exit fullscreen" aria-label="Fullscreen" aria-pressed="true"/);
      assert.equal(getEventListeners(doc, "keydown").length, 1);
      if (external) doc.setOwner(null);
      else await click("fullscreen");
      assert.equal(el._fullscreen, null);
      assert.match(el._overlay.innerHTML, /data-action="fullscreen"[^>]*aria-pressed="false"/);
      assert.equal(el._frame.style.minHeight, "");
      assert.equal(container.classList.contains("fullscreen"), false);
      assert.equal(getEventListeners(doc, "fullscreenchange").length, 0);
      assert.equal(getEventListeners(doc, "keydown").length, 0);
      checkPlayer();
    }
  });

  await t.test("unavailable, disabled and denied requests support in-place fallback and Escape", async (t) => {
    const { el, doc, container, attrs, click, checkPlayer } = await mountCard(t);
    container.requestFullscreen = undefined;
    await click("fullscreen");
    assert.equal(el._fullscreen, "fallback");
    assert.equal(el._frame.style.minHeight, "219px");
    assert.equal(getEventListeners(doc.defaultView, "resize").length, 1);
    doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    assert.equal(el._fullscreen, null);
    assert.equal(el._frame.style.minHeight, "");
    assert.equal(getEventListeners(doc.defaultView, "resize").length, 0);
    assert.equal(getEventListeners(doc, "keydown").length, 0);

    let requests = 0;
    container.requestFullscreen = async () => { requests++; throw new Error("denied"); };
    container.showPopover = () => assert.equal(attrs.get("popover"), "manual");
    for (const enabled of [false, true]) {
      doc.fullscreenEnabled = enabled;
      await click("fullscreen");
      assert.equal(el._fullscreen, "fallback");
      assert.equal(attrs.get("popover"), "manual");
      assert.equal(getEventListeners(doc.defaultView, "resize").length, 0);
      await click("fullscreen");
      assert.equal(attrs.has("popover"), false);
      assert.equal(container.classList.contains("fullscreen"), false);
      checkPlayer();
    }
    assert.equal(requests, 1);
  });

  await t.test("a clipped fixed overlay rolls back before paint and preserves the player", async (t) => {
    const { el, container, doc, click, checkPlayer, attrs } = await mountCard(t);
    container.requestFullscreen = undefined;
    container.showPopover = () => { throw new Error("popover denied"); };
    // The card covers the top of the screen but its bottom controls are clipped.
    el.shadowRoot.elementFromPoint = (x, y) => y > 400 ? null : container;
    const entering = click("fullscreen");
    assert.equal(el._fullscreen, null);
    assert.equal(el._frame.style.minHeight, "");
    assert.equal(container.classList.contains("fullscreen"), false);
    assert.equal(attrs.has("popover"), false);
    assert.equal(getEventListeners(doc, "keydown").length, 0);
    assert.match(el._overlay.innerHTML, /Fullscreen is unavailable/);
    await entering;
    await click("dismiss");
    await click("toggle-controls");
    await click("toggle-controls");
    assert.match(el._overlay.innerHTML, /data-action="fullscreen"[^>]*aria-pressed="false"/);
    checkPlayer();
  });

  await t.test("ancestor style changes and rotation recover before a clipped frame", async (t) => {
    const { el, container, doc, click, checkPlayer } = await mountCard(t);
    container.requestFullscreen = undefined;
    const dashboard = { getRootNode: () => doc };
    el.getRootNode = () => ({ host: dashboard });
    let notify;
    const watched = new Set();
    doc.defaultView.MutationObserver = class {
      constructor(callback) { notify = callback; }
      observe(node) { watched.add(node); }
      disconnect() { watched.clear(); }
    };
    for (const change of ["style", "resize"]) {
      el.shadowRoot.elementFromPoint = () => container;
      await click("fullscreen");
      assert.ok(watched.has(dashboard));
      el.shadowRoot.elementFromPoint = () => null;
      if (change === "style") notify();
      else doc.defaultView.dispatchEvent(new Event("resize"));
      assert.equal(el._fullscreen, null);
      assert.equal(watched.size, 0);
      assert.equal(getEventListeners(doc.defaultView, "resize").length, 0);
      checkPlayer();
    }
  });

  await t.test("later clipping restores the dashboard and stale observers cannot close a new session", async (t) => {
    const { el, container, doc, click, checkPlayer, disconnect } = await mountCard(t);
    container.requestFullscreen = undefined;
    const observers = [];
    doc.defaultView.IntersectionObserver = class {
      constructor(callback) {
        this.report = intersectionRatio => callback([{ intersectionRatio }], this);
        observers.push(this);
      }
      observe(target) { this.target = target; }
      disconnect() { this.target = null; }
    };
    await click("fullscreen");
    const first = observers[0];
    assert.equal(first.target, container);
    first.report(1);
    assert.equal(el._fullscreen, "fallback");
    first.report(0.4);
    assert.equal(first.target, null);
    assert.equal(el._fullscreen, null);
    assert.equal(el._frame.style.minHeight, "");
    container.offsetHeight = 300;
    await click("fullscreen");
    first.report(0);
    assert.equal(el._fullscreen, "fallback");
    assert.equal(el._frame.style.minHeight, "300px");
    checkPlayer();
    disconnect();
    assert.equal(observers[1].target, null);
    assert.equal(el._frame.style.minHeight, "");
  });

  await t.test("Escape retires pending entry even if the browser later denies or grants it", async (t) => {
    const { el, doc, container, click, checkPlayer } = await mountCard(t);
    for (const result of ["denied", "granted", "exited"]) {
      const pending = Promise.withResolvers();
      container.requestFullscreen = () => pending.promise;
      const entering = click("fullscreen");
      doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
      assert.equal(el._frame.style.minHeight, "");
      assert.equal(getEventListeners(doc, "keydown").length, 0);
      if (result === "granted") doc.setOwner(el);
      if (result === "denied") pending.reject(new TypeError("denied"));
      else pending.resolve();
      await entering;
      assert.equal(doc.fullscreenElement, null);
      assert.equal(el._fullscreen, null);
      assert.equal(container.classList.contains("fullscreen"), false);
      checkPlayer();
    }
  });

  await t.test("browser cancellation without a key event stays inline", async (t) => {
    const { el, doc, container, click, checkPlayer } = await mountCard(t);
    for (const abort of [false, true]) {
      container.requestFullscreen = async () => {
        if (abort) throw new DOMException("cancelled", "AbortError");
      };
      await click("fullscreen");
      assert.equal(el._fullscreen, null);
      assert.equal(el._frame.style.minHeight, "");
      assert.equal(getEventListeners(doc, "keydown").length, 0);
      checkPlayer();
    }
  });

  await t.test("only the latest fallback owns Escape and an older request cannot reclaim it", async (t) => {
    const a = await mountCard(t);
    const b = await mountCard(t, { doc: a.doc, config: { entity: "camera.drive" } });
    const pending = Promise.withResolvers();
    a.container.requestFullscreen = () => pending.promise;
    b.container.requestFullscreen = undefined;
    b.container.showPopover = () => {};
    const entering = a.click("fullscreen");
    await b.click("fullscreen");
    pending.reject(new TypeError("denied"));
    await entering;
    assert.equal(a.el._fullscreen, null);
    assert.equal(b.el._fullscreen, "fallback");
    assert.equal(b.attrs.get("popover"), "manual");

    a.container.requestFullscreen = undefined;
    await a.click("fullscreen");
    assert.equal(b.attrs.has("popover"), false);
    assert.equal(b.el._fullscreen, null);
    assert.equal(b.el._frame.style.minHeight, "");
    assert.match(b.el._overlay.innerHTML, /data-action="fullscreen"[^>]*aria-pressed="false"/);
    assert.match(a.el._overlay.innerHTML, /data-action="fullscreen"[^>]*aria-pressed="true"/);
    assert.deepEqual(getEventListeners(a.doc, "keydown"), [a.el._onKeyDown]);
    a.doc.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    assert.equal(a.el._fullscreen, null);
    assert.equal(getEventListeners(a.doc, "keydown").length, 0);
    assert.equal(getEventListeners(a.doc.defaultView, "resize").length, 0);
    a.checkPlayer();
    b.checkPlayer();
  });

  await t.test("rapid taps start only one native request", async (t) => {
    const { el, doc, container, click, checkPlayer } = await mountCard(t);
    const pending = Promise.withResolvers();
    let requests = 0;
    container.requestFullscreen = () => { requests++; return pending.promise; };
    const first = click("fullscreen");
    await click("fullscreen");
    assert.equal(requests, 1);
    doc.setOwner(el);
    pending.resolve();
    await first;
    assert.equal(el._fullscreen, "native");
    checkPlayer();
  });

  await t.test("disconnect retires a pending request and releases the viewer", async (t) => {
    const { el, doc, container, disconnect } = await mountCard(t);
    const pending = Promise.withResolvers();
    container.requestFullscreen = () => pending.promise;
    const entering = el._toggleFullscreen();
    assert.equal(el._frame.style.minHeight, "219px");
    disconnect();
    assert.equal(el._frame.style.minHeight, "");
    doc.setOwner(el);
    pending.resolve();
    await entering;
    assert.equal(doc.fullscreenElement, null);
    assert.equal(el._fullscreen, null);
    assert.equal(el._videoEl, null);
  });

  await t.test("only the active card exits and removes its listeners on disconnect", async (t) => {
    const a = await mountCard(t);
    const b = await mountCard(t, { doc: a.doc, config: { entity: "camera.drive" } });
    await a.click("fullscreen");
    assert.equal(b.el._fullscreen, null);
    b.disconnect();
    assert.equal(a.doc.fullscreenElement, a.el);
    a.disconnect();
    assert.equal(a.doc.fullscreenElement, null);
    assert.equal(getEventListeners(a.doc, "fullscreenchange").length, 0);

    const fallback = await mountCard(t, { doc: a.doc });
    fallback.container.requestFullscreen = undefined;
    fallback.container.showPopover = () => {};
    await fallback.click("fullscreen");
    fallback.disconnect();
    assert.equal(fallback.attrs.has("popover"), false);
    assert.equal(getEventListeners(a.doc, "keydown").length, 0);
    assert.equal(fallback.el._videoEl, null);
  });

  await t.test("pan, zoom, hide/show and camera selection stay usable", async (t) => {
    const hass = fakeHass();
    hass.states["camera.office"].state = "streaming";
    const { el, calls, click, checkPlayer } = await mountCard(t, { hass });
    await click("fullscreen");
    const directions = ["up", "down", "left", "right"].map(dir => "button.office_" + dir);
    for (const entity of directions) {
      await click("pan", entity);
      // The click handler starts the action without awaiting its cooldown.
      await new Promise(setImmediate);
    }
    await click("zoom", "button.office_zoom_2");
    assert.deepEqual(calls, [...directions, "button.office_zoom_2"]);
    await click("toggle-controls");
    assert.doesNotMatch(el._overlay.innerHTML, /data-action="fullscreen"/);
    await click("toggle-controls");
    checkPlayer();
    assert.match(el._overlay.innerHTML, /<select[^>]*data-action="camera"/);
    el._onChange({ target: { dataset: { action: "camera" }, value: "camera.drive" } });
    assert.equal(el._camera, "camera.drive");
    assert.equal(el._fullscreen, "native");
  });

  await t.test("settings opens the external dialog after leaving fullscreen", async (t) => {
    const { el, doc, click, checkPlayer } = await mountCard(t);
    let opened;
    el.dispatchEvent = event => { opened = [event.type, event.detail.entityId, doc.fullscreenElement]; };
    await click("fullscreen");
    await click("settings");
    assert.deepEqual(opened, ["hass-more-info", "camera.office", null]);
    checkPlayer();
  });

  await t.test("autoplay stays off and Both retains the stacked layout", async (t) => {
    const still = await mountCard(t, { config: { autoplay: false } });
    await still.click("fullscreen");
    assert.match(still.el._overlay.innerHTML, /data-action="play"/);
    await still.click("fullscreen");
    assert.equal(still.el._live, false);
    still.checkPlayer();

    const hass = fakeHass();
    hass.states["select.drive_view"].state = "both";
    const { el, click, checkPlayer } = await mountCard(t, { hass, config: { entity: "camera.drive" } });
    await click("fullscreen");
    assert.equal(el._videoEl.config.aspect_ratio, "8:9");
    assert.match(el._overlay.innerHTML, /pane-label upper/);
    await click("fullscreen");
    assert.ok(el._stage.classList.contains("stacked"));
    checkPlayer();
  });
});

test("digital zoom math helpers", () => {
  assert.deepEqual(card.clampPan(1, 50, -50, 400, 200), { x: 0, y: 0 });
  assert.deepEqual(card.clampPan(0.5, 50, -50, 400, 200), { x: 0, y: 0 });
  assert.deepEqual(card.clampPan(2, 500, -500, 400, 200), { x: 200, y: -100 });
  assert.deepEqual(card.clampPan(3, -120, 45, 400, 200), { x: -120, y: 45 });

  const rect = { left: 0, top: 0, width: 400, height: 200 };
  // Anchoring at (300, 150) — offset (+100, +50) from center (200, 100) — keeps that media pixel fixed.
  const z2 = card.zoomAtPoint({ scale: 1, x: 0, y: 0 }, 2, { x: 300, y: 150 }, rect);
  assert.deepEqual(z2, { scale: 2, x: -100, y: -50 });
  const z4 = card.zoomAtPoint(z2, 4, { x: 300, y: 150 }, rect);
  assert.deepEqual(z4, { scale: 4, x: -300, y: -150 });
  // Scale clamps to [1, 5] and pan clamps to media bounds.
  const zMax = card.zoomAtPoint({ scale: 1, x: 0, y: 0 }, 9, { x: 400, y: 200 }, rect);
  assert.deepEqual(zMax, { scale: 5, x: -800, y: -400 });
  assert.deepEqual(card.zoomAtPoint(z2, 0.4, { x: 300, y: 150 }, rect), { scale: 1, x: 0, y: 0 });

  assert.deepEqual(card.finalizeZoom({ scale: 1.04, x: 12, y: -8 }), { scale: 1, x: 0, y: 0 });
  assert.deepEqual(card.finalizeZoom({ scale: 1.05, x: 12, y: -8 }), { scale: 1.05, x: 12, y: -8 });

  assert.equal(card.formatZoom(1), "1.0×");
  assert.equal(card.formatZoom(2.44), "2.4×");
  assert.equal(card.formatZoom(8), "5.0×");
});

test("fullscreen digital zoom", async (t) => {
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  globalThis.window = { loadCardHelpers: async () => ({ createCardElement: (config) => ({ config }) }) };

  function catcherTarget() {
    const classList = fakeClassList();
    classList.toggle("catcher", true);
    const node = { classList, dataset: { action: "toggle-controls" } };
    node.closest = () => node;
    return node;
  }

  function makeEvent(type, props = {}, options = {}) {
    const { target, ...rest } = props;
    const ev = Object.assign(new Event(type, options), rest);
    if (target !== undefined) Object.defineProperty(ev, "target", { value: target, configurable: true });
    return ev;
  }

  await t.test("inline mode ignores wheel/zoom and toggles controls immediately", async (t) => {
    const { el } = await mountCard(t);
    const wheel = Object.assign(new Event("wheel", { cancelable: true }), { deltaY: -120, clientX: 200, clientY: 112 });
    el._stage.dispatchEvent(wheel);
    assert.equal(el._zoom.scale, 1);
    assert.equal(el._videoHost.style.transform, "");
    assert.equal(getEventListeners(el._stage, "wheel").length, 0);

    el._onClick({ target: catcherTarget(), detail: 1 });
    assert.equal(el._controlsHidden, true, "inline single-tap toggles immediately with 0ms delay");
  });

  await t.test("fullscreen double-tap toggles 1x <-> 2.5x without flickering controls and single-tap waits 220ms", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { el, click } = await mountCard(t);
    await click("fullscreen");
    assert.equal(el._controlsHidden, false);

    // First tap schedules toggle, double-click cancels it and zooms to 2.5x.
    el._onClick({ target: catcherTarget(), detail: 1 });
    assert.equal(el._controlsHidden, false);
    el._stage.dispatchEvent(makeEvent("dblclick", { target: catcherTarget(), clientX: 200, clientY: 112.5 }));
    assert.equal(el._zoom.scale, card.ZOOM_DOUBLE_TAP);
    assert.equal(el._controlsHidden, true, "zooming above 1x auto-hides controls");
    assert.equal(el._zoomPill.classList.contains("visible"), true);
    assert.equal(el._zoomPill.textContent, "2.5×");

    // Advancing past TAP_DELAY_MS must not toggle controls back on.
    t.mock.timers.tick(card.TAP_DELAY_MS + 10);
    assert.equal(el._controlsHidden, true);

    // Advancing past ZOOM_PILL_MS hides the transient pill.
    t.mock.timers.tick(card.ZOOM_PILL_MS);
    assert.equal(el._zoomPill.classList.contains("visible"), false);

    // Double-click again resets to 1x.
    el._stage.dispatchEvent(makeEvent("dblclick", { target: catcherTarget(), clientX: 200, clientY: 112.5 }));
    assert.equal(el._zoom.scale, 1);
    assert.equal(el._videoHost.style.transform, "");

    // Single tap in fullscreen waits TAP_DELAY_MS before toggling controls.
    el._onClick({ target: catcherTarget(), detail: 1 });
    t.mock.timers.tick(card.TAP_DELAY_MS - 20);
    assert.equal(el._controlsHidden, true);
    t.mock.timers.tick(20);
    assert.equal(el._controlsHidden, false);
  });

  await t.test("pinch, drag-pan, wheel zoom and snap-reset below 1.05x", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { el, doc, click } = await mountCard(t);
    const captured = [];
    el._stage.setPointerCapture = (id) => captured.push(id);
    await click("fullscreen");
    const target = catcherTarget();

    // Simple tap must NOT call setPointerCapture (so click still reaches .overlay/.catcher).
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 9, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 9, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    assert.deepEqual(captured, []);
    t.mock.timers.tick(card.TAP_DELAY_MS + 50);

    // Touch double-tap followed by synthesized dblclick stays at 2.5x (does not bounce back to 1x).
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 10, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 10, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("dblclick", { target, clientX: 200, clientY: 112.5 }));
    assert.equal(el._zoom.scale, card.ZOOM_DOUBLE_TAP);
    el._resetZoom(false);

    // Wheel zoom in fullscreen (pixel mode and Firefox DOM_DELTA_LINE mode).
    const wheelPx = makeEvent("wheel", { deltaY: -200, deltaMode: 0, clientX: 200, clientY: 112.5, target }, { cancelable: true });
    el._stage.dispatchEvent(wheelPx);
    assert.equal(wheelPx.defaultPrevented, true);
    assert.ok(el._zoom.scale > 1.4);
    const scaleAfterPx = el._zoom.scale;
    const wheelLine = makeEvent("wheel", { deltaY: -3, deltaMode: 1, clientX: 200, clientY: 112.5, target }, { cancelable: true });
    el._stage.dispatchEvent(wheelLine);
    assert.ok(el._zoom.scale > scaleAfterPx * 1.15, "Firefox line-mode wheel scales meaningfully");
    el._resetZoom(false);

    // Two-finger pinch zoom in.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientX: 150, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 2, pointerType: "touch", clientX: 250, clientY: 112.5, target }));
    assert.deepEqual(captured, [1, 2]);
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 2, pointerType: "touch", clientX: 300, clientY: 112.5, target }));
    assert.ok(el._zoom.scale > 1.9 && el._zoom.scale < 2.1);
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 2, pointerType: "touch", clientX: 300, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 112.5, target }));

    // A fresh tap after pinch (without an intermediate synthetic click) must still toggle controls.
    el._controlsHidden = true;
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 12, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 12, pointerType: "touch", clientX: 200, clientY: 112.5, target }));
    el._onClick({ target, detail: 1 });
    t.mock.timers.tick(card.TAP_DELAY_MS);
    assert.equal(el._controlsHidden, false, "next tap after pinch toggles controls");

    // Mouse left-click drag pans 1:1 and suppresses click toggle.
    el._controlsHidden = true;
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 3, pointerType: "mouse", button: 0, clientX: 200, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 3, pointerType: "mouse", clientX: 240, clientY: 132.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 3, pointerType: "mouse", clientX: 240, clientY: 132.5, target }));
    assert.equal(el._zoom.x, 40);
    assert.equal(el._zoom.y, 20);
    el._onClick({ target, detail: 1 });
    t.mock.timers.tick(card.TAP_DELAY_MS + 10);
    assert.equal(el._controlsHidden, true, "click after drag does not toggle controls");

    // pointercancel cleans up active pointers.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 13, pointerType: "touch", clientX: 180, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointercancel", { pointerId: 13, pointerType: "touch", clientX: 180, clientY: 112.5, target }));
    assert.equal(el._pointers.size, 0);

    // Pinch back down below 1.05x snaps to 1x on release.
    el._zoom = { scale: 1.03, x: 5, y: 5 };
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 4, pointerType: "touch", clientX: 150, clientY: 112.5, target }));
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 5, pointerType: "touch", clientX: 250, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 5, pointerType: "touch", clientX: 250, clientY: 112.5, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 4, pointerType: "touch", clientX: 150, clientY: 112.5, target }));
    assert.deepEqual(el._zoom, { scale: 1, x: 0, y: 0 });
    assert.equal(el._videoHost.style.transform, "");
  });

  await t.test("keyboard +, -, 0 work in native and fallback fullscreen and ignore selects", async (t) => {
    const { el, doc, container, click } = await mountCard(t);
    for (const mode of ["native", "fallback"]) {
      if (mode === "fallback") container.requestFullscreen = undefined;
      await click("fullscreen");
      assert.equal(el._fullscreen, mode);

      doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "+" }));
      assert.equal(el._zoom.scale, 1.5);
      doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "=" }));
      assert.equal(el._zoom.scale, 2);
      // Ignored when target is a <select>.
      doc.dispatchEvent(makeEvent("keydown", { key: "+", target: { tagName: "SELECT" } }, { cancelable: true }));
      assert.equal(el._zoom.scale, 2);
      doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "-" }));
      assert.equal(el._zoom.scale, 1.5);
      doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "0" }));
      assert.equal(el._zoom.scale, 1);

      if (mode === "native") {
        // Escape in native mode does not get intercepted by card handler.
        const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
        doc.dispatchEvent(esc);
        assert.equal(esc.defaultPrevented, false);
        assert.equal(el._fullscreen, "native");
        doc.setOwner(null);
        await click("toggle-controls");
      } else {
        doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
      }
      assert.equal(el._fullscreen, null);
      assert.equal(getEventListeners(doc, "keydown").length, 0);
      assert.equal(getEventListeners(el._stage, "wheel").length, 0);
    }
  });

  await t.test("fullscreen exit and disconnect reset zoom, clear timers and remove listeners", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { el, doc, click, disconnect } = await mountCard(t);
    let observed = null;
    doc.defaultView.ResizeObserver = class {
      constructor(cb) { this.cb = cb; }
      observe(target) { observed = target; }
      disconnect() { observed = null; }
    };
    await click("fullscreen");
    assert.equal(observed, el._videoHost);
    doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "+" }));
    assert.equal(el._zoom.scale, 1.5);
    assert.equal(el._zoomPill.classList.contains("visible"), true);

    doc.setOwner(null);
    assert.deepEqual(el._zoom, { scale: 1, x: 0, y: 0 });
    assert.equal(el._videoHost.style.transform, "");
    assert.equal(el._zoomPill.classList.contains("visible"), false);
    assert.equal(observed, null);
    assert.equal(getEventListeners(doc, "keydown").length, 0);
    assert.equal(getEventListeners(doc, "pointerup").length, 0);
    assert.equal(getEventListeners(doc, "pointercancel").length, 0);
    assert.equal(getEventListeners(el._stage, "wheel").length, 0);

    // Re-enter, zoom, then disconnect directly without exiting fullscreen first.
    await click("toggle-controls");
    await click("fullscreen");
    doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "+" }));
    assert.equal(el._zoom.scale, 1.5);
    disconnect();
    assert.deepEqual(el._zoom, { scale: 1, x: 0, y: 0 });
    assert.equal(el._videoHost.style.transform, "");
    assert.equal(observed, null);
    assert.equal(getEventListeners(doc, "keydown").length, 0);
    assert.equal(getEventListeners(doc, "pointerup").length, 0);
    assert.equal(getEventListeners(el._stage, "wheel").length, 0);
  });

  await t.test("stacked Both view, still->live swap and resize preserve scale and re-clamp pan", async (t) => {
    const hass = fakeHass();
    hass.states["select.drive_view"].state = "both";
    const { el, doc, click } = await mountCard(t, { hass, config: { entity: "camera.drive", autoplay: false } });
    let onResize;
    doc.defaultView.ResizeObserver = class {
      constructor(cb) { onResize = cb; }
      observe() {}
      disconnect() {}
    };
    await click("fullscreen");

    // Zoom to 3x and pan to max edge (width=400 -> maxX=400, height=225 -> maxY=225).
    el._applyZoom({ scale: 3, x: 400, y: 225 }, { showPill: false });
    assert.equal(el._zoom.scale, 3);

    // Still -> live swap via play button keeps scale and re-clamps to new layout bounds.
    el._videoHost.offsetWidth = 200;
    el._videoHost.offsetHeight = 225;
    el._controlsHidden = false;
    el._render(true);
    await click("play");
    await Promise.resolve();
    assert.equal(el._live, true);
    assert.equal(el._zoom.scale, 3);
    assert.equal(el._zoom.x, 200, "pan re-clamped to narrower 8:9 width on live swap");
    assert.equal(el._zoom.y, 225);

    // Viewport resize re-clamps pan while preserving scale.
    el._videoHost.offsetWidth = 100;
    el._videoHost.offsetHeight = 112;
    onResize();
    assert.equal(el._zoom.scale, 3);
    assert.equal(el._zoom.x, 100);
    assert.equal(el._zoom.y, 112);
  });
});

test("swipe-down, volume storage, iOS detector and video lookup helpers", () => {
  // evaluateSwipeDismiss thresholds and guards.
  assert.deepEqual(card.evaluateSwipeDismiss({ dx: 0, dy: 120, durationMs: 100, scale: 2 }), { axis: "none", progress: 0, dismiss: false });
  assert.deepEqual(card.evaluateSwipeDismiss({ dx: 0, dy: 8, durationMs: 50, scale: 1 }), { axis: "none", progress: 0, dismiss: false });
  assert.deepEqual(card.evaluateSwipeDismiss({ dx: 0, dy: -40, durationMs: 50, scale: 1 }), { axis: "none", progress: 0, dismiss: false });
  assert.deepEqual(card.evaluateSwipeDismiss({ dx: 45, dy: 20, durationMs: 100, scale: 1 }), { axis: "horizontal", progress: 0, dismiss: false });
  const byDistance = card.evaluateSwipeDismiss({ dx: 5, dy: 90, durationMs: 500, scale: 1 });
  assert.equal(byDistance.axis, "vertical");
  assert.equal(byDistance.dismiss, true);
  assert.ok(byDistance.progress > 0 && byDistance.progress < 1);
  const byVelocity = card.evaluateSwipeDismiss({ dx: 2, dy: 40, durationMs: 60, scale: 1 });
  assert.equal(byVelocity.axis, "vertical");
  assert.equal(byVelocity.dismiss, true);
  const snapBack = card.evaluateSwipeDismiss({ dx: 2, dy: 40, durationMs: 200, scale: 1 });
  assert.equal(snapBack.axis, "vertical");
  assert.equal(snapBack.dismiss, false);

  // readSavedVolume / writeSavedVolume clamp, fallback and zero preservation.
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(card.readSavedVolume(storage), card.DEFAULT_VOLUME);
  assert.equal(card.writeSavedVolume(0.45, storage), 0.45);
  assert.equal(card.readSavedVolume(storage), 0.45);
  assert.equal(card.writeSavedVolume(0, storage), null, "zero does not overwrite saved volume");
  assert.equal(card.readSavedVolume(storage), 0.45);
  assert.equal(card.writeSavedVolume(1.8, storage), 1);
  assert.equal(card.readSavedVolume(storage), 1);
  store.set(card.VOLUME_STORAGE_KEY, "not-a-number");
  assert.equal(card.readSavedVolume(storage), card.DEFAULT_VOLUME);
  store.set(card.VOLUME_STORAGE_KEY, "-0.5");
  assert.equal(card.readSavedVolume(storage), card.DEFAULT_VOLUME);
  const throwingStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(card.readSavedVolume(throwingStorage), card.DEFAULT_VOLUME);
  assert.equal(card.writeSavedVolume(0.5, throwingStorage), 0.5);

  // isIosMuteOnly detection.
  assert.equal(card.isIosMuteOnly({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" }), true);
  assert.equal(card.isIosMuteOnly({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" }), true);
  assert.equal(card.isIosMuteOnly({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 }), true);
  assert.equal(card.isIosMuteOnly({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 }), false);
  assert.equal(card.isIosMuteOnly({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)" }), false);
  assert.equal(card.isIosMuteOnly(null), false);

  // findVideoElement traverses nested HA shadow roots.
  const leafVideo = { tagName: "VIDEO", muted: false, volume: 1 };
  const nestedTree = {
    tagName: "HUI-PICTURE-ENTITY-CARD",
    shadowRoot: {
      children: [{
        tagName: "HA-CAMERA-STREAM",
        shadowRoot: {
          children: [{
            tagName: "HA-HLS-PLAYER",
            shadowRoot: { children: [leafVideo] },
          }],
        },
      }],
    },
  };
  assert.equal(card.findVideoElement(nestedTree), leafVideo);
  assert.equal(card.findVideoElement({ tagName: "DIV", children: [] }), null);
});

test("bottom-right fullscreen, swipe-down exit, and live audio volume", async (t) => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  let nextVideo = null;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
  });
  globalThis.window = {
    localStorage: mockStorage,
    loadCardHelpers: async () => ({
      createCardElement: (config) => {
        const video = nextVideo;
        return {
          config,
          nodeType: 1,
          children: [],
          shadowRoot: video ? { children: [{ shadowRoot: { children: [video] } }] } : null,
        };
      },
    }),
  };

  function makeEvent(type, props = {}, options = {}) {
    const { target, ...rest } = props;
    const ev = Object.assign(new Event(type, options), rest);
    if (target !== undefined) Object.defineProperty(ev, "target", { value: target, configurable: true });
    return ev;
  }

  function catcherTarget() {
    const classList = fakeClassList();
    classList.toggle("catcher", true);
    const node = { classList, dataset: { action: "toggle-controls" } };
    node.closest = () => node;
    return node;
  }

  await t.test("fullscreen button renders in bottom-right (inline & fullscreen, idle & live, with/without More)", async (t) => {
    // Live camera with More controls: fullscreen is docked beside More in .bottom-right, not in .top .actions.
    const { el, click } = await mountCard(t);
    const topMatch = el._overlay.innerHTML.match(/<div class="top">.*?<\/div><\/div>/s);
    assert.ok(topMatch);
    assert.doesNotMatch(topMatch[0], /data-action="fullscreen"/);
    assert.match(el._overlay.innerHTML, /<div class="bottom-right glass"><button[^>]*data-action="menu"[^>]*>.*?<button[^>]*data-action="fullscreen"/);

    // Inline hidden controls: fullscreen stays visible solo with .subtle low-profile styling,
    // and entering fullscreen from it unhides controls so focus restores cleanly.
    await click("toggle-controls");
    assert.match(el._overlay.innerHTML, /<div class="bottom-right glass subtle"><button[^>]*data-action="fullscreen"/);
    assert.doesNotMatch(el._overlay.innerHTML, /data-action="menu"/);
    let focused = false;
    el.shadowRoot.activeElement = { dataset: { action: "fullscreen" } };
    el._overlay.querySelector = (sel) => (sel === '[data-action="fullscreen"]' ? { focus: () => { focused = true; } } : null);
    await click("fullscreen");
    assert.equal(el._controlsHidden, false, "entering fullscreen from inline hidden mode unhides controls");
    assert.equal(focused, true, "fullscreen button focus restores after entering from inline hidden mode");
    el.shadowRoot.activeElement = null;
    delete el._overlay.querySelector;
    await click("fullscreen");

    // Fullscreen hidden controls: fullscreen button hides with the controls overlay.
    await click("fullscreen");
    assert.match(el._overlay.innerHTML, /<div class="bottom-right glass">.*?data-action="fullscreen" title="Exit fullscreen"/);
    await click("toggle-controls");
    assert.doesNotMatch(el._overlay.innerHTML, /data-action="fullscreen"/);
    await click("toggle-controls");
    await click("fullscreen");

    // Idle retained still (autoplay: false) and minimal camera without More controls renders fullscreen solo.
    const minimalHass = {
      entities: { "camera.porch": { entity_id: "camera.porch", platform: "eufy_event_gateway", device_id: "porch" } },
      states: { "camera.porch": { entity_id: "camera.porch", state: "idle", attributes: { friendly_name: "Porch" } } },
    };
    const solo = await mountCard(t, { hass: minimalHass, config: { entity: "camera.porch", autoplay: false } });
    assert.match(solo.el._overlay.innerHTML, /data-action="play"/);
    assert.match(solo.el._overlay.innerHTML, /<div class="bottom-right glass"><button[^>]*data-action="fullscreen"/);
    assert.doesNotMatch(solo.el._overlay.innerHTML, /data-action="menu"/);
  });

  await t.test("swipe-down exits fullscreen by distance or velocity, snaps back otherwise, and respects zoom/control guards", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { el, doc, container, click } = await mountCard(t);
    const target = catcherTarget();

    // Ignored inline.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 240, target }));
    assert.equal(el._stage.style.transform, "");

    await click("fullscreen");
    assert.equal(el._fullscreen, "native");

    // Below threshold -> tracks finger then snaps back smoothly.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 2, pointerType: "touch", clientX: 200, clientY: 100, target }));
    t.mock.timers.tick(300);
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 2, pointerType: "touch", clientX: 202, clientY: 150, target }));
    assert.equal(el._stage.style.transform, "translateY(50px)");
    assert.match(container.style.background, /^rgba\(0, 0, 0,/);
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 2, pointerType: "touch", clientX: 202, clientY: 150, target }));
    assert.equal(el._fullscreen, "native", "short slow drag does not dismiss");
    assert.equal(el._stage.style.transform, "");
    assert.equal(container.style.background, "");
    assert.equal(el._stage.classList.contains("swipe-snap"), true);
    t.mock.timers.tick(250);
    assert.equal(el._stage.classList.contains("swipe-snap"), false);

    // Horizontal swipe is rejected and does not translate stage.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 3, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 3, pointerType: "touch", clientX: 260, clientY: 120, target }));
    assert.equal(el._stage.style.transform, "");
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 3, pointerType: "touch", clientX: 260, clientY: 120, target }));
    assert.equal(el._fullscreen, "native");

    // Touch starting on interactive control (input/button/label) is ignored.
    const inputTarget = { closest: (sel) => (sel.includes("input") ? {} : null) };
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 4, pointerType: "touch", clientX: 200, clientY: 100, target: inputTarget }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 4, pointerType: "touch", clientX: 200, clientY: 250, target: inputTarget }));
    assert.equal(el._stage.style.transform, "");

    // When zoomed (scale > 1), 1-finger downward drag pans instead of swiping to exit.
    el._applyZoom({ scale: 2, x: 0, y: 0 }, { showPill: false });
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 220, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 220, target }));
    assert.equal(el._fullscreen, "native");
    assert.equal(el._stage.style.transform, "");
    el._resetZoom(false);

    // pointercancel cleans up in-flight swipe.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 6, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 6, pointerType: "touch", clientX: 200, clientY: 180, target }));
    assert.equal(el._stage.style.transform, "translateY(80px)");
    doc.dispatchEvent(makeEvent("pointercancel", { pointerId: 6, pointerType: "touch", clientX: 200, clientY: 180, target }));
    assert.equal(el._fullscreen, "native");
    assert.equal(el._stage.style.transform, "");
    assert.equal(container.style.background, "");

    // Multi-touch cancels an in-flight swipe, and lifting one finger back to 1x does not re-enable swipe.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 160, target }));
    assert.equal(el._stage.style.transform, "translateY(60px)");
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 12, pointerType: "touch", clientX: 240, clientY: 160, target }));
    assert.equal(el._stage.style.transform, "", "second finger cancels swipe");
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 12, pointerType: "touch", clientX: 240, clientY: 160, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 280, target }));
    assert.equal(el._stage.style.transform, "", "remaining finger from pinch does not start swipe-down");
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 11, pointerType: "touch", clientX: 200, clientY: 280, target }));
    assert.equal(el._fullscreen, "native");

    // touchcancel resets an in-flight swipe cleanly.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 13, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 13, pointerType: "touch", clientX: 200, clientY: 170, target }));
    assert.equal(el._stage.style.transform, "translateY(70px)");
    doc.dispatchEvent(new Event("touchcancel"));
    assert.equal(el._stage.style.transform, "");
    assert.equal(el._pointers.size, 0);

    // Curved thumb swipe after vertical lock still dismisses when dy >= 90.
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 7, pointerType: "touch", clientX: 200, clientY: 100, target }));
    t.mock.timers.tick(200);
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 7, pointerType: "touch", clientX: 200, clientY: 140, target }));
    t.mock.timers.tick(200);
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 7, pointerType: "touch", clientX: 320, clientY: 200, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 7, pointerType: "touch", clientX: 320, clientY: 200, target }));
    await Promise.resolve();
    assert.equal(el._fullscreen, null);
    assert.equal(el._stage.style.transform, "");

    // Fast downward flick (>= 0.5 px/ms) dismisses fallback fullscreen too.
    container.requestFullscreen = undefined;
    await click("fullscreen");
    assert.equal(el._fullscreen, "fallback");
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 8, pointerType: "touch", clientX: 200, clientY: 100, target }));
    t.mock.timers.tick(50);
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 8, pointerType: "touch", clientX: 200, clientY: 145, target }));
    doc.dispatchEvent(makeEvent("pointerup", { pointerId: 8, pointerType: "touch", clientX: 200, clientY: 145, target }));
    assert.equal(el._fullscreen, null);

    // disconnectedCallback cleans up active swipe transforms and touchcancel listener.
    await click("fullscreen");
    el._stage.dispatchEvent(makeEvent("pointerdown", { pointerId: 14, pointerType: "touch", clientX: 200, clientY: 100, target }));
    el._stage.dispatchEvent(makeEvent("pointermove", { pointerId: 14, pointerType: "touch", clientX: 200, clientY: 165, target }));
    assert.equal(el._stage.style.transform, "translateY(65px)");
    el.disconnectedCallback();
    assert.equal(el._stage.style.transform, "");
    assert.equal(container.style.background, "");
    assert.equal(getEventListeners(doc, "touchcancel").length, 0);
  });

  await t.test("live audio volume gating, mute-by-default, slider persistence, and iOS mute-only mode", async (t) => {
    store.clear();
    store.set(card.VOLUME_STORAGE_KEY, "0.65");
    Object.defineProperty(globalThis, "navigator", {
      value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 },
      configurable: true,
    });

    // Hidden when Live audio switch is missing.
    nextVideo = Object.assign(new EventTarget(), { tagName: "VIDEO", muted: false, volume: 1 });
    const noAudio = await mountCard(t);
    assert.doesNotMatch(noAudio.el._overlay.innerHTML, /data-action="audio-mute"/);

    // Hidden when Live audio switch is off.
    const hassOff = fakeHass();
    hassOff.entities["switch.office_live_audio"] = {
      entity_id: "switch.office_live_audio", platform: "eufy_event_gateway", device_id: "s350", translation_key: "camera_live_audio",
    };
    hassOff.states["switch.office_live_audio"] = { entity_id: "switch.office_live_audio", state: "off", attributes: {} };
    const audioOff = await mountCard(t, { hass: hassOff });
    assert.doesNotMatch(audioOff.el._overlay.innerHTML, /data-action="audio-mute"/);

    // Hidden when Live audio switch is on but card is idle (autoplay: false).
    const hassIdle = fakeHass();
    hassIdle.entities["switch.office_live_audio"] = {
      entity_id: "switch.office_live_audio", platform: "eufy_event_gateway", device_id: "s350", translation_key: "camera_live_audio",
    };
    hassIdle.states["switch.office_live_audio"] = { entity_id: "switch.office_live_audio", state: "on", attributes: {} };
    const idleCard = await mountCard(t, { hass: hassIdle, config: { autoplay: false } });
    assert.doesNotMatch(idleCard.el._overlay.innerHTML, /data-action="audio-mute"/);

    // Shown when Live audio switch is on (including experimental key) and live video is active.
    const hassOn = fakeHass();
    hassOn.entities["switch.office_live_audio"] = {
      entity_id: "switch.office_live_audio", platform: "eufy_event_gateway", device_id: "s350", translation_key: "camera_live_audio_experimental",
    };
    hassOn.states["switch.office_live_audio"] = { entity_id: "switch.office_live_audio", state: "on", attributes: {} };
    const videoEl = Object.assign(new EventTarget(), { tagName: "VIDEO", muted: false, volume: 1 });
    nextVideo = videoEl;
    const { el, click, disconnect } = await mountCard(t, { hass: hassOn });
    assert.match(el._overlay.innerHTML, /data-action="audio-mute"[^>]*aria-pressed="true"/);
    assert.match(el._overlay.innerHTML, /data-action="audio-volume"/);
    assert.equal(videoEl.muted, true, "live stream always starts muted");

    // Unmuting restores persisted volume (0.65).
    await click("audio-mute");
    assert.equal(el._muted, false);
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.65);

    // Dragging slider to 0 mutes without overwriting saved volume.
    el._onInput({ target: { dataset: { action: "audio-volume" }, value: "0" } });
    assert.equal(el._muted, true);
    assert.equal(videoEl.muted, true);
    assert.equal(store.get(card.VOLUME_STORAGE_KEY), "0.65");

    // Dragging slider > 0 unmutes, updates video.volume, and persists.
    el._onInput({ target: { dataset: { action: "audio-volume" }, value: "0.4" } });
    assert.equal(el._muted, false);
    assert.equal(videoEl.muted, false);
    assert.equal(videoEl.volume, 0.4);
    assert.equal(store.get(card.VOLUME_STORAGE_KEY), "0.4");

    // Android touch tap-to-reveal opens slider on unmute and collapses on focusout / outside tap.
    el.ownerDocument.defaultView.matchMedia = () => ({ matches: true });
    el._muted = true;
    await click("audio-mute");
    assert.equal(el._audioSliderOpen, true);
    el._onFocusOut({ relatedTarget: null });
    assert.equal(el._audioSliderOpen, false);
    el._muted = true;
    await click("audio-mute");
    assert.equal(el._audioSliderOpen, true);
    await click("pad");
    assert.equal(el._audioSliderOpen, false, "tapping another control collapses audio slider");

    // Lazy <video> mount via MutationObserver binds muted state and disconnects on teardown.
    const lazyDoc = fakeDocument();
    const observers = [];
    lazyDoc.defaultView.MutationObserver = class {
      constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
      observe() {}
      disconnect() { this.disconnected = true; }
    };
    nextVideo = null;
    const lazyCard = await mountCard(t, { doc: lazyDoc, hass: hassOn });
    assert.ok(observers.length >= 1, "MutationObserver attached to video host");
    const lazyVideo = Object.assign(new EventTarget(), { tagName: "VIDEO", muted: false, volume: 1 });
    lazyCard.el._videoEl.shadowRoot = { children: [lazyVideo] };
    observers[0].cb();
    assert.equal(lazyVideo.muted, true, "lazily mounted video is muted immediately");
    lazyCard.disconnect();
    assert.ok(observers.every((o) => o.disconnected), "disconnect tears down all media MutationObservers");
    assert.equal(getEventListeners(lazyVideo, "play").length, 0);

    // Disconnect detaches video listeners cleanly.
    disconnect();
    assert.equal(getEventListeners(videoEl, "play").length, 0);
    assert.equal(getEventListeners(videoEl, "loadedmetadata").length, 0);

    // iOS renders mute-only toggle without range slider.
    Object.defineProperty(globalThis, "navigator", {
      value: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 },
      configurable: true,
    });
    const iosVideo = Object.assign(new EventTarget(), { tagName: "VIDEO", muted: false, volume: 1 });
    nextVideo = iosVideo;
    const iosCard = await mountCard(t, { hass: hassOn });
    assert.match(iosCard.el._overlay.innerHTML, /data-action="audio-mute"/);
    assert.doesNotMatch(iosCard.el._overlay.innerHTML, /data-action="audio-volume"/);
    assert.equal(iosVideo.muted, true);
    await iosCard.click("audio-mute");
    assert.equal(iosVideo.muted, false);
  });
});
