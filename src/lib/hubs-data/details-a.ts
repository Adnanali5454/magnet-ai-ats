import type { FeatureDetail } from "./types";

export const DETAILS: Record<string, FeatureDetail> = {
  home: {
    who: "Everyone who signs in. Every role (Magnet Admin, Recruiter, Hiring Manager, Interviewer, Coordinator, Agency and Viewer) lands here first. Use it each morning to see what is waiting for you.",
    tips: [
      "The five amber cards under What needs me today are Applications to review, Tasks due, Feedback due, Interviews today and Approvals waiting. Each card opens the list behind its number.",
      "Applications to review counts active applications still sitting in the first stage (Applied) of jobs you may see. Clear that column on the pipeline and the number drops.",
      "Tasks due counts your open tasks due by the end of today, so overdue tasks are included.",
      "The two small tiles below, Jobs open and Candidates, are plain totals. They are not things waiting for you.",
      "The Integrations strip (shown to Magnet Admin, Recruiter and Coordinator) lists how many connections are fine and names the ones that need attention. Click it to open the Integrations page.",
      "When all five cards read zero you see an All caught up note. New applicants and approvals show up here first.",
    ],
    mistakes: [
      "Expecting the Interviews today card to show your schedule. It reads 0 for now, so open the Interviews page for the real day.",
      "Comparing your numbers with a colleague's. Cards only count what your role may see. A Hiring Manager sees only their own jobs, and Agency users only the jobs shared with them.",
      "Reading a dash as zero. A dash means the numbers are still loading. Wait a moment before you trust the page.",
    ],
    creates: ["Nothing. Home only shows counts."],
    reads: [
      "Counts of open jobs, candidates, applications in the first stage, your due tasks and your pending scorecards",
      "Requisitions waiting for your approval",
      "A summary of connection health for people who may see integrations",
    ],
    shortcuts: [
      { keys: "g then h", what: "Go to Home from anywhere" },
      { keys: "Ctrl K or Cmd K", what: "Open or close the command palette" },
      { keys: "/", what: "Open the command palette" },
      { keys: "?", what: "Show the keyboard help" },
    ],
  },

  tasks: {
    who: "Every signed-in role. Recruiters, coordinators and hiring managers use it to work through follow-ups. Anyone who may write notes (Magnet Admin, Recruiter, Hiring Manager, Interviewer, Coordinator) can add tasks from a candidate profile.",
    tips: [
      "The page title is My tasks. It lists only your open tasks. Tick the box next to a task to finish it.",
      "A task with the amber Waiting too long badge is a nudge Magnet made because a candidate stayed in a stage past its time limit. Set that limit per stage on the job's Hiring steps tab.",
      "A task that belongs to a candidate shows their name as a link. Click it to open the profile and act before you tick the task.",
      "To add your own task, open a candidate and use Add a task in the Tasks box on the right. You can set a Due date there.",
      "The Tasks due card on Home counts tasks due today or earlier, so the number there and this list line up.",
    ],
    mistakes: [
      "Looking for an Add task button on this page. There is none. New tasks are created on a candidate profile, or by Magnet as a nudge.",
      "Ticking a nudge without moving the candidate. The task disappears but the person is still stuck. Move, reject or message them first.",
      "Expecting to see a colleague's tasks. The list is yours only. Magnet Admin and Recruiter can complete a task through the API, but this page still shows just your own.",
    ],
    creates: [
      "A task changed from open to done, with the time you finished it",
      "An audit log entry for the completion",
    ],
    reads: [
      "Your open tasks, with due date and linked candidate",
      "Stage time limits, which are the source of the nudge tasks",
    ],
    shortcuts: [{ keys: "g then d", what: "Go to Tasks from anywhere" }],
  },

  requisitions: {
    who: "Hiring Managers and Recruiters raise requests. Hiring Managers and Magnet Admins approve them. Viewers can read them. Agency, Interviewer and Coordinator roles cannot open this page. Use it before any job exists.",
    tips: [
      "Click New requisition. Role title and Department are required. Designation, People needed, How urgent, Budget from and to (per year), Why and Details are optional.",
      "The status tabs are All, Waiting, Approved, Rejected and Drafts. Use Waiting to see what is stuck with an approver.",
      "Every request runs through three steps in order: Manager, Department head and HR. The step chips on each card show waiting, later, approved or rejected with the date and comment.",
      "Approve and Reject buttons only appear when it is your turn and the step needs your role. A Magnet Admin can act on any step.",
      "After the last step is approved, open Jobs, click New job and pick the requisition under From an approved requisition. The title, team and headcount fill in.",
      "A rejected request keeps its comment. Fix the details, then click Send for approval on the card to try again.",
    ],
    mistakes: [
      "Trying to approve your own request. Magnet refuses it. Someone else must decide.",
      "Approving two steps yourself. If you approved an earlier step you cannot approve a later one on the same request.",
      "Rejecting without a comment. The Reject dialog requires one so the requester knows what to fix.",
      "Creating a job straight away and skipping the request. A job made from a requisition is refused until the requisition is approved, and its headcount counts against the approved number.",
    ],
    creates: [
      "A requisition with a code and a status that moves from pending approval to approved or rejected",
      "One approval row per step with who decided, when and the comment",
      "Audit log entries for each submit and decision",
    ],
    reads: [
      "Departments and designations from your organisation options",
      "The approval chain set by a Magnet Admin",
      "Your role, to decide which buttons to show",
    ],
    shortcuts: [{ keys: "g then r", what: "Go to Requisitions from anywhere" }],
  },

  jobs: {
    who: "Everyone can open the list, but what you see depends on your role. Magnet Admins and Recruiters create and manage jobs. Hiring Managers see jobs they own or sit on the team of. Agency users see only jobs shared with them.",
    tips: [
      "The list tabs are All, Open, Drafts, On hold, Closed, Archived and Templates. The search box filters by title. Each row shows applicants in pipeline, the recruiter and the target date.",
      "Click New job. You can start from an approved requisition or a job template. Pick a Hiring steps template (Tech, Sales, Ops, Design and others) to get the stages for free.",
      "A job page has tabs: Pipeline, Details, Hiring steps, Team, Shortlist, Screening, Sources and links, and Offer and verification. Some tabs only show for roles that hold the matching permission.",
      "The main button changes with status. A Draft or On hold job shows Publish. An Open job shows Put on hold. A Closed or Archived job shows Reopen.",
      "The three dots menu holds Copy as a new draft, Save as template, Close job and Archive.",
      "Find past candidates sits at the top of an active job. It suggests earlier applicants for this role.",
    ],
    mistakes: [
      "Publishing straight from a draft. Publish is refused until the description is approved on the Details tab.",
      "Editing the text of an open job. The change needs a fresh approval, and the job goes On hold until someone approves the new text.",
      "Expecting Close job to reject people. It does not touch applications. A closed or archived job also stops taking new candidates, so move or reject people first.",
      "Closing a job when you only need to pause it. Use Put on hold if you may carry on later.",
    ],
    creates: [
      "A job in Draft status with its stages",
      "A job template when you choose Save as template",
      "A copy of a job as a new draft, with stages, scorecards, skills and questions",
      "Status changes, each written to the audit log",
    ],
    reads: [
      "Jobs your role may see, with applicant counts",
      "Approved requisitions and saved job templates, for the New job dialog",
      "Organisation departments for the Team field",
    ],
    shortcuts: [{ keys: "g then j", what: "Go to Jobs from anywhere" }],
  },

  "job-post-ai": {
    who: "Magnet Admins and Recruiters, because they can edit a job. Hiring Managers hold the AI permission but cannot edit jobs, so they do not see the helper. Use it when a draft job needs a description.",
    tips: [
      "Open a job, go to the Details tab and find the AI helper panel on the right. Type a few notes, then click Draft with AI. The button stays off until the notes have at least 2 characters.",
      "The draft appears in the panel but is not saved. Read it, then click Use this description to copy it into the editor.",
      "The panel also shows an Inclusive language check with suggested rewrites, a Search title, short social posts and a Screening criteria draft.",
      "After you edit, click Save changes first, then Approve description. Approve stays disabled while there are unsaved changes.",
      "A line under the draft tells you which model wrote it. It says Mock AI when no AI key is set, so do not treat mock text as final copy.",
    ],
    mistakes: [
      "Skipping approval. A job cannot be published or reopened until a person approves the description.",
      "Editing an approved description and forgetting to approve again. The status goes back to Needs approval, and an open job drops to On hold.",
      "Leaving the AI's claims about pay, perks or location unchecked. Compare with the approved requisition before you approve.",
      "Pasting long source text into the notes. A few short lines work better.",
    ],
    creates: [
      "A stored draft description with an inclusive language check, a search title, short posts and a screening criteria draft",
      "A job description, once you use the draft and save",
      "An approval stamp with your name and the time",
    ],
    reads: [
      "Your notes and the job's title, team, skills and location",
      "The AI helper setting and your monthly AI budget",
    ],
  },

  "job-steps": {
    who: "Magnet Admins and Recruiters edit the steps. Everyone else who can open the job only reads them. Set the steps before you publish, because they decide what the pipeline columns are.",
    tips: [
      "On the Hiring steps tab each step has a name, a Time limit (hours) and a Scorecard needed box. The first step (Applied) and the last (Hired) are fixed.",
      "Use the up and down arrows to reorder middle steps. Click Add a step to insert a new one before Hired, then click Save steps.",
      "When Scorecard needed is on you can list criteria with a weight from 0 to 10 under that step. Click Add criterion for more.",
      "A step with a time limit creates a Waiting too long task when someone sits in it past the limit. A new step starts with 72 hours.",
      "A job can have 2 to 15 steps. Names can be up to 60 characters.",
      "To tie a test to a step, open the test in Assessments and use Attach to a stage.",
    ],
    mistakes: [
      "Trying to remove a step that still has people in it. Move or reopen everyone out of it first, including rejected, withdrawn and hired ones.",
      "Turning on Scorecard needed without thinking. People cannot move forward from that step until a scorecard is filled in, and anyone who sat on a finished interview must submit theirs. Only a Magnet Admin can override with a reason.",
      "Expecting a step change to move candidates. Reordering never moves anyone.",
      "Leaving unsaved changes. Save steps stays off until something changes, and the edits are lost if you leave the tab.",
    ],
    creates: [
      "Updated stages for the job",
      "Scorecard criteria for stages that need a scorecard",
      "An audit entry that lists the previous stage names",
    ],
    reads: [
      "The job's current stages and how many people are in each",
      "Scorecards already set for the job",
      "The Hiring steps templates used when the job was created",
    ],
  },

  "job-team": {
    who: "Magnet Admins and Recruiters can change the team. Others who can open the job only read it. Review it when someone joins, leaves or when you hand a job to an agency.",
    tips: [
      "The Team tab has four parts: Recruiter, Hiring manager, Interview panel and Shared with agencies. Click Save team to keep your changes.",
      "The hiring manager sees the job and its candidates, even when they did not create it.",
      "The panel list offers people with the Interviewer, Hiring Manager, Recruiter or Magnet Admin role. Ticked people are the ones who can be put on interviews for this job.",
      "Tick an agency user under Shared with agencies and they see this job. They still see only the candidates they submit themselves.",
      "Replacing the recruiter or hiring manager removes the access their old team row gave them.",
    ],
    mistakes: [
      "Looking for an agency that is not listed. Only active people with the Agency role appear. Ask a Magnet Admin to add the user first.",
      "Forgetting to click Save team. Nothing changes until you do.",
      "Sharing a job with every agency by default. Each agency can submit candidates, so share only with the ones you want.",
      "Assuming someone can see the job because they have a role. Hiring Managers and Interviewers only see jobs they are named on.",
    ],
    creates: [
      "Team rows for the job: recruiter, hiring manager, panel members and agencies",
      "Changes to who can see this job and its candidates",
    ],
    reads: ["Active staff users and their roles", "The job's current team"],
  },

  pipeline: {
    who: "Magnet Admins, Recruiters, Hiring Managers, Coordinators, Interviewers and Viewers can look. Only Magnet Admin, Recruiter and Hiring Manager can move or reject. Agency users see only the people they submitted. Use it every day you have new applicants.",
    tips: [
      "The Pipeline page lists open jobs with their active counts. Click one to open the job's Pipeline tab, where the board lives.",
      "Switch between Board and Table with the View buttons. In the table, tick Include rejected and hired to see everyone. The board shows up to 5,000 people.",
      "Click Add candidate to put someone into this job. Moving a card into the Hired stage asks you to confirm first.",
      "Tick cards, or press X on the focused card, and a bar appears with Move to... and Reject... for the whole selection. Up to 500 at a time.",
      "Keyboard: J and K walk down and up a column, H and L jump to the neighbouring stage, E advances the card, R opens the reject dialog, X selects, and Enter opens the person.",
      "The reject dialog has a message template. It is saved as a draft on the record, and nothing is sent from there.",
    ],
    mistakes: [
      "Moving someone out of a step that needs a scorecard before the scorecard is in. Magnet blocks it and names who still owes one. A test marked must finish also blocks the move.",
      "Moving into Hired for a job with no free seat. Magnet refuses the hire when the headcount is full.",
      "Rejecting by mistake. Use Reopen this application on the person's profile. For a hire, use Undo hire with a written reason, which only a Recruiter or Magnet Admin can do.",
      "Pressing shortcut keys while typing. They are ignored inside fields and dialogs, so click out of the field first.",
      "Assuming a rejection note emailed the candidate. It is stored as a draft only.",
    ],
    creates: [
      "Stage moves with the time, your name and the time in stage reset",
      "Rejections with a reason, a note and a stored message draft",
      "Hires, which use up an open position",
    ],
    reads: [
      "Applications on the job with candidate details, scores and stage time",
      "The job's stages and their rules",
      "Rejection reasons set up for your workspace",
    ],
    shortcuts: [
      { keys: "J / K", what: "Next or previous card in the column" },
      { keys: "H / L", what: "Jump to the card in the previous or next stage" },
      { keys: "E", what: "Advance the focused or selected cards to the next stage" },
      { keys: "R", what: "Reject the focused or selected cards" },
      { keys: "X", what: "Select or unselect the focused card" },
      { keys: "Enter", what: "Open the focused candidate" },
      { keys: "g then p", what: "Go to Pipeline from anywhere" },
    ],
  },

  "applications-add": {
    who: "Magnet Admins, Recruiters, Coordinators and Agency users can add a person to a job. Use it for referrals, walk-ins and people you met at an event.",
    tips: [
      "Open the candidate and use the Add to a job dropdown at the top. It lists only open jobs the person is not already in.",
      "On a job's Pipeline tab, click Add candidate to pick or create a person. If the email or phone already exists, you see the match instead of a twin.",
      "The person always starts in the first stage, Applied. Move them on from there.",
      "The new application appears on the profile and the timeline records it.",
      "Agency users can only add people to jobs shared with them. An agency cannot add to a job that is not Open.",
    ],
    mistakes: [
      "Creating a new profile for someone who already exists. Search the Candidates page first.",
      "Adding someone to a job that is closed, archived or a template. Magnet refuses it.",
      "Adding the same person twice. If they already have an application you get a plain message. If it was rejected or withdrawn, reopen it instead.",
      "Expecting to choose the starting stage. Everyone enters at Applied.",
    ],
    creates: [
      "An application in the first stage of the job",
      "A timeline event on the candidate",
      "A new candidate profile, when you add a new person from the pipeline",
    ],
    reads: ["Open jobs you may see", "Existing candidates, to warn you about likely duplicates"],
  },

  "job-notes": {
    who: "Magnet Admins, Recruiters, Hiring Managers, Interviewers and Coordinators can write notes, tags and tasks. Viewers and Agency users cannot. Write one after every call or conversation.",
    tips: [
      "On a candidate profile the Notes box takes free text. Type @ and pick a teammate to mention them, then click Add note.",
      "Tick Private (only you and Magnet Admin) for a note that others must not read.",
      "Notes and events build the Timeline below the box, so you can read the whole story in order.",
      "Tags sit in the Tags box on the right. Type a name and click Add. Click the tag's remove button to take it off.",
      "The Tasks box next to the tags lets you add a follow-up with a due date.",
      "On the Pools page the Tags tab lists every tag with a candidate count. Magnet Admins and Recruiters can delete one there.",
    ],
    mistakes: [
      "Writing opinions or guesses as fact. Notes stay on the record, so write what you saw and heard.",
      "Putting sensitive details in a normal note. Use Private only when it is truly personal. Other staff with access can read everything else.",
      "Making a new tag spelling each time, such as referral and Referral. Check the Any tag filter on Candidates for existing names first.",
      "Assuming the candidate can see notes. They cannot, but staff with access to the profile can.",
    ],
    creates: [
      "A note on the candidate, optionally private, with mentions",
      "Tags on the candidate",
      "Timeline entries",
    ],
    reads: ["The candidate's timeline, tags and tasks", "Active staff, to offer @ mentions"],
  },

  "decision-record": {
    who: "Magnet Admins, Recruiters and Hiring Managers. These are the roles that can move or reject people. Use it every time you say no, so the reason can be explained later.",
    tips: [
      "Reject from the pipeline with R, from the bulk bar with Reject..., or from the Decide box on the candidate profile.",
      "The dialog needs one Reason. The Reject button stays disabled until you pick one.",
      "Add a Note for your team (up to 1,000 characters) so the next person knows the context.",
      "Message to the candidate has templates such as Polite no, keep in touch, After interviews, with thanks and Position filled. The default is Do not send a message.",
      "A rejection can be reopened. Use Reopen this application on the profile. A hired person needs Undo hire with a reason.",
    ],
    mistakes: [
      "Picking a random reason to get past the dialog. The reasons feed later reports.",
      "Believing the template message was sent. It is saved as a draft on the record. Nothing is sent from this dialog.",
      "Rejecting a person in an already rejected or withdrawn state. Only active applications can be rejected.",
      "Looking for a Hold option. There is no hold decision on a candidate. Leave them in their stage, or use a tag or a task.",
    ],
    creates: [
      "A rejection on the application with the reason, note and message draft",
      "An application status of rejected, which can be reopened",
      "A timeline event and an audit entry",
    ],
    reads: [
      "Rejection reasons for your workspace",
      "Message templates",
      "The application's current stage and status",
    ],
    shortcuts: [{ keys: "R", what: "Open the reject dialog on the pipeline board" }],
  },

  candidates: {
    who: "Magnet Admins, Recruiters, Hiring Managers, Interviewers, Coordinators and Viewers see the list, scoped to their jobs. Agency users see only the people they submitted. Use it to look someone up or to read a full story.",
    tips: [
      "Search by name, skill, company or city. The Skill and City boxes filter further. The Any tag and Any pool filters are for staff only.",
      "The list shows 30 people at a time. Click Show more for the next page, and Clear to reset the filters.",
      "Each row shows headline, company, city, experience, tags and the number of applications.",
      "A profile has a Profile card, Applications, Resume and files, Notes, Timeline, Tags, Tasks and a panel for Consent, Possible duplicates and Similar candidates.",
      "Use Record consent or Record withdrawal on the Consent panel to keep the privacy record right.",
      "The Decide box on the right (for people who can move) holds the stage dropdown and the Reject... button.",
    ],
    mistakes: [
      "Adding a person you did not search for first. The Add candidate dialog warns about a match, but check yourself too.",
      "Expecting to merge duplicates here. The profile only lists them. Merge or keep separate on the Intake page, Duplicates tab.",
      "Ignoring a consent badge of Consent withdrawn or No consent recorded before you contact someone.",
      "Assuming everyone sees contact details. Roles without the contact permission have them hidden.",
    ],
    creates: [
      "A candidate profile when you add someone by hand",
      "Notes, tags, tasks and consent records on a profile",
      "Applications when you use Add to a job",
    ],
    reads: [
      "Candidates, applications, files, timeline, tags, pools and consent",
      "Possible duplicates by email or phone, and similar people by shared skills",
    ],
    shortcuts: [{ keys: "g then c", what: "Go to Candidates from anywhere" }],
  },

  pools: {
    who: "Everyone who can view candidates can read pools. Only Magnet Admins and Recruiters create or change pools and tags. Use pools for people you want to keep warm.",
    tips: [
      "The page has two tabs, Pools and Tags. In Pools, type a name, choose a Kind and click Create.",
      "Kinds are manual, skill, city, college, batch and silver medalist. The kind is a label that helps you sort. It does not fill the pool for you.",
      "Click a pool to see its members in the panel on the right. The remove button takes one person out of the pool.",
      "Add people from a candidate profile using Add to a pool, or let Intake add a whole upload batch to a pool.",
      "Filter by pool on the Candidates page and in Search to find everyone in it.",
    ],
    mistakes: [
      "Expecting the kind to add people automatically. A skill or city pool starts empty.",
      "Making near duplicate pool names such as Campus 2026 and Campus 26. Check the list first.",
      "Thinking a pool lets you message everyone at once. This page has no send button, and messages go through the Messages area.",
      "Deleting a tag you still use. Deleting it takes it off every candidate that carried it.",
    ],
    creates: ["A pool with a name and a kind", "Pool membership rows", "Tags with a name"],
    reads: [
      "Pools with member counts",
      "Members of the pool you opened",
      "Tags with candidate counts",
    ],
    shortcuts: [{ keys: "g then t", what: "Go to Talent pools from anywhere" }],
  },

  search: {
    who: "Magnet Admins, Recruiters, Hiring Managers, Interviewers, Coordinators and Viewers. Agency users do not get this page. Use it when a role opens and you want a head start from people you already know.",
    tips: [
      "The How to search box has three modes: Meaning and words (the default), Meaning only, and Words only. Switch to Words only when you need an exact term.",
      "Try a full sentence such as react developer who has run live events, Pune. Results are fetched as you stop typing.",
      "Click Filters for City, Skills, Notice period up to (days), Experience from and to, Source, Now in stage, Talent pool, and Only people open to future jobs.",
      "The line above the results shows the count and how fast it ran. The search is kept in the address, so you can share the link.",
      "J and K, or the arrow keys, move through the results. Enter opens the person. Press f to jump back to the search box.",
      "Empty search shows people newest first.",
    ],
    mistakes: [
      "Treating a match as a decision. It is a lead to check by a person.",
      "Forgetting the future jobs filter. Without Only people open to future jobs you see people who may not want to be contacted for new roles.",
      "Searching a blinded job by name. Names and cities of blinded people are skipped.",
      "Using many filters at once and getting Nobody found. Clear them one at a time.",
    ],
    creates: ["Nothing. Search only reads."],
    reads: [
      "Candidate profiles you may see, ranked by meaning and words",
      "Talent pools, sources and consent flags for the filters",
    ],
    shortcuts: [
      { keys: "J / K or arrow keys", what: "Move down or up the results" },
      { keys: "Enter", what: "Open the highlighted person" },
      { keys: "f", what: "Focus the search box" },
      { keys: "g then q", what: "Go to Search from anywhere" },
    ],
  },

  rediscovery: {
    who: "Magnet Admins, Recruiters and Hiring Managers can run it. Only people who may add candidates (Magnet Admin and Recruiter) can add the results to the job. Run it as soon as a new job is open.",
    tips: [
      "Open a job and click Find past candidates at the top. The command palette has the same action.",
      "The dialog is titled Past candidates for the job. Results are ranked by fit, with the reasons shown for each person.",
      "Use City, Notice up to (days) and Years from to narrow the list. It returns up to 30.",
      "Tick people, click Review to add, then check the preview. It says how many will be added with the source Rediscovery and how many are skipped.",
      "Then click Add to this job. The people enter the first stage of the job.",
    ],
    mistakes: [
      "Expecting everyone to show. Only people who agreed to be kept in mind for future jobs, and who are not already in this job, appear.",
      "Skipping the preview. People already in the job are skipped, and the preview tells you why.",
      "Assuming adding sends a message. Nobody is contacted until you write to them yourself.",
      "Running it on a closed or archived job. The button is hidden for those.",
    ],
    creates: [
      "Applications in the job, with the source Rediscovery",
      "Timeline entries for each person added",
    ],
    reads: [
      "Earlier candidates with future jobs consent",
      "The job's skills, location and requirements",
    ],
  },

  intake: {
    who: "Magnet Admins, Recruiters and Coordinators. Other roles see a message that the page is for recruiters. Use it when you have a pile of resumes or a spreadsheet to bring in.",
    tips: [
      "There are six tabs: Upload, Import, Review, Duplicates, Flags and Quality.",
      "On Upload, choose files or a folder, or drop a ZIP. Limits: 25 MB per file, 2,000 files per batch, and a ZIP may hold up to 2,000 files and 1 GB unpacked.",
      "Give the batch a name, pick Add to a job and Add to a talent pool before you click start. Everyone read in that batch lands there.",
      "The progress board updates live and shows each file with a status. You can leave the page and come back, because the work continues. Retry failed re-runs the files that failed.",
      "On Import, upload a CSV or XLSX with one person per row, up to 5,000 rows and 10 MB. Map the columns, check the preview, and save the mapping for next time.",
      "On Review, fix what the reader doubted, then click Save person and Looks right. A section called What the reader saw shows the visible text.",
      "On Duplicates, choose Merge into one of the two people or Keep separate.",
    ],
    mistakes: [
      "Uploading a scan or photo and expecting full text. Scans and old DOC files may wait for the parser or fail with a plain reason. Use Retry failed after it is fixed.",
      "Skipping Review. Items that need review do not become reliable profiles until you check them.",
      "Merging the wrong way round. The merge keeps the record you choose and moves the rest into it. Undo works only for 7 days from the Recent merges list.",
      "Ignoring the Flags tab. Hidden or injected instructions in a resume are flagged with the exact text. Magnet never follows them, but you decide what they mean.",
      "Running the same spreadsheet again. It attaches to existing people, but check the preview first.",
    ],
    creates: [
      "An upload batch with one item per file",
      "Candidate profiles with parsed skills, experience and a stored original file",
      "Applications in the first stage of the chosen job, and pool members",
      "Duplicate reviews, merge records and manipulation flags",
    ],
    reads: [
      "Uploaded resumes, ZIPs and spreadsheets",
      "Existing candidates, to find the same email or phone",
      "Open jobs and talent pools for the upload form",
    ],
    shortcuts: [{ keys: "g then u", what: "Go to Intake from anywhere" }],
  },

  screening: {
    who: "Magnet Admins, Recruiters and Hiring Managers (for their own jobs) can write the rubric and run scoring. Coordinators and Viewers can read. Interviewers and Agency users see nothing of scoring.",
    tips: [
      "Open a job and the Screening tab. It has three parts: Rubric, Scoring and Fairness.",
      "On Rubric, type who you want in plain words and click Draft a rubric. You get criteria with weights, must-haves, and red flags to edit.",
      "The rubric is saved as numbered versions. A draft version does nothing until you click Approve.",
      "On Scoring, choose Who (Applicants not scored yet, Scores out of date after a rubric change, or Everyone), then click Estimate the cost. Start the run from the estimate.",
      "Under Per job switches you can turn on Score all new applicants. It is off by default.",
      "A weights-only change recalculates scores at once with no new AI cost. A criteria change marks scores out of date and asks for a re-score.",
    ],
    mistakes: [
      "Starting a run with no approved rubric. Scoring only uses a rubric a person approved.",
      "Writing criteria about age, gender, religion, caste, marital status, nationality, disability, appearance or college prestige. Magnet refuses them.",
      "Starting a big run without checking the estimate. A run over the monthly AI budget is refused and a run that hits the cap stops and keeps what it made.",
      "Treating the Match as a verdict. Missing evidence counts as 2 out of 5, never zero, and a failed must-have only flags the person. Nobody is moved or rejected for you.",
    ],
    creates: [
      "Rubric versions (draft or active) for the job",
      "Scores with criteria, quoted evidence and the rubric version",
      "Scoring runs with progress and cost",
    ],
    reads: [
      "Applications and their redacted resume text",
      "The job's skills and description for the first draft",
      "Your monthly AI budget and what you have spent",
    ],
  },

  shortlist: {
    who: "Magnet Admins, Recruiters and Hiring Managers (their own jobs) can use all of it. Coordinators and Viewers can read. Interviewers and Agency users cannot open it. Use it once scoring has run.",
    tips: [
      "Open a job and the Shortlist tab. Candidates appear ranked by Match from 0 to 100, with a plain reason for each of the top ones.",
      "Shortlist size sets how many are treated as the top. The default view shows the top N plus a few borderline people, with a why-not note for them.",
      "Drag a Weights slider (0 to 10 in half steps) and the ranking changes instantly. Nothing is saved until you click Save as new version.",
      "Tick two to four people and click Compare to see criteria and evidence side by side.",
      "A banner at the top tells you how many applicants have no score yet or have an older rubric score, with a Go to scoring button.",
      "In blind mode each row has an un-blind button that asks for a written reason.",
    ],
    mistakes: [
      "Comparing only the total. Open the evidence. A gap in evidence is not the same as a weak candidate.",
      "Saving new weights lightly. Save as new version approves a new rubric at once and recalculates all scores.",
      "Trusting a stale ranking. Check the stale and unscored banner before you share a shortlist.",
      "Expecting the shortlist to move people. It only ranks. Move or reject on the pipeline.",
    ],
    creates: [
      "A new approved rubric version, when you save changed weights",
      "An audit entry when you un-blind someone",
    ],
    reads: [
      "Scores, criteria and quoted evidence for the job's applicants",
      "The active rubric and its weights",
    ],
  },

  fairness: {
    who: "Magnet Admins, Recruiters and Hiring Managers (their own jobs) can open it. Coordinators and Viewers can read. Interviewers and Agency users cannot. Use it before you rely on a shortlist and when a rubric changes.",
    tips: [
      "Open a job, Screening, then Fairness. It covers the last 90 days of that job.",
      "The report has two tables: Passed by the score and Advanced by a person. Each lists groups with passed of n, the rate and a ratio.",
      "Groups are by college tier and by any self-declared details that a form collected. It never feeds into scoring.",
      "A group is flagged Gap to look at when its ratio is under 0.8 of the best group. Groups of fewer than 10 people are listed as too few to compare.",
      "To hide identities while you score, tick Blind mode on the Scoring part, under Per job switches.",
      "Approving a rubric also runs a short fairness check and shows the result as a note.",
    ],
    mistakes: [
      "Reading a small group as a finding. With a handful of people one decision swings a percentage. Those groups are not shown for that reason.",
      "Thinking the report blocks anything. It is advice only, and people decide.",
      "Expecting data that was never collected. Declared details stay empty until a form asks for them.",
      "Turning blind mode off to read the report. You do not need names to read it.",
    ],
    creates: ["Nothing. The report only reads."],
    reads: [
      "Scores and stage moves for the job over the last 90 days",
      "College tiers from parsed profiles",
      "Self-declared details collected through forms, when any exist",
    ],
  },

  "skills-match": {
    who: "Magnet Admins, Recruiters and Hiring Managers (their own jobs), because it needs permission to manage screening. Use it after you have advanced and rejected a good number of people on one job.",
    tips: [
      "Suggestions show on the job's Shortlist tab as a banner above the list, with Accept and Not now.",
      "A suggestion needs history: at least 10 advance or reject decisions, with at least 5 advances.",
      "Accept saves and approves a new rubric version with the changed weight. Scores are recalculated from the stored evidence, with no new AI cost.",
      "You can also drag the Weights sliders yourself and click Save as new version. Reset puts them back.",
      "A pending suggestion goes away when the rubric changes or the decisions stop supporting it. It can come back if they support it again.",
    ],
    mistakes: [
      "Expecting suggestions on a new job. There is nothing to learn from yet.",
      "Accepting every suggestion. Each one is only a pattern in your past choices, so check it is a real reason and not a habit.",
      "Forgetting that Accept applies at once. It creates a new active rubric version.",
      "Looking for it on the Screening tab. It lives on the Shortlist tab.",
    ],
    creates: [
      "A new rubric version with the changed weights",
      "Recalculated scores",
      "A recorded response (accepted or dismissed) for each suggestion",
    ],
    reads: [
      "Your earlier advance and reject decisions with the scores at that time",
      "The active rubric",
    ],
  },

  anonymised: {
    who: "Anyone who can open screening (Magnet Admin, Recruiter, Hiring Manager, Coordinator, Viewer) sees the blind view when blind mode is on for the job. Only those who manage screening (Magnet Admin, Recruiter, Hiring Manager) can un-blind.",
    tips: [
      "Blind mode is a job setting. Turn it on in Screening, then Scoring, under Per job switches.",
      "With it on, a candidate profile shows a banner, an alias such as Candidate 7QF2, and an Anonymised resume box.",
      "The anonymised text removes name, contact, address, gender cues, age, marital status, religion, caste and college names. Line numbers stay, so evidence like resume line 12 still works.",
      "Blind mode also hides names and details in the pipeline, the candidate list, search and the shortlist. Name and city searches skip blinded people.",
      "To reveal one person, click Un-blind this person, write a reason and click Show identity.",
    ],
    mistakes: [
      "Looking for a Blind view button on the profile. There is none. It follows the job's blind mode.",
      "Un-blinding with a throwaway reason. The reason is saved in the audit log.",
      "Un-blinding too early. Write your note on skills before you reveal the person.",
      "Expecting blind mode to hide you from the person's other jobs. It applies per job.",
    ],
    creates: [
      "An un-blind record with your reason",
      "An audit entry and a webhook event when someone is un-blinded",
    ],
    reads: ["The redacted resume text the scorer sees", "The job's blind mode setting"],
  },
};
