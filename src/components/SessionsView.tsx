import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { LearnerStore } from '../../shared/types';
import { getUninterpretedMessages } from '../../shared/learnerLogic';
import { BidiText } from './BidiText';

interface SessionsViewProps {
  store: LearnerStore;
  interpreting: boolean;
  onInterpretNow: () => Promise<void>;
  onAcceptProposal: (sessionId: number, proposalId: string) => Promise<void>;
  onUnacceptProposal?: (sessionId: number, proposalId: string) => Promise<void>;
  onOpenQuestions: () => void;
}

export const SessionsView: React.FC<SessionsViewProps> = ({
  store,
  interpreting,
  onInterpretNow,
  onAcceptProposal,
  onUnacceptProposal,
  onOpenQuestions,
}) => {
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const activeThread = store.active_thread_id
    ? (store.chat_threads ?? []).find((t) => t.id === store.active_thread_id) ?? null
    : null;
  const pendingCount = activeThread
    ? getUninterpretedMessages(activeThread).length
    : store.active_chat.length;

  const handleToggle = async (sessionId: number, proposalId: string, added: boolean) => {
    if (added && !onUnacceptProposal) return;
    const key = `${sessionId}:${proposalId}`;
    setAcceptingId(key);
    try {
      if (added && onUnacceptProposal) {
        await onUnacceptProposal(sessionId, proposalId);
      } else {
        await onAcceptProposal(sessionId, proposalId);
      }
    } finally {
      setAcceptingId((prev) => (prev === key ? null : prev));
    }
  };

  return (
    <div className="space-y-6">
      {/* Pending Queue */}
      <div className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 tabular-nums">
            {pendingCount} uninterpreted message{pendingCount === 1 ? '' : 's'} in current chat
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Once a summary is saved, those past messages are removed and replaced by the compacted note. Idle chats auto-interpret after 30 minutes independently.
          </p>
        </div>
        <button
          type="button"
          disabled={pendingCount === 0 || interpreting}
          onClick={() => onInterpretNow()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-40 whitespace-nowrap"
        >
          {interpreting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{interpreting ? 'Interpreting...' : 'Interpret Now'}</span>
        </button>
      </div>

      {/* History */}
      <div className="space-y-4">
        <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
          Session Audit Log ({store.sessions.length})
        </h2>

        {store.sessions.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">No completed sessions yet.</p>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border-t border-b border-neutral-200 dark:border-neutral-800">
            {store.sessions.map((s) => (
              <div key={s.session_id} className="py-5 space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 font-mono">
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    Session #{s.session_id}
                  </span>
                  {s.auto && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Auto (30m idle)</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{new Date(s.timestamp).toLocaleString()}</span>
                  {s.thread_title && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-sans rtl-auto">{s.thread_title}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{s.textbook_title ?? 'Open Chat'}</span>
                </div>

                {Array.isArray(s.proposed_questions) && s.proposed_questions.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                      Proposed Questions ({s.proposed_questions.length})
                    </p>
                    <ul className="divide-y divide-neutral-100 dark:divide-neutral-800/80 border border-neutral-200 dark:border-neutral-800 rounded-lg bg-white dark:bg-[#171717]">
                      {s.proposed_questions.map((p) => {
                        const added = typeof p.added_question_id === 'number';
                        const key = `${s.session_id}:${p.id}`;
                        const busy = acceptingId === key;
                        const checkboxId = `proposal-${s.session_id}-${p.id}`;
                        return (
                          <li key={p.id} className="p-3 flex items-start gap-3">
                            <input
                              id={checkboxId}
                              type="checkbox"
                              checked={added}
                              disabled={busy || (added && !onUnacceptProposal)}
                              onChange={() => {
                                if (!busy) {
                                  void handleToggle(s.session_id, p.id, added);
                                }
                              }}
                              aria-label={
                                added
                                  ? `Remove proposed question from Question List: ${p.prompt}`
                                  : `Add proposed question to Question List: ${p.prompt}`
                              }
                              className="mt-0.5 h-4 w-4 rounded border-neutral-300 dark:border-neutral-600 text-black dark:text-white focus:ring-neutral-500 disabled:opacity-60 shrink-0 cursor-pointer disabled:cursor-default"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <label
                                htmlFor={checkboxId}
                                className={`block text-xs font-medium leading-relaxed ${
                                  added && !onUnacceptProposal
                                    ? 'text-neutral-600 dark:text-neutral-400'
                                    : added
                                      ? 'text-neutral-600 dark:text-neutral-400 cursor-pointer'
                                      : 'text-neutral-900 dark:text-neutral-100 cursor-pointer'
                                }`}
                              >
                                <BidiText as="span" text={p.prompt} className="block" />
                              </label>
                              <BidiText
                                text={p.answer}
                                className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed"
                              />
                              {(p.hint || p.tags.length > 0 || added || busy) && (
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 text-[11px] text-neutral-400 dark:text-neutral-500">
                                  {p.hint && (
                                    <span className="inline-flex items-baseline gap-1">
                                      <span className="shrink-0">Hint:</span>
                                      <BidiText as="span" text={p.hint} />
                                    </span>
                                  )}
                                  {p.tags.length > 0 && (
                                    <span className="font-mono">
                                      {p.tags.map((t) => `#${t}`).join(' ')}
                                    </span>
                                  )}
                                  {busy && (
                                    <span className="inline-flex items-center gap-1 text-neutral-900 dark:text-neutral-100 font-medium">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      {added ? 'Removing...' : 'Adding...'}
                                    </span>
                                  )}
                                  {added && (
                                    <button
                                      type="button"
                                      onClick={onOpenQuestions}
                                      className="text-neutral-800 dark:text-neutral-200 font-medium hover:underline"
                                    >
                                      Added · Open Question List
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {s.added.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                      Added to My State ({s.added.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-700 dark:text-neutral-300">
                      {s.added.map((a) => (
                        <li key={a.id}>
                          <span className="font-mono text-neutral-400">#{a.id} [{a.scope}/{a.stance}]</span>{' '}
                          {a.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.changed.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                      Updated ({s.changed.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-700 dark:text-neutral-300">
                      {s.changed.map((c) => (
                        <li key={c.id}>
                          <span className="font-mono text-neutral-400">#{c.id} [{c.scope}/{c.stance}]</span>{' '}
                          {c.new_text}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {s.rejected.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
                      Rejected by Zero-Contamination Guard ({s.rejected.length})
                    </p>
                    <ul className="space-y-1 text-xs text-neutral-600 dark:text-neutral-400">
                      {s.rejected.map((r, i) => (
                        <li key={i}>
                          &ldquo;{r.text}&rdquo; — {r.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
