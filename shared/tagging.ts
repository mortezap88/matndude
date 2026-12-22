import type {
  StateItem,
  StateScope,
  StateSourceType,
  StateStance,
  TagHealthIssue,
  TagHealthReport,
  TagTreeNode,
  TextbookSection,
} from './types.ts';

export const STATE_SCOPES: readonly StateScope[] = [
  'personal',
  'cognitive',
  'domain',
  'preference',
  'project',
  'meta',
] as const;

export const STATE_STANCES: readonly StateStance[] = [
  'understood',
  'partial',
  'gap',
  'strength',
  'like',
  'dislike',
  'belief',
  'fact',
  'deferred',
] as const;

export const STATE_SOURCE_TYPES: readonly StateSourceType[] = [
  'manual',
  'chat_inferred',
  'reinterpreted',
  'textbook_reaction',
] as const;

export const SCOPE_META: Record<StateScope, { label: string; description: string }> = {
  personal: {
    label: 'Personal',
    description: 'Identity, background, values, tastes, dislikes, and life history.',
  },
  cognitive: {
    label: 'Cognitive',
    description: 'Mastery, weak spots, blind spots, confusions, strengths, and deferred concepts.',
  },
  domain: {
    label: 'Domain',
    description: 'Your personal mental model or practical takeaways tied to a technical subject.',
  },
  preference: {
    label: 'Preference',
    description: 'How you prefer explanations, tools, pacing, depth, and interaction style.',
  },
  project: {
    label: 'Project',
    description: 'Active goals, businesses, builds, timelines, and operational constraints.',
  },
  meta: {
    label: 'Meta',
    description: 'Cross-session pointers, contradictions, and study-later markers.',
  },
};

export const STANCE_META: Record<StateStance, { label: string; tone: string }> = {
  understood: { label: 'Understood', tone: 'text-emerald-700 dark:text-emerald-400' },
  partial: { label: 'Partial', tone: 'text-amber-700 dark:text-amber-400' },
  gap: { label: 'Gap / Blind Spot', tone: 'text-rose-700 dark:text-rose-400' },
  strength: { label: 'Strength', tone: 'text-sky-700 dark:text-sky-400' },
  like: { label: 'Like', tone: 'text-emerald-700 dark:text-emerald-400' },
  dislike: { label: 'Dislike', tone: 'text-rose-700 dark:text-rose-400' },
  belief: { label: 'Belief', tone: 'text-indigo-700 dark:text-indigo-400' },
  fact: { label: 'Fact', tone: 'text-slate-700 dark:text-slate-300' },
  deferred: { label: 'Study Later', tone: 'text-amber-700 dark:text-amber-400' },
};

/**
 * Low-signal or forbidden tags stripped automatically during canonical normalization.
 * Also bans attaching `personal` directly onto textbook/reference tags.
 */
export const BANNED_NOISE_TAGS = new Set<string>([
  'misc',
  'general',
  'other',
  'note',
  'notes',
  'important',
  'info',
  'information',
  'stuff',
  'things',
  'user',
  'assistant',
  'ai',
  'chat',
  'textbook',
  'active-textbook',
  'context',
  'data',
  'item',
  'memory',
  'temp',
]);

/**
 * Canonical bilingual & hardware/domain alias table.
 * Resolves synonyms into a single deterministic token so Decision 2 and tree filters never drift.
 */
export const TAG_ALIASES: Record<string, string> = {
  mobo: 'motherboard',
  'main-board': 'motherboard',
  logicboard: 'motherboard',
  'logic-board': 'motherboard',
  pcb: 'motherboard',
  farsi: 'persian',
  fa: 'persian',
  'فارسی': 'persian',
  pmic: 'power-management-ic',
  'power-ic': 'power-management-ic',
  'pp-vdd-main': 'vdd-main-rail',
  'pp_vdd_main': 'vdd-main-rail',
  'vdd-main': 'vdd-main-rail',
  'vdd_main': 'vdd-main-rail',
  reball: 'bga-rework',
  reballing: 'bga-rework',
  bga: 'bga-rework',
  tristar: 'charging-ic',
  hydra: 'charging-ic',
  tigris: 'charging-ic',
  iphone18pm: 'iphone-18-pro-max',
  '18pm': 'iphone-18-pro-max',
  'iphone18-pro-max': 'iphone-18-pro-max',
  iphone17pm: 'iphone-17-pro-max',
  '17pm': 'iphone-17-pro-max',
  'iphone17-pro-max': 'iphone-17-pro-max',
  iphone16pm: 'iphone-16-pro-max',
  '16pm': 'iphone-16-pro-max',
  'vibecoding': 'vibe-coding',
  'vibe_coding': 'vibe-coding',
  'decision2': 'decision-2',
  'gemini-decision-2': 'decision-2',
  shop: 'repair-shop',
  'mobile-shop': 'repair-shop',
  'phone-repair': 'mobile-repair',
};

