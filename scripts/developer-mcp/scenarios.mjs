/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { closeSession, getSession, listDevices, openSession, releaseSessionPools, retainSessionPools } from "./sessions.mjs";
import { act, pendingReport } from "./act.mjs";
import { check } from "./rules.mjs";
import { locate, look } from "./observe.mjs";
import { trace } from "./trace.mjs";

const KINDS = ["act", "look", "check", "trace", "expect"];
const DEFAULT_DEVICES = ["android", "iphone", "android:inApp"];
const INLINE_IMAGE_LIMIT = 4;
const schema = JSON.parse(readFileSync(new URL("./scenario.schema.json", import.meta.url), "utf8"));
const validator = new (Ajv2020.default ?? Ajv2020)({ allErrors: true, strict: false }).compile(schema);

function validate(scenario) {
  const errors = [];
  for (const [index, step] of (Array.isArray(scenario?.steps) ? scenario.steps : []).entries()) {
    const kinds = KINDS.filter(kind => step && kind in step);
    if (kinds.length !== 1) errors.push(`Step ${index} must have exactly one of ${KINDS.join(", ")}; it has ${kinds.length ? kinds.join(" and ") : "none"}.`);
  }
  if (!validator(scenario)) {
    for (const error of validator.errors) if (error.keyword !== "oneOf" || !/\/steps\/\d+$/u.test(error.instancePath)) errors.push(`${error.instancePath || "scenario"} ${error.message}.`);
  }
  return errors;
}

function load(projectRoot) {
  const directory = resolve(projectRoot, "scenarios");
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(file => file.endsWith(".scenario.json")).sort().map(file => {
    const path = resolve(directory, file);
    let scenario = null, errors;
    try { scenario = JSON.parse(readFileSync(path, "utf8")); errors = validate(scenario); }
    catch (error) { errors = [`Not JSON: ${error.message}`]; }
    return { file: `scenarios/${file}`, scenario, errors };
  });
}

/** The project's saved scenarios under scenarios/*.scenario.json, with any schema errors. */
export async function listScenarios({ projectRoot = process.cwd() } = {}) {
  return load(projectRoot).map(({ file, scenario, errors }) => ({
    name: scenario?.name ?? file, description: scenario?.description ?? "", file,
    devices: scenario?.devices ?? DEFAULT_DEVICES, steps: scenario?.steps?.length ?? 0, ...(errors.length ? { errors } : {}),
  }));
}

const TIMING_BUDGETS = ["droppedFrames", "longestFrameMs"];

function evaluateExpectation(expectation, state) {
  if (expectation.findings) {
    const errors = state.findings.filter(finding => finding.severity === "error").length;
    return errors <= expectation.findings.max
      ? { status: "pass", detail: `${errors} error findings` }
      : { status: "fail", detail: `${errors} error findings, more than ${expectation.findings.max}` };
  }
  if (expectation.trace) {
    const summary = state.traces.get(expectation.trace);
    if (!summary) return { status: "fail", detail: `No stopped trace named ${expectation.trace}.` };
    const missing = (expectation.marksAbsent ?? []).filter(name => summary.marks.some(mark => mark.name === name));
    if (missing.length) return { status: "fail", detail: `Marks present: ${missing.join(", ")}.` };
    const budgets = TIMING_BUDGETS.filter(key => expectation[key]);
    if (!budgets.length) return { status: "pass", detail: "marks as expected" };
    // A desktop CPU says little about a phone, so an emulated timing never passes a budget.
    if (summary.timing !== "real") return { status: "not-measured-on-phone", detail: `${budgets.map(key => `${key} ${summary[key]}`).join(", ")} (emulated)` };
    const over = budgets.filter(key => summary[key] > expectation[key].max);
    return over.length
      ? { status: "fail", detail: over.map(key => `${key} ${summary[key]} over ${expectation[key].max}`).join(", ") }
      : { status: "pass", detail: budgets.map(key => `${key} ${summary[key]}`).join(", ") };
  }
  return null;
}

