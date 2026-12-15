import type { FeatureDetail } from "./types";

export const DETAILS: Record<string, FeatureDetail> = {
  "careers-site": {
    who: "Magnet Admins and Recruiters who own the public careers page. Everyone else sees a note that only those two roles can change it.",
    tips: [
      "The Page tab is a block editor: drag blocks onto the page and edit them on the right. Save draft keeps your work private. Publish makes it live after you confirm.",
      "The Versions list under the editor shows every saved version. Press Publish this version on an archived one to roll back.",
      "In the Jobs on the site tab a job shows Needs approval, On the site or Hidden. Use Hide from site for a confidential search.",
      "The Settings tab lists the public feed addresses (JSON, XML and an Indeed style feed) and the careers address, so you can hand them to a job board.",
      "Use Open the live site at the top right to look at the real page in a new tab.",
    ],
    mistakes: [
      "Expecting a job to appear because it is open. It must also have an approved description and Show on site on. Editing the approved description of an open job puts it on hold until it is approved again.",
      "Forgetting that Save draft is not Publish. Visitors keep seeing the last published version, or the starter page if you never published.",
      "Closing a job and expecting the link to keep working. A job that was public and is no longer answers 410 Gone and leaves the feeds and sitemap.",
      "Putting an unread mailbox in Contact for data questions. It is shown on every careers page and people use it for data requests.",
    ],
    creates: [
      "A draft version of the careers home page, and a published version when you press Publish",
      "Company details for the careers pages (name, logo, accent colour, tagline, data contact, apply email domain)",
      "A show or hide flag on each open job",
    ],
    reads: [
      "Open jobs with their description status and apply-by date",
      "The saved page versions and the careers settings",
    ],
  },

  "tracked-links": {
    who: "Magnet Admins and Recruiters who post a job in more than one place. You open it from a job, on its Sources and links tab.",
    tips: [
      "In Link builder choose a Channel from the list: Careers site, LinkedIn, Naukri, Indeed, Instagram, Facebook, WhatsApp, Telegram, Email campaign, Employee referral, Campus or Other job board.",
      "Campaign is optional. It takes letters, numbers, dots and dashes, up to 60 characters, and starts with a letter or number.",
      "After Make link you get the short link, a QR code and a unique apply e-mail address for that channel. Use Copy link or Copy address.",
      "The Your links list shows clicks and applies per link, with a Copy link button on each row.",
      "Making the same channel and campaign again returns the link you already have, so it is safe to press the button twice.",
    ],
    mistakes: [
      "Posting one link everywhere. The numbers then say nothing about which channel works. Make one link per place.",
      "Sharing links for a job that is not public yet. A banner warns you: the job must be Open with an approved description, or the link will not lead to a working page.",
      "Reaching the limit of 200 links on one job. Reuse a channel and campaign instead of inventing a new name each time.",
      "Expecting mail sent to the apply e-mail address to create candidates today. Reading that mailbox needs the jobs mailbox connection to be set up in Integrations.",
    ],
    creates: [
      "A tracked link (short code, channel, optional campaign) tied to one job",
      "A QR code and a unique apply e-mail address for that link's channel",
    ],
    reads: [
      "The job and its public status",
      "Views, clicks and applies already counted for that job",
    ],
  },

  "source-stats": {
    who: "Magnet Admins and Recruiters who want to know where one job's applicants come from. You open it from a job, on its Sources and links tab.",
    tips: [
      "The three tiles at the top add up Views, Clicks and Applies for the job.",
      "The Where people come from table splits those three counts by channel. A channel with views but no applies needs a better post, not more posts.",
      "Each tracked link also shows its own clicks and applies, so you can compare two campaigns on the same channel.",
      "For whole-company numbers by source over the last 30 days, ask Ask Magnet or use the analytics sources tool.",
    ],
    mistakes: [
      "Judging a channel after two days. A few applicants can swing the table, so wait a few weeks.",
      "Comparing clicks across channels without looking at applies. Clicks only show interest, applies show people who finished the form.",
      "Expecting people who applied without a tracked link to appear under a channel. They are not counted under any channel here.",
    ],
    creates: ["Nothing. This page only reads."],
    reads: [
      "Page views, link clicks and applications per channel for one job",
      "The job's tracked links and apply e-mail addresses",
    ],
  },

  forms: {
    who: "Magnet Admins and Recruiters build forms. Hiring Managers, Coordinators and Viewers can open the list. Only roles allowed to read answers see the Responses tab.",
    tips: [
      "Press New form for a template (job application, campus drive, walk-in, referral, feedback survey) or Describe a form to let AI draft one.",
      "The studio has six tabs: Build, Design, Settings, Share, Responses and Insights. The studio has a preview that saves and sends nothing.",
      "The Share tab builds the link, QR code, embed code (standard, popup, slider, side tab, popover) and pre-filled links with hidden fields such as source and campaign.",
      "Partial answers are saved as the person types, so you can see where people dropped off in Insights.",
      "A form can have a response limit, an opens-at and closes-at time, and a closed message. A closed form answers 410.",
    ],
    mistakes: [
      "Trying to publish an AI draft straight away. It stays blocked until a person reads it and presses I have reviewed it. Saving the draft again clears that review.",
      "Treating a knockout as a rejection. It only flags the response and the application. Nobody is rejected and the candidate is never told pass or fail.",
      "Using form scores as a real test. Scores are visible in the page source. Use Assessments for that.",
      "Adding X-Frame-Options DENY for the form address at the proxy. The embed needs the page to be framed.",
      "Expecting a second answer from the same email to replace the first. It is parked with status review, and a person decides in the Responses tab.",
    ],
    creates: [
      "A form in Draft status, then a published public form with its own link",
      "Responses, which become part of the candidate profile when an application exists",
    ],
    reads: [
      "Open jobs for the optional job link",
      "The form's responses and view counts for Insights",
    ],
  },

  capture: {
    who: "Magnet Admins, Recruiters and Coordinators can open it. Admins and Recruiters can change things. Everyone else sees a note that Capture is not part of their role.",
    tips: [
      "The six tabs are Health, Retries and dead letters, Drafted replies, Paste, Sheets and Channels.",
      "Every lead is written to a ledger before Magnet answers the provider, so a crash does not lose it. A sweep runs every minute and picks up anything late.",
      "A failed event retries after 1, 5, 30 and 120 minutes, then moves to the dead letters list on the fifth failure. A lead with no email or phone goes there at once with the reason.",
      "In Paste you can paste one resume, several separated by a line of three dashes, or lines like name, email, phone. You see a preview first.",
      "The Channels tab holds each channel's switch and setup steps. A channel works only when its own switch and its connection are both on.",
    ],
    mistakes: [
      "Ignoring a red Health card. If an event is stuck for 15 minutes the dashboard turns red and an alert is sent.",
      "Pasting people who did not agree to be contacted. Saving needs a person to confirm consent in the web app. An API key can only preview.",
      "Expecting a WhatsApp CV to be read before consent. The file is not downloaded until the consent prompt was actually sent and the person replied.",
      "Retrying everything blindly. Fix the cause first, such as an expired token in Integrations, or the same events fail again.",
    ],
    creates: [
      "Candidates and applications from leads, pasted text and sheet rows",
      "Drafted replies waiting for a person to approve",
      "A fresh try for failed events when you retry or replay",
    ],
    reads: [
      "The lead ledger with its status and last error, with no contact details",
      "Channel settings and connection health",
    ],
  },

  "capture-sheets": {
    who: "Magnet Admins and Recruiters who receive leads in a shared Google Sheet or Excel Online file. Coordinators can look at the Sheets tab but not change it.",
    tips: [
      "Each sync covers one tab of one file, in one direction. Import turns new rows into candidates. Export writes a snapshot of one job's pipeline.",
      "Import maps the header row to fields. Re-running adds nobody twice because a row is matched by email or phone and name.",
      "New rows come in on each run, and a full rescan runs once a day.",
      "Export never includes contact details, and cells that start with an equals sign or a plus are written as plain text so a sheet cannot run them as formulas.",
    ],
    mistakes: [
      "Starting before the Google Workspace or Microsoft 365 account is connected in Integrations. Sync borrows those credentials.",
      "Leaving out the header row or renaming columns after mapping. Rows then fail and wait in Retries and dead letters.",
      "Using Export as a backup of contact details. It deliberately leaves them out.",
    ],
    creates: [
      "Candidates and applications from new sheet rows",
      "A sync record with its mapping and schedule",
      "A pipeline snapshot written into the export tab, replacing its contents",
    ],
    reads: ["The connected sheet's rows and header", "A job's pipeline, for export"],
  },

  referrals: {
    who: "Any signed-in employee with a Magnet role except Agency. Magnet Admins and Recruiters also see the All referrals (HR) list.",
    tips: [
      "Fill Job, Their name, Their email, optional Phone, How you know them and Why are they a good fit, then tick the consent box and press Send referral.",
      "Send referral stays disabled until job, name, email and consent are filled.",
      "My referrals shows the status and bonus state of each referral you made. The Referral bonus box lists the rules HR published.",
      "HR can change each bonus with the Bonus state menu: pending, eligible, paid or not eligible.",
    ],
    mistakes: [
      "Referring yourself. The email is checked against your own address, including dots and plus tags, and is refused.",
      "Looking for a job that is not in the list. Only jobs that are Open and shown on the careers site can take referrals.",
      "Expecting to see whether the person already applied. You get the same thank-you either way so you learn nothing about other applicants.",
      "Marking a bonus paid for your own referral. HR cannot change the bonus of a referral they made. Duplicate referrals carry no bonus.",
      "Trying to mark a bonus paid through the API or an AI app. Paid needs a person in the web app.",
    ],
    creates: [
      "A referral, and an application in Magnet when the person is new",
      "A bonus state on the referral, set by HR",
    ],
    reads: [
      "Open jobs shown on the careers site",
      "Your own referrals, and all referrals for HR",
      "The bonus rules",
    ],
  },

  sources: {
    who: "Magnet Admins and Recruiters. The page is a coming-soon page today, so nothing here posts or sends anything.",
    tips: [
      "Today use the careers site. It also feeds job search engines through the JSON, XML and Indeed style feeds listed in the careers site Settings tab.",
      "Make one tracked link per channel on each job and post it by hand. Applicants are tagged by the link.",
      "Read the numbers in the job's Sources and links tab until posting from one place arrives in Phase 7.",
    ],
    mistakes: [
      "Waiting on this page for results. It does nothing yet, so open the careers site or a job's Sources and links tab instead.",
      "Posting one shared link on every board. You lose the source of each applicant.",
    ],
    creates: ["Nothing yet"],
    reads: ["Nothing yet. Tracked links and the careers site feeds do the work today."],
  },

  inbox: {
    who: "Magnet Admins, Recruiters and Coordinators. Hiring Managers, Interviewers, Viewers and Agency users do not see messages.",
    tips: [
      "The page has five tabs: Conversations, Templates, Sequences, Bulk sends and Delivery and opt-outs.",
      "A thread belongs to one address and channel. You can assign it, set it open, pending or closed, and add an internal note that is never sent.",
      "Press Draft with AI for a reply draft, then edit it. It is saved as a draft and never sent for you.",
      "On WhatsApp, free text works for 24 hours after the person wrote. After that only an approved template can be sent.",
      "A blocked send says why, for example that the person opted out or has no consent for that channel.",
    ],
    mistakes: [
      "Trying to message someone who opted out. There is no override anywhere. A STOP on one channel blocks every channel.",
      "Expecting quiet hours to fail a message. Outreach waits until the window ends. The default is 21:00 to 09:00 India time.",
      "Sending from an API key or an AI app. A real send needs a signed-in person in the web app.",
      "Putting private thoughts in a reply instead of an internal note. Replies go to the candidate.",
    ],
    creates: [
      "Messages in the queue, which become sent, delivered or failed",
      "Internal notes, assignments and thread status changes",
      "Drafts, including AI reply drafts",
    ],
    reads: [
      "Threads and messages with delivery status",
      "The person's consent per channel",
      "Candidate details, masked on blind jobs",
    ],
  },

  "comms-templates": {
    who: "Magnet Admins and Recruiters write and approve templates. Coordinators can read them.",
    tips: [
      "Press New template, then choose Channel, Language and Kind (utility, marketing or authentication).",
      'Merge fields include candidate first and full name, job title, company name, recruiter name and the careers link. A fallback looks like job.title|default:"the role".',
      "Rewrite changes tone and length. Translate offers eleven languages including Hindi, Hinglish, Marathi and Tamil. You choose to save the result as a new draft.",
      "Filter the list by Channel and Approval state to find templates that are waiting.",
    ],
    mistakes: [
      "Approving your own template. Whoever wrote or submitted it cannot approve it. Another person with manage rights must.",
      "Forgetting the provider's template id for WhatsApp or SMS. Approval is refused without it. SMS in India needs a DLT registered id.",
      "Editing an approved template and expecting it to stay live. The text change sends it back to draft.",
      "Using a field that does not exist, or one with no value for a candidate. An unknown field is refused on save and a missing value is refused on send.",
      "Trusting a translation without a check. Ask a speaker of the language to read it.",
    ],
    creates: [
      "A template in draft, then pending, then approved or rejected",
      "A new language version when you save a translation",
    ],
    reads: [
      "Existing templates and their approval state",
      "Connected providers for the template id check",
    ],
  },

  sequences: {
    who: "Magnet Admins and Recruiters create sequences and bulk sends. Coordinators can look. Sequences are on the Sequences tab and bulk sends on the Bulk sends tab of the Inbox.",
    tips: [
      "A sequence has up to 10 steps. Each step has a channel, an approved template and a wait in hours (the default is 48).",
      "Tick Stop when the person replies and Stop when the candidate moves to another stage. You can also start a sequence when an application enters a stage.",
      "A bulk send audience can come from the applicants of a job and their status, or a talent pool. The preview lists who is left out and why.",
      "Send a test goes only to your own email. WhatsApp and SMS templates cannot be test sent.",
    ],
    mistakes: [
      "Using a template that is not approved. Sequences and bulk sends refuse it.",
      "Switching a sequence on without testing the wording. Check the merge fields with a test send first.",
      "Confirming an old preview. If the audience, template or an opt-out changed, the preview must be looked at again.",
      "Planning a bulk send over 200 people as a Recruiter. It needs a Magnet Admin to confirm. The audience is capped at 5000.",
      "Expecting an AI app to switch a sequence on or confirm a send. Both need a person in the web app.",
    ],
    creates: [
      "A sequence that is draft, active, paused or archived",
      "Queued messages, one per step per person",
      "A bulk send with its preview and a confirmed batch of messages",
    ],
    reads: [
      "Approved templates",
      "Talent pools, jobs and stages for the audience",
      "Opt-outs and consent",
    ],
  },

  "opt-outs": {
    who: "Magnet Admins, Recruiters and Coordinators can read the list. It is on the Delivery and opt-outs tab of the Inbox. Recording an opt-out on someone's behalf needs manage rights through the API or an AI app.",
    tips: [
      "The Opted out list shows whether each entry is a candidate or just a number or address, the channel (or All channels) and the date.",
      "STOP, UNSUBSCRIBE, CANCEL, END, QUIT and OPT OUT as a whole message are picked up, plus Hindi and Hinglish phrases. A sentence that merely contains one of those words is ignored.",
      "A STOP cancels queued messages and drafts for the person, stops their sequences and keeps holding even if the number is on another record.",
      "Open a conversation to see that person's consent per channel and the consent record.",
      "START or UNSTOP, written exactly, brings a number back, but it is not consent for new messages.",
    ],
    mistakes: [
      "Looking for an Add button on the list. The page only shows entries. A STOP reply adds them, or an admin records one through the API.",
      "Re-adding a person to a sequence or pool after they opted out. They are left out anyway and you only waste a step.",
      "Deleting a candidate to honour a stop request. A stop only means do not contact. Deleting data follows your privacy process.",
    ],
    creates: [
      "Nothing from this list. Entries come from STOP replies or an admin's recorded opt-out.",
    ],
    reads: ["The suppression list", "The consent record per person and channel"],
  },

  "delivery-problems": {
    who: "Magnet Admins, Recruiters and Coordinators can read it. Admins and Recruiters can press Try again. It is on the Delivery and opt-outs tab of the Inbox.",
    tips: [
      "The Show menu offers Gave up (dead letter), Failed, Waiting and Cancelled.",
      "Each row shows the channel, the status, the provider, the number of tries and the provider's error and event history.",
      "A message retries on the same provider twice, then the next provider in your order. Waits grow from 30 seconds to 6 hours, then it gives up after six tries.",
      "The Messages by provider counts at the top show where things pile up.",
      "Waiting does not mean broken. Quiet hours and rate caps hold messages on purpose.",
    ],
    mistakes: [
      "Pressing Try again on a person who has since opted out. The check runs again and the message is cancelled.",
      "Retrying many times when the provider connection is broken. Fix it in Integrations first.",
      "Treating Cancelled as a failure. It usually means an opt-out, a reply, a stage change or a person stopped it.",
    ],
    creates: ["A message put back on the queue when you press Try again"],
    reads: ["Failed, dead, queued and cancelled messages with their provider events"],
  },

  "message-routing": {
    who: "Magnet Admins change routing. Recruiters and Coordinators can open the Messaging group of Integrations and see the routing panel and provider health.",
    tips: [
      "Message routing is a panel at the top of the Messaging group on the Integrations page, with an order per channel (email, WhatsApp, SMS).",
      "Move providers up or down. If the first refuses a message, the next is tried. Switch providers on or off on their own card.",
      "Set Quiet hours and the Time zone. Outreach waits for the window to end, while replies to people who wrote in the last day and application updates are not held.",
      "Rate caps per provider limit sends per minute and per day across all workers.",
      "Webhook addresses for delivery status and replies are listed lower in the panel, with a copy button.",
    ],
    mistakes: [
      "Testing on real candidates. Use a number or address you own.",
      "Putting a provider first that is switched off or waiting. It is skipped, so check the status chip on its card.",
      "Assuming a provider works because it is connected. Providers marked not yet verified have not been run against a live account.",
      "Setting caps too low. Messages over every cap wait 30 seconds and keep waiting.",
    ],
    creates: ["The failover order, quiet hours and rate caps for the workspace"],
    reads: ["Connected messaging providers and their health", "Message counts per provider"],
  },

  automations: {
    who: "Magnet Admins and Recruiters. This is a coming-soon page in Phase 6, so nothing here runs yet.",
    tips: [
      "Use Sequences for timed follow ups today. They stop on a reply or a stage change.",
      "Use Tasks so a person acts when needed. They show up in Needs me.",
      "Use Webhooks out to tell another tool when something happens.",
    ],
    mistakes: [
      "Waiting for workflows on this page. Visual flows with dry runs and undo are not built yet.",
      "Building a fake workflow from sequences that sends without review. Large sends still need a person to confirm.",
    ],
    creates: ["Nothing yet"],
    reads: ["Nothing yet"],
  },

  webhooks: {
    who: "Magnet Admins only. Webhooks out and Webhooks in are tabs on the Developer page.",
    tips: [
      "Webhooks out: enter an https address, tick the events and press Add subscription. The signing secret follows the Standard Webhooks method and is shown once.",
      "Press Send test on a subscription to send a sample before you rely on it.",
      "The Delivery log lists each attempt. Press Redeliver to resend one.",
      "Failed deliveries retry after 30 seconds, 2 minutes, 10 minutes, 1 hour and 6 hours, six tries in all.",
      "Webhooks in: name the source, keep Check a signature (recommended) ticked, then map fields with lines such as data.email=email. You get a private address to give to the sender.",
    ],
    mistakes: [
      "Skipping the signature check on your receiver. Anyone who finds the address could send fake events.",
      "Losing the secret. It is shown once, so create a new subscription if you did not save it.",
      "Pointing a subscription at a private network address. These are blocked, and plain http only works outside production.",
      "Putting a webhook address in a chat. The address of a Webhooks in source is private to that sender.",
    ],
    creates: [
      "An outgoing subscription with a signing secret",
      "An incoming source with its private address and field map",
    ],
    reads: ["The event list", "Recent deliveries and the log of incoming calls"],
  },

  analytics: {
    who: "Anyone with reports access sees the sidebar row, which is Magnet Admins, Recruiters, Hiring Managers and Viewers. Today only Magnet Admins see content here.",
    tips: [
      "The page shows AI usage and cost. Speed, quality and source reports are not on this page yet.",
      "Everyone else sees a note: for hiring numbers, use Ask Magnet.",
      "Ask Magnet and the API can already give the funnel for a job, candidates per stage, applications and hires by source, and stuck candidates, limited to the jobs your role may see.",
    ],
    mistakes: [
      "Looking here for time to hire or the funnel and finding nothing. Ask Magnet for them.",
      "Reading small numbers as a trend. A job with a handful of applicants tells you little.",
    ],
    creates: ["Nothing. This page only reads."],
    reads: [
      "AI usage and cost (Magnet Admins)",
      "Pipeline counts and sources through Ask Magnet or the API",
    ],
  },

  ask: {
    who: "Anyone signed in to Magnet. It answers only about what your role may see, and it can propose changes only where your role allows them.",
    tips: [
      "Chats are listed on the left. Start a new one, or open an old one. Enter sends and Shift plus Enter adds a line.",
      "Open it from a job or candidate page and it knows what you are looking at. Cards you ticked on the pipeline count as the context too.",
      "Try How many candidates are in Screening for each open job, Show me stuck candidates, or Find past candidates for this job.",
      "A proposed change appears as a card with each person, the stage they move from and to, and anything blocked. Nothing happens until you press Confirm.",
      "A chat is deleted 30 days after its last message, and you can delete one sooner.",
    ],
    mistakes: [
      "Asking it to filter or rank people by religion, caste, gender, age or similar. It refuses, kindly.",
      "Expecting it to reject, hire, send messages or delete anything. Those are not on its fixed list.",
      "Confirming a card late. It expires after 15 minutes and nothing changes.",
      "Reading its answer without checking the evidence. With no evidence shown, treat it as a guess.",
      "Pasting secrets or private notes into the chat.",
    ],
    creates: [
      "A private conversation",
      "A confirmation card that makes a change only after you confirm",
    ],
    reads: [
      "Jobs, candidates, pipeline counts and sources that your role may see",
      "Names are replaced by an alias on blind jobs",
    ],
    shortcuts: [
      { keys: "Ctrl K or Cmd K", what: "Open the command palette and choose Ask Magnet" },
      { keys: "Enter", what: "Send your question" },
      { keys: "Shift Enter", what: "Add a new line" },
    ],
  },

  "ai-usage": {
    who: "Magnet Admins only. It is the main content of the Analytics page.",
    tips: [
      "Budget for the month shows the cap with a badge: On track, 80% used, or Cap reached with AI calls paused.",
      "Use the Last 7, 30 or 90 days menu and the Task menu to narrow the view.",
      "The tiles show cost, tokens in and out, answered from cache, typical wait and failed calls. Below them are cost per day, task, person and job, and the most expensive calls.",
      "Press Export CSV to take the numbers into a sheet.",
    ],
    mistakes: [
      "Expecting every job to show. Cost is attributed to a job only when the call was tagged with it.",
      "Looking for prompts or answers. The page shows counts and costs only, never text.",
      "Fixing a cost spike here. Change the model or the limit in AI settings.",
    ],
    creates: ["Nothing. This page only reads."],
    reads: [
      "Every recorded AI call with task, person, job, tokens, cost and wait",
      "The monthly budget",
    ],
  },

  "fairness-review": {
    who: "Magnet Admins, Recruiters, Hiring Managers, Coordinators and Viewers who can view screening. Open a job, then Screening, then Fairness.",
    tips: [
      "The report compares Passed by the score with Advanced by a person, by college tier and by any self-declared details people agreed to give.",
      "A ratio below the threshold is flagged. The default threshold is 0.8, and a pass means a Match of 60 or more with no failed must-have.",
      "Groups smaller than 10 people are not compared at all and their counts are hidden.",
      "A monthly report is stored per job family, and a gap sends an alert.",
    ],
    mistakes: [
      "Reading a flag as proof of bias. It is a question to look into, not a verdict.",
      "Using these numbers to score anyone. They are never an input to scoring.",
      "Expecting Magnet to block a rubric. It reports only, unless an owner turns enforcement on.",
      "Drawing conclusions from a tiny job. Small groups are skipped for good reason.",
    ],
    creates: ["Nothing from the page. A monthly fairness report is stored per job family."],
    reads: [
      "Scored applications and whether a person advanced them",
      "College tiers from parsed resumes",
      "Self-declared details, where collected",
    ],
  },

  integrations: {
    who: "Magnet Admins, Recruiters and Coordinators can see health. Only Magnet Admins can save, test, switch or disconnect.",
    tips: [
      "Cards are grouped as Identity, Email and Calendar, Messaging, Social and Ads, Job boards, Automation platforms, Data, AI, HRIS and LMS, and Developer.",
      "The line at the top counts connected, need attention, off and not set up.",
      "A card has a status chip and a switch. Open it for fields, Save, Test connection, Connect with sign-in, Disconnect and the call log.",
      "The call log shows each request and response with secrets masked.",
      "Connections are checked for health in the background every 15 minutes.",
    ],
    mistakes: [
      "Switching on before testing. Press Test connection and read the log first.",
      "Pasting keys into chat or email. Put them in the card, where they are stored encrypted.",
      "Pressing Disconnect casually. It removes the saved keys and switches the connection off after a confirmation.",
      "Assuming a provider marked waiting or planned is fully ready. The card says what works.",
    ],
    creates: [
      "Saved, encrypted credentials for a connection",
      "A switch state (on or off) and call logs for each test",
    ],
    reads: ["Connection status, last check and recent errors", "Provider call logs"],
  },

  signin: {
    who: "Magnet Admins only. Everyone else sees a note that only a Magnet Admin can open the page.",
    tips: [
      "Microsoft sign-in shows On or Not set up and the redirect address to give your tech team.",
      "Under HRIS connection press Test connection to check the link, and Refresh company structure to update departments.",
      "Who may sign in takes a comma separated list of email domains.",
      "Roles from HRIS lets you tick which Magnet roles each HRIS role gives. The defaults map System Manager to Magnet Admin and Recruiter to Recruiter. Plain employees get none.",
      "Recent sign-ins and turn-aways shows the last 25 events.",
    ],
    mistakes: [
      "Removing your own domain or your own role mapping and locking yourself out. Keep one admin signed in while you test.",
      "Expecting a person with no matching HRIS role to get in. They cannot sign in.",
      "Changing a role and expecting it at once. Roles are refreshed from HRIS when a person signs in.",
      "Forgetting to press Save after you tick roles.",
    ],
    creates: ["The allowed domains and the role mapping, saved for the workspace"],
    reads: ["The Microsoft and HRIS connection state", "The audit log of recent sign-ins"],
  },

  roles: {
    who: "Anyone signed in can read it. It sits on the Settings page as Roles in Magnet.",
    tips: [
      "There are seven roles: Magnet Admin, Recruiter, Hiring Manager, Interviewer, Coordinator, Agency and Viewer.",
      "Your own roles are listed in Your profile on the same page.",
      "Agency is marked as external. Agency users see only the jobs shared with them.",
      "Magnet Admins change who gets which role in Sign-in, through the HRIS role mapping.",
    ],
    mistakes: [
      "Asking for Magnet Admin when Recruiter is enough. Admin also opens settings, keys, integrations and AI usage.",
      "Expecting a hidden button to be the protection. The server checks every action again.",
      "Giving an outside recruiter an internal role. Use Agency so they only see shared jobs.",
    ],
    creates: ["Nothing. This is a reading page."],
    reads: ["The role list and descriptions", "Your own roles"],
  },

  settings: {
    who: "Anyone signed in. Admin settings links appear only for Magnet Admins.",
    tips: [
      "Appearance offers Light, Dark and Same as my device, remembered on this device.",
      "Your profile comes from your work account and shows your workspace and roles. To change it, ask a Magnet Admin.",
      "Magnet Admins see links to Integrations, Hiring settings, Background jobs, AI settings, Ask Magnet settings, AI usage, Developer and Sign-in.",
      "The About this system box is for whoever looks after Magnet.",
    ],
    mistakes: [
      "Looking for a way to edit your name or email here. It is taken from your work account.",
      "Opening an admin page as another role and thinking it is broken. It shows a note that only a Magnet Admin can open it.",
    ],
    creates: ["Your theme choice, kept in this browser"],
    reads: ["Your profile and roles", "The role list"],
  },

  "hiring-settings": {
    who: "Magnet Admins only. It covers offer approval, letters, document checklists, referral bonus rules and the background check vendor.",
    tips: [
      "Offers: HR approves every offer first. Press Add an approver to add more roles after HR, then Save approvers.",
      "Offer valid for (days) and Teams link works for (hours) save when you leave the field. The defaults are 7 days and 72 hours.",
      "Company name in letters sets the name used in offer letters.",
      "Letter templates and Document checklists are listed here. Turn the verification gate on per job, on the job's page.",
      "Referral bonus rules are shown to every employee on the Referrals page. HR marks each bonus there.",
    ],
    mistakes: [
      "Turning on the owner switch to mark a candidate Hired as soon as the letter is signed without thinking. It is off by default, every use is audited, and an API key cannot change it.",
      "Expecting a change to alter offers already sent. Changes apply to new offers.",
      "Removing HR from the chain. HR must stay in.",
      "Forgetting Save rules after editing the bonus rows.",
    ],
    creates: ["The offer approval chain, validity days and link hours", "Referral bonus rules"],
    reads: [
      "Letter templates",
      "Document checklists",
      "The background check vendor's connection state",
    ],
  },

  "ai-settings": {
    who: "Magnet Admins only. Everyone else sees a note that only a Magnet admin can see the page.",
    tips: [
      "The Provider badge says which AI is live. A Mock badge means no key is set and Magnet uses made-up answers.",
      "Preferred provider offers OpenAI (default) and Anthropic. Switching resets the model for each job to that provider's defaults.",
      "Model for each job lists reading resumes, scoring a match, summarising, writing messages and job descriptions, chat, similar-candidate search and audio transcription.",
      "Monthly budget is in US dollars. 0 means no limit.",
      "Run a test call sends one short sample. It costs a fraction of a cent with a real key.",
    ],
    mistakes: [
      "Setting the budget too low and wondering why AI stops. At 100 percent AI calls pause until you raise it.",
      "Typing a model name the provider does not have. Run a test call after any change.",
      "Forgetting Save settings. The test call uses what is saved.",
    ],
    creates: ["The chosen provider, per job models and the monthly budget"],
    reads: ["Month to date spend and the call counts by task"],
  },

  "ask-settings": {
    who: "Magnet Admins only. Everyone else sees a note that they cannot change it.",
    tips: [
      "General has the on or off switch, the chat model shown from AI settings, the daily cost per person and Questions per minute.",
      "Defaults are 2 US dollars a day per person and 12 questions a minute. Mock AI costs nothing.",
      "What Ask Magnet can do lists a fixed set of tools, each marked Reads only or Needs your confirmation. You can switch single tools off.",
      "Privacy and safety states that chats are private, encrypted and deleted 30 days after the last message.",
    ],
    mistakes: [
      "Expecting to read people's chats. Nobody, including a Magnet Admin, can.",
      "Switching Ask Magnet off and expecting people to keep their chats open. The assistant stops for everyone.",
      "Setting a very high daily cost and forgetting the monthly budget in AI settings, which still applies.",
    ],
    creates: ["The on or off state, the limits and the list of tools switched off"],
    reads: ["The fixed tool list", "The chat retention period"],
  },

  "background-jobs": {
    who: "Magnet Admins only. Use it when something seems late, such as messages not sending or leads not arriving.",
    tips: [
      "Queue health shows whether a worker is running, when one was last heard from, and warns when a backlog is growing.",
      "The queue table lists Waiting, Running, Failed and Gave up per queue.",
      "Scheduled jobs shows what each job does, when it last ran and when it runs next. Times are India time. Run now starts one at once.",
      "Failed jobs shows the reason and a short summary of what it was working on, with a Retry button.",
    ],
    mistakes: [
      "Ignoring No worker running. Scheduled work such as message sending and lead sweeps waits until a worker is back.",
      "Retrying a job again and again when the cause is a broken connection. Fix it in Integrations first.",
      "Running a job now many times. Each press queues another run.",
    ],
    creates: [
      "A new run of a scheduled job when you press Run now",
      "A job put back in the queue when you press Retry",
    ],
    reads: ["Queue counts", "Job run history and errors", "Worker heartbeat"],
  },

  "api-keys": {
    who: "Magnet Admins only. It is the Developer page, with tabs API keys, Webhooks in, Webhooks out and MCP and OpenAPI.",
    tips: [
      "A key is Read, or Read and write when you tick Allow changes (write). It can do only what its owner can.",
      "The new key is shown once. Copy it straight away.",
      "Rotate replaces the value, and the old value stops working at once. Revoke ends a key.",
      "The MCP and OpenAPI tab gives the MCP address, the OpenAPI file and the REST base address. Send the key as a Bearer token.",
      "Writes over MCP default to a dry run, so a tool shows a preview first.",
    ],
    mistakes: [
      "Closing the box before copying the key. It cannot be shown again, so rotate it.",
      "Giving a key write access when read is enough.",
      "Expecting a key to send messages, offers or approvals. Those need a person in the web app.",
      "Leaving old keys active after a tool is retired.",
    ],
    creates: ["An API key stored as a one way hash", "Rotated or revoked keys"],
    reads: [
      "Your keys with name, scopes, last used and revoked state. Key values are never shown again.",
    ],
  },

  "help-journeys": {
    who: "Anyone signed in. Open Help from the sidebar footer.",
    tips: [
      "Each guide card shows its steps, how long it takes, and how many steps are yours.",
      "Greyed steps are pages your role cannot open.",
      "Pressing a card opens its first step you can use.",
      "Ctrl K searches guides as well as pages.",
    ],
    mistakes: [
      "Skipping the tip on each step. It names the common slip for that page.",
      "Following a guide as the wrong role. A guide for admins will have greyed steps for you.",
    ],
    creates: ["Nothing"],
    reads: ["The list of guides and your roles"],
  },

  "help-shortcuts": {
    who: "Anyone signed in. Press the question mark key anywhere, or use the keyboard icon in the top bar.",
    tips: [
      "Ctrl K or Cmd K opens the command palette. The slash key opens it too.",
      "G then a letter goes to a page. The list shows each letter beside its page name, and you get about a second between the keys.",
      "On the pipeline, J and K move between cards, H and L move between stages, X selects a card, E moves the selected cards to the next stage and R rejects with a reason.",
      "On Search, J and K or the arrow keys move through results and Enter opens one.",
    ],
    mistakes: [
      "Pressing the keys while typing in a box. Shortcuts stay off then, on purpose.",
      "Expecting shortcuts to work while holding Ctrl or Alt. They are plain keys.",
      "Pressing E on the pipeline without checking what is selected. It moves every selected card.",
    ],
    creates: ["Nothing"],
    reads: ["The list of pages your role can open"],
    shortcuts: [
      { keys: "Ctrl K or Cmd K", what: "Open or close the command palette" },
      { keys: "/", what: "Open the command palette to search" },
      { keys: "?", what: "Show the keyboard shortcuts" },
      { keys: "g then a letter", what: "Go to the page shown next to that letter" },
      { keys: "Esc", what: "Close a window" },
    ],
  },
};
