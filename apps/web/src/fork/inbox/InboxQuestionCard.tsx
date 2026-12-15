/**
 * Fork-only: a question an agent asked inside a thread, answered from the Inbox. It uses the
 * thread's own question panel and command; the thread stays the place for attachments.
 */
import type { RuntimeRequestId } from "@t3tools/contracts";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  derivePendingThreadRequests,
  seedUserInputDraftAnswers,
} from "@t3tools/client-runtime/state/thread-requests";
import { T, useGT, useMessages } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";
import { type RefObject, useImperativeHandle, useState } from "react";

import { ComposerPendingUserInputPanel } from "../../components/chat/ComposerPendingUserInputPanel";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Kbd } from "../../components/ui/kbd";
import { Textarea } from "../../components/ui/textarea";
import { derivePendingUserInputs } from "../../session-logic";
import { useQuietThreadProjection } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export interface QuestionDraft {
  readonly index: number;
  readonly answers: Record<string, PendingUserInputDraftAnswer>;
}

const EMPTY_DRAFT: QuestionDraft = { index: 0, answers: {} };

export function InboxQuestionCard({
  shell,
  drafts,
  onDraft,
  commentRef,
  sendRef,
  onDone,
  onOpenThread,
}: {
  shell: EnvironmentThreadShell;
  drafts: ReadonlyMap<RuntimeRequestId, QuestionDraft>;
  onDraft: (requestId: RuntimeRequestId, draft: QuestionDraft) => void;
  commentRef: RefObject<HTMLTextAreaElement | null>;
  /** Sends the answers, for the page's Enter key. */
  sendRef: RefObject<(() => void) | null>;
  onDone: () => void;
  onOpenThread: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const threadRef = { environmentId: shell.environmentId, threadId: shell.id };
  const thread = useQuietThreadProjection(threadRef);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismiss = useOrchestrationCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requests =
    thread === null
      ? null
      : derivePendingUserInputs(derivePendingThreadRequests(thread.projection).userInputs);
  const request = requests?.[0] ?? null;
  const live = request !== null && request.responseCapability !== "not_resumable";
  const draft = (request && drafts.get(request.requestId)) ?? EMPTY_DRAFT;
  const answers =
    request === null ? {} : seedUserInputDraftAnswers(request.questions, draft.answers);
  const question = request?.questions[draft.index] ?? null;
  const ready = live ? buildPendingUserInputAnswers(request.questions, answers) : null;
  const last = request === null || draft.index >= request.questions.length - 1;

  const run = async (command: () => ReturnType<typeof respond | typeof dismiss>) => {
    setBusy(true);
    setError(null);
    const result = await command();
    setBusy(false);
    if (result._tag === "Success") onDone();
    else setError(formatEnvironmentQueryError(result.cause, resolve));
  };
  const send = () => {
    if (request === null || busy) return;
    if (!last) {
      onDraft(request.requestId, { ...draft, index: draft.index + 1 });
      return;
    }
    if (ready === null) return;
    void run(() =>
      respond({
        environmentId: shell.environmentId,
        input: { threadId: shell.id, requestId: request.requestId, answers: ready },
      }),
    );
  };
  useImperativeHandle(sendRef, () => send);

  return (
    <article className="flex flex-col gap-5 rounded-xl border bg-card p-6 shadow-xs sm:p-8">
      <header className="flex flex-col gap-2">
        <div>
          <Badge variant="warning">
            <MessageCircleQuestionIcon className="size-3" />
            <T>Question in a thread</T>
          </Badge>
        </div>
        <h2 className="font-semibold text-lg leading-snug">{shell.title}</h2>
      </header>
      {request === null || question === null ? (
        <p className="text-muted-foreground text-sm">
          {thread === null ? (
            <T>Loading the question…</T>
          ) : (
            <T>This one can only be answered in its thread.</T>
          )}
        </p>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg border">
            <ComposerPendingUserInputPanel
              pendingUserInputs={[request]}
              cwd={undefined}
              threadRef={threadRef}
              respondingRequestIds={busy ? [request.requestId] : []}
              answers={answers}
              questionIndex={draft.index}
              onToggleOption={(questionId, value) => {
                const asked = request.questions.find((candidate) => candidate.id === questionId);
                if (asked === undefined) return false;
                onDraft(request.requestId, {
                  ...draft,
                  answers: {
                    ...answers,
                    [questionId]: togglePendingUserInputOptionSelection(
                      asked,
                      answers[questionId],
                      value,
                    ),
                  },
                });
                return true;
              }}
              onAdvance={() => {
                // The last pick waits for Enter, as picking an option on a card does.
                if (!last) onDraft(request.requestId, { ...draft, index: draft.index + 1 });
              }}
              onDismiss={(requestId) =>
                void run(() =>
                  dismiss({
                    environmentId: shell.environmentId,
                    input: { threadId: shell.id, requestId },
                  }),
                )
              }
            />
          </div>
          {live && question.allowCustomAnswer !== false ? (
            <Textarea
              ref={commentRef}
              rows={3}
              disabled={busy}
              value={answers[question.id]?.customAnswer ?? ""}
              placeholder={gt`Or write your own answer. ⌘/Ctrl+Enter sends.`}
              onChange={(event) =>
                onDraft(request.requestId, {
                  ...draft,
                  answers: {
                    ...answers,
                    [question.id]: setPendingUserInputCustomAnswer(
                      question,
                      answers[question.id],
                      event.target.value,
                    ),
                  },
                })
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  send();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.currentTarget.closest<HTMLElement>('[tabindex="-1"]')?.focus();
                }
              }}
            />
          ) : null}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {live ? (
          <Button disabled={busy || (last && ready === null)} onClick={send}>
            {last ? <T>Send</T> : <T>Next question</T>}
            <Kbd>↵</Kbd>
          </Button>
        ) : null}
        {request !== null && draft.index > 0 ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onDraft(request.requestId, { ...draft, index: draft.index - 1 })}
          >
            <T>Previous question</T>
          </Button>
        ) : null}
        <Button variant="ghost-muted" onClick={onOpenThread}>
          <T>Open thread</T>
          <Kbd>o</Kbd>
        </Button>
      </div>
      {error !== null ? <p className="text-destructive-foreground text-sm">{error}</p> : null}
    </article>
  );
}
