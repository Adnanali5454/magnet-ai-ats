/** The words shown to a candidate before a pre-screen starts (consent comes first), and the plain checks on their replies. */
export const PRESCREEN_CONSENT_VERSION = "prescreen-v1";

export const consentText = (
  first: string,
  job: string,
  n: number,
  channel: "whatsapp" | "voice",
) =>
  channel === "whatsapp"
    ? `Hi ${first}, the company would like to ask you ${n} short questions about the ${job} role, here on WhatsApp. You can type or send voice notes. Our team reads your answers. Software helps to score them, but people decide. Reply YES to start. Reply STOP at any time and we stop all messages.`
    : `Hi ${first}, the company would like to talk to you for a few minutes about the ${job} role. A voice assistant asks ${n} short questions. The call is recorded and turned into text. Our team reads it. Software helps to score the answers, but people decide.`;

export const RECORDING_NOTICE =
  "This call is recorded and turned into text so our team can review it. The recording and text are kept only as long as our retention rules allow, and you can ask us to delete them.";

const YES = /^\s*(yes|y|yeah|yep|yup|ok|okay|sure|haan|han|ha|start|ready|go ahead|1)\b[\s!.]*$/i;
const NO = /^\s*(no|n|nope|nahi|nahin|not now|skip|decline|cancel)\b[\s!.]*$/i;
export const saidYes = (t: string) => YES.test(t);
export const saidNo = (t: string) => NO.test(t);
