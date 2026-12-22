# Set up Magnet, step by step

Magnet is a hiring system where AI scores and people decide. It is free and open source. This guide is for people who have not done this before.

## 1. Install three free tools

| Tool | Why you need it | Check it works |
|---|---|---|
| [Git](https://git-scm.com/downloads) | Downloads the code | `git --version` |
| [Node.js](https://nodejs.org) 22 or newer | Runs the app | `node -v` |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | Runs the database | `docker ps` |

Open Docker Desktop once and leave it running. Then open a terminal: **Terminal** on Mac or Linux, **Git Bash** on Windows (it comes with Git).

## 2. Download Magnet

```bash
git clone https://github.com/Adnanali5454/magnet-ai-ats.git
cd magnet-ai-ats
```

## 3. Start it

```bash
npm ci
docker compose up -d
npm run setup
npm run seed:demo
npm run dev
```

`npm run setup` writes the settings file for you, with fresh secrets. `seed:demo` adds invented people so the screens are not empty.

## 4. Open it

Go to http://localhost:4100. Use the box marked **Development sign-in**: pick an email and a role. There is no password on your own computer.

## 5. Your first five minutes

1. Open **Jobs** and look at a role.
2. Open **Pipeline** and move a candidate to the next stage.
3. Open a candidate and press **Run match score**.
4. Read the reasons under the score.
5. Open **Setup** to see what you can change.

The scores come from a practice AI until you add your own key. Put `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` in `.env` and restart for real ones.

## When you are ready for real people

The development sign-in is switched off in production, so you need a real one, such as Microsoft Entra. Follow [DEPLOYMENT.md](DEPLOYMENT.md). Check the hiring and privacy law where you are.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Cannot connect to the Docker daemon` | Open Docker Desktop, wait until it is running, then try again. |
| `port is already allocated` (5433) | Another database is using that port. Stop it, or change the port in `docker-compose.yml` and in `.env`. |

## Good to know

- Real AI scores need your own AI key.
- Messages, e-signature and background checks need your own accounts.
- Nobody is rejected or hired without a person clicking.

The steps up to opening the app were run on a clean copy on 22 December 2026, with a separate test database.

## Stuck?

- Open an [issue](https://github.com/Adnanali5454/magnet-ai-ats/issues) and say which step you were on.
- Want it set up for you? Visit [landingease.com](https://landingease.com).
