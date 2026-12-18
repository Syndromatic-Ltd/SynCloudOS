#!/usr/bin/env node
/* SynCloudOS — Copyright © 2026 Syndromatic Ltd. All rights reserved.
 * Designed by Kavish Krishnakumar in Manchester.
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createInstalledConsumer, runNode } from "./installed-consumer.mjs";
const repositoryRoot=resolve(import.meta.dirname,"../..");
const consumer=createInstalledConsumer(repositoryRoot,"syncloudos-mcp-consumer-");
const companion=consumer.manifest.developerMcp;
assert.equal(companion?.package,"@syndromatic/syncloudos-developer-mcp");
const archive=resolve(repositoryRoot,".artifacts/synapp-sdk",companion.archive);
const bytes=readFileSync(archive);
assert.equal(createHash("sha256").update(bytes).digest("hex"),companion.archiveSha256);
assert.equal("sha512-"+createHash("sha512").update(bytes).digest("base64"),companion.integrity);
let client;
try {
  runNode([consumer.npm,"install","--prefer-offline","--ignore-scripts","--package-lock=false",archive,"jsdom"],consumer.root);
  writeFileSync(resolve(consumer.root,"vite.config.ts"),'import { synCloudOS } from "@syndromatic/syncloudos/vite"; export default {plugins:[synCloudOS({webspringEntry:false})]};\n');
  writeFileSync(resolve(consumer.root,"tsconfig.json"),JSON.stringify({compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",jsx:"react-jsx",strict:true,skipLibCheck:true,noEmit:true},include:["src"]}));
  const server=resolve(consumer.root,"node_modules/@syndromatic/syncloudos-developer-mcp/scripts/developer-mcp/server.mjs");
  const transport=new StdioClientTransport({command:process.execPath,args:[server,"--project",consumer.root],cwd:consumer.root,stderr:"pipe"});
  let stderr="";
  transport.stderr?.on("data",chunk=>{stderr+=chunk;});
  client=new Client({name:"installed-consumer-smoke",version:"1.0.0"});
  await client.connect(transport);
  const listed=await client.listTools();
  assert.deepEqual(listed.tools.map(tool=>tool.name).sort(),["act","check","close_device","explain_error","inspect","inspect_project","list_devices","list_scenarios","look","lookup_sdk","open_device","run_scenario","scaffold","scaffold_theme","trace","validate","validate_theme"]);
  async function call(name,input={}) {
    const response=await client.callTool({name,arguments:input});
    assert(!response.isError,JSON.stringify(response));
    return response.structuredContent ?? JSON.parse(response.content[0].text);
  }
  // Playwright is an optional peer: without it, list_devices says how to add it rather than failing.
  const devices=await call("list_devices");
  assert(devices.profiles.length>0 || /playwright/u.test(devices.reason ?? ""),JSON.stringify(devices));
  assert.deepEqual((await call("list_scenarios")).scenarios,[]);
  const inspected=await call("inspect_project");
  assert.equal(inspected.sdk.version,companion.version);
  assert.equal(inspected.sdk.buildReceipt.sourceSha256,consumer.sourceSha256);
  const entries=await call("lookup_sdk");
  assert(entries.entries.includes("sdk"));
  const lookup=await call("lookup_sdk",{entry:"sdk",query:"SynWareInfo"});
  assert.equal(lookup.symbols[0].name,"SynWareInfo");
  assert(lookup.symbols[0].signature.includes("SynWareInfo"));
  assert(lookup.docs.length>0,"Installed docs must be available offline.");
  for (const dialQuery of ["Circular slider", "angle dial", "knob", "NSSlider.SliderType.circular"]) {
    const dial=await call("lookup_sdk",{query:dialQuery});
    assert.equal(dial.symbols[0]?.name,"NSESlider",`${dialQuery}: ${JSON.stringify(dial.symbols.slice(0,3))}`);
    assert.equal(dial.symbols[0]?.usage,'NSESlider sliderType="circular"');
    assert.equal(dial.symbols[0]?.galleryExample,"Wrapping angle dial");
  }
  const created=await call("scaffold",{bundleIdentifier:"org.example.hello",name:"Hello",route:"/hello"});
  // The default scaffold is class authoring: Info, index (NSEApplication), locale, test and Views/HelloView.
  assert.equal(created.createdPaths.length,5);
  assert(created.createdPaths.some(path=>path.endsWith("Contents/Views/HelloView.tsx")),JSON.stringify(created.createdPaths));
  // A host entry that mounts the scaffold, so validate's launch check starts the packed app for real.
  writeFileSync(resolve(consumer.root,"index.html"),'<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n');
  const hostEntry=(bundleIdentifier)=>'import { mountSynCloudOS } from "@syndromatic/syncloudos/browser";\nawait mountSynCloudOS({ element: document.getElementById("root")!, application: { bundleIdentifier: "'+bundleIdentifier+'" }, authentication: "disabled" });\n';
  writeFileSync(resolve(consumer.root,"src/main.tsx"),hostEntry("org.example.missing"));
  const broken=await call("validate",{typescript:false,idioms:false});
  assert.equal(broken.ok,false,JSON.stringify(broken));
  assert(broken.findings.some(finding=>finding.rule==="launch.failed" && finding.file==="src/main.tsx"),JSON.stringify(broken.findings));
  // The scaffold is not marked public; with sign-in disabled the host still opens it.
  writeFileSync(resolve(consumer.root,"src/main.tsx"),hostEntry("org.example.hello"));
  const checked=await call("validate");
  assert.equal(checked.ok,true,JSON.stringify(checked.findings));
  assert.equal(checked.typescript.ran,true);
  assert.equal(checked.typescript.exitCode,0);
  assert.equal(checked.launch.ran,true,JSON.stringify(checked.launch));
  assert.equal(checked.launch.entry,"/src/main.tsx");
  // The packed class scaffold is idiomatic: no idiom.* warnings against the real installed SDK.
  assert.equal(checked.idiomAudit.warnings,0,JSON.stringify(checked.findings));
  assert.equal(checked.idiomAudit.applications[0].classAuthoring,true);
  // A scaffolded theme is a complete bundle: it validates with zero errors, every part still listed as undrawn.
  const theme=await call("scaffold_theme",{bundleIdentifier:"com.example.independent",displayName:"Independent"});
  assert.equal(theme.createdPaths.length,3,JSON.stringify(theme));
  const themeChecked=await call("validate_theme",{path:"src/Themes/Independent.scostheme"});
  assert.equal(themeChecked.ok,true,JSON.stringify(themeChecked.errors));
  assert(themeChecked.warnings.length>0&&themeChecked.coverage.drawn===0,JSON.stringify(themeChecked.coverage));
  // The SDK's own Atmo draws every part with zero errors.
  const atmo=await call("validate_theme",{path:"node_modules/@syndromatic/syncloudos/themes/Atmo.scostheme"});
  assert.equal(atmo.ok,true,JSON.stringify(atmo.errors));
  assert.deepEqual(atmo.warnings,[],JSON.stringify(atmo.warnings.slice(0,20)));
  const view=resolve(consumer.root,"src/SynWare/Hello.app/Contents/Views/HelloView.tsx");
  const originalView=readFileSync(view,"utf8");
  writeFileSync(view,originalView+"\nconst invalidControl = <button>Save</button>;\n");
  const misuse=await call("validate",{typescript:false,launch:false});
  assert.equal(misuse.ok,false,JSON.stringify(misuse));
  assert(misuse.findings.some(item=>item.rule==="idiom.nse-controls" && item.severity==="error"));
  writeFileSync(view,originalView+"\n// syncloudos-allow idiom.nse-controls: packed opt-out acceptance\nconst nativeBridge = <button>Save</button>;\n");
  const allowed=await call("validate",{typescript:false,launch:false});
  assert.equal(allowed.ok,true,JSON.stringify(allowed));
  assert(allowed.idiomAudit.optOuts.some(item=>item.reason==="packed opt-out acceptance" && item.suppressed>0));
  // These fixtures intentionally exercise static authoring rules without executing them.
  const content='\nconst sample = <pre style={{overflow:"auto"}}><table><tbody><tr><td>42</td></tr></tbody></table></pre>;\n';
  writeFileSync(view,originalView+content);
  const staticContent=await call("validate",{typescript:false,launch:false});
  assert.equal(staticContent.ok,true,JSON.stringify(staticContent));
  assert(staticContent.findings.some(item=>item.rule==="idiom.scroll-view" && item.severity==="warning"));
  assert.equal(staticContent.idiomAudit.errors,0);
  const renderer='\nconst canvas = document.createElement("canvas"); const gl = canvas.getContext("webgl2"); const surface = <><canvas /><button>HUD</button></>;\n';
  writeFileSync(view,originalView+renderer);
  const hud=await call("validate",{typescript:false,launch:false});
  assert.equal(hud.ok,false,JSON.stringify(hud));
  assert(hud.findings.some(item=>item.rule==="idiom.nse-controls" && item.severity==="error"));
  writeFileSync(view,originalView+renderer.replace('<button>HUD</button>', '<NSEButton title="HUD" />'));
  assert.equal((await call("validate",{typescript:false,launch:false})).ok,true);
  writeFileSync(view,originalView+"\nconst handDrawnDial = <span className=\"pub-dial\"><span className=\"pub-dial-needle\" aria-hidden=\"true\" /></span>;\n");
  const dialMisuse=await call("validate",{typescript:false,launch:false});
  assert.equal(dialMisuse.ok,false,JSON.stringify(dialMisuse));
  assert(dialMisuse.findings.some(item=>item.rule==="idiom.hand-drawn-control" && item.severity==="error" && item.message.includes("NSESlider")),JSON.stringify(dialMisuse.findings));
  writeFileSync(view,originalView);
  const explained=await call("explain_error",{query:"NSE_CONTROLLER_DISPOSED"});
  assert.equal(explained.matches[0].code,"NSE_CONTROLLER_DISPOSED");
  assert.equal(stderr,"");
  process.stdout.write(JSON.stringify({ok:true,sdkVersion:companion.version,tools:listed.tools.map(tool=>tool.name),archive:companion.archive,checks:["independent SDK tgz install","independent MCP tgz install","stdio listTools","inspect_project receipt","lookup_sdk installed declarations and docs","scaffold -> validate including tsc --noEmit and a jsdom launch","explain_error canonical code","list_devices without the optional Playwright peer","list_scenarios","custom theme scaffold and validation","authoring error fails validate","reasoned inline opt-out","static content tables and overflow warnings pass","renderer surfaces retain HUD control checks"]},null,2)+"\n");
} finally {
  await client?.close();
  rmSync(consumer.root,{recursive:true,force:true});
}
