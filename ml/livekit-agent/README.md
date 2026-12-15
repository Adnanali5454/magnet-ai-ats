# Magnet voice pre-screen: LiveKit agent worker

A small worker that joins the room Magnet makes for a voice pre-screen, asks the questions and posts the transcript back.
Everything about it is described in `docs/PRESCREEN.md`. This folder is only the worker.

Status: **not run against a LiveKit project from this repository.** The Magnet side (consent page, room, join token, transcript
endpoint, pipeline, scoring, tests with recorded fixtures) is built and tested. This worker follows the LiveKit Agents 1.x documentation;
pin the versions after a first trial.

## Run it

```
cd ml/livekit-agent
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
export LIVEKIT_URL=wss://<your project>.livekit.cloud
export LIVEKIT_API_KEY=...            # the same key you gave the LiveKit Agents connector in Magnet
export LIVEKIT_API_SECRET=...
export MAGNET_URL=https://<your magnet address>
export MAGNET_AGENT_SECRET=...        # from the connector action "New agent secret" (shown once)
export OPENAI_API_KEY=...             # speech to text, language model and voice of the agent (swap the plugins to change vendor)
python agent.py start
```

The worker registers under `MAGNET_AGENT_NAME` (default `magnet-prescreen`). The join token Magnet makes for the candidate asks for an
agent of that name, so LiveKit sends the worker into the room. Set the same name in the connector (Agent name).

## What leaves the room

The agent is told the candidate's first name, the job title and the questions, and nothing else. It posts the turns and the duration when the call
ends. Magnet checks the secret, requires the candidate's consent and recording consent to be on record, and stores the transcript with the
same retention and deletion rules as a phone interview.