/**
 * First-person / personal cognitive markers indicating a statement describes the USER's state
 * rather than raw textbook copy.
 */
const USER_STATE_SIGNAL_REGEX =
  /\b(user|morteza|i\b|my\b|me\b|prefer|prefers|dislike|dislikes|hate|like|likes|love|struggle|struggles|confused|gap|blind\s*spot|didn'?t\s+understand|understand|understands|mastered|strength|weakness|weak\s+at|deferred|later|goal|plan|previously|abandoned|feels|believes|reaction|mindset|habit)\b|من|نفهمید|متوجه نشدم|بلد نیستم|بلدم|خوشم میاد|بدم میاد|نقطه ضعف|نقطه قوت|بعداً|ترجیح/i;

/** Converts an arbitrary string to clean lowercase kebab-case slug. */
export function slugifyToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Resolves a tag through the alias table and strips noise. */
export function normalizeSingleTag(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  // Strip optional namespace prefix if user pasted "tag:foo"
  const unprefixed = trimmed.includes(':') ? trimmed.split(':').slice(1).join(':') : trimmed;
  const slug = slugifyToken(unprefixed);
  if (!slug || slug.length < 2) return null;
  const canonical = TAG_ALIASES[unprefixed] ?? TAG_ALIASES[slug] ?? slug;
  if (BANNED_NOISE_TAGS.has(canonical)) return null;
  return canonical;
}

/** Normalizes and deduplicates an array of tags. */
export function normalizeTagList(
  rawTags: string[],
  options: { forbidPersonalTag?: boolean } = {},
): string[] {
  const out = new Set<string>();
  for (const raw of rawTags) {
    const normalized = normalizeSingleTag(raw);
    if (!normalized) continue;
    if (options.forbidPersonalTag && normalized === 'personal') continue;
    out.add(normalized);
  }
  return Array.from(out).slice(0, 16);
}

const PERSIAN_ARABIC_DIGITS_MAP: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

function toAsciiDigitsLocal(input: string): string {
  return input.replace(/[۰-۹٠-٩]/g, (d) => PERSIAN_ARABIC_DIGITS_MAP[d] ?? d);
}

/**
 * Derives a short canonical tag from a textbook/notebook title.
 * - "فصل ۸: زیرسیستم‌های ارتباطی..." -> "ch-8"
 * - "Chapter 3: Power Rails" -> "ch-3"
 * - "iPhone Power Rails Overview" -> "iphone-power-rails"
 */
export function deriveTextbookTag(title: string | null | undefined): string | null {
  if (!title) return null;
  const normalized = toAsciiDigitsLocal(title.trim());
  if (!normalized) return null;

  const chMatch =
    normalized.match(/(?:^|\s)(?:فصل|chapter|ch\.?)\s*#?\s*(\d{1,3})\b/i);
  if (chMatch) {
    return normalizeSingleTag(`ch-${chMatch[1]}`);
  }

  const lessonMatch = normalized.match(/(?:^|\s)(?:درس|lesson|unit|part)\s*#?\s*(\d{1,3})\b/i);
  if (lessonMatch) {
    return normalizeSingleTag(`ch-${lessonMatch[1]}`);
  }

  // Fallback: take the short head of the title before punctuation, capped to 3 words
  const head = normalized.split(/[:：(\[（–—-]/)[0]?.trim() ?? normalized;
  const slug = slugifyToken(head);
  if (!slug) return null;
  const compact = slug.split('-').filter(Boolean).slice(0, 3).join('-');
  return normalizeSingleTag(compact);
}

/** Appends a concise textbook/chapter tag (if derivable) and normalizes the tag list. */
export function appendTextbookTag(
  rawTags: string[],
  textbookTitle: string | null | undefined,
  options: { forbidPersonalTag?: boolean } = {},
): string[] {
  const chapterTag = deriveTextbookTag(textbookTitle);
  const combined = chapterTag ? [...rawTags, chapterTag] : rawTags;
  return normalizeTagList(combined, options);
}

/** Normalizes a hierarchical slash path like "Electronics / iPhone 18PM / Power Rail". */
export function normalizeSubjectPath(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z-]+:\s*/i, '') // strip leading scope prefix like "domain:"
    .split('/')
    .map((seg) => {
      const slug = slugifyToken(seg);
      if (!slug) return '';
      return TAG_ALIASES[slug] ?? slug;
    })
    .filter((seg) => seg && !BANNED_NOISE_TAGS.has(seg));

  if (cleaned.length === 0) return null;
  return cleaned.slice(0, 6).join('/');
}

export function normalizeSubjectPaths(rawPaths: string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawPaths) {
    const normalized = normalizeSubjectPath(raw);
    if (normalized) out.add(normalized);
  }
  return Array.from(out).slice(0, 6);
}

/**
 * Checks whether a candidate StateItem violates the Zero-Contamination rule:
 * Textbook content / reactions MUST NEVER carry `scope: 'personal'` or the `personal` tag.
 */
export function auditScopeContamination(candidate: {
  text: string;
  scope: StateScope;
  source_type: StateSourceType;
  tags: string[];
  is_pure_textbook_fact?: boolean;
}): { ok: boolean; reason?: string; suggestedScope?: StateScope } {
  const normalizedTags = candidate.tags.map((t) => t.trim().toLowerCase());
  const hasPersonalTag = normalizedTags.includes('personal');

  if (candidate.is_pure_textbook_fact) {
    return {
      ok: false,
      reason: 'Pure textbook facts stay in the Active Textbook and are never stored in My State.',
    };
  }

  if (candidate.source_type === 'textbook_reaction' && (candidate.scope === 'personal' || hasPersonalTag)) {
    return {
      ok: false,
      reason: 'Textbook reactions describe your cognitive position, not personal identity — use Cognitive or Domain scope without the "personal" tag.',
      suggestedScope: 'cognitive',
    };
  }

  if (candidate.scope === 'personal' && !USER_STATE_SIGNAL_REGEX.test(candidate.text)) {
    return {
      ok: false,
      reason: 'No personal/user-state signal detected. Pure factual or technical notes should use Domain scope (or stay in a Textbook).',
      suggestedScope: 'domain',
    };
  }

  if (hasPersonalTag && candidate.scope !== 'personal') {
    return {
      ok: false,
      reason: `Remove the literal "personal" tag from ${candidate.scope} items — scope is already tracked on the Scope axis.`,
      suggestedScope: candidate.scope,
    };
  }

  return { ok: true };
}

/**
 * Computes hierarchical ontology proximity between two slash paths.
 * Enables cross-textbook sibling matching (e.g., iPhone 18 PM motherboard <-> iPhone 17 PM motherboard).
 */
export function computePathProximity(pathA: string, pathB: string): number {
  const normA = normalizeSubjectPath(pathA);
  const normB = normalizeSubjectPath(pathB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;

  const segA = normA.split('/');
  const segB = normB.split('/');

  // Ancestor / descendant relationship
  const minLen = Math.min(segA.length, segB.length);
  let commonPrefix = 0;
  while (commonPrefix < minLen && segA[commonPrefix] === segB[commonPrefix]) {
    commonPrefix += 1;
  }

  if (commonPrefix === minLen) {
    return 0.85;
  }

  // Sibling match (e.g. electronics/iphone/18-pro-max/power-rail vs electronics/iphone/17-pro-max/power-rail)
  const tailA = segA[segA.length - 1];
  const tailB = segB[segB.length - 1];
  const sameTail = segA.length >= 3 && segB.length >= 3 && tailA === tailB;

  if (commonPrefix >= 2 && sameTail) {
    return 0.82;
  }
  if (commonPrefix >= 2) {
    return 0.64;
  }
  if (commonPrefix === 1 && sameTail) {
    return 0.52;
  }
  if (commonPrefix === 1) {
    return 0.30;
  }

  return 0;
}

/**
 * Evaluates the best hierarchical path proximity & human-readable bridge explanation
 * between a My State item and an active Textbook path + tags.
 */
export function evaluateTextbookBridge(
  item: Pick<StateItem, 'subject_paths' | 'tags' | 'stance'>,
  activeTextbookPath: string | null,
  activeTextbookTags: string[],
): { proximity: number; reason: string } {
  if (!activeTextbookPath) {
    return { proximity: 0, reason: 'Open chat (no active textbook)' };
  }

  const normActive = normalizeSubjectPath(activeTextbookPath);
  if (!normActive) {
    return { proximity: 0, reason: 'Active textbook has no subject path' };
  }

  let bestProx = 0;
  let bestItemPath = '';

  for (const p of item.subject_paths) {
    const prox = computePathProximity(p, normActive);
    if (prox > bestProx) {
      bestProx = prox;
      bestItemPath = p;
    }
  }

  // Small boost if canonical domain tags overlap even without matching deep path
  const activeTagSet = new Set(normalizeTagList(activeTextbookTags, { forbidPersonalTag: true }));
  const sharedTags = item.tags.filter((t) => activeTagSet.has(t));
  const tagBoost = Math.min(0.25, sharedTags.length * 0.1);

  const finalProx = Math.min(1, Number((Math.max(bestProx, tagBoost * 1.4) + (bestProx > 0 ? tagBoost * 0.25 : 0)).toFixed(2)));

  if (bestProx >= 1.0) {
    return { proximity: finalProx, reason: `Direct path match: ${bestItemPath}` };
  }
  if (bestProx >= 0.85) {
    return { proximity: finalProx, reason: `Parent/child match: ${bestItemPath}` };
  }
  if (bestProx >= 0.78) {
    const prefix = bestItemPath.split('/').slice(0, 2).join('/');
    return { proximity: finalProx, reason: `Sibling textbook bridge under ${prefix} (${item.stance})` };
  }
  if (bestProx >= 0.60) {
    return { proximity: finalProx, reason: `Related branch: ${bestItemPath}` };
  }
  if (sharedTags.length > 0) {
    return { proximity: finalProx, reason: `Shared domain tags: ${sharedTags.slice(0, 3).join(', ')}` };
  }
  if (bestProx >= 0.25) {
    return { proximity: finalProx, reason: `Same root discipline: ${bestItemPath.split('/')[0]}` };
  }

  return { proximity: 0, reason: 'Independent personal context' };
}

/** Builds a nested Tag Hierarchy Tree from all My State items. */
export function buildTagHierarchyTree(items: StateItem[]): TagTreeNode[] {
  interface MutableNode {
    segment: string;
    fullPath: string;
    itemIds: Set<number>;
    gapIds: Set<number>;
    understoodIds: Set<number>;
    scopes: Set<StateScope>;
    children: Map<string, MutableNode>;
  }

  const roots = new Map<string, MutableNode>();

  for (const item of items) {
    for (const rawPath of item.subject_paths) {
      const normalized = normalizeSubjectPath(rawPath);
      if (!normalized) continue;
      const segments = normalized.split('/');
      let levelMap = roots;
      let builtPath = '';

      for (const seg of segments) {
        builtPath = builtPath ? `${builtPath}/${seg}` : seg;
        let node = levelMap.get(seg);
        if (!node) {
          node = {
            segment: seg,
            fullPath: builtPath,
            itemIds: new Set(),
            gapIds: new Set(),
            understoodIds: new Set(),
            scopes: new Set(),
            children: new Map(),
          };
          levelMap.set(seg, node);
        }
        node.itemIds.add(item.id);
        if (item.stance === 'gap' || item.stance === 'partial' || item.stance === 'deferred') {
          node.gapIds.add(item.id);
        }
        if (item.stance === 'understood' || item.stance === 'strength') {
          node.understoodIds.add(item.id);
        }
        node.scopes.add(item.scope);
        levelMap = node.children;
      }
    }
  }

  const finalize = (map: Map<string, MutableNode>): TagTreeNode[] =>
    Array.from(map.values())
      .map((n) => ({
        segment: n.segment,
        fullPath: n.fullPath,
        count: n.itemIds.size,
        gapCount: n.gapIds.size,
        understoodCount: n.understoodIds.size,
        scopes: Array.from(n.scopes).sort(),
        children: finalize(n.children),
      }))
      .sort((a, b) => b.count - a.count || a.segment.localeCompare(b.segment));

  return finalize(roots);
}

/** Builds a nested Subject Tree for the permanent Question List (count = due, gapCount = struggling/lapsed). */
export function buildQuestionHierarchyTree(
  questions: Array<{ id: number; subject_paths: string[]; lapses: number; due_at: string }>,
  now: Date = new Date(),
): TagTreeNode[] {
  interface MutableQNode {
    segment: string;
    fullPath: string;
    itemIds: Set<number>;
    dueIds: Set<number>;
    lapsedIds: Set<number>;
    children: Map<string, MutableQNode>;
  }

  const roots = new Map<string, MutableQNode>();
  const nowMs = now.getTime();

  for (const q of questions) {
    for (const rawPath of q.subject_paths) {
      const normalized = normalizeSubjectPath(rawPath);
      if (!normalized) continue;
      const segments = normalized.split('/');
      let levelMap = roots;
      let builtPath = '';

      for (const seg of segments) {
        builtPath = builtPath ? `${builtPath}/${seg}` : seg;
        let node = levelMap.get(seg);
        if (!node) {
          node = {
            segment: seg,
            fullPath: builtPath,
            itemIds: new Set(),
            dueIds: new Set(),
            lapsedIds: new Set(),
            children: new Map(),
          };
          levelMap.set(seg, node);
        }
        node.itemIds.add(q.id);
        if (new Date(q.due_at).getTime() <= nowMs) node.dueIds.add(q.id);
        if (q.lapses > 0) node.lapsedIds.add(q.id);
        levelMap = node.children;
      }
    }
  }

  const finalize = (map: Map<string, MutableQNode>): TagTreeNode[] =>
    Array.from(map.values())
      .map((n) => ({
        segment: n.segment,
        fullPath: n.fullPath,
        count: n.itemIds.size,
        gapCount: n.dueIds.size,
        understoodCount: n.itemIds.size - n.lapsedIds.size,
        scopes: [],
        children: finalize(n.children),
      }))
      .sort((a, b) => b.count - a.count || a.segment.localeCompare(b.segment));

  return finalize(roots);
}

/** Audits overall health of the My State tagging ontology. */
export function auditTagHealth(items: StateItem[]): TagHealthReport {
  const scopeCounts: Record<StateScope, number> = {
    personal: 0,
    cognitive: 0,
    domain: 0,
    preference: 0,
    project: 0,
    meta: 0,
  };
  const stanceCounts: Record<StateStance, number> = {
    understood: 0,
    partial: 0,
    gap: 0,
    strength: 0,
    like: 0,
    dislike: 0,
    belief: 0,
    fact: 0,
    deferred: 0,
  };
  const uniqueTags = new Set<string>();
  const uniquePaths = new Set<string>();
  const issues: TagHealthIssue[] = [];

  for (const item of items) {
    scopeCounts[item.scope] = (scopeCounts[item.scope] ?? 0) + 1;
    stanceCounts[item.stance] = (stanceCounts[item.stance] ?? 0) + 1;

    if (item.subject_paths.length === 0) {
      issues.push({
        type: 'missing_path',
        item_id: item.id,
        detail: `State #${item.id} has no hierarchical subject path for Decision 2 routing.`,
      });
    }

    for (const p of item.subject_paths) {
      uniquePaths.add(p);
    }

    const contam = auditScopeContamination({
      text: item.text,
      scope: item.scope,
      source_type: item.source_type,
      tags: item.tags,
    });
    if (!contam.ok) {
      issues.push({
        type: 'scope_contamination',
        item_id: item.id,
        detail: contam.reason ?? 'Potential scope mismatch.',
        suggestion: contam.suggestedScope,
      });
    }

    for (const tag of item.tags) {
      uniqueTags.add(tag);
      const lower = tag.trim().toLowerCase();
      if (BANNED_NOISE_TAGS.has(lower)) {
        issues.push({
          type: 'noise_tag',
          item_id: item.id,
          tag,
          detail: `Noise tag "${tag}" degrades Decision 2 precision.`,
          suggestion: 'Remove tag',
        });
      }
      const aliasTarget = TAG_ALIASES[lower];
      if (aliasTarget && aliasTarget !== lower) {
        issues.push({
          type: 'alias_drift',
          item_id: item.id,
          tag,
          detail: `Tag "${tag}" is an alias for canonical "${aliasTarget}".`,
          suggestion: aliasTarget,
        });
      }
    }
  }

  const penalty = issues.length * 8;
  const cleanScore = items.length === 0 ? 100 : Math.max(0, Math.min(100, 100 - penalty));

  return {
    total_items: items.length,
    unique_tags: uniqueTags.size,
    unique_paths: uniquePaths.size,
    scope_counts: scopeCounts,
    stance_counts: stanceCounts,
    issues,
    clean_score: cleanScore,
  };
}

/** Renames a tag across all items cleanly and deduplicates. */
export function renameTagAcrossItems(items: StateItem[], oldTag: string, newTag: string): StateItem[] {
  const targetOld = oldTag.trim().toLowerCase();
  const normalizedNew = normalizeSingleTag(newTag);
  if (!targetOld || !normalizedNew) return items;

  return items.map((item) => {
    if (!item.tags.some((t) => t.toLowerCase() === targetOld)) return item;
    const replaced = item.tags.map((t) => (t.toLowerCase() === targetOld ? normalizedNew : t));
    return {
      ...item,
      tags: normalizeTagList(replaced, { forbidPersonalTag: item.scope !== 'personal' }),
      updated_at: new Date().toISOString(),
    };
  });
}

/** Merges multiple source tags into one canonical target tag across all items. */
export function mergeTagsAcrossItems(
  items: StateItem[],
  sourceTags: string[],
  targetTag: string,
): StateItem[] {
  const sources = new Set(sourceTags.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const canonical = normalizeSingleTag(targetTag);
  if (sources.size === 0 || !canonical) return items;

  return items.map((item) => {
    if (!item.tags.some((t) => sources.has(t.toLowerCase()))) return item;
    const replaced = item.tags.map((t) => (sources.has(t.toLowerCase()) ? canonical : t));
    return {
      ...item,
      tags: normalizeTagList(replaced, { forbidPersonalTag: item.scope !== 'personal' }),
      updated_at: new Date().toISOString(),
    };
  });
}

/** Removes a specific tag (e.g., banned noise tag) across all items. */
export function removeTagAcrossItems(items: StateItem[], tagToRemove: string): StateItem[] {
  const target = tagToRemove.trim().toLowerCase();
  if (!target) return items;
  return items.map((item) => {
    if (!item.tags.some((t) => t.toLowerCase() === target)) return item;
    return {
      ...item,
      tags: item.tags.filter((t) => t.toLowerCase() !== target),
      updated_at: new Date().toISOString(),
    };
  });
}

/** Extracts markdown sections from an Active Textbook for outline reading & bridge hints. */
export function extractTextbookSections(content: string): TextbookSection[] {
  const lines = content.split(/\r?\n/);
  const sections: TextbookSection[] = [];
  let current: { heading: string; level: number; body: string[] } | null = null;

  const flush = () => {
    if (!current) return;
    const text = current.body.join(' ').replace(/\s+/g, ' ').trim();
    const words = text ? text.split(/\s+/).length : 0;
    sections.push({
      id: `sec_${sections.length + 1}`,
      heading: current.heading,
      level: current.level,
      preview: text.slice(0, 140),
      word_count: words,
    });
  };

  for (const line of lines) {
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (match) {
      flush();
      current = {
        level: match[1].length,
        heading: match[2].trim(),
        body: [],
      };
    } else if (current && line.trim()) {
      current.body.push(line.trim());
    }
  }
  flush();

  if (sections.length === 0 && content.trim()) {
    const text = content.replace(/\s+/g, ' ').trim();
    sections.push({
      id: 'sec_1',
      heading: 'Full Source Content',
      level: 1,
      preview: text.slice(0, 140),
      word_count: text.split(/\s+/).length,
    });
  }

  return sections;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}
