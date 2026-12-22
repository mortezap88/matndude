import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { LearnerStore, QuestionItem, QuestionStage } from '../../shared/types';
import {
  formatDurationUntil,
  getQuestionStage,
  getQuestionStageMeta,
  isQuestionDue,
  QUESTION_STAGES,
} from '../../shared/spacedRepetition';
import { detectTextDirection } from '../../shared/learnerLogic';
import { api } from '../api';
import { BidiText } from './BidiText';
import { compareByLastModifiedAsc, formatItemTimestamp } from '../utils/timestamps';

interface ManageQuestionsViewProps {
  store: LearnerStore;
  now: Date;
  onBack: () => void;
  onCreate: (input: {
    prompt: string;
    answer: string;
    hint?: string;
    tags: string[];
  }) => Promise<void>;
  onUpdate: (
    id: number,
    patch: {
      prompt: string;
      answer: string;
      hint?: string;
      tags: string[];
    },
  ) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}

export const ManageQuestionsView: React.FC<ManageQuestionsViewProps> = ({
  store,
  now,
  onBack,
  onCreate,
  onUpdate,
  onDelete,
}) => {
  const [search, setSearch] = useState('');
  const [selectedStage, setSelectedStage] = useState<QuestionStage | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');

  // Decision 2 semantic search state (zero output tokens, ranked by meaning)
  const [semanticQuery, setSemanticQuery] = useState<string | null>(null);
  const [semanticScores, setSemanticScores] = useState<Map<number, number> | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchReqIdRef = useRef(0);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollBottomRef = useRef(true);

  // Create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newPrompt, setNewPrompt] = useState('');
  const [newAnswer, setNewAnswer] = useState('');
  const [newHint, setNewHint] = useState('');
  const [newTagsRaw, setNewTagsRaw] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [editAnswer, setEditAnswer] = useState('');
  const [editHint, setEditHint] = useState('');
  const [editTagsRaw, setEditTagsRaw] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline delete confirm (2-click safeguard)
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  const stageCounts = useMemo(() => {
    const counts = new Map<QuestionStage, number>();
    for (const q of store.questions) {
      const stage = getQuestionStage(q);
      counts.set(stage, (counts.get(stage) ?? 0) + 1);
    }
    return counts;
  }, [store.questions]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const q of store.questions) {
      if (selectedStage !== 'all' && getQuestionStage(q) !== selectedStage) continue;
      for (const tag of q.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [store.questions, selectedStage]);

  const clearSemanticSearch = () => {
    searchReqIdRef.current += 1;
    setSearch('');
    setSemanticQuery(null);
    setSemanticScores(null);
    setSearchError(null);
    setSearching(false);
    shouldScrollBottomRef.current = true;
  };

  const handleSemanticSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = search.trim();
    if (!q) {
      clearSemanticSearch();
      return;
    }

    const reqId = ++searchReqIdRef.current;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await api.searchQuestionsSemantic(q);
      if (searchReqIdRef.current !== reqId) return;
      const scores = new Map<number, number>();
      for (const match of res.matches) {
        scores.set(match.id, match.score);
      }
      setSemanticQuery(q);
      setSemanticScores(scores);
    } catch (err: unknown) {
      if (searchReqIdRef.current !== reqId) return;
      setSemanticQuery(null);
      setSemanticScores(null);
      setSearchError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      if (searchReqIdRef.current === reqId) {
        setSearching(false);
      }
    }
  };

  const filteredQuestions = useMemo(() => {
    const items = store.questions.filter((q) => {
      if (selectedStage !== 'all' && getQuestionStage(q) !== selectedStage) return false;
      if (selectedTag !== 'all' && !q.tags.includes(selectedTag)) return false;
      if (semanticScores !== null && !semanticScores.has(q.id)) return false;
      return true;
    });
    if (semanticScores !== null) {
      return items.sort(
        (a, b) =>
          (semanticScores.get(b.id) ?? 0) - (semanticScores.get(a.id) ?? 0) ||
          compareByLastModifiedAsc(b, a),
      );
    }
    return items.sort(compareByLastModifiedAsc);
  }, [store.questions, selectedStage, selectedTag, semanticScores]);

  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    if (semanticScores !== null) {
      el.scrollTop = 0;
      return;
    }
    if (shouldScrollBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      shouldScrollBottomRef.current = false;
    }
  }, [filteredQuestions.length, semanticScores]);

  const parseTags = (raw: string) =>
    raw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = newPrompt.trim();
    const answer = newAnswer.trim();
    if (!prompt || !answer) return;
    setCreateError(null);
    setCreating(true);
    try {
      await onCreate({
        prompt,
        answer,
        hint: newHint.trim() || undefined,
        tags: parseTags(newTagsRaw),
      });
      setShowCreateForm(false);
      setNewPrompt('');
      setNewAnswer('');
      setNewHint('');
      setNewTagsRaw('');
      shouldScrollBottomRef.current = true;
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create question.');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (q: QuestionItem) => {
    setConfirmDeleteId(null);
    setEditingId(q.id);
    setEditPrompt(q.prompt);
    setEditAnswer(q.answer);
    setEditHint(q.hint ?? '');
    setEditTagsRaw(q.tags.join(', '));
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent, id: number) => {
    e.preventDefault();
    const prompt = editPrompt.trim();
    const answer = editAnswer.trim();
    if (!prompt || !answer) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      await onUpdate(id, {
        prompt,
        answer,
        hint: editHint.trim(),
        tags: parseTags(editTagsRaw),
      });
      setEditingId(null);
      shouldScrollBottomRef.current = true;
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : 'Failed to update question.');
    } finally {
      setSavingEdit(false);
    }
  };

  const requestDelete = (id: number) => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmDeleteId(id);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId((prev) => (prev === id ? null : prev));
      confirmTimerRef.current = null;
    }, 4000);
  };

  const cancelDelete = () => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmDeleteId(null);
  };

  const confirmDelete = async (id: number) => {
    cancelDelete();
    setDeletingId(id);
    try {
      await onDelete(id);
      if (editingId === id) {
        setEditingId(null);
      }
    } finally {
      setDeletingId((prev) => (prev === id ? null : prev));
    }
  };

  const hasActiveFilter = selectedStage !== 'all' || selectedTag !== 'all' || semanticQuery !== null;

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden px-5 md:px-10 pt-16 lg:pt-8">
      {/* Pinned Header + Search + Filters */}
      <div className="w-full max-w-4xl mx-auto shrink-0 space-y-5 pb-4">
        {/* Header */}
        <div className="space-y-4 border-b border-neutral-200 dark:border-neutral-800 pb-4">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:text-black dark:hover:text-white transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Question List</span>
              </button>
              <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                Manage Questions
              </h1>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Browse, search by meaning, edit, or delete any saved card ({store.questions.length} total).
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setCreateError(null);
                setShowCreateForm((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Question</span>
            </button>
          </div>
        </div>

        {/* Create Form */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateSubmit}
            className="p-5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] space-y-4"
          >
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              New Question
            </h2>
            <div>
              <label htmlFor="new-q-prompt" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Question
              </label>
              <textarea
                id="new-q-prompt"
                required
                rows={2}
                dir={detectTextDirection(newPrompt)}
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                placeholder="Write the question prompt..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
              />
            </div>
            <div>
              <label htmlFor="new-q-answer" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Answer
              </label>
              <textarea
                id="new-q-answer"
                required
                rows={3}
                dir={detectTextDirection(newAnswer)}
                value={newAnswer}
                onChange={(e) => setNewAnswer(e.target.value)}
                placeholder="Write the expected answer..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="new-q-hint" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  Hint (optional)
                </label>
                <input
                  id="new-q-hint"
                  dir={detectTextDirection(newHint)}
                  value={newHint}
                  onChange={(e) => setNewHint(e.target.value)}
                  placeholder="Optional recall hint..."
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                />
              </div>
              <div>
                <label htmlFor="new-q-tags" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  Tags (optional, comma-separated)
                </label>
                <input
                  id="new-q-tags"
                  value={newTagsRaw}
                  onChange={(e) => setNewTagsRaw(e.target.value)}
                  placeholder="e.g. rf, display, backlight"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                />
              </div>
            </div>
            {createError && (
              <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
                {createError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCreateForm(false);
                  setCreateError(null);
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || !newPrompt.trim() || !newAnswer.trim()}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
              >
                {creating ? 'Saving...' : 'Save Question'}
              </button>
            </div>
          </form>
        )}

        {/* Semantic Search (Decision 2) & Stage / Tag Filters */}
        <div className="space-y-2.5">
          <form onSubmit={handleSemanticSearch} className="relative flex items-center w-full">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
            <input
              type="text"
              aria-label="Semantic search questions"
              value={search}
              onChange={(e) => {
                const val = e.target.value;
                setSearch(val);
                if (!val.trim()) {
                  searchReqIdRef.current += 1;
                  setSemanticQuery(null);
                  setSemanticScores(null);
                  setSearchError(null);
                  setSearching(false);
                  shouldScrollBottomRef.current = true;
                }
              }}
              placeholder="Ask or describe the question you're looking for…"
              className="rtl-auto w-full pl-8 pr-20 py-2.5 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-400 dark:focus:border-neutral-500"
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {(search || semanticQuery) && !searching && (
                <button
                  type="button"
                  aria-label="Clear question search"
                  onClick={clearSemanticSearch}
                  className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="submit"
                disabled={searching || !search.trim()}
                className="inline-flex items-center justify-center px-3 py-1 text-[11px] font-medium rounded-md bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                {searching ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Find'}
              </button>
            </div>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by stage"
                value={selectedStage}
                onChange={(e) => {
                  setSelectedStage(e.target.value as QuestionStage | 'all');
                  setSelectedTag('all');
                }}
                className="px-3 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-800 dark:text-neutral-200"
              >
                <option value="all">All stages ({store.questions.length})</option>
                {QUESTION_STAGES.filter((st) => (stageCounts.get(st.id) ?? 0) > 0).map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label} ({stageCounts.get(st.id) ?? 0})
                  </option>
                ))}
              </select>
              {allTags.length > 0 && (
                <select
                  aria-label="Filter by tag"
                  value={selectedTag}
                  onChange={(e) => setSelectedTag(e.target.value)}
                  className="px-3 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-800 dark:text-neutral-200 max-w-[200px]"
                >
                  <option value="all">All tags ({allTags.length})</option>
                  {allTags.map(([tag, count]) => (
                    <option key={tag} value={tag}>
                      {tag} ({count})
                    </option>
                  ))}
                </select>
              )}
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    clearSemanticSearch();
                    setSelectedStage('all');
                    setSelectedTag('all');
                  }}
                  className="text-xs text-neutral-500 dark:text-neutral-400 hover:text-black dark:hover:text-white underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
            <span className="text-xs text-neutral-500 dark:text-neutral-400 tabular-nums">
              {semanticQuery ? (
                <>
                  {filteredQuestions.length} matching &ldquo;<bdi>{semanticQuery}</bdi>&rdquo;
                </>
              ) : (
                `Showing ${filteredQuestions.length} of ${store.questions.length}`
              )}
            </span>
          </div>

          {searchError && (
            <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
              {searchError}
            </p>
          )}
        </div>
      </div>
      <div className="w-full max-w-4xl mx-auto shrink-0 mt-3 border-b border-neutral-200 dark:border-neutral-800" />

      {/* Scrollable Question List (oldest at top, newest at bottom — starts at bottom) */}
      <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto pb-10">
        <div className="w-full max-w-4xl mx-auto">
        {filteredQuestions.length === 0 ? (
          <div className="py-12 text-center border-t border-neutral-200 dark:border-neutral-800">
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              {store.questions.length === 0
                ? 'No saved questions yet.'
                : semanticQuery
                  ? `No questions matched "${semanticQuery}".`
                  : 'No questions match the current filters.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border-t border-b border-neutral-200 dark:border-neutral-800">
            {filteredQuestions.map((q) => {
              const stage = getQuestionStage(q);
              const stageMeta = getQuestionStageMeta(stage);
              const due = stage !== 'mastered' && isQuestionDue(q, now);
              const waitLabel =
                stage === 'mastered' ? 'Mastered' : due ? 'due' : formatDurationUntil(q.due_at, now);
              const isEditing = editingId === q.id;
              const isConfirmingDelete = confirmDeleteId === q.id;
              const isDeleting = deletingId === q.id;

              if (isEditing) {
                return (
                  <form
                    key={q.id}
                    onSubmit={(e) => void handleEditSubmit(e, q.id)}
                    className="py-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400">
                        Editing Q#{q.id}
                      </span>
                    </div>
                    <div>
                      <label htmlFor={`edit-q-prompt-${q.id}`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Question
                      </label>
                      <textarea
                        id={`edit-q-prompt-${q.id}`}
                        required
                        rows={2}
                        dir={detectTextDirection(editPrompt)}
                        value={editPrompt}
                        onChange={(e) => setEditPrompt(e.target.value)}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                    <div>
                      <label htmlFor={`edit-q-answer-${q.id}`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Answer
                      </label>
                      <textarea
                        id={`edit-q-answer-${q.id}`}
                        required
                        rows={3}
                        dir={detectTextDirection(editAnswer)}
                        value={editAnswer}
                        onChange={(e) => setEditAnswer(e.target.value)}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor={`edit-q-hint-${q.id}`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                          Hint (optional)
                        </label>
                        <input
                          id={`edit-q-hint-${q.id}`}
                          dir={detectTextDirection(editHint)}
                          value={editHint}
                          onChange={(e) => setEditHint(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                        />
                      </div>
                      <div>
                        <label htmlFor={`edit-q-tags-${q.id}`} className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                          Tags (comma-separated)
                        </label>
                        <input
                          id={`edit-q-tags-${q.id}`}
                          value={editTagsRaw}
                          onChange={(e) => setEditTagsRaw(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm rounded-lg border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                        />
                      </div>
                    </div>
                    {editError && (
                      <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
                        {editError}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingEdit || !editPrompt.trim() || !editAnswer.trim()}
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
                      >
                        {savingEdit ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </form>
                );
              }

              return (
                <div key={q.id} className="py-4 flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <BidiText
                      text={q.prompt}
                      className="text-sm font-medium text-neutral-900 dark:text-neutral-100 leading-snug"
                    />
                    <BidiText
                      text={q.answer}
                      className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed"
                    />
                    {q.hint && (
                      <div className="flex items-baseline gap-1 text-[11px] text-neutral-500 dark:text-neutral-500">
                        <span className="shrink-0">Hint:</span>
                        <BidiText as="span" text={q.hint} className="min-w-0" />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="font-mono tabular-nums">#{q.id}</span>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setSelectedStage((prev) => (prev === stage ? 'all' : stage))}
                        className={`font-medium hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline cursor-pointer ${
                          selectedStage === stage ? 'text-black dark:text-white' : ''
                        }`}
                      >
                        {stageMeta.label}
                      </button>
                      {stage !== 'mastered' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`tabular-nums ${
                              due ? 'font-medium text-black dark:text-white' : ''
                            }`}
                          >
                            {waitLabel}
                          </span>
                        </>
                      )}
                      {(() => {
                        const tsIso = q.updated_at || q.created_at;
                        const tsLabel = formatItemTimestamp(tsIso, now);
                        if (!tsLabel) return null;
                        return (
                          <>
                            <span aria-hidden="true">·</span>
                            <time
                              dateTime={tsIso}
                              title={`Last modified: ${new Date(tsIso).toLocaleString()}`}
                              className="tabular-nums text-neutral-400 dark:text-neutral-500"
                            >
                              {tsLabel}
                            </time>
                          </>
                        );
                      })()}
                      {semanticScores?.has(q.id) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-neutral-700 dark:text-neutral-300">
                            {Math.round((semanticScores.get(q.id) ?? 0) * 100)}%
                          </span>
                        </>
                      )}
                      {q.tags.map((tag) => (
                        <span key={tag} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setSelectedTag((prev) => (prev === tag ? 'all' : tag))}
                            className={`hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline cursor-pointer ${
                              selectedTag === tag ? 'font-medium text-black dark:text-white' : ''
                            }`}
                          >
                            #{tag}
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void confirmDelete(q.id)}
                          aria-label={`Confirm delete question ${q.id}`}
                          title="Confirm delete"
                          className="p-1.5 rounded-md bg-black text-white dark:bg-white dark:text-black hover:opacity-85 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={cancelDelete}
                          aria-label={`Cancel delete question ${q.id}`}
                          title="Cancel"
                          className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => startEdit(q)}
                          aria-label={`Edit question ${q.id}`}
                          title="Edit question"
                          className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => requestDelete(q.id)}
                          aria-label={`Delete question ${q.id}`}
                          title="Delete question"
                          className="p-1.5 rounded-md text-neutral-500 hover:text-black dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                        >
                          {isDeleting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>
    </div>
  );
};
