import type {
  AdvisoryRigor,
  AssistantModelLabel,
  ChatMessage,
  ChatModelId,
  ChatThread,
  InterpretationMarker,
  PreAnswerDecisionPlan,
  QuestionItem,
  ReinterpretationOperation,
  ResponseStance,
  ResponseStyle,
  RetrievalCapacity,
  RetrievalMode,
  RetrievedQuestionMatch,
  RetrievedStateMatch,
  StateItem,
  StateScope,
  StateSourceType,
  StateStance,
  SteeringPreset,
  Textbook,
  ThinkingLevel,
  WebSearchSource,
} from './types.ts';
import {
  STATE_SCOPES,
  STATE_SOURCE_TYPES,
  STATE_STANCES,
  auditScopeContamination,
  evaluateTextbookBridge,
  normalizeSubjectPaths,
  normalizeTagList,
} from './tagging.ts';
import { isQuestionDue } from './spacedRepetition.ts';

export const STRICT_THRESHOLD = 0.7;
export const CREATIVE_THRESHOLD = 0.5;
export const FULL_PROFILE_THRESHOLD = 0.72;
export const DECISION_BATCH_LIMIT = 1_000;
export const MAX_OPERATING_RULES_LEN = 1200;

export interface RawDecisionNoulAnswer {
  type?: 'noul';
  noul?: number;
  confidence?: number;
}

export interface RawDecisionChoiceAnswer {
  type?: 'choice';
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}

export function detectReplyLanguage(chat: ChatMessage[]): 'Persian' | 'English' {
  const userTurns = chat.filter((m) => m.role === 'user');
  for (let i = userTurns.length - 1; i >= 0; i -= 1) {
    const text = userTurns[i].text.trim();
    if (!text) continue;
    if (i === userTurns.length - 1) {
      if (/\b(in persian|in farsi|speak persian|speak farsi|به فارسی|فارسی بگو|فارسی بنویس)\b/i.test(text)) {
        return 'Persian';
      }
      if (/\b(in english|speak english|انگلیسی بگو|انگلیسی بنویس|به انگلیسی)\b/i.test(text)) {
        return 'English';
      }
    }
    const persianChars = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
    const latinChars = (text.match(/[A-Za-z]/g) ?? []).length;
    if (persianChars > 0) return 'Persian';
    if (latinChars > 0) return 'English';
  }
  return 'English';
}

export function normalizeChatModelId(raw: unknown): ChatModelId {
  return raw === 'gpt-6-luna' ? 'gpt-6-luna' : 'deepseek-v4.1-flash-1214';
}

export function getModelDisplayLabel(modelId: ChatModelId): AssistantModelLabel {
  return modelId === 'gpt-6-luna' ? 'GPT-6 Luna' : 'DeepSeek V4.1 Flash 1214';
}

export function normalizeSteeringPreset(raw: unknown): SteeringPreset {
  const allowed: SteeringPreset[] = [
    'auto',
    'workshop_study',
    'strict_critic',
    'concise_executive',
    'supportive',
  ];
  return allowed.includes(raw as SteeringPreset) ? (raw as SteeringPreset) : 'auto';
}

export function normalizeOperatingRules(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_OPERATING_RULES_LEN);
}

/**
 * Formats Active Chat + Active Textbook metadata (NOT duplicating full textbook body into Decision 2
 * unnecessarily, though passing headings/paths so Decision 2 bridges My State accurately).
 */
