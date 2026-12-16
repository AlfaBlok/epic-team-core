/** GET /api/pages: every one-off page the team serves, grouped by repo and epic (docs/pages/registry.json, server/src/pagesIndex.ts). */
export interface PageView {
  port?: number;
  url: string;
  title: string;
  row: string;
  repo: string;
  epic: string;
  epicTitle?: string;
  /** an approved page's short plain name (its title on the list and its pin). */
  name?: string;
  pinned?: boolean;
  /** its short address on the console: `/<slug>`. */
  slug?: string;
  /** the unit on the page host that rebuilds it: the pin shows a Refresh button. */
  refresh?: string;
  /** the day it was registered (YYYY-MM-DD): a wheel's Pages tab lists newest first. */
  added?: string;
  /** the objective (docs/pursuits.json id) or world it was made for, when its row's spine sits in none. */
  objective?: string;
  /** a world's name (the house) when `objective` names a world, not an objective. */
  objectiveName?: string;
  /** why no objective or world holds it (shown on the Pages list). */
  notPlaced?: string;
  /** The Epic book: `ticket:<row>` (its ticket), the address of the page that replaced it, or "master". */
  parent?: string;
  /** its ticket's title, so the tree names each ticket node. */
  ticket?: string;
  /** other tickets whose card shows this page: it hangs once and is linked from each. */
  alsoRows?: string[];
  /** live, superseded (replacedBy names the new page) or deprecated (nothing serves it; kept, never deleted). */
  status?: "live" | "superseded" | "deprecated";
  statusWhy?: string;
  replacedBy?: string;
  replaces?: string[];
}
/** GET /api/pages/pinned/:port/status (and the answer of POST …/refresh). */
export interface PinnedStatus {
  refreshedAt: string | null;
  refreshable: boolean;
  running: boolean;
  error?: string;
}
export interface PageGroup {
  /** the anchor a page's header links up to: `<repo>-<epic>`. */
  id: string;
  repo: string;
  epic: string;
  epicTitle: string;
  pages: PageView[];
}
export interface PagesBody {
  /** named pages pinned above everything else (absent from an older server). */
  pinned?: PageView[];
  groups: PageGroup[];
  total: number;
  rule?: string;
}

/** GET /api/voice-notes: his voice notes of the last two days, each with the rows and epics made from it. */
export interface VoiceNoteRow {
  code: string;
  repo: string;
  spine: string;
  epic: string;
  epicTitle?: string;
  status: string;
  title: string;
  /** "row": a ledger row quotes the note; "decision": a Decisions line does. */
  via: string;
}
export interface VoiceNoteItem {
  ref: string;
  key: string;
  vn?: string;
  source: string;
  app: string;
  at: string;
  words: string;
  chars: number;
  url?: string;
  products: string[];
  /** delivered | in review | open | noted | not linked */
  state: string;
  rows: VoiceNoteRow[];
}
export interface VoiceNotesBody {
  generatedAt: string | null;
  windowHours: number;
  counts: Record<string, number>;
  products: Record<string, number>;
  /** product id → the name the filter shows, in filter order (the first is where the page opens). */
  productNames: Record<string, string>;
  notes: VoiceNoteItem[];
  rule?: string;
}

/** GET /api/x-stats: the team's X accounts, likes, replies, reposts and views per post, one file a day. */
export interface XStatsPost {
  id: string;
  url: string;
  at: string;
  kind: string;
  text: string;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  quotes?: number | null;
  views: number | null;
  source: string;
}
export interface XStatsTotals {
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  views: number;
}
export interface XStatsAccount {
  handle: string;
  /** x, reddit or tiktok (older days have none: x). */
  platform?: string;
  product: string;
  state: string;
  listedBy: string | null;
  followers: number | null;
  postsAllTime: number | null;
  posts: XStatsPost[];
  count: number;
  totals: XStatsTotals;
  notes: string[];
  readAt: string;
}
export interface XStatsBody {
  dates: string[];
  day: { date: string; readAt: string; windowDays: number; since: string; accounts: XStatsAccount[]; note?: string } | null;
  history: { date: string; accounts: Record<string, XStatsTotals & { count: number; followers: number | null; state: string }> }[];
}

/** the asks log: every ask to the owner, counted by week (GET /api/asks/log?summary=1); the count must fall toward zero. */
export interface AskLogSummary {
  thisWeek: { week: string; asked: number };
  byWeek: { week: string; asked: number; done: number; confusing: number; clear: number }[];
  /**his Bad question presses per team per week (the team is the card's milestone name, else its repo). */
  badQuestions?: { thisWeek: number; byWeek: { week: string; total: number; teams: { team: string; n: number }[] }[] };
  open: number;
  /** the log page (on the page shell). */
  page?: string;
}

/** GET /api/homes/:product/:tab: every file a wheel tab homes (docs/totems/<product>.json), newest first. */
export interface HomeEntry {
  id: string;
  repo: string;
  path: string;
  /** repo-relative: what a tap opens (GET /api/homes/file/<repo>/<open>). */
  open: string;
  title: string;
  kind: "page" | "note" | "folder";
  date?: string;
  row?: string;
  /** repo-relative spine a weekly log sits under. */
  spine?: string;
  files: number;
  /** the objective it was made for, when its row's spine sits in no objective's tree (homePlace.ts). */
  objective?: string;
  placedBy?: "kr" | "epic" | "path";
  /** why no objective holds it. */
  notPlaced?: string;
}
export interface HomeTabBody {
  product: string;
  tab: string;
  label: string;
  repos: string[];
  patterns: string[];
  homed: number;
  covered: number;
  entries: HomeEntry[];
}
