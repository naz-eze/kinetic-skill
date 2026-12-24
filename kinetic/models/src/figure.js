/**
 * The figure, built in the browser page opened by generate.mjs.
 *
 * How it works
 * - Every muscle group is its own closed volume, described as a signed distance function (a few
 *   ellipsoids, rounded boxes and tapered capsules, smoothly merged) and turned into a mesh with
 *   surface nets. Neighbouring volumes overlap, so the body has no holes and the creases between
 *   muscles are simply where the volumes cross.
 * - Left-side parts (the figure's left, +X) are built once and mirrored for the right.
 * - Skin weights are a function of the bind-pose position (blends across each joint).
 * - Poses are written as joint angles and baked to one static clip each.
 *
 * Units are metres, Y is up, the figure faces +Z and stands on y = 0.
 */
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

// ───────────────────────────── small maths ─────────────────────────────
const RAD = Math.PI / 180;
const ss = (a, b, x) => {
  let t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
/** Inverse rotation (as 9 numbers) for Euler XYZ degrees: takes a world offset into the shape's own axes. */
function invRot(rot) {
  if (!rot) return null;
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0] * RAD, rot[1] * RAD, rot[2] * RAD, "XYZ")).transpose().elements;
  return [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
}

// ───────────────────────────── shapes (signed distance) ─────────────────────────────
/** Ellipsoid: centre, radii, optional rotation in degrees. */
function ell(c, r, rot) {
  const m = invRot(rot);
  const [cx, cy, cz] = c;
  const [rx, ry, rz] = r;
  const rmin = Math.min(rx, ry, rz);
  return (x, y, z) => {
    x -= cx; y -= cy; z -= cz;
    if (m) { const a = m[0] * x + m[1] * y + m[2] * z, b = m[3] * x + m[4] * y + m[5] * z, d = m[6] * x + m[7] * y + m[8] * z; x = a; y = b; z = d; }
    const k0 = Math.hypot(x / rx, y / ry, z / rz);
    const k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
    return k1 < 1e-9 ? -rmin : (k0 * (k0 - 1)) / k1;
  };
}
/** Rounded box: centre, half sizes (before rounding), corner radius, optional rotation. */
function rbox(c, half, round, rot) {
  const m = invRot(rot);
  const [cx, cy, cz] = c;
  const [hx, hy, hz] = half;
  return (x, y, z) => {
    x -= cx; y -= cy; z -= cz;
    if (m) { const a = m[0] * x + m[1] * y + m[2] * z, b = m[3] * x + m[4] * y + m[5] * z, d = m[6] * x + m[7] * y + m[8] * z; x = a; y = b; z = d; }
    const qx = Math.abs(x) - hx, qy = Math.abs(y) - hy, qz = Math.abs(z) - hz;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - round;
  };
}
/** Tapered capsule from a (radius ra) to b (radius rb). `squash` = [sx, sy, sz] scales the cross-section about a. */
function cone(a, b, ra, rb, squash) {
  const s = squash ?? [1, 1, 1];
  const ax = a[0], ay = a[1], az = a[2];
  const bax = (b[0] - a[0]) / s[0], bay = (b[1] - a[1]) / s[1], baz = (b[2] - a[2]) / s[2];
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = ra - rb;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const smn = Math.min(s[0], s[1], s[2]);
  return (x, y, z) => {
    const px = (x - ax) / s[0], py = (y - ay) / s[1], pz = (z - az) / s[2];
    const yy = px * bax + py * bay + pz * baz;
    const zz = yy - l2;
    const ex = px * l2 - bax * yy, ey = py * l2 - bay * yy, ez = pz * l2 - baz * yy;
    const x2 = ex * ex + ey * ey + ez * ez;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    let d;
    if (Math.sign(zz) * a2 * z2 > k) d = Math.sqrt(x2 + z2) * il2 - rb;
    else if (Math.sign(yy) * a2 * y2 < k) d = Math.sqrt(x2 + y2) * il2 - ra;
    else d = (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - ra;
    return d * smn;
  };
}
/** Smooth union of shapes with blend width k (metres). */
function U(k, ...shapes) {
  return (x, y, z) => {
    let d = shapes[0](x, y, z);
    for (let i = 1; i < shapes.length; i++) d = smin(d, shapes[i](x, y, z), k);
    return d;
  };
}
/** Mirror a shape defined for x >= 0 onto both sides. */
const sym = (f) => (x, y, z) => f(Math.abs(x), y, z);
/** Keep only what is above the floor. */
const aboveFloor = (f) => (x, y, z) => Math.max(f(x, y, z), -y);
/** Carve b out of a, with a soft edge. */
const minus = (a, b, k) => (x, y, z) => -smin(-a(x, y, z), b(x, y, z), k);

// ───────────────────────────── landmarks ─────────────────────────────
/** Bind pose: arms held out at this angle from straight down (an A-pose). */
const ARM_BIND = 45;
const SHOULDER = [0.2, 1.462, -0.012]; // shoulder joint (left)
const UPPER_ARM = 0.3; // shoulder to elbow
const FOREARM = 0.262; // elbow to wrist
const HIP = [0.095, 0.93, 0]; // hip joint (left)
const KNEE = [0.1, 0.5, 0.0];
const ANKLE = [0.1, 0.08, -0.012];

const cA = Math.cos(ARM_BIND * RAD), sA = Math.sin(ARM_BIND * RAD);
/** World point → the arm's own axes: origin at the shoulder joint, the arm runs along −Y, +X is the outside of the arm, +Z the front. */
const toArm = (x, y, z) => {
  const dx = x - SHOULDER[0], dy = y - SHOULDER[1];
  return [cA * dx + sA * dy, -sA * dx + cA * dy, z - SHOULDER[2]];
};
/** A shape written in the arm's own axes, placed on the bind-pose arm. */
const inArm = (f) => (x, y, z) => {
  const dx = x - SHOULDER[0], dy = y - SHOULDER[1];
  return f(cA * dx + sA * dy, -sA * dx + cA * dy, z - SHOULDER[2]);
};
/** Arm axes → world (for bone positions). */
const fromArm = (lx, ly, lz) => [SHOULDER[0] + cA * lx - sA * ly, SHOULDER[1] + sA * lx + cA * ly, SHOULDER[2] + lz];
const ARM_DIR = [sA, -cA, 0]; // direction of the bind-pose arm
const ARM_OUT = [cA, sA, 0]; // the arm's own +X in world space: the elbow and wrist hinge

// ───────────────────────────── skin weights ─────────────────────────────
// Each returns [[bone, weight], …] for a bind-pose point on the LEFT side or the centre line.
// Bone names are given without the "Bone" prefix; "L" names become "R" on the mirrored side.
const side = (x) => (x >= 0 ? "L" : "R");
function trunkWeights(x, y) {
  const s = ss(0.97, 1.09, y); // hips → spine
  const c = ss(1.15, 1.29, y); // spine → chest
  return [["Hips", 1 - s], ["Spine", s * (1 - c)], ["Chest", s * c]];
}
const W = {
  head: () => [["Head", 1]],
  neck: (x, y) => {
    const n = ss(1.46, 1.54, y), h = ss(1.57, 1.64, y);
    return [["Chest", 1 - n], ["Neck", n * (1 - h)], ["Head", n * h]];
  },
  traps: (x, y) => {
    const n = ss(1.5, 1.6, y) * 0.7;
    const sh = ss(0.09, 0.2, Math.abs(x)) * ss(1.4, 1.47, y) * 0.6;
    return [["Chest", Math.max(0, 1 - n - sh)], ["Neck", n], ["Shoulder" + side(x), sh]];
  },
  trunk: (x, y) => trunkWeights(x, y),
  torso: (x, y) => {
    const sh = ss(0.1, 0.2, Math.abs(x)) * ss(1.37, 1.45, y) * 0.7;
    return [...trunkWeights(x, y).map(([b, w]) => [b, w * (1 - sh)]), ["Shoulder" + side(x), sh]];
  },
  pelvis: () => [["Hips", 1]],
  pec: (x, y) => {
    const a = ss(0.13, 0.22, x) * ss(1.31, 1.4, y);
    return [["Chest", 1 - 0.35 * a], ["ShoulderL", 0.23 * a], ["UpperArmL", 0.12 * a]];
  },
  lat: (x, y) => {
    const a = ss(0.15, 0.22, x) * ss(1.34, 1.44, y) * 0.35;
    const sp = ss(1.2, 1.06, y);
    return [["LatL", (1 - a) * (1 - sp)], ["Spine", (1 - a) * sp], ["UpperArmL", a]];
  },
  deltoid: (x, y, z) => {
    const d = -toArm(x, y, z)[1];
    const t = ss(-0.03, 0.085, d);
    // the cap follows its own bone (Delt), which a pose can hold back from the arm's swing (deltFollow); the lower end follows the arm
    const u = ss(0.09, 0.17, d);
    return [["ShoulderL", 1 - t], ["DeltL", t * (1 - u)], ["UpperArmL", t * u]];
  },
  armCore: (x, y, z) => {
    const d = -toArm(x, y, z)[1];
    const up = ss(-0.05, 0.03, d); // shoulder → upper arm (swing)
    const tw = ss(0.05, 0.15, d); // → twist
    const fo = ss(UPPER_ARM - 0.05, UPPER_ARM + 0.05, d); // → forearm
    const ha = ss(UPPER_ARM + FOREARM - 0.025, UPPER_ARM + FOREARM + 0.02, d); // → hand
    return [["ShoulderL", 1 - up], ["UpperArmL", up * (1 - tw)], ["UpperArmTwistL", up * tw * (1 - fo)], ["ForeArmL", fo * (1 - ha)], ["HandL", fo * ha]];
  },
  upperArm: () => [["UpperArmTwistL", 1]],
  forearm: (x, y, z) => {
    const d = -toArm(x, y, z)[1];
    const ha = ss(UPPER_ARM + FOREARM - 0.025, UPPER_ARM + FOREARM + 0.02, d);
    return [["ForeArmL", 1 - ha], ["HandL", ha]];
  },
  hand: () => [["HandL", 1]],
  glute: (x, y) => {
    const t = ss(0.97, 0.84, y) * 0.6;
    return [["Hips", 1 - t], ["UpperLegL", t]];
  },
  legCore: (x, y) => {
    const up = ss(0.98, 0.86, y);
    const lo = ss(KNEE[1] + 0.055, KNEE[1] - 0.055, y);
    const ft = ss(ANKLE[1] + 0.04, ANKLE[1] - 0.02, y);
    return [["Hips", 1 - up], ["UpperLegL", up * (1 - lo)], ["LowerLegL", lo * (1 - ft)], ["FootL", lo * ft]];
  },
  thigh: (x, y) => {
    const up = ss(0.99, 0.9, y);
    return [["Hips", (1 - up) * 0.6], ["UpperLegL", 1 - (1 - up) * 0.6]];
  },
  calf: (x, y) => {
    const ft = ss(ANKLE[1] + 0.04, ANKLE[1] - 0.02, y);
    return [["LowerLegL", 1 - ft], ["FootL", ft]];
  },
  foot: () => [["FootL", 1]],
};

// ───────────────────────────── builds (one per division) ─────────────────────────────
// Every build is the same skeleton and the same parts as the bodybuilder, resized. Numbers are scale factors against
// the bodybuilder (1 = unchanged).
//   chest, waist, pelvis   [width, depth] of that section of the trunk; chest width also sets the shoulder width
//   m                      size of single parts: a number scales the part's thickness (not its length), [x, y, z] scales each axis
//   legDx                  hip joints and legs moved outward (metres)
//   hands                  "fist" or "open"
//   heels                  height of the heel in metres (the foot is built on its toes and the figure stands that much taller)
//   wear                   "trunks" (the plain pelvis volume), "boardshorts", "classic" (short tight shorts), "twopiece"
//   bust                   size of the cups of the two-piece top (1 = the default)
//   hair                   a bun at the back of the head
//   clips                  which of POSES to bake in
const WOMAN = { hands: "open", wear: "twopiece", hair: true, legDx: 0.008, hipCurve: true };
export const BUILDS = {
  bodybuilding: { file: "figure", clips: ["Relaxed", "FrontDoubleBiceps", "FrontDoubleBicepsIFBB", "FrontLatSpread", "SideChest", "SideTriceps", "AbsAndThighs", "BackDoubleBiceps", "BackLatSpread"] },
  "mens-physique": {
    file: "figure-mens-physique", hands: "open", wear: "boardshorts", hipCurve: true, clips: ["Relaxed", "MensPhysiqueFront", "MensPhysiqueBack"],
    chest: [0.96, 0.92], waist: [0.82, 0.86], pelvis: [0.92, 0.94],
    m: { Neck: 0.9, Traps: [0.7, 0.72, 0.6], Teres: 0.85, Deltoid: 0.92, Pec: [0.97, 0.95, 0.74], Lat: 0.96, Abs: [0.95, 1, 0.76], LowerBack: 0.85, Arm: 0.92, Biceps: 0.82, Triceps: 0.8, Forearm: 0.86,
      Glute: [0.88, 0.94, 0.7], Leg: 0.9, Quad: 0.8, Hamstring: 0.82, Calf: 0.86 },
  },
  "classic-physique": {
    file: "figure-classic-physique", wear: "classic", hipCurve: true, clips: ["Relaxed", "FrontDoubleBiceps", "FrontDoubleBicepsIFBB"],
    chest: [0.99, 0.96], waist: [0.83, 0.87], pelvis: [0.94, 0.95],
    m: { Neck: 0.95, Traps: 0.88, Deltoid: 0.96, Pec: [1, 1, 0.94], Arm: 0.96, Biceps: 0.94, Triceps: 0.93, Forearm: 0.94, Glute: 0.94, Leg: 0.95, Quad: 0.93, Hamstring: 0.93, Calf: 0.94 },
  },
  bikini: {
    ...WOMAN, file: "figure-bikini", heels: 0.075, bust: 1.3, clips: ["Relaxed", "BikiniFront", "BikiniBack", "WabbaBikiniFront", "WabbaBikiniSide"],
    chest: [0.78, 0.8], waist: [0.74, 0.78], pelvis: [0.96, 0.94],
    m: { Head: [0.94, 0.94, 0.94], Neck: 0.72, Traps: 0.48, Teres: 0.5, Deltoid: 0.56, Pec: [0.88, 0.88, 0.4], Lat: 0.52, Abs: [0.9, 1, 0.6], Obliques: 0.9, LowerBack: 0.55, Arm: 0.66, Biceps: 0.46, Triceps: 0.48, Forearm: 0.54, Hand: [0.84, 0.84, 0.84],
      Glute: [0.93, 1, 0.8], Leg: 0.82, Quad: 0.6, Hamstring: 0.7, Calf: 0.64, Foot: 0.86 },
  },
  wellness: {
    ...WOMAN, file: "figure-wellness", heels: 0.075, bust: 1.3, clips: ["Relaxed", "BikiniFront", "BikiniBack"],
    chest: [0.79, 0.81], waist: [0.75, 0.79], pelvis: [1.02, 1.0],
    m: { Head: [0.94, 0.94, 0.94], Neck: 0.73, Traps: 0.5, Teres: 0.52, Deltoid: 0.6, Pec: [0.88, 0.88, 0.4], Lat: 0.55, Abs: [0.9, 1, 0.62], Obliques: 0.92, LowerBack: 0.58, Arm: 0.67, Biceps: 0.5, Triceps: 0.52, Forearm: 0.56, Hand: [0.84, 0.84, 0.84],
      Glute: [1.05, 1.03, 1.04], Leg: 0.96, Quad: 0.86, Hamstring: 0.94, Calf: 0.76, Foot: 0.86 },
  },
  "womens-figure": {
    ...WOMAN, file: "figure-womens-figure", heels: 0.075, bust: 1.25, clips: ["Relaxed"],
    chest: [0.86, 0.83], waist: [0.72, 0.77], pelvis: [0.95, 0.94],
    m: { Head: [0.94, 0.94, 0.94], Neck: 0.76, Traps: 0.54, Teres: 0.72, Deltoid: 0.82, Pec: [0.9, 0.9, 0.45], Lat: 0.8, Abs: [0.92, 1, 0.74], LowerBack: 0.7, Arm: 0.72, Biceps: 0.64, Triceps: 0.66, Forearm: 0.62, Hand: [0.84, 0.84, 0.84],
      Glute: [0.92, 1, 0.84], Leg: 0.86, Quad: 0.76, Hamstring: 0.8, Calf: 0.74, Foot: 0.86 },
  },
  "womens-physique": {
    ...WOMAN, file: "figure-womens-physique", bust: 1.2, clips: ["Relaxed", "FrontDoubleBiceps"],
    chest: [0.88, 0.86], waist: [0.74, 0.79], pelvis: [0.95, 0.94],
    m: { Head: [0.94, 0.94, 0.94], Neck: 0.8, Traps: 0.62, Teres: 0.82, Deltoid: 0.88, Pec: [0.92, 0.92, 0.5], Lat: 0.87, Abs: [0.95, 1, 0.84], LowerBack: 0.8, Arm: 0.77, Biceps: 0.75, Triceps: 0.75, Forearm: 0.69, Hand: [0.84, 0.84, 0.84],
      Glute: [0.92, 1, 0.86], Leg: 0.89, Quad: 0.84, Hamstring: 0.85, Calf: 0.8, Foot: 0.86 },
  },
  "womens-bodybuilding": {
    ...WOMAN, hands: "fist", file: "figure-womens-bodybuilding", bust: 1.15, clips: ["Relaxed", "FrontDoubleBiceps"],
    chest: [0.92, 0.9], waist: [0.78, 0.83], pelvis: [0.95, 0.95],
    m: { Head: [0.94, 0.94, 0.94], Neck: 0.84, Traps: 0.74, Teres: 0.92, Deltoid: 0.95, Pec: [0.95, 0.95, 0.6], Lat: 0.94, Abs: [1, 1, 0.94], LowerBack: 0.9, Arm: 0.85, Biceps: 0.88, Triceps: 0.88, Forearm: 0.8, Hand: [0.86, 0.86, 0.86],
      Glute: [0.93, 1, 0.88], Leg: 0.93, Quad: 0.93, Hamstring: 0.92, Calf: 0.9, Foot: 0.88 },
  },
};
/** The build in use (set by buildFigure). */
let B = BUILDS.bodybuilding;
const SHOULDER_X = SHOULDER[0];

/** A shape resized by s = [sx, sy, sz] about the point c. */
function scaled(f, s, c) {
  if (!s || (s[0] === 1 && s[1] === 1 && s[2] === 1)) return f;
  const m = Math.min(s[0], s[1], s[2]);
  return (x, y, z) => f(c[0] + (x - c[0]) / s[0], c[1] + (y - c[1]) / s[1], c[2] + (z - c[2]) / s[2]) * m;
}
const partScale = (name) => { const s = B.m?.[name]; return s == null ? null : typeof s === "number" ? [s, 1, s] : s; };
/** The three sections of the trunk: scale and the axis it is taken about. */
function trunk() {
  const g = (s, z) => ({ s: s ? [s[0], 1, s[1]] : null, c: [0, 0, z] });
  // the abs sit on the waist but must stay proud of the ribcage above them, so they take the deeper of the two
  const abs = B.waist ? [B.waist[0], Math.max(B.waist[1], B.chest?.[1] ?? 1)] : null;
  return { chest: g(B.chest, -0.012), waist: g(B.waist, 0), abs: g(abs, 0), pelvis: g(B.pelvis, 0) };
}

// ───────────────────────────── the parts ─────────────────────────────
// { name, shape, weights, mirror, h } — h is the mesh cell size in metres (smaller = finer).
// A part with mirror: true is built for the left ("…L") and mirrored to make "…R".
// Options that place a part in a build: grp (the trunk section it sits on), arm (the shape is written in the arm's own
// axes), leg (it moves out with the legs), about (the point its own scale in B.m is taken about).
/** Mesh cell sizes are multiplied by this: raise it for fewer triangles. */
const DETAIL = 1.4;

function parts() {
  const P = [];
  const F = {}; // finished shapes by name, for the clothes to wrap
  const G = trunk();
  const add = (name, shape, weights, opts = {}) => {
    let f = scaled(shape, partScale(opts.mirror ? name.slice(0, -1) : name), opts.about ?? [0, 0, 0]);
    let w = weights;
    if (opts.arm) f = inArm(f);
    const g = opts.grp && G[opts.grp];
    if (g && g.s) {
      f = scaled(f, g.s, g.c);
      w = (x, y, z) => weights(g.c[0] + (x - g.c[0]) / g.s[0], y, g.c[2] + (z - g.c[2]) / g.s[2]);
    }
    if (opts.leg && B.legDx) { const f0 = f, dx = B.legDx; f = (x, y, z) => f0(x - dx, y, z); }
    F[name] = f;
    P.push({ name, shape: f, weights: w, mirror: !!opts.mirror, h: (opts.h ?? 0.0075) * DETAIL, material: opts.material });
  };
  const onChest = (f) => scaled(f, G.chest.s, G.chest.c), onWaist = (f) => scaled(f, G.waist.s, G.waist.c);

  // Head, neck
  add("Head", U(0.035, ell([0, 1.705, -0.01], [0.08, 0.095, 0.098]), ell([0, 1.647, 0.02], [0.066, 0.07, 0.07])), W.head, { h: 0.008, about: [0, 1.6, -0.01] });
  if (B.hair) add("Hair", ell([0, 1.762, -0.092], [0.05, 0.046, 0.05]), W.head, { h: 0.008 });
  add("Neck", cone([0, 1.47, -0.03], [0, 1.635, -0.012], 0.072, 0.06), W.neck, { h: 0.008, about: [0, 0, -0.02] });

  // Torso (neutral): ribcage, waist, shoulder yoke
  add(
    "Torso",
    U(
      0.05,
      onChest(ell([0, 1.3, -0.012], [0.168, 0.2, 0.125])),
      onWaist(ell([0, 1.09, 0.0], [0.132, 0.17, 0.104])),
      onChest(sym(cone([0, 1.44, -0.025], [0.175, 1.44, -0.02], 0.062, 0.046))),
      // the curve from waist to hip (only where a build asks for it; the bodybuilder has a ledge there)
      ...(B.hipCurve ? [scaled(ell([0, 0.97, -0.005], [0.158, 0.11, 0.08]), G.pelvis.s, G.pelvis.c)] : []),
    ),
    G.chest.s ? (x, y, z) => W.torso(x / G.chest.s[0], y, z) : W.torso,
    { h: 0.009 },
  );
  // Pelvis (neutral): the posing-trunks volume
  add("Pelvis", U(0.04, ell([0, 0.945, -0.005], [0.168, 0.115, 0.118]), ell([0, 0.875, 0.0], [0.09, 0.075, 0.088])), W.pelvis, { h: 0.009, grp: "pelvis" });

  // Traps: slope from the neck to each shoulder, plus the diamond down the upper back
  add(
    "Traps",
    U(
      0.03,
      sym(cone([0.03, 1.58, -0.042], [0.16, 1.497, -0.032], 0.048, 0.04)),
      ell([0, 1.5, -0.09], [0.115, 0.07, 0.044]),
      ell([0, 1.55, -0.055], [0.05, 0.05, 0.035]),
      cone([0, 1.5, -0.108], [0, 1.27, -0.122], 0.05, 0.018, [1.3, 1, 0.6]),
    ),
    W.traps,
    { grp: "chest", about: [0, 1.5, -0.06] },
  );
  // Rear shoulder blade muscles (teres, infraspinatus): neutral filler between lat, trap and rear deltoid
  add("TeresL", cone([0.065, 1.335, -0.112], [0.175, 1.4, -0.085], 0.034, 0.05, [1, 1, 0.75]), W.pec, { mirror: true, grp: "chest", about: [0.12, 1.37, -0.08] });

  // Chest
  add(
    "PecL",
    U(0.035, rbox([0.092, 1.35, 0.078], [0.048, 0.044, 0.014], 0.043, [-10, 16, 0]), ell([0.158, 1.385, 0.06], [0.06, 0.045, 0.045], [0, 0, 25])),
    W.pec,
    { mirror: true, grp: "chest", about: [0.1, 1.36, 0.03] },
  );

  // Abs: three rows of two blocks and a longer lower pair
  const abBlock = (x, y, z) => rbox([x, y, z - 0.006], [0.021, 0.01, 0.008], 0.018);
  add(
    "Abs",
    U(
      0.006,
      sym(abBlock(0.045, 1.243, 0.097)),
      sym(abBlock(0.045, 1.175, 0.096)),
      sym(abBlock(0.045, 1.107, 0.093)),
      sym(rbox([0.041, 1.04, 0.082], [0.017, 0.01, 0.007], 0.018, [6, 0, -5])),
    ),
    W.trunk,
    { h: 0.0038, grp: "abs", about: [0, 1.15, 0.07] },
  );
  add("ObliquesL", ell([0.096, 1.085, -0.016], [0.044, 0.12, 0.082], [0, 0, -7]), W.trunk, { mirror: true, grp: "waist", about: [0.07, 1.085, -0.016] });
  add("LowerBack", sym(ell([0.04, 1.1, -0.09], [0.04, 0.15, 0.034], [-4, 0, 0])), W.trunk, { grp: "waist", about: [0, 1.1, -0.06] });

  // Lats: wings from the armpit to the waist
  add(
    "LatL",
    U(0.03, ell([0.132, 1.27, -0.062], [0.07, 0.175, 0.052], [0, -28, -14]), ell([0.172, 1.385, -0.04], [0.038, 0.06, 0.05]), ell([0.08, 1.23, -0.112], [0.07, 0.15, 0.028], [-4, 0, -10])),
    W.lat,
    { mirror: true, grp: "chest", about: [0.11, 1.27, -0.04] },
  );

  // Armpit: the chest and lat swept up into an arm raised overhead. Only in builds with a pose that asks for it
  // (`armpit` in POSES); it is shaped for that pose's arm and shrunk to nothing in every other clip.
  if (B.clips.some((n) => POSES[n].armpit)) add(
    "ArmpitL",
    U(0.04, cone([0.17, 1.38, 0.045], [0.27, 1.6, -0.035], 0.062, 0.05), cone([0.2, 1.3, -0.05], [0.29, 1.6, -0.09], 0.06, 0.04)),
    () => [["ArmpitL", 1]],
    { mirror: true },
  );

  // Shoulder and arm (written in the arm's own axes: down the arm is −Y)
  add(
    "DeltoidL",
    U(0.03, ell([0.014, -0.035, 0.0], [0.075, 0.105, 0.085]), cone([0.02, -0.06, 0], [0.03, -0.155, 0], 0.058, 0.032)),
    W.deltoid,
    { mirror: true, arm: true },
  );
  add(
    "ArmL",
    U(0.02, cone([0, 0, 0], [0, -UPPER_ARM, 0], 0.055, 0.046), cone([0, -UPPER_ARM, 0], [0, -(UPPER_ARM + FOREARM), 0], 0.046, 0.034)),
    W.armCore,
    { mirror: true, arm: true },
  );
  add("BicepsL", U(0.03, ell([0.0, -0.185, 0.036], [0.05, 0.09, 0.058]), ell([0.0, -0.207, 0.064], [0.038, 0.05, 0.053])), W.upperArm, { mirror: true, arm: true });
  add(
    "TricepsL",
    U(0.02, ell([0.0, -0.16, -0.034], [0.052, 0.12, 0.052]), ell([0.03, -0.125, -0.024], [0.036, 0.08, 0.042])),
    W.upperArm,
    { mirror: true, arm: true },
  );
  add(
    "ForearmL",
    U(0.03, ell([0.006, -0.38, 0.006], [0.056, 0.1, 0.056]), cone([0, -0.4, 0], [0, -0.55, 0], 0.046, 0.033, [0.9, 1, 1.1])),
    W.forearm,
    { mirror: true, arm: true },
  );
  add(
    "HandL",
    B.hands === "open"
      ? // open hand: palm toward the body, fingers together and a little curled, thumb at the front
        U(0.014, ell([0.0, -0.612, 0.004], [0.017, 0.044, 0.04]), cone([-0.001, -0.645, 0.0], [-0.016, -0.728, -0.002], 0.015, 0.01, [0.6, 1, 1.9]), cone([-0.002, -0.592, 0.032], [-0.013, -0.658, 0.05], 0.013, 0.009))
      : U(0.015, ell([0, -0.622, 0.006], [0.036, 0.05, 0.046]), rbox([0.004, -0.64, 0.008], [0.014, 0.012, 0.026], 0.02), ell([-0.006, -0.61, 0.05], [0.018, 0.03, 0.016])),
    W.hand,
    { mirror: true, arm: true, h: 0.006, about: [0, -(UPPER_ARM + FOREARM), 0] },
  );

  // Hips and legs
  add("GluteL", ell([0.085, 0.935, -0.065], [0.097, 0.11, 0.088]), W.glute, { mirror: true, leg: true, about: [0.06, 0.935, -0.03] });
  add(
    "LegL",
    U(
      0.03,
      cone([HIP[0], 0.9, 0], KNEE, 0.095, 0.06),
      cone(KNEE, [0.1, 0.33, -0.008], 0.058, 0.052),
      cone([0.1, 0.33, -0.008], [ANKLE[0], 0.09, ANKLE[2]], 0.052, 0.04),
      ell([0.055, 0.76, -0.005], [0.058, 0.15, 0.075]),
      ell([0.1, 0.5, 0.045], [0.034, 0.04, 0.024]),
    ),
    W.legCore,
    { mirror: true, h: 0.009, leg: true, about: [0.1, 0, 0] },
  );
  add(
    "QuadL",
    U(
      0.025,
      ell([0.098, 0.72, 0.062], [0.055, 0.18, 0.06]),
      ell([0.153, 0.715, 0.01], [0.058, 0.19, 0.08]),
      ell([0.066, 0.59, 0.04], [0.044, 0.075, 0.05]),
    ),
    W.thigh,
    { mirror: true, leg: true, about: [0.1, 0, 0] },
  );
  add("HamstringL", ell([0.1, 0.69, -0.064], [0.075, 0.18, 0.065]), W.thigh, { mirror: true, leg: true, about: [0.1, 0, 0] });
  add(
    "CalfL",
    U(
      0.02,
      ell([0.07, 0.36, -0.04], [0.042, 0.1, 0.048]),
      ell([0.13, 0.37, -0.04], [0.04, 0.09, 0.045]),
      cone([0.1, 0.3, -0.036], [0.1, 0.13, -0.03], 0.045, 0.03),
    ),
    W.calf,
    { mirror: true, leg: true, about: [0.1, 0, -0.02] },
  );
  const H = B.heels ?? 0;
  add(
    "FootL",
    H
      ? // in heels: the ball of the foot and the toes on the floor (y = −H here; the whole figure is raised by H), a thin heel under the ankle
        ((f) => (x, y, z) => Math.max(f(x, y, z), -y - H))(
          U(
            0.022,
            cone([0.1, 0.06, -0.035], [0.105, 0.028 - H, 0.085], 0.04, 0.033, [1.1, 1, 1]),
            ell([0.107, 0.022 - H, 0.118], [0.046, 0.026, 0.05]),
            cone([0.1, 0.09, -0.012], [0.102, 0.03, 0.02], 0.038, 0.034),
            cone([0.1, 0.03, -0.06], [0.1, 0.004 - H, -0.066], 0.014, 0.007),
          ),
        )
      : aboveFloor(
          U(
            0.03,
            cone([0.1, 0.045, -0.05], [0.106, 0.032, 0.1], 0.045, 0.036, [1.15, 1, 1]),
            ell([0.108, 0.03, 0.135], [0.052, 0.034, 0.06]),
            cone([0.1, 0.09, -0.012], [0.103, 0.05, 0.05], 0.04, 0.036),
          ),
        ),
    W.foot,
    { mirror: true, leg: true, about: [0.1, -H, -0.012] },
  );

  // Stage wear: its own parts, in the "Garment" material, wrapped round the finished body shapes
  const lower = sym(U(0.02, F.Pelvis, F.GluteL, F.LegL, F.QuadL, F.HamstringL));
  const smax = (a, b, k) => -smin(-a, -b, k);
  const band = (f, top, bottom) => (x, y, z) => smax(smax(f(x, y, z), y - top, 0.008), bottom - y, 0.008);
  const shortsW = (x, y) => { const up = ss(0.98, 0.86, y); return [["Hips", 1 - up], ["UpperLeg" + side(x), up]]; };
  const dx = B.legDx ?? 0;
  if (B.wear === "boardshorts") {
    // loose, to just above the knee: a straight tube round each thigh, joined to the hips
    const tube = sym(cone([0.106 + dx, 0.93, -0.004], [0.108 + dx, 0.53, 0.002], 0.106, 0.094));
    add("Shorts", band(U(0.03, (x, y, z) => lower(x, y, z) - 0.012, tube, ell([0, 0.86, -0.03], [0.09, 0.15, 0.085])), 1.04, 0.565), shortsW, { material: "Garment", h: 0.008 });
  } else if (B.wear === "classic") {
    add("Shorts", band((x, y, z) => lower(x, y, z) - 0.006, 0.995, 0.795), shortsW, { material: "Garment", h: 0.007 });
  } else if (B.wear === "twopiece") {
    // top: a triangle of cloth over each side of the chest, a soft cup under it, and a band round the ribs
    const cs = G.chest.s?.[0] ?? 1;
    const chestSurf = sym(U(0.02, F.Torso, F.PecL, F.LatL));
    const bu = B.bust ?? 1;
    const cups = onChest(sym(ell([0.088, 1.326 + 0.012 * (bu - 1), 0.08 + 0.03 * (bu - 1)], [0.06 * bu, 0.054 * bu, 0.05 * bu])));
    // the cloth lies over the cups and is cut wider for a larger bust, so it covers them
    const bustSurf = U(0.015, chestSurf, cups), wide = 1 + 1.2 * (bu - 1);
    const tri = (x, y, z) => {
      const ax = Math.abs(x);
      return smax(smax(bustSurf(x, y, z) - 0.006, 1.272 - y, 0.006), Math.max((Math.abs(ax - 0.088 * cs) - (0.07 * wide * cs * (1.44 - y)) / 0.168) * 0.9, 0.03 - z), 0.006);
    };
    const strap = (x, y, z) => Math.max(chestSurf(x, y, z) - 0.006, Math.abs(y - 1.274) - 0.008);
    add("Top", U(0.012, tri, cups, strap), () => [["Chest", 1]], { material: "Garment", h: 0.006 });
    const hips = sym(U(0.02, F.Pelvis, F.GluteL));
    // the cloth bridges the cleft between the glutes instead of following it
    const seat = (x, y, z) => smin(hips(x, y, z), ell([0, 0.9, -0.062], [0.07, 0.1, 0.07])(x, y, z), 0.03);
    // high-cut: a V front and back, a narrow strap over each hip
    const vcut = (x, y, z) => Math.max(seat(x, y, z) - 0.005, y - 1.0, (0.83 + 0.92 * Math.abs(x) - y) * 0.73);
    // the gusset: below the point of the V the cloth carries on down between the legs and up the back
    const pelvis = sym(F.Pelvis);
    const gusset = (x, y, z) => Math.max(pelvis(x, y, z) - 0.006, Math.abs(x) - 0.036, y - 0.88);
    const brief = (x, y, z) => smin(vcut(x, y, z), gusset(x, y, z), 0.012);
    const briefW = (x, y, z) => { const t = ss(0.97, 0.84, y) * 0.6 * ss(0.0, -0.05, z); return [["Hips", 1 - t], ["UpperLeg" + side(x), t]]; };
    add("Bottoms", brief, briefW, { material: "Garment", h: 0.006 });
  }
  return P;
}

// ───────────────────────────── skeleton ─────────────────────────────
// [name, parent, bind position]. Left-side bones are mirrored to make the right.
function boneTable() {
  const dx = B.legDx ?? 0, up = B.heels ?? 0; // in heels the whole figure stands higher
  const left = [
    ["LatL", "Chest", [0.07, 1.08, -0.07]],
    ["ShoulderL", "Chest", [0.045, 1.47, -0.005]],
    ["UpperArmL", "ShoulderL", SHOULDER],
    ["DeltL", "ShoulderL", SHOULDER],
    ["ArmpitL", "Chest", [0.2, 1.42, -0.02]],
    ["UpperArmTwistL", "UpperArmL", fromArm(0, -0.1, 0)],
    ["ForeArmL", "UpperArmTwistL", fromArm(0, -UPPER_ARM, 0)],
    ["HandL", "ForeArmL", fromArm(0, -(UPPER_ARM + FOREARM), 0)],
    ["UpperLegL", "Hips", [HIP[0] + dx, HIP[1], HIP[2]]],
    ["LowerLegL", "UpperLegL", [KNEE[0] + dx, KNEE[1], KNEE[2]]],
    ["FootL", "LowerLegL", [ANKLE[0] + dx, ANKLE[1], ANKLE[2]]],
  ];
  const centre = [
    ["Hips", null, [0, 0.96, 0]],
    ["Spine", "Hips", [0, 1.04, -0.01]],
    ["Chest", "Spine", [0, 1.22, -0.02]],
    ["Neck", "Chest", [0, 1.5, -0.022]],
    ["Head", "Neck", [0, 1.6, -0.008]],
  ];
  const toR = (n) => (n && /L$/.test(n) ? n.slice(0, -1) + "R" : n);
  return [...centre, ...left, ...left.map(([n, p, pos]) => [toR(n), toR(p), [-pos[0], pos[1], pos[2]]])].map(([n, p, pos]) => [n, p, [pos[0], pos[1] + up, pos[2]]]);
}

// ───────────────────────────── poses ─────────────────────────────
// Angles in degrees, written for the left side; the right is the exact mirror.
//   spine/chest/neck/head  forward (+) or backward (−) lean at that joint
//   clavicle               shoulder girdle raised
//   arm                    [angle of the upper arm from straight down, in the plane of the body; angle forward of that plane]
//   armTwist               upper arm turned outward about its own length (90 = biceps on top when the arm is level)
//   elbow, wrist           bend (toward the biceps side)
//   turn                   upper body turned toward the figure's left (the arms' directions stay as written, in the room)
//   look                   head turned toward the figure's left (at the neck)
//   deltFollow             how far the shoulder muscle's cap swings with the upper arm (1 = all the way; less for arms raised overhead)
//   armpit                 show the Armpit part (chest and lat swept up into the raised arm); it is shaped for AbsAndThighs
//   lat                    lat flared outward
//   latWide                lat made wider, outward from its inner edge (1 = unchanged); it stays joined to the torso
//   legOut, legTurn        thigh moved sideways; whole leg turned outward (toes out)
//   knee                   bend
const POSES = {
  Relaxed: { spine: -1, chest: -2, neck: 1, head: 2, clavicle: 0, arm: [17, 3], armTwist: -25, elbow: 20, wrist: 8, lat: 4, legOut: 3, legTurn: 7, knee: 0 },
  FrontDoubleBiceps: { spine: -3, chest: -6, neck: 5, head: 4, clavicle: 10, arm: [93, 2], armTwist: 90, elbow: 113, wrist: 40, lat: 8, legOut: 7, legTurn: 11, knee: 0 },
  // IFBB wording: "one leg 40-50 cm forward and to the side", arms raised "to shoulder level".
  // lead = the figure's left leg, set apart from the mirrored stance: thigh out and forward, toes turned out, foot pitched
  // (toes down); the right leg bends a little so both feet stay on the floor.
  FrontDoubleBicepsIFBB: { spine: -3, chest: -6, neck: 5, head: 4, clavicle: 10, arm: [90, 2], armTwist: 90, elbow: 113, wrist: 40, lat: 8, legOut: 4, legTurn: 9, knee: 0,
    lead: { out: 13, fwd: 17, turn: 24, knee: 6, footPitch: 6 } },
  // IFBB wording: "legs and feet in-line and up to 15 cm apart", "open hands, or clenched fists, against, or gripping,
  // the lower waist or obliques", lats expanded. Fists on the waist, elbows out to the sides and a little forward.
  FrontLatSpread: { spine: -2, chest: -6, neck: 4, head: 3, clavicle: 6, arm: [46, 8], armTwist: -84, elbow: 90, wrist: 14, lat: 6, latWide: 1.25, legOut: 0, legTurn: 7, knee: 0 },
  // IFBB wording: the arm nearest the judges bent "to a right-angle position, with the fist clenched", the other hand
  // grasping its wrist; "the leg nearest the judges will be bent at the knee and will rest on the toes"; chest expanded.
  // The figure's left side is the near side: show it from the figure's left.
  SideChest: { spine: -4, chest: -8, neck: 5, head: 3, turn: 16, clavicle: 4, arm: [12, 8], armTwist: -15, elbow: 95, wrist: 20, lat: 5, legOut: 0, legTurn: 4, knee: 0,
    right: { clavicle: 2, arm: [-10, 19], armTwist: -60, elbow: 74, wrist: 10 },
    lead: { out: 0, fwd: 22, turn: 0, knee: 54, footPitch: 35 } },
  // IFBB wording: "both arms behind his back, ... grasping the front arm by the wrist with his rear hand. The leg nearest
  // the judges will be bent at the knee and the foot will rest flat on the floor. The leg farthest to the judges will be
  // bent at the knee and the foot resting on the toes." The figure's left side is the near side.
  SideTriceps: { spine: -3, chest: -7, neck: 5, head: 3, turn: 10, clavicle: 2, arm: [6, -14], armTwist: -95, elbow: 46, wrist: 10, lat: 5, legOut: 0, legTurn: 4, knee: 0,
    right: { clavicle: 0, arm: [-8, -30], armTwist: -100, elbow: 37, wrist: 10 },
    lead: { out: 0, fwd: 18, turn: 0, knee: 30, footPitch: 0, restPitch: 35 } },
  // IFBB wording: "place both arms behind the head and ... one leg forward", "crunching the trunk slightly forward".
  AbsAndThighs: { spine: 6, chest: 7, neck: 0, head: 0, clavicle: 16, arm: [150, -15], armTwist: 140, elbow: 140, deltFollow: 1, armpit: true, wrist: 15, lat: 8, legOut: 3, legTurn: 8, knee: 0,
    lead: { out: 6, fwd: 21, turn: 12, knee: 10, footPitch: 0 } },
  // IFBB wording: "bend the arms and wrists as in the Front Double Biceps pose, and ... place one foot back, resting on
  // the toes". The clip still faces +Z: show it from behind. The left foot is the one set back.
  BackDoubleBiceps: { spine: -4, chest: -5, neck: 3, head: 2, clavicle: 10, arm: [90, -4], armTwist: 90, elbow: 113, wrist: 40, lat: 12, legOut: 4, legTurn: 9, knee: 0,
    lead: { out: 5, fwd: -3, turn: 10, knee: 30, footPitch: 38 } },
  // IFBB wording: "hands on his waist with his elbows kept wide, with the legs and feet in-line and up to 15 cm apart",
  // lats "as wide as possible", and "the opposite calf to that which was displayed during the back double biceps":
  // the right heel comes up a little (side: "right"). The clip still faces +Z: show it from behind.
  BackLatSpread: { spine: -1, chest: -3, neck: 3, head: 2, clavicle: 8, arm: [46, 6], armTwist: -84, elbow: 90, wrist: 14, lat: 8, latWide: 1.15, legOut: 0, legTurn: 7, knee: 0,
    lead: { side: "right", out: 2, fwd: 6, turn: 7, knee: 16, footPitch: 24 } },
  // Men's physique front pose: the figure's left hand resting on the hip (elbow out to the side and a little back), the
  // left leg moved slightly to the side, the right arm hanging a little away from the body with an open hand.
  // right = the right arm's own angles where they differ from the left's.
  MensPhysiqueFront: { spine: -2, chest: -5, neck: 3, head: 3, clavicle: 4, arm: [40, -12], armTwist: -75, elbow: 85, wrist: 10, lat: 9, legOut: 3, legTurn: 8, knee: 0,
    right: { clavicle: 2, arm: [22, 2], armTwist: -20, elbow: 14, wrist: 6 },
    lead: { out: 12, fwd: 3, turn: 20, knee: 2, footPitch: 0 } },
  // Men's physique back pose (the figure still faces +Z: look at it from behind): the same arms with the lats spread
  // wider, the left leg moved slightly back and to the side, resting on its toes.
  MensPhysiqueBack: { spine: -2, chest: -4, neck: 2, head: 2, clavicle: 5, arm: [42, -8], armTwist: -75, elbow: 85, wrist: 10, lat: 13, legOut: 3, legTurn: 8, knee: 0,
    right: { clavicle: 3, arm: [24, 0], armTwist: -20, elbow: 14, wrist: 6 },
    lead: { out: 11, fwd: -5, turn: 16, knee: 11, footPitch: 17 } },
  // Bikini front pose: the figure's left hand resting on the hip, the left leg moved slightly to the side with the knee
  // straight, the right arm hanging a little away from the body with an open hand; chest out, shoulders back.
  BikiniFront: { spine: -3, chest: -6, neck: 4, head: 3, clavicle: 2, arm: [41, -14], armTwist: -75, elbow: 86, wrist: 12, lat: 3, legOut: 2, legTurn: 6, knee: 0,
    right: { clavicle: 1, arm: [19, -2], armTwist: -20, elbow: 12, wrist: 8 },
    lead: { out: 11, fwd: 3, turn: 18, knee: 0, footPitch: 0 } },
  // WABBA Miss Bikini "facilitated basic stance from the front" (Athletes Rulebook Rev 01-2026, p.11): legs at least hip-width
  // apart, knees extended, heels on the ground, centre of gravity in the middle, hips slightly back with no rotation, chest and
  // shoulders lifted, one hand on the hip, the other hand slightly flexed at the side with the forearm vertical and the palm out.
  WabbaBikiniFront: { spine: -5, chest: -6, neck: 4, head: 3, clavicle: 2, arm: [41, -14], armTwist: -75, elbow: 86, wrist: 12, lat: 5, legOut: 7, legTurn: 10, knee: 0,
    right: { clavicle: 1, arm: [24, -2], armTwist: -80, elbow: 24, wrist: -28 } },
  // WABBA Miss Bikini side position, left side to the judges (Athletes Rulebook Rev 01-2026, p.11): the leg in front of the judges
  // bent with its heel off the ground, the other leg extended, feet next to each other; hips pushed back; upper body turned
  // toward the judges, chest lifted; the near arm off the trunk with the forearm vertical and the palm out; other hand on the waist.
  WabbaBikiniSide: { spine: -7, chest: -3, neck: 3, head: 2, turn: 40, look: 35, clavicle: 2, arm: [24, -2], armTwist: -80, elbow: 24, wrist: -28, lat: 4, legOut: 0, legTurn: 3, knee: 0,
    right: { clavicle: 2, arm: [41, -14], armTwist: -75, elbow: 86, wrist: 12 },
    lead: { out: 0, fwd: 8, turn: 3, knee: 30, footPitch: 25 } },
  // Bikini back stance (shown from behind): the same hand on the hip and leg to the side, the lower back a little arched
  BikiniBack: { spine: -8, chest: -3, neck: 2, head: 2, clavicle: 2, arm: [41, -14], armTwist: -75, elbow: 86, wrist: 12, lat: 3, legOut: 2, legTurn: 6, knee: 0,
    right: { clavicle: 1, arm: [19, -2], armTwist: -20, elbow: 12, wrist: 8 },
    lead: { out: 12, fwd: 0, turn: 14, knee: 0, footPitch: 0 } },
};

const qAxis = (axis, deg) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...axis).normalize(), deg * RAD);
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];

