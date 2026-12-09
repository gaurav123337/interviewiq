export type LevelId = "junior" | "mid" | "senior" | "staff" | "principal" | "cto" | "ceo";

export type View = "landing" | "onboard" | "interview" | "results" | "drill" | "bank" | "history" | "settings" | "planner" | "roadmap" | "playground" | "admin" | "progress" | "team" | "account" | "legal" | "jobs" | "resources" | "counselor" | "systemDesign" | "learn" | "learn-detail" | "articles" | "sources";

export interface Level {
  id: LevelId;
  name: string;
  icon: string;
  years: string;
  blurb: string;
  focus: string;
}

/** One interview question with model answer and scoring key points */
export interface QA {
  q: string;
  a: string;
  kp: string[];
}

export interface Field {
  id: string;
  name: string;
  icon: string;
  blurb: string;
  skills: string[];
  questions: Partial<Record<LevelId, QA[]>>;
}

export interface Company {
  id: string;
  name: string;
  icon: string;
  tagline: string;
  hq: string;
  difficulty: number;
  stack: string[];
  values: string[];
  style: string;
  sample: QA[];
}

export type Cat = "company" | "field" | "behavioral" | "sysdesign" | "cto" | "ceo";

export interface SessionQuestion extends QA {
  cat: Cat;
  catLabel: string;
  catColor: string;
  level: LevelId;
  src: string;
}

export interface SessionMeta {
  field: string;
  fieldId: string;
  company: string;
  companyId: string;
  level: string;
  levelId: LevelId;
  mode: Config["mode"];
}

export interface Session {
  questions: SessionQuestion[];
  meta: SessionMeta;
}

export interface Feedback {
  score: number;
  pct: number;
  covered: string[];
  missed: string[];
  strengths: string[];
  gaps: string[];
  words: number;
}

export interface Answer {
  q: SessionQuestion;
  user: string;
  fb: Feedback;
}

export interface Config {
  count: number;
  mode: "standard" | "journey" | "mock" | "diagnostic" | "behavioral";
  timing: "none" | "relaxed" | "strict";
  voice: boolean;
}

export interface SavedAnswer {
  q: SessionQuestion;
  user: string;
  score: number;
  pct: number;
  /** Key points the answer missed — powers weak-topic follow-ups and the adaptive planner. */
  missed?: string[];
}

export interface SavedSession {
  id: string;
  date: number;
  meta: SessionMeta;
  config: Config;
  agg: { score: number; pct: number; grade: string };
  answers: SavedAnswer[];
}

/* ---------------- Career roadmap (target role + skill gap) ---------------- */

/** Where the user is, where they're going, and by when — drives the roadmap. */
export interface CareerGoal {
  currentLevel: LevelId;
  targetLevel: LevelId;
  fieldId: string;
  companyId: string; // "general" when none
  targetDate: string; // yyyy-mm-dd
  hoursPerWeek: number;
  createdAt: number;
  /** Raw job description when the goal was built from a posting. */
  jd?: string;
  /** High-frequency JD terms, added to the roadmap as tailored topics. */
  jdKeywords?: string[];
}

/** One skill with the self-assessed level (0-5) and optional diagnostic measurement (0..1 coverage). */
export interface SkillRating {
  skill: string;
  self: number; // 0-5 (novice → strong)
  measured?: number; // 0..1 diagnostic coverage (perSkill ratio), when the diagnostic was taken
}

/** Outcome of the optional skill-gap diagnostic quiz. */
export interface DiagnosticResult {
  date: number;
  level: LevelId; // measured level (highest level averaged ≥ 60%)
  pct: number; // overall coverage
  perSkill: Record<string, number>; // skill → coverage 0..1
}

/** Persisted skill assessment: self-report always, diagnostic optional. */
export interface SkillProfile {
  goal: CareerGoal;
  skills: SkillRating[];
  diagnostic?: DiagnosticResult;
  skippedAt?: number; // set when the user skipped the diagnostic
}

/* ------------------------------------------------------------------ */
/* Jobs & career profile (Phase 1 — the apply-kit foundation)          */
/* ------------------------------------------------------------------ */

/** The user's professional profile — the single source of truth for the
    job matcher and, later, resume/cover-letter generation. */
export interface CareerProfile {
  headline: string;
  years: number;
  location: string;
  /** Prefers remote-only roles. */
  remote: boolean;
  workAuth: string;
  targetTitles: string[];
  /** Skill names the user claims (prefilled from the diagnostic/roadmap). */
  skills: string[];
  summary: string;
  updatedAt: number;
}

/** A resume uploaded by the user — the source of truth for match skills.
    The extracted `profile` is saved into the career profile so the existing
    matcher (matchJob) works unchanged. */
export interface UploadedResume {
  fileName: string;
  /** Extracted text (capped — kept for re-analysis and reference). */
  text: string;
  extractedAt: number;
  /** Career profile derived from the resume at upload time. */
  profile: CareerProfile;
}

/** A job posting pulled from an ATS board (Greenhouse / Lever / Ashby). */
export interface JobPosting {
  /** Storage id — `${source}:${externalId}`. */
  id: string;
  source: string;
  externalId: string;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  description: string;
  url: string;
  /** Skills extracted from the description by the jobs-fetch function. */
  skills: string[];
  level: string | null;
  /** Salary band — "posting" = explicit range in the posting, "estimate" =
      provider lookup (labelled "est." in the UI, never fabricated). */
  salary: { min: number; max: number; currency: string; source?: "posting" | "estimate" } | null;
  /** Company size tier from explicit employee counts (small/mid/large or null). */
  companySize: string | null;
  postedAt: string | null;
  /** Set only for a Greenhouse first-published timestamp attested by its board API. */
  postedAtSource?: "first_published";
  /** Other sources posting the same role — set by dedupeJobs so the UI can
      show "also on …" without listing duplicates. */
  alsoSources?: string[];
}

/** Match verdict tiers — the "good match or not" suggestion. */
export type MatchVerdict = "strong" | "good" | "moderate" | "stretch" | "no";

/** Result of matching a career profile against a job. */
export interface JobMatch {
  score: number;
  verdict: MatchVerdict;
  matched: string[];
  missing: string[];
  blockers: string[];
}

/** A saved resume-vs-JD scan — a pasted job description turned into a synthetic
    JobPosting the existing matcher (services/jobs/match.ts) scores against the
    career profile, reusing the exact verdict vocabulary the live feed uses.
    The synthetic posting is persisted so re-opening a scan reproduces the same
    verdict without re-mining the text; the JobMatch itself is recomputed live
    from job + current profile, so adding a missing skill updates the verdict. */
export interface JdScan {
  /** `scan:<contentHash>` — stable across identical JD text, so re-scanning
      the same description replaces (not duplicates) the earlier scan. */
  id: string;
  createdAt: number;
  updatedAt: number;
  /** The pasted JD (capped). */
  jdText: string;
  /** Synthetic posting built from the JD (its id === this scan's id). */
  job: JobPosting;
  /** What analyzeJd detected, surfaced in the UI ("Senior · Frontend"). */
  detected: { fieldId: string; levelId: LevelId; companyId: string | null };
}

export interface CatStat {
  label: string;
  score: number;
  pct: number;
}

export interface Aggregate {
  score: number;
  pct: number;
  grade: string;
  cats: CatStat[];
}
