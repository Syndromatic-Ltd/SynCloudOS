/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const KEYS = { Enter: "\uE007", Escape: "\uE00C", Tab: "\uE004", Backspace: "\uE003", Delete: "\uE017", ArrowLeft: "\uE012", ArrowUp: "\uE013", ArrowRight: "\uE014", ArrowDown: "\uE015", Space: " " };

// Crops and scales a viewport screenshot inside the page, since the driver only returns whole device-pixel captures.
const CROP = `(data, clip, scale) => new Promise((done, fail) => {
  const image = new Image();
  image.onload = () => {
    const ratio = image.naturalWidth / innerWidth;
    const area = clip ?? { x: 0, y: 0, width: innerWidth, height: innerHeight };
    const out = scale === "css" ? 1 : ratio;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(area.width * out));
    canvas.height = Math.max(1, Math.round(area.height * out));
    canvas.getContext("2d").drawImage(image, area.x * ratio, area.y * ratio, area.width * ratio, area.height * ratio, 0, 0, canvas.width, canvas.height);
    done(canvas.toDataURL("image/png").split(",")[1]);
  };
  image.onerror = () => fail(new Error("The screenshot could not be decoded in the page."));
  image.src = "data:image/png;base64," + data;
})`;

/** A DevicePage over W3C WebDriver, for Safari on a real iPhone. */
export function createWebDriverPage({ driverUrl, sessionId, onClose, withProbe }) {
  let held = null;
  const base = `${driverUrl}/session/${sessionId}`;
  async function call(method, path, body) {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.value?.error) throw new Error(`Safari WebDriver ${path}: ${payload.value?.message ?? payload.value?.error ?? response.status}`);
    return payload.value;
  }
  // execute/async with an explicit envelope, so a thrown error comes back as a message rather than a driver fault.
  async function evaluate(fnSource, arg) {
    const script = `const done = arguments[arguments.length - 1];
Promise.resolve().then(() => (${fnSource})(arguments[0])).then(value => done({ ok: true, value }), error => done({ ok: false, error: String(error && error.message || error) }));`;
    const result = await call("POST", "/execute/async", { script, args: [arg ?? null] });
    if (!result?.ok) throw new Error(result?.error ?? "The script failed in Safari.");
    return result.value;
  }
  const touchActions = actions => call("POST", "/actions", { actions: [{ type: "pointer", id: "finger", parameters: { pointerType: "touch" }, actions }] });
  const at = (x, y, duration = 0) => ({ type: "pointerMove", origin: "viewport", x: Math.round(x), y: Math.round(y), duration });
  const unsupported = what => { throw new Error(`${what} is not available on a real iPhone; change it on the phone.`); };
  return {
    engine: "webkit",
    touch: true,
    async goto(url) { await call("POST", "/url", { url: withProbe(url) }); },
    async reload() { await call("POST", "/refresh", {}); },
    evaluate,
    async screenshot({ clip, scale = "css" } = {}) {
      const data = await call("GET", "/screenshot");
      if (!clip && scale !== "css") return Buffer.from(data, "base64");
      return Buffer.from(await evaluate(`(args) => (${CROP})(...args)`, [data, clip ?? null, scale]), "base64");
    },
    async tap(x, y) { await touchActions([at(x, y), { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]); },
    async longPress(x, y, ms = 600) { await touchActions([at(x, y), { type: "pointerDown", button: 0 }, { type: "pause", duration: ms }, { type: "pointerUp", button: 0 }]); },
    async drag(from, to, { steps = 12, durationMs = 300, hold = false } = {}) {
      await this.release();
      const actions = [at(from.x, from.y), { type: "pointerDown", button: 0 }];
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        actions.push(at(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, Math.round(durationMs / steps)));
      }
      if (!hold) actions.push({ type: "pointerUp", button: 0 });
      await touchActions(actions);
      if (hold) held = to;
    },
    async release() {
      if (!held) return;
      held = null;
      await touchActions([{ type: "pointerUp", button: 0 }]);
    },
    async type(text) {
      const actions = [...text].flatMap(value => [{ type: "keyDown", value }, { type: "keyUp", value }]);
      await call("POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions }] });
    },
    async key(name) {
      const value = KEYS[name] ?? name;
      await call("POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] }] });
    },
    // Safari on iOS has no wheel input, so scrolling moves the scroller under the point directly.
    async wheel(x, y, dx, dy) {
      await evaluate(`([x, y, dx, dy]) => {
        for (let node = document.elementFromPoint(x, y); node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) { node.scrollBy(dx, dy); return; }
        }
        scrollBy(dx, dy);
      }`, [x, y, dx, dy]);
    },
    async emulateMedia() { unsupported("Switching the colour scheme"); },
    async setViewport() { unsupported("Rotating"); },
    viewport: () => evaluate("() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })"),
    // The in-page agent collects page errors itself; the driver has no console stream.
    driverErrors: () => [],
    clearDriverErrors() {},
    inflight: () => [],
    async cpuThrottle() { unsupported("CPU throttling"); },
    async close() {
      held = null;
      await call("DELETE", "").catch(() => {});
      await onClose?.();
    },
  };
}
