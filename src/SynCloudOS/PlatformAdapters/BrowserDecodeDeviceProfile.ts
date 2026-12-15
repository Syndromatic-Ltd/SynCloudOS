/*
 * SynCloudOS
 * Copyright © 2026 Syndromatic Ltd. All rights reserved.
 *
 * Designed by Kavish Krishnakumar in Manchester.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but with ABSOLUTELY NO WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import type { VFXDecodeDeviceProfile } from "../../FX/VideoFX/VFXDecodeCapacity";

interface BrowserNavigatorFacts {
  readonly hardwareConcurrency?: number;
  readonly deviceMemory?: number;
  readonly userAgent?: string;
  readonly maxTouchPoints?: number;
  readonly userAgentData?: { readonly mobile?: boolean };
  readonly mediaCapabilities?: {
    decodingInfo(configuration: unknown): Promise<{ supported: boolean; smooth: boolean; powerEfficient: boolean }>;
  };
}

/** The browser's device facts for the platform's decode capacity. */
export function createBrowserDecodeDeviceProfile(browserNavigator: Navigator | null | undefined): VFXDecodeDeviceProfile {
  const facts = (browserNavigator ?? null) as BrowserNavigatorFacts | null;
  const userAgent = facts?.userAgent ?? "";
  const mobile = facts?.userAgentData?.mobile
    ?? (/Android|iPhone|iPod|Mobile/i.test(userAgent)
      // iPadOS reports a desktop Safari user agent; touch points give it away.
      || (/Macintosh/.test(userAgent) && (facts?.maxTouchPoints ?? 0) > 1));
  const cores = facts?.hardwareConcurrency;
  const memory = facts?.deviceMemory;
  const capabilities = facts?.mediaCapabilities;
  return Object.freeze({
    logicalCores: typeof cores === "number" && cores > 0 ? cores : null,
    memoryGiB: typeof memory === "number" && memory > 0 ? memory : null,
    mobile,
    ...(capabilities && typeof capabilities.decodingInfo === "function" ? {
      // Power-efficient decoding is the browser's word for a hardware decoder.
      hardwareDecode: async () => {
        try {
          const info = await capabilities.decodingInfo({
            type: "file",
            video: { contentType: 'video/webm; codecs="vp09.00.41.08"', width: 1920, height: 1080, bitrate: 5_000_000, framerate: 24 },
          });
          return info.supported ? info.powerEfficient : false;
        } catch {
          return null;
        }
      },
    } : {}),
  });
}
