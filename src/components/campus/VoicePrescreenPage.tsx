/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { PublicShell } from "./shared";

/** The candidate's page for the voice pre-screen: consent and the recording notice first, then the call. */
export function VoicePrescreenPage({ token }: { token: string }) {
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [rec, setRec] = useState(false);
  const [room, setRoom] = useState<any>(null);
  const [out, setOut] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/prescreen/voice/${token}`)
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error ?? "This link is not valid.");
        setInfo(b);
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  async function answer(a: boolean, r: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/prescreen/voice/${token}/consent`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agree: a, recording_ok: r }),
      });
      const b = await res.json();
      if (!res.ok) throw new Error(b.error ?? "Please try again.");
      if (b.declined) setOut(b.message);
      else setRoom(b);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    }
  }
  async function join() {
    setError(null);
    try {
      // The call window uses the LiveKit browser client. It is loaded only here, so the rest of Magnet never depends on it.
      const pkg = "livekit-client";
      const lk: any = await import(/* @vite-ignore */ pkg);
      const r = new lk.Room();
      r.on(lk.RoomEvent.TrackSubscribed, (t: any) => {
        if (t.kind === "audio") document.body.appendChild(t.attach());
      });
      await r.connect(room.livekit_url, room.token);
      await r.localParticipant.setMicrophoneEnabled(true);
      setOut(
        "You are in the call. Answer the questions out loud. You can close this page when the assistant says goodbye.",
      );
    } catch {
      setError(
        "The call window could not start. Please tell the team and they will ask the questions another way.",
      );
    }
  }
  return (
    <PublicShell>
      <h1 className="mt-3 font-display text-2xl font-semibold">
        A short call about {info?.job_title || "the role"}
      </h1>
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-pole/10 p-3 text-sm text-pole-text">
          {error}
        </p>
      )}
      {out && (
        <p role="status" className="mt-4 rounded-lg bg-accent/50 p-3 text-sm">
          {out}
        </p>
      )}
      {info && !room && !out && (
        <section className="surface-card mt-4 space-y-3 p-4">
          <p className="text-sm">
            Hi {info.first_name}. A voice assistant will ask you {info.questions} short questions.
            Our team reads the answers. Software helps to score them, but people decide.
          </p>
          <p className="rounded-lg bg-warning/20 p-3 text-sm" data-testid="recording-notice">
            {info.recording_notice}
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
            />
            <span>I agree to take part in this call.</span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={rec}
              onChange={(e) => setRec(e.target.checked)}
            />
            <span>I agree that the call is recorded and turned into text.</span>
          </label>
          <div className="flex gap-2">
            <Button disabled={!agree || !rec} onClick={() => answer(true, true)}>
              Start the call
            </Button>
            <Button variant="outline" onClick={() => answer(false, false)}>
              No thanks
            </Button>
          </div>
        </section>
      )}
      {room && !out && (
        <section className="surface-card mt-4 space-y-3 p-4">
          <p className="text-sm">
            Your call room is ready. Allow the microphone when your browser asks.
          </p>
          <Button onClick={join}>Join the call</Button>
        </section>
      )}
    </PublicShell>
  );
}