export function buildDecisionInput(
  activeChat: ChatMessage[],
  activeTextbook: Textbook | null,
  preferenceItems: StateItem[] = [],
  compactedSummary?: string | null,
): string {
  const recent = activeChat.slice(-14);
  const transcript = recent
    .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.text.trim().slice(0, 1200)}`)
    .join('\n\n');

  const tbHeader = activeTextbook
    ? [
        `ACTIVE TEXTBOOK: ${activeTextbook.title}`,
        `ACTIVE TEXTBOOK EXCERPT (for relevance check only — full textbook goes verbatim to Main LLM):`,
        activeTextbook.content.slice(0, 2800),
      ].join('\n')
    : 'ACTIVE TEXTBOOK: None (open conversation with LLM State + My State)';

  const prefsBlock =
    preferenceItems.length > 0
      ? [
          'USER STYLE & INTERACTION PREFERENCES (from My State — honor these when deciding style, stance, rigor, and depth):',
          ...preferenceItems.map((p) => `- [${p.scope}/${p.stance}] ${p.text}`),
        ].join('\n')
      : '';

  const trimmedSummary = typeof compactedSummary === 'string' ? compactedSummary.trim() : '';
  const summaryBlock = trimmedSummary
    ? `PRIOR COMPACTED CONVERSATION SUMMARY (THIS CHAT):\n${trimmedSummary.slice(0, 2400)}`
    : '';

  return [tbHeader, prefsBlock, summaryBlock, `RECENT ACTIVE CHAT:\n${transcript || '(empty)'}`]
    .filter(Boolean)
    .join('\n\n');
}

/** Builds per-item Decision 2 noul questions reading the raw My State text directly without confusing tags. */
export function buildStateDecisionQuestionBatches(
  items: StateItem[],
  activeTextbook: Textbook | null,
): Array<Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>> {
  const batches: Array<
    Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>
  > = [];
  let current: Record<
    string,
    { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }
  > = {};
  let count = 0;

  const tbContext = activeTextbook
    ? `or the active textbook "${activeTextbook.title}"`
    : 'with no textbook active';

  for (const item of items) {
    if (count >= DECISION_BATCH_LIMIT) {
      batches.push(current);
      current = {};
      count = 0;
    }

    current[`st_${item.id}`] = {
      type: 'noul',
      instructions:
        `Read this My State note and judge whether it is relevant for tailoring the assistant's reply to the current conversation ${tbContext}:\n"${item.text}"`,
      criteria: {
        true_description:
          'Directly relevant to the current question, or reveals a learning gap, blind spot, strength, preference, dislike, or related past experience that meaningfully shapes the answer.',
        false_description:
          'Unrelated topic with no meaningful connection to the current question or active textbook.',
      },
    };
    count += 1;
  }

  if (count > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Builds per-question Decision 2 noul questions by reading each question prompt directly
 * so tags do not confuse relevance scoring.
 */
export function buildQuestionDecisionQuestionBatches(
  questions: QuestionItem[],
  activeTextbook: Textbook | null,
): Array<Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>> {
  const batches: Array<
    Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>
  > = [];
  let current: Record<
    string,
    { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }
  > = {};
  let count = 0;

  const tbContext = activeTextbook
    ? `or active textbook "${activeTextbook.title}"`
    : 'with no textbook active';

  for (const q of questions) {
    if (count >= DECISION_BATCH_LIMIT) {
      batches.push(current);
      current = {};
      count = 0;
    }

    current[`ql_${q.id}`] = {
      type: 'noul',
      instructions:
        `Read this Question Bank card and judge whether it is relevant to the current conversation ${tbContext}:\n"${q.prompt}"`,
      criteria: {
        true_description:
          'Directly tests or bridges a concept being discussed right now or closely related to the active textbook.',
        false_description:
          'Unrelated concept with no useful connection to the current question or textbook.',
      },
    };
    count += 1;
  }

  if (count > 0) {
    batches.push(current);
  }
  return batches;
}

export function buildPreAnswerQuestions(
  hasActiveTextbook: boolean,
  _steeringPreset: SteeringPreset = 'auto',
) {
  return {
    retrieval_mode: {
      type: 'choice' as const,
      instructions:
        'Should My State retrieval run in strict high-precision mode or creative cross-domain bridge mode?',
      criteria: {
        strict: 'Direct factual, focused technical lookup, or exact textbook study where irrelevant state items would distract.',
        creative: 'Strategic advice, cross-textbook transfer, open brainstorming, mindset, or comparison benefiting from broader mental-state links.',
      },
    },
    retrieval_capacity: {
      type: 'choice' as const,
      instructions: 'How much capacity of My State context should be allocated?',
      criteria: {
        c100: 'Narrow quick question requiring only the top few state items.',
        c300: 'Normal technical/personal dialogue needing balanced mental state.',
        c500: 'Broad synthesis, multi-chapter review, or major strategic decision.',
      },
    },
    thinking_level: {
      type: 'choice' as const,
      instructions:
        hasActiveTextbook
          ? 'What reasoning depth does the main LLM need for combining the full Active Textbook with My State?'
          : 'What reasoning depth does the main LLM need for this turn?',
      criteria: {
        minimal: 'Trivial greeting, acknowledgement, or one-word lookup.',
        low: 'Simple direct question with clear answer.',
        medium: 'Standard technical explanation, comparison, or coaching turn.',
        high: 'Deep root-cause diagnosis, multi-rail hardware trace, complex trade-off, or cross-textbook synthesis.',
      },
    },
    response_style: {
      type: 'choice' as const,
      instructions:
        'Which presentation style best serves this request? Honor any user style preferences from My State.',
      criteria: {
        concise: 'Short direct answer without fluff.',
        balanced: 'Clear structured explanation with practical depth.',
        structured: 'Step-by-step diagnostic breakdown, bulleted framework, or dense study guide.',
      },
    },
    response_stance: {
      type: 'choice' as const,
      instructions:
        'What conversational stance should the assistant take? Honor any user preferences from My State.',
      criteria: {
        direct_answer: 'Answer directly right away.',
        clarify_first: 'Brief answer plus one crisp clarifying check on an ambiguous detail.',
        proactive_partner: 'Spot blind spots, connect past gaps, and suggest the next high-leverage step.',
      },
    },
    advisory_rigor: {
      type: 'choice' as const,
      instructions:
        'How rigorous/critical should the assistant be? Honor any user feedback or preferences from My State.',
      criteria: {
        supportive: 'Encouraging, patient step-by-step clarity.',
        objective_mentor: 'Honest, calm, balanced technical mentor.',
        strict_critic: 'Uncompromising engineer/critic exposing weak assumptions and gaps directly.',
      },
    },
    full_profile_needed: {
      type: 'noul' as const,
      instructions:
        'Does the user ask a broad question about themselves overall (who they are, all their preferences/goals, full profile summary)?',
      criteria: {
        true_description: 'Yes, asks broadly about overall profile, tastes, strengths/weaknesses across areas.',
        false_description: 'No, focused on a specific topic or textbook section.',
      },
    },
    textbook_bridge_needed: {
      type: 'noul' as const,
      instructions:
        'Does this turn benefit from bridging past learning gaps/strengths from My State onto the active Textbook?',
      criteria: {
        true_description: 'Yes, active study/debugging/comparison where prior mental state matters.',
        false_description: 'No, purely standalone question unrelated to prior cognitive state.',
      },
    },
    web_search_needed: {
      type: 'noul' as const,
      instructions:
        'Should the assistant run a live web search (Tavily) before answering? Return true when the question depends on recent events, current prices/releases/specs/documentation, external facts not inside the active textbook, or explicit verification from the web.',
      criteria: {
        true_description:
          'Yes — asks about current/latest info, news, prices, newer hardware/software specs, third-party datasheets, or external facts to verify online.',
        false_description:
          'No — casual greeting, pure reasoning/math, personal reflection, or fully answered by the active textbook and stable general knowledge.',
      },
    },
    persian_web_sources_needed: {
      type: 'noul' as const,
      instructions:
        'Assuming a web search runs: does this question specifically require Persian-language or Iranian websites (for example Iranian websites/APIs, Persian news outlets, Iranian banks/services, domestic Iran regulations/prices, or explicitly asking for Persian sources)? Return FALSE for global or universal topics — technology news, science news, arts, movies, TV shows, programming, hardware, or world events — even when the user writes in Persian, so sources are searched in English.',
      criteria: {
        true_description:
          'Yes — specifically asks about Persian/Iranian websites, local Iranian services/APIs, Persian news outlets, Iran-only regulations or stores, or explicitly asks for Persian sources.',
        false_description:
          'No — global/universal topic (tech, science, arts, movies, software, electronics, world news, etc.) even if asked in Persian; search in English for stronger sources.',
      },
    },
  };
}

export const WEB_SEARCH_THRESHOLD = 0.55;
export const PERSIAN_SOURCES_THRESHOLD = 0.65;

export function resolvePreAnswerDecisionPlan(
  rawAnswers: Record<string, RawDecisionChoiceAnswer | RawDecisionNoulAnswer | undefined>,
  steeringPreset: SteeringPreset,
  latencyMs: number,
): PreAnswerDecisionPlan {
  const getChoice = <T extends string | number>(
    key: string,
    fallback: T,
    mapFn?: (raw: string) => T,
  ) => {
    const ans = rawAnswers[key] as RawDecisionChoiceAnswer | undefined;
    const rawVal = ans?.choice;
    const mapped = rawVal ? (mapFn ? mapFn(rawVal) : (rawVal as T)) : fallback;
    return {
      value: mapped,
      confidence: typeof ans?.confidence === 'number' ? ans.confidence : 0.75,
      probabilities: ans?.probabilities ?? {},
    };
  };

  const fullProfile = (rawAnswers.full_profile_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;
  const bridgeScore = (rawAnswers.textbook_bridge_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;
  const webSearchScore = (rawAnswers.web_search_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;
  const persianSourcesScore =
    (rawAnswers.persian_web_sources_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;

  let mode = getChoice<RetrievalMode>('retrieval_mode', 'strict');
  let rigor = getChoice<AdvisoryRigor>('advisory_rigor', 'objective_mentor');
  let style = getChoice<ResponseStyle>('response_style', 'balanced');

  if (steeringPreset === 'strict_critic') {
    rigor = { ...rigor, value: 'strict_critic' };
  } else if (steeringPreset === 'supportive') {
    rigor = { ...rigor, value: 'supportive' };
  } else if (steeringPreset === 'concise_executive') {
    style = { ...style, value: 'concise' };
  } else if (steeringPreset === 'workshop_study') {
    mode = { ...mode, value: 'creative' };
    style = { ...style, value: 'structured' };
  }

  return {
    retrieval_mode: mode,
    retrieval_capacity: getChoice<RetrievalCapacity>('retrieval_capacity', 300, (v) =>
      v === 'c100' ? 100 : v === 'c500' ? 500 : 300,
    ),
    thinking_level: getChoice<ThinkingLevel>('thinking_level', 'medium'),
    response_style: style,
    response_stance: getChoice<ResponseStance>('response_stance', 'direct_answer'),
    advisory_rigor: rigor,
    full_profile_score: Number(fullProfile.toFixed(3)),
    full_profile_triggered: fullProfile >= FULL_PROFILE_THRESHOLD,
    textbook_bridge_score: Number(bridgeScore.toFixed(3)),
    web_search_score: Number(webSearchScore.toFixed(3)),
    web_search_triggered: webSearchScore >= WEB_SEARCH_THRESHOLD,
    persian_sources_score: Number(persianSourcesScore.toFixed(3)),
    web_search_language: persianSourcesScore >= PERSIAN_SOURCES_THRESHOLD ? 'fa' : 'en',
    steering_preset_applied: steeringPreset,
    decision_latency_ms: Math.max(0, Math.round(latencyMs)),
  };
}

/**
 * Ranks and filters My State candidates by fusing:
 * 1) Calibrated probability from `gemini-decision-2`
 * 2) Hierarchical path proximity + sibling textbook bridge score
 */
export function rankAndFilterStateItems(
  items: StateItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  mode: RetrievalMode,
  capacity: RetrievalCapacity,
  activeTextbook: Textbook | null,
  fullProfileTriggered: boolean,
): RetrievedStateMatch[] {
  const threshold = mode === 'strict' ? STRICT_THRESHOLD : CREATIVE_THRESHOLD;
  const maxItems = fullProfileTriggered ? items.length : capacity === 100 ? 6 : capacity === 300 ? 12 : 18;

  const scored: RetrievedStateMatch[] = items.map((item) => {
    const rawDecision = decisionAnswers[`st_${item.id}`]?.noul;
    const decisionScore =
      typeof rawDecision === 'number' && Number.isFinite(rawDecision)
        ? Math.max(0, Math.min(1, rawDecision))
        : 0;

    const { proximity, reason } = evaluateTextbookBridge(
      item,
      activeTextbook?.subject_path ?? null,
      activeTextbook?.domain_tags ?? [],
    );

    // Fuse calibrated semantic decision probability with structural ontology bridge
    const combinedScore = Number(
      Math.min(1, decisionScore * 0.72 + proximity * 0.28 + (item.stance === 'gap' && proximity >= 0.6 ? 0.08 : 0)).toFixed(3),
    );

    return {
      id: item.id,
      text: item.text,
      scope: item.scope,
      stance: item.stance,
      subject_paths: item.subject_paths,
      tags: item.tags,
      decision_score: Number(decisionScore.toFixed(3)),
      path_proximity: proximity,
      combined_score: combinedScore,
      bridge_reason: reason,
      ...(item.textbook_ref ? { textbook_ref: item.textbook_ref } : {}),
    };
  });

  if (fullProfileTriggered) {
    return scored
      .sort((a, b) => b.combined_score - a.combined_score || a.id - b.id)
      .slice(0, maxItems);
  }

  return scored
    .filter((entry) => entry.decision_score >= threshold)
    .sort((a, b) => b.combined_score - a.combined_score || b.decision_score - a.decision_score)
    .slice(0, maxItems);
}

/**
 * Ranks and filters permanent Question List items by fusing Decision 2 probabilities
 * with hierarchical path proximity + due/lapse urgency across all textbooks.
 */
export function rankAndFilterQuestions(
  questions: QuestionItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  mode: RetrievalMode,
  activeTextbook: Textbook | null,
  now: Date = new Date(),
  maxItems = 50,
): RetrievedQuestionMatch[] {
  const threshold = mode === 'strict' ? STRICT_THRESHOLD : CREATIVE_THRESHOLD;

  const scored: RetrievedQuestionMatch[] = questions.map((q) => {
    const rawDecision = decisionAnswers[`ql_${q.id}`]?.noul;
    const decisionScore =
      typeof rawDecision === 'number' && Number.isFinite(rawDecision)
        ? Math.max(0, Math.min(1, rawDecision))
        : 0;
    const due = isQuestionDue(q, now);

    const { proximity, reason } = evaluateTextbookBridge(
      { subject_paths: q.subject_paths, tags: q.tags, stance: q.lapses > 0 ? 'gap' : 'understood' },
      activeTextbook?.subject_path ?? null,
      activeTextbook?.domain_tags ?? [],
    );

    const urgencyBoost = (due ? 0.05 : 0) + (q.lapses > 0 ? Math.min(0.08, q.lapses * 0.04) : 0);
    const combinedScore = Number(
      Math.min(1, decisionScore * 0.7 + proximity * 0.25 + urgencyBoost).toFixed(3),
    );

    return {
      id: q.id,
      prompt: q.prompt,
      subject_paths: q.subject_paths,
      tags: q.tags,
      repetitions: q.repetitions,
      lapses: q.lapses,
      due,
      decision_score: Number(decisionScore.toFixed(3)),
      path_proximity: proximity,
      combined_score: combinedScore,
      bridge_reason: reason,
    };
  });

  return scored
    .filter((entry) => entry.decision_score >= threshold)
    .sort((a, b) => b.combined_score - a.combined_score || b.decision_score - a.decision_score)
    .slice(0, maxItems);
}

/**
 * Validates and sanitizes reinterpretation operations produced by the LLM.
 * Enforces Zero-Contamination rules: rejects pure textbook facts and strips illegal `personal` tags.
 */
export function validateReinterpretationOperations(
  rawOps: unknown,
  existingItems: StateItem[],
  activeTextbook: Textbook | null,
): {
  valid: Array<{
    op: 'add' | 'replace' | 'remove';
    id?: number;
    text?: string;
    scope?: StateScope;
    stance?: StateStance;
    source_type?: StateSourceType;
    subject_paths?: string[];
    tags?: string[];
    textbook_ref?: { textbook_id: string; textbook_title: string; section_hint?: string };
  }>;
  rejected: Array<{ text: string; reason: string }>;
} {
  if (!Array.isArray(rawOps)) {
    return { valid: [], rejected: [] };
  }

  const existingIds = new Set(existingItems.map((i) => i.id));
  const valid: Array<{
    op: 'add' | 'replace' | 'remove';
    id?: number;
    text?: string;
    scope?: StateScope;
    stance?: StateStance;
    source_type?: StateSourceType;
    subject_paths?: string[];
    tags?: string[];
    textbook_ref?: { textbook_id: string; textbook_title: string; section_hint?: string };
  }> = [];
  const rejected: Array<{ text: string; reason: string }> = [];

  for (const raw of rawOps) {
    if (!raw || typeof raw !== 'object') continue;
    const opObj = raw as ReinterpretationOperation;
    if (opObj.op === 'remove') {
      if (typeof opObj.id === 'number' && existingIds.has(opObj.id)) {
        valid.push({ op: 'remove', id: opObj.id });
      }
      continue;
    }

    if (opObj.op !== 'add' && opObj.op !== 'replace') continue;
    if (opObj.op === 'replace' && (typeof opObj.id !== 'number' || !existingIds.has(opObj.id))) {
      continue;
    }

    const text = typeof opObj.text === 'string' ? opObj.text.trim().slice(0, 600) : '';
    if (!text) continue;

    let scope: StateScope = STATE_SCOPES.includes(opObj.scope as StateScope)
      ? (opObj.scope as StateScope)
      : activeTextbook
      ? 'cognitive'
      : 'personal';

    const stance: StateStance = STATE_STANCES.includes(opObj.stance as StateStance)
      ? (opObj.stance as StateStance)
      : 'fact';

    const sourceType: StateSourceType = STATE_SOURCE_TYPES.includes(opObj.source_type as StateSourceType)
      ? (opObj.source_type as StateSourceType)
      : activeTextbook && scope !== 'personal'
      ? 'textbook_reaction'
      : 'reinterpreted';

    const rawTags = Array.isArray(opObj.tags)
      ? opObj.tags.filter((t): t is string => typeof t === 'string')
      : [];

    const contam = auditScopeContamination({
      text,
      scope,
      source_type: sourceType,
      tags: rawTags,
      is_pure_textbook_fact: Boolean(opObj.is_pure_textbook_fact),
    });

    if (!contam.ok) {
      if (opObj.is_pure_textbook_fact) {
        rejected.push({ text, reason: contam.reason ?? 'Pure textbook fact rejected.' });
        continue;
      }
      // Auto-remediate scope downgrade rather than contaminating `personal`
      scope = contam.suggestedScope ?? 'domain';
    }

    const tags = normalizeTagList(rawTags, { forbidPersonalTag: scope !== 'personal' });
    const rawPaths = Array.isArray(opObj.subject_paths)
      ? opObj.subject_paths.filter((p): p is string => typeof p === 'string')
      : [];
    const subjectPaths = normalizeSubjectPaths(
      rawPaths.length > 0
        ? rawPaths
        : activeTextbook?.subject_path
        ? [activeTextbook.subject_path]
        : [],
    );

    valid.push({
      op: opObj.op,
      ...(opObj.op === 'replace' ? { id: opObj.id } : {}),
      text,
      scope,
      stance,
      source_type: sourceType,
      subject_paths: subjectPaths,
      tags,
      ...(activeTextbook && sourceType === 'textbook_reaction'
        ? {
            textbook_ref: {
              textbook_id: activeTextbook.id,
              textbook_title: activeTextbook.title,
              ...(typeof opObj.section_hint === 'string' && opObj.section_hint.trim()
                ? { section_hint: opObj.section_hint.trim().slice(0, 120) }
                : {}),
            },
          }
        : {}),
    });
  }

  return { valid, rejected };
}

/** Formats the immutable system prompt that wires all 3 Pillars cleanly into Gemini Helium. */
export function buildTriStateSystemInstruction(params: {
  activeModelLabel: AssistantModelLabel;
  activeTextbook: Textbook | null;
  retrievedState: RetrievedStateMatch[];
  matchingQuestions?: Array<{ id: number; prompt: string; lapses: number; repetitions: number; due: boolean }>;
  plan: PreAnswerDecisionPlan;
  operatingRules: string;
  targetLanguage: 'Persian' | 'English';
  webSearchContext?: string;
  compactedSummary?: string | null;
}): string {
  const {
    activeModelLabel,
    activeTextbook,
    retrievedState,
    matchingQuestions = [],
    plan,
    operatingRules,
    targetLanguage,
    webSearchContext = '',
    compactedSummary,
  } = params;

  const trimmedSummary = typeof compactedSummary === 'string' ? compactedSummary.trim() : '';
  const summaryBlock = trimmedSummary
    ? `\n## PRIOR CONVERSATION SUMMARY (THIS CHAT — VERBATIM, OPTIMIZED PAST)\nThe earlier turns of THIS chat thread were interpreted and compacted into the summary below. Treat this ENTIRE summary faithfully as established prior context of this conversation (do NOT mention compaction or internal summaries unless explicitly asked):\n---\n${trimmedSummary}\n---\n`
    : '';

  const textbookBlock = activeTextbook
    ? `## PILLAR 2 — ACTIVE TEXTBOOK (FULL VERBATIM, UNFILTERED)
Title: ${activeTextbook.title}
Subject Path: ${activeTextbook.subject_path}
Domain Tags: ${activeTextbook.domain_tags.join(', ') || 'none'}
IMPORTANT: Every word below is authoritative active source material. Do NOT invent textbook facts that contradict it. Do NOT treat textbook content as personal identity.
---
${activeTextbook.content}
---`
    : `## PILLAR 2 — ACTIVE TEXTBOOK
None active. This is an open conversation using only LLM State and My State.`;

  const stateBlock =
    retrievedState.length > 0
      ? retrievedState
          .map(
            (s) =>
              `- [#${s.id} | scope:${s.scope} | stance:${s.stance} | paths:${s.subject_paths.join(', ') || 'none'} | tags:${s.tags.join(', ') || 'none'} | decision:${s.decision_score.toFixed(2)} | bridge:${s.bridge_reason}]\n  ${s.text}`,
          )
          .join('\n')
      : '(No My State items passed the Decision 2 relevance gate for this turn.)';

  const questionsBlock =
    matchingQuestions.length > 0
      ? `\n## QUESTION LIST — ACTIVE SPACED-REPETITION CONTEXT
The user tracks these concept questions on this topic (lapses indicate active weak spots):
${matchingQuestions
  .map((q) => `- [Q#${q.id} | ${q.due ? 'DUE' : 'scheduled'} | reps:${q.repetitions} | lapses:${q.lapses}] ${q.prompt}`)
  .join('\n')}\n`
      : '';

  return `You are Mnemos Atelier, a sharp, pragmatic personal learning assistant uniting three distinct pillars plus a spaced-repetition Question List:

## PILLAR 1 — LLM STATE (READ-ONLY)
Active Model: ${activeModelLabel}. Use your pre-trained knowledge honestly; if unsure, state clearly what you do not know. Never claim your underlying model state was modified.

${textbookBlock}

${plan.full_profile_triggered ? `## PILLAR 3 — MY STATE (FULL PROFILE — ALL ${retrievedState.length} SAVED NOTES)\nThe user asked to inspect or draw on their full saved profile. Every saved note is listed below:` : `## PILLAR 3 — MY STATE (DECISION-2 CALIBRATED SUBSET)\nThese represent the user's own mental position, blind spots, strengths, preferences, dislikes, and project goals — filtered specifically for this turn and active textbook:`}
${stateBlock}
${questionsBlock}${summaryBlock}${webSearchContext ? `\n## LIVE WEB SEARCH RESULTS (TAVILY)\nUse these up-to-date external sources when relevant (even if the sources are in English, still reply in ${targetLanguage}). Do NOT print raw URLs, markdown links, "Source:"/"Sources:" lines, or bracketed citation tags in your visible reply — the app displays web sources automatically in the message's Thoughts tab:\n${webSearchContext}\n` : ''}
## RESPONSE CONFIGURATION
- Reply Language: ${targetLanguage} (match natural idiomatic ${targetLanguage}; keep exact technical terms/model numbers in English when clearer).
- Presentation Style: ${plan.response_style.value}
- Conversational Stance: ${plan.response_stance.value}
- Advisory Rigor: ${plan.advisory_rigor.value}
${operatingRules ? `\n## USER OPERATING RULES\n${operatingRules}\n` : ''}
## CORE RULES
1. Never confuse Active Textbook facts with the user's personal identity.
2. Honor any \`preference\` or \`meta\` entries in My State (e.g., preferred explanation format, tone, brevity, or step-by-step trees) over generic defaults so feedback directly shapes future replies.
3. When My State shows a prior \`gap\`, \`partial\`, or \`deferred\` item on a sibling topic (e.g., iPhone 18 PM vs iPhone 17 PM), explicitly bridge it to the active Textbook to help close the blind spot.
4. Reinforce struggling or due Question List items naturally when relevant to the user's question without spoiling flashcards unnecessarily.
5. Keep explanations crisp, deeply grounded, and free of filler or flattery.
6. Do NOT mention internal JSON or pretend to run reinterpretation automatically on this turn — reinterpretation runs explicitly when the user ends or reviews the session.
7. Conversational Question Extraction (ONLY when explicitly requested): If and ONLY if the user explicitly asks you to extract, create, or save questions/flashcards (for example: "make 4 questions from this section", "از این بخش سوال در بیار", "اینو تبدیل به سوال کن"), write ONLY a brief 1-line conversational intro (e.g., "این سوال را از این بخش درآوردم:" or "Here are 3 questions:") and DO NOT repeat, list, or write out the question(s) or answer(s) in your prose text. Put all extracted question(s) (whether 1 or several) ONLY inside one fenced code block at the very end using this exact tag:
\`\`\`mnemos_questions
[{"prompt":"clear question","answer":"concise accurate answer","tags":["domain-tag"],"section_hint":"optional section name"}]
\`\`\`
The app strips the raw block and renders each extracted question directly as a single clean card with a confirmation checkmark so nothing is duplicated and nothing is added to Question List until the user checks it. Never attach the literal tag \`personal\`. When the user does NOT ask to extract/save questions, NEVER output a \`mnemos_questions\` block.`;
}

export interface ExtractedQuestionDraft {
  prompt: string;
  answer: string;
  hint?: string;
  tags: string[];
  section_hint?: string;
}

const QUESTION_BLOCK_COMPLETE_RE = /```mnemos_questions\s*([\s\S]*?)```/gi;
const QUESTION_BLOCK_PARTIAL_RE = /```mnemos_questions[\s\S]*$/i;

/** Removes complete or still-streaming `mnemos_questions` blocks so raw JSON never flickers in chat UI. */
export function stripStreamingQuestionBlock(text: string): string {
  return text
    .replace(QUESTION_BLOCK_COMPLETE_RE, '')
    .replace(QUESTION_BLOCK_PARTIAL_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extracts validated question drafts from an assistant reply's `mnemos_questions` JSON block. */
export function parseConversationalQuestions(rawText: string): {
  cleanText: string;
  questions: ExtractedQuestionDraft[];
} {
  const questions: ExtractedQuestionDraft[] = [];
  const matches = Array.from(rawText.matchAll(QUESTION_BLOCK_COMPLETE_RE));

  for (const match of matches) {
    const jsonPayload = (match[1] ?? '').trim();
    if (!jsonPayload) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonPayload);
    } catch {
      continue;
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
        ? (parsed as { questions: unknown[] }).questions
        : [];

    for (const entry of list) {
      if (questions.length >= 20) break;
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim().slice(0, 600) : '';
      const answer = typeof rec.answer === 'string' ? rec.answer.trim().slice(0, 2000) : '';
      if (!prompt || !answer) continue;
      const hint =
        typeof rec.hint === 'string' && rec.hint.trim()
          ? rec.hint.trim().slice(0, 240)
          : undefined;
      const section_hint =
        typeof rec.section_hint === 'string' && rec.section_hint.trim()
          ? rec.section_hint.trim().slice(0, 120)
          : undefined;
      const tags = Array.isArray(rec.tags)
        ? rec.tags
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim())
            .slice(0, 8)
        : [];
      questions.push({
        prompt,
        answer,
        ...(hint ? { hint } : {}),
        tags,
        ...(section_hint ? { section_hint } : {}),
      });
    }
  }

  return {
    cleanText: stripStreamingQuestionBlock(rawText),
    questions,
  };
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;
const BIDI_TOKEN_SPLIT_RE = /[\s/()[\]{},;:"'«»؛،؟!?]+/;
const TECH_ACRONYM_TOKEN_RE = /^[A-Z0-9_+\-:#.]+$/;

/**
 * Determines the dominant reading direction ('rtl' or 'ltr') of a message
 * based on the majority script in prose (ignoring code blocks, inline code, and URLs).
 * Short RTL sentences packed with English technical acronyms (e.g. "Baseband CPU/Modem
 * و BB PMIC چه تفاوتی دارند؟") still resolve to 'rtl'.
 */
export function detectTextDirection(text: string): 'rtl' | 'ltr' {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ');
  const rtlCount = prose.match(RTL_CHAR_RE)?.length ?? 0;
  const latinCount = prose.match(LATIN_CHAR_RE)?.length ?? 0;
  if (rtlCount === 0) return 'ltr';
  if (rtlCount >= latinCount) return 'rtl';

  // When technical English acronyms inflate latinCount inside an RTL sentence,
  // compare RTL word count against lowercase-bearing Latin prose word count.
  const tokens = prose.split(BIDI_TOKEN_SPLIT_RE).filter(Boolean);
  let rtlWords = 0;
  let latinProseWords = 0;
  for (const token of tokens) {
    if (RTL_CHAR_RE.test(token)) {
      rtlWords += 1;
    } else if (/[a-z]/.test(token) && !TECH_ACRONYM_TOKEN_RE.test(token)) {
      latinProseWords += 1;
    }
    RTL_CHAR_RE.lastIndex = 0;
  }
  return rtlWords > latinProseWords ? 'rtl' : 'ltr';
}

const MARKDOWN_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
const STANDALONE_SOURCE_LINE_RE = /^(?:sources?|references?|منبع|منابع)\s*[:：]\s*(.+)$/i;
const TRAILING_LINK_CITATION_RE =
  /(?:\s*[—–-]\s*|\s*\()((?:\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)(?:\s*[,;·•]\s*)*)+)\)?\s*$/;
const TRAILING_DOMAIN_CITATION_RE =
  /\s*[—–-]\s*\[[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\]\s*$/;
const BARE_PAREN_URL_RE = /\s*\((https?:\/\/[^\s)]+)\)/g;

/** Normalizes a web source URL and rejects non-HTTP(S) schemes. */
export function sanitizeSourceUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Deduplicates web sources by normalized URL while preserving first snippet/title. */
export function mergeWebSources(
  ...lists: Array<WebSearchSource[] | undefined>
): WebSearchSource[] {
  const seen = new Map<string, WebSearchSource>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item.url !== 'string') continue;
      const safeUrl = sanitizeSourceUrl(item.url);
      if (!safeUrl) continue;
      const key = safeUrl.replace(/\/+$/, '').toLowerCase();
      const title = (item.title || '').trim() || safeUrl;
      const snippet = item.snippet?.trim();
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, {
          title,
          url: safeUrl,
          ...(snippet ? { snippet } : {}),
        });
      } else if (!existing.snippet && snippet) {
        seen.set(key, { ...existing, snippet });
      }
    }
  }
  return Array.from(seen.values());
}

/**
 * Extracts markdown/URL web source citations from assistant prose so they can be
 * displayed inside the Thoughts panel instead of cluttering the chat message.
 * Preserves fenced code blocks and inline code spans untouched.
 */
export function extractInlineSources(rawText: string): {
  cleanText: string;
  sources: WebSearchSource[];
} {
  if (!rawText) return { cleanText: '', sources: [] };
  const collected: WebSearchSource[] = [];

  const recordSource = (title: string, rawUrl: string) => {
    const safeUrl = sanitizeSourceUrl(rawUrl);
    if (!safeUrl) return;
    collected.push({ title: title.trim() || safeUrl, url: safeUrl });
  };

  // Split around fenced code blocks so code is never rewritten.
  const segments = rawText.split(/(```[\s\S]*?```)/g);
  const cleanedSegments = segments.map((segment, segIdx) => {
    if (segIdx % 2 === 1) return segment;

    const lines = segment.split(/\r?\n/);
    const outLines: string[] = [];

    for (const line of lines) {
      // Mask inline code spans before scanning for links/citations.
      const codeSpans: string[] = [];
      let working = line.replace(/`[^`]*`/g, (span) => {
        const idx = codeSpans.push(span) - 1;
        return `\u0000CODE${idx}\u0000`;
      });

      const trimmed = working.trim();
      const standaloneMatch = trimmed.match(STANDALONE_SOURCE_LINE_RE);
      if (standaloneMatch) {
        const rest = standaloneMatch[1] ?? '';
        const hasLink = /\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/\S+/i.test(rest);
        if (hasLink) {
          for (const m of rest.matchAll(MARKDOWN_LINK_RE)) {
            recordSource(m[1], m[2]);
          }
          const withoutMd = rest.replace(MARKDOWN_LINK_RE, ' ');
          for (const urlMatch of withoutMd.matchAll(/https?:\/\/[^\s),;]+/gi)) {
            recordSource(urlMatch[0], urlMatch[0]);
          }
          continue;
        }
      }

      // Strip trailing citation suffixes like " — [GEEKSPIN](https://...)" or " ([Site](https://...))"
      working = working.replace(TRAILING_LINK_CITATION_RE, (_full, linkGroup: string) => {
        for (const m of linkGroup.matchAll(MARKDOWN_LINK_RE)) {
          recordSource(m[1], m[2]);
        }
        return '';
      });

      // Strip trailing domain-only citation tags like " — [Boston.com]"
      working = working.replace(TRAILING_DOMAIN_CITATION_RE, '');

      // Extract and unwrap any remaining inline markdown links "[label](https://...)" -> "label"
      working = working.replace(MARKDOWN_LINK_RE, (_full, label: string, url: string) => {
        recordSource(label, url);
        return label;
      });

      // Extract and strip bare parenthetical URLs "(https://...)"
      working = working.replace(BARE_PAREN_URL_RE, (_full, url: string) => {
        recordSource(url, url);
        return '';
      });

      // Restore inline code spans
      working = working.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => codeSpans[Number(idxStr)] ?? '');

      outLines.push(working.replace(/[ \t]+$/g, ''));
    }

    return outLines.join('\n');
  });

  const cleanText = cleanedSegments
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    cleanText,
    sources: mergeWebSources(collected),
  };
}