/** Local rotation for every bone, plus the hips height that keeps the feet on the floor. */
function solvePose(p, table) {
  const q = {};
  const I = () => new THREE.Quaternion();
  q.Hips = I();
  // turn: the upper body turned toward the figure's left, half at the waist and half at the chest
  q.Spine = qAxis(Y, (p.turn ?? 0) / 2).multiply(qAxis(X, p.spine));
  q.Chest = qAxis(Y, (p.turn ?? 0) / 2).multiply(qAxis(X, p.chest));
  q.Neck = qAxis(Y, p.look ?? 0).multiply(qAxis(X, p.neck));
  q.Head = qAxis(X, p.head);
  q.LatL = qAxis(Z, -p.lat);
  /** One arm's joints from a pose's angles, written as the left arm. */
  const mirrorQ = (l) => new THREE.Quaternion(l.x, -l.y, -l.z, l.w);
  const armOf = (s, rightSide = false) => {
    const o = { ShoulderL: qAxis(Z, s.clavicle) };
    // upper arm: swing the bind direction onto the wanted direction, in world space
    const [a, f] = s.arm;
    const want = new THREE.Vector3(Math.sin(a * RAD) * Math.cos(f * RAD), -Math.cos(a * RAD) * Math.cos(f * RAD), Math.sin(f * RAD));
    const swingWorld = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(...ARM_DIR), want);
    const trunk = rightSide ? mirrorQ(q.Spine).multiply(mirrorQ(q.Chest)) : q.Spine.clone().multiply(q.Chest);
    const parentWorld = trunk.multiply(o.ShoulderL);
    o.UpperArmL = parentWorld.clone().invert().multiply(swingWorld);
    o.DeltL = new THREE.Quaternion().slerp(o.UpperArmL, s.deltFollow ?? 1);
    o.UpperArmTwistL = qAxis(ARM_DIR, -s.armTwist);
    o.ForeArmL = qAxis(ARM_OUT, -s.elbow);
    o.HandL = qAxis(ARM_OUT, -s.wrist);
    return o;
  };
  Object.assign(q, armOf(p));
  // leg: turn out about its own length, then move sideways; the foot stays flat on the floor
  q.UpperLegL = qAxis(Z, p.legOut).multiply(qAxis(Y, p.legTurn));
  q.LowerLegL = qAxis(X, p.knee);
  const shinWorld = q.UpperLegL.clone().multiply(q.LowerLegL);
  q.FootL = shinWorld.clone().invert().multiply(qAxis(Y, p.legTurn + 2));
  // mirror: a rotation (x, y, z, w) reflected in the body's mid-plane is (x, −y, −z, w)
  for (const name of Object.keys(q)) if (/L$/.test(name)) { const l = q[name]; q[name.slice(0, -1) + "R"] = new THREE.Quaternion(l.x, -l.y, -l.z, l.w); }
  if (p.right || p.turn) for (const [name, l] of Object.entries(armOf({ ...p, ...p.right }, true))) q[name.slice(0, -1) + "R"] = new THREE.Quaternion(l.x, -l.y, -l.z, l.w);
  // hips height: where does the ankle end up?
  const pos = Object.fromEntries(table.map(([n, , at]) => [n, new THREE.Vector3(...at)]));
  const thighBind = pos.LowerLegL.clone().sub(pos.UpperLegL), shinBind = pos.FootL.clone().sub(pos.LowerLegL);
  if (p.lead) {
    // one leg set apart (the left): the hips come down until its foot is on the floor, and the other knee bends to match
    const L = p.lead;
    q.UpperLegL = qAxis(Z, L.out).multiply(qAxis(X, -L.fwd)).multiply(qAxis(Y, L.turn));
    q.LowerLegL = qAxis(X, L.knee ?? 0);
    const leadShin = q.UpperLegL.clone().multiply(q.LowerLegL);
    q.FootL = leadShin.clone().invert().multiply(qAxis(Y, L.turn + 2)).multiply(qAxis(X, L.footPitch ?? 0));
    const leadAnkleY = pos.UpperLegL.y + thighBind.clone().applyQuaternion(q.UpperLegL).y + shinBind.clone().applyQuaternion(leadShin).y;
    const lift = 0.15 * Math.sin((L.footPitch ?? 0) * RAD); // the ankle rises when the foot pitches onto its front
    const hipsY = pos.Hips.y + (pos.FootL.y + lift - leadAnkleY);
    // support leg: thigh forward by a, knee bent by a + b, so the ankle stays under the hip at the new height
    const T = thighBind.length(), S = shinBind.length();
    const restLift = 0.15 * Math.sin((L.restPitch ?? 0) * RAD); // restPitch: the other foot up on its toes
    const drop = (pos.UpperLegL.y + hipsY - pos.Hips.y - pos.FootL.y - restLift) / Math.cos(p.legOut * RAD);
    let lo = 0, hi = 60 * RAD;
    const reach = (a) => T * Math.cos(a) + S * Math.cos(Math.asin(Math.min(1, (T * Math.sin(a)) / S)));
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (reach(mid) > drop) lo = mid; else hi = mid; }
    const a = lo / RAD, b = Math.asin(Math.min(1, (T * Math.sin(lo)) / S)) / RAD;
    const upper = qAxis(Z, p.legOut).multiply(qAxis(X, -a)).multiply(qAxis(Y, p.legTurn));
    const lower = qAxis(X, a + b);
    const foot = upper.clone().multiply(lower).invert().multiply(qAxis(Y, p.legTurn + 2)).multiply(qAxis(X, L.restPitch ?? 0));
    const mirror = (l) => new THREE.Quaternion(l.x, -l.y, -l.z, l.w);
    q.UpperLegR = mirror(upper); q.LowerLegR = mirror(lower); q.FootR = mirror(foot);
    // side: "right" = the right leg is the one set apart: swap the two legs through the mid-plane
    if (L.side === "right") for (const n of ["UpperLeg", "LowerLeg", "Foot"]) { const l = q[n + "L"], r = q[n + "R"]; q[n + "L"] = mirror(r); q[n + "R"] = mirror(l); }
    return { q, hipsY };
  }
  const thigh = thighBind.clone().applyQuaternion(q.UpperLegL);
  const shin = shinBind.clone().applyQuaternion(shinWorld);
  const ankleY = pos.UpperLegL.y + thigh.y + shin.y;
  return { q, hipsY: pos.Hips.y + (pos.FootL.y - ankleY) };
}

