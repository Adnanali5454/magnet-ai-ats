/** What the mailbox ingest needs from a mail provider. Microsoft 365 (Graph) and Gmail implement it; tests use a stand-in. */
import type { TestResult } from "../../connectors/types";

export interface MailAddress {
  name?: string;
  email: string;
}
export interface MailAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
  inline: boolean;
}
export interface MailRef {
  id: string;
  /** RFC 5322 Message-ID when the list call already has it */
  messageId?: string | null;
  threadId?: string | null;
  receivedAt?: Date | null;
}
export interface MailMessage {
  id: string;
  messageId: string | null;
  threadId: string | null;
  receivedAt: Date;
  subject: string;
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  /** lower case header name -> value (only the ones the guards read) */
  headers: Record<string, string>;
  bodyText: string;
  /** provider proof that the From address was authenticated (set by an adapter that has one). Absent means: read the headers. */
  senderAuthenticated?: boolean;
  attachments: MailAttachment[];
}
export interface MailboxAdapter {
  provider: "microsoft" | "google";
  /** the mailbox address (jobs@...) */
  address: string;
  list(since: Date): Promise<MailRef[]>;
  get(id: string): Promise<MailMessage | null>;
  attachment(messageId: string, attachmentId: string): Promise<Uint8Array>;
  mark(id: string, outcome: "processed" | "skipped"): Promise<void>;
  health(): Promise<TestResult>;
  /** push: ask the provider to tell us about new mail. Optional, polling always works. */
  subscribe?(
    notificationUrl: string,
    clientState: string,
  ): Promise<{ id: string; expiresAt: Date }>;
}