export const INTERPRET_IDLE_MS = 30 * 60 * 1000;

/** Returns only messages in `thread` that appeared strictly after its last interpretation marker. */
export function getUninterpretedMessages(
  thread: Pick<ChatThread, 'messages' | 'interpreted_through_message_id'> | null | undefined,
): ChatMessage[] {
  if (!thread || !Array.isArray(thread.messages) || thread.messages.length === 0) {
    return [];
  }
  const cursorId = thread.interpreted_through_message_id;
  if (!cursorId) {
    return thread.messages;
  }
  const idx = thread.messages.findIndex((m) => m.id === cursorId);
  if (idx < 0) {
    return thread.messages;
  }
  return thread.messages.slice(idx + 1);
}

/** Parses the thread's own last conversation activity timestamp (unaffected by other chats or auto-interpretation). */
export function getThreadLastActivityMs(
  thread: Pick<ChatThread, 'messages' | 'last_activity_at' | 'updated_at'> | null | undefined,
): number | null {
  if (!thread) return null;
  let best: number | null = null;
  const consider = (raw: string | undefined) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && (best === null || ms > best)) {
      best = ms;
    }
  };
  consider(thread.last_activity_at);
  if (Array.isArray(thread.messages) && thread.messages.length > 0) {
    consider(thread.messages[thread.messages.length - 1]?.timestamp);
  }
  if (best === null) {
    consider(thread.updated_at);
  }
  return best;
}

