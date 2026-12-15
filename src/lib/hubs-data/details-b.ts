import type { FeatureDetail } from "./types";

export const DETAILS: Record<string, FeatureDetail> = {
  interviews: {
    who: "Recruiters and coordinators who book interviews, and hiring managers and interviewers who sit on them. Magnet Admin, Recruiter, Hiring Manager, Coordinator and Viewer can open the page; Interviewers see only the interviews they sit on. Only Admin, Recruiter, Hiring Manager and Coordinator get the Schedule interview button.",
    tips: [
      "In the Schedule interview window, choose how to pick the time: Let the candidate choose, Offer a few times (up to 20), or Book a time now. Press Check first to try it without creating anything.",
      "Give each person a role in the Panel list: Lead, Panelist or Round robin pool. Lead and Panelist must all be free. A pool means Magnet picks one person, the one with the lightest week.",
      "Click an interview on the Calendar to open its side sheet. It has Move, Mark done, Candidate did not come, Send link again, Copy candidate link and Cancel interview.",
      "Tick Only interviews I sit on to cut the calendar down to your own. The amber badge shows how many candidates have not picked a time yet; the List tab shows them under Waiting for the candidate.",
      "Times are shown in IST. Slots sit on the :00 and :30 line and start at least 2 hours from now.",
    ],
    mistakes: [
      "Choosing times before you choose the panel. The window says Choose the panel first and shows nothing until at least one person is on it.",
      "Expecting the candidate to be able to change things for ever. They get 2 changes by default, no changes in the last 4 hours and no cancelling in the last 2 hours. After that you move it yourself from the side sheet.",
      "Rejecting, withdrawing or hiring an application cancels its open interviews at once. The candidate gets no extra message from this, so close the application with the message you want them to read.",
      "Leaving an interviewer's calendar unreadable. If Magnet cannot read a required person's calendar, the candidate is offered no times at all, while recruiters still see times plus a warning.",
    ],
    creates: [
      "An interview, waiting for the candidate or booked, with a private schedule link that lasts 14 days",
      "Invites and reminders to the candidate and the panel (24 hours and 1 hour before)",
      "A follow up task for you to mark it done or a no show once it has ended",
      "Timeline entries on the application for booking, moving, cancelling and no shows",
    ],
    reads: [
      "The application and candidate you pick",
      "Each interviewer's hours, limits and busy times (Microsoft 365 or Google when linked)",
      "Interviews from 45 days back to 90 days ahead",
    ],
  },

  scorecards: {
    who: "Interviewers, hiring managers and recruiters who sat on an interview. Magnet Admin, Recruiter, Hiring Manager and Interviewer can submit scorecards. Coordinators and Viewers cannot.",
    tips: [
      "Open the My scorecards tab on Interviews. Each row says Write scorecard or, if you started, Finish scorecard. Rows appear only after the interview has ended.",
      "Rate every criterion from 1 (weak) to 5 (excellent) and write what the candidate said or did in the box under it. Notes are required for ratings of 1, 2 and 5.",
      "Press Save draft whenever you like. Submit scorecard stays greyed out until every criterion has a rating and you have picked a recommendation.",
      "If an AI draft exists you will see Copy the AI draft into my form. It only fills the form when you press it, and you can change every line before you submit.",
      "After you submit, the Other scorecards list opens up. Before that it says other scorecards are hidden so nobody copies anyone.",
    ],
    mistakes: [
      "Submitting before you are sure. Submitting locks the card. To change it later you must press Amend with a reason and give at least 5 characters; the old version is kept in the audit log.",
      "Copying the AI draft and submitting without reading it. It is a starting point, not a score, and it never submits for you.",
      "Waiting to see what others think. You cannot see them until you have submitted, and the debrief follows the same rule.",
      "Looking for an interview that has not ended yet. It only shows up in the waiting list after its end time has passed.",
    ],
    creates: [
      "Your scorecard: ratings with evidence, a recommendation and a summary, as a draft or submitted",
      "An amendment with its reason, if you change a submitted card",
    ],
    reads: [
      "The scorecard criteria for the stage of this job",
      "Your own draft, and the AI draft if one exists",
      "Other panel members' scorecards, only after you have submitted",
    ],
  },

  debrief: {
    who: "The hiring team once the interviews are done. The page is reached from the Debrief link at the top of an interview page. Magnet Admin, Recruiter, Hiring Manager and Coordinator manage interviews; writing the decision note needs permission to move candidates (Admin, Recruiter, Hiring Manager).",
    tips: [
      "Open an interview for the candidate and press Debrief at the top right. It shows Recommendations as counts of Strong yes, Yes, No and Strong no.",
      "The Scores by criterion table puts every scorecard side by side with a Mean column. A criterion marked (spread n) is one where scores differ a lot, so start your discussion there.",
      "If the panel disagrees, a line in orange says so. Talk it through before you write the decision.",
      "Pick Hire, No hire or Undecided, then write the reason. Save decision note is enabled once the note has at least 5 characters.",
    ],
    mistakes: [
      "Expecting the debrief to move the candidate. It does not. Saving a note changes nothing in the pipeline; go to the Pipeline to move, hold or reject.",
      "Opening it when you sat on the panel but have not scored yet. You will see a blind message instead of other scorecards until you submit your own.",
      "Writing the decision note for the AI to read. Notes are always written by a person and AI never writes one.",
    ],
    creates: ["A decision note (Hire, No hire or Undecided) with your name on the application"],
    reads: [
      "Every submitted scorecard for the application",
      "The panel tally and the spread per criterion",
      "Earlier decision notes",
    ],
  },

  drives: {
    who: "Recruiters and coordinators running a campus day or a walk-in day. Magnet Admin, Recruiter, Hiring Manager and Coordinator can create drives and call people; others who can open Interviews can watch the board (interviewers see only their own walk-ins).",
    tips: [
      "On Interviews, open Walk-in drives and fill New walk-in drive: Name, Where, Starts, Ends, Minutes per slot (at least 5, default 15) and People per slot (default 2). Press Create drive.",
      "The check-in link appears once, right after you create the drive. Print it as a QR code straight away.",
      "Click a drive to open its board. It refreshes every 8 seconds and shows Registered, Checked in, Waiting and Done, then the queue with token numbers.",
      "To call someone, tick one or more interviewers in the list, then press Call next. The button stays disabled until you tick someone.",
      "For a person with no registration, paste their application id into Add by application id and press Register walk-in.",
    ],
    mistakes: [
      "Closing the page before copying the check-in link. It is not shown again. If it leaks or is lost, rotate it with the drives_rotate_token tool or the API and print the new one.",
      "Letting people guess queue numbers. Five wrong answers for one number, or forty for the whole drive, in 15 minutes lock check-in. The desk can still check the person in by hand.",
      "Calling the next person before checking who is free. Call next only accepts people who have a role in your workspace.",
    ],
    creates: [
      "A drive with its slots, a token queue and a private check-in link",
      "Walk-in interviews, one per registered person, with token numbers in arrival order",
    ],
    reads: ["Interviewers and their weekly load", "Applications you register", "Check-in times"],
  },

  availability: {
    who: "Anyone who interviews: Magnet Admin, Recruiter, Hiring Manager, Interviewer, Coordinator and Viewer can open it. Coordinators and managers also see everyone's load for the week.",
    tips: [
      "Tick the days you can interview and set From and To for each. People who never saved anything are shown with default hours.",
      "Set Gap before and Gap after (minutes) so back to back interviews do not squeeze you.",
      "Most per day and Most per week are hard limits. Magnet stops offering you once you hit them. Finished interviews count too.",
      "Under Calendar to read, choose None (hours only), Microsoft 365 or Google Workspace and type your Calendar e-mail so busy times are skipped.",
      "Press Save my hours. The Panel load this week list at the bottom shows how many interviews each person has against their weekly limit.",
    ],
    mistakes: [
      "Leaving the calendar on None. Magnet then only knows your hours, not your meetings, so it can offer a clash.",
      "Choosing a calendar Magnet cannot read. A required interviewer with an unreadable calendar means candidates are shown no times.",
      "Setting limits of 1 and forgetting. A weekly limit of 1 means you drop out of the round robin after one interview.",
    ],
    creates: ["Your interview hours, gaps, daily and weekly limits and calendar choice"],
    reads: [
      "Your saved hours",
      "Your interviews this week",
      "Free and busy times from the calendar you chose",
    ],
  },

  transcripts: {
    who: "Recruiters, hiring managers and interviewers who need to check what was said. Magnet Admin, Recruiter, Hiring Manager and Interviewer can read; Interviewers only on interviews they sit on. Coordinators, Viewers and Agency never see transcripts.",
    tips: [
      "Use the Search transcripts tab on Interviews. Type at least 2 characters, for example a skill name, and press Search. Matches are highlighted.",
      "Each result has Open at mm:ss, which opens the interview on the Transcript tab at that moment.",
      "Inside a transcript, use Find in this transcript to search one conversation, and Who is who to mark each voice as Interviewer, Candidate or Other.",
      "The AI notes tab shows summary, key moments and a draft scorecard. The draft only reaches your scorecard when you press the copy button there.",
      "The top line shows where it came from and a kept until date; the default is 5 years.",
    ],
    mistakes: [
      "Looking for a transcript of an interview where the candidate said no to recording. None is stored, and a no given in the room deletes everything.",
      "Using Delete this transcript casually. It removes the transcript, the AI notes and the AI draft. Human scorecards stay.",
      "Treating AI notes as a score. They are marked as AI and never replace a scorecard or move anyone.",
      "For a phone interview, forgetting to record consent. Staff must write at least 10 characters of evidence before The candidate said yes lets an upload or fetch go ahead.",
    ],
    creates: [
      "Speaker labels you correct",
      "A consent note if you record a phone yes",
      "A deleted transcript, if you choose Delete this transcript",
    ],
    reads: [
      "Transcripts you may read, by phrase",
      "AI summaries and key moments with time stamps",
      "Consent and retention dates",
    ],
  },

  assessments: {
    who: "Recruiters and hiring managers who test skills, and coordinators, viewers and interviewers who read results. Magnet Admin, Recruiter and Hiring Manager build tests and invite; Coordinator and Viewer can read; Interviewers see assigned applications only.",
    tips: [
      "The page has two tabs, Tests and Question bank. New test makes a draft. Each test has Build, Invites and Results tabs.",
      "Press Preview on a test to see one random draw. Then press Publish. Back to draft and Archive sit next to it.",
      "On the Invites tab, connect the test to a job first. Then pick people, choose Send by (Email, WhatsApp or Just give me the links), set Extra time and Link valid for, and press Check who would get it before Send.",
      "Extra time is a percent (0 to 300) for accessibility. Link valid for takes 1 to 60 days and is 7 by default.",
      "Under Attach to a stage you can invite automatically when someone enters a stage and require the test before moving on.",
    ],
    mistakes: [
      "Trying to invite from a draft. The tab says Publish the test first.",
      "Using an AI drafted question straight away. Drafts stay unusable until a person approves each one in the web app.",
      "Reading an anti-cheating signal as a verdict. Tab switches and paste lengths are signals; nothing is failed or blocked by them.",
      "Switching on Move forward on score without a plan. It is off by default, Magnet Admin only, and never rejects or moves anyone backward.",
    ],
    creates: [
      "A test with sections and questions",
      "Single use invite links for candidates",
      "Attempts, answers and results with grades",
    ],
    reads: [
      "The question bank",
      "The applicants of the connected job",
      "Candidate answers and integrity signals",
    ],
  },

  offers: {
    who: "Recruiters who make and send offers, with hiring managers and coordinators watching status. Magnet Admin, Recruiter, Hiring Manager, Coordinator and Viewer can open the list. Only Admin and Recruiter make and send; pay is shown to Admin, Recruiter and the hiring manager of that job.",
    tips: [
      "Start from the candidate's page. In the Offer section press Make an offer, fill role, joining date, probation, notice period and a letter template.",
      "Fill Annual CTC and add lines under it. Lines must add up to the CTC, and the dialog counts it for you. Suggest a split fills them from the template.",
      "Leave Offer valid until empty to use the default of 7 days after it is sent.",
      "On the offer page, What next lists only the step that fits the status: Ask HR to approve, Send to the candidate, Start onboarding in HRIS, Withdraw.",
      "Use the status filter on the list. Statuses run Draft, Waiting for approval, Approved, Sent back, Sent to candidate, Opened by candidate, Signed, Declined, Expired, Withdrawn.",
    ],
    mistakes: [
      "Hunting for Make an offer when there is already a live offer. It disappears while an open offer exists for that application.",
      "Sending when a job has Verify before the final offer on. The send is refused until documents are accepted, employer checks are in and, if required, the background check is read.",
      "Editing pay without the compensation privilege. Edit is hidden when pay is hidden from you.",
      "Treating Withdraw as undoable. It cancels the signature request in HRIS and works only before signing.",
    ],
    creates: [
      "An offer in Draft with an offer code",
      "Approval steps, a Teams card to approvers, a signature request in HRIS",
      "Timeline entries and portal messages that never contain pay",
    ],
    reads: [
      "The application, candidate and job",
      "Pay, only if you have the compensation privilege",
      "The letter template and the approval chain",
    ],
  },

  "offer-approval": {
    who: "Approvers named in the approval chain, usually HR. Magnet Admin, Hiring Manager and Recruiter hold the approve permission, but you can only act on the step that is waiting and is for your role (Magnet Admin can act on any step). The person who asked cannot approve their own offer.",
    tips: [
      "Open the offer from the Offers list or the Home count. In What next, press Approve or Send back.",
      "Send back needs a reason (the Why? box). The recruiter sees it and can change the offer.",
      "Approve has an optional note. After approving, the recruiter sees Send to the candidate.",
      "The Approvals box lists each step and who decided. Use it to see whose turn it is.",
    ],
    mistakes: [
      "Looking for the buttons on a step that is not yours. You will see Waiting for the approver instead.",
      "Approving from a forwarded email. A link alone decides nothing; you must be signed in.",
      "Expecting to see pay without the privilege. Pay appears only for roles that hold it.",
    ],
    creates: ["An approval or a send back, with your name, time and note on the offer timeline"],
    reads: ["The offer details", "The approval chain and which step is waiting"],
  },

  handoff: {
    who: "Recruiters and Magnet Admins, after an offer is signed. Only Magnet Admin and Recruiter hold the handoff permission, and it needs a signed-in person, never an API key.",
    tips: [
      "Open a signed offer. The button is called Start onboarding in HRIS and appears only while the hand off status is none.",
      "In the dialog, tick Also mark this candidate as Hired if you want that done now. It is a person's choice.",
      "Tick Go on even if joining documents are still missing only when you accept that risk. Otherwise accepted documents travel with the hand off.",
      "After it starts, the page shows the HRIS status. Check HRIS now re-reads it.",
    ],
    mistakes: [
      "Clicking before the letter is signed. The button is not there until the status is Signed.",
      "Worrying about a double click. Repeating it never makes a second record; it returns the current state.",
      "Assuming it runs on its own. Only a workspace with the owner switch on marks Hired on signature, and onboarding still waits for your click.",
    ],
    creates: [
      "An onboarding request or pending employee in HRIS",
      "A hand off status on the offer (pending, created, approved or failed)",
      "A Hired mark on the application, if you ticked it",
    ],
    reads: [
      "The signed offer and joining date",
      "Accepted joining documents",
      "Status from HRIS",
    ],
  },

  verification: {
    who: "Recruiters and coordinators who clear a candidate between offer and joining. Magnet Admin, Recruiter, Coordinator and Hiring Manager can see it; Admin, Recruiter and Coordinator can request, review and order.",
    tips: [
      "Open a candidate and find the Verification section. Ask for documents sends the checklist to the candidate's portal.",
      "Review each upload with Accept or Send back. Send back asks you what is wrong with the file.",
      "Use Check an employer to email a past employer's HR a one time link. Remind and Cancel appear while it is out, and Record an answer is for a reply that came by phone or email.",
      "For a background check, pick the Package, optionally write how the candidate agreed, and press Order. Check now asks the vendor for news.",
      "The badge at the top says Ready for the final offer or Not ready. The switch for it lives on the job, in the Offer and verification tab.",
    ],
    mistakes: [
      "Accepting a file that is not virus scanned. Only a file whose scan is clean can be accepted; with no scanner nothing can be accepted.",
      "Ordering a check without agreement. The candidate must agree in the portal, or you must record how they agreed.",
      "Reading a result as a verdict. A result never rejects or holds anyone; you press I have read it: cleared.",
      "Forgetting the gate. When Verify before the final offer is on, sending the offer is refused until everything is in.",
    ],
    creates: [
      "Document requests and your accept or send back decisions",
      "Employer verification requests and recorded answers",
      "Background check orders and your review note",
    ],
    reads: [
      "Uploaded documents (5 minute download links)",
      "Employer replies and differences from what the candidate claimed",
      "Vendor results",
    ],
  },

  "offer-templates": {
    who: "Magnet Admins, usually once at setup and again when policy changes. Only Magnet Admin holds the permission and opens Hiring settings.",
    tips: [
      "Open Setup, then Hiring settings. The Offers box holds the approval chain: Step name, Role that approves, Add an approver and Save approvers.",
      "HR approves every offer. You can add more approvers after HR, but HR stays in.",
      "Set Offer valid for (days), Teams link works for (hours) and Company name in letters. They save when you leave the box.",
      "The Letter templates box lists each template and its default. Add more through the API or MCP, because the page only lists them.",
    ],
    mistakes: [
      "Expecting a template picker on this page. It lists templates; each job picks its own on its Offer and verification tab.",
      "Switching on the owner switch about marking Hired when the letter is signed without thinking. It is off by default and each use is logged.",
      "Expecting changes to reach live offers. They apply to new offers.",
    ],
    creates: ["Approval chain, validity days, Teams link hours and company name settings"],
    reads: ["Current settings", "Templates and the HRIS template each one uses"],
  },

  "background-vendor": {
    who: "Magnet Admins. The checklists and vendor are set up before the first offer goes out.",
    tips: [
      "The Document checklists box in Hiring settings lists each checklist and the documents it asks for. The default is called Standard documents.",
      "The Background check vendor box has one button, Open Integrations. Switch the vendor connector on there.",
      "The built in vendor is a practice one. Its results are invented and the candidate's email tag +review, +adverse, +slow or +fail picks the outcome.",
      "Turn the gate on per job in the job's Offer and verification tab: Verify before the final offer, then Also require a background check.",
    ],
    mistakes: [
      "Using the practice vendor in production. It is refused there unless BGV_ALLOW_SANDBOX is on.",
      "Expecting to edit checklists in the Hiring settings page. It only lists them; create or change them through the API or MCP.",
      "Forgetting a virus scanner. Without one configured, no uploaded document can be accepted.",
    ],
    creates: ["A switched on vendor connector", "The job level gate settings"],
    reads: ["Checklists", "Connector status"],
  },

  "careers-public": {
    who: "Anyone with the link: job seekers, referred friends, people from social posts. No sign-in. Staff who can manage careers (Magnet Admin, Recruiter) edit it from Careers site.",
    tips: [
      "Only jobs that are open, have an approved description, are marked Show on site and are not past their apply-by date appear.",
      "Salary shows only if Show salary is on for the job and a number exists.",
      "The apply form reads the resume to pre-fill, but nothing is stored until Submit. Everything can be edited.",
      "A tracked link or a Source parameter attaches the channel to the application.",
    ],
    mistakes: [
      "Expecting a closed job to still load. It answers as closed (410) and leaves the feeds.",
      "Editing an approved description of an open job and forgetting. The job goes on hold until it is approved again.",
      "Skipping the required consent. The first box is required; the other two are optional.",
    ],
    creates: [
      "A candidate and an application tagged with the channel",
      "Consent records with the exact wording shown",
      "A confirmation message to the candidate",
    ],
    reads: ["Public jobs only", "Never salary notes, hiring team, rubric or other candidates"],
  },

  "forms-public": {
    who: "Candidates and leads who receive a form link, QR code or embed. No sign-in. Staff who build forms are Magnet Admin and Recruiter.",
    tips: [
      "Add ?source=linkedin&campaign=october to the link to record where people came from.",
      "Answers save about 600 ms after the last change, so closing the tab is safe. Coming back on the same device restores your place.",
      "One question at a time: Enter continues. On multiple choice and picture choice, press the option letter. For yes or no, press Y or N. In long text, Ctrl+Enter (Cmd+Enter on Mac) continues.",
      "Prefill an answer in the link with a.<question id>=value.",
    ],
    mistakes: [
      "Finishing in a few seconds. A response finished faster than the form's speed check is held as spam for a person to release.",
      "Using the same email twice for one form. The second is kept for a person to review; the page still says thank you.",
      "Embedding in a page that forbids framing. The embed needs the form to be framed.",
    ],
    creates: [
      "A form response, saved as a draft as people type",
      "A candidate or application, if the form is set to create one",
      "A flag for review if a knock-out answer fails (never a rejection)",
    ],
    reads: ["The published form version and link values like source and campaign"],
    shortcuts: [
      { keys: "Enter", what: "Continue to the next question" },
      { keys: "Y or N", what: "Answer a yes or no question" },
      { keys: "A, B, C", what: "Pick the matching choice on a multiple choice question" },
      { keys: "Ctrl+Enter", what: "Continue from a long text box" },
    ],
  },

  "scheduling-public": {
    who: "Candidates who get an interview link by email or message. No sign-in. Staff send it from Interviews, which Admin, Recruiter, Hiring Manager and Coordinator can do.",
    tips: [
      "The link shows the next 14 days of free times, 4 days at first; use Show more days for others.",
      "Pick a slot, answer the recording question (Yes or No, nothing is pre-ticked), then Confirm.",
      "After booking, the page shows the meeting link, an add to calendar file, Change the time and Cancel.",
      "Recruiters can press Send link again on the interview to extend a lapsed link.",
    ],
    mistakes: [
      "Sharing the link. It finds exactly one interview. Anyone with it can book or cancel.",
      "Waiting too long. The link expires after 14 days unless sent again.",
      "Changing late. No change in the last 4 hours, no cancel in the last 2, and only 2 changes by default.",
    ],
    creates: [
      "A booked time on the interview, with invites",
      "A recording consent answer, Yes or No",
      "A reschedule or cancel on the interview",
    ],
    reads: [
      "The panel's free times",
      "The interview's title, time and meeting link; never scores or contact details",
    ],
  },

  "test-taking": {
    who: "Candidates who receive a test link by email, WhatsApp or from a recruiter. No sign-in. Staff who send tests are Admin, Recruiter and Hiring Manager.",
    tips: [
      "The first screen shows time, rules, and any extra time given. You may be asked to agree to integrity monitoring; webcam pictures need a separate yes.",
      "Answers save about every 700 ms, so a reload or dropped connection loses nothing. The timer comes from the server clock.",
      "Use the question map to jump around. Submit shows what is unanswered.",
      "For coding questions, Run the examples shows sample cases; Check against all tests runs hidden cases and shows only how many passed.",
    ],
    mistakes: [
      "Using the link on two devices. It is single use and one attempt only.",
      "Leaving it open after the time ends. Magnet submits a lapsed test within about 5 minutes.",
      "Pasting into the typing test. Paste is blocked there, and unusual speed is flagged for a person.",
    ],
    creates: ["Answers, a submitted attempt and integrity signals if the candidate agreed"],
    reads: ["The test, its questions and the time allowed"],
  },

  checkin: {
    who: "Walk-in candidates at a drive, who scan a QR code at the venue. No sign-in.",
    tips: [
      "Scan the code, then type Your token number and the Last 4 digits of your phone.",
      "Press Check me in. You see your token and a message to stay nearby.",
      "The live board in Interviews shows who is next. Staff call numbers there.",
    ],
    mistakes: [
      "Guessing digits. Five wrong tries for a number locks it for 15 minutes, so ask the desk.",
      "Arriving without registration. Walk-ins are added by staff by application id first.",
      "Sharing the QR code online. Staff can rotate the link.",
    ],
    creates: ["A check-in time on your walk-in interview"],
    reads: ["The drive's name and place", "Your token and the last 4 phone digits"],
  },

  portal: {
    who: "Candidates, after they have applied. They open /me and sign in by email. No password.",
    tips: [
      "Enter your email and press Send me a link. You get a link and a 6 digit code; open the link, or type the code and press Sign in.",
      "The page has tabs: Applications, Interviews, Documents, Messages, Offer and My data.",
      "Under Documents you upload what the team asked for. Files are checked by their contents and scanned.",
      "Under Messages you write to the team per application.",
    ],
    mistakes: [
      "Waiting too long. The link and code last 15 minutes.",
      "Typing the wrong code more than 5 times locks it.",
      "Expecting scores or notes. They only see plain status labels.",
    ],
    creates: [
      "Uploaded documents",
      "Messages to the hiring team",
      "Offer responses (accept, decline, ask for a change)",
      "Requests to see, correct or delete data",
    ],
    reads: ["Only the candidate's own applications, interviews, documents, messages and offer"],
  },

  "decision-link": {
    who: "Approvers who get a Teams card for an offer. They are Magnet Admin, Hiring Manager or Recruiter users whose role matches the waiting step.",
    tips: [
      "The card shows Approve, Reject and Open. Each opens /d/<token> which only shows the offer code, step, role, job and joining date. Pay is never shown.",
      "Sign in when asked, then press the button on the page. Send back needs a Why? note.",
      "Links last 72 hours by default. Admins change this in Hiring settings.",
    ],
    mistakes: [
      "Expecting the link to decide. It does nothing until you press the button while signed in.",
      "Using it twice. Approve and Send back share one use.",
      "Forwarding it. A forwarded link cannot approve for someone else.",
    ],
    creates: ["An approval or send back, recorded with your name"],
    reads: ["Offer code, step, role, job title and joining date; no pay"],
  },

  "employer-reply": {
    who: "HR contacts at a candidate's past employer who get an email from Magnet. No sign-in. Recruiters and coordinators send it.",
    tips: [
      "Choose Can you confirm it? Yes, Partly or No.",
      "If details differ, fill Job title and From and To as yyyy-mm.",
      "Add Reason for leaving and Would you rehire them? if you wish. Both are optional.",
      "Fill Your name and Your job title so the team knows who answered.",
    ],
    mistakes: [
      "Replying twice. The link works once.",
      "Waiting more than 14 days. The request closes.",
      "Sending private details. Only the questions asked are needed.",
    ],
    creates: ["A reply on the verification record"],
    reads: ["Employer name and the claim being checked"],
  },

  "tracked-redirect": {
    who: "Anyone who clicks a shared job link. Staff with Careers manage permission (Magnet Admin, Recruiter) create the links on the job's Sources and links tab.",
    tips: [
      "Open a job, go to Sources and links, choose a Channel, add an optional Campaign, press Make link. Copy link, Copy address or use the QR code.",
      "A link looks like /j/<job-slug>?src=linkedin&cmp=oct. Campaigns allow letters, numbers, dots and dashes up to 60.",
      "The table shows views, clicks and applies per channel.",
      "Each channel also gets a unique apply email.",
    ],
    mistakes: [
      "Using one link for every channel. You lose the source.",
      "Sharing a link for a closed job. It shows a closed notice (410).",
      "Making more than 200 links for one job. That is the limit.",
    ],
    creates: ["A click count and a source attached to the later application"],
    reads: ["The public job and the link's channel"],
  },

  "job-feeds": {
    who: "Job boards, search engines and partners that read the feeds. No sign-in. Magnet Admin and Recruiter control what appears by publishing or hiding jobs.",
    tips: [
      "Feeds live at /feeds/jobs.json, /feeds/jobs.xml, /feeds/indeed.xml and /sitemap.xml.",
      "Use Jobs on the site in Careers site to Show on site or Hide from site for each job.",
      "Each feed link carries a tracking tag, so applies from a board are counted.",
    ],
    mistakes: [
      "Expecting a hidden or closed job to stay. It leaves on the next request.",
      "Assuming auto posting to boards works. It is not built yet.",
      "Pointing a partner at the staff app. It is blocked in robots.txt.",
    ],
    creates: ["Nothing; the feeds are rebuilt from your jobs on each request"],
    reads: ["Open, approved, visible jobs; never team, rubric or budget"],
  },
};
