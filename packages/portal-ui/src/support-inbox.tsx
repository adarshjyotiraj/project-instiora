import type { AcademicPage, AuthUser, SupportActor, SupportInboxEvent, SupportInboxItem, SupportMessageDetail, SupportMessageSummary } from "@instiora/shared";
import { ChevronRight, Inbox, Mail, MailOpen, MessageCircle, PenLine } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { errorMessage } from "./auth-api";
import { Button, EmptyState, ErrorNotice, linkClass, StatusChip } from "./controls";
import { SupportDirectory, SupportTime, ThreadBody, ThreadForm, ThreadReplies, supportRequest, useSupportMutation, useSupportQuery } from "./support-ui";
import type { PortalPageProps } from "./workspace";

const eventLabels: Record<SupportInboxEvent, string> = {
  assigned: "Grievance assignment",
  updated: "Grievance status update",
  reply: "New reply",
  new_message: "New message",
};

function Received({ user }: { user: AuthUser }) {
  const [page, setPage] = useState(1);
  const received = useSupportQuery<AcademicPage<SupportInboxItem>>(user, `/inbox?page=${page}&limit=20`, 30_000);
  const markRead = useSupportMutation(user, (id: string) => supportRequest<void>(user, `/inbox/${id}/read`, { method: "PATCH" }));
  const result = received.data;
  return (
    <section className="academic-card" aria-label="Received items">
      <LoadState busy={received.isPending} error={received.error} onRetry={() => void received.refetch()} label="inbox" />
      {markRead.isError && <ErrorNotice>{errorMessage(markRead.error, "Could not mark this item as read.")}</ErrorNotice>}
      {result && (
        <>
          {result.items.length === 0 ? <EmptyState icon={Inbox}>You have no received items.</EmptyState> : (
            <ul className="divide-y divide-border">
              {result.items.map(({ id, targetId, subject, event, kind, readAt, createdAt }) => (
                <li className="service-list-row flex flex-wrap items-center gap-3 py-3" key={id}>
                  <span className="portal-icon-tile">{readAt ? <MailOpen aria-hidden="true" /> : <Mail aria-hidden="true" />}</span>
                  <div className="grid min-w-0 flex-1 gap-1">
                    <span className="text-sm text-muted-foreground">{eventLabels[event]}</span>
                    <Link className={`${linkClass} break-words`} to={kind === "grievance" ? `/help-desk?ticket=${targetId}` : `/inbox?message=${targetId}`}
                      onClick={() => { if (!readAt) markRead.mutate(id); }}>{subject}</Link>
                    <SupportTime value={createdAt} />
                  </div>
                  {!readAt && (
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusChip status="Unread" />
                      <Button variant="outline" aria-label={`Mark ${subject} as read`} disabled={markRead.isPending}
                        onClick={() => markRead.mutate(id)}>Mark as read</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Pagination label="received items" result={result} onPage={setPage} />
        </>
      )}
    </section>
  );
}

function Conversations({ user }: { user: AuthUser }) {
  const [page, setPage] = useState(1);
  const conversations = useSupportQuery<AcademicPage<SupportMessageSummary>>(user, `/messages?page=${page}&limit=20`);
  const result = conversations.data;
  return (
    <section className="academic-card" aria-label="Conversations">
      <LoadState busy={conversations.isPending} error={conversations.error} onRetry={() => void conversations.refetch()} label="conversations" />
      {result && (
        <>
          {result.items.length === 0 ? <EmptyState icon={MessageCircle}>You have no conversations.</EmptyState> : (
            <ul className="divide-y divide-border">
              {result.items.map(({ id, subject, sender, recipient, updatedAt }) => {
                const outgoing = sender.id === user.id;
                return (
                  <li className="service-list-row flex items-center gap-3 py-3" key={id}>
                    <span className="portal-icon-tile"><MessageCircle aria-hidden="true" /></span>
                    <div className="grid min-w-0 flex-1 gap-1">
                      <Link className={`${linkClass} break-words`} to={`/inbox?message=${id}`}>{subject}<ChevronRight className="service-chevron" aria-hidden="true" /></Link>
                      <span className="break-words text-sm text-muted-foreground">{outgoing ? `To ${recipient.displayName}` : `From ${sender.displayName}`}</span>
                      <SupportTime value={updatedAt} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Pagination label="conversations" result={result} onPage={setPage} />
        </>
      )}
    </section>
  );
}

function Compose({ user }: { user: AuthUser }) {
  const [recipient, setRecipient] = useState<SupportActor | null>(null);
  const navigate = useNavigate();
  const send = useSupportMutation(user, (body: { subject: string; body: string; recipientId: string }) =>
    supportRequest<SupportMessageSummary>(user, "/messages", { method: "POST", body }));
  return (
    <section className="academic-card service-form" aria-label="New message">
      <ThreadForm submitLabel="Send message" busy={send.isPending} disabled={!recipient} error={send.error}
        onCancel={() => void navigate("/inbox?view=conversations")}
        onSubmit={(message) => {
          if (!recipient) return;
          send.mutate({ ...message, recipientId: recipient.id }, { onSuccess: ({ id }) => void navigate(`/inbox?message=${id}`, { replace: true }) });
        }}>
        <SupportDirectory user={user} endpoint="/messages/recipients" label="Recipient" value={recipient} onChange={setRecipient} />
      </ThreadForm>
    </section>
  );
}

function Conversation({ user, id }: { user: AuthUser; id: string }) {
  const [page, setPage] = useState(1);
  const endpoint = `/messages/${id}`;
  const conversation = useSupportQuery<SupportMessageDetail>(user, `${endpoint}?page=${page}&limit=20`);
  const result = conversation.data;
  return (
    <>
      <LoadState busy={conversation.isPending} error={conversation.error} onRetry={() => void conversation.refetch()} label="conversation" />
      {result && (
        <>
          <article className="academic-card grid gap-3">
            <h2 className="break-words text-xl font-semibold">{result.message.subject}</h2>
            <p className="break-words text-sm text-muted-foreground">From {result.message.sender.displayName} to {result.message.recipient.displayName}</p>
            <SupportTime value={result.message.createdAt} />
            <ThreadBody>{result.message.body}</ThreadBody>
          </article>
          <ThreadReplies user={user} endpoint={`${endpoint}/replies`} replies={result.replies} canReply onPage={setPage} />
        </>
      )}
    </>
  );
}

export function SupportInbox({ user }: PortalPageProps) {
  const [params] = useSearchParams();
  const rawMessage = params.get("message");
  const message = rawMessage && /^[a-f\d]{24}$/i.test(rawMessage) ? rawMessage : null;
  const view = params.get("view");
  const composing = view === "compose";
  const viewingConversations = !composing && (message !== null || view === "conversations");
  const receiving = !viewingConversations && !composing;

  return (
    <div className="academic-page">
      <PageHeading title="Inbox" action={!composing && <Link className="academic-link service-compose" to="/inbox?view=compose"><PenLine className="size-4" aria-hidden="true" />New message</Link>} />
      <nav className="service-tabs flex flex-wrap gap-2" aria-label="Inbox views">
        <Link to="/inbox" className="academic-link aria-[current=page]:border-primary" aria-current={receiving ? "page" : undefined}>Received</Link>
        <Link to="/inbox?view=conversations" className="academic-link aria-[current=page]:border-primary" aria-current={viewingConversations ? "page" : undefined}>Conversations</Link>
      </nav>
      {composing && <Compose user={user} />}
      {!composing && message && <Conversation key={message} user={user} id={message} />}
      {!message && view === "conversations" && <Conversations user={user} />}
      {receiving && <Received user={user} />}
    </div>
  );
}
