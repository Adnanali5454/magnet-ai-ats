/** Invented candidates in six clusters for search tests. No real people: names are made up, addresses use example.test. */
export interface Fixture {
  fullName: string;
  email: string;
  headline: string;
  currentTitle: string;
  currentCompany: string;
  city: string;
  skills: string[];
  totalExperienceMonths: number;
  noticePeriodDays: number;
  cluster: string;
}

export const CLUSTERS: Record<
  string,
  { titles: string[]; skills: string[]; headline: string; companies: string[] }
> = {
  frontend: {
    titles: ["Frontend Engineer", "UI Developer", "React Developer"],
    skills: ["react", "typescript", "css", "javascript", "figma", "html"],
    headline: "Builds fast, accessible web interfaces",
    companies: ["Brightleaf Labs", "Pixel Orchard", "Northwind Apps"],
  },
  backend: {
    titles: ["Backend Engineer", "Node Developer", "Platform Engineer"],
    skills: ["node", "postgres", "docker", "aws", "typescript", "sql"],
    headline: "Designs reliable services and data models",
    companies: ["Cobalt Works", "Riverbank Systems", "Tallpine Tech"],
  },
  design: {
    titles: ["Product Designer", "UX Designer", "Visual Designer"],
    skills: ["figma", "design", "research", "prototyping", "branding"],
    headline: "Turns messy problems into clear interfaces",
    companies: ["Lantern Studio", "Fable Collective", "Marigold Design"],
  },
  sales: {
    titles: ["Sales Executive", "Account Manager", "Business Development Lead"],
    skills: ["sales", "negotiation", "crm", "communication", "excel"],
    headline: "Closes deals and keeps customers happy",
    companies: ["Harbor Trade", "Saffron Retail", "Granite Partners"],
  },
  operations: {
    titles: ["Event Operations Lead", "Operations Manager", "Production Coordinator"],
    skills: ["event management", "operations", "vendor", "budgeting", "logistics"],
    headline: "Runs live events on time and on budget",
    companies: ["Stagecraft Events", "Bluebird Live", "Ember Productions"],
  },
  marketing: {
    titles: ["Performance Marketer", "SEO Specialist", "Growth Marketer"],
    skills: ["seo", "marketing", "analytics", "google ads", "content"],
    headline: "Grows audiences with measurable campaigns",
    companies: ["Kite Media", "Willow Growth", "Orbit Digital"],
  },
};
const FIRST = [
  "Aarav",
  "Diya",
  "Kabir",
  "Meera",
  "Rohan",
  "Isha",
  "Neel",
  "Tara",
  "Vivaan",
  "Anaya",
  "Dev",
  "Sana",
];
const LAST = [
  "Rao",
  "Nair",
  "Menon",
  "Bose",
  "Kulkarni",
  "Ghosh",
  "Pillai",
  "Sethi",
  "Desai",
  "Iyer",
  "Joshi",
  "Verma",
];
const CITIES = ["Pune", "Mumbai", "Bengaluru", "Delhi"];

export function makeFixtures(perCluster: number, seed = 1): Fixture[] {
  const out: Fixture[] = [];
  let n = seed * 1000;
  for (const [cluster, def] of Object.entries(CLUSTERS)) {
    for (let i = 0; i < perCluster; i++) {
      n++;
      const skills = def.skills.filter((_, k) => (k + i) % 4 !== 3).slice(0, 5);
      out.push({
        fullName: `${FIRST[n % FIRST.length]} ${LAST[(n * 7) % LAST.length]}`,
        email: `fixture${n}@example.test`,
        headline: def.headline,
        currentTitle: def.titles[i % def.titles.length],
        currentCompany: def.companies[i % def.companies.length],
        city: CITIES[i % CITIES.length],
        skills,
        totalExperienceMonths: 12 * (1 + ((i * 3) % 9)),
        noticePeriodDays: [0, 15, 30, 60, 90][i % 5],
        cluster,
      });
    }
  }
  return out;
}
