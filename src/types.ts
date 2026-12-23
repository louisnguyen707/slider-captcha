export type CaptchaType = "rotate" | "slide";
export type Difficulty = 1 | 2 | 3;
export type Lang = "vi" | "en";

/** Who is asking. Built by the HTTP layer from auth, cookies and headers. */
export interface RequestContext {
  userId: string;
  deviceId: string;
  sessionId: string;
  ip: string;
  userAgent: string;
}

export interface Binding {
  userId: string;
  deviceId: string;
  sessionId: string;
  ipPrefix: string;
}

export interface RotateAnswer {
  kind: "rotate";
  /** Clockwise rotation the user must apply, in degrees [0, 360). */
  angleDeg: number;
}

export interface SlideAnswer {
  kind: "slide";
  /** Top-left of the real hole, native px. */
  x: number;
  y: number;
}

export interface Geometry {
  /** slide: background width; rotate: image diameter. */
  nativeWidth: number;
  nativeHeight: number;
  sliderTrack: number;
  /** slide only: piece bounding-box size (square). */
  pieceSize?: number;
  /** rotate only: inner disc radius. */
  innerRadius?: number;
}

export type ChallengeStatus = "issued" | "passed" | "failed" | "expired";

/** Server-side only. Never serialized to the client. */
export interface Challenge {
  id: string;
  type: CaptchaType;
  scene: string;
  scope: string;
  lang: Lang;
  binding: Binding;
  answer: RotateAnswer | SlideAnswer;
  tolerance: number;
  geometry: Geometry;
  difficulty: Difficulty;
  issuedAt: number;
  expiresAt: number;
  status: ChallengeStatus;
}

/** What the client receives. */
export interface ChallengeDTO {
  challengeId: string;
  type: CaptchaType;
  expiresIn: number;
  prompt: string;
  images: { outer?: string; inner?: string; background?: string; piece?: string };
  /** slide only: y is not secret, x is. */
  pieceY?: number;
  pieceSize?: number;
  innerRadius?: number;
  nativeWidth: number;
  nativeHeight: number;
  sliderTrack: number;
}

/** [ms since pointerdown, slider position in track units, vertical offset in CSS px] */
export type TrajectoryPoint = [t: number, x: number, y: number];

export interface SubmissionMeta {
  pointerType: "mouse" | "touch" | "pen";
  /** All recorded events had isTrusted === true. */
  trusted: boolean;
  renderWidth: number;
  dpr: number;
}

/** Client-reported environment hints. Unsigned, so only soft signals. */
export interface ClientEnv {
  webdriver?: boolean;
  languages?: string[];
  touchPoints?: number;
}

export interface Submission {
  challengeId: string;
  position: number;
  trajectory: TrajectoryPoint[];
  meta: SubmissionMeta;
  env?: ClientEnv;
}

export type VerifyOutcome = "pass" | "fail" | "step_up" | "locked" | "expired";

export interface VerifyResult {
  result: VerifyOutcome;
  token?: string;
  next?: ChallengeDTO;
  retryAfterMs?: number;
}

export interface TokenPayload {
  jti: string;
  cid: string;
  sub: string;
  dev: string;
  scope: string;
  iat: number;
  exp: number;
}
