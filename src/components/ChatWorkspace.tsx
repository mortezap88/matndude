import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Menu, X } from "lucide-react";
import type {
  AppSettings,
  ChatMessage,
  LearnerStore,
  QuestionStage,
  Textbook,
} from "../../shared/types";
import { INTERPRET_IDLE_MS, isThreadDueForAutoInterpret } from "../../shared/learnerLogic";
import { api } from "../api";
import { Sidebar, type NavSection } from "./Sidebar";
import { ChatView } from "./ChatView";
import { TextbooksView } from "./TextbooksView";
import { MyStateView } from "./MyStateView";
import { QuestionsView } from "./QuestionsView";
import { SettingsView } from "./SettingsView";
import type { CloudSyncController } from "../hooks/useCloudSync";

interface ChatWorkspaceProps {
  store: LearnerStore;
  setStore: React.Dispatch<React.SetStateAction<LearnerStore | null>>;
  cloudSync: CloudSyncController;
  drawerOpen: boolean;
  drawerContainer: HTMLElement | null;
  onToggleDrawer: () => void;
  onCloseDrawer: () => void;
  onStreamingChange?: (streaming: boolean) => void;
  onOpenTextbookInNotebook: (id: string) => void;
}

const SECTION_LABELS: Record<NavSection, string> = {
  chat: "Active textbook:",
  textbooks: "Textbooks",
  state: "My State",
  questions: "Question List",
  settings: "Settings",
};

