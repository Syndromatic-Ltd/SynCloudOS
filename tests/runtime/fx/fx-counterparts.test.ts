import { readFileSync } from "node:fs";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import * as Bluetooth from "../../../src/FX/BluetoothFX/public";
import * as Contacts from "../../../src/FX/ContactsFX/public";
import * as Dispatch from "../../../src/FX/DispatchFX/public";
import * as Network from "../../../src/FX/NetworkFX/public";
import * as NFC from "../../../src/FX/NFCFX/public";
import * as Pass from "../../../src/FX/PassFX/public";
import * as Speech from "../../../src/FX/SpeechFX/public";
import * as XR from "../../../src/FX/XRFX/public";
import { appkitCounterpartFor } from "../../../scripts/developer-mcp/lookup.mjs";
import { synWareSdkEntries } from "../../../scripts/synware/sdk-entries.mjs";
import { assertFxPackageExports, assertReviewedPackageFiles, requiredFxFamilies } from "../../../scripts/synware/sdk-package-manifest.mjs";

const entries = [
  "src/FX/BluetoothFX/public.ts",
  "src/FX/ContactsFX/public.ts",
  "src/FX/DispatchFX/public.ts",
  "src/FX/NetworkFX/public.ts",
  "src/FX/NFCFX/public.ts",
  "src/FX/PassFX/public.ts",
  "src/FX/SpeechFX/public.ts",
  "src/FX/XRFX/public.ts",
] as const;

let mapping: any;
let program: ts.Program;
let checker: ts.TypeChecker;

const exportsOf = (entry: string) => {
  const file = program.getSourceFile(entry)!;
  return checker.getExportsOfModule(checker.getSymbolAtLocation(file)!).map(symbol => symbol.name).sort();
};

beforeAll(() => {
  mapping = JSON.parse(readFileSync("docs/framework/appkit-counterparts.json", "utf8"));
  program = ts.createProgram([...entries], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, skipLibCheck: true });
  checker = program.getTypeChecker();
});

