import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { LearnerStore, StateItem, StateScope } from '../../shared/types';
import { SCOPE_META, STATE_SCOPES } from '../../shared/tagging';
import { api } from '../api';
import { SessionsView } from './SessionsView';
import { compareByLastModifiedAsc, formatItemTimestamp } from '../utils/timestamps';

interface MyStateViewProps {
  store: LearnerStore;
  interpreting: boolean;
  onInterpretNow: () => Promise<void>;
  onAcceptProposal: (sessionId: number, proposalId: string) => Promise<void>;
  onUnacceptProposal?: (sessionId: number, proposalId: string) => Promise<void>;
  onOpenQuestions: () => void;
  onCreateState: (input: {
    text: string;
    tags: string[];
    scope: StateScope;
  }) => Promise<void>;
  onUpdateState: (
    id: number,
    patch: {
      text: string;
      tags: string[];
      scope: StateScope;
    },
  ) => Promise<void>;
  onDeleteState: (id: number) => Promise<void>;
}

export const MyStateView: React.FC<MyStateViewProps> = ({
  store,
  interpreting,
  onInterpretNow,
  onAcceptProposal,
  onUnacceptProposal,
  onOpenQuestions,
  onCreateState,
  onUpdateState,
  onDeleteState,
}) => {
  const [activeTab, setActiveTab] = useState<'notes' | 'sessions'>('notes');
  const [search, setSearch] = useState('');
  const [selectedScope, setSelectedScope] = useState<StateScope | 'all'>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');

  // Decision 2 semantic search state (zero output tokens, ranked by meaning)
  const [semanticQuery, setSemanticQuery] = useState<string | null>(null);
  const [semanticScores, setSemanticScores] = useState<Map<number, number> | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchReqIdRef = useRef(0);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollBottomRef = useRef(true);

  // Simple create / edit form
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [scope, setScope] = useState<StateScope>('personal');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const scopeCounts = useMemo(() => {
    const counts = new Map<StateScope, number>();
    for (const item of store.state_items) {
      counts.set(item.scope, (counts.get(item.scope) ?? 0) + 1);
    }
    return counts;
  }, [store.state_items]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of store.state_items) {
      if (selectedScope !== 'all' && item.scope !== selectedScope) continue;
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [store.state_items, selectedScope]);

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
      const res = await api.searchStateSemantic(q);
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

  const filteredItems = useMemo(() => {
    const items = store.state_items.filter((item) => {
      if (selectedScope !== 'all' && item.scope !== selectedScope) return false;
      if (selectedTag !== 'all' && !item.tags.includes(selectedTag)) return false;
      if (semanticScores !== null && !semanticScores.has(item.id)) return false;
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
  }, [store.state_items, semanticScores, selectedScope, selectedTag]);

  useEffect(() => {
    if (activeTab !== 'notes') return;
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
  }, [activeTab, filteredItems.length, semanticScores]);

  const startNew = () => {
    setEditingId(null);
    setText('');
    setTagsRaw('');
    setScope(selectedScope !== 'all' ? selectedScope : 'personal');
    setFormError(null);
    setShowForm(true);
  };

  const startEdit = (item: StateItem) => {
    setEditingId(item.id);
    setText(item.text);
    setTagsRaw(item.tags.join(', '));
    setScope(item.scope);
    setFormError(null);
    setShowForm(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!text.trim()) return;
    const tags = tagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    setSubmitting(true);
    try {
      if (editingId !== null) {
        await onUpdateState(editingId, {
          text: text.trim(),
          tags,
          scope,
        });
      } else {
        await onCreateState({
          text: text.trim(),
          tags,
          scope,
        });
      }
      setShowForm(false);
      setEditingId(null);
      setText('');
      setTagsRaw('');
      setScope('personal');
      shouldScrollBottomRef.current = true;
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to save note.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden px-5 md:px-10 pt-16 lg:pt-8">
      <div className="w-full max-w-4xl mx-auto shrink-0 space-y-5">
        {/* Clean Header */}
        <div className="space-y-4 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                My State
              </h1>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Your permanent notes, preferences, strengths, and gaps. Decision 2 reads each note directly to judge relevance; tags are only for finding notes manually.
              </p>
            </div>
            {activeTab === 'notes' && (
              <button
                type="button"
                onClick={startNew}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Note</span>
              </button>
            )}
          </div>

          <div role="tablist" aria-label="My State sections" className="flex items-center gap-6 text-xs font-medium">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notes'}
              onClick={() => {
                shouldScrollBottomRef.current = true;
                setActiveTab('notes');
              }}
              className={`pb-2.5 border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'notes'
                  ? 'border-black text-black dark:border-white dark:text-white'
                  : 'border-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              Notes ({store.state_items.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'sessions'}
              onClick={() => setActiveTab('sessions')}
              className={`pb-2.5 border-b-2 transition-colors whitespace-nowrap ${
                activeTab === 'sessions'
                  ? 'border-black text-black dark:border-white dark:text-white'
                  : 'border-transparent text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              Sessions ({store.sessions.length})
            </button>
          </div>
        </div>
      </div>

      {activeTab === 'sessions' ? (
        <div className="flex-1 min-h-0 overflow-y-auto pt-6 pb-8">
          <div className="w-full max-w-4xl mx-auto">
            <SessionsView
              store={store}
              interpreting={interpreting}
              onInterpretNow={onInterpretNow}
              onAcceptProposal={onAcceptProposal}
              onUnacceptProposal={onUnacceptProposal}
              onOpenQuestions={onOpenQuestions}
            />
          </div>
        </div>
      ) : (
        <>
        {/* Pinned Search + Filters + Optional Form */}
        <div className="w-full max-w-4xl mx-auto shrink-0 pt-5 pb-4 space-y-4">
        {/* Minimal Create / Edit Form */}
        {showForm && (
          <form
            onSubmit={handleSubmit}
            className="p-6 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] space-y-4"
          >
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              {editingId !== null ? 'Edit Note' : 'New Note'}
            </h2>
            <div>
              <label htmlFor="state-text" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                Note
              </label>
              <textarea
                id="state-text"
                required
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Write a personal preference, strength, gap, or thought..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 rtl-auto"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="state-tags" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  Tags (optional, comma-separated — for manual lookup)
                </label>
                <input
                  id="state-tags"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  placeholder="e.g. pmic, charging, mindset"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 rtl-auto"
                />
              </div>
              <div>
                <label htmlFor="state-scope" className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                  Scope
                </label>
                <select
                  id="state-scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value as StateScope)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100"
                >
                  {STATE_SCOPES.map((sc) => (
                    <option key={sc} value={sc}>
                      {SCOPE_META[sc].label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {formError && (
              <p role="alert" className="text-xs text-neutral-800 dark:text-neutral-200">
                {formError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingId(null);
                  setFormError(null);
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-black text-white dark:bg-white dark:text-black hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50"
              >
                {submitting ? 'Saving...' : editingId !== null ? 'Save Changes' : 'Save Note'}
              </button>
            </div>
          </form>
        )}

        {/* Semantic Search (Decision 2) & Scope / Manual Tag Filters */}
        <div className="space-y-2.5">
          <form onSubmit={handleSemanticSearch} className="relative flex items-center w-full">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
            <input
              type="text"
              aria-label="Semantic search notes"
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
              placeholder="Ask or describe what you're looking for…"
              className="rtl-auto w-full pl-8 pr-20 py-2.5 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none focus:border-neutral-400 dark:focus:border-neutral-500"
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {(search || semanticQuery) && !searching && (
                <button
                  type="button"
                  aria-label="Clear search"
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
                aria-label="Filter by scope"
                value={selectedScope}
                onChange={(e) => {
                  const nextScope = e.target.value as StateScope | 'all';
                  setSelectedScope(nextScope);
                  setSelectedTag('all');
                }}
                className="px-3 py-1.5 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#171717] text-neutral-800 dark:text-neutral-200"
              >
                <option value="all">All scopes ({store.state_items.length})</option>
                {STATE_SCOPES.filter((sc) => (scopeCounts.get(sc) ?? 0) > 0).map((sc) => (
                  <option key={sc} value={sc}>
                    {SCOPE_META[sc].label} ({scopeCounts.get(sc) ?? 0})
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
            </div>
            {semanticQuery && !searchError && (
              <div className="flex items-center gap-2.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                <span>
                  {filteredItems.length} related {filteredItems.length === 1 ? 'note' : 'notes'}
                </span>
                <button
                  type="button"
                  onClick={clearSemanticSearch}
                  className="hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline cursor-pointer"
                >
                  Show all
                </button>
              </div>
            )}
          </div>
          {searchError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {searchError}
            </p>
          )}
        </div>
        </div>
        <div className="w-full max-w-4xl mx-auto shrink-0 mt-3 border-b border-neutral-200 dark:border-neutral-800" />

        {/* Scrollable Notes List (oldest at top, newest / last modified at bottom — starts at bottom) */}
        <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto pb-8">
        <div className="w-full max-w-4xl mx-auto">
        {filteredItems.length === 0 ? (
          <div className="py-12 text-center space-y-2 border border-dashed border-neutral-300 dark:border-neutral-700 rounded-xl">
            <p className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
              {store.state_items.length === 0
                ? 'No notes yet'
                : semanticQuery
                  ? 'No related notes found'
                  : 'No matching notes'}
            </p>
            {(selectedScope !== 'all' || selectedTag !== 'all' || semanticQuery) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedScope('all');
                  setSelectedTag('all');
                  clearSemanticSearch();
                }}
                className="text-xs font-medium text-black dark:text-white hover:underline cursor-pointer"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800 border-t border-b border-neutral-200 dark:border-neutral-800">
            {filteredItems.map((item) => {
              const matchScore = semanticScores?.get(item.id);
              return (
              <div key={item.id} className="py-4 flex items-start justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <p className="text-sm text-neutral-900 dark:text-neutral-100 leading-relaxed rtl-auto">
                    {item.text}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400">
                    {typeof matchScore === 'number' && (
                      <>
                        <span className="font-mono text-[11px] text-neutral-700 dark:text-neutral-300">
                          {Math.round(matchScore * 100)}% match
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedScope((prev) => (prev === item.scope ? 'all' : item.scope))
                      }
                      className={`font-medium hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline ${
                        selectedScope === item.scope ? 'text-black dark:text-white' : ''
                      }`}
                    >
                      {SCOPE_META[item.scope].label}
                    </button>
                    {(() => {
                      const tsLabel = formatItemTimestamp(item.updated_at);
                      if (!tsLabel) return null;
                      return (
                        <>
                          <span aria-hidden="true">·</span>
                          <time
                            dateTime={item.updated_at}
                            title={`Last modified: ${new Date(item.updated_at).toLocaleString()}`}
                            className="tabular-nums text-[11px] text-neutral-400 dark:text-neutral-500"
                          >
                            {tsLabel}
                          </time>
                        </>
                      );
                    })()}
                    {item.tags.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => setSelectedTag((prev) => (prev === tag ? 'all' : tag))}
                          className={`hover:text-neutral-900 dark:hover:text-neutral-100 hover:underline ${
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
                  <button
                    type="button"
                    onClick={() => startEdit(item)}
                    aria-label={`Edit note ${item.id}`}
                    className="p-1.5 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteState(item.id)}
                    aria-label={`Delete note ${item.id}`}
                    className="p-1.5 rounded-md text-neutral-500 hover:text-black dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        )}
        </div>
        </div>
        </>
        )}
    </div>
  );
};
