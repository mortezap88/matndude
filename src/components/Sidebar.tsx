import React, { useEffect, useState } from 'react';
import {
  Brain,
  Check,
  Loader2,
  Plus,
  Repeat,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { LearnerStore } from '../../shared/types';
import { summarizeQuestionQueue } from '../../shared/spacedRepetition';
import { getUninterpretedMessages } from '../../shared/learnerLogic';

export type NavSection = 'chat' | 'textbooks' | 'state' | 'questions' | 'settings';

interface SidebarProps {
  store: LearnerStore;
  activeSection: NavSection;
  interpreting: boolean;
  onSelectSection: (section: NavSection) => void;
  onCreateChat: () => void;
  onSelectChat: (id: string) => void;
  onDeleteChat: (id: string) => void;
  onInterpretSession: () => void;
  onCloseDrawer: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  store,
  activeSection,
  interpreting,
  onSelectSection,
  onCreateChat,
  onSelectChat,
  onDeleteChat,
  onInterpretSession,
  onCloseDrawer,
}) => {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  const qSummary = summarizeQuestionQueue(store.questions);
  const threads = Array.isArray(store.chat_threads) ? store.chat_threads : [];
  const activeThread = store.active_thread_id
    ? threads.find((t) => t.id === store.active_thread_id) ?? null
    : null;
  const pendingInterpretCount = activeThread
    ? getUninterpretedMessages(activeThread).length
    : store.active_chat.length;

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.ReactNode;
    meta?: string;
  }> = [
    {
      id: 'state',
      label: 'My State',
      icon: <Brain className="w-4 h-4" />,
    },
    {
      id: 'questions',
      label: 'Question List',
      icon: <Repeat className="w-4 h-4" />,
      meta: qSummary.due > 0 ? `${qSummary.due} due` : String(qSummary.total),
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  const handleNav = (id: NavSection) => {
    onSelectSection(id);
    onCloseDrawer();
  };

  return (
    <div className="flex flex-col h-full w-full bg-transparent">
      {/* Primary Nav */}
      <nav aria-label="Workspace navigation" className="px-3 py-4 space-y-1 shrink-0">
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                isActive
                  ? 'bg-neutral-900 text-white shadow-xs dark:bg-white dark:text-neutral-950 dark:shadow-none'
                  : 'text-neutral-700 dark:text-neutral-300 hover:bg-black/[0.055] dark:hover:bg-white/[0.07] hover:text-neutral-950 dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {item.meta && (
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-neutral-300 dark:text-neutral-600' : 'text-neutral-500 dark:text-neutral-500'
                  }`}
                >
                  {item.meta}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Multi-Chat Threads */}
      <div className="flex-1 min-h-0 flex flex-col px-3 py-3 border-t border-black/[0.08] dark:border-white/[0.08]">
        <div className="flex items-center justify-between px-1 mb-2 shrink-0">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            Chat Sessions
          </span>
          <button
            type="button"
            onClick={() => {
              onCreateChat();
              onCloseDrawer();
            }}
            aria-label="New chat"
            className="p-1 rounded-md text-neutral-500 hover:text-neutral-950 dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto chat-scroll space-y-0.5 pr-0.5">
          {threads.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-neutral-500 dark:text-neutral-500">
              No chats yet
            </p>
          ) : (
            threads.map((thread) => {
              const isSelected = activeSection === 'chat' && store.active_thread_id === thread.id;
              return (
                <div
                  key={thread.id}
                  className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs transition-colors ${
                    isSelected
                      ? 'bg-white/90 dark:bg-white/[0.1] text-neutral-950 dark:text-white font-medium shadow-xs dark:shadow-none'
                      : 'text-neutral-600 dark:text-neutral-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] hover:text-neutral-950 dark:hover:text-neutral-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectChat(thread.id);
                      onCloseDrawer();
                    }}
                    className="flex-1 min-w-0 text-left truncate rtl-auto cursor-pointer"
                    title={thread.title}
                  >
                    {thread.title || 'New chat'}
                  </button>
                  {confirmDeleteId === thread.id ? (
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                          onDeleteChat(thread.id);
                        }}
                        aria-label={`Confirm delete chat ${thread.title || 'New chat'}`}
                        className="p-1 rounded text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                        }}
                        aria-label="Cancel delete chat"
                        className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white transition-colors cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(thread.id);
                      }}
                      aria-label={`Delete chat ${thread.title || 'New chat'}`}
                      className="p-1 rounded text-neutral-400 hover:text-neutral-950 dark:hover:text-white opacity-70 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onInterpretSession();
            onCloseDrawer();
          }}
          disabled={pendingInterpretCount === 0 || interpreting}
          className="mt-2.5 w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-black/[0.12] dark:border-white/[0.14] bg-white/75 dark:bg-white/[0.04] text-neutral-800 dark:text-neutral-200 hover:bg-white dark:hover:bg-white/[0.09] disabled:opacity-40 shrink-0 whitespace-nowrap transition-colors cursor-pointer"
        >
          {interpreting && <Loader2 className="w-3 h-3 animate-spin" />}
          <span>{interpreting ? 'Interpreting...' : 'Interpret Session'}</span>
        </button>
      </div>
    </div>
  );
};
