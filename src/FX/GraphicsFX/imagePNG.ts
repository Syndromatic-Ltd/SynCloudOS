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

import { borrowGFXImageBytes, bytePixelComponents, type GFXImage } from "./GFXImage";
import { convertColourComponents } from "./GFXColour";
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++)
        value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});
function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++)
        crc = crcTable[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name: string, data: Uint8Array): Uint8Array {
    const bytes = new Uint8Array(data.length + 12), view = new DataView(bytes.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++)
        bytes[i + 4] = name.charCodeAt(i);
    bytes.set(data, 8);
    view.setUint32(bytes.length - 4, crc32(bytes.subarray(4, bytes.length - 4)));
    return bytes;
}

// RFC 1951 fixed-Huffman bit tables (LSB-first reversed bit codes for literals/lengths 0..287).
const FIXED_LIT_CODE = new Uint16Array(288);
const FIXED_LIT_LEN = new Uint8Array(288);
const FIXED_DIST_CODE = new Uint8Array(32);
(() => {
    const rev = (val: number, bits: number) => {
        let out = 0;
        for (let i = 0; i < bits; i++) out = (out << 1) | ((val >>> i) & 1);
        return out;
    };
    for (let i = 0; i <= 143; i++) { FIXED_LIT_CODE[i] = rev(0x30 + i, 8); FIXED_LIT_LEN[i] = 8; }
    for (let i = 144; i <= 255; i++) { FIXED_LIT_CODE[i] = rev(0x190 + (i - 144), 9); FIXED_LIT_LEN[i] = 9; }
    for (let i = 256; i <= 279; i++) { FIXED_LIT_CODE[i] = rev(i - 256, 7); FIXED_LIT_LEN[i] = 7; }
    for (let i = 280; i <= 287; i++) { FIXED_LIT_CODE[i] = rev(0xc0 + (i - 280), 8); FIXED_LIT_LEN[i] = 8; }
    for (let i = 0; i < 32; i++) FIXED_DIST_CODE[i] = rev(i, 5);
})();

const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const LEN_TO_SYM = new Uint8Array(259);
const LEN_TO_EXTRA = new Uint8Array(259);
const LEN_TO_BASE = new Uint16Array(259);
for (let s = 0; s < LEN_BASE.length; s++) {
    const start = LEN_BASE[s]!;
    const end = s === LEN_BASE.length - 1 ? 258 : LEN_BASE[s + 1]! - 1;
    for (let l = start; l <= end; l++) {
        LEN_TO_SYM[l] = s;
        LEN_TO_EXTRA[l] = LEN_EXTRA[s]!;
        LEN_TO_BASE[l] = start;
    }
}