describe("FX Apple counterpart mappings (single shared TS program)", () => {
  it("BluetoothFX", () => {
    const names = ["Manager", "ManagerState", "ManagerAuthorization", "CentralManager", "CentralManagerDelegate", "Peripheral", "PeripheralState", "PeripheralDelegate", "Attribute", "Service", "Characteristic", "CharacteristicProperties", "CharacteristicWriteType", "Descriptor", "UUID", "Error"];
    expect(Object.keys(Bluetooth).sort()).toEqual(names.filter(name => !name.endsWith("Delegate")).map(name => `BTFX${name}`).sort());
    for (const name of names) expect(appkitCounterpartFor(`BTFX${name}`, mapping)).toBe(`CB${name}`);
    expect(appkitCounterpartFor("NSEUUID", mapping)).toBe("NSUUID");
    expect(exportsOf("src/FX/BluetoothFX/public.ts")).toEqual(names.map(name => `BTFX${name}`).sort());
  });

  it("ContactsFX", () => {
    const counterparts = {
      CNFXContactStore: "CNContactStore", CNFXContact: "CNContact", CNFXMutableContact: "CNMutableContact",
      CNFXContactPickerViewController: "CNContactPickerViewController", CNFXLabeledValue: "CNLabeledValue",
      CNFXPhoneNumber: "CNPhoneNumber", CNFXPostalAddress: "CNPostalAddress", CNFXContactFormatter: "CNContactFormatter",
      CNFXContactFetchRequest: "CNContactFetchRequest", CNFXError: "CNError", CNFXAuthorizationStatus: "CNAuthorizationStatus",
      CNFXEntityType: "CNEntityType", CNFXContactType: "CNContactType", CNFXContactFormatterStyle: "CNContactFormatterStyle",
      CNFXContactSortOrder: "CNContactSortOrder", CNFXContactPickerDelegate: "CNContactPickerDelegate",
      CNFXKeyDescriptor: "CNKeyDescriptor", CNFXContactIdentifierKey: "CNContactIdentifierKey",
      CNFXContactTypeKey: "CNContactTypeKey", CNFXContactGivenNameKey: "CNContactGivenNameKey",
      CNFXContactFamilyNameKey: "CNContactFamilyNameKey", CNFXContactOrganizationNameKey: "CNContactOrganizationNameKey",
      CNFXContactEmailAddressesKey: "CNContactEmailAddressesKey", CNFXContactPhoneNumbersKey: "CNContactPhoneNumbersKey",
      CNFXContactPostalAddressesKey: "CNContactPostalAddressesKey", CNFXLabelHome: "CNLabelHome",
      CNFXLabelWork: "CNLabelWork", CNFXLabelOther: "CNLabelOther", CNFXLabelPhoneNumberMobile: "CNLabelPhoneNumberMobile",
      CNFXLabelPhoneNumberiPhone: "CNLabelPhoneNumberiPhone", CNFXLabelPhoneNumberMain: "CNLabelPhoneNumberMain",
      CNFXLabelPhoneNumberHomeFax: "CNLabelPhoneNumberHomeFax", CNFXLabelPhoneNumberWorkFax: "CNLabelPhoneNumberWorkFax",
      CNFXLabelPhoneNumberOtherFax: "CNLabelPhoneNumberOtherFax", CNFXLabelPhoneNumberPager: "CNLabelPhoneNumberPager",
    };
    expect(Object.keys(Contacts).sort()).toEqual(Object.keys(counterparts).filter(name => !name.endsWith("Delegate") && !name.endsWith("Descriptor")).sort());
    for (const [name, apple] of Object.entries(counterparts)) expect(appkitCounterpartFor(name, mapping)).toBe(apple);
    expect(exportsOf("src/FX/ContactsFX/public.ts")).toEqual(Object.keys(counterparts).sort());
  });

  it("NetworkFX", () => {
    const counterparts = { NWFXPathMonitor: "NWPathMonitor", NWFXPath: "NWPath", NWFXInterface: "NWInterface", NWFXPathStatus: "NWPath.Status", NWFXPathUnsatisfiedReason: "NWPath.UnsatisfiedReason", NWFXInterfaceType: "NWInterface.InterfaceType", NWFXError: "NWError" };
    expect(Object.keys(Network).sort()).toEqual(Object.keys(counterparts).sort());
    for (const [name, apple] of Object.entries(counterparts)) expect(appkitCounterpartFor(name, mapping)).toBe(apple);
    expect(exportsOf("src/FX/NetworkFX/public.ts")).toEqual(Object.keys(counterparts).sort());
    for (const cases of [Network.NWFXPathStatus, Network.NWFXInterfaceType, Network.NWFXPathUnsatisfiedReason]) expect(Object.isFrozen(cases)).toBe(true);
    expect(Object.values(Network.NWFXPathStatus)).toEqual(["satisfied", "unsatisfied", "requiresConnection"]);
    expect(Object.values(Network.NWFXPathUnsatisfiedReason)).toEqual(["notAvailable", "cellularDenied", "wifiDenied", "localNetworkDenied", "vpnInactive"]);
    expect(Object.values(Network.NWFXInterfaceType)).toEqual(["other", "wifi", "cellular", "wiredEthernet", "loopback"]);
    for (const caseName of ["posix", "dns", "tls", "wifiAware"] as const) {
      const error = Network.NWFXError[caseName](13);
      expect(error).toBeInstanceOf(Network.NWFXError);
      expect(error.code).toBe(caseName);
      expect(error.error).toBe(13);
    }
  });

  it("NFCFX", () => {
    const names = ["ReaderSession", "NDEFReaderSession", "NDEFReaderSessionDelegate", "NDEFTag", "NDEFStatus", "NDEFMessage", "NDEFPayload", "TypeNameFormat", "ReaderError"];
    expect(Object.keys(NFC).sort()).toEqual(names.filter(name => !["NDEFReaderSessionDelegate", "NDEFTag"].includes(name)).map(name => `NFX${name}`).sort());
    for (const name of names) expect(appkitCounterpartFor(`NFX${name}`, mapping)).toBe(`NFC${name}`);
    expect(exportsOf("src/FX/NFCFX/public.ts")).toEqual(names.map(name => `NFX${name}`).sort());
  });

  it("PassFX", () => {
    const names = ["PaymentRequest", "PaymentSummaryItem", "PaymentSummaryItemType", "PaymentNetwork", "MerchantCapability", "ContactField", "ShippingMethod", "PaymentAuthorizationController", "PaymentAuthorizationControllerDelegate", "Payment", "PaymentToken", "PaymentMethod", "PaymentMethodType", "Contact", "PaymentAuthorizationResult", "PaymentAuthorizationStatus", "Error"];
    expect(Object.keys(Pass).sort()).toEqual(names.filter(name => !name.endsWith("Delegate")).map(name => `PKFX${name}`).sort());
    for (const name of names) expect(appkitCounterpartFor(`PKFX${name}`, mapping)).toBe(name === "Error" ? "PKPassKitError" : `PK${name}`);
    expect(appkitCounterpartFor("NSEPersonNameComponents", mapping)).toBe("NSPersonNameComponents");
    expect(mapping.frameworkCounterparts.PKFXPaymentButton).toBeUndefined();
    expect(exportsOf("src/FX/PassFX/public.ts")).toEqual(names.map(name => `PKFX${name}`).sort());
  });

  it("SpeechFX", () => {
    const counterparts = { SPFXSpeechRecognizer: "SFSpeechRecognizer", SPFXSpeechRecognizerDelegate: "SFSpeechRecognizerDelegate", SPFXSpeechRecognizerAuthorizationStatus: "SFSpeechRecognizerAuthorizationStatus", SPFXSpeechRecognitionRequest: "SFSpeechRecognitionRequest", SPFXSpeechAudioBufferRecognitionRequest: "SFSpeechAudioBufferRecognitionRequest", SPFXSpeechURLRecognitionRequest: "SFSpeechURLRecognitionRequest", SPFXSpeechRecognitionTask: "SFSpeechRecognitionTask", SPFXSpeechRecognitionTaskState: "SFSpeechRecognitionTaskState", SPFXSpeechRecognitionTaskHint: "SFSpeechRecognitionTaskHint", SPFXSpeechRecognitionTaskDelegate: "SFSpeechRecognitionTaskDelegate", SPFXSpeechRecognitionResult: "SFSpeechRecognitionResult", SPFXTranscription: "SFTranscription", SPFXTranscriptionSegment: "SFTranscriptionSegment", SPFXError: "NSError" };
    expect(Object.keys(Speech).sort()).toEqual(Object.keys(counterparts).filter(name => !name.endsWith("Delegate")).sort());
    for (const [name, apple] of Object.entries(counterparts)) expect(appkitCounterpartFor(name, mapping)).toBe(apple);
    expect(exportsOf("src/FX/SpeechFX/public.ts")).toEqual(Object.keys(counterparts).sort());
    for (const cases of [Speech.SPFXSpeechRecognizerAuthorizationStatus, Speech.SPFXSpeechRecognitionTaskState, Speech.SPFXSpeechRecognitionTaskHint]) expect(Object.isFrozen(cases)).toBe(true);
  });

  it("XRFX", () => {
    const names = {
      XRFXSession: "ARSession", XRFXSessionDelegate: "ARSessionDelegate", XRFXConfiguration: "ARConfiguration",
      XRFXWorldTrackingConfiguration: "ARWorldTrackingConfiguration", XRFXOrientationTrackingConfiguration: "AROrientationTrackingConfiguration",
      XRFXWorldAlignment: "ARConfiguration.WorldAlignment", XRFXSessionRunOptions: "ARSession.RunOptions",
      XRFXFrame: "ARFrame", XRFXCamera: "ARCamera", XRFXTrackingState: "ARCamera.TrackingState",
      XRFXTrackingStateReason: "ARCamera.TrackingState.Reason", XRFXAnchor: "ARAnchor",
      XRFXRaycastQuery: "ARRaycastQuery", XRFXRaycastTarget: "ARRaycastQuery.Target",
      XRFXRaycastTargetAlignment: "ARRaycastQuery.TargetAlignment", XRFXRaycastResult: "ARRaycastResult", XRFXError: "ARError",
    };
    expect(Object.keys(XR).sort()).toEqual(Object.keys(names).filter(name => !name.endsWith("Delegate")).sort());
    for (const [name, counterpart] of Object.entries(names)) expect(appkitCounterpartFor(name, mapping)).toBe(counterpart);
    expect(exportsOf("src/FX/XRFX/public.ts")).toEqual(Object.keys(names).sort());
  });

  it("DispatchFX & Authorisation counterparts", () => {
    const dispatchValues = {
      DFXTime: "DispatchTime", DFXWallTime: "DispatchWallTime", DFXTimeInterval: "DispatchTimeInterval",
      DFXTimeoutResult: "DispatchTimeoutResult", DFXQoS: "DispatchQoS", DFXQoSClass: "DispatchQoS.QoSClass",
      DFXQueueAttributes: "DispatchQueue.Attributes", DFXQueueAutoreleaseFrequency: "DispatchQueue.AutoreleaseFrequency",
      DFXWorkItemFlags: "DispatchWorkItemFlags", DFXSpecificKey: "DispatchSpecificKey",
      DFXSourceTimerFlags: "DispatchSource.TimerFlags", DFXSourceMemoryPressureEvent: "DispatchSource.MemoryPressureEvent",
      DFXObject: "DispatchObject", DFXQueue: "DispatchQueue", DFXPredicate: "DispatchPredicate", dispatchPrecondition: "dispatchPrecondition",
      DFXWorkItem: "DispatchWorkItem", DFXGroup: "DispatchGroup", DFXSemaphore: "DispatchSemaphore", DFXSource: "DispatchSource",
    };
    const dispatchProtocols = {
      DFXSourceProtocol: "DispatchSourceProtocol", DFXSourceTimer: "DispatchSourceTimer",
      DFXSourceUserDataAdd: "DispatchSourceUserDataAdd", DFXSourceUserDataOr: "DispatchSourceUserDataOr",
      DFXSourceUserDataReplace: "DispatchSourceUserDataReplace", DFXSourceMemoryPressure: "DispatchSourceMemoryPressure",
    };
    const dispatchAll = { ...dispatchValues, ...dispatchProtocols };
    expect(Object.keys(Dispatch).sort()).toEqual(Object.keys(dispatchValues).sort());
    for (const [name, apple] of Object.entries(dispatchAll)) expect(appkitCounterpartFor(name, mapping), name).toBe(apple);
    expect(exportsOf("src/FX/DispatchFX/public.ts")).toEqual(Object.keys(dispatchAll).sort());
    expect(synWareSdkEntries["fx/dispatch"]).toBe("src/FX/DispatchFX/public.ts");
    expect(requiredFxFamilies).toContain("dispatch");
    const exportsMap = Object.fromEntries(requiredFxFamilies.map(family => [`./fx/${family}`, { types: `./fx/${family}.d.ts`, import: `./fx/${family}.js` }]));
    exportsMap["./fx/video/webm"] = { types: "./fx/video/webm.d.ts", import: "./fx/video/webm.js" };
    expect(() => assertFxPackageExports(exportsMap)).not.toThrow();
    expect(() => assertReviewedPackageFiles(["fx/dispatch.js", "fx/dispatch.js.map", "fx/dispatch.d.ts"])).not.toThrow();
    for (const file of ["fx/dispatch.css", "fx/dispatch/private.js", "fx/dispatch/systemBinding.js"]) expect(() => assertReviewedPackageFiles([file])).toThrow();
    for (const name of [
      "ASAuthorization", "ASAuthorizationController", "ASAuthorizationControllerDelegate", "ASAuthorizationError",
      "ASAuthorizationPlatformPublicKeyCredentialProvider", "ASAuthorizationPlatformPublicKeyCredentialRegistrationRequest",
      "ASAuthorizationPlatformPublicKeyCredentialAssertionRequest", "ASAuthorizationPlatformPublicKeyCredentialRegistration",
      "ASAuthorizationPlatformPublicKeyCredentialAssertion",
    ]) expect(appkitCounterpartFor(name, mapping)).toBe(name);
    expect(appkitCounterpartFor("SCAuthorization", mapping)).toBe("Authorization Services");
    expect(appkitCounterpartFor("PrivacyStore", mapping)).toMatchObject({ none: expect.stringContaining("private") });
    expect(mapping.members["SCAuthorization.copyRights"]).toBe("AuthorizationCopyRights");
  });
});
