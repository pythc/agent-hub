type Point = [number, number];

export interface FluidPose {
  outline: readonly Point[];
  eyes: Point;
  eyeOpacity: number;
  squeeze: number;
  sway: number;
  aperture: number;
  separation: number;
  surfaceMix: number;
}

const ground = 88;
const center = 50;
const restSpriteScale = 0.86 * 1.08;
const outlineSamples = 48;
const ringOuter = 37.5;
const ringInner = 23;
const eyeHandoff = 0.55;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;

function sampleOutline(points: readonly Point[]): Point[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths[i] = lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  let segment = 0;
  return Array.from({ length: outlineSamples }, (_, index) => {
    const offset = index / outlineSamples * lengths[lengths.length - 1];
    while (lengths[segment + 1] < offset) segment++;
    const t = (offset - lengths[segment]) / (lengths[segment + 1] - lengths[segment]);
    const [x, y] = points[segment];
    const [nextX, nextY] = points[segment + 1];
    return [mix(x, nextX, t), mix(y, nextY, t)];
  });
}

function originalOutline() {
  let start: Point = [50, 12];
  const curves: [Point, Point, Point][] = [
    [[64, 11.5], [80, 16], [84, 30]],
    [[88, 44], [79, 51.7], [73.8, 55.1]],
    [[69.3, 58.1], [69.5, 60.7], [73.3, 64.4]],
    [[77, 68], [85.1, 73.6], [83.5, 80.7]],
    [[82.1, 86.6], [75.2, 88.1], [67.3, 87.7]],
    [[57.9, 87.3], [53.1, 82], [48.4, 74.8]],
    [[45.9, 70.9], [43.8, 70.1], [42.5, 76.2]],
    [[41, 82.9], [38.8, 89], [25.7, 88.2]],
    [[15, 87.6], [12.3, 84.7], [12.4, 74.4]],
    [[12.5, 62.7], [12.6, 50.4], [15, 38.1]],
    [[18.8, 19.1], [32.4, 12.6], [50, 12]],
  ];
  const points = [start];
  for (const [a, b, end] of curves) {
    for (let sample = 1; sample <= 12; sample++) {
      const t = sample / 12;
      const u = 1 - t;
      const coordinate = (axis: 0 | 1) => u ** 3 * start[axis] + 3 * u * u * t * a[axis]
        + 3 * u * t * t * b[axis] + t ** 3 * end[axis];
      points.push([coordinate(0), coordinate(1)]);
    }
    start = end;
  }
  return sampleOutline(points);
}

function rest(outline: Point[], eyes: Point, aperture = 0, separation = 0): FluidPose {
  return { outline, eyes, eyeOpacity: 0, squeeze: 0, sway: 0, aperture, separation, surfaceMix: aperture };
}

function smooth(progress: number) {
  const t = clamp(progress);
  return t * t * (3 - 2 * t);
}

const settling = [
  { at: 0.24, squeeze: -0.32, sway: 1 },
  { at: 0.58, squeeze: 0.095, sway: -0.32 },
  { at: 0.80, squeeze: -0.025, sway: 0.12 },
  { at: 1, squeeze: 0, sway: 0 },
];

export function flowBetween(from: FluidPose, to: FluidPose) {
  const opening = to.aperture > from.aperture;
  const direction = to.eyes[0] < from.eyes[0] ? -1 : 1;
  const phases = [{ at: 0, squeeze: from.squeeze, sway: from.sway },
    ...settling.map(phase => ({ ...phase, sway: phase.sway * direction }))];
  const delays = to.outline.map(([x, y]) => 0.04 + 0.14 * clamp(y / 100)
    + 0.09 * clamp(0.5 - direction * (x - center) / 100));
  const outline: Point[] = from.outline.map(([x, y]) => [x, y]);
  const pose: FluidPose = { ...from, outline, eyes: [...from.eyes] };

  return (progress: number): FluidPose => {
    if (progress <= 0) return from;
    if (progress >= 1) return to;

    const phaseIndex = phases.findIndex(phase => progress <= phase.at);
    const previous = phases[phaseIndex - 1];
    const next = phases[phaseIndex];
    const phase = smooth((progress - previous.at) / (next.at - previous.at));
    pose.squeeze = mix(previous.squeeze, next.squeeze, phase);
    pose.sway = mix(previous.sway, next.sway, phase);

    for (let index = 0; index < outline.length; index++) {
      const amount = smooth((progress - delays[index]) / 0.56);
      outline[index][0] = mix(from.outline[index][0], to.outline[index][0], amount);
      outline[index][1] = mix(from.outline[index][1], to.outline[index][1], amount);
    }

    const gaze = smooth((progress - 0.20) / 0.68);
    pose.eyes[0] = mix(from.eyes[0], to.eyes[0], gaze);
    pose.eyes[1] = mix(from.eyes[1], to.eyes[1], gaze);
    pose.aperture = mix(from.aperture, to.aperture, smooth(opening ? (progress - 0.29) / 0.49 : progress / 0.52));
    pose.separation = mix(from.separation, to.separation, smooth(opening ? (progress - 0.54) / 0.46 : progress / 0.32));
    pose.surfaceMix = mix(from.surfaceMix, to.surfaceMix, smooth(opening ? progress / 0.24 : (progress - 0.77) / 0.23));
    const eyeOpacity = opening
      ? smooth((pose.surfaceMix - eyeHandoff) / (1 - eyeHandoff)) * (1 - smooth(pose.aperture * 2.4))
      : 0;
    pose.eyeOpacity = mix(from.eyeOpacity, eyeOpacity, smooth(progress / 0.16));
    return pose;
  };
}