/** Returns true when a thread has uninterpreted messages and has been idle for at least `idleMs`. */
export function isThreadDueForAutoInterpret(
  thread:
    | Pick<ChatThread, 'messages' | 'interpreted_through_message_id' | 'last_activity_at' | 'updated_at'>
    | null
    | undefined,
  nowMs: number = Date.now(),
  idleMs: number = INTERPRET_IDLE_MS,
): boolean {
  if (!thread) return false;
  if (getUninterpretedMessages(thread).length === 0) return false;
  const lastMs = getThreadLastActivityMs(thread);
  if (lastMs === null) return false;
  return nowMs - lastMs >= idleMs;
}

export type ChatRenderEntry =
  | { kind: 'message'; msg: ChatMessage }
  | { kind: 'marker'; marker: InterpretationMarker };

/** Interleaves inline interpretation divider markers with visible chat messages (even when user messages are hidden). */
export function buildChatRenderEntries(
  messages: ChatMessage[],
  markers: InterpretationMarker[] | undefined,
  hideUserMessages: boolean,
): ChatRenderEntry[] {
  const markersByAfterId = new Map<string, InterpretationMarker[]>();
  if (Array.isArray(markers)) {
    for (const marker of markers) {
      if (!marker || typeof marker.after_message_id !== 'string') continue;
      const list = markersByAfterId.get(marker.after_message_id) ?? [];
      list.push(marker);
      markersByAfterId.set(marker.after_message_id, list);
    }
  }

  const entries: ChatRenderEntry[] = [];
  for (const msg of messages) {
    if (!hideUserMessages || msg.role === 'assistant') {
      entries.push({ kind: 'message', msg });
    }
    const attached = markersByAfterId.get(msg.id);
    if (attached) {
      for (const marker of attached) {
        entries.push({ kind: 'marker', marker });
      }
    }
  }
  return entries;
}

