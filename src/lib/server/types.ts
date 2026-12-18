import type { ObjectId } from 'mongodb';

/** A "space" is where things live: an org or a person's private area. Stored as a string key. */
export type SpaceKey = string; // `org:<orgId>` | `user:<userId>`

export type OrgRole = 'owner' | 'member';

export interface UserDoc {
  _id: ObjectId;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
  lastLoginAt?: Date;
  /** last request made with a valid session, written at most every few minutes (auth.ts); a login also sets it */
  lastSeenAt?: Date;
  /** where they came from before signing up (source.ts); absent for older accounts and the bootstrap user */
  source?: import('./source').UserSource;
  passwordChangedAt?: Date;
  /** set when they clicked "stop these emails" under an admin's one-off email (announce.ts); they get no more of those */
  newsOffAt?: Date;
}
/** A blog post, written in Markdown on /admin/blog and served at /blog/{slug}. */
export interface PostDoc {
  _id: ObjectId;
  slug: string;
  title: string;
  /** the search-result and social-card summary */
  description: string;
  body: string;
  /** /media/... path of the image on cards and social previews */
  cover?: string;
  coverAlt?: string;
  tags: string[];
  /** questions answered at the end of the post, also given to search engines as FAQ data */
  faq: { q: string; a: string }[];
  status: 'draft' | 'published';
  author: string;
  publishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
/** An image uploaded for the blog, served at /media/{id}.{ext}. Small enough to live in one document. */
export interface MediaDoc {
  _id: ObjectId;
  filename: string;
  contentType: string;
  size: number;
  data: import('mongodb').Binary;
  createdAt: Date;
  uploadedBy: ObjectId;
}
/** A one-off email from an admin to every account (announce.ts, /admin/announce). Sent by the worker, one person at a time. */
export interface AnnouncementDoc {
  _id: ObjectId;
  subject: string;
  /** editor HTML (sanitized); older ones are plain text */
  body: string;
  /** the name people see it from; the address stays LOGIN_FROM's (or the mailbox's) */
  fromName?: string;
  /** false: no "unsubscribe here" line at the bottom (the List-Unsubscribe header is always sent). Missing means true. */
  footer?: boolean;
  /** the links in the body, in order: a click goes to /t/c/<token>/<index> and is sent on to links[index] */
  links?: string[];
  /** addresses and @domains left out, as typed */
  exclude: string[];
  createdBy: ObjectId;
  createdByEmail: string;
  createdAt: Date;
  status: 'queued' | 'sending' | 'done';
  total: number;
  sent: number;
  failed: number;
  /** people, each counted once: the first open, the first click, the first reply, an unsubscribe from this email */
  opened?: number;
  clicked?: number;
  replied?: number;
  stopped?: number;
  startedAt?: Date;
  finishedAt?: Date;
  lastError?: string;
}
/** One person's copy of an announcement. `_id` is `announcementId:email`, so inserting it is the claim and nobody gets it twice. */
export interface AnnouncementSendDoc {
  _id: string;
  announcementId: ObjectId;
  email: string;
  status: 'sending' | 'sent' | 'failed';
  at: Date;
  error?: string;
  /** random, in the open pixel and the click links of this copy */
  token?: string;
  sentAt?: Date;
  firstOpenedAt?: Date;
  openCount?: number;
  firstClickedAt?: Date;
  clickCount?: number;
  repliedAt?: Date;
  stoppedAt?: Date;
}
/** A "forgot password" link: only the token's SHA-256 is stored; it works once, for RESET_MINUTES. */
export interface PasswordResetDoc {
  _id: ObjectId;
  userId: ObjectId;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date;
}
export interface SessionDoc {
  _id: ObjectId;
  userId: ObjectId;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
}
export interface OrgDoc {
  _id: ObjectId;
  name: string;
  members: { userId: ObjectId; role: OrgRole; addedAt: Date }[];
  createdAt: Date;
}
/** An invitation to an org (`team.ts`). Joining needs the emailed link: only the token's SHA-256 is kept, and it is removed once used. */
export interface InviteDoc {
  _id: ObjectId;
  orgId: ObjectId;
  email: string;
  invitedBy: ObjectId;
  createdAt: Date;
  /** absent on invites from before join links (2026-11): those need "resend" to get one */
  tokenHash?: string;
  expiresAt?: Date;
  sentAt?: Date;
  acceptedAt?: Date;
  acceptedBy?: ObjectId;
}

export type AccountKind = 'microsoft' | 'imapSmtp';
export type AccountStatus = 'active' | 'paused' | 'error';
export interface DnsResult {
  domain: string;
  spf: { ok: boolean; record?: string };
  dkim: { ok: boolean; selector?: string };
  dmarc: { ok: boolean; record?: string; policy?: string };
  fixes: string[];
  checkedAt: Date;
}
export interface ServerSpec { host: string; port: number; secure: boolean; user: string }
export interface EmailAccountDoc {
  _id: ObjectId;
  space: SpaceKey;
  ownerUserId: ObjectId;
  address: string;
  fromName: string;
  kind: AccountKind;
  status: AccountStatus;
  pausedReason?: string;
  dailyLimit: number;
  /** IANA zone whose midnight resets the daily limit; taken from the first campaign that uses the mailbox, editable under Manage */
  timezone?: string;
  ramp: { enabled: boolean; startedAt: Date };
  /** sealed JSON: microsoft → { refreshToken, accessToken?, expiresAt? } · imapSmtp → { imapPass, smtpPass } */
  secrets: string;
  microsoft?: { tenantId: string; scopes: string[]; homeAccountId?: string };
  imap?: ServerSpec;
  smtp?: ServerSpec;
  sync: {
    deltaLink?: string; lastUid?: number; uidValidity?: number; lastSyncAt?: Date; lastError?: string; baselineDone?: boolean;
    /** inbox rounds failed in a row, since when, and when the owner was emailed about it; all cleared by the next good round */
    failures?: number; failingSince?: Date; notifiedAt?: Date;
    /** marked not working for a reason other than its login: the worker tries it again on its own (mailboxHealth.ts) */
    retry?: boolean;
    /** when the next inbox round is due; absent means now */
    dueAt?: Date;
    /** the worker reading this inbox now, and until when its claim holds (lanes.ts) */
    leaseUntil?: Date; leaseBy?: string;
    /** the last round that worked, and how long the last round took */
    lastOkAt?: Date; lastMs?: number;
    /** the last failure: inbox or sending, the step, how long the round had run, the server's words */
    lastFail?: { side: 'inbox' | 'send'; stage: string; ms: number; reply: string; at: Date };
    /** the last failure was on the sending side: each round also logs in to send until that works */
    sendFailing?: boolean;
  };
  /** the worker sending from this mailbox now, and until when its claim holds (lanes.ts) */
  sendLease?: { until: Date; by: string };
  dns?: DnsResult;
  createdAt: Date;
}

export interface ScheduleSpec {
  timezone: string;   // IANA
  from: string;       // 'HH:MM' local
  to: string;         // 'HH:MM' local
  days: number[];     // 0 = Sunday … 6 = Saturday, local
  startAt?: Date | null;
  endAt?: Date | null;
}
export interface StepSpec {
  subject: string | null; // null → same thread as step 1
  body: string;           // plain text with {{variables}}
  delayDays: number;      // days after the previous step
}
export type CampaignStatus = 'draft' | 'active' | 'paused' | 'completed';
export interface CampaignDoc {
  editLock?: string;
  editLockedAt?: Date;
  _id: ObjectId;
  space: SpaceKey;
  ownerUserId: ObjectId;
  name: string;
  status: CampaignStatus;
  schedule: ScheduleSpec;
  steps: StepSpec[];
  accountIds: ObjectId[];
  dailyLimit: number;
  stopOnReply: boolean;
  oooStops: boolean;
  openTracking: boolean;
  testRecipient: string;
  unsubscribeLine: string;
  /**
   * true: every real send carries the List-Unsubscribe and List-Unsubscribe-Post headers (mail clients show their own
   * unsubscribe button). Off unless the owner turns it on: the headers mark an email as a mass mailing, and only bulk
   * senders (thousands a day) are asked for them. Missing means off.
   */
  unsubscribeHeader?: boolean;
  /** agentOff = no agent on this campaign; otherwise the space's agent (Triage) reads its replies */
  agentOff?: boolean;
  /** legacy: a custom agent and rules for Gemini drafts, from before 2026-11; ignored */
  agentId?: ObjectId | null;
  agentRules?: { if: string; then: string }[];
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  /** set when Hedwig paused it (none of its mailboxes worked); cleared when the owner starts it again */
  pausedBy?: 'hedwig';
  pausedReason?: string;
  pausedAt?: Date;
}

export type LeadStatus =
  | 'queued' | 'contacted' | 'opened' | 'replied' | 'interested' | 'meeting' | 'won'
  | 'not_interested' | 'bounced' | 'unsubscribed' | 'paused';
export type Provider = 'google' | 'microsoft' | 'other' | 'unknown';
export interface LeadDoc {
  contactId?: ObjectId;
  researchRevision?: number;
  fieldEvidence?: Record<string, { kind: 'observed' | 'inferred' | 'manual'; [key: string]: unknown }>;
  _id: ObjectId;
  campaignId: ObjectId;
  space: SpaceKey;
  email: string;
  domain: string;
  vars: Record<string, string>;
  provider: Provider;
  accountId?: ObjectId;
  currentStep: number;         // index of the next step to send
  nextDueAt?: Date | null;
  status: LeadStatus;
  thread?: { internetMessageId: string; firstInternetMessageId?: string; conversationId?: string; subject: string };
  /** Inbox: kept on the lead so the thread list never scans messages. */
  lastInboundAt?: Date;
  lastInbound?: { messageId: ObjectId; kind: 'reply' | 'bounce' | 'ooo'; subject: string; snippet: string; at: Date };
  inboundUnread?: boolean;
  inboundReadAt?: Date;
  lastAnsweredAt?: Date;
  /** human opens across all steps, and the latest one */
  openCount?: number;
  lastOpenedAt?: Date;
  /**
   * Curious: opened the campaign's emails more often than it got them (2 emails, 3 opens) and never replied. A flag of its
   * own, apart from the status. The daily check sets it once; a reply clears the check's mark; a person may set or reset
   * it, and a person's choice is final. Absent = never judged.
   */
  curious?: boolean;
  curiousAt?: Date;
  /** 'rule' (the daily check) or the email of the person who set it */
  curiousBy?: string;
  /** Who set the status by hand. While it is there the reply classifier leaves this lead alone; "Label again" hands it back. */
  statusBy?: string;
  /** Latest classification by the reply agent (copied from the message so filters stay on `leads`). */
  ai?: { label: AiLabel; confidence: number; at: Date; messageId: ObjectId };
  completedAt?: Date;
  lastEventAt?: Date;
  createdAt: Date;
}

export type SendStatus = 'planned' | 'claimed' | 'sent' | 'failed' | 'cancelled' | 'unknown';
export interface SendDoc {
  inFlight?: boolean;
  _id: ObjectId;
  space: SpaceKey;
  campaignId: ObjectId;
  leadId: ObjectId;
  stepIndex: number;
  accountId: ObjectId;
  dueAt: Date;
  status: SendStatus;
  claimedAt?: Date;
  sentAt?: Date;
  attempt: number;
  error?: string;
  reason?: string;
  tokens: { open: string; unsub: string };
  ids?: { internetMessageId?: string; conversationId?: string; providerMessageId?: string };
  subject?: string;
  /** every pixel hit, machines included */
  openCount?: number;
  firstOpenedAt?: Date;
  /** moments a person opened it (prefetch discounted, hits within a minute collapsed), newest last, at most 30 */
  opens?: Date[];
  createdAt: Date;
}

export type MessageKind = 'sent' | 'reply' | 'bounce' | 'ooo' | 'test' | 'manual';
/** Jev's three labels. Messages labelled before 2026-11 may carry older ones (question, not_interested, …); screens show them as they are. */
export const AI_LABELS = ['meeting', 'interested', 'replied'] as const;
export type AiLabel = (typeof AI_LABELS)[number];
/**
 * The reply agent's work on one inbound message. `status` is the idempotency lock: a message is claimed pending → running
 * with one atomic findOneAndUpdate, so Jev is called once per reply (twice more at most after a failure, never in parallel).
 */
export interface AiWork {
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  attempts?: number;
  claimedAt?: Date;
  nextAttemptAt?: Date;
  error?: string;
  agentId?: ObjectId;
  model?: string;
  label?: AiLabel;
  confidence?: number;
  /** Jev: the probability of every label, so a later look can judge the thresholds */
  odds?: Partial<Record<AiLabel, number>>;
  reason?: string;
  /** legacy: written by the Gemini agent before 2026-11; no longer produced */
  language?: string;
  draft?: string;
  draftAt?: Date;
  at?: Date;
  /** set once, before the "interested" email goes out, so it never goes out twice */
  notifiedAt?: Date;
  appliedStatus?: LeadStatus;
}
export interface MessageDoc {
  _id: ObjectId;
  space: SpaceKey;
  campaignId: ObjectId;
  leadId?: ObjectId;
  accountId: ObjectId;
  sendId?: ObjectId;
  direction: 'out' | 'in';
  kind: MessageKind;
  internetMessageId?: string;
  inReplyTo?: string;
  conversationId?: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  at: Date;
  ai?: AiWork;
  /** manual replies from the Inbox */
  status?: 'sending' | 'sent' | 'failed';
  nonce?: string;
  byUserId?: ObjectId;
  error?: string;
}

export type EventType = 'sent' | 'open' | 'reply' | 'bounce' | 'ooo' | 'unsubscribe';
export interface EventDoc {
  _id: ObjectId;
  space: SpaceKey;
  campaignId: ObjectId;
  leadId: ObjectId;
  accountId: ObjectId;
  stepIndex: number;
  type: EventType;
  at: Date;
  meta?: Record<string, unknown>;
}
export interface DailyStatDoc {
  _id: ObjectId;
  day: string; // YYYY-MM-DD (UTC)
  space: SpaceKey;
  campaignId: ObjectId;
  stepIndex: number;
  accountId: ObjectId;
  sent: number; opens: number; uniqueOpens: number; replies: number; bounces: number; ooo: number; unsubscribes: number;
}
export interface SuppressionDoc {
  _id: ObjectId;
  space: SpaceKey;
  email: string;
  reason: string;
  at: Date;
}
/** The space's reply agent (Triage): one per space, created on first use. It labels replies with Jev; admins switch it on or off. */
export interface AgentDoc {
  _id: ObjectId;
  space: SpaceKey;
  ownerUserId: ObjectId;
  name: string;
  active: boolean;
  /** the space's agent, created by Hedwig; cannot be deleted. Agents without it are legacy custom agents, no longer used. */
  builtin?: boolean;
  /** legacy (Gemini agents, before 2026-11): ignored */
  model?: string;
  persona?: string;
  mode?: 'classify' | 'draft';
  labels?: string[];
  createdAt: Date;
}
/** One row per classifier call, so the Agents screen can show exactly how often Jev is asked. */
export interface LlmCallDoc {
  _id: ObjectId;
  space: SpaceKey;
  at: Date;
  model: string;
  /** 'draft' only on rows from before 2026-11 */
  purpose: 'classify' | 'draft';
  messageId?: ObjectId;
  ok: boolean;
  ms: number;
  tokens?: { prompt: number; output: number };
  error?: string;
}
export interface MigrationDoc { _id: string; at: Date; note?: string }
export interface JobRunDoc {
  _id: ObjectId;
  job: string;
  startedAt: Date;
  finishedAt?: Date;
  ok?: boolean;
  counts?: Record<string, number>;
  error?: string;
  note?: string;
}
export interface HeartbeatDoc { _id: string; at: Date; version: string; pid: number; host: string; startedAt?: Date; lanes?: { inbox: number; send: number } }
/**
 * Something wrong that an admin should know about, for /admin/alerts (alerts.ts). One document per occurrence: `open` is set
 * while it lasts and removed when it ends, so at most one open alert exists per `key` (unique partial index).
 * kind 'mailbox': one mailbox cannot be read or cannot send. kind 'campaign': a campaign Hedwig paused because none of its
 * mailboxes works. kind 'outage': a big event, emailed to ADMIN_EMAILS.
 */
export type AlertKind = 'mailbox' | 'outage' | 'campaign';
export interface AlertDoc {
  _id: ObjectId;
  key: string;
  kind: AlertKind;
  severity: 'warning' | 'critical';
  title: string;
  detail: string;
  space?: SpaceKey;
  accountId?: ObjectId;
  address?: string;
  owner?: string;
  open?: true;
  openedAt: Date;
  lastSeenAt: Date;
  closedAt?: Date;
  count: number;
  emailedAt?: Date;
}
export interface DomainDoc { _id: string; provider: Provider; mx: string[]; checkedAt: Date }
export interface ImportDoc {
  _id: ObjectId;
  campaignId: ObjectId;
  space: SpaceKey;
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
  emailColumn: string | null;
  createdAt: Date;
}
export interface OAuthStateDoc { _id: string; userId: ObjectId; space: SpaceKey; codeVerifier: string; createdAt: Date }
/** The results feed's link for one workspace. Only the token's SHA-256 is kept, so the link is shown once, when it is made. */
export interface FeedTokenDoc {
  _id: ObjectId;
  space: SpaceKey;
  tokenHash: string;
  /** the feed works while this person is still in the workspace */
  createdBy: ObjectId;
  createdAt: Date;
  lastUsedAt?: Date;
}
