import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AskChat, HistoryList } from "@/components/ask/AskChat";
import { PageHeader } from "@/components/shell/PageHeader";

export const Route = createFileRoute("/_app/ask")({ component: AskPage });

function AskPage() {
  const [id, setId] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="Ask Magnet"
        description="Ask about your jobs, candidates and numbers in plain words. Changes only happen after you confirm."
      />
      <div className="grid gap-4 lg:grid-cols-[17rem_1fr]">
        <aside className="surface-card order-2 max-h-[70vh] p-3 lg:order-1" aria-label="Your chats">
          <HistoryList activeId={id} onPick={setId} onNew={() => setId(null)} className="h-full" />
        </aside>
        <section
          className="surface-card order-1 flex h-[70vh] flex-col overflow-hidden lg:order-2"
          aria-label="Chat"
        >
          <AskChat conversationId={id} onConversation={setId} />
        </section>
      </div>
    </>
  );
}
