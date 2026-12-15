/**
 * Approved message templates for workflows. A workflow can use one of these by key, or its own text; either way a person publishes the
 * workflow, which is the approval. Placeholders use the data mapper: {{candidate.first_name}}, {{job.title}}, {{vars.link}}.
 */
export interface MessageTemplate {
  key: string;
  name: string;
  subject: string;
  body: string;
}
export const MESSAGE_TEMPLATES: readonly MessageTemplate[] = [
  {
    key: "apply_link",
    name: "Finish your application",
    subject: "Finish your application for {{job.title}}",
    body: "Hi {{candidate.first_name}},\n\nThanks for your interest in {{job.title}}. It takes two minutes to finish your application: {{vars.link}}\n\nThe hiring team",
  },
  {
    key: "booking_link",
    name: "Pick an interview time",
    subject: "Pick a time to meet us: {{job.title}}",
    body: "Hi {{candidate.first_name}},\n\nWe would like to meet you for {{job.title}}. Pick a time that suits you: {{vars.link}}\n\nThe hiring team",
  },
  {
    key: "nudge_48h",
    name: "Gentle nudge",
    subject: "Still interested in {{job.title}}?",
    body: "Hi {{candidate.first_name}},\n\nWe wrote to you a couple of days ago about {{job.title}}. If you are still interested, just reply to this message. If not, no problem at all.\n\nThe hiring team",
  },
  {
    key: "fast_track",
    name: "You are fast tracked",
    subject: "Good news about {{job.title}}",
    body: "Hi {{candidate.first_name}},\n\nYour profile stood out for {{job.title}}. A recruiter will be in touch very soon to set up the next step.\n\nThe hiring team",
  },
  {
    key: "thanks_received",
    name: "We received your application",
    subject: "We received your application for {{job.title}}",
    body: "Hi {{candidate.first_name}},\n\nThank you for applying for {{job.title}}. We will update you soon.\n\nThe hiring team",
  },
  {
    key: "welcome_signed",
    name: "Welcome aboard",
    subject: "Welcome to the company",
    body: "Hi {{candidate.first_name}},\n\nThank you for signing. We are getting your joining details ready and will write again shortly.\n\nThe hiring team",
  },
];
export const templateByKey = (k: string | undefined) => MESSAGE_TEMPLATES.find((t) => t.key === k);