export function ChatWorkspace({
  store,
  setStore,
  cloudSync,
  drawerOpen,
  drawerContainer,
  onToggleDrawer,
  onCloseDrawer,
  onStreamingChange,
  onOpenTextbookInNotebook,
}: ChatWorkspaceProps) {
  const [activeSection, setActiveSection] = useState<NavSection>("chat");
  const [sending, setSending] = useState(false);
  const [streamActive, setStreamActive] = useState(false);
  const [interpretingThreads, setInterpretingThreads] = useState<Record<string, boolean>>({});
  const [extracting, setExtracting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const storeRef = useRef(store);
  storeRef.current = store;
  const sendingRef = useRef(streamActive);
  sendingRef.current = streamActive;
  const interpretingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    onStreamingChange?.(streamActive);
  }, [streamActive, onStreamingChange]);

  const [draftQuestion, setDraftQuestion] = useState<{
    prompt: string;
    answer: string;
    subject_paths: string[];
    tags: string[];
  } | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4500);
  };

  const runAction = async <T,>(fn: () => Promise<T>, onOk?: (res: T) => void) => {
    setErrorBanner(null);
    try {
      const res = await fn();
      onOk?.(res);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    }
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    await runAction(
      () => api.updateSettings(patch),
      (res) => setStore(res.store)
    );
  };

  const handleSendMessage = async (
    text: string,
    images?: Array<{ mime_type: string; data: string }>
  ) => {
    const prevStore = store;
    const tempUserId = `temp_u_${Date.now()}`;
    const tempAssistantId = `temp_a_${Date.now()}`;
    const optimisticMsg: ChatMessage = {
      id: tempUserId,
      role: "user",
      text,
      ...(images && images.length > 0 ? { images } : {}),
      timestamp: new Date().toISOString(),
      textbook_id: store.active_textbook_id,
    };

    setStore({
      ...store,
      active_chat: [...store.active_chat, optimisticMsg],
    });
    setSending(true);
    setStreamActive(true);
    setErrorBanner(null);

    let streamedText = "";
    try {
      await api.sendChatStream(text, images, {
        onStart: (serverStore) => {
          setStore(serverStore);
        },
        onDelta: (chunk) => {
          streamedText += chunk;
          setSending(false);
          setStore((curr) => {
            if (!curr) return curr;
            const existingIdx = curr.active_chat.findIndex((m) => m.id === tempAssistantId);
            if (existingIdx >= 0) {
              const updated = [...curr.active_chat];
              updated[existingIdx] = { ...updated[existingIdx], text: streamedText };
              return { ...curr, active_chat: updated };
            }
            return {
              ...curr,
              active_chat: [
                ...curr.active_chat,
                {
                  id: tempAssistantId,
                  role: "assistant",
                  text: streamedText,
                  timestamp: new Date().toISOString(),
                  textbook_id: curr.active_textbook_id,
                },
              ],
            };
          });
        },
        onDone: (finalStore) => {
          setStore(finalStore);
        },
      });
    } catch (err: unknown) {
      setStore(prevStore);
      setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
    } finally {
      setSending(false);
      setStreamActive(false);
    }
  };

  const handleCreateChat = async () => {
    await runAction(
      () => api.createChatThread(),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
      }
    );
  };

  const handleSelectChat = async (id: string) => {
    await runAction(
      () => api.selectChatThread(id),
      (res) => {
        setStore(res.store);
        setActiveSection("chat");
      }
    );
  };

  const handleDeleteChat = async (id: string) => {
    await runAction(
      () => api.deleteChatThread(id),
      (res) => {
        setStore(res.store);
        showNotice("Chat deleted.");
      }
    );
  };

  const handleInterpretThread = useCallback(
    async (threadId?: string, auto = false) => {
      const targetId = threadId ?? storeRef.current.active_thread_id ?? "__active__";
      if (interpretingRef.current.has(targetId)) return;
      interpretingRef.current.add(targetId);
      setInterpretingThreads((prev) => ({ ...prev, [targetId]: true }));
      if (!auto) setErrorBanner(null);

      const preInterpretIds = new Set(
        (
          storeRef.current.chat_threads.find((t) => t.id === targetId)?.messages ??
          storeRef.current.active_chat ??
          []
        ).map((m) => m.id),
      );

      try {
        const res = await api.interpretSession({
          threadId: targetId === "__active__" ? undefined : targetId,
          auto,
        });
        setStore((curr) => {
          if (!curr) return res.store;
          // If the user is actively streaming a reply in the active thread, preserve ONLY
          // newly arrived/in-flight messages on top of the compacted server thread so removed
          // past messages are never restored.
          if (sendingRef.current) {
            const activeServerThread = res.store.chat_threads.find(
              (t) => t.id === curr.active_thread_id,
            );
            const mergedActiveChat = activeServerThread
              ? [
                  ...activeServerThread.messages,
                  ...curr.active_chat.filter(
                    (m) =>
                      !preInterpretIds.has(m.id) &&
                      !activeServerThread.messages.some((sm) => sm.id === m.id),
                  ),
                ]
              : curr.active_chat;
            return {
              ...curr,
              next_state_id: res.store.next_state_id,
              state_items: res.store.state_items,
              next_session_id: res.store.next_session_id,
              sessions: res.store.sessions,
              active_chat: mergedActiveChat,
              chat_threads: res.store.chat_threads.map((serverThread) =>
                serverThread.id === curr.active_thread_id
                  ? {
                      ...serverThread,
                      messages: mergedActiveChat,
                    }
                  : serverThread
              ),
            };
          }
          // Preserve currently selected thread if user switched chats while a background auto-run executed
          if (auto && curr.active_thread_id && curr.active_thread_id !== targetId) {
            const activeThread =
              res.store.chat_threads.find((t) => t.id === curr.active_thread_id) ?? null;
            return {
              ...res.store,
              active_thread_id: curr.active_thread_id,
              active_chat: activeThread ? activeThread.messages : curr.active_chat,
              active_textbook_id: curr.active_textbook_id,
              active_textbook_ids: curr.active_textbook_ids,
            };
          }
          return res.store;
        });

        const s = res.session;
        if (!res.skipped && s) {
          const propCount = s.proposed_questions?.length ?? 0;
          const propNote =
            propCount > 0 ? `, ${propCount} question proposal${propCount === 1 ? "" : "s"}` : "";
          const compactedCount = s.compacted_message_count ?? 0;
          const compactNote =
            compactedCount > 0
              ? ` · compacted ${compactedCount} msg${compactedCount === 1 ? "" : "s"}`
              : "";
          const prefix = auto ? `Auto-interpreted "${s.thread_title ?? "Chat"}" · ` : "";
          showNotice(
            `${prefix}Session #${s.session_id}: ${s.added.length} added, ${s.changed.length} updated, ${s.rejected.length} rejected${propNote}${compactNote}.`
          );
        }
      } catch (err: unknown) {
        if (!auto) {
          setErrorBanner(err instanceof Error ? err.message : "Operation failed.");
        }
      } finally {
        interpretingRef.current.delete(targetId);
        setInterpretingThreads((prev) => {
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      }
    },
    [setStore]
  );

  // Per-chat independent 30-minute inactivity check (switching chats does not reset idle timers on other threads)
  useEffect(() => {
    const checkIdleThreads = () => {
      const curr = storeRef.current;
      const threads = Array.isArray(curr.chat_threads) ? curr.chat_threads : [];
      const nowMs = Date.now();
      for (const thread of threads) {
        if (interpretingRef.current.has(thread.id)) continue;
        if (sendingRef.current && curr.active_thread_id === thread.id) continue;
        if (isThreadDueForAutoInterpret(thread, nowMs, INTERPRET_IDLE_MS)) {
          void handleInterpretThread(thread.id, true);
        }
      }
    };

    checkIdleThreads();
    const timer = window.setInterval(checkIdleThreads, 30_000);
    return () => window.clearInterval(timer);
  }, [handleInterpretThread]);

  const activeInterpreting = Boolean(
    interpretingThreads[store.active_thread_id ?? "__active__"]
  );

  const handleAcceptProposal = async (sessionId: number, proposalId: string) => {
    await runAction(
      () => api.acceptProposedQuestion(sessionId, proposalId),
      (res) => {
        setStore(res.store);
        if (res.question) {
          showNotice(`Added Q#${res.question.id} to Question List.`);
        }
      }
    );
  };

  const handleUnacceptProposal = async (sessionId: number, proposalId: string) => {
    await runAction(
      () => api.unacceptProposedQuestion(sessionId, proposalId),
      (res) => {
        setStore(res.store);
        if (typeof res.removed_question_id === "number") {
          showNotice(`Removed Q#${res.removed_question_id} from Question List.`);
        }
      }
    );
  };

  const handleAcceptChatProposal = async (messageId: string, proposalId: string) => {
    await runAction(
      () => api.acceptChatProposedQuestion(messageId, proposalId),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleUnacceptChatProposal = async (messageId: string, proposalId: string) => {
    await runAction(
      () => api.unacceptChatProposedQuestion(messageId, proposalId),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleExtractQuestions = async (textbookId: string) => {
    setExtracting(true);
    try {
      await runAction(
        () => api.extractQuestions({ source: "textbook", textbook_id: textbookId, count: 4 }),
        (res) => {
          setStore(res.store);
          showNotice(`Extracted ${res.created.length} questions into Question List.`);
        }
      );
    } finally {
      setExtracting(false);
    }
  };

  const handleMoveQuestionStage = async (id: number, stage: QuestionStage) => {
    await runAction(
      () => api.moveQuestionStage(id, stage),
      (res) => {
        setStore(res.store);
      }
    );
  };

  const handleChatQuestionReview = async (
    id: number,
    messages: Array<{ role: "user" | "assistant"; text: string }>
  ): Promise<{ replyText: string }> => {
    return api.chatQuestionReview(id, messages);
  };

  const activeTextbookIds = Array.isArray(store.active_textbook_ids)
    ? store.active_textbook_ids
    : store.active_textbook_id
      ? [store.active_textbook_id]
      : [];
  const activeBook = store.textbooks.find(
    (t) => !t.archived && activeTextbookIds.includes(t.id)
  );

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-white dark:bg-[#141414] text-neutral-900 dark:text-neutral-100">
      {/* Slim 38px top bar aligned with right Notebook TabBar */}
      <header className="flex h-[38px] shrink-0 items-center justify-between border-b border-neutral-200 dark:border-[#252525] bg-[#f6f6f6] dark:bg-[#121212] px-2.5 select-none">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onToggleDrawer}
            aria-expanded={drawerOpen}
            aria-label={drawerOpen ? "Close chat menu" : "Open chat menu"}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-600 dark:text-[#b8b8b8] transition-colors hover:bg-neutral-200/80 dark:hover:bg-[#222222] hover:text-neutral-950 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400/50 dark:focus-visible:ring-white/30"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="shrink-0 text-[12px] font-medium tracking-[0.01em] text-neutral-900 dark:text-[#e6e6e6]">
            {SECTION_LABELS[activeSection]}
          </span>
          {activeSection === "chat" && activeBook && (
            <span className="min-w-0 truncate text-[12px] text-neutral-500 dark:text-neutral-300">
              {activeBook.title}
            </span>
          )}
        </div>
      </header>

      {errorBanner && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 dark:border-neutral-700 bg-neutral-100 dark:bg-neutral-900 px-4 py-2 text-xs text-neutral-900 dark:text-neutral-200"
        >
          <span className="break-words">{errorBanner}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 p-0.5 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {!errorBanner && activeSection !== "settings" && cloudSync.message?.kind === "error" && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-2 text-xs text-red-700 dark:text-red-300"
        >
          <span className="min-w-0 break-words">{cloudSync.message.text}</span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={cloudSync.busy === "pull" || cloudSync.busy === "push"}
              onClick={() => void cloudSync.retrySync()}
              className="cursor-pointer font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
            >
              Retry
            </button>
            <button
              type="button"
              aria-label="Dismiss sync error"
              onClick={cloudSync.dismissMessage}
              className="p-0.5 hover:opacity-70"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 bg-neutral-100 dark:bg-neutral-800 px-4 py-1.5 text-xs text-neutral-900 dark:text-neutral-100 border-b border-neutral-200 dark:border-neutral-700"
        >
          <span className="break-words">{notice}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setNotice(null)}
            className="shrink-0 p-0.5 hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <main className="relative min-h-0 flex-1 overflow-hidden">
        {activeSection === "chat" && (
          <ChatView
            store={store}
            sending={sending}
            extractingQuestions={extracting}
            hideSourceToggle
            onSendMessage={handleSendMessage}
            onExtractQuestionsFromTextbook={handleExtractQuestions}
            onAcceptProposedQuestion={handleAcceptChatProposal}
            onUnacceptProposedQuestion={handleUnacceptChatProposal}
            onOpenTextbooks={() => setActiveSection("textbooks")}
          />
        )}
        {activeSection === "textbooks" && (
          <TextbooksView
            store={store}
            extracting={extracting}
            onCreate={async (input) => {
              await runAction(
                () => api.createTextbook(input),
                (res) => {
                  setStore(res.store);
                  onOpenTextbookInNotebook(res.textbook.id);
                  showNotice(`Textbook "${res.textbook.title}" added.`);
                }
              );
            }}
            onUpdate={async (id, patch: Partial<Textbook>) => {
              await runAction(
                () => api.updateTextbook(id, patch),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook updated.");
                }
              );
            }}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteTextbook(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Textbook deleted.");
                }
              );
            }}
            onExtractQuestions={handleExtractQuestions}
          />
        )}
        {activeSection === "state" && (
          <MyStateView
            store={store}
            interpreting={activeInterpreting}
            onInterpretNow={() => handleInterpretThread(store.active_thread_id ?? undefined, false)}
            onAcceptProposal={handleAcceptProposal}
            onUnacceptProposal={handleUnacceptProposal}
            onOpenQuestions={() => setActiveSection("questions")}
            onCreateState={async ({ text, tags, scope }) => {
              const res = await api.createState({
                text,
                tags,
                scope,
                stance: "fact",
                source_type: "manual",
                subject_paths: [],
              });
              setStore(res.store);
              showNotice("Note saved to My State.");
            }}
            onUpdateState={async (id, { text, tags, scope }) => {
              const res = await api.updateState(id, { text, tags, scope });
              setStore(res.store);
              showNotice("Note updated.");
            }}
            onDeleteState={async (id) => {
              await runAction(
                () => api.deleteState(id),
                (res) => {
                  setStore(res.store);
                  showNotice("Note deleted.");
                }
              );
            }}
          />
        )}
        {activeSection === "questions" && (
          <QuestionsView
            store={store}
            onMoveStage={handleMoveQuestionStage}
            onChatReview={handleChatQuestionReview}
            onCreate={async ({ prompt, answer, hint, tags }) => {
              const res = await api.createQuestion({
                prompt,
                answer,
                hint,
                tags,
                source: "manual",
              });
              setStore(res.store);
              showNotice(`Added Q#${res.question.id} to Question List.`);
            }}
            onUpdate={async (id, { prompt, answer, hint, tags }) => {
              const res = await api.updateQuestion(id, {
                prompt,
                answer,
                hint,
                tags,
              });
              setStore(res.store);
              showNotice(`Updated Q#${id}.`);
            }}
            onDelete={async (id) => {
              await runAction(
                () => api.deleteQuestion(id),
                (res) => {
                  setStore(res.store);
                  showNotice(`Deleted Q#${id}.`);
                }
              );
            }}
          />
        )}
        {activeSection === "settings" && (
          <SettingsView
            store={store}
            cloudSync={cloudSync}
            onUpdateSettings={handleUpdateSettings}
            onImportStore={async (incoming) => {
              setErrorBanner(null);
              try {
                const res = await api.importStore(incoming);
                setStore(res.store);
              } catch (err: unknown) {
                const message = err instanceof Error ? err.message : "Failed to import backup.";
                setErrorBanner(message);
                throw err instanceof Error ? err : new Error(message);
              }
            }}
            onNotify={showNotice}
          />
        )}
      </main>

      {drawerContainer
        ? createPortal(
            <Sidebar
              store={store}
              activeSection={activeSection}
              interpreting={activeInterpreting}
              onSelectSection={setActiveSection}
              onCreateChat={handleCreateChat}
              onSelectChat={handleSelectChat}
              onDeleteChat={handleDeleteChat}
              onInterpretSession={() =>
                void handleInterpretThread(store.active_thread_id ?? undefined, false)
              }
              onCloseDrawer={onCloseDrawer}
            />,
            drawerContainer
          )
        : null}

      {draftQuestion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save answer to Question List"
          className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/50 p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!draftQuestion.prompt.trim() || !draftQuestion.answer.trim()) return;
              await runAction(
                () =>
                  api.createQuestion({
                    prompt: draftQuestion.prompt,
                    answer: draftQuestion.answer,
                    source: "chat_extracted",
                    subject_paths: draftQuestion.subject_paths,
                    tags: draftQuestion.tags,
                  }),
                (res) => {
                  setStore(res.store);
                  setDraftQuestion(null);
                  showNotice(`Saved Q#${res.question.id} to Question List.`);
                }
              );
            }}
            className="w-full max-w-lg space-y-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Save to Question List (SM-2)
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setDraftQuestion(null)}
                className="p-1 text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="modal-q-prompt"
                className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400"
              >
                Question Prompt
              </label>
              <textarea
                id="modal-q-prompt"
                required
                rows={2}
                value={draftQuestion.prompt}
                onChange={(e) => setDraftQuestion({ ...draftQuestion, prompt: e.target.value })}
                className="rtl-auto w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="modal-q-answer"
                className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400"
              >
                Answer
              </label>
              <textarea
                id="modal-q-answer"
                required
                rows={4}
                value={draftQuestion.answer}
                onChange={(e) => setDraftQuestion({ ...draftQuestion, answer: e.target.value })}
                className="rtl-auto w-full rounded-lg border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftQuestion(null)}
                className="rounded-lg px-3.5 py-2 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-neutral-900 dark:bg-white px-4 py-2 text-xs font-medium text-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200"
              >
                Save Card
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