// ───────────────────────────── meshing (surface nets) ─────────────────────────────
const SCAN = { min: [-0.78, -0.11, -0.27], max: [0.78, 1.86, 0.3], step: 0.016 };

function polygonize(sdf, h) {
  // where is the shape?
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let x = SCAN.min[0]; x <= SCAN.max[0]; x += SCAN.step)
    for (let y = SCAN.min[1]; y <= SCAN.max[1]; y += SCAN.step)
      for (let z = SCAN.min[2]; z <= SCAN.max[2]; z += SCAN.step)
        if (sdf(x, y, z) < SCAN.step) {
          if (x < mn[0]) mn[0] = x; if (x > mx[0]) mx[0] = x;
          if (y < mn[1]) mn[1] = y; if (y > mx[1]) mx[1] = y;
          if (z < mn[2]) mn[2] = z; if (z > mx[2]) mx[2] = z;
        }
  if (mn[0] > mx[0]) throw new Error("empty shape");
  const pad = SCAN.step + 2 * h;
  const o = [0, 1, 2].map((a) => Math.floor((mn[a] - pad) / h) * h);
  const n = [0, 1, 2].map((a) => Math.ceil((mx[a] + pad - o[a]) / h) + 1);
  const [nx, ny, nz] = n;
  const val = new Float32Array(nx * ny * nz);
  const at = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) val[at(i, j, k)] = sdf(o[0] + i * h, o[1] + j * h, o[2] + k * h);

  // one vertex in every cell the surface passes through
  const cx = nx - 1, cy = ny - 1;
  const cell = new Int32Array(cx * cy * (nz - 1)).fill(-1);
  const cat = (i, j, k) => i + cx * (j + cy * k);
  const pos = [];
  const corner = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0;
    for (let c = 0; c < 8; c++) { v[c] = val[at(i + corner[c][0], j + corner[c][1], k + corner[c][2])]; if (v[c] < 0) neg++; }
    if (neg === 0 || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of edges) {
      if (v[a] < 0 === v[b] < 0) continue;
      const t = v[a] / (v[a] - v[b]);
      sx += corner[a][0] + t * (corner[b][0] - corner[a][0]);
      sy += corner[a][1] + t * (corner[b][1] - corner[a][1]);
      sz += corner[a][2] + t * (corner[b][2] - corner[a][2]);
      cnt++;
    }
    cell[cat(i, j, k)] = pos.length / 3;
    pos.push(o[0] + (i + sx / cnt) * h, o[1] + (j + sy / cnt) * h, o[2] + (k + sz / cnt) * h);
  }

  // settle each vertex onto the surface and take its normal from the shape itself (smooth shading)
  const nrm = new Array(pos.length);
  const e = 0.0015;
  const grad = (x, y, z) => {
    const gx = sdf(x + e, y, z) - sdf(x - e, y, z), gy = sdf(x, y + e, z) - sdf(x, y - e, z), gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const l = Math.hypot(gx, gy, gz) || 1;
    return [gx / l, gy / l, gz / l];
  };
  for (let i = 0; i < pos.length; i += 3) {
    let x = pos[i], y = pos[i + 1], z = pos[i + 2];
    for (let it = 0; it < 2; it++) {
      const g = grad(x, y, z);
      const d = Math.max(-h * 0.5, Math.min(h * 0.5, sdf(x, y, z)));
      x -= g[0] * d; y -= g[1] * d; z -= g[2] * d;
    }
    const g = grad(x, y, z);
    pos[i] = x; pos[i + 1] = y; pos[i + 2] = z;
    nrm[i] = g[0]; nrm[i + 1] = g[1]; nrm[i + 2] = g[2];
  }

  // a quad around every grid edge the surface crosses
  const idx = [];
  const tri = (a, b, c) => {
    if (a === b || b === c || a === c) return;
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const wx = pos[c * 3] - pos[a * 3], wy = pos[c * 3 + 1] - pos[a * 3 + 1], wz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const fx = uy * wz - uz * wy, fy = uz * wx - ux * wz, fz = ux * wy - uy * wx;
    const facing = fx * (nrm[a * 3] + nrm[b * 3] + nrm[c * 3]) + fy * (nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1]) + fz * (nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2]);
    if (facing >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };
  const d2 = (a, b) => (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
  const quad = (a, b, c, d) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (d2(a, c) <= d2(b, d)) { tri(a, b, c); tri(a, c, d); } else { tri(a, b, d); tri(b, c, d); }
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = val[at(i, j, k)] < 0;
    if (s !== val[at(i + 1, j, k)] < 0) quad(cell[cat(i, j - 1, k - 1)], cell[cat(i, j, k - 1)], cell[cat(i, j, k)], cell[cat(i, j - 1, k)]);
    if (s !== val[at(i, j + 1, k)] < 0) quad(cell[cat(i - 1, j, k - 1)], cell[cat(i, j, k - 1)], cell[cat(i, j, k)], cell[cat(i - 1, j, k)]);
    if (s !== val[at(i, j, k + 1)] < 0) quad(cell[cat(i - 1, j - 1, k)], cell[cat(i, j - 1, k)], cell[cat(i, j, k)], cell[cat(i - 1, j, k)]);
  }
  return { pos, nrm, idx };
}

