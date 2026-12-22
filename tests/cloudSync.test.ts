import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearnerStore } from '../shared/types';
import {
  buildCloudBaselineFingerprints,
  buildStoreSyncFingerprints,
  diffStoreFingerprints,
  mergeCloudAndLocalStore,
} from '../src/services/cloudSyncHelpers';

function makeStore(overrides: Partial<LearnerStore> = {}): LearnerStore {
  return {
    version: 2,
    next_state_id: 2,
    state_items: [
      {
        id: 1,
        text: 'User prefers concise explanations.',
        scope: 'cognitive',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: ['style'],
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
    next_question_id: 2,
    questions: [
      {
        id: 1,
        prompt: 'What is PP_VDD_MAIN?',
        answer: 'Primary switched system rail.',
        source: 'manual',
        subject_paths: [],
        tags: [],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-20T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
    textbooks: [
      {
        id: 'tb_1',
        title: 'Main Board',
        subject_path: 'mobile-repair',
        domain_tags: ['power'],
        content: '# Chapter 1',
        archived: false,
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
    active_textbook_id: 'tb_1',
    active_textbook_ids: ['tb_1'],
    next_session_id: 1,
    sessions: [],
    active_chat: [],
    chat_threads: [],
    active_thread_id: null,
    last_activity_at: '2026-12-20T10:00:00.000Z',
    settings: {
      retrieval_capacity: 300,
      mode: 'strict',
      selected_model: 'deepseek-v4.1-flash-1214',
      steering_preset: 'auto',
      operating_rules: '',
      font_scale: 100,
      hide_user_messages: false,
      hide_thoughts: false,
      theme: 'dark',
    },
    ...overrides,
  };
}

test('volatile timestamps do not trigger Firestore diffs', () => {
  const s1 = makeStore();
  const s2 = makeStore({
    last_activity_at: '2026-12-21T12:00:00.000Z',
    textbooks: [{ ...s1.textbooks[0], updated_at: '2026-12-21T12:00:00.000Z' }],
    state_items: [{ ...s1.state_items[0], updated_at: '2026-12-21T12:00:00.000Z' }],
  });
  const diff = diffStoreFingerprints(buildStoreSyncFingerprints(s1), buildStoreSyncFingerprints(s2));
  assert.equal(diff.hasAnyChange, false);
});

test('editing one state item only marks that state item for upload', () => {
  const s1 = makeStore();
  const s2 = makeStore({
    state_items: [
      { ...s1.state_items[0], text: 'Updated note text.' },
    ],
  });
  const diff = diffStoreFingerprints(buildStoreSyncFingerprints(s1), buildStoreSyncFingerprints(s2));
  assert.equal(diff.hasAnyChange, true);
  assert.equal(diff.settingsChanged, false);
  assert.equal(diff.upsertTextbookIds.size, 0);
  assert.equal(diff.upsertQuestionIds.size, 0);
  assert.deepEqual(Array.from(diff.upsertStateItemIds), ['st_1']);
  assert.deepEqual(diff.deletedStateItemIds, []);
});

test('deleting a state item and adding a chat message produce minimal targeted diffs', () => {
  const s1 = makeStore({
    chat_threads: [
      {
        id: 'chat_1',
        title: 'Yesterday chat',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          { id: 'm_1', role: 'user', text: 'Hi', timestamp: '2026-12-20T10:00:00.000Z' },
        ],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
  });
  const s2 = makeStore({
    state_items: [],
    chat_threads: [
      {
        ...s1.chat_threads[0],
        messages: [
          ...s1.chat_threads[0].messages,
          { id: 'm_2', role: 'assistant', text: 'Hello!', timestamp: '2026-12-20T10:00:05.000Z' },
          { id: 'm_empty', role: 'assistant', text: '   ', timestamp: '2026-12-20T10:00:06.000Z' },
        ],
      },
    ],
  });
  const diff = diffStoreFingerprints(buildStoreSyncFingerprints(s1), buildStoreSyncFingerprints(s2));
  assert.deepEqual(diff.deletedStateItemIds, ['st_1']);
  assert.equal(diff.upsertThreadIds.size, 0);
  assert.deepEqual(Array.from(diff.newMessagesByThread.get('chat_1') ?? []), ['m_2']);
});

test('mergeCloudAndLocalStore keeps local store when cloud is empty', () => {
  const local = makeStore();
  const emptyCloud = makeStore({ textbooks: [], state_items: [], questions: [], chat_threads: [] });
  const res = mergeCloudAndLocalStore(local, emptyCloud, {
    hasSettings: false,
    hasTextbooks: false,
    hasStateItems: false,
    hasQuestions: false,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: false,
  });
  assert.equal(res.didPullCloudData, false);
  assert.equal(res.needsInitialPush, true);
  assert.equal(res.merged, local);
});

test('mergeCloudAndLocalStore hydrates cloud chats and notes while keeping new local-only threads', () => {
  const local = makeStore({
    state_items: [
      {
        id: 1,
        text: 'Seed item',
        scope: 'cognitive',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: [],
        updated_at: '2026-12-20T09:00:00.000Z',
      },
    ],
    chat_threads: [
      {
        id: 'chat_local_new',
        title: 'Fresh today',
        messages: [
          { id: 'm_today', role: 'user', text: 'New note', timestamp: '2026-12-21T08:00:00.000Z' },
        ],
        created_at: '2026-12-21T08:00:00.000Z',
        updated_at: '2026-12-21T08:00:00.000Z',
      },
    ],
    active_thread_id: 'chat_local_new',
  });

  const cloud = makeStore({
    state_items: [
      {
        id: 1,
        text: 'Cloud item 1',
        scope: 'personal',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: ['personal'],
        updated_at: '2026-12-20T18:00:00.000Z',
      },
      {
        id: 5,
        text: 'Cloud note from yesterday',
        scope: 'personal',
        stance: 'belief',
        source_type: 'manual',
        subject_paths: [],
        tags: ['yesterday'],
        updated_at: '2026-12-20T18:00:00.000Z',
      },
    ],
    chat_threads: [
      {
        id: 'chat_yesterday',
        title: 'Yesterday chat',
        messages: [
          { id: 'm_y1', role: 'user', text: 'Yesterday Q', timestamp: '2026-12-20T18:00:00.000Z' },
        ],
        created_at: '2026-12-20T18:00:00.000Z',
        updated_at: '2026-12-20T18:00:00.000Z',
      },
    ],
    active_thread_id: 'chat_yesterday',
  });

  const res = mergeCloudAndLocalStore(local, cloud, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });

  assert.equal(res.didPullCloudData, true);
  assert.equal(res.needsInitialPush, true);
  assert.equal(res.merged.state_items.length, 2);
  assert.equal(res.merged.state_items[1].text, 'Cloud note from yesterday');
  assert.equal(res.merged.next_state_id, 6);
  assert.equal(res.merged.chat_threads.length, 2);
  assert.equal(res.merged.chat_threads[0].id, 'chat_local_new');
  assert.equal(res.merged.chat_threads[1].id, 'chat_yesterday');
  assert.equal(res.merged.active_thread_id, 'chat_local_new');
});

test('buildCloudBaselineFingerprints marks local chat threads for upload when Firestore has no chat_threads yet', () => {
  const local = makeStore({
    chat_threads: [
      {
        id: 'chat_local_only',
        title: 'Local chat',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          { id: 'm_1', role: 'user', text: 'Hello cloud', timestamp: '2026-12-21T08:00:00.000Z' },
        ],
        created_at: '2026-12-21T08:00:00.000Z',
        updated_at: '2026-12-21T08:00:00.000Z',
      },
    ],
    active_thread_id: 'chat_local_only',
  });

  // Simulates pullCloudSnapshot falling back to local fields when chat_threads is empty in Firestore.
  const snapshot = {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  };
  const mergeRes = mergeCloudAndLocalStore(local, local, snapshot);
  assert.equal(mergeRes.didPullCloudData, true);
  assert.equal(mergeRes.needsInitialPush, true);

  const baselineFp = buildCloudBaselineFingerprints(local, snapshot);
  const diff = diffStoreFingerprints(baselineFp, buildStoreSyncFingerprints(mergeRes.merged));
  assert.equal(diff.hasAnyChange, true);
  assert.equal(diff.settingsChanged, false);
  assert.deepEqual(Array.from(diff.upsertThreadIds), ['chat_local_only']);
  assert.deepEqual(Array.from(diff.newMessagesByThread.get('chat_local_only') ?? []), ['m_1']);
});

test('buildCloudBaselineFingerprints marks missing settings, textbooks, state, and questions for upload', () => {
  const local = makeStore();
  const snapshot = {
    hasSettings: false,
    hasTextbooks: false,
    hasStateItems: false,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  };
  const baselineFp = buildCloudBaselineFingerprints(local, snapshot);
  const diff = diffStoreFingerprints(baselineFp, buildStoreSyncFingerprints(local));
  assert.equal(diff.hasAnyChange, true);
  assert.equal(diff.settingsChanged, true);
  assert.deepEqual(Array.from(diff.upsertTextbookIds), ['tb_1']);
  assert.deepEqual(Array.from(diff.upsertStateItemIds), ['st_1']);
  assert.equal(diff.upsertQuestionIds.size, 0);
});

test('mergeCloudAndLocalStore preserves local compacted_summary and does not resurrect pre-compaction cloud messages', () => {
  const local = makeStore({
    chat_threads: [
      {
        id: 'chat_1',
        title: 'Compacted chat',
        messages: [
          { id: 'm_new_local', role: 'user', text: 'After compaction', timestamp: '2026-12-21T09:10:00.000Z' },
        ],
        compacted_summary: {
          text: 'Consolidated past summary.',
          updated_at: '2026-12-21T09:00:00.000Z',
          session_id: 2,
          compacted_message_count: 6,
        },
        interpretation_markers: [],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-21T09:10:00.000Z',
      },
    ],
    active_thread_id: 'chat_1',
  });

  const cloud = makeStore({
    chat_threads: [
      {
        id: 'chat_1',
        title: 'Compacted chat',
        messages: [
          { id: 'm_old_1', role: 'user', text: 'Old deleted message', timestamp: '2026-12-20T10:00:00.000Z' },
          { id: 'm_old_2', role: 'assistant', text: 'Old deleted reply', timestamp: '2026-12-21T08:59:59.000Z' },
          { id: 'm_newer_cloud', role: 'assistant', text: 'Synced from another device', timestamp: '2026-12-21T09:20:00.000Z' },
        ],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-21T09:20:00.000Z',
      },
    ],
    active_thread_id: 'chat_1',
  });

  const res = mergeCloudAndLocalStore(local, cloud, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });

  const mergedThread = res.merged.chat_threads.find((t) => t.id === 'chat_1');
  assert.ok(mergedThread);
  assert.deepEqual(mergedThread.compacted_summary, {
    text: 'Consolidated past summary.',
    updated_at: '2026-12-21T09:00:00.000Z',
    session_id: 2,
    compacted_message_count: 6,
  });
  assert.deepEqual(
    mergedThread.messages.map((m) => m.id),
    ['m_new_local', 'm_newer_cloud'],
  );
  assert.deepEqual(
    res.merged.active_chat.map((m) => m.id),
    ['m_new_local', 'm_newer_cloud'],
  );
});

test('mergeCloudAndLocalStore preserves local-only and newer local state_items and queues them for upload', () => {
  const local = makeStore({
    state_items: [
      {
        id: 10,
        text: 'Studying Chapter 8 now.',
        scope: 'project',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: ['business/repair-shop/curriculum'],
        tags: ['chapter-8'],
        updated_at: '2026-12-21T23:41:00.000Z',
      },
      {
        id: 25,
        text: 'New local RF note.',
        scope: 'cognitive',
        stance: 'partial',
        source_type: 'textbook_reaction',
        subject_paths: ['electronics/rf'],
        tags: ['rf-architecture'],
        updated_at: '2026-12-21T23:41:00.000Z',
      },
    ],
  });

  const cloud = makeStore({
    state_items: [
      {
        id: 1,
        text: 'Existing cloud note.',
        scope: 'personal',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: ['morteza'],
        updated_at: '2026-12-17T10:30:00.000Z',
      },
      {
        id: 10,
        text: 'Studying Chapter 7.',
        scope: 'project',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: ['business/repair-shop/curriculum'],
        tags: ['chapter-7'],
        updated_at: '2026-12-19T06:30:00.000Z',
      },
    ],
  });

  const snapshot = {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  };

  const res = mergeCloudAndLocalStore(local, cloud, snapshot);
  assert.equal(res.needsInitialPush, true);
  assert.deepEqual(
    res.merged.state_items.map((s) => s.id),
    [1, 10, 25],
  );
  assert.equal(res.merged.state_items[1].text, 'Studying Chapter 8 now.');
  assert.equal(res.merged.state_items[2].text, 'New local RF note.');

  const baselineFp = buildCloudBaselineFingerprints(cloud, snapshot);
  const diff = diffStoreFingerprints(baselineFp, buildStoreSyncFingerprints(res.merged));
  assert.deepEqual(Array.from(diff.upsertStateItemIds).sort(), ['st_10', 'st_25']);
  assert.deepEqual(diff.deletedStateItemIds, []);
});

test('mergeCloudAndLocalStore preserves local-only and newer textbooks and questions', () => {
  const local = makeStore({
    textbooks: [
      {
        id: 'tb_1',
        title: 'Main Board v2',
        subject_path: 'mobile-repair',
        domain_tags: ['power'],
        content: '# Updated local content',
        archived: false,
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-22T00:10:00.000Z',
      },
      {
        id: 'tb_local_only',
        title: 'Chapter 8',
        subject_path: 'mobile-repair/display',
        domain_tags: ['display'],
        content: '# Chapter 8',
        archived: false,
        created_at: '2026-12-22T00:15:00.000Z',
        updated_at: '2026-12-22T00:15:00.000Z',
      },
    ],
    questions: [
      {
        id: 1,
        prompt: 'What is PP_VDD_MAIN?',
        answer: 'Updated local answer.',
        source: 'manual',
        subject_paths: [],
        tags: [],
        repetitions: 1,
        interval_days: 1,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-23T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-22T00:20:00.000Z',
      },
      {
        id: 7,
        prompt: 'New local Q7',
        answer: 'Answer 7',
        source: 'manual',
        subject_paths: [],
        tags: [],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-22T00:20:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-22T00:20:00.000Z',
        updated_at: '2026-12-22T00:20:00.000Z',
      },
    ],
  });

  const cloud = makeStore({
    textbooks: [
      {
        id: 'tb_1',
        title: 'Main Board v1',
        subject_path: 'mobile-repair',
        domain_tags: ['power'],
        content: '# Old cloud content',
        archived: false,
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
    questions: [
      {
        id: 1,
        prompt: 'What is PP_VDD_MAIN?',
        answer: 'Old cloud answer.',
        source: 'manual',
        subject_paths: [],
        tags: [],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-20T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-20T10:00:00.000Z',
        updated_at: '2026-12-20T10:00:00.000Z',
      },
    ],
  });

  const snapshot = {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  };

  const res = mergeCloudAndLocalStore(local, cloud, snapshot);
  assert.equal(res.needsInitialPush, true);
  assert.deepEqual(
    res.merged.textbooks.map((t) => t.id),
    ['tb_1', 'tb_local_only'],
  );
  assert.equal(res.merged.textbooks[0].title, 'Main Board v2');
  assert.deepEqual(
    res.merged.questions.map((q) => q.id),
    [1, 7],
  );
  assert.equal(res.merged.questions[0].answer, 'Updated local answer.');

  const baselineFp = buildCloudBaselineFingerprints(cloud, snapshot);
  const diff = diffStoreFingerprints(baselineFp, buildStoreSyncFingerprints(res.merged));
  assert.deepEqual(Array.from(diff.upsertTextbookIds).sort(), ['tb_1', 'tb_local_only']);
  assert.deepEqual(Array.from(diff.upsertQuestionIds).sort(), ['q_1', 'q_7']);
});

test('mergeCloudAndLocalStore never resurrects retired iPhone prototype records from stale local store', () => {
  const local = makeStore({
    textbooks: [
      {
        id: 'tb_iphone_18pm',
        title: 'iPhone 18 Pro Max — Motherboard & Power Rail Architecture',
        subject_path: 'electronics/iphone/18-pro-max/motherboard',
        domain_tags: ['motherboard'],
        content: '# Seed',
        archived: false,
        created_at: '2026-12-17T10:00:00.000Z',
        updated_at: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 'tb_real_ch8',
        title: 'Chapter 8',
        subject_path: 'mobile-repair/ch8',
        domain_tags: ['ch-8'],
        content: '# Real content',
        archived: false,
        created_at: '2026-12-21T10:00:00.000Z',
        updated_at: '2026-12-21T10:00:00.000Z',
      },
    ],
    questions: [
      {
        id: 1,
        prompt: 'What bench symptom immediately points to a short on PP_VDD_MAIN before pressing the power button?',
        answer: 'High idle current draw.',
        source: 'textbook_extracted',
        subject_paths: [],
        tags: ['vdd-main-rail'],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-19T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-17T10:00:00.000Z',
        updated_at: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 2,
        prompt: 'After HOLD_KEY_L is pulled low, what three prerequisites does the main PMIC verify before ramping buck converters?',
        answer: 'Supply, clock, safety flag.',
        source: 'textbook_extracted',
        subject_paths: [],
        tags: ['boot-sequencing'],
        textbook_ref: {
          textbook_id: 'tb_iphone_18pm',
          textbook_title: 'iPhone 18 Pro Max',
        },
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-19T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-17T10:00:00.000Z',
        updated_at: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 9,
        prompt: 'Real Chapter 8 question',
        answer: 'Real answer',
        source: 'manual',
        subject_paths: [],
        tags: ['ch-8'],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-22T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-22T10:00:00.000Z',
        updated_at: '2026-12-22T10:00:00.000Z',
      },
    ],
    state_items: [
      {
        id: 5,
        text: 'User did not fully grasp the exact timing order of PMIC buck converter ramping and I2C handshake after HOLD_KEY_L is pulled low on the iPhone 18 Pro Max.',
        scope: 'cognitive',
        stance: 'gap',
        source_type: 'textbook_reaction',
        subject_paths: [],
        tags: ['boot-sequencing'],
        updated_at: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 1,
        text: 'Morteza prefers direct answers.',
        scope: 'personal',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: ['morteza'],
        updated_at: '2026-12-18T10:00:00.000Z',
      },
    ],
  });

  const cloud = makeStore({
    textbooks: [
      {
        id: 'tb_real_ch8',
        title: 'Chapter 8',
        subject_path: 'mobile-repair/ch8',
        domain_tags: ['ch-8'],
        content: '# Real content',
        archived: false,
        created_at: '2026-12-21T10:00:00.000Z',
        updated_at: '2026-12-21T10:00:00.000Z',
      },
    ],
    questions: [
      {
        id: 9,
        prompt: 'Real Chapter 8 question',
        answer: 'Real answer',
        source: 'manual',
        subject_paths: [],
        tags: ['ch-8'],
        repetitions: 0,
        interval_days: 0,
        ease_factor: 2.5,
        lapses: 0,
        due_at: '2026-12-22T10:00:00.000Z',
        last_reviewed_at: null,
        last_grade: null,
        review_history: [],
        created_at: '2026-12-22T10:00:00.000Z',
        updated_at: '2026-12-22T10:00:00.000Z',
      },
    ],
    state_items: [
      {
        id: 1,
        text: 'Morteza prefers direct answers.',
        scope: 'personal',
        stance: 'fact',
        source_type: 'manual',
        subject_paths: [],
        tags: ['morteza'],
        updated_at: '2026-12-18T10:00:00.000Z',
      },
    ],
  });

  const res = mergeCloudAndLocalStore(local, cloud, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: false,
    hasAnyCloudData: true,
  });

  assert.equal(res.needsInitialPush, false);
  assert.deepEqual(res.merged.textbooks.map((t) => t.id), ['tb_real_ch8']);
  assert.deepEqual(res.merged.questions.map((q) => q.id), [9]);
  assert.deepEqual(res.merged.state_items.map((s) => s.id), [1]);
});

test('diffStoreFingerprints marks a chat thread for upload when compacted_summary is added or updated', () => {
  const before = makeStore({
    chat_threads: [
      {
        id: 'hey',
        title: 'hey',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          { id: 'm_1', role: 'user', text: 'First msg', timestamp: '2026-12-22T08:00:00.000Z' },
        ],
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T08:00:00.000Z',
      },
    ],
  });

  const compacted = makeStore({
    chat_threads: [
      {
        ...before.chat_threads[0],
        messages: [],
        compacted_summary: {
          text: 'Summary of earlier discussion.',
          updated_at: '2026-12-22T09:00:00.000Z',
          session_id: 1,
          compacted_message_count: 10,
          auto: true,
        },
        updated_at: '2026-12-22T09:00:00.000Z',
      },
    ],
  });

  const diffAdd = diffStoreFingerprints(
    buildStoreSyncFingerprints(before),
    buildStoreSyncFingerprints(compacted),
  );
  assert.equal(diffAdd.hasAnyChange, true);
  assert.deepEqual(Array.from(diffAdd.upsertThreadIds), ['hey']);
  assert.deepEqual(Array.from(diffAdd.deletedMessagesByThread.get('hey') ?? []), ['m_1']);

  const updatedSummary = makeStore({
    chat_threads: [
      {
        ...compacted.chat_threads[0],
        compacted_summary: {
          text: 'Updated summary with newer insights.',
          updated_at: '2026-12-22T10:00:00.000Z',
          session_id: 2,
          compacted_message_count: 16,
          auto: false,
        },
        updated_at: '2026-12-22T10:00:00.000Z',
      },
    ],
  });

  const diffUpdate = diffStoreFingerprints(
    buildStoreSyncFingerprints(compacted),
    buildStoreSyncFingerprints(updatedSummary),
  );
  assert.equal(diffUpdate.hasAnyChange, true);
  assert.deepEqual(Array.from(diffUpdate.upsertThreadIds), ['hey']);
});

test('mergeCloudAndLocalStore preserves cloud compacted_summary on empty reload and picks the newer summary when both exist', () => {
  // Scenario A: Reloading on a fresh browser/server where local has no threads yet,
  // and cloud has thread 'hey' with compacted_summary and 0 raw messages.
  const emptyLocal = makeStore({
    chat_threads: [],
    active_thread_id: null,
    active_chat: [],
  });
  const cloudWithSummary = makeStore({
    chat_threads: [
      {
        id: 'hey',
        title: 'hey',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [],
        compacted_summary: {
          text: 'Cloud persisted summary.',
          updated_at: '2026-12-22T09:00:00.000Z',
          session_id: 2,
          compacted_message_count: 10,
          auto: true,
        },
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T09:00:00.000Z',
      },
    ],
    active_thread_id: 'hey',
    active_chat: [],
  });

  const reloadRes = mergeCloudAndLocalStore(emptyLocal, cloudWithSummary, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });
  assert.equal(reloadRes.merged.chat_threads.length, 1);
  assert.deepEqual(reloadRes.merged.chat_threads[0].compacted_summary, {
    text: 'Cloud persisted summary.',
    updated_at: '2026-12-22T09:00:00.000Z',
    session_id: 2,
    compacted_message_count: 10,
    auto: true,
  });
  assert.equal(reloadRes.needsInitialPush, false);

  // Scenario B: Local has a newer summary than cloud -> keep local and queue upload.
  const localNewer = makeStore({
    chat_threads: [
      {
        id: 'hey',
        title: 'hey',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          { id: 'm_after_local', role: 'user', text: 'Follow-up', timestamp: '2026-12-22T10:05:00.000Z' },
        ],
        compacted_summary: {
          text: 'Newer local summary.',
          updated_at: '2026-12-22T10:00:00.000Z',
          session_id: 3,
          compacted_message_count: 14,
          auto: false,
        },
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T10:05:00.000Z',
      },
    ],
    active_thread_id: 'hey',
  });

  const localWins = mergeCloudAndLocalStore(localNewer, cloudWithSummary, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });
  assert.equal(localWins.needsInitialPush, true);
  assert.equal(localWins.merged.chat_threads[0].compacted_summary?.text, 'Newer local summary.');
  assert.deepEqual(
    localWins.merged.chat_threads[0].messages.map((m) => m.id),
    ['m_after_local'],
  );

  // Scenario C: Cloud has a newer summary than local -> keep cloud summary and drop stale pre-compaction local messages.
  const localOlder = makeStore({
    chat_threads: [
      {
        id: 'hey',
        title: 'hey',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          { id: 'm_before_cloud', role: 'user', text: 'Old pre-compact', timestamp: '2026-12-22T08:30:00.000Z' },
        ],
        compacted_summary: {
          text: 'Older local summary.',
          updated_at: '2026-12-22T08:15:00.000Z',
          session_id: 1,
          compacted_message_count: 4,
        },
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T08:30:00.000Z',
      },
    ],
    active_thread_id: 'hey',
  });

  const cloudWins = mergeCloudAndLocalStore(localOlder, cloudWithSummary, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: false,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });
  assert.equal(cloudWins.merged.chat_threads[0].compacted_summary?.text, 'Cloud persisted summary.');
  assert.deepEqual(cloudWins.merged.chat_threads[0].messages, []);
});