function liquidPoint([x, y]: Point, { squeeze, sway }: FluidPose): Point {
  const depth = clamp((ground - y) / 76);
  const spread = 1 - squeeze * (1.01 - 0.36 * depth);
  const lean = 16 * depth ** 1.7 - 3 * (1 - depth) ** 2;
  const wave = 4.5 * (x - center) / 40 * Math.sin(Math.PI * depth);
  return [center + (x - center) * spread + sway * lean,
    ground + (y - ground) * (1 + squeeze) + sway * wave];
}

const number = (value: number) => value.toFixed(2);
const pair = (x: number, y: number) => number(x) + ' ' + number(y);

function contourPath(points: readonly Point[]) {
  const point = (index: number) => points[(index + points.length) % points.length];
  let path = 'M' + pair(...points[0]);
  for (let index = 0; index < points.length; index++) {
    const [x, y] = point(index);
    const [previousX, previousY] = point(index - 1);
    const [nextX, nextY] = point(index + 1);
    const [afterX, afterY] = point(index + 2);
    path += 'C' + pair(x + (nextX - previousX) / 6, y + (nextY - previousY) / 6) + ' '
      + pair(nextX - (afterX - x) / 6, nextY - (afterY - y) / 6) + ' ' + pair(nextX, nextY);
  }
  return path + 'Z';
}

export function fluidOutline(pose: FluidPose) {
  return contourPath(pose.outline.map(point => liquidPoint(point, pose)));
}

function polar(radius: number, angle: number, origin: Point = [center, center]): Point {
  return [origin[0] + radius * Math.cos(angle), origin[1] + radius * Math.sin(angle)];
}

function matchSpriteScale([x, y]: Point): Point {
  return [mix(center, x, restSpriteScale), mix(center, y, restSpriteScale)];
}

export const roppoRestPose = rest(originalOutline().map(matchSpriteScale), matchSpriteScale([57.25, 37.4]));
export const roppoRequestPose = rest(Array.from({ length: outlineSamples }, (_, index) =>
  polar(ringOuter, -Math.PI / 2 + 2 * Math.PI * index / outlineSamples)), [50, 45], 1, 1);

const innerCircle = Array.from({ length: 32 }, (_, index) => polar(ringInner, 2 * Math.PI * index / 32));
const rim = (ringOuter + ringInner) / 2;
const capRadius = (ringOuter - ringInner) / 2;

function seamSide(angle: number, direction: number) {
  const origin = polar(rim, angle);
  const arc = Array.from({ length: 13 }, (_, index) => polar(capRadius, angle + direction * Math.PI * index / 12, origin));
  return [
    polar(ringOuter + 12, angle - direction * 0.075),
    polar(ringOuter + 1.2, angle - direction * 0.042),
    polar(ringOuter + 0.06, angle - direction * 0.018),
    ...arc,
    polar(ringInner - 0.06, angle - direction * 0.018),
    polar(ringInner - 1.2, angle - direction * 0.042),
    polar(ringInner - 11, angle - direction * 0.075),
  ];
}

const seams = [-Math.PI / 2, Math.PI / 6, 5 * Math.PI / 6].map(angle => {
  const left = angle - 0.35;
  const right = angle + 0.35;
  return { root: polar(ringInner, angle), outline: [...seamSide(right, -1), ...seamSide(left, 1).reverse()] };
});

export function fluidCutouts(pose: FluidPose) {
  if (pose.aperture <= 0) return '';
  let path = contourPath(innerCircle.map(([x, y]) => liquidPoint([
    mix(center, x, pose.aperture), mix(center, y, pose.aperture),
  ], pose)));

  for (const [index, seam] of seams.entries()) {
    const delay = index * 0.08;
    const reach = smooth((pose.separation - delay) / (1 - delay));
    if (reach <= 0) continue;
    path += contourPath(seam.outline.map(([x, y]) => liquidPoint([
      mix(seam.root[0], x, reach), mix(seam.root[1], y, reach),
    ], pose)));
  }
  return path;
}

export function nativeEyeOpacity(pose: FluidPose) {
  return 1 - smooth(pose.surfaceMix / eyeHandoff);
}

export function fluidEyes(pose: FluidPose) {
  const position = liquidPoint(pose.eyes, pose);
  return `translate(${pair(...position)}) rotate(${number(6 * pose.sway)}) scale(${pair(1 - 0.32 * pose.squeeze, 1 + 0.92 * pose.squeeze)})`;
}