/**
 * Builds the combined prompt for Interpretation + Per-Chat Rolling Compaction.
 * On re-interpretation, explicitly separates the older compacted summary from the
 * newer detailed raw messages so the model consolidates both into one optimized past.
 */
export function buildReinterpretationPrompt(params: {
  existingSnapshot: string;
  activeChat: ChatMessage[];
  activeTextbook: Textbook | null;
  priorSummary?: string | null;
}): string {
  const tbInfo = params.activeTextbook
    ? `Active Textbook: "${params.activeTextbook.title}" (path: ${params.activeTextbook.subject_path})`
    : 'Active Textbook: None (open conversation)';

  const priorTrimmed = typeof params.priorSummary === 'string' ? params.priorSummary.trim() : '';
  const chatTranscript = params.activeChat
    .map((m) => `${m.role.toUpperCase()}: ${m.text}`)
    .join('\n\n');

  const conversationSection = priorTrimmed
    ? `OLDER COMPACTED PAST (already condensed from an earlier interpretation — older context):
"""
${priorTrimmed}
"""

NEWER RAW MESSAGES (more detailed & more recent — takes priority over any outdated points in the older summary):
${chatTranscript}`
    : `CONVERSATION TO INTERPRET & COMPACT:
${chatTranscript}`;

  return `Analyze this conversation and return THREE things in one JSON object:
1) \`operations\`: ONLY durable, long-term updates to the user's global "My State" (cross-chat personal memory).
2) \`proposed_questions\`: 0 to 5 crisp spaced-repetition question proposals drawn from technical/study concepts discussed or struggled with (for the user to optionally add to their Question Bank).
3) \`chat_summary\`: An optimized, rolling context summary STRICTLY for THIS chat thread — it will COMPLETELY REPLACE all interpreted raw messages in this chat and be injected verbatim into future turns of THIS chat.

CRITICAL DUAL-DOMAIN & ZERO-CONTAMINATION RULES (for \`operations\` / My State):
1. NEVER store pure textbook facts or general reference knowledge in My State. If an operation is pure textbook trivia, mark \`is_pure_textbook_fact: true\` so our validator rejects it.
2. **Personal conversations** (identity, mindset, emotions, values, beliefs, likes/dislikes, relationships, habits, career history, daily tension, personal philosophy): MUST use \`scope: "personal"\` and \`source_type: "reinterpreted"\` (or \`"chat_inferred"\`) with clean descriptive tags — even if a textbook happens to be attached to this chat! Do NOT force personal life reflections into \`cognitive\` or \`textbook_reaction\`.
3. **Mobile repair & textbook study reactions** (what the user understood, partially grasped, struggled with, mastered, or deferred): MUST use \`scope: "cognitive"\` or \`"domain"\` and \`source_type: "textbook_reaction"\`, NEVER \`scope: "personal"\` or tag \`"personal"\`.
4. **Projects & goals** (e.g., repair shop execution, builds, deadlines): use \`scope: "project"\`.
5. **Communication & learning preferences** (e.g., tone, pacing, explanation style): use \`scope: "preference"\`.
6. Write concise, durable third-person statements starting with \`"User ..."\` (matching the existing My State style) so they remain clear and searchable.
7. Use hierarchical slash paths in \`subject_paths\` (lowercase kebab-case, e.g. \`electronics/iphone/18-pro-max/power-rail\`, \`business/repair-shop/pricing\`, \`profile/identity\`, \`mindset/balance\`).
8. Use clean canonical lowercase kebab-case tags (no \`misc\`, \`general\`, \`user\`, \`note\`, \`textbook\`, and never \`personal\` on technical items or questions).
9. Prefer \`replace\` when updating an existing item's stance (e.g., turning a \`gap\` into \`partial\` or \`understood\`, or refining a personal belief).
10. Match the dominant language of the conversation (English or Persian) for \`proposed_questions\`.
11. If nothing durable changed or no study questions fit, return empty arrays for \`operations\` / \`proposed_questions\`.

RULES FOR \`chat_summary\` (per-chat rolling replacement — your ONLY record of the deleted turns):
- Do NOT enforce a rigid percentage length limit. Let the substance of THIS conversation decide how rich or brief the note should be: dense conversations deserve rich, tightly packed reference notes; simple chats deserve a short crisp note.
- **Adapt the format to the type of conversation** — every conversation is different, so do NOT force one boilerplate template onto every chat. Look at what actually happened and write the most useful reference note(s) for future reuse:
  - *Technical / textbook / troubleshooting*: keep core mechanisms & mental models, exact measurements/voltages/thresholds/rail/IC/model/code names, comparisons (e.g. A vs B — tiny table or tight pairs), step orders, caveats/exceptions, specific misconceptions the user caught or corrected, concrete examples that unlocked understanding, and the exact open question or next section to continue.
  - *Decision / planning / project / business*: keep the goal, concrete decisions & why, constraints/deadlines/numbers, trade-offs, risks, and pending action items/next steps.
  - *Personal / reflective / coaching*: keep the situation, key tension or realization, core beliefs/values/nuance, conclusions or commitments reached, and unresolved questions — authentic and concise, not bloated narrative prose.
  - *Mixed or multi-topic*: split into short labeled mini-notes so distinct topics stay crisp and searchable.
  - *Quick Q&A / reference lookup*: write a compact direct takeaway (question → exact answer + key caveat).
- **Never cut off what the user might need later**: before finalizing, scan every turn (and prior summary if present) for future-reference essentials — exact numbers, distinctions, rules, corrections, caveats, unresolved questions, and agreed next steps. If a detail could save the user from re-asking or making the same mistake later, keep it concisely rather than dropping it.
- **Cut only noise**: remove greetings, filler, acknowledgments, redundant restatements, raw phrasing, and abandoned dead-ends (only keep a corrected misconception briefly when it prevents repeating the mistake). Write tight, scannable, rich text (short headings, crisp bullets with bold lead-ins, or a compact Markdown table when comparing items) instead of walls of prose.
- ${
    priorTrimmed
      ? 'This is a RE-INTERPRETATION: merge the OLDER COMPACTED PAST and the NEWER RAW MESSAGES into ONE cohesive, flat, optimized summary (no nested "previous summary" wrapper). Keep still-relevant reference points from the older summary even if the newest turns zoomed in on one sub-topic; where newer raw messages update, refine, or contradict older points, keep the newer truth.'
      : 'Write a cohesive, self-contained reference note (or set of notes) that lets both the user and the assistant continue this exact conversation seamlessly without needing the deleted raw messages.'
  }
- Do NOT invent facts not present in the conversation or prior summary.
- Do NOT dump the full Active Textbook text into \`chat_summary\` (just briefly note which topics/sections were discussed, since the textbook itself stays active verbatim).
- Do NOT pull unrelated global My State notes into \`chat_summary\`.
- Match the dominant language of the conversation (Persian or English; keep exact Latin technical terms, numbers, formulas, rail names, and identifiers intact).
- Always return a non-empty \`chat_summary\`.

${tbInfo}

EXISTING MY STATE:
${params.existingSnapshot || '(empty)'}

${conversationSection}`;
}

