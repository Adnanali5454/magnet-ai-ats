/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Check, Languages, Plus, Send, X } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { CHANNEL_LABEL, LANGUAGES, MERGE_FIELDS, TEMPLATE_TONE, langName } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { ChannelIcon } from "./shared";

const blank = {
  key: "",
  name: "",
  channel: "whatsapp",
  language: "en",
  category: "utility",
  subject: "",
  body: "",
};

export function TemplatesPane() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "comms.manage");
  const [f, setF] = useState({ channel: "", status: "" });
  const [open, setOpen] = useState<any | null>(null);
  const q = useQuery({
    queryKey: ["comms", "templates", f],
    queryFn: () => app<{ templates: any[] }>(`/comms/templates${qs(f)}`),
  });
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select
          aria-label="Channel"
          className="w-36"
          value={f.channel}
          onChange={(e) => setF({ ...f, channel: e.target.value })}
        >
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="whatsapp">WhatsApp</option>
          <option value="sms">SMS</option>
        </Select>
        <Select
          aria-label="Approval state"
          className="w-40"
          value={f.status}
          onChange={(e) => setF({ ...f, status: e.target.value })}
        >
          <option value="">Any state</option>
          {["draft", "pending", "approved", "rejected", "paused"].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        {canManage && (
          <Button className="ml-auto" onClick={() => setOpen({ ...blank, isNew: true })}>
            <Plus /> New template
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <p role="alert" className="text-sm text-pole-text">
          {(q.error as Error).message}
        </p>
      ) : !q.data.templates.length ? (
        <EmptyState
          icon={Send}
          title="No templates yet"
          feature="comms-templates"
          description="Templates keep messages consistent. Sequences and bulk sends can only use approved ones."
          bullets={[
            "Merge fields like {{candidate.first_name}}",
            "English, Hindi, Hinglish and more",
            "WhatsApp and SMS templates carry the provider's template id",
          ]}
        />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.templates.map((t: any) => (
            <li key={t.id}>
              <button
                onClick={() => setOpen(t)}
                className="surface-card flex h-full w-full flex-col gap-2 p-4 text-left hover:bg-muted/50"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 font-semibold">
                    <ChannelIcon
                      channel={t.channel}
                      className="size-4 shrink-0 text-primary-text"
                    />
                    <span className="truncate">{t.name}</span>
                  </span>
                  <Badge variant={TEMPLATE_TONE[t.status] ?? "muted"}>{t.status}</Badge>
                </span>
                <span className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                  {t.body}
                </span>
                <span className="mt-auto flex flex-wrap gap-2 text-xs text-muted-foreground">
                  <span>{langName(t.language)}</span>
                  <span>·</span>
                  <span>{t.category}</span>
                  <span>·</span>
                  <span>v{t.version}</span>
                  {t.ai_drafted && <Badge variant="warning">AI written</Badge>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <Editor tpl={open} canManage={canManage} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Editor({
  tpl,
  canManage,
  onClose,
}: {
  tpl: any;
  canManage: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [v, setV] = useState({ ...tpl, subject: tpl.subject ?? "" });
  const [providerId, setProviderId] = useState(tpl.provider_template_id ?? "");
  const [reason, setReason] = useState("");
  const [rw, setRw] = useState({
    tone: "friendly",
    length: "same",
    language: tpl.language ?? "en",
  });
  const [suggestion, setSuggestion] = useState<any | null>(null);
  const [translated, setTranslated] = useState<{ text: string; language: string } | null>(null);
  const [target, setTarget] = useState("hi");
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["comms", "templates"] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      tpl.isNew
        ? app("/comms/templates", {
            method: "POST",
            body: {
              key: v.key,
              name: v.name,
              channel: v.channel,
              language: v.language,
              category: v.category,
              subject: v.channel === "email" ? v.subject : undefined,
              body: v.body,
            },
          })
        : app(`/comms/templates/${tpl.id}`, {
            method: "PATCH",
            body: {
              name: v.name,
              language: v.language,
              category: v.category,
              subject: v.channel === "email" ? v.subject : null,
              body: v.body,
            },
          }),
    onSuccess: () => {
      toast("Template saved");
      done();
    },
    onError: toastError,
  });
  const act = useMutation({
    mutationFn: (p: { path: string; body?: any }) =>
      app(`/comms/templates/${tpl.id}/${p.path}`, { method: "POST", body: p.body ?? {} }),
    onSuccess: () => {
      toast("Done");
      done();
    },
    onError: toastError,
  });
  const rewrite = useMutation({
    mutationFn: () =>
      app<any>("/comms/templates/rewrite", {
        method: "POST",
        body: {
          text: v.body,
          subject: v.channel === "email" ? v.subject : undefined,
          channel: v.channel,
          ...rw,
        },
      }),
    onSuccess: setSuggestion,
    onError: toastError,
  });
  const translate = useMutation({
    mutationFn: () =>
      app<any>("/comms/translate", { method: "POST", body: { text: v.body, target } }),
    onSuccess: setTranslated,
    onError: toastError,
  });
  const saveAsLanguage = useMutation({
    mutationFn: () =>
      app("/comms/templates", {
        method: "POST",
        body: {
          key: v.key,
          name: `${v.name} (${langName(translated!.language)})`,
          channel: v.channel,
          language: translated!.language,
          category: v.category,
          subject: v.channel === "email" ? v.subject : undefined,
          body: translated!.text,
          ai_drafted: true,
        },
      }),
    onSuccess: () => {
      toast(`Saved as a ${langName(translated!.language)} draft. A person must approve it.`);
      done();
    },
    onError: toastError,
  });
  const editable =
    canManage && (tpl.isNew || ["draft", "approved", "rejected", "paused"].includes(tpl.status));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogTitle>{tpl.isNew ? "New template" : tpl.name}</DialogTitle>
        <DialogDescription>
          {tpl.isNew
            ? "Write the message once, then submit it for approval."
            : `Version ${tpl.version}. Changing the text of an approved template sends it back to draft.`}
        </DialogDescription>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {tpl.isNew && (
            <Field
              label="Key"
              hint="Letters, digits, dash. Same key, other language = a translation."
            >
              <input
                className={fieldCls}
                value={v.key}
                onChange={(e) => setV({ ...v, key: e.target.value })}
              />
            </Field>
          )}
          <Field label="Name">
            <input
              className={fieldCls}
              value={v.name}
              disabled={!editable}
              onChange={(e) => setV({ ...v, name: e.target.value })}
            />
          </Field>
          <Field label="Channel">
            <Select
              value={v.channel}
              disabled={!tpl.isNew}
              onChange={(e) => setV({ ...v, channel: e.target.value })}
            >
              {["email", "whatsapp", "sms"].map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABEL[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Language">
            <Select
              value={v.language}
              disabled={!editable}
              onChange={(e) => setV({ ...v, language: e.target.value })}
            >
              {LANGUAGES.map(([c, n]) => (
                <option key={c} value={c}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Kind"
            hint="Utility is about their application. Marketing needs their consent."
          >
            <Select
              value={v.category}
              disabled={!editable}
              onChange={(e) => setV({ ...v, category: e.target.value })}
            >
              <option value="utility">Utility</option>
              <option value="marketing">Marketing</option>
              <option value="authentication">Authentication</option>
            </Select>
          </Field>
        </div>
        {v.channel === "email" && (
          <Field label="Subject" className="mt-3">
            <input
              className={fieldCls}
              value={v.subject}
              disabled={!editable}
              onChange={(e) => setV({ ...v, subject: e.target.value })}
            />
          </Field>
        )}
        <Field label="Message" className="mt-3">
          <textarea
            className={`${fieldCls} h-32 py-2`}
            value={v.body}
            disabled={!editable}
            onChange={(e) => setV({ ...v, body: e.target.value })}
          />
        </Field>
        {editable && (
          <div className="mt-2 flex flex-wrap gap-1" aria-label="Merge fields">
            {MERGE_FIELDS.map((m) => (
              <button
                key={m}
                type="button"
                className="rounded-md border px-2 py-0.5 text-xs hover:bg-accent"
                onClick={() => setV({ ...v, body: `${v.body}{{${m}}}` })}
              >
                {`{{${m}}}`}
              </button>
            ))}
          </div>
        )}
        {!tpl.isNew && (
          <>
            {tpl.status === "rejected" && tpl.rejection_reason && (
              <p className="mt-3 text-sm text-pole-text">Rejected: {tpl.rejection_reason}</p>
            )}
            {canManage && v.body.trim() && (
              <div className="mt-4 rounded-lg border p-3">
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
                  <Bot className="size-4" aria-hidden="true" /> AI rewrite and translate
                </p>
                <div className="flex flex-wrap items-end gap-2">
                  <Select
                    aria-label="Tone"
                    className="h-9 w-32 text-xs"
                    value={rw.tone}
                    onChange={(e) => setRw({ ...rw, tone: e.target.value })}
                  >
                    {["friendly", "formal", "warm", "direct"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Length"
                    className="h-9 w-28 text-xs"
                    value={rw.length}
                    onChange={(e) => setRw({ ...rw, length: e.target.value })}
                  >
                    {["shorter", "same", "longer"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Rewrite language"
                    className="h-9 w-32 text-xs"
                    value={rw.language}
                    onChange={(e) => setRw({ ...rw, language: e.target.value })}
                  >
                    {LANGUAGES.map(([c, n]) => (
                      <option key={c} value={c}>
                        {n}
                      </option>
                    ))}
                  </Select>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={rewrite.isPending}
                    onClick={() => rewrite.mutate()}
                  >
                    Rewrite
                  </Button>
                  <Select
                    aria-label="Translate to"
                    className="ml-auto h-9 w-32 text-xs"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    {LANGUAGES.map(([c, n]) => (
                      <option key={c} value={c}>
                        {n}
                      </option>
                    ))}
                  </Select>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={translate.isPending}
                    onClick={() => translate.mutate()}
                  >
                    <Languages /> Translate
                  </Button>
                </div>
                {suggestion && (
                  <div className="mt-3 rounded-md bg-muted/50 p-3 text-sm">
                    <p className="mb-1 text-xs text-muted-foreground">
                      Suggestion from{" "}
                      {suggestion.ai.mock ? "mock AI (no key set)" : suggestion.ai.model}. Nothing
                      is saved until you use it.
                    </p>
                    <p className="whitespace-pre-wrap">{suggestion.suggestion.body}</p>
                    <div className="mt-2 flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          setV({
                            ...v,
                            body: suggestion.suggestion.body,
                            subject: suggestion.suggestion.subject ?? v.subject,
                          });
                          setSuggestion(null);
                        }}
                      >
                        <Check /> Use this text
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setSuggestion(null)}>
                        <X /> Drop it
                      </Button>
                    </div>
                  </div>
                )}
                {translated && (
                  <div className="mt-3 rounded-md bg-muted/50 p-3 text-sm">
                    <p className="whitespace-pre-wrap">{translated.text}</p>
                    <Button
                      size="sm"
                      className="mt-2"
                      disabled={saveAsLanguage.isPending}
                      onClick={() => saveAsLanguage.mutate()}
                    >
                      Save as a {langName(translated.language)} draft
                    </Button>
                  </div>
                )}
              </div>
            )}
            {canManage && (
              <div className="mt-4 rounded-lg border p-3">
                <p className="mb-2 text-sm font-semibold">Approval: {tpl.status}</p>
                {(v.channel === "whatsapp" || v.channel === "sms") && (
                  <Field
                    label={
                      v.channel === "sms" ? "DLT template id" : "Template id from the provider"
                    }
                    className="mb-2"
                  >
                    <input
                      className={fieldCls}
                      value={providerId}
                      onChange={(e) => setProviderId(e.target.value)}
                    />
                  </Field>
                )}
                <div className="flex flex-wrap gap-2">
                  {["draft", "rejected", "paused"].includes(tpl.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        act.mutate({
                          path: "submit",
                          body: { provider_template_id: providerId || undefined },
                        })
                      }
                    >
                      Submit for approval
                    </Button>
                  )}
                  {tpl.status === "pending" && (
                    <>
                      <Button size="sm" onClick={() => act.mutate({ path: "approve" })}>
                        <Check /> Approve
                      </Button>
                      <input
                        aria-label="Reason to reject"
                        className={`${fieldCls} h-8 w-48 text-xs`}
                        placeholder="Reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={reason.trim().length < 2}
                        onClick={() => act.mutate({ path: "reject", body: { reason } })}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                  {tpl.status === "approved" && (
                    <span className="text-xs text-success-text">
                      Approved. Sequences and bulk sends can use it.
                    </span>
                  )}
                </div>
              </div>
            )}
          </>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {editable && (
            <Button
              disabled={
                save.isPending || !v.name.trim() || !v.body.trim() || (tpl.isNew && !v.key.trim())
              }
              onClick={() => save.mutate()}
            >
              Save
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
