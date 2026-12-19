/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { callAgent, describeTarget, locate } from "./observe.mjs";

const wait = ms => new Promise(done => setTimeout(done, ms));

async function probe(page, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate("() => window.__SYNCLOUDOS_PROBE__?.version === 1").catch(() => false)) return true;
    await wait(150);
  }
  throw new Error("This page has no SynCloudOS developer probe. It needs SynCloudOS 1.0.0-beta.3 or later; re-sync the framework, or use tap on the app's icon.");
}

/** Matches an app by bundle identifier or display name; a near miss names the candidates instead of guessing. */
export function matchApp(apps, query) {
  const wanted = String(query).trim().toLowerCase();
  const exact = apps.filter(app => app.bundleIdentifier.toLowerCase() === wanted || app.displayName.toLowerCase() === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw new Error(`App name ${query} is ambiguous: ${exact.map(app => `${app.displayName} (${app.bundleIdentifier})`).join(", ")}.`);
  const near = apps.filter(app => app.displayName.toLowerCase().includes(wanted) || app.bundleIdentifier.toLowerCase().includes(wanted));
  const list = (near.length ? near : apps).map(app => app.displayName).slice(0, 12);
  throw new Error(`No app named ${query}. ${near.length ? "Did you mean" : "Apps here"}: ${list.join(", ")}?`);
}

async function waitSettled(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let quiet = 0;
  while (Date.now() < deadline) {
    const state = await callAgent(page, "settled").catch(() => null);
    quiet = state?.settled && page.inflight().length === 0 ? quiet + 1 : 0;
    // Two quiet readings in a row, so a gap between two animations does not count as settled.
    if (quiet >= 2) return;
    await wait(100);
  }
  throw new Error(`The page did not settle within ${timeoutMs} ms.`);
}

async function scrollToEdge(page, target, edge) {
  await callAgent(page, "scrollToEdge", { target, edge });
}

const LAUNCH_OUTCOME = `([appId, since]) => {
  const presented = performance.getEntriesByName("syncloudos:launch:presented").some(mark => mark.startTime >= since && mark.detail?.appId === appId);
  if (presented) return { state: "presented" };
  const visible = element => element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  if (visible(document.querySelector(".syncloudos-login-gate"))) return { state: "sign-in" };
  const alert = document.querySelector(".syncloudos-system-alert");
  if (visible(alert)) return { state: "alert", text: alert.textContent.replace(/\\s+/gu, " ").trim().slice(0, 300) };
  return { state: "pending", phase: window.__SYNCLOUDOS_PROBE__?.launchState?.().phase };
}`;

/** A launch counts once LaunchServices marks the app presented; a sign-in gate or system alert ends it early. */
async function confirmLaunch(page, app, since, how, staleAlert) {
  const deadline = Date.now() + 10_000;
  let outcome;
  while (Date.now() < deadline) {
    outcome = await page.evaluate(LAUNCH_OUTCOME, [app.bundleIdentifier, since]);
    if (outcome.state === "presented") return `${app.displayName} opened ${how}`;
    if (outcome.state === "sign-in") throw new Error(`${app.displayName} asks for sign-in. Open the session with signIn: "local", or a mode or env that turns sign-in off.`);
    if (outcome.state === "alert" && outcome.text !== staleAlert) throw new Error(`${app.displayName} stopped on a system alert: "${outcome.text}"`);
    await wait(100);
  }
  throw new Error(`${app.displayName} did not finish opening within 10 s (launch phase ${outcome?.phase ?? "unknown"}).`);
}

const STEPS = {
  async launch(session, step) {
    const { page } = session;
    await probe(page);
    const apps = await page.evaluate("() => window.__SYNCLOUDOS_PROBE__.apps()");
    const app = matchApp(apps, step.app);
    const since = await page.evaluate("() => performance.now()");
    // An alert already up belongs to whatever ran before, not to this launch.
    const before = await page.evaluate(LAUNCH_OUTCOME, [app.bundleIdentifier, since]).catch(() => null);
    const staleAlert = before?.state === "alert" ? before.text : null;
    if ((step.via ?? "icon") === "route") {
      const result = await page.evaluate(`() => window.__SYNCLOUDOS_PROBE__.launch(${JSON.stringify(app.bundleIdentifier)})`);
      // A refused launch usually leaves a system alert saying why, which beats the bare refusal.
      if (!result.ok) {
        await wait(300);
        const outcome = await page.evaluate(LAUNCH_OUTCOME, [app.bundleIdentifier, since]).catch(() => null);
        if (outcome?.state === "alert" && outcome.text !== staleAlert) throw new Error(`${app.displayName} stopped on a system alert: "${outcome.text}"`);
        throw new Error(result.reason ?? `${app.displayName} did not open.`);
      }
      return confirmLaunch(page, app, since, "by route", staleAlert);
    }
    // The board ignores taps while it animates in, so wait for it the way a person would.
    await waitSettled(page, 10_000).catch(() => {});
    let icon;
    try { icon = await locate(page, { control: "app-icon", label: app.displayName }); }
    catch { throw new Error(`No Webspring icon for ${app.displayName} is visible; use via: "route" or open its folder first.`); }
    await page.tap(icon.point.x, icon.point.y);
    return confirmLaunch(page, app, since, "from its icon", staleAlert);
  },
  async navigate(session, step) {
    const base = new URL(session.url);
    const dest = new URL(step.path, base);
    if (!/^https?:$/iu.test(dest.protocol) || dest.origin !== base.origin) {
      throw new Error(`navigate path ${step.path} must stay on origin ${base.origin}.`);
    }
    await session.page.goto(dest.href);
    return `navigated to ${step.path}`;
  },
  async tap(session, step) {
    const found = await locate(session.page, step.target);
    await session.page.tap(found.point.x, found.point.y);
    return found.count > 1 ? `tapped the first of ${found.count} matches` : "tapped";
  },
  async longPress(session, step) {
    const found = await locate(session.page, step.target);
    await session.page.longPress(found.point.x, found.point.y, step.ms ?? 600);
    return "long-pressed";
  },
  async type(session, step) {
    if (step.target) await STEPS.tap(session, step);
    await session.page.type(step.text);
    return `typed ${step.text.length} characters`;
  },
  async key(session, step) { await session.page.key(step.name); return `pressed ${step.name}`; },
  async scroll(session, step) {
    const found = await locate(session.page, step.target);
    await session.page.wheel(found.point.x, found.point.y, step.by?.x ?? 0, step.by?.y ?? 0);
    return "scrolled";
  },
  async overscroll(session, step) {
    const { page } = session;
    const edge = step.edge ?? "top";
    const distance = step.distance ?? 120;
    await locate(page, step.target);
    await scrollToEdge(page, step.target, edge);
    const { rect } = await locate(page, step.target);
    const x = rect.x + rect.width / 2;
    if (!page.touch) {
      for (let i = 0; i < 4; i++) await page.wheel(x, rect.y + rect.height / 2, 0, (edge === "top" ? -1 : 1) * distance / 2);
      return step.hold ? "over-scrolled with the wheel (a held pull needs a touch profile)" : "over-scrolled with the wheel";
    }
    const startY = edge === "top" ? rect.y + Math.min(40, rect.height / 4) : rect.y + rect.height - Math.min(40, rect.height / 4);
    const endY = edge === "top" ? startY + distance : startY - distance;
    await page.drag({ x, y: startY }, { x, y: endY }, { steps: 14, durationMs: 280, hold: Boolean(step.hold) });
    return step.hold ? "pulling; released by the next step" : "over-scrolled";
  },
  async swipe(session, step) {
    const { page } = session;
    const found = step.target ? await locate(page, step.target) : null;
    const viewport = await page.viewport();
    const from = found?.point ?? { x: viewport.width / 2, y: viewport.height / 2 };
    const distance = step.distance ?? 200;
    const delta = { left: [-distance, 0], right: [distance, 0], up: [0, -distance], down: [0, distance] }[step.direction];
    if (!delta) throw new Error("direction must be left, right, up or down.");
    await page.drag(from, { x: from.x + delta[0], y: from.y + delta[1] }, { steps: 10, durationMs: step.durationMs ?? 200 });
    return `swiped ${step.direction}`;
  },
  async drag(session, step) {
    const { page } = session;
    const from = (await locate(page, step.from)).point;
    const to = step.to?.dx !== undefined || step.to?.dy !== undefined
      ? { x: from.x + (step.to.dx ?? 0), y: from.y + (step.to.dy ?? 0) }
      : (await locate(page, step.to)).point;
    await page.drag(from, to, { steps: step.steps ?? 16, durationMs: step.durationMs ?? 300, hold: Boolean(step.hold) });
    return "dragged";
  },
  async wait(session, step) {
    const kind = step.for ?? "settled";
    if (kind === "time") { await wait(step.ms ?? 500); return `waited ${step.ms ?? 500} ms`; }
    if (kind === "settled") { await waitSettled(session.page, step.timeoutMs ?? 15_000); return "settled"; }
    const deadline = Date.now() + (step.timeoutMs ?? 15_000);
    while (Date.now() < deadline) {
      if (await callAgent(session.page, "locate", kind).catch(() => null)) return `found ${describeTarget(kind)}`;
      await wait(150);
    }
    throw new Error(`${describeTarget(kind)} did not appear within ${step.timeoutMs ?? 15_000} ms.`);
  },
  async setColourScheme(session, step) {
    if (!session.page.emulateMedia) throw new Error("This device cannot switch colour scheme; open a new session with colourScheme.");
    await session.page.emulateMedia({ colorScheme: step.scheme });
    return `colour scheme ${step.scheme}`;
  },
  async rotate(session, step) {
    if (!session.page.setViewport) throw new Error("This device cannot be rotated from here.");
    const { width, height } = await session.page.viewport();
    const landscape = step.orientation === "landscape";
    if ((width > height) !== landscape) await session.page.setViewport({ width: height, height: width });
    return step.orientation;
  },
  async release(session) { await session.page.release(); return "released"; },
};

export const STEP_KINDS = Object.keys(STEPS);

/** Run steps in order; stop at the first failure and say what the page was still doing. */
export async function act(session, steps) {
  const results = [];
  for (const step of steps) {
    try {
      const handler = STEPS[step.act];
      if (!handler) throw new Error(`Unknown step ${step.act}. Use one of: ${STEP_KINDS.join(", ")}.`);
      // A held pull lasts until the next step, whatever it is.
      if (step.act !== "release") await session.page.release();
      results.push({ step, ok: true, detail: await handler(session, step) });
    } catch (error) {
      results.push({ step, ok: false, detail: error.message });
      return { results, pending: await pendingReport(session), environment: session.environment };
    }
  }
  return { results, environment: session.environment };
}

/** What the page is still busy with: animations, fonts, a launch, requests in flight and recent long tasks. */
export async function pendingReport(session) {
  const pending = await callAgent(session.page, "pending").catch(error => ({ unavailable: error.message }));
  return { ...pending, requests: session.page.inflight().slice(0, 20) };
}