export type ThreadCompactionResult =
  | { applied: true; compactedCount: number; thread: ChatThread }
  | { applied: false; reason: 'empty_summary' | 'cursor_not_found' };

/**
 * Pure, atomic compaction step for a single chat thread:
 * Removes all messages up to and including `lastInterpretedMsgId`, drops markers pointing
 * to deleted messages, stores the consolidated `compacted_summary`, and clears the cursor
 * while preserving any brand-new messages that arrived concurrently after `lastInterpretedMsgId`.
 * Never modifies other threads and refuses to delete messages if `summaryText` is empty.
 */
export function applyThreadCompaction(
  thread: ChatThread,
  params: {
    lastInterpretedMsgId: string;
    summaryText: string;
    sessionId: number;
    nowIso: string;
    auto?: boolean;
  },
): ThreadCompactionResult {
  const cleanedSummary = params.summaryText.trim();
  if (!cleanedSummary) {
    return { applied: false, reason: 'empty_summary' };
  }

  const cutoffIdx = thread.messages.findIndex((m) => m.id === params.lastInterpretedMsgId);
  if (cutoffIdx < 0) {
    return { applied: false, reason: 'cursor_not_found' };
  }

  const removedMessages = thread.messages.slice(0, cutoffIdx + 1);
  const remainingMessages = thread.messages.slice(cutoffIdx + 1);
  const removedIds = new Set(removedMessages.map((m) => m.id));
  const keptMarkers = Array.isArray(thread.interpretation_markers)
    ? thread.interpretation_markers.filter((m) => !removedIds.has(m.after_message_id))
    : [];

  const previousCount = thread.compacted_summary?.compacted_message_count ?? 0;
  const compactedCount = removedMessages.length;

  const updatedThread: ChatThread = {
    ...thread,
    messages: remainingMessages,
    interpretation_markers: keptMarkers,
    interpreted_through_message_id: undefined,
    compacted_summary: {
      text: cleanedSummary,
      updated_at: params.nowIso,
      session_id: params.sessionId,
      compacted_message_count: previousCount + compactedCount,
      ...(params.auto ? { auto: true } : {}),
    },
    updated_at: params.nowIso,
  };
  delete updatedThread.interpreted_through_message_id;

  return {
    applied: true,
    compactedCount,
    thread: updatedThread,
  };
}

