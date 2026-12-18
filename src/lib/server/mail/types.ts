export interface OutboundMail {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  html: string;
  /** our own id for this send: an IMAP/SMTP Message-ID is built from it (no header carries it) */
  sendId: string;
  headers?: Record<string, string>;
}
export interface ThreadRef { internetMessageId: string; conversationId?: string }
export interface SentInfo { internetMessageId: string; conversationId?: string; providerMessageId?: string }

export interface InboundItem {
  providerId: string;              // Graph message id · IMAP uid as string
  from: string;
  fromName?: string;
  subject: string;
  receivedAt: Date;
  conversationId?: string;
  internetMessageId?: string;
  inReplyTo?: string;
  references?: string[];
  autoSubmitted?: string;
  preview?: string;
}
export interface InboundFull extends InboundItem {
  to: string[];
  text: string;
  html?: string;
  headers: Record<string, string>;
}
export interface SyncState { deltaLink?: string; lastUid?: number; uidValidity?: number; baselineDone?: boolean }

/** A run of sends from one mailbox over one connection (SMTP) or one token (Graph). Close it when the run ends. */
export interface SendSession {
  send(mail: OutboundMail, thread?: ThreadRef, onPrepared?: (ids: SentInfo) => Promise<void>): Promise<SentInfo>;
  close(): Promise<void>;
}

/** `more`: the round stopped at its limit and more messages wait; the next round should follow at once. */
export interface InboxRound { items: InboundItem[]; full: Map<string, InboundFull>; state: SyncState; more?: boolean }

export interface MailProvider {
  kind: 'microsoft' | 'imapSmtp';
  /** Connect both directions and describe what was found. Never throws; returns ok:false with detail. */
  test(): Promise<{ ok: boolean; detail: string }>;
  /** Send inside a thread when `thread` is given (follow-ups), else a new conversation. One email, its own connection. */
  send(mail: OutboundMail, thread?: ThreadRef, onPrepared?: (ids: SentInfo) => Promise<void>): Promise<SentInfo>;
  /** Several sends from this mailbox over one connection. */
  sendSession(): SendSession;
  /** Logs in to the sending side without sending anything; throws a MailStageError when it cannot. */
  checkSend(): Promise<void>;
  /**
   * One inbox round in one session: the items that arrived since `state`, and the full message of each item whose id
   * `pick` returns. With baseline=true it only records the current position and returns nothing.
   */
  readInbox(state: SyncState, opts: { baseline: boolean }, pick: (items: InboundItem[]) => Promise<string[]>): Promise<InboxRound>;
  /** Did this message leave the mailbox? (Sent folder lookup, for the reconciler.) */
  findSent(internetMessageId: string): Promise<{ found: boolean; sentAt?: Date }>;
}
