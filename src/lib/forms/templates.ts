/** Built in form templates (plan 7.4). Each one is a complete, valid definition that a person edits before publishing. */
import {
  FormDefinitionSchema,
  type FormDefinition,
  type FormSettings,
  type Question,
} from "./types";

type Extra = Partial<Question> & { id?: string };
const q = (type: Question["type"], id: string, title: string, extra: Extra = {}): Question =>
  ({ id, type, title, required: false, jumps: [], ...extra }) as Question;
const opts = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));
const yesNo = (id: string, title: string, extra: Extra = {}) => q("yes_no", id, title, extra);

const CONSENT_TEXT =
  "I agree that our company keeps and uses my answers to consider me for this role. We keep inactive candidate data for 5 years, then anonymise it. HR handles requests to see, correct or delete your data.";
const consent = (id = "consent") =>
  q("legal", id, "Your data", {
    required: true,
    consent: { purpose: "processing", text: CONSENT_TEXT },
  });
const talentPool = () =>
  q("legal", "consent_pool", "Future roles", {
    consent: {
      purpose: "talent_pool",
      text: "You may keep my details to tell me about other roles that suit me.",
    },
  });
const whatsapp = () =>
  q("legal", "consent_whatsapp", "WhatsApp updates", {
    consent: {
      purpose: "whatsapp",
      text: "You may send me updates about my application on WhatsApp.",
    },
  });
const contactBlock = () =>
  q("contact", "contact", "Your contact details", {
    required: true,
    parts: ["first_name", "last_name", "email", "phone"],
  });
const thanks = (
  message = "Thanks {{name|}}. We have your answers. A person will read them and get in touch.",
) => ({
  id: "thanks",
  title: "Thank you",
  message,
  kind: "normal" as const,
});

function make(
  title: string,
  questions: Question[],
  extra: Partial<FormDefinition> = {},
): FormDefinition {
  return FormDefinitionSchema.parse({
    title,
    welcome: {
      enabled: true,
      title,
      message: "It takes a few minutes. You can stop and come back: we save as you go.",
      buttonLabel: "Start",
    },
    questions,
    endings: [thanks()],
    ...extra,
  });
}

export interface FormTemplate {
  key: string;
  name: string;
  description: string;
  settings: Partial<FormSettings>;
  build(): FormDefinition;
  /** hand off to another system after submit; the bridge itself arrives in Phase 4 */
  handoff?: string;
}

