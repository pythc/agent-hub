export type RoppoBodyShape =
  | 'sphere'
  | 'teardrop'
  | 'hex'
  | 'pebble'
  | 'squircle';

export type RoppoBotState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'streaming'
  | 'searching'
  | 'reading'
  | 'working'
  | 'coding'
  | 'running'
  | 'computing'
  | 'controlling'
  | 'waiting'
  | 'blocked'
  | 'finished'
  | 'failed'
  | 'sleeping'
  | 'waking'
  | 'happy'
  | 'excited'
  | 'laughing'
  | 'proud'
  | 'curious'
  | 'playful'
  | 'shy'
  | 'surprised'
  | 'suspicious'
  | 'angry'
  | 'confused'
  | 'sad'
  | 'drowsy'
  | 'bored'
  | 'scared'
  | 'celebrate'
  | 'approving'
  | 'orbit'
  | 'radar'
  | 'progress'
  | 'spawning'
  | 'loading'
  | 'dictating'
  | 'sending'
  | 'receiving'
  | 'uploading'
  | 'writing'
  | 'alerting'
  | 'bouncing'
  | 'powering-down'
  | 'humming'
  | 'notifying';

export interface RoppoBotTheme {
  inkPaint?: string;
  spotPaint?: string;
  ink?: [number, number, number];
  spot?: [number, number, number];
  cutout?: boolean;
}

export interface CreateRoppoBotOptions {
  size?: number;
  body?: RoppoBodyShape;
  state?: RoppoBotState | string;
  seed?: string | number;
  follow?: boolean;
  compact?: boolean;
  zoomMul?: number;
  timeScale?: number;
  firstPhase?: number;
  theme?: RoppoBotTheme;
  data?: unknown;
}

export interface RoppoBotInstance {
  ready: Promise<void>;
  readonly state: string;
  readonly clip: string | null;
  readonly el: SVGSVGElement | null;
  setState: (state: RoppoBotState | string) => void;
  setBody: (body: RoppoBodyShape, opts?: { isInstant?: boolean }) => void;
  setExpression: (name: string, opts?: { throughBlink?: boolean }) => void;
  blink: () => void;
  look: (dir: 'left' | 'right' | 'up' | 'down' | 'center') => void;
  poke: (kind: 'spin' | 'bounce' | 'nod', turns?: number) => void;
  setGaze: (gaze: [number, number] | null) => void;
  setProximityGaze: (nx: number, ny: number, weight: number) => void;
  setTimeScale: (scale: number) => void;
  setFollow: (follow: boolean) => void;
  setCompact: (compact: boolean) => void;
  destroy: () => void;
}

export function createRoppoBot(
  container: HTMLElement,
  opts?: CreateRoppoBotOptions
): RoppoBotInstance;
