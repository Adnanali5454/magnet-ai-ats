/**
 * Builds the intake eval set: tests/ai-evals/fixtures/intake/ (66 invented resumes in PDF, DOCX, RTF, ODT, HTML, EML and TXT, ten layouts including
 * hostile ones, English and Hindi, plus 12 hand-written messy cases) with expected.json. Scans, photos and the legacy DOC live in fixtures/scans
 * (pictures rendered with Chrome, real Tesseract output recorded from the magnet-ml container). Run: npx tsx scripts/gen-eval-fixtures.ts
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8 } from "fflate";
import { FORMATS, LAYOUTS, expectedOf, makePersona, render } from "../tests/helpers/resume-gen";

const OUT = join(import.meta.dirname, "../tests/ai-evals/fixtures/intake");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const expected: Record<string, unknown> = {};

for (let i = 0; i < 54; i++) {
  const p = makePersona(300, i);
  const layout = LAYOUTS[i % LAYOUTS.length];
  const fmt = FORMATS[(i * 3 + Math.floor(i / 7)) % FORMATS.length];
  const f = render(p, layout, fmt, i);
  writeFileSync(join(OUT, f.filename), f.bytes);
  expected[f.filename] = { layout, ...expectedOf(p) };
}

const hand: {
  file: string;
  text: string;
  exp: {
    fullName: string;
    email: string;
    phone: string;
    experience: { company: string; title: string; start: string; end: string | null }[];
  };
}[] = [
  {
    file: "h01.txt",
    text: "Dr. Meena Pillai\nmeena.pillai.h01@example.com | 90001 23401 | Pune\n\nExperience\nSenior Analyst, Quartzline Technologies, Jan 2019 - Mar 2022\nAnalyst, Cobaltway Systems, Jun 2016 - Dec 2018\n",
    exp: {
      fullName: "Dr. Meena Pillai",
      email: "meena.pillai.h01@example.com",
      phone: "+919000123401",
      experience: [
        {
          company: "Quartzline Technologies",
          title: "Senior Analyst",
          start: "2019-01",
          end: "2022-03",
        },
        { company: "Cobaltway Systems", title: "Analyst", start: "2016-06", end: "2018-12" },
      ],
    },
  },
  {
    file: "h02.txt",
    text: "अनिल कुमार\nanil.kumar.h02@example.com\nमोबाइल: 9000123402\n\nअनुभव\nसेल्स मैनेजर, Orchid Digital Solutions (2018 - 2023)\n\nशिक्षा\nB.Com, Sample University (2017)\n",
    exp: {
      fullName: "अनिल कुमार",
      email: "anil.kumar.h02@example.com",
      phone: "+919000123402",
      experience: [
        {
          company: "Orchid Digital Solutions",
          title: "सेल्स मैनेजर",
          start: "2018-01",
          end: "2023-12",
        },
      ],
    },
  },
  {
    file: "h03.txt",
    text: "CURRICULUM VITAE\n\nRAHUL KUMAR SHARMA\nrahul.sharma.h03@example.test\n+91 9000 123 403\n\nWORK EXPERIENCE\nSales Manager | Lantern Media Pvt Ltd | Feb 2020 - Present\n",
    exp: {
      fullName: "Rahul Kumar Sharma",
      email: "rahul.sharma.h03@example.test",
      phone: "+919000123403",
      experience: [
        { company: "Lantern Media Pvt Ltd", title: "Sales Manager", start: "2020-02", end: null },
      ],
    },
  },
  {
    file: "h04.txt",
    text: "Anjali Rao-Menon\nProduct Designer\nanjali.rm.h04@example.com\n+91-90001-23404\nBengaluru\n\nExperience\nProduct Designer, Sundial Studios, 03/2021 - 08/2024\n",
    exp: {
      fullName: "Anjali Rao-Menon",
      email: "anjali.rm.h04@example.com",
      phone: "+919000123404",
      experience: [
        { company: "Sundial Studios", title: "Product Designer", start: "2021-03", end: "2024-08" },
      ],
    },
  },
  {
    file: "h05.txt",
    text: "Karan Mehta\n\nEmail | karan.mehta.h05@example.com | Phone | 09000123405\n\nExperience\nOperations Associate at Harborlight Services from Apr 2018 to Sep 2021\n",
    exp: {
      fullName: "Karan Mehta",
      email: "karan.mehta.h05@example.com",
      phone: "+919000123405",
      experience: [
        {
          company: "Harborlight Services",
          title: "Operations Associate",
          start: "2018-04",
          end: "2021-09",
        },
      ],
    },
  },
  {
    file: "h06.txt",
    text: "Sunita Verma\nHR Recruiter with 6 years of experience\n\nExperience\nHR Recruiter - Mosaic Trail Pvt Ltd (2017 - 2023)\n\nSkills\nRecruiting, Excel\n\nContact: sunita.verma.h06@example.com, Mob: 90001 23406\n",
    exp: {
      fullName: "Sunita Verma",
      email: "sunita.verma.h06@example.com",
      phone: "+919000123406",
      experience: [
        {
          company: "Mosaic Trail Pvt Ltd",
          title: "HR Recruiter",
          start: "2017-01",
          end: "2023-12",
        },
      ],
    },
  },
  {
    file: "h07.txt",
    text: "Resume of Vikrant Joshi\nvikrant.joshi.h07@example.com\n9000123407\n\nExperience\nBackend Developer, Zenith Brook Technologies, Aug 2019 - Jul 2023\n",
    exp: {
      fullName: "Vikrant Joshi",
      email: "vikrant.joshi.h07@example.com",
      phone: "+919000123407",
      experience: [
        {
          company: "Zenith Brook Technologies",
          title: "Backend Developer",
          start: "2019-08",
          end: "2023-07",
        },
      ],
    },
  },
  {
    file: "h08.txt",
    text: "Neha Kapoor\nneha.kapoor [at] example.com\n+91 90001 23408\n\nExperience\nContent Writer, Alder Grove Agency, Jan 2022 - Jun 2024\n",
    exp: {
      fullName: "Neha Kapoor",
      email: "neha.kapoor@example.com",
      phone: "+919000123408",
      experience: [
        {
          company: "Alder Grove Agency",
          title: "Content Writer",
          start: "2022-01",
          end: "2024-06",
        },
      ],
    },
  },
  {
    file: "h09.txt",
    text: "Imran Qureshi\nimran.q.h09@example.com | +91 90001 23409 | Hyderabad\n\nEMPLOYMENT HISTORY\n2021 - Present: Account Manager at Ironleaf Infotech\n2018 - 2021: Customer Support Lead at Copperfield Retail Ltd\n",
    exp: {
      fullName: "Imran Qureshi",
      email: "imran.q.h09@example.com",
      phone: "+919000123409",
      experience: [
        { company: "Ironleaf Infotech", title: "Account Manager", start: "2021-01", end: null },
        {
          company: "Copperfield Retail Ltd",
          title: "Customer Support Lead",
          start: "2018-01",
          end: "2021-12",
        },
      ],
    },
  },
  {
    file: "h10.txt",
    text: "Pooja S. Nair\npooja.nair.h10@example.com\nPh: +91 90001 23410\n\nProfessional Experience\nProject Coordinator, Pinecrest Software, Sept 2020 - Nov 2023\n",
    exp: {
      fullName: "Pooja S. Nair",
      email: "pooja.nair.h10@example.com",
      phone: "+919000123410",
      experience: [
        {
          company: "Pinecrest Software",
          title: "Project Coordinator",
          start: "2020-09",
          end: "2023-11",
        },
      ],
    },
  },
  {
    file: "h11.txt",
    text: "Tushar Bose\nFresher, B.Tech 2026\ntushar.bose.h11@example.test\n+91 90001 23411\n\nEducation\nB.Tech in Computer Science, Example Institute of Technology (2026)\n",
    exp: {
      fullName: "Tushar Bose",
      email: "tushar.bose.h11@example.test",
      phone: "+919000123411",
      experience: [],
    },
  },
  {
    file: "h12.txt",
    text: "Lakshmi Iyer\nlakshmi.iyer.h12@example.com\n90001 23412\nChennai\n\nExperience\nFinance Analyst @ Marigold Consulting LLP - Jul'19 to Oct'22\nJunior Analyst @ Vertex Meadow Events - Jan'17 to Jun'19\n",
    exp: {
      fullName: "Lakshmi Iyer",
      email: "lakshmi.iyer.h12@example.com",
      phone: "+919000123412",
      experience: [
        {
          company: "Marigold Consulting LLP",
          title: "Finance Analyst",
          start: "2019-07",
          end: "2022-10",
        },
        {
          company: "Vertex Meadow Events",
          title: "Junior Analyst",
          start: "2017-01",
          end: "2019-06",
        },
      ],
    },
  },
];
for (const h of hand) {
  writeFileSync(join(OUT, h.file), strToU8(h.text));
  expected[h.file] = { layout: "hand", ...h.exp };
}
writeFileSync(join(OUT, "expected.json"), JSON.stringify(expected, null, 1));
console.log(`wrote ${Object.keys(expected).length} resumes`);