test('diffStoreFingerprints tracks sessions, workspace selections, message proposal updates, review history, refs, and markers', () => {
  const base = makeStore({
    active_textbook_ids: ['tb_1'],
    active_thread_id: 'chat_1',
    sessions: [
      {
        session_id: 1,
        timestamp: '2026-12-22T08:00:00.000Z',
        thread_id: 'chat_1',
        thread_title: 'RF Study',
        textbook_id: 'tb_1',
        textbook_title: 'Main Board',
        added: [],
        changed: [],
        removed: [],
        rejected: [],
        proposed_questions: [
          {
            id: 'prop_1',
            prompt: 'What does PA do?',
            answer: 'Amplifies transmit RF signal.',
            tags: ['rf'],
            subject_paths: ['electronics/rf'],
          },
        ],
        compacted_message_count: 6,
      },
    ],
    chat_threads: [
      {
        id: 'chat_1',
        title: 'RF Study',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          {
            id: 'm_1',
            role: 'assistant',
            text: 'Here are questions:',
            timestamp: '2026-12-22T08:05:00.000Z',
            proposed_questions: [
              {
                id: 'cp_1',
                prompt: 'PA vs FEM?',
                answer: 'PA amplifies; FEM integrates front-end.',
                tags: ['rf'],
                subject_paths: ['electronics/rf'],
              },
            ],
          },
        ],
        interpretation_markers: [],
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T08:05:00.000Z',
      },
    ],
  });

  const next = makeStore({
    active_textbook_ids: ['tb_1', 'tb_2'],
    active_thread_id: 'chat_2',
    state_items: [
      {
        ...base.state_items[0],
        textbook_ref: { textbook_id: 'tb_1', textbook_title: 'Main Board', section_hint: 'Ch 8' },
        confidence: 0.9,
      },
    ],
    questions: [
      {
        ...base.questions[0],
        textbook_ref: { textbook_id: 'tb_1', textbook_title: 'Main Board' },
        linked_state_id: 1,
        last_reviewed_at: '2026-12-22T09:00:00.000Z',
        last_grade: 'good',
        review_history: [
          {
            reviewed_at: '2026-12-22T09:00:00.000Z',
            grade: 'good',
            interval_days_after: 1,
            ease_after: 2.5,
          },
        ],
      },
    ],
    sessions: [
      {
        ...base.sessions[0],
        proposed_questions: [
          { ...base.sessions[0].proposed_questions![0], added_question_id: 1 },
        ],
      },
    ],
    chat_threads: [
      {
        ...base.chat_threads[0],
        textbook_ids: ['tb_1', 'tb_2'],
        interpretation_markers: [
          {
            id: 'im_1',
            after_message_id: 'm_1',
            session_id: 1,
            timestamp: '2026-12-22T09:00:00.000Z',
            added_count: 1,
            updated_count: 0,
          },
        ],
        messages: [
          {
            ...base.chat_threads[0].messages[0],
            proposed_questions: [
              { ...base.chat_threads[0].messages[0].proposed_questions![0], added_question_id: 1 },
            ],
          },
        ],
      },
    ],
  });

  const diff = diffStoreFingerprints(buildStoreSyncFingerprints(base), buildStoreSyncFingerprints(next));
  assert.equal(diff.hasAnyChange, true);
  assert.equal(diff.settingsChanged, true);
  assert.deepEqual(Array.from(diff.upsertStateItemIds), ['st_1']);
  assert.deepEqual(Array.from(diff.upsertQuestionIds), ['q_1']);
  assert.deepEqual(Array.from(diff.upsertSessionIds), ['sess_1']);
  assert.deepEqual(Array.from(diff.upsertThreadIds), ['chat_1']);
  assert.equal(diff.newMessagesByThread.size, 0);
  assert.deepEqual(Array.from(diff.updatedMessagesByThread.get('chat_1') ?? []), ['m_1']);
});

