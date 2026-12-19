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

import {
  normaliseAffineTransform,
  type GFXAffineTransform,
} from "../GraphicsFX/GFXGeometry";
export class AFXSingularTransformError extends RangeError {
  constructor() {
    super("The transform cannot be inverted.");
    this.name = "AFXSingularTransformError";
  }
}
export interface AFXPoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Column-major 4 by 4 transform, using the same affine convention as GFX. */
export class AFXTransform3D {
  readonly values: readonly number[];
  /** Set only while adopting an array this module has just computed. */
  static #adopting = false;
  constructor(
    values: readonly number[] = [
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ],
  ) {
    // An indexed loop, not every(): every() skips holes and boxes each
    // double for its callback, which dominated renderer allocation.
    if (values.length !== 16)
      throw new RangeError("A transform requires 16 finite components.");
    for (let index = 0; index < 16; index++)
      if (!Number.isFinite(values[index]))
        throw new RangeError("A transform requires 16 finite components.");
    this.values = Object.freeze(
      AFXTransform3D.#adopting ? values as number[] : [...values],
    );
    Object.freeze(this);
  }
  /** Takes ownership of a fresh array no caller can reach, skipping the copy. */
  static #adopt(values: number[]): AFXTransform3D {
    AFXTransform3D.#adopting = true;
    try {
      return new AFXTransform3D(values);
    } finally {
      AFXTransform3D.#adopting = false;
    }
  }
  static fromCSS(
    css: string,
    size: Readonly<{ width: number; height: number }> = { width: 0, height: 0 },
  ): AFXTransform3D {
    if (css.trim() === "none") return new AFXTransform3D();
    const operations = [...css.matchAll(/([a-zA-Z0-9]+)\(([^()]*)\)/g)];
    if (
      !operations.length ||
      css.replace(/([a-zA-Z0-9]+)\(([^()]*)\)/g, "").trim()
    )
      throw new TypeError("Unsupported transform expression.");
    let result = new AFXTransform3D();
    for (const operation of operations) {
      const name = operation[1],
        args = operation[2]
          .trim()
          .split(/\s*,\s*|\s+/)
          .filter(Boolean);
      const arities: Record<string, readonly number[]> = {
        matrix3d: [16],
        matrix: [6],
        translate: [1, 2],
        translate3d: [3],
        translateX: [1],
        translateY: [1],
        translateZ: [1],
        scale: [1, 2],
        scale3d: [3],
        scaleX: [1],
        scaleY: [1],
        scaleZ: [1],
        rotate: [1],
        rotateZ: [1],
        rotateX: [1],
        rotateY: [1],
        rotate3d: [4],
        perspective: [1],
      };
      if (!arities[name]?.includes(args.length))
        throw new TypeError(
          "Unsupported transform function or argument count.",
        );
      const number = (
        index: number,
        kind: "x" | "y" | "z" | "angle" | "unit" = "unit",
        fallback?: number,
      ): number => {
        if (args[index] === undefined && fallback !== undefined)
          return fallback;
        const match =
          /^([-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?)(px|deg|rad|turn|%)?$/i.exec(
            args[index] ?? "",
          );
        if (!match)
          throw new TypeError(
            "Transform components must be finite numeric values.",
          );
        let value = Number(match[1]);
        if (!Number.isFinite(value))
          throw new RangeError("Transform components must be finite.");
        const unit = match[2]?.toLowerCase();
        if (kind === "unit" && unit)
          throw new TypeError(
            "Dimensionless transform components cannot have units.",
          );
        if (kind === "angle") {
          if (unit === "deg") value *= Math.PI / 180;
          else if (unit === "turn") value *= Math.PI * 2;
          else if (unit && unit !== "rad")
            throw new TypeError("Invalid angle unit.");
        } else if (unit === "%") {
          if (kind !== "x" && kind !== "y")
            throw new TypeError("Percentage requires a planar translation.");
          value *= size[kind === "x" ? "width" : "height"] / 100;
        } else if (unit && unit !== "px")
          throw new TypeError("Invalid transform unit.");
        return value;
      };
      let next: AFXTransform3D;
      switch (name) {
        case "matrix3d":
          if (args.length !== 16)
            throw new TypeError("matrix3d requires 16 values.");
          next = new AFXTransform3D(args.map((_, i) => number(i)));
          break;
        case "matrix":
          if (args.length !== 6)
            throw new TypeError("matrix requires six values.");
          next = AFXTransform3D.fromAffine({
            a: number(0),
            b: number(1),
            c: number(2),
            d: number(3),
            tx: number(4),
            ty: number(5),
          });
          break;
        case "translate":
          if (args.length > 2)
            throw new TypeError("translate requires one or two values.");
          next = AFXTransform3D.translation(number(0, "x"), number(1, "y", 0));
          break;
        case "translate3d":
          if (args.length !== 3)
            throw new TypeError("translate3d requires three values.");
          next = AFXTransform3D.translation(
            number(0, "x"),
            number(1, "y"),
            number(2, "z"),
          );
          break;
        case "translateX":
          next = AFXTransform3D.translation(number(0, "x"), 0);
          break;
        case "translateY":
          next = AFXTransform3D.translation(0, number(0, "y"));
          break;
        case "translateZ":
          next = AFXTransform3D.translation(0, 0, number(0, "z"));
          break;
        case "scale":
          next = AFXTransform3D.scale(number(0), number(1, "unit", number(0)));
          break;
        case "scale3d":
          if (args.length !== 3)
            throw new TypeError("scale3d requires three values.");
          next = AFXTransform3D.scale(number(0), number(1), number(2));
          break;
        case "scaleX":
          next = AFXTransform3D.scale(number(0), 1, 1);
          break;
        case "scaleY":
          next = AFXTransform3D.scale(1, number(0), 1);
          break;
        case "scaleZ":
          next = AFXTransform3D.scale(1, 1, number(0));
          break;
        case "rotate":
        case "rotateZ":
          next = AFXTransform3D.rotation(number(0, "angle"));
          break;
        case "rotateX":
          next = AFXTransform3D.rotation(number(0, "angle"), 1, 0, 0);
          break;
        case "rotateY":
          next = AFXTransform3D.rotation(number(0, "angle"), 0, 1, 0);
          break;
        case "rotate3d":
          if (args.length !== 4)
            throw new TypeError("rotate3d requires four values.");
          next = AFXTransform3D.rotation(
            number(3, "angle"),
            number(0),
            number(1),
            number(2),
          );
          break;
        case "perspective":
          next = AFXTransform3D.perspective(number(0, "z"));
          break;
        default:
          throw new TypeError(`Unsupported transform function: ${name}.`);
      }
      result = result.multiply(next);
    }
    return result;
  }
  static fromAffine(value: GFXAffineTransform): AFXTransform3D {
    const t = normaliseAffineTransform(value);
    return AFXTransform3D.#adopt([
      t.a,
      t.b,
      0,
      0,
      t.c,
      t.d,
      0,
      0,
      0,
      0,
      1,
      0,
      t.tx,
      t.ty,
      0,
      1,
    ]);
  }
  toAffine(): GFXAffineTransform {
    const m = this.values;
    if (
      m[2] ||
      m[3] ||
      m[6] ||
      m[7] ||
      m[8] ||
      m[9] ||
      m[11] ||
      m[14] ||
      m[10] !== 1 ||
      m[15] !== 1
    )
      throw new RangeError("Transform is not affine.");
    return normaliseAffineTransform({
      a: m[0],
      b: m[1],
      c: m[4],
      d: m[5],
      tx: m[12],
      ty: m[13],
    });
  }
  static translation(x: number, y: number, z = 0) {
    return AFXTransform3D.#adopt([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  }
  static scale(x: number, y = x, z = 1) {
    return AFXTransform3D.#adopt([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
  }
  static rotation(radians: number, x = 0, y = 0, z = 1) {
    const length = Math.hypot(x, y, z);
    if (!Number.isFinite(radians) || !Number.isFinite(length) || !length)
      throw new RangeError(
        "Rotation requires a finite angle and nonzero axis.",
      );
    x /= length;
    y /= length;
    z /= length;
    const c = Math.cos(radians),
      s = Math.sin(radians),
      t = 1 - c;
    return AFXTransform3D.#adopt([
      t * x * x + c,
      t * x * y + s * z,
      t * x * z - s * y,
      0,
      t * x * y - s * z,
      t * y * y + c,
      t * y * z + s * x,
      0,
      t * x * z + s * y,
      t * y * z - s * x,
      t * z * z + c,
      0,
      0,
      0,
      0,
      1,
    ]);
  }
  static perspective(distance: number) {
    if (!Number.isFinite(distance) || distance <= 0)
      throw new RangeError("Perspective distance must be positive.");
    return AFXTransform3D.#adopt([
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
      -1 / distance,
      0,
      0,
      0,
      1,
    ]);
  }
  multiply(right: AFXTransform3D): AFXTransform3D {
    const a = this.values;
    const b = right.values;
    const a0 = a[0]!, a1 = a[1]!, a2 = a[2]!, a3 = a[3]!;
    const a4 = a[4]!, a5 = a[5]!, a6 = a[6]!, a7 = a[7]!;
    const a8 = a[8]!, a9 = a[9]!, a10 = a[10]!, a11 = a[11]!;
    const a12 = a[12]!, a13 = a[13]!, a14 = a[14]!, a15 = a[15]!;
    const b0 = b[0]!, b1 = b[1]!, b2 = b[2]!, b3 = b[3]!;
    const b4 = b[4]!, b5 = b[5]!, b6 = b[6]!, b7 = b[7]!;
    const b8 = b[8]!, b9 = b[9]!, b10 = b[10]!, b11 = b[11]!;
    const b12 = b[12]!, b13 = b[13]!, b14 = b[14]!, b15 = b[15]!;
    // A packed literal: one allocation, adopted without a defensive copy.
    return AFXTransform3D.#adopt([
      a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3,
      a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3,
      a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3,
      a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3,
      a0 * b4 + a4 * b5 + a8 * b6 + a12 * b7,
      a1 * b4 + a5 * b5 + a9 * b6 + a13 * b7,
      a2 * b4 + a6 * b5 + a10 * b6 + a14 * b7,
      a3 * b4 + a7 * b5 + a11 * b6 + a15 * b7,
      a0 * b8 + a4 * b9 + a8 * b10 + a12 * b11,
      a1 * b8 + a5 * b9 + a9 * b10 + a13 * b11,
      a2 * b8 + a6 * b9 + a10 * b10 + a14 * b11,
      a3 * b8 + a7 * b9 + a11 * b10 + a15 * b11,
      a0 * b12 + a4 * b13 + a8 * b14 + a12 * b15,
      a1 * b12 + a5 * b13 + a9 * b14 + a13 * b15,
      a2 * b12 + a6 * b13 + a10 * b14 + a14 * b15,
      a3 * b12 + a7 * b13 + a11 * b14 + a15 * b15,
    ]);
  }
  inverse(): AFXTransform3D {
    const m = this.values;
    const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!, m03 = m[3]!;
    const m10 = m[4]!, m11 = m[5]!, m12 = m[6]!, m13 = m[7]!;
    const m20 = m[8]!, m21 = m[9]!, m22 = m[10]!, m23 = m[11]!;
    const m30 = m[12]!, m31 = m[13]!, m32 = m[14]!, m33 = m[15]!;
    // Unrolled 4x4 Laplace cofactor expansion (column-major).
    const b00 = m00 * m11 - m01 * m10;
    const b01 = m00 * m12 - m02 * m10;
    const b02 = m00 * m13 - m03 * m10;
    const b03 = m01 * m12 - m02 * m11;
    const b04 = m01 * m13 - m03 * m11;
    const b05 = m02 * m13 - m03 * m12;
    const b06 = m20 * m31 - m21 * m30;
    const b07 = m20 * m32 - m22 * m30;
    const b08 = m20 * m33 - m23 * m30;
    const b09 = m21 * m32 - m22 * m31;
    const b10 = m21 * m33 - m23 * m31;
    const b11 = m22 * m33 - m23 * m32;
    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!Number.isFinite(det) || Math.abs(det) < Number.EPSILON)
      throw new AFXSingularTransformError();
    const invDet = 1 / det;
    const result = [
      (m11 * b11 - m12 * b10 + m13 * b09) * invDet,
      (m02 * b10 - m01 * b11 - m03 * b09) * invDet,
      (m31 * b05 - m32 * b04 + m33 * b03) * invDet,
      (m22 * b04 - m21 * b05 - m23 * b03) * invDet,
      (m12 * b08 - m10 * b11 - m13 * b07) * invDet,
      (m00 * b11 - m02 * b08 + m03 * b07) * invDet,
      (m32 * b02 - m30 * b05 - m33 * b01) * invDet,
      (m20 * b05 - m22 * b02 + m23 * b01) * invDet,
      (m10 * b10 - m11 * b08 + m13 * b06) * invDet,
      (m01 * b08 - m00 * b10 - m03 * b06) * invDet,
      (m30 * b04 - m31 * b02 + m33 * b00) * invDet,
      (m21 * b02 - m20 * b04 - m23 * b00) * invDet,
      (m11 * b07 - m10 * b09 - m12 * b06) * invDet,
      (m00 * b09 - m01 * b07 + m02 * b06) * invDet,
      (m31 * b01 - m30 * b03 - m32 * b00) * invDet,
      (m20 * b03 - m21 * b01 + m22 * b00) * invDet,
    ];
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(result[i])) throw new AFXSingularTransformError();
    }
    return AFXTransform3D.#adopt(result);
  }
  transformPoint(point: AFXPoint3D): AFXPoint3D {
    const px = point.x, py = point.y, pz = point.z;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz))
      throw new RangeError("Point must be finite.");
    const m = this.values;
    const ox = px * m[0]! + py * m[4]! + pz * m[8]! + m[12]!;
    const oy = px * m[1]! + py * m[5]! + pz * m[9]! + m[13]!;
    const oz = px * m[2]! + py * m[6]! + pz * m[10]! + m[14]!;
    const ow = px * m[3]! + py * m[7]! + pz * m[11]! + m[15]!;
    if (!Number.isFinite(ow) || Math.abs(ow) < Number.EPSILON)
      throw new AFXSingularTransformError();
    const invW = 1 / ow;
    const x = ox * invW, y = oy * invW, z = oz * invW;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
      throw new RangeError("Projected point is not finite.");
    return Object.freeze({ x, y, z });
  }
  toCSS(): string {
    return `matrix3d(${this.values.join(",")})`;
  }
}
