export type ClientId =
  | 'antigravity'
  | 'antigravity-cli'
  | 'claude'
  | 'codex'
  | 'opencode'
  | 'gemini'
  | 'copilot'
  | 'cursor'
  | 'cline'
  | 'roocode'
  | 'custom';

export interface TokenBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

export interface UnifiedMessage {
  client: ClientId | string;
  provider: string;
  model: string;
  sessionId: string;
  timestampMs: number;
  tokens: TokenBreakdown;
  cost: number;
  workspaceKey?: string;
  workspaceLabel?: string;
  agent?: string;
  dedupKey?: string;
}

export interface ScanFilter {
  clients?: string[];
  models?: string[];
  sinceMs?: number;
  untilMs?: number;
  year?: number;
  offline?: boolean;
  noCache?: boolean;
}

export interface ClientSummary {
  client: string;
  displayName: string;
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
  sessions: number;
  models: string[];
  sharePct: number;
}

export interface ModelSummary {
  model: string;
  provider: string;
  clients: string[];
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
  sharePct: number;
}

export interface DailySummary {
  date: string; // YYYY-MM-DD (local time)
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
  clients: Record<string, number>;
  models: Record<string, number>;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface HourlySummary {
  hour: number; // 0..23
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
}

export interface MonthlySummary {
  month: string; // YYYY-MM
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
  activeDays: number;
}

export interface SessionSummary {
  sessionId: string;
  client: string;
  workspaceLabel: string;
  models: string[];
  firstTimestampMs: number;
  lastTimestampMs: number;
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
}

export interface ProjectSummary {
  workspaceKey: string;
  workspaceLabel: string;
  clients: string[];
  tokens: TokenBreakdown;
  totalTokens: number;
  cost: number;
  messages: number;
  sessions: number;
}

export interface StreakStats {
  currentStreak: number;
  longestStreak: number;
  activeDays: number;
  totalDaysSpan: number;
  peakDay: { date: string; totalTokens: number; cost: number } | null;
  peakHour: { hour: number; totalTokens: number } | null;
  avgDailyTokens: number;
  avgDailyCost: number;
  cacheHitRatio: number; // cacheRead / (input + cacheRead)
  outputRatio: number;   // (output + reasoning) / totalTokens
}

export interface KardashevTier {
  level: string;
  name: string;
  badge: string;
  nextThreshold: number | null;
  progressPct: number;
}

export interface AggregatedReport {
  generatedAt: string;
  filter: ScanFilter;
  totals: TokenBreakdown & {
    totalTokens: number;
    cost: number;
    messages: number;
    sessions: number;
  };
  streaks: StreakStats;
  tier: KardashevTier;
  clients: ClientSummary[];
  models: ModelSummary[];
  daily: DailySummary[];
  hourly: HourlySummary[];
  monthly: MonthlySummary[];
  sessions: SessionSummary[];
  projects: ProjectSummary[];
  /** Granular daily buckets per (date, client, model) for lossless private leaderboard submission */
  buckets: SubmissionBucket[];
  /** Sample of truncated SHA-256 responseId fingerprints for anti-log-sharing detection */
  proofHashes: string[];
  scanStats: {
    filesScanned: number;
    filesCached: number;
    durationMs: number;
    detectedClients: string[];
  };
}

export interface SubmissionBucket {
  date: string; // YYYY-MM-DD
  client: string;
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  cost: number;
  messages: number;
}

export interface SubmissionHourlyBucket {
  hour: number; // 0..23
  totalTokens: number;
  outputTokens: number;
  cost: number;
  messages: number;
}

export interface SubmissionPayload {
  version: number;
  submittedAt: string;
  hostnameHash: string;
  timezone: string;
  buckets: SubmissionBucket[];
  hourly: SubmissionHourlyBucket[];
  /** Truncated SHA-256 hashes of local responseIds/requestIds for cross-account log-sharing detection (0 private content) */
  proofHashes?: string[];
}

export interface LocalConfig {
  serverUrl?: string;
  apiToken?: string;
  username?: string;
  displayName?: string;
  defaultGroupSlug?: string;
  theme?: string;
  privacyMode?: boolean;
  defaultClients?: string[];
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  username: string;
  displayName: string;
  avatarColor: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  cost: number;
  messages: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  topClient: string;
  topModel: string;
  clients: Record<string, number>;
  lastSyncedAt: string | null;
  tier: KardashevTier;
}