function distSym(dist: number): number {
    let lo = 0, hi = DIST_BASE.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if (DIST_BASE[mid]! <= dist) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

/** Fast, zero-dependency RFC 1950/1951 zlib-wrapped LZ77 + fixed-Huffman DEFLATE compressor. */
function deflateZlib(raw: Uint8Array): Uint8Array {
    const n = raw.length;
    // Compute Adler-32 in 5552-byte chunks (avoids modulo per byte).
    let a = 1, b = 0;
    for (let i = 0; i < n;) {
        const end = Math.min(n, i + 5552);
        while (i < end) {
            a += raw[i++]!;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    // Worst-case fixed-Huffman output is ~9/8 * n + overhead; fallback to stored if ever larger.
    let buf = new Uint8Array(Math.max(64, n + (n >>> 2) + 64));
    buf[0] = 0x78;
    buf[1] = 0x01;
    let outPos = 2;
    let bitBuf = 0;
    let bitLen = 0;
    const ensure = (extra: number) => {
        if (outPos + extra <= buf.length) return;
        const next = new Uint8Array(buf.length * 2 + extra);
        next.set(buf);
        buf = next;
    };
    const putBits = (val: number, bits: number) => {
        bitBuf |= val << bitLen;
        bitLen += bits;
        while (bitLen >= 8) {
            ensure(8);
            buf[outPos++] = bitBuf & 255;
            bitBuf >>>= 8;
            bitLen -= 8;
        }
    };
    // Final block (BFINAL=1), Fixed Huffman (BTYPE=01 -> bits 1, 0, 1 => 0b011 = 3).
    putBits(3, 3);
    // 14-bit hash table (16K entries) mapping 3-byte sequences -> most recent index + 1.
    const head = new Int32Array(16384);
    let i = 0;
    const limit = n - 3;
    while (i < n) {
        let matchLen = 0;
        let matchDist = 0;
        if (i <= limit) {
            const b0 = raw[i]!, b1 = raw[i + 1]!, b2 = raw[i + 2]!;
            const h = (((b0 << 5) ^ (b1 << 2) ^ b2) * 2654435761 >>> 18) & 16383;
            const prev = head[h]! - 1;
            head[h] = i + 1;
            if (prev >= 0) {
                const dist = i - prev;
                if (dist > 0 && dist <= 32768 && raw[prev] === b0 && raw[prev + 1] === b1 && raw[prev + 2] === b2) {
                    let len = 3;
                    const maxLen = Math.min(258, n - i);
                    while (len < maxLen && raw[prev + len] === raw[i + len]) len++;
                    matchLen = len;
                    matchDist = dist;
                }
            }
        }
        if (matchLen >= 3) {
            const ls = LEN_TO_SYM[matchLen]!;
            const lCode = 257 + ls;
            putBits(FIXED_LIT_CODE[lCode]!, FIXED_LIT_LEN[lCode]!);
            const le = LEN_TO_EXTRA[matchLen]!;
            if (le) putBits(matchLen - LEN_TO_BASE[matchLen]!, le);
            const ds = distSym(matchDist);
            putBits(FIXED_DIST_CODE[ds]!, 5);
            const de = DIST_EXTRA[ds]!;
            if (de) putBits(matchDist - DIST_BASE[ds]!, de);
            // Update hash for skipped positions (sample up to 4 to stay O(n)).
            const stepEnd = Math.min(limit, i + Math.min(matchLen - 1, 4));
            for (let k = i + 1; k <= stepEnd; k++) {
                const h = (((raw[k]! << 5) ^ (raw[k + 1]! << 2) ^ raw[k + 2]!) * 2654435761 >>> 18) & 16383;
                head[h] = k + 1;
            }
            i += matchLen;
        } else {
            const lit = raw[i++]!;
            putBits(FIXED_LIT_CODE[lit]!, FIXED_LIT_LEN[lit]!);
        }
    }
    // End-of-block symbol 256.
    putBits(FIXED_LIT_CODE[256]!, FIXED_LIT_LEN[256]!);
    if (bitLen > 0) {
        ensure(8);
        buf[outPos++] = bitBuf & 255;
    }
    ensure(4);
    new DataView(buf.buffer).setUint32(outPos, ((b << 16) | a) >>> 0);
    return buf.subarray(0, outPos + 4);
}

/** Portable RGBA8 PNG encoder with fast direct scanline reads and real DEFLATE compression. */
export function encodeImagePNG(image: GFXImage): Uint8Array {
    const width = image.width, height = image.height;
    if (width * height > 1048576)
        throw new RangeError("PNG export exceeds the one-megapixel work limit.");
    const row = width * 4 + 1;
    const raw = new Uint8Array(row * height);
    const src = borrowGFXImageBytes(image);
    const bpr = image.bytesPerRow;
    const bpp = image.bytesPerPixel;
    const space = image.colourSpace;
    const pixelFormat = image.pixelFormat;
    const alpha = image.alpha;

    if (space === "srgb" && pixelFormat === "rgba8" && (alpha === "straight" || alpha === "opaque")) {
        const rowBytes = width * 4;
        for (let y = 0; y < height; y++) {
            const srcStart = y * bpr;
            const dstStart = y * row + 1;
            raw.set(src.subarray(srcStart, srcStart + rowBytes), dstStart);
            if (alpha === "opaque") {
                for (let o = dstStart + 3, end = dstStart + rowBytes; o < end; o += 4) raw[o] = 255;
            }
        }
    } else {
        const fromSpace = space === "display-p3" || space === "linear-srgb" ? space : "srgb";
        for (let y = 0; y < height; y++) {
            const srcRow = y * bpr;
            const dstRow = y * row + 1;
            for (let x = 0; x < width; x++) {
                const px = bytePixelComponents(src, srcRow + x * bpp, pixelFormat, alpha);
                const value = fromSpace === "srgb" ? px : convertColourComponents(px, fromSpace, "srgb");
                const i = dstRow + x * 4;
                raw[i] = Math.round(value.r * 255);
                raw[i + 1] = Math.round(value.g * 255);
                raw[i + 2] = Math.round(value.b * 255);
                raw[i + 3] = Math.round(value.a * 255);
            }
        }
    }

    const deflate = deflateZlib(raw);
    const header = new Uint8Array(13), view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header[8] = 8;
    header[9] = 6;
    const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("sRGB", new Uint8Array([0])), chunk("IDAT", deflate), chunk("IEND", new Uint8Array())];
    const result = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let cursor = 0;
    for (const value of chunks) {
        result.set(value, cursor);
        cursor += value.length;
    }
    return result;
}
export function imagePNGDataURL(image: GFXImage): string {
    const bytes = encodeImagePNG(image);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return `data:image/png;base64,${btoa(binary)}`;
}