export const TEMPLATES: FormTemplate[] = [
  {
    key: "job_application",
    name: "Job application",
    description:
      "Contact details, resume, a few screening questions and consent. Creates a candidate and an application for the linked job.",
    settings: { wiring: "application", dedupe: "email" },
    build: () =>
      make(
        "Apply for this role",
        [
          contactBlock(),
          q("file_upload", "resume", "Upload your resume", {
            required: true,
            mapsTo: "resume",
            accept: ["pdf", "doc", "docx"],
            maxMb: 10,
            maxFiles: 1,
          }),
          q("short_text", "city", "Which city do you live in?", { mapsTo: "city", maxLength: 80 }),
          q("number", "experience", "How many years of work experience do you have?", {
            mapsTo: "experience_years",
            min: 0,
            max: 60,
          }),
          q("number", "notice", "What is your notice period in days?", {
            mapsTo: "notice_period_days",
            min: 0,
            max: 365,
          }),
          yesNo("relocate", "Can you work from our office?", {
            required: true,
            knockout: { op: "equals", value: "yes", note: "Needs to work on site" },
          }),
          q("website", "linkedin", "Your LinkedIn profile", { mapsTo: "linkedin" }),
          q("long_text", "note", "Anything else you want us to know?", {
            mapsTo: "cover_note",
            maxLength: 3000,
          }),
          consent(),
          talentPool(),
          whatsapp(),
        ],
        { privacyNote: "Your answers are saved as you type so you can come back later." },
      ),
  },
  {
    key: "intern_application",
    name: "Intern application",
    description:
      "For students: college, degree, graduation year, availability and a short motivation note.",
    settings: { wiring: "application", dedupe: "email" },
    build: () =>
      make("Apply for an internship", [
        contactBlock(),
        q("short_text", "college", "Which college are you in?", { required: true, maxLength: 150 }),
        q("dropdown", "degree", "Your degree", {
          required: true,
          options: opts("BTech or BE", "BCA or BSc", "BBA or BCom", "MBA", "Other"),
        }),
        q("number", "grad_year", "Graduation year", { required: true, min: 2020, max: 2035 }),
        q("multiple_choice", "duration", "How long can you intern?", {
          required: true,
          options: opts("2 months", "3 months", "6 months"),
        }),
        q("date", "start", "Earliest start date"),
        q("file_upload", "resume", "Upload your resume", {
          mapsTo: "resume",
          accept: ["pdf", "doc", "docx"],
          maxMb: 10,
        }),
        q("website", "portfolio", "Portfolio or GitHub link"),
        q("long_text", "why", "Why do you want to intern with us?", {
          required: true,
          mapsTo: "cover_note",
          maxLength: 1500,
        }),
        consent(),
        whatsapp(),
      ]),
  },
  {
    key: "campus_drive",
    name: "Campus drive registration",
    description:
      "Students register for a campus drive. Link it to a drive so every registration counts toward it.",
    settings: { wiring: "candidate", dedupe: "email" },
    build: () =>
      make(
        "Campus drive registration",
        [
          contactBlock(),
          q("short_text", "college", "College name", { required: true, maxLength: 150 }),
          q("dropdown", "branch", "Branch", {
            required: true,
            options: opts(
              "Computer Science",
              "Information Technology",
              "Electronics",
              "Mechanical",
              "Commerce",
              "Other",
            ),
          }),
          q("number", "year", "Graduation year", { required: true, min: 2020, max: 2035 }),
          q("number", "cgpa", "CGPA out of 10", {
            min: 0,
            max: 10,
            knockout: { op: "gte", value: 6, note: "Below 6 CGPA" },
          }),
          q("file_upload", "resume", "Upload your resume", {
            mapsTo: "resume",
            accept: ["pdf", "doc", "docx"],
            maxMb: 10,
          }),
          consent(),
          whatsapp(),
        ],
        {
          endings: [
            thanks(
              "You are registered, {{name|}}. Bring a photo ID on the day. We will message you the schedule.",
            ),
          ],
        },
      ),
  },
  {
    key: "walk_in",
    name: "Walk-in registration",
    description: "Quick registration for a walk-in day. Short, phone friendly, no resume needed.",
    settings: { wiring: "candidate", dedupe: "email" },
    build: () =>
      make(
        "Walk-in registration",
        [
          contactBlock(),
          q("multiple_choice", "role", "Which role are you here for?", {
            required: true,
            maxChoices: 2,
            options: opts("Event executive", "Sales", "Operations", "Design", "Not sure yet"),
          }),
          q("number", "experience", "Years of experience", {
            mapsTo: "experience_years",
            min: 0,
            max: 60,
          }),
          q("file_upload", "resume", "Resume (optional)", {
            mapsTo: "resume",
            accept: ["pdf", "doc", "docx"],
            maxMb: 10,
          }),
          consent(),
        ],
        {
          layout: "all_on_one",
          endings: [
            {
              id: "thanks",
              title: "You are registered",
              message: "Show this screen at the front desk, {{name|}}.",
              kind: "normal",
            },
          ],
        },
      ),
  },
  {
    key: "referral",
    name: "Employee referral",
    description:
      "An employee refers someone. The person referred becomes the candidate with source Employee referral.",
    settings: { wiring: "application", dedupe: "email" },
    build: () =>
      make(
        "Refer someone",
        [
          q("short_text", "referrer", "Your name", { required: true, maxLength: 120 }),
          q("short_text", "cand_name", "Name of the person you are referring", {
            required: true,
            mapsTo: "full_name",
            maxLength: 120,
          }),
          q("email", "cand_email", "Their email", { required: true, mapsTo: "email" }),
          q("phone", "cand_phone", "Their phone with country code", { mapsTo: "phone" }),
          q("dropdown", "relationship", "How do you know them?", {
            required: true,
            options: opts("Worked together", "Studied together", "Friend", "Family", "Other"),
          }),
          q("long_text", "why", "Why would they be a good fit?", {
            mapsTo: "cover_note",
            maxLength: 1500,
          }),
          q("file_upload", "resume", "Their resume", {
            mapsTo: "resume",
            accept: ["pdf", "doc", "docx"],
            maxMb: 10,
          }),
          q("legal", "consent", "Their permission", {
            required: true,
            consent: {
              purpose: "processing",
              text:
                "I have told this person that I am sharing their details with the company, and they agree. " +
                CONSENT_TEXT,
            },
          }),
        ],
        { hiddenFields: ["source", "campaign", "job", "referrer"] },
      ),
  },
  {
    key: "mentor_application",
    name: "Mentor application",
    description:
      "People who want to mentor learners: expertise, time, a link and a short video introduction.",
    settings: { wiring: "candidate", dedupe: "email" },
    build: () =>
      make("Become a mentor", [
        contactBlock(),
        q("multiple_choice", "expertise", "Where can you help?", {
          required: true,
          maxChoices: 3,
          options: opts(
            "Software engineering",
            "Product",
            "Design",
            "Marketing",
            "Sales",
            "Operations",
            "Events",
          ),
        }),
        q("number", "years", "Years of experience", { required: true, min: 0, max: 60 }),
        q("opinion_scale", "hours", "How many hours a week can you give?", {
          steps: 5,
          labels: { left: "1", right: "5 or more" },
        }),
        q("website", "linkedin", "Your LinkedIn profile", { mapsTo: "linkedin" }),
        q("video_answer", "intro", "Tell us about yourself in one minute", { maxSeconds: 90 }),
        q("long_text", "motivation", "Why do you want to mentor?", {
          mapsTo: "cover_note",
          maxLength: 1500,
        }),
        consent(),
      ]),
  },
  {
    key: "candidate_feedback",
    name: "Candidate feedback survey",
    description:
      "After the process, ask how it felt. Answers stay with the form; nobody is added to a job.",
    settings: { wiring: "none", dedupe: "none" },
    build: () =>
      make(
        "How was your experience?",
        [
          q("nps", "nps", "How likely are you to recommend applying to us to a friend?", {
            required: true,
            labels: { left: "Not likely", right: "Very likely" },
          }),
          q("rating", "clarity", "How clear was the process?", { steps: 5 }),
          q("matrix", "aspects", "Rate each part", {
            rows: [
              { id: "speed", label: "Speed of replies" },
              { id: "respect", label: "How respectful people were" },
              { id: "info", label: "Information about the role" },
            ],
            columns: [
              { id: "poor", label: "Poor" },
              { id: "ok", label: "OK" },
              { id: "good", label: "Good" },
            ],
          }),
          q("ranking", "rank", "Rank what mattered most to you", {
            options: opts("Pay", "Growth", "Team", "Flexibility", "Brand"),
          }),
          q("long_text", "comments", "What could we do better?", { maxLength: 2000 }),
        ],
        {
          endings: [
            {
              id: "promoter",
              title: "Thank you, that made our day",
              message: "We are glad it went well.",
              kind: "normal",
              when: { ref: "nps", op: "gte", value: 9 },
            },
            {
              id: "thanks",
              title: "Thank you",
              message: "We read every answer and use it to improve.",
              kind: "normal",
            },
          ],
          hiddenFields: ["source", "job"],
        },
      ),
  },
  {
    key: "offer_acceptance",
    name: "Offer acceptance details",
    description:
      "After someone accepts, collect the details HR needs and a signature. The offer itself is handled in the offer flow.",
    settings: { wiring: "none", dedupe: "none" },
    build: () =>
      make(
        "Confirm your joining details",
        [
          q("short_text", "full_name", "Full name as on your ID", {
            required: true,
            maxLength: 150,
          }),
          q("date", "joining", "Date you will join", { required: true }),
          q("address", "address", "Your current address", { required: true }),
          q("contact", "emergency", "Emergency contact", {
            required: true,
            parts: ["first_name", "phone"],
          }),
          q("legal", "accept", "Offer", {
            required: true,
            consent: {
              purpose: "terms",
              text: "I accept the offer I received and I confirm these details are correct.",
            },
          }),
          q("signature", "sign", "Sign here", { required: true }),
        ],
        { hiddenFields: ["source", "job", "application"] },
      ),
  },
  {
    key: "pre_joining",
    name: "Pre-joining details",
    description:
      "New joiners share the details HR needs before day one. Never ask for bank or tax numbers here: the HR system collects them securely.",
    settings: { wiring: "none", dedupe: "none" },
    handoff: "hris_onboarding",
    build: () =>
      make(
        "Before you join",
        [
          q("short_text", "preferred_name", "What should we call you?", {
            required: true,
            maxLength: 80,
          }),
          q("date", "dob", "Date of birth", { required: true }),
          q("address", "address", "Address", { required: true }),
          q("contact", "emergency", "Emergency contact", {
            required: true,
            parts: ["first_name", "phone"],
          }),
          q("dropdown", "shirt", "T-shirt size", { options: opts("S", "M", "L", "XL", "XXL") }),
          q("multiple_choice", "laptop", "Laptop preference", {
            options: opts("Windows", "Mac", "No preference"),
          }),
          q("file_upload", "photo", "A passport style photo", { accept: ["jpg", "png"], maxMb: 5 }),
          q("long_text", "needs", "Anything we should arrange for day one (access needs, diet)?", {
            maxLength: 1000,
          }),
        ],
        { hiddenFields: ["source", "job", "application"] },
      ),
  },
];

export const templateByKey = (key: string) => TEMPLATES.find((t) => t.key === key);
