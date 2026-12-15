/** Plain meanings for the words Magnet uses. Each entry points at the feature that uses it. */
export interface GlossaryEntry {
  term: string;
  meaning: string;
  feature: string;
}

export const GLOSSARY: GlossaryEntry[] = [
  {
    term: "Anonymised",
    meaning:
      "A person whose name, contact details and files were removed after a data request or when retention ran out. Their counts stay in reports, they do not.",
    feature: "anonymised",
  },
  {
    term: "Application",
    meaning: "One person applying to one job. The same person can have several applications.",
    feature: "pipeline",
  },
  {
    term: "Assessment",
    meaning:
      "A test a candidate takes online, such as questions or a coding task, with a score at the end.",
    feature: "assessments",
  },
  {
    term: "Blind mode",
    meaning:
      "A job setting that hides names, photos and college details on screening screens so people are judged on skills. A person can reveal them on purpose and the reveal is logged.",
    feature: "anonymised",
  },
  {
    term: "Campus drive",
    meaning:
      "One day or event where many students are interviewed in one go, with slots, check in and a results list.",
    feature: "drives",
  },
  {
    term: "Debrief",
    meaning:
      "The meeting after interviews where the panel compares scorecards side by side and agrees a decision.",
    feature: "debrief",
  },
  {
    term: "Fairness report",
    meaning:
      "A summary that compares how groups of candidates moved through the funnel, to spot unfair patterns early.",
    feature: "fairness-review",
  },
  {
    term: "Intake batch",
    meaning:
      "A pile of resumes uploaded together. Magnet reads each one, finds duplicates and lists them for you to check.",
    feature: "intake",
  },
  {
    term: "Knock-out",
    meaning:
      "A must-have question or rule. If the answer fails it, Magnet flags the application for a person to look at. It never rejects by itself.",
    feature: "screening",
  },
  {
    term: "Offer",
    meaning: "The written job offer: draft, approvals, send, accept, then hand-off to HRIS.",
    feature: "offers",
  },
  {
    term: "Pipeline",
    meaning: "The steps a job moves people through, from Applied to Hired, shown as a board.",
    feature: "pipeline",
  },
  {
    term: "Pool",
    meaning: "A saved group of people you may want later, such as strong designers from last year.",
    feature: "pools",
  },
  {
    term: "Pre-screen",
    meaning:
      "A short automatic chat or call that asks a candidate a few questions before a person gets involved.",
    feature: "screening",
  },
  {
    term: "Rediscovery",
    meaning:
      "Searching past candidates for a new job so a good person who applied before does not go to waste.",
    feature: "rediscovery",
  },
  {
    term: "Requisition",
    meaning: "A request to open a role. It is approved first, then becomes a job.",
    feature: "requisitions",
  },
  {
    term: "Rubric",
    meaning:
      "The list of criteria and weights a job is scored against. AI scores always show which criterion and what evidence it used.",
    feature: "screening",
  },
  {
    term: "Scorecard",
    meaning: "An interviewer's ratings and notes for one interview, against the job's criteria.",
    feature: "scorecards",
  },
  {
    term: "Shortlist",
    meaning: "The people put forward for the next step, picked from the ranked list by a person.",
    feature: "shortlist",
  },
  {
    term: "Skills match",
    meaning:
      "How closely a person's skills fit what the job asks for, using one shared list of skill names.",
    feature: "skills-match",
  },
  {
    term: "Tracked link",
    meaning:
      "A job link with a tag in it, so Magnet can tell which post or poster brought each applicant.",
    feature: "tracked-links",
  },
];
