/** Skill taxonomy: canonical names and the spellings people actually write. Browser safe. Extend by adding a row; the first name is canonical. */
const ROWS: string[][] = [
  ["JavaScript", "js", "java script", "ecmascript", "es6"],
  ["TypeScript", "ts", "type script"],
  ["React", "reactjs", "react.js", "react js"],
  ["Next.js", "nextjs", "next js"],
  ["Node.js", "node", "nodejs", "node js", "express", "expressjs"],
  ["Angular", "angularjs", "angular.js"],
  ["Vue.js", "vue", "vuejs"],
  ["HTML", "html5"],
  ["CSS", "css3", "scss", "sass"],
  ["Tailwind CSS", "tailwind"],
  ["Python", "python3", "py"],
  ["Django", "django rest framework", "drf"],
  ["Flask", "fastapi"],
  ["Java", "core java", "j2ee", "java8", "java 8"],
  ["Spring Boot", "spring", "springboot", "spring framework"],
  ["C#", "c sharp", "csharp"],
  [".NET", "dotnet", "asp.net", ".net core"],
  ["C++", "cpp", "c plus plus"],
  ["Go", "golang"],
  ["PHP", "laravel"],
  ["Ruby", "ruby on rails", "rails"],
  ["Kotlin"],
  ["Swift", "ios development"],
  ["Android", "android development"],
  ["Flutter", "dart"],
  ["React Native"],
  ["SQL", "t-sql", "tsql", "pl/sql", "plsql"],
  ["PostgreSQL", "postgres", "postgresql", "psql"],
  ["MySQL", "my sql", "mariadb"],
  ["MongoDB", "mongo", "mongo db"],
  ["Redis"],
  ["Elasticsearch", "elastic search", "opensearch"],
  ["AWS", "amazon web services", "ec2", "s3"],
  ["Azure", "microsoft azure"],
  ["GCP", "google cloud", "google cloud platform"],
  ["Docker", "containers", "containerization"],
  ["Kubernetes", "k8s"],
  ["Terraform"],
  ["CI/CD", "ci cd", "jenkins", "github actions", "gitlab ci"],
  ["Git", "github", "gitlab", "version control"],
  ["Linux", "unix", "bash", "shell scripting"],
  ["REST APIs", "rest", "restful", "rest api", "restful apis", "web services"],
  ["GraphQL"],
  ["Microservices", "micro services"],
  ["System Design", "system architecture", "software architecture"],
  ["Data Structures", "algorithms", "dsa", "data structures and algorithms"],
  ["Machine Learning", "ml", "scikit-learn", "sklearn"],
  ["Deep Learning", "pytorch", "tensorflow", "keras"],
  ["Data Analysis", "data analytics", "analytics"],
  ["Pandas", "numpy"],
  ["Power BI", "powerbi", "power-bi"],
  ["Tableau"],
  ["Excel", "ms excel", "microsoft excel", "advanced excel", "vlookup"],
  ["Google Sheets"],
  ["Testing", "qa", "quality assurance", "manual testing", "test automation"],
  ["Selenium"],
  ["Cypress", "playwright"],
  ["Agile", "scrum", "kanban"],
  ["Jira", "confluence"],
  ["Figma"],
  ["UI Design", "ui/ux", "ux design", "ui ux", "user interface design", "user experience"],
  ["Adobe Photoshop", "photoshop"],
  ["Adobe Illustrator", "illustrator"],
  ["Adobe Premiere Pro", "premiere pro", "premiere"],
  ["After Effects"],
  ["Video Editing", "video production"],
  ["Graphic Design", "visual design", "branding"],
  ["Motion Graphics"],
  ["Content Writing", "copywriting", "content creation", "blogging"],
  ["SEO", "search engine optimization", "search engine optimisation"],
  ["Social Media Marketing", "smm", "social media", "social media management"],
  ["Digital Marketing", "performance marketing", "online marketing"],
  ["Google Ads", "adwords", "ppc", "sem"],
  ["Meta Ads", "facebook ads", "instagram ads"],
  ["Email Marketing", "mailchimp", "crm marketing"],
  ["Marketing Strategy", "marketing", "brand strategy"],
  ["Sales", "b2b sales", "b2c sales", "inside sales", "field sales", "business development"],
  ["Lead Generation", "lead gen", "prospecting", "cold calling"],
  ["Negotiation", "deal closing", "closing"],
  ["CRM", "salesforce", "hubspot", "zoho crm"],
  [
    "Account Management",
    "key account management",
    "client relationship management",
    "client servicing",
  ],
  ["Customer Support", "customer service", "customer success", "client support"],
  ["Operations", "operations management", "process improvement"],
  ["Event Management", "event planning", "event operations", "events", "event production"],
  ["Vendor Management", "vendor negotiation", "procurement", "sourcing"],
  ["Project Management", "program management", "pmp", "project coordination"],
  ["Product Management", "product ownership", "product roadmap"],
  ["Recruiting", "recruitment", "talent acquisition", "sourcing candidates", "hr recruitment"],
  ["HR Operations", "human resources", "payroll", "hr generalist", "employee relations"],
  ["Finance", "financial analysis", "financial reporting", "fp&a", "budgeting"],
  [
    "Accounting",
    "bookkeeping",
    "tally",
    "tally erp",
    "gst",
    "accounts payable",
    "accounts receivable",
  ],
  ["Communication", "communication skills", "verbal communication", "written communication"],
  ["Leadership", "team leadership", "team management", "people management"],
  ["Public Speaking", "presentation skills", "presentations"],
  ["Stakeholder Management"],
  ["Data Entry", "typing"],
  ["MS Office", "microsoft office", "ms word", "powerpoint", "ms powerpoint"],
  ["Photography", "photo editing"],
  ["Teaching", "training", "facilitation", "instructional design"],
  ["Cybersecurity", "information security", "infosec", "network security"],
  ["Networking", "ccna", "network administration"],
  ["DevOps", "site reliability", "sre"],
  ["Prompt Engineering", "llm", "generative ai", "genai", "openai"],
];

const INDEX = new Map<string, string>();
for (const row of ROWS) {
  for (const name of row) INDEX.set(name.toLowerCase(), row[0]);
}

export const SKILL_NAMES: string[] = ROWS.map((r) => r[0]);

export function canonicalSkill(raw: string): string | null {
  const k = raw.trim().toLowerCase().replace(/[()]/g, "").replace(/\s+/g, " ");
  return INDEX.get(k) ?? null;
}

/** Normalise a list: canonical names for known skills, trimmed originals for the rest, no duplicates, at most `max`. */
export function normaliseSkills(list: string[], max = 60): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const t = raw.trim().replace(/^[-*•▪·]\s*/, "");
    if (!t || t.length > 40) continue;
    const name = canonicalSkill(t) ?? (t.length > 1 ? t : "");
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

const WORD_ALIASES = [...INDEX.entries()]
  .filter(([k]) => k.length >= 3 || k === "go" || k === "ml")
  .sort((a, b) => b[0].length - a[0].length);

/** Known skills mentioned anywhere in free text (word boundaries). Short aliases such as "js", "ts", "go", "py", "ml" are skipped to avoid noise. */
export function findSkillsInText(text: string): string[] {
  const lower = ` ${text.toLowerCase().replace(/[\n\r]+/g, " ")} `;
  const found = new Set<string>();
  for (const [alias, canon] of WORD_ALIASES) {
    if (alias.length < 3) continue;
    const esc = alias.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    if (new RegExp(`(?<![a-z0-9+#.])${esc}(?![a-z0-9+#])`, "i").test(lower)) found.add(canon);
  }
  return [...found];
}
