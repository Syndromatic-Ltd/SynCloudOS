/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { callAgent } from "./observe.mjs";

const round = value => Math.round(value * 10) / 10;
const PHASES = [
  ["syncloudos:launch:requested", "syncloudos:launch:staged", "launch staging"],
  ["syncloudos:launch:staged", "syncloudos:launch:presented", "launch opening"],
  ["syncloudos:launch:requested", "syncloudos:launch:presented", "launch"],
  ["syncloudos:page-curl:draw-start", "syncloudos:page-curl:draw-end", "page drawing"],
];

/** Phases between the framework's marks, such as a launch from request to presented. */
function phasesFrom(marks) {
  const phases = [];
  for (const [from, to, label] of PHASES) {
    for (const start of marks.filter(mark => mark.name === from)) {
      const appId = start.detail?.appId;
      const end = marks.find(mark => mark.name === to && mark.time >= start.time && (!appId || !mark.detail?.appId || mark.detail.appId === appId));
      const app = appId ? ` ${appId}` : "";
      phases.push({ label: `${label}${app}`, start: start.time, end: end?.time ?? Infinity });
    }
  }
  return phases;
}

const percentile = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0;

function diffCdpMetrics(before, after) {
  if (!before || !after) return undefined;
  const delta = key => (after[key] !== undefined && before[key] !== undefined ? after[key] - before[key] : undefined);
  const ms = key => { const v = delta(key); return v === undefined ? undefined : round(v * 1000); };
  return {
    recalcStyleCount: delta("RecalcStyleCount"),
    recalcStyleMs: ms("RecalcStyleDuration"),
    layoutCount: delta("LayoutCount"),
    layoutMs: ms("LayoutDuration"),
    scriptMs: ms("ScriptDuration"),
    taskMs: ms("TaskDuration"),
    jsHeapUsedMB: after.JSHeapUsedSize !== undefined ? round(after.JSHeapUsedSize / (1024 * 1024)) : undefined,
    jsHeapDeltaMB: delta("JSHeapUsedSize") !== undefined ? round(delta("JSHeapUsedSize") / (1024 * 1024)) : undefined,
    nodes: after.Nodes,
    jsEventListeners: after.JSEventListeners,
  };
}

/** Turns a raw recording into what an agent needs: dropped frames, CDP style/layout metrics, and which long task landed during what. */
export function summariseTrace(name, raw, environment, cdpMetrics) {
  const frames = raw.frames;
  const durationMs = Math.max(0, raw.stoppedAt - raw.startedAt);
  const intervals = frames.slice(1).map((time, index) => time - frames[index]);
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 16.7;
  // Use the lower-tail refresh cadence clamped to [8.33, 16.67] ms so sustained 20-30 fps jank never hides behind a slow median.
  const p10 = sorted.length ? percentile(sorted, 0.1) : 16.67;
  const cadence = Math.max(8.33, Math.min(16.67, p10));
  let dropped = 0;
  let jankFrames16ms = 0;
  let jankFrames50ms = 0;
  for (const interval of intervals) {
    if (interval > cadence * 1.5) dropped += Math.max(1, Math.round(interval / cadence) - 1);
    if (interval > 20) jankFrames16ms += 1;
    if (interval > 50) jankFrames50ms += 1;
  }
  const windows = [...raw.animations.map(animation => ({ label: animation.label, start: animation.start, end: animation.end })), ...phasesFrom(raw.marks)];
  const during = (start, end) => windows.filter(window => window.start <= end && window.end >= start).map(window => window.label);
  const base = raw.startedAt;
  const longTasks = raw.longTasks.map(task => {
    const scripts = raw.frameTiming
      .filter(frame => frame.start <= task.start + task.duration && frame.start + frame.duration >= task.start)
      .flatMap(frame => frame.scripts)
      .filter(script => script.duration >= 5)
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 3)
      .map(script => ({ source: script.source, function: script.function, duration: Math.round(script.duration) }));
    return { start: Math.round(task.start - base), duration: Math.round(task.duration), scripts, during: during(task.start, task.start + task.duration) };
  }).sort((a, b) => b.duration - a.duration).slice(0, 20);
  // A completely frozen main thread produces <2 rAF callbacks; report the full freeze duration instead of 0.
  const longestFrameMs = intervals.length ? round(Math.max(...intervals)) : (durationMs > 34 ? round(durationMs) : 0);
  if (!intervals.length && durationMs > cadence * 1.5) dropped = Math.max(1, Math.round(durationMs / cadence) - 1);
  const effectiveFps = durationMs > 0 && frames.length > 1 ? round(((frames.length - 1) * 1000) / durationMs) : 0;
  const approximations = [...(environment.approximations ?? [])];
  if (!raw.longTaskTiming) approximations.push("WebKit has no long-task timing; frame gaps stand in for it");
  const worst = longTasks.find(task => task.during.length) ?? longTasks[0];
  const where = worst?.scripts[0]?.function ? ` in ${worst.scripts[0].function}` : "";
  const headline = worst
    ? `${worst.duration} ms task${where}${worst.during.length ? ` during ${worst.during[0]}` : ""}; ${dropped} frames dropped of ${frames.length}`
    : `${dropped} frames dropped of ${frames.length}; longest frame ${longestFrameMs} ms`;
  return {
    name, durationMs: Math.round(durationMs), frames: frames.length, droppedFrames: dropped, longestFrameMs,
    medianFrameMs: round(median), p95FrameMs: round(percentile(sorted, 0.95)), p99FrameMs: round(percentile(sorted, 0.99)),
    effectiveFps, jankFrames16ms, jankFrames50ms, longTasks,
    animations: raw.animations.map(animation => ({ target: animation.label, start: Math.round(animation.start - base), end: Math.round(animation.end - base) })),
    marks: raw.marks.slice(0, 100).map(mark => ({ name: mark.name, time: Math.round(mark.time - base), detail: mark.detail })),
    layoutShift: round(raw.layoutShift * 1000) / 1000,
    ...(raw.layoutShiftSources?.length ? { layoutShiftSources: raw.layoutShiftSources } : {}),
    resources: raw.resources,
    ...(raw.resourceTimings?.length ? { resourceTimings: raw.resourceTimings } : {}),
    ...(cdpMetrics ? { cdpMetrics } : {}),
    timing: environment.kind === "device" ? "real" : "relative-only", approximations, headline,
  };
}

/** Start or stop a named recording on the session's page. */
export async function trace(session, { action, name = "trace" }) {
  if (action === "start") {
    const beforeMetrics = await session.page.performanceMetrics?.().catch(() => null);
    await callAgent(session.page, "traceStart", name);
    session.traces.set(name, { startedAt: Date.now(), beforeMetrics });
    return { started: name, environment: session.environment };
  }
  if (!session.traces.has(name)) throw new Error(`No trace named ${name} is running.`);
  const record = session.traces.get(name);
  session.traces.delete(name);
  const raw = await callAgent(session.page, "traceStop", name);
  const afterMetrics = await session.page.performanceMetrics?.().catch(() => null);
  if (!raw) throw new Error(`The page reloaded during trace ${name}, so its recording was lost. Start it again after the navigation.`);
  const cdpMetrics = diffCdpMetrics(record?.beforeMetrics, afterMetrics);
  return summariseTrace(name, raw, session.environment, cdpMetrics);
}
