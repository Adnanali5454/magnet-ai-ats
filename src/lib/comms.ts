/** Labels and small helpers for the communication hub screens. */
export type CommsChannel = "email" | "whatsapp" | "sms";
export const CHANNEL_LABEL: Record<string, string> = {
  email: "Email",
  whatsapp: "WhatsApp",
  sms: "SMS",
};
export const LANGUAGES: [string, string][] = [
  ["en", "English"],
  ["hi", "Hindi"],
  ["hinglish", "Hinglish"],
  ["mr", "Marathi"],
  ["te", "Telugu"],
  ["ta", "Tamil"],
  ["kn", "Kannada"],
  ["bn", "Bengali"],
  ["gu", "Gujarati"],
  ["pa", "Punjabi"],
  ["ml", "Malayalam"],
];
export const langName = (code: string | null | undefined) =>
  LANGUAGES.find(([c]) => c === code)?.[1] ?? code ?? "";

/** What the person sees for a delivery state. */
export const STATUS_TEXT: Record<string, string> = {
  draft: "Draft",
  queued: "Waiting to send",
  sending: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  dead: "Gave up",
  cancelled: "Cancelled",
  blocked: "Not sent",
  received: "Received",
};
export const STATUS_TONE: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  draft: "warning",
  queued: "muted",
  sending: "muted",
  sent: "default",
  delivered: "success",
  read: "success",
  failed: "pole",
  dead: "pole",
  cancelled: "muted",
  blocked: "pole",
  received: "default",
};
export const TEMPLATE_TONE: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  draft: "muted",
  pending: "warning",
  approved: "success",
  rejected: "pole",
  paused: "warning",
};
export const CANCEL_TEXT: Record<string, string> = {
  opted_out: "The person opted out",
  replied: "The person replied",
  stage_changed: "The candidate moved to another stage",
  bulk_cancelled: "The bulk send was cancelled",
  cancelled_by_person: "Cancelled by a person",
  discarded: "Draft discarded",
  sent_as_new: "Sent",
  no_consent: "No consent for this channel",
  no_contact: "No address for this channel",
  do_not_contact: "Marked do not contact",
};

export const MERGE_FIELDS = [
  "candidate.first_name",
  "candidate.full_name",
  "job.title",
  "company.name",
  "recruiter.name",
  "link.careers",
  "custom.link",
];

export const timeShort = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  const same = d.toDateString() === new Date().toDateString();
  return same
    ? d.toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
      })
    : d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
};