export const SEMANTIC_SEARCH_THRESHOLD = 0.6;

export interface SemanticStateMatch {
  id: number;
  score: number;
}

/** Formats a free-form natural language question/idea (English or Persian) as Decision 2 shared input. */
export function buildSemanticSearchInput(query: string): string {
  const cleaned = query.trim().slice(0, 600);
  return [
    'The user is searching their saved personal notes (My State) by exact meaning — NOT exact keyword matching.',
    'The query may be in English or Persian. Only return YES when a note genuinely answers or describes what SEARCH_QUERY asks for; do NOT stretch weak or tangential links.',
    'Distinguish carefully between: facts about the user themselves vs. other people around them (friends, family, colleagues), concrete existing things vs. abstract ideals/wishes, and specific topics vs. generic overlap.',
    '',
    `SEARCH_QUERY: ${cleaned}`,
  ].join('\n');
}

type DecisionNoulQuestion = {
  type: 'noul';
  instructions: string;
  criteria: { true_description: string; false_description: string };
};

/**
 * Builds parallel `noul` question batches for `gemini-decision-2` so every saved statement
 * is judged independently for genuine semantic relevance to SEARCH_QUERY.
 * Zero generated output tokens.
 */
export function buildSemanticStateSearchBatches(
  items: StateItem[],
  batchSize = 80,
): Array<Record<string, DecisionNoulQuestion>> {
  const safeBatchSize = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const batches: Array<Record<string, DecisionNoulQuestion>> = [];
  for (let i = 0; i < items.length; i += safeBatchSize) {
    const chunk = items.slice(i, i + safeBatchSize);
    const questions: Record<string, DecisionNoulQuestion> = {};
    for (const item of chunk) {
      questions[`st_${item.id}`] = {
        type: 'noul',
        instructions: `Does this saved note genuinely describe or contain what SEARCH_QUERY is asking for?\nNote: "${item.text.slice(0, 600)}"`,
        criteria: {
          true_description:
            'Yes — the note genuinely describes the specific concept, topic, feeling, belief, habit, trait, or person(s) asked for in SEARCH_QUERY (different wording or another language is fine).',
          false_description:
            'No — the note is about a different subject, only shares a generic word or category (e.g. both being about the user in general), describes a fact about the user when asked about other people around them, describes an abstract wish/ideal when asked about real people/facts, or is only loosely tangential.',
        },
      };
    }
    batches.push(questions);
  }
  return batches;
}