// ───────────────────────────── assembly ─────────────────────────────
const BONE = (n) => "Bone" + n;

function toGeometry(m, weightsOf, boneIndex, mirrored, up = 0) {
  const count = m.pos.length / 3;
  const P = new Float32Array(count * 3), N = new Float32Array(count * 3), SI = new Uint16Array(count * 4), SW = new Float32Array(count * 4);
  const sx = mirrored ? -1 : 1;
  for (let i = 0; i < count; i++) {
    const x = m.pos[i * 3], y = m.pos[i * 3 + 1], z = m.pos[i * 3 + 2];
    P[i * 3] = sx * x; P[i * 3 + 1] = y + up; P[i * 3 + 2] = z;
    N[i * 3] = sx * m.nrm[i * 3]; N[i * 3 + 1] = m.nrm[i * 3 + 1]; N[i * 3 + 2] = m.nrm[i * 3 + 2];
    let w = weightsOf(x, y, z).filter(([, wt]) => wt > 0.004).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = w.reduce((s, [, wt]) => s + wt, 0);
    w.forEach(([name, wt], k) => {
      if (mirrored) name = /L$/.test(name) ? name.slice(0, -1) + "R" : /R$/.test(name) ? name.slice(0, -1) + "L" : name;
      const bi = boneIndex.get(name);
      if (bi === undefined) throw new Error("no bone " + name);
      SI[i * 4 + k] = bi;
      SW[i * 4 + k] = wt / total;
    });
  }
  const idx = m.idx.slice();
  if (mirrored) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(P, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  g.setAttribute("skinIndex", new THREE.BufferAttribute(SI, 4));
  g.setAttribute("skinWeight", new THREE.BufferAttribute(SW, 4));
  g.setIndex(new THREE.BufferAttribute(count > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  return g;
}

export async function buildFigure(build = "bodybuilding") {
  const t0 = performance.now();
  B = BUILDS[build];
  if (!B) throw new Error(`no build "${build}" (have: ${Object.keys(BUILDS).join(", ")})`);
  SHOULDER[0] = SHOULDER_X * (B.chest?.[0] ?? 1);
  const up = B.heels ?? 0;
  const root = new THREE.Group();
  root.name = "Figure";

  // skeleton
  const table = boneTable();
  const bones = new Map();
  const world = new Map(table.map(([n, , at]) => [n, new THREE.Vector3(...at)]));
  for (const [name, parent, at] of table) {
    const b = new THREE.Bone();
    b.name = BONE(name);
    b.position.set(...at);
    if (parent) { b.position.sub(world.get(parent)); bones.get(parent).add(b); } else root.add(b);
    bones.set(name, b);
  }
  root.updateMatrixWorld(true);
  const boneList = table.map(([n]) => bones.get(n));
  const boneIndex = new Map(table.map(([n], i) => [n, i]));
  const skeleton = new THREE.Skeleton(boneList);

  // meshes
  const material = new THREE.MeshStandardMaterial({ name: "Figure", color: 0xf4f1ec, roughness: 0.8, metalness: 0 });
  const report = [];
  let triangles = 0;
  const bounds = new THREE.Box3();
  const garment = new THREE.MeshStandardMaterial({ name: "Garment", color: 0x34343a, roughness: 0.85, metalness: 0 });
  const addMesh = (name, geometry, mat) => {
    const mesh = new THREE.SkinnedMesh(geometry, mat === "Garment" ? garment : material);
    mesh.name = name;
    root.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
    geometry.computeBoundingBox();
    bounds.union(geometry.boundingBox);
    const n = geometry.index.count / 3;
    triangles += n;
    report.push({ name, triangles: n });
  };
  for (const part of parts()) {
    const m = polygonize(part.shape, part.h);
    if (part.mirror) {
      const base = part.name.slice(0, -1);
      addMesh(base + "L", toGeometry(m, part.weights, boneIndex, false, up), part.material);
      addMesh(base + "R", toGeometry(m, part.weights, boneIndex, true, up), part.material);
    } else addMesh(part.name, toGeometry(m, part.weights, boneIndex, false, up), part.material);
  }

  // clips: one held pose each
  const clips = [];
  const wideLats = B.clips.some((n) => POSES[n].latWide);
  const armpits = B.clips.some((n) => POSES[n].armpit);
  for (const [name, spec] of Object.entries(POSES).filter(([n]) => B.clips.includes(n))) {
    const { q, hipsY } = solvePose(spec, table);
    const tracks = [];
    for (const [bn] of table) {
      const r = q[bn] ?? new THREE.Quaternion();
      tracks.push(new THREE.QuaternionKeyframeTrack(`${BONE(bn)}.quaternion`, [0, 1], [r.x, r.y, r.z, r.w, r.x, r.y, r.z, r.w]));
    }
    // lat width: only in builds where a pose asks for it (every clip of that build then carries the track, so clips blend)
    if (wideLats) for (const bn of ["LatL", "LatR"]) { const w = spec.latWide ?? 1; tracks.push(new THREE.VectorKeyframeTrack(`${BONE(bn)}.scale`, [0, 1], [w, 1, 1, w, 1, 1])); }
    if (armpits) for (const bn of ["ArmpitL", "ArmpitR"]) { const w = spec.armpit ? 1 : 0.001; tracks.push(new THREE.VectorKeyframeTrack(`${BONE(bn)}.scale`, [0, 1], [w, w, w, w, w, w])); }
    const hp = bones.get("Hips").position;
    tracks.push(new THREE.VectorKeyframeTrack(`${BONE("Hips")}.position`, [0, 1], [hp.x, hipsY, hp.z, hp.x, hipsY, hp.z]));
    clips.push(new THREE.AnimationClip(name, 1, tracks));
    // where the pose puts the joints (for checking a pose by numbers)
    for (const [bn] of table) bones.get(bn).quaternion.copy(q[bn] ?? new THREE.Quaternion());
    const keepY = hp.y;
    hp.y = hipsY;
    root.updateMatrixWorld(true);
    const at = (bn) => new THREE.Vector3().setFromMatrixPosition(bones.get(bn).matrixWorld).toArray().map((v) => v.toFixed(3)).join(", ");
    console.log(`${name}: shoulder ${at("UpperArmL")} | elbow ${at("ForeArmL")} | wrist ${at("HandL")} | head ${at("Head")} | ankle ${at("FootL")}` + (spec.right ? ` | right elbow ${at("ForeArmR")} | right wrist ${at("HandR")} | right ankle ${at("FootR")}` : ""));
    { // the left arm's joints in the chest's own bind space (for shaping parts that must meet a posed arm)
      const ch = bones.get("Chest"), cb = table.find(([n]) => n === "Chest")[2];
      const inChest = (bn) => { const v = ch.worldToLocal(new THREE.Vector3().setFromMatrixPosition(bones.get(bn).matrixWorld)); return [v.x + cb[0], v.y + cb[1], v.z + cb[2]].map((n) => n.toFixed(3)).join(", "); };
      console.log(`  in chest space: shoulder ${inChest("UpperArmL")} | elbow ${inChest("ForeArmL")} | wrist ${inChest("HandL")}`);
    }
    for (const [bn] of table) bones.get(bn).quaternion.identity();
    hp.y = keepY;
    root.updateMatrixWorld(true);
  }

  const scene = new THREE.Scene();
  scene.add(root);
  const buffer = await new GLTFExporter().parseAsync(scene, { binary: true, animations: clips, onlyVisible: false });
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  console.log(`built in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  return { file: B.file, base64: btoa(bin), triangles, parts: report, bones: boneList.map((b) => b.name), bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() } };
}