async function runOnDevice(projectRoot, scenario, device) {
  const run = { scenario: scenario.name, device, ok: true, steps: 0, findings: [], traces: {}, expectations: [], images: [] };
  const state = { findings: run.findings, traces: new Map(), lastImage: null };
  let sessionId;
  try {
    const { path, ...session } = scenario.session ?? {};
    // A real iPhone cannot reach this computer's loopback, so its dev server is served on the LAN.
    const exposure = /^iphone:/u.test(device) && !device.endsWith(":inApp") ? { exposure: "lan" } : {};
    ({ sessionId } = await openSession({ projectRoot, ...session, ...exposure, profile: device }));
    const live = getSession(sessionId);
    run.environment = live.environment;
    if (path) await live.page.goto(new URL(path, live.url).href);
    for (const [index, step] of scenario.steps.entries()) {
      const fail = async detail => {
        run.ok = false;
        run.stoppedAt = index;
        run.error = detail;
        run.pending = await pendingReport(live).catch(() => undefined);
      };
      if (step.act) {
        const result = await act(live, [step]);
        if (!result.results[0].ok) { await fail(result.results[0].detail); break; }
      } else if (step.look !== undefined) {
        const shot = await look(live, { name: step.look, outline: step.outline });
        run.images.push(shot.path);
        state.lastImage = { path: shot.path, data: shot.image.data, mimeType: shot.image.mimeType };
      } else if (step.check) {
        const result = await check(live, step.check);
        run.findings.push(...result.findings.map(finding => ({ ...finding, step: index })));
      } else if (step.trace) {
        const name = step.trace === "start" || step.trace === "stop" ? "trace" : step.trace.start ?? step.trace.stop;
        if (step.trace === "start" || step.trace.start) await trace(live, { action: "start", name });
        else {
          const summary = await trace(live, { action: "stop", name });
          state.traces.set(name, summary);
          run.traces[name] = summary;
        }
      } else if (step.expect) {
        const { exists, ...rest } = step.expect;
        if (exists) {
          try { await locate(live.page, exists); run.expectations.push({ expect: step.expect, status: "pass", detail: "found" }); }
          catch (error) { run.expectations.push({ expect: step.expect, status: "fail", detail: error.message }); }
        } else {
          const outcome = evaluateExpectation(rest, state);
          if (outcome) run.expectations.push({ expect: step.expect, ...outcome });
        }
      }
      run.steps = index + 1;
    }
  } catch (error) {
    run.ok = false;
    run.error = error.message;
  } finally {
    if (sessionId) await closeSession(sessionId).catch(() => {});
  }
  const hasFindingsExpectation = run.expectations.some(entry => entry.expect?.findings !== undefined);
  if (run.expectations.some(entry => entry.status === "fail") || (!hasFindingsExpectation && run.findings.some(finding => finding.severity === "error"))) run.ok = false;
  return { run, lastImage: state.lastImage };
}

/** Replay saved scenarios on each device in turn; one device failing never stops the others. */
export async function runScenario({ projectRoot = process.cwd(), names, devices } = {}) {
  const loaded = load(projectRoot);
  const chosen = names?.length ? names.map(name => {
    const found = loaded.find(entry => entry.scenario?.name === name);
    if (!found) throw new Error(`No scenario named ${name}. Scenarios: ${loaded.map(entry => entry.scenario?.name ?? entry.file).join(", ") || "none"}.`);
    return found;
  }) : loaded;
  const broken = chosen.filter(entry => entry.errors.length);
  if (broken.length) throw new Error(broken.map(entry => `${entry.file}: ${entry.errors.join(" ")}`).join("\n"));
  // A phone that is plugged in but not ready would fail every run; report it once instead.
  const found = devices ? [] : (await listDevices({ projectRoot })).connected;
  const connected = found.filter(device => device.state === "device").map(device => device.profile);
  const skipped = found.filter(device => device.state !== "device").map(device => ({ device: device.profile, reason: device.hint ?? `The phone is ${device.state}.` }));
  const runs = [];
  const inlineImages = [];
  retainSessionPools();
  try {
    for (const { scenario } of chosen) {
      for (const device of devices ?? [...(scenario.devices ?? DEFAULT_DEVICES), ...connected]) {
        const { run, lastImage } = await runOnDevice(projectRoot, scenario, device);
        runs.push(run);
        if (!run.ok && lastImage && inlineImages.length < INLINE_IMAGE_LIMIT) inlineImages.push(lastImage);
      }
    }
  } finally {
    await releaseSessionPools();
  }
  return { ok: runs.every(run => run.ok), runs, ...(skipped.length ? { skipped } : {}), inlineImages };
}