test('mergeCloudAndLocalStore preserves sessions, review history, refs, markers, message proposals, and workspace selection', () => {
  const local = makeStore({
    active_textbook_ids: [],
    active_textbook_id: null,
    active_thread_id: null,
    sessions: [
      {
        session_id: 2,
        timestamp: '2026-12-22T11:00:00.000Z',
        thread_id: 'chat_1',
        thread_title: 'RF Study',
        textbook_id: 'tb_1',
        textbook_title: 'Main Board',
        added: [],
        changed: [],
        removed: [],
        rejected: [],
        compacted_message_count: 4,
      },
    ],
    questions: [
      {
        ...makeStore().questions[0],
        textbook_ref: { textbook_id: 'tb_1', textbook_title: 'Main Board' },
        linked_state_id: 1,
        review_history: [
          {
            reviewed_at: '2026-12-22T09:00:00.000Z',
            grade: 'easy',
            interval_days_after: 4,
            ease_after: 2.6,
          },
        ],
        last_reviewed_at: '2026-12-22T09:00:00.000Z',
        last_grade: 'easy',
      },
    ],
    chat_threads: [],
  });

  const cloud = makeStore({
    active_textbook_ids: ['tb_1'],
    active_textbook_id: 'tb_1',
    active_thread_id: 'chat_1',
    sessions: [
      {
        session_id: 1,
        timestamp: '2026-12-22T08:00:00.000Z',
        thread_id: 'chat_1',
        thread_title: 'RF Study',
        textbook_id: 'tb_1',
        textbook_title: 'Main Board',
        added: [],
        changed: [],
        removed: [],
        rejected: [],
        compacted_message_count: 8,
      },
    ],
    questions: [
      {
        ...makeStore().questions[0],
        review_history: [],
        last_reviewed_at: null,
        last_grade: null,
      },
    ],
    chat_threads: [
      {
        id: 'chat_1',
        title: 'RF Study',
        textbook_id: 'tb_1',
        textbook_ids: ['tb_1'],
        messages: [
          {
            id: 'm_1',
            role: 'assistant',
            text: 'Proposed card',
            timestamp: '2026-12-22T08:05:00.000Z',
            proposed_questions: [
              {
                id: 'cp_1',
                prompt: 'PA vs FEM?',
                answer: 'Amplifier vs front-end module.',
                tags: ['rf'],
                subject_paths: ['electronics/rf'],
                added_question_id: 1,
              },
            ],
          },
        ],
        interpretation_markers: [
          {
            id: 'im_cloud',
            after_message_id: 'm_1',
            session_id: 1,
            timestamp: '2026-12-22T08:06:00.000Z',
            added_count: 1,
            updated_count: 0,
          },
        ],
        created_at: '2026-12-22T08:00:00.000Z',
        updated_at: '2026-12-22T08:06:00.000Z',
      },
    ],
  });

  const res = mergeCloudAndLocalStore(local, cloud, {
    hasSettings: true,
    hasTextbooks: true,
    hasStateItems: true,
    hasQuestions: true,
    hasSessions: true,
    hasChatThreads: true,
    hasAnyCloudData: true,
  });

  assert.equal(res.needsInitialPush, true);
  assert.deepEqual(res.merged.sessions.map((s) => s.session_id), [2, 1]);
  assert.equal(res.merged.next_session_id, 3);
  assert.deepEqual(res.merged.active_textbook_ids, ['tb_1']);
  assert.equal(res.merged.active_thread_id, 'chat_1');
  assert.equal(res.merged.questions[0].review_history.length, 1);
  assert.equal(res.merged.questions[0].last_grade, 'easy');
  assert.equal(res.merged.questions[0].linked_state_id, 1);
  assert.deepEqual(res.merged.questions[0].textbook_ref, { textbook_id: 'tb_1', textbook_title: 'Main Board' });
  assert.equal(res.merged.chat_threads[0].interpretation_markers?.length, 1);
  assert.equal(res.merged.chat_threads[0].messages[0].proposed_questions?.[0].added_question_id, 1);
});

