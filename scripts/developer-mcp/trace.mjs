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
      const end = marks.find(mark => mark.name === to && mark.time >= start.time);
      const app = start.detail?.appId ? ` ${start.detail.appId}` : "";
      phases.push({ label: `${label}${app}`, start: start.time, end: end?.time ?? Infinity });
    }
  }
  return phases;
}

/** Turns a raw recording into what an agent needs: dropped frames, and which long task landed during what. */
export function summariseTrace(name, raw, environment) {
  const frames = raw.frames;
  const intervals = frames.slice(1).map((time, index) => time - frames[index]);
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 16.7;
  let dropped = 0;
  for (const interval of intervals) if (interval > median * 1.5) dropped += Math.max(1, Math.round(interval / median) - 1);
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
  const longestFrameMs = intervals.length ? round(Math.max(...intervals)) : 0;
  const approximations = [...(environment.approximations ?? [])];
  if (!raw.longTaskTiming) approximations.push("WebKit has no long-task timing; frame gaps stand in for it");
  const worst = longTasks.find(task => task.during.length) ?? longTasks[0];
  const where = worst?.scripts[0]?.function ? ` in ${worst.scripts[0].function}` : "";
  const headline = worst
    ? `${worst.duration} ms task${where}${worst.during.length ? ` during ${worst.during[0]}` : ""}; ${dropped} frames dropped of ${frames.length}`
    : `${dropped} frames dropped of ${frames.length}; longest frame ${longestFrameMs} ms`;
  return {
    name, durationMs: Math.round(raw.stoppedAt - raw.startedAt), frames: frames.length, droppedFrames: dropped, longestFrameMs,
    medianFrameMs: round(median), longTasks,
    animations: raw.animations.map(animation => ({ target: animation.label, start: Math.round(animation.start - base), end: Math.round(animation.end - base) })),
    marks: raw.marks.slice(0, 100).map(mark => ({ name: mark.name, time: Math.round(mark.time - base), detail: mark.detail })),
    layoutShift: round(raw.layoutShift * 1000) / 1000, resources: raw.resources,
    timing: environment.kind === "device" ? "real" : "relative-only", approximations, headline,
  };
}

/** Start or stop a named recording on the session's page. */
export async function trace(session, { action, name = "trace" }) {
  if (action === "start") {
    await callAgent(session.page, "traceStart", name);
    session.traces.set(name, Date.now());
    return { started: name, environment: session.environment };
  }
  if (!session.traces.has(name)) throw new Error(`No trace named ${name} is running.`);
  session.traces.delete(name);
  const raw = await callAgent(session.page, "traceStop", name);
  if (!raw) throw new Error(`The page reloaded during trace ${name}, so its recording was lost. Start it again after the navigation.`);
  return summariseTrace(name, raw, session.environment);
}
