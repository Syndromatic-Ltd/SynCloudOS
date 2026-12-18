#!/usr/bin/env node
/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// A stand-in adb for tests: devices, forwards and reverses live in the JSON file SYNCLOUDOS_FAKE_ADB_STATE names.
import { readFileSync, writeFileSync } from "node:fs";

const statePath = process.env.SYNCLOUDOS_FAKE_ADB_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
let args = process.argv.slice(2);
let serial = null;
if (args[0] === "-s") { serial = args[1]; args = args.slice(2); }
state.calls.push([serial, ...args].filter(Boolean).join(" "));
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const [command, ...rest] = args;

if (command === "devices") {
  process.stdout.write("List of devices attached\n" + state.devices.map(device => `${device.serial}\t${device.state} usb:1-1 product:x model:${device.model} device:y transport_id:1`).join("\n") + "\n\n");
} else if (command === "forward" && rest[0] === "--remove") {
  state.forwards = state.forwards.filter(entry => entry !== rest[1]);
} else if (command === "forward") {
  state.forwards.push(`tcp:${state.cdpPort}`);
  process.stdout.write(`${state.cdpPort}\n`);
} else if (command === "reverse" && rest[0] === "--remove") {
  state.reverses = state.reverses.filter(entry => entry !== rest[1]);
} else if (command === "reverse") {
  state.reverses.push(rest[0]);
} else if (command === "shell" && rest[0] === "getprop") {
  process.stdout.write(rest[1] === "ro.build.version.release" ? "15\n" : "\n");
} else if (command === "shell") {
  process.stdout.write("Starting: Intent { act=android.intent.action.VIEW }\n");
} else {
  process.stderr.write(`fake adb: unknown command ${args.join(" ")}\n`);
  process.exitCode = 1;
}
save();