/** Filters and ranks saved My State items strictly by calibrated Decision 2 probability. */
export function rankSemanticStateMatches(
  items: StateItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  threshold: number = SEMANTIC_SEARCH_THRESHOLD,
): SemanticStateMatch[] {
  const scored: SemanticStateMatch[] = [];
  for (const item of items) {
    const raw = decisionAnswers[`st_${item.id}`]?.noul;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const score = Number(Math.max(0, Math.min(1, raw)).toFixed(3));
    if (score >= threshold) {
      scored.push({ id: item.id, score });
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.id - b.id);
}

/** Formats a free-form natural language question search query (English or Persian) as Decision 2 shared input. */
export function buildSemanticQuestionSearchInput(query: string): string {
  const cleaned = query.trim().slice(0, 600);
  return [
    'The user is searching their saved study questions (Question List) by exact meaning — NOT exact keyword matching.',
    'The query may be in English or Persian. Only return YES when a question or its answer genuinely matches what SEARCH_QUERY asks for; do NOT stretch weak or tangential links.',
    '',
    `SEARCH_QUERY: ${cleaned}`,
  ].join('\n');
}

/**
 * Builds parallel `noul` question batches for `gemini-decision-2` so every saved
 * Question List card is judged independently for genuine semantic relevance to SEARCH_QUERY.
 */
export function buildSemanticQuestionSearchBatches(
  questionsList: QuestionItem[],
  batchSize = 80,
): Array<Record<string, DecisionNoulQuestion>> {
  const safeBatchSize = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const batches: Array<Record<string, DecisionNoulQuestion>> = [];
  for (let i = 0; i < questionsList.length; i += safeBatchSize) {
    const chunk = questionsList.slice(i, i + safeBatchSize);
    const questions: Record<string, DecisionNoulQuestion> = {};
    for (const q of chunk) {
      const hintLine = q.hint?.trim() ? `\nHint: "${q.hint.trim().slice(0, 200)}"` : '';
      questions[`ql_${q.id}`] = {
        type: 'noul',
        instructions: `Does this saved study card genuinely ask about or answer what SEARCH_QUERY is looking for?\nQuestion: "${q.prompt.slice(0, 400)}"\nAnswer: "${q.answer.slice(0, 500)}"${hintLine}`,
        criteria: {
          true_description:
            'Yes — the question or its answer genuinely covers the concept, component, fault, or topic asked for in SEARCH_QUERY (different wording or another language is fine).',
          false_description:
            'No — the card is about a different concept/circuit/topic, only shares a generic word, or is only loosely tangential.',
        },
      };
    }
    batches.push(questions);
  }
  return batches;
}

/** Filters and ranks saved Question List cards strictly by calibrated Decision 2 probability. */
export function rankSemanticQuestionMatches(
  questionsList: QuestionItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  threshold: number = SEMANTIC_SEARCH_THRESHOLD,
): SemanticStateMatch[] {
  const scored: SemanticStateMatch[] = [];
  for (const q of questionsList) {
    const raw = decisionAnswers[`ql_${q.id}`]?.noul;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    const score = Number(Math.max(0, Math.min(1, raw)).toFixed(3));
    if (score >= threshold) {
      scored.push({ id: q.id, score });
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.id - b.id);
}

