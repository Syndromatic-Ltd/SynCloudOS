/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * A DevicePage over a Playwright page. Every driver offers the same methods, so actions,
 * rules and traces never ask which engine or device they run on.
 */
export function createPlaywrightPage({ page, context, engine, touch, onClose, ownsContext = true }) {
  const driverErrors = [];
  const inflight = new Map();
  let cdp = null;
  let held = null;
  // Loads abandoned for a navigation (Vite's stale-module reload) report like this; they are dropped when a navigation follows.
  const ABANDONED = /due to access control checks|Importing a module script failed|Failed to fetch dynamically imported module|Outdated Optimize Dep|net::ERR_ABORTED/iu;
  const record = text => {
    driverErrors.push({ text, at: Date.now() });
    if (driverErrors.length > 200) driverErrors.splice(0, driverErrors.length - 200);
  };
  page.on("pageerror", error => record(`pageerror: ${error.message}`));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (!/favicon\.ico/iu.test(text)) record(`console.error: ${text}`);
  });
  let navigations = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      navigations += 1;
      inflight.clear();
      const recent = Date.now() - 3_000;
      for (let index = driverErrors.length - 1; index >= 0; index--) if (driverErrors[index].at >= recent && ABANDONED.test(driverErrors[index].text)) driverErrors.splice(index, 1);
    }
    inflight.set(request, { url: request.url(), started: Date.now() });
  });
  page.on("requestfinished", request => inflight.delete(request));
  page.on("requestfailed", request => inflight.delete(request));
  const session = async () => {
    if (engine !== "chromium") return null;
    cdp ??= await context.newCDPSession(page);
    return cdp;
  };
  const touchPoint = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1, radiusX: 4, radiusY: 4, force: 1 }];
  // WebKit has no protocol touch input, so touch drags there are dispatched as DOM touch and pointer events.
  const syntheticTouch = (type, x, y) => page.evaluate(([type, x, y]) => {
    const target = document.elementFromPoint(x, y) ?? document.body;
    const pointerType = { touchstart: "pointerdown", touchmove: "pointermove", touchend: "pointerup" }[type];
    target.dispatchEvent(new PointerEvent(pointerType, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: 1, pointerType: "touch", isPrimary: true }));
    let event;
    try {
      const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y });
      const list = type === "touchend" ? [] : [touch];
      event = new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list, targetTouches: list, changedTouches: [touch] });
    } catch {
      // Desktop WebKit will not construct a Touch, so the event carries plain touch records instead.
      const touch = { identifier: 1, target, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y };
      const list = type === "touchend" ? [] : [touch];
      event = new Event(type, { bubbles: true, cancelable: true, composed: true });
      for (const [name, value] of Object.entries({ touches: list, targetTouches: list, changedTouches: [touch] })) Object.defineProperty(event, name, { value });
    }
    target.dispatchEvent(event);
  }, [type, x, y]);
  async function pointer(phase, x, y) {
    if (!touch) {
      if (phase === "start") { await page.mouse.move(x, y); await page.mouse.down(); }
      else if (phase === "move") await page.mouse.move(x, y);
      else { await page.mouse.move(x, y); await page.mouse.up(); }
      return;
    }
    const cdpSession = await session();
    if (cdpSession) {
      const type = { start: "touchStart", move: "touchMove", end: "touchEnd" }[phase];
      await cdpSession.send("Input.dispatchTouchEvent", { type, touchPoints: phase === "end" ? [] : touchPoint(x, y) });
      return;
    }
    await syntheticTouch({ start: "touchstart", move: "touchmove", end: "touchend" }[phase], x, y);
  }
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const NAVIGATED = /Execution context was destroyed|interrupted by another navigation|net::ERR_ABORTED|frame was detached|navigat/iu;
  // A page may navigate itself while loading (a restored route, Vite reloading after re-optimising), so wait for it to stop.
  async function quietNavigation() {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const seen = navigations;
      await wait(200);
      await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, deadline - Date.now()) }).catch(() => {});
      if (navigations === seen) return;
    }
  }
  return {
    engine,
    touch,
    async goto(url) {
      try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }); }
      catch (error) { if (!NAVIGATED.test(error.message)) throw error; }
      await quietNavigation();
    },
    async reload() {
      try { await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }); }
      catch (error) { if (!NAVIGATED.test(error.message)) throw error; }
      await quietNavigation();
    },
    // Sources are evaluated through the driver protocol, so a page's script policy never blocks them.
    async evaluate(fnSource, arg) {
      const source = `(${fnSource})(${arg === undefined ? "" : JSON.stringify(arg)})`;
      try { return await page.evaluate(source); }
      catch (error) {
        if (!NAVIGATED.test(error.message)) throw error;
        await quietNavigation();
        return page.evaluate(source);
      }
    },
    async screenshot({ clip, scale = "css" } = {}) { return page.screenshot({ type: "png", scale, ...(clip ? { clip } : {}) }); },
    async tap(x, y) {
      if (touch) return page.touchscreen.tap(x, y);
      return page.mouse.click(x, y);
    },
    async longPress(x, y, ms = 600) { await pointer("start", x, y); await wait(ms); await pointer("end", x, y); },
    async drag(from, to, { steps = 12, durationMs = 300, hold = false } = {}) {
      await this.release();
      await pointer("start", from.x, from.y);
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        await pointer("move", from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
        await wait(durationMs / steps);
      }
      if (hold) held = to;
      else await pointer("end", to.x, to.y);
    },
    async release() {
      if (!held) return;
      const point = held;
      held = null;
      await pointer("end", point.x, point.y);
    },
    async type(text) { await page.keyboard.type(text); },
    async key(name) { await page.keyboard.press(name); },
    async wheel(x, y, dx, dy) { await page.mouse.move(x, y); await page.mouse.wheel(dx, dy); },
    async emulateMedia(options) { await page.emulateMedia(options); },
    async setViewport(size) { await page.setViewportSize(size); },
    async viewport() { return page.evaluate("({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })"); },
    driverErrors: () => driverErrors.map(entry => entry.text),
    clearDriverErrors() { driverErrors.length = 0; },
    // A request open for five seconds is a long poll or a stuck module, not work the page is waiting on.
    inflight: () => [...inflight.values()].filter(entry => Date.now() - entry.started < 5_000).map(entry => entry.url),
    async cpuThrottle(rate) {
      const cdpSession = await session();
      if (!cdpSession) throw new Error(`CPU throttling is not available on ${engine}.`);
      await cdpSession.send("Emulation.setCPUThrottlingRate", { rate });
    },
    async performanceMetrics() {
      const cdpSession = await session();
      if (!cdpSession) return null;
      await cdpSession.send("Performance.enable");
      const { metrics } = await cdpSession.send("Performance.getMetrics");
      return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    },
    async close() {
      held = null;
      // A phone's Chrome keeps its own context: close only the tab this session opened.
      await (ownsContext ? context.close() : page.close()).catch(() => {});
      await onClose?.();
    },
  };
}
