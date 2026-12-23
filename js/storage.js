/**
 * StudyOMR Unified Storage Engine (StudyOmrDB)
 * Single IndexedDB database uniting OMR exams/attempts with SolveNote lists/notes/images.
 * Includes automatic in-memory fallback for Node.js unit testing and deterministic
 * OMR -> StudyNote wrong-answer transfer with deduplication (sourceRef).
 */
(function (root) {
  'use strict';

  var DB_NAME = 'StudyOmrDB';
  var DB_VERSION = 1;
  var STORE_EXAMS = 'exams';
  var STORE_ATTEMPTS = 'attempts';
  var STORE_LISTS = 'study_lists';
  var STORE_NOTES = 'study_notes';
  var STORE_IMAGES = 'images';
  var STORE_META = 'meta';

  var ALL_STORES = [
    STORE_EXAMS,
    STORE_ATTEMPTS,
    STORE_LISTS,
    STORE_NOTES,
    STORE_IMAGES,
    STORE_META
  ];

  var VALID_STATUSES = {
    confused: true,
    reviewing: true,
    mastered: true
  };

  var VALID_IMAGE_ROLES = {
    problem: true,
    explanation: true,
    general: true
  };

  var TOMBSTONE_META_KEY = 'sync_tombstones_v1';

  function nowIso() {
    return new Date().toISOString();
  }

  function toTimestamp(val) {
    if (typeof val === 'number' && isFinite(val)) return val;
    if (typeof val === 'string' && val) {
      var p = Date.parse(val);
      if (!isNaN(p)) return p;
    }
    return 0;
  }

  function generateId(prefix) {
    var rand = '';
    if (root && root.crypto && typeof root.crypto.getRandomValues === 'function') {
      var buf = new Uint32Array(2);
      root.crypto.getRandomValues(buf);
      rand = buf[0].toString(36) + buf[1].toString(36);
    } else {
      rand = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + rand.slice(0, 8);
  }

  function cloneVal(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function estimateDataUrlBytes(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) return 0;
    var commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return dataUrl.length;
    var header = dataUrl.slice(0, commaIdx);
    var body = dataUrl.slice(commaIdx + 1);
    if (header.indexOf(';base64') !== -1) {
      var padding = body.slice(-2) === '==' ? 2 : (body.slice(-1) === '=' ? 1 : 0);
      return Math.max(0, Math.floor((body.length * 3) / 4) - padding);
    }
    return body.length;
  }

  function sanitizeAnswersMap(rawMap, maxQ, choiceCount) {
    var out = {};
    if (!rawMap || typeof rawMap !== 'object') return out;
    var maxChoice = choiceCount === 5 ? 5 : 4;
    Object.keys(rawMap).forEach(function (k) {
      var qNum = parseInt(k, 10);
      var ans = parseInt(rawMap[k], 10);
      if (qNum >= 1 && (!maxQ || qNum <= maxQ) && ans >= 1 && ans <= maxChoice) {
        out[String(qNum)] = ans;
      }
    });
    return out;
  }

  function sanitizeExplanationsMap(rawMap, maxQ) {
    var out = {};
    if (!rawMap || typeof rawMap !== 'object') return out;
    Object.keys(rawMap).forEach(function (k) {
      var qNum = parseInt(String(k), 10);
      if (!qNum || qNum < 1 || (maxQ && qNum > maxQ)) return;
      var text = String(rawMap[k] == null ? '' : rawMap[k]).trim();
      if (text) out[String(qNum)] = text;
    });
    return out;
  }

  function sanitizeMediaMap(rawMap, maxQ) {
    var out = {};
    if (!rawMap || typeof rawMap !== 'object') return out;
    Object.keys(rawMap).forEach(function (k) {
      var qNum = parseInt(k, 10);
      var val = rawMap[k];
      if (qNum >= 1 && (!maxQ || qNum <= maxQ) && typeof val === 'string' && val.indexOf('data:image/') === 0) {
        out[String(qNum)] = val;
      }
    });
    return out;
  }

  function sanitizeSections(sections, questionCount) {
    if (!Array.isArray(sections) || sections.length === 0) {
      return [{ name: '전체 문항', start: 1, end: questionCount }];
    }
    var out = [];
    for (var i = 0; i < sections.length; i++) {
      var s = sections[i];
      if (!s || typeof s !== 'object') continue;
      var start = Math.max(1, parseInt(s.start, 10) || 1);
      var end = Math.min(questionCount, Math.max(start, parseInt(s.end, 10) || questionCount));
      out.push({
        name: String(s.name || ('과목 ' + (i + 1))).trim(),
        start: start,
        end: end
      });
    }
    return out.length > 0 ? out : [{ name: '전체 문항', start: 1, end: questionCount }];
  }

  function sanitizeTags(tags) {
    if (!Array.isArray(tags)) return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < tags.length; i++) {
      var t = String(tags[i] == null ? '' : tags[i]).replace(/^#+/, '').trim();
      if (t && !seen[t]) {
        seen[t] = true;
        out.push(t);
      }
    }
    return out;
  }

  function sanitizeImageIds(ids) {
    if (!Array.isArray(ids)) return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var id = String(ids[i] == null ? '' : ids[i]).trim();
      if (id && !seen[id]) {
        seen[id] = true;
        out.push(id);
      }
    }
    return out;
  }

  function normalizeExamRecord(data, existing) {
    var now = nowIso();
    var qCount = Math.max(1, Math.min(300, parseInt(data.questionCount, 10) || (existing && existing.questionCount) || 40));
    var cCount = (parseInt(data.choiceCount, 10) || (existing && existing.choiceCount) || 4) === 5 ? 5 : 4;
    return {
      id: (data && data.id) || (existing && existing.id) || generateId('exam'),
      title: String((data && data.title) || (existing && existing.title) || '새 시험').trim(),
      description: String((data && data.description != null ? data.description : (existing && existing.description)) || '').trim(),
      questionCount: qCount,
      choiceCount: cCount,
      sections: sanitizeSections(data.sections || (existing && existing.sections), qCount),
      answers: sanitizeAnswersMap(data.answers || (existing && existing.answers) || {}, qCount, cCount),
      explanations: sanitizeExplanationsMap(data.explanations !== undefined ? data.explanations : (existing && existing.explanations), qCount),
      explanationImages: sanitizeMediaMap(data.explanationImages !== undefined ? data.explanationImages : (existing && existing.explanationImages), qCount),
      createdAt: (data && data.createdAt) || (existing && existing.createdAt) || now,
      updatedAt: (data && data._preserveUpdatedAt && data.updatedAt) ? data.updatedAt : now
    };
  }

  function normalizeAttemptRecord(data, existing) {
    var now = nowIso();
    var qCount = Math.max(1, Math.min(300, parseInt(data.questionCount, 10) || (existing && existing.questionCount) || 40));
    var cCount = (parseInt(data.choiceCount, 10) || (existing && existing.choiceCount) || 4) === 5 ? 5 : 4;
    var mode = data.gradingMode || (existing && existing.gradingMode) || 'full';
    if (mode !== 'full' && mode !== 'instant_reveal' && mode !== 'instant_hide') mode = 'full';

    return {
      id: (data && data.id) || (existing && existing.id) || generateId('att'),
      examId: data.examId !== undefined ? data.examId : (existing ? existing.examId : null),
      isTemp: data.isTemp !== undefined ? Boolean(data.isTemp) : (existing ? Boolean(existing.isTemp) : false),
      title: String((data && data.title) || (existing && existing.title) || '임시시험').trim(),
      questionCount: qCount,
      choiceCount: cCount,
      sections: sanitizeSections(data.sections || (existing && existing.sections), qCount),
      answers: sanitizeAnswersMap(data.answers || (existing && existing.answers) || {}, qCount, cCount),
      explanations: sanitizeExplanationsMap(data.explanations !== undefined ? data.explanations : (existing && existing.explanations), qCount),
      explanationImages: sanitizeMediaMap(data.explanationImages !== undefined ? data.explanationImages : (existing && existing.explanationImages), qCount),
      userMarks: sanitizeAnswersMap(data.userMarks || (existing && existing.userMarks) || {}, qCount, cCount),
      uncertain: (data.uncertain && typeof data.uncertain === 'object') ? data.uncertain : ((existing && existing.uncertain) || {}),
      revealed: (data.revealed && typeof data.revealed === 'object') ? data.revealed : ((existing && existing.revealed) || {}),
      headerMeta: (data.headerMeta && typeof data.headerMeta === 'object') ? data.headerMeta : ((existing && existing.headerMeta) || { examDigits: ['', '', '', '', '', '', '', ''], period: '1', testType: 'A' }),
      activeQuestions: Array.isArray(data.activeQuestions) ? data.activeQuestions : (existing && existing.activeQuestions ? existing.activeQuestions : null),
      gradingMode: mode,
      autoShowExplanation: data.autoShowExplanation !== undefined ? Boolean(data.autoShowExplanation) : (existing ? Boolean(existing.autoShowExplanation) : false),
      graded: data.graded !== undefined ? Boolean(data.graded) : (existing ? Boolean(existing.graded) : false),
      elapsedSeconds: Math.max(0, parseInt(data.elapsedSeconds, 10) || (existing && existing.elapsedSeconds) || 0),
      scorePercent: typeof data.scorePercent === 'number' ? data.scorePercent : (existing && typeof existing.scorePercent === 'number' ? existing.scorePercent : null),
      correctCount: typeof data.correctCount === 'number' ? data.correctCount : (existing && typeof existing.correctCount === 'number' ? existing.correctCount : 0),
      gradedCount: typeof data.gradedCount === 'number' ? data.gradedCount : (existing && typeof existing.gradedCount === 'number' ? existing.gradedCount : 0),
      createdAt: (data && data.createdAt) || (existing && existing.createdAt) || now,
      updatedAt: (data && data._preserveUpdatedAt && data.updatedAt) ? data.updatedAt : now
    };
  }

  function normalizeListRecord(data, existing) {
    var now = nowIso();
    var base = existing || {};
    return {
      id: (data && data.id) || base.id || generateId('list'),
      title: String(data.title !== undefined ? data.title : (base.title || '새 리스트')).trim(),
      description: String(data.description !== undefined ? data.description : (base.description || '')).trim(),
      icon: String(data.icon || base.icon || '📘').trim(),
      color: String(data.color || base.color || '#2563eb').trim(),
      order: typeof data.order === 'number' && isFinite(data.order) ? data.order : (typeof base.order === 'number' ? base.order : 0),
      sourceExamId: data.sourceExamId !== undefined ? (data.sourceExamId || null) : (base.sourceExamId || null),
      createdAt: data.createdAt || base.createdAt || now,
      updatedAt: (data && data._preserveUpdatedAt && data.updatedAt) ? data.updatedAt : now
    };
  }

  function normalizeNoteRecord(data, existing) {
    var now = nowIso();
    var base = existing || {};
    var statusCandidate = data.status !== undefined ? data.status : base.status;
    var status = VALID_STATUSES[statusCandidate] ? statusCandidate : 'confused';
    return {
      id: (data && data.id) || base.id || generateId('note'),
      listId: String(data.listId !== undefined ? (data.listId || '') : (base.listId || '')),
      title: String(data.title !== undefined ? data.title : (base.title || '새 문제 해설')).trim(),
      rawText: String(data.rawText !== undefined ? data.rawText : (base.rawText || '')),
      tags: data.tags !== undefined ? sanitizeTags(data.tags) : sanitizeTags(base.tags),
      status: status,
      starred: data.starred !== undefined ? Boolean(data.starred) : Boolean(base.starred),
      imageIds: data.imageIds !== undefined ? sanitizeImageIds(data.imageIds) : sanitizeImageIds(base.imageIds),
      sourceExamId: data.sourceExamId !== undefined ? (data.sourceExamId || null) : (base.sourceExamId || null),
      sourceAttemptId: data.sourceAttemptId !== undefined ? (data.sourceAttemptId || null) : (base.sourceAttemptId || null),
      sourceQuestionNo: data.sourceQuestionNo !== undefined ? (parseInt(data.sourceQuestionNo, 10) || null) : (base.sourceQuestionNo || null),
      sourceRef: data.sourceRef !== undefined ? (String(data.sourceRef || '').trim() || null) : (base.sourceRef || null),
      createdAt: data.createdAt || base.createdAt || now,
      updatedAt: (data && data._preserveUpdatedAt && data.updatedAt) ? data.updatedAt : now
    };
  }

  function normalizeImageRecord(data, existing) {
    var now = nowIso();
    var base = existing || {};
    var roleCandidate = data.role !== undefined ? data.role : base.role;
    var dataUrl = data.dataUrl !== undefined ? String(data.dataUrl || '') : String(base.dataUrl || '');
    return {
      id: (data && data.id) || base.id || generateId('img'),
      noteId: String(data.noteId !== undefined ? (data.noteId || '') : (base.noteId || '')),
      role: VALID_IMAGE_ROLES[roleCandidate] ? roleCandidate : 'general',
      caption: String(data.caption !== undefined ? (data.caption || '') : (base.caption || '')),
      dataUrl: dataUrl,
      width: typeof data.width === 'number' && isFinite(data.width) ? data.width : (Number(base.width) || 0),
      height: typeof data.height === 'number' && isFinite(data.height) ? data.height : (Number(base.height) || 0),
      sizeBytes: typeof data.sizeBytes === 'number' && isFinite(data.sizeBytes) ? data.sizeBytes : estimateDataUrlBytes(dataUrl),
      createdAt: data.createdAt || base.createdAt || now
    };
  }

  /**
   * 100% Original Copyright-Safe Starter Sample Data
   * Neutral general-knowledge mock exam (10Q) + original study-method sample note.
   */
  function buildStarterSeed(timestamp) {
    var sampleExam = {
      id: 'sample_exam_general_10q_v1',
      title: '샘플 모의고사 1회 - 일반상식 10문항',
      description: '설치 직후 OMR 5종 양식, 3가지 채점 모드, 원클릭 오답 풀이노트 이관을 바로 체험할 수 있는 창작 샘플 시험입니다.',
      questionCount: 10,
      choiceCount: 4,
      sections: [
        { name: '과학·기술 상식', start: 1, end: 5 },
        { name: '인문·사회 상식', start: 6, end: 10 }
      ],
      answers: {
        '1': 2, '2': 3, '3': 1, '4': 4, '5': 2,
        '6': 3, '7': 1, '8': 4, '9': 2, '10': 1
      },
      explanations: {
        '1': '정답: ② 물(H2O)은 1기압 조건에서 0℃에서 얼고 100℃에서 끓습니다.\n💡 핵심 포인트: 기준 기압(1기압) 조건이 달라지면 끓는점도 함께 변합니다.',
        '2': '정답: ③ 지구 대기에서 가장 높은 비율을 차지하는 기체는 질소(약 78%)이며, 산소는 약 21%입니다.',
        '3': '정답: ① 빛은 진공 상태에서 초속 약 30만 km로 이동하며, 소리보다 훨씬 빠릅니다.',
        '4': '정답: ④ HTTPS는 HTTP에 TLS 암호화를 적용하여 전송 중 데이터를 보호하는 프로토콜입니다.',
        '5': '정답: ② 1킬로바이트(KB)는 국제단위계(SI) 기준 1,000바이트이며, 이진 접두어 1KiB는 1,024바이트입니다.',
        '6': '정답: ③ 수요의 법칙에 따르면 다른 조건이 일정할 때 재화의 가격이 오르면 수요량은 감소합니다.',
        '7': '정답: ① 기회비용은 어떤 선택을 함으로써 포기해야 하는 대안 중 가장 가치가 큰 것의 가치를 뜻합니다.',
        '8': '정답: ④ 민주주의의 삼권분립은 입법부·행정부·사법부 간 견제와 균형을 핵심 원리로 합니다.',
        '9': '정답: ② 유네스코 세계기록유산으로 등재된 훈민정음 해례본은 문자 창제 원리를 체계적으로 설명한 문헌입니다.',
        '10': '정답: ① 복리(Compound Interest)는 원금뿐 아니라 누적된 이자에도 이자가 붙어 시간이 지날수록 증가 폭이 커집니다.'
      },
      explanationImages: {},
      createdAt: timestamp,
      updatedAt: timestamp
    };

    var sampleList = {
      id: 'sample_list_study_guide_v1',
      title: '샘플 풀이노트 · 학습법 & 일반상식',
      description: 'OMR 채점 후 틀린 문제를 보내거나 AI 해설을 붙여넣어 정리하는 기본 노트입니다.',
      icon: '📘',
      color: '#2563eb',
      order: 0,
      sourceExamId: null,
      createdAt: timestamp,
      updatedAt: timestamp
    };

    var sampleNote = {
      id: 'sample_note_spaced_repetition_v1',
      listId: sampleList.id,
      title: '분산 반복 복습과 능동적 인출(블라인드 학습) 원리',
      rawText: [
        '### 핵심 학습 전략',
        '단순히 해설을 눈으로 여러 번 읽는 것보다, **해설을 가리고 스스로 답을 떠올리는 능동적 인출(Active Recall)**이 장기 기억 형성에 훨씬 효과적입니다.',
        '',
        '[정답] ① 간격을 두고 스스로 떠올리는 분산 반복(Spaced Repetition)이 벼락치기보다 기억 유지율이 높다.',
        '',
        '💡 핵심 포인트',
        '- OMR 채점 직후 틀린 문제만 원클릭으로 풀이노트에 모으면 복습 탐색 시간을 절반 이상 줄일 수 있습니다.',
        '- 상단의 **🙈 해설 가리고 풀기** 버튼을 켜고 문제와 핵심 키워드만 보고 답을 먼저 떠올려 보세요.',
        '',
        '⚠️ 주의',
        '- 해설을 읽고 "이해했다"고 느끼는 **유창성 착각**에 빠지기 쉽습니다. 반드시 블라인드 모드로 1회 이상 재확인한 뒤 `마스터`로 변경하세요.',
        '',
        '📐 공식',
        '$$기억 유지율(R) = e^{-(t / S)}$$',
        '',
        '| 복습 시점 | 권장 활동 | 목표 상태 |',
        '| :--- | :--- | :--- |',
        '| 당일 (D+0) | OMR 오답 원클릭 이관 · 핵심 정리 | 😵 헷갈림 |',
        '| 3일 뒤 (D+3) | 블라인드 모드로 해설 가리고 재풀이 | 🔄 복습중 |',
        '| 7일 뒤 (D+7) | 취약 문항만 모아 OMR 오답 재풀이 | ✅ 마스터 |'
      ].join('\n'),
      tags: ['학습법', '블라인드모드', '샘플'],
      status: 'reviewing',
      starred: true,
      imageIds: [],
      sourceExamId: null,
      sourceAttemptId: null,
      sourceQuestionNo: null,
      sourceRef: null,
      createdAt: timestamp,
      updatedAt: timestamp
    };

    return {
      exam: sampleExam,
      list: sampleList,
      note: sampleNote
    };
  }

  /**
   * Create a storage instance backed by IndexedDB (browser) or in-memory Map (Node tests).
   */
  function createStorageInstance(options) {
    options = options || {};
    var useMemory = Boolean(options.inMemory) || typeof indexedDB === 'undefined';

    var memStores = null;
    if (useMemory) {
      memStores = {};
      ALL_STORES.forEach(function (name) { memStores[name] = Object.create(null); });
    }

    var dbInstance = null;
    var dbOpenPromise = null;
    var initPromise = null;

    function reqToPromise(req) {
      return new Promise(function (resolve, reject) {
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('IndexedDB request failed')); };
      });
    }

    function openDb() {
      if (useMemory) return Promise.resolve(null);
      if (dbInstance) return Promise.resolve(dbInstance);
      if (dbOpenPromise) return dbOpenPromise;

      dbOpenPromise = new Promise(function (resolve, reject) {
        var req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          var tx = e.target.transaction;

          if (!db.objectStoreNames.contains(STORE_EXAMS)) {
            db.createObjectStore(STORE_EXAMS, { keyPath: 'id' });
          }

          var attStore = !db.objectStoreNames.contains(STORE_ATTEMPTS)
            ? db.createObjectStore(STORE_ATTEMPTS, { keyPath: 'id' })
            : tx.objectStore(STORE_ATTEMPTS);
          if (!attStore.indexNames.contains('byExamId')) {
            attStore.createIndex('byExamId', 'examId', { unique: false });
          }

          if (!db.objectStoreNames.contains(STORE_LISTS)) {
            db.createObjectStore(STORE_LISTS, { keyPath: 'id' });
          }

          var noteStore = !db.objectStoreNames.contains(STORE_NOTES)
            ? db.createObjectStore(STORE_NOTES, { keyPath: 'id' })
            : tx.objectStore(STORE_NOTES);
          if (!noteStore.indexNames.contains('byListId')) {
            noteStore.createIndex('byListId', 'listId', { unique: false });
          }
          if (!noteStore.indexNames.contains('bySourceRef')) {
            noteStore.createIndex('bySourceRef', 'sourceRef', { unique: false });
          }

          var imgStore = !db.objectStoreNames.contains(STORE_IMAGES)
            ? db.createObjectStore(STORE_IMAGES, { keyPath: 'id' })
            : tx.objectStore(STORE_IMAGES);
          if (!imgStore.indexNames.contains('byNoteId')) {
            imgStore.createIndex('byNoteId', 'noteId', { unique: false });
          }

          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META, { keyPath: 'key' });
          }
        };

        req.onsuccess = function () {
          dbInstance = req.result;
          dbInstance.onversionchange = function () {
            dbInstance.close();
            dbInstance = null;
            dbOpenPromise = null;
          };
          resolve(dbInstance);
        };
        req.onerror = function () {
          dbOpenPromise = null;
          reject(req.error || new Error('StudyOmrDB 열기 실패'));
        };
      });
      return dbOpenPromise;
    }

    function storeOps(storeName, tx) {
      if (useMemory) {
        var bucket = memStores[storeName];
        var keyField = storeName === STORE_META ? 'key' : 'id';
        return {
          get: function (k) {
            return Promise.resolve(bucket[k] !== undefined ? cloneVal(bucket[k]) : undefined);
          },
          getAll: function () {
            return Promise.resolve(Object.keys(bucket).map(function (k) { return cloneVal(bucket[k]); }));
          },
          put: function (rec) {
            bucket[rec[keyField]] = cloneVal(rec);
            return Promise.resolve(rec[keyField]);
          },
          delete: function (k) {
            delete bucket[k];
            return Promise.resolve();
          },
          clear: function () {
            memStores[storeName] = Object.create(null);
            return Promise.resolve();
          },
          count: function () {
            return Promise.resolve(Object.keys(bucket).length);
          },
          getByIndex: function (indexField, value) {
            var list = [];
            Object.keys(bucket).forEach(function (k) {
              var item = bucket[k];
              if (item && item[indexField] === value) list.push(cloneVal(item));
            });
            return Promise.resolve(list);
          }
        };
      }

      var os = tx.objectStore(storeName);
      var indexMap = {
        examId: 'byExamId',
        listId: 'byListId',
        sourceRef: 'bySourceRef',
        noteId: 'byNoteId'
      };
      return {
        get: function (k) { return reqToPromise(os.get(k)); },
        getAll: function () { return reqToPromise(os.getAll()); },
        put: function (rec) { return reqToPromise(os.put(rec)); },
        delete: function (k) { return reqToPromise(os.delete(k)); },
        clear: function () { return reqToPromise(os.clear()); },
        count: function () { return reqToPromise(os.count()); },
        getByIndex: function (field, value) {
          var idxName = indexMap[field] || field;
          return reqToPromise(os.index(idxName).getAll(IDBKeyRange.only(value)));
        }
      };
    }

    function runTx(storeNames, mode, fn) {
      if (useMemory) {
        var fakeTx = { store: function (name) { return storeOps(name, null); } };
        return Promise.resolve().then(function () { return fn(fakeTx); });
      }
      return openDb().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(storeNames, mode);
          var settled = false;
          var resultValue;
          tx.oncomplete = function () {
            if (!settled) { settled = true; resolve(resultValue); }
          };
          tx.onerror = function () {
            if (!settled) { settled = true; reject(tx.error || new Error('Transaction error')); }
          };
          tx.onabort = function () {
            if (!settled) { settled = true; reject(tx.error || new Error('Transaction aborted')); }
          };
          var helperTx = { store: function (name) { return storeOps(name, tx); } };
          Promise.resolve()
            .then(function () { return fn(helperTx); })
            .then(function (res) { resultValue = res; })
            .catch(function (err) {
              if (!settled) {
                settled = true;
                try { tx.abort(); } catch (_e) {}
                reject(err);
              }
            });
        });
      });
    }

    function loadTombstones(metaStore) {
      return metaStore.get(TOMBSTONE_META_KEY).then(function (rec) {
        var val = (rec && rec.value) || {};
        return {
          exams: Object.assign({}, val.exams || {}),
          attempts: Object.assign({}, val.attempts || {}),
          study_lists: Object.assign({}, val.study_lists || {}),
          study_notes: Object.assign({}, val.study_notes || {})
        };
      });
    }

    function saveTombstones(metaStore, tombs) {
      return metaStore.put({
        key: TOMBSTONE_META_KEY,
        value: tombs,
        updatedAt: nowIso()
      });
    }

    function init() {
      if (initPromise) return initPromise;
      initPromise = runTx([STORE_EXAMS, STORE_LISTS, STORE_NOTES, STORE_META], 'readwrite', function (tx) {
        var meta = tx.store(STORE_META);
        return meta.get('seeded_v1').then(function (rec) {
          if (rec && rec.value === true) return { initialized: true, seeded: false };
          var now = nowIso();
          var seed = buildStarterSeed(now);
          return Promise.all([
            tx.store(STORE_EXAMS).put(seed.exam),
            tx.store(STORE_LISTS).put(seed.list),
            tx.store(STORE_NOTES).put(seed.note),
            meta.put({ key: 'seeded_v1', value: true, updatedAt: now })
          ]).then(function () {
            return { initialized: true, seeded: true };
          });
        });
      }).catch(function (err) {
        initPromise = null;
        throw err;
      });
      return initPromise;
    }

    /* ==================== EXAMS ==================== */
    function getExams() {
      return runTx([STORE_EXAMS], 'readonly', function (tx) {
        return tx.store(STORE_EXAMS).getAll().then(function (list) {
          list = list || [];
          list.sort(function (a, b) { return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt); });
          return list;
        });
      });
    }

    function getExam(id) {
      if (!id) return Promise.resolve(null);
      return runTx([STORE_EXAMS], 'readonly', function (tx) {
        return tx.store(STORE_EXAMS).get(String(id)).then(function (r) { return r || null; });
      });
    }

    function saveExam(data) {
      return runTx([STORE_EXAMS, STORE_META], 'readwrite', function (tx) {
        var exStore = tx.store(STORE_EXAMS);
        var meta = tx.store(STORE_META);
        return Promise.all([
          (data && data.id) ? exStore.get(String(data.id)) : Promise.resolve(null),
          loadTombstones(meta)
        ]).then(function (res) {
          var rec = normalizeExamRecord(data || {}, res[0]);
          var tombs = res[1];
          var ops = [exStore.put(rec)];
          if (tombs.exams[rec.id]) {
            delete tombs.exams[rec.id];
            ops.push(saveTombstones(meta, tombs));
          }
          return Promise.all(ops).then(function () { return rec; });
        });
      });
    }

    function deleteExam(examId) {
      if (!examId) return Promise.resolve();
      var targetId = String(examId);
      return runTx([STORE_EXAMS, STORE_ATTEMPTS, STORE_META], 'readwrite', function (tx) {
        var exStore = tx.store(STORE_EXAMS);
        var attStore = tx.store(STORE_ATTEMPTS);
        var meta = tx.store(STORE_META);
        return Promise.all([
          attStore.getByIndex('examId', targetId),
          loadTombstones(meta)
        ]).then(function (res) {
          var linkedAttempts = res[0] || [];
          var tombs = res[1];
          var ts = nowIso();
          tombs.exams[targetId] = ts;
          var ops = [exStore.delete(targetId)];
          linkedAttempts.forEach(function (a) {
            tombs.attempts[a.id] = ts;
            ops.push(attStore.delete(a.id));
          });
          ops.push(saveTombstones(meta, tombs));
          return Promise.all(ops);
        });
      });
    }

    /* ==================== ATTEMPTS ==================== */
    function getAttempts(examId) {
      return runTx([STORE_ATTEMPTS], 'readonly', function (tx) {
        var store = tx.store(STORE_ATTEMPTS);
        var p = examId ? store.getByIndex('examId', String(examId)) : store.getAll();
        return p.then(function (list) {
          list = list || [];
          list.sort(function (a, b) { return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt); });
          return list;
        });
      });
    }

    function getAttempt(id) {
      if (!id) return Promise.resolve(null);
      return runTx([STORE_ATTEMPTS], 'readonly', function (tx) {
        return tx.store(STORE_ATTEMPTS).get(String(id)).then(function (r) { return r || null; });
      });
    }

    function saveAttempt(data) {
      return runTx([STORE_ATTEMPTS, STORE_EXAMS], 'readwrite', function (tx) {
        var attStore = tx.store(STORE_ATTEMPTS);
        var exStore = tx.store(STORE_EXAMS);
        return ((data && data.id) ? attStore.get(String(data.id)) : Promise.resolve(null)).then(function (existing) {
          var rec = normalizeAttemptRecord(data || {}, existing);
          var ops = [attStore.put(rec)];
          if (rec.examId) {
            ops.push(exStore.get(rec.examId).then(function (ex) {
              if (ex) {
                ex.updatedAt = rec.updatedAt;
                return exStore.put(ex);
              }
            }));
          }
          return Promise.all(ops).then(function () { return rec; });
        });
      });
    }

    function deleteAttempt(id) {
      if (!id) return Promise.resolve();
      var targetId = String(id);
      return runTx([STORE_ATTEMPTS, STORE_META], 'readwrite', function (tx) {
        var meta = tx.store(STORE_META);
        return loadTombstones(meta).then(function (tombs) {
          tombs.attempts[targetId] = nowIso();
          return Promise.all([
            tx.store(STORE_ATTEMPTS).delete(targetId),
            saveTombstones(meta, tombs)
          ]);
        });
      });
    }

    /* ==================== STUDY LISTS ==================== */
    function getLists() {
      return runTx([STORE_LISTS], 'readonly', function (tx) {
        return tx.store(STORE_LISTS).getAll().then(function (lists) {
          lists = lists || [];
          lists.sort(function (a, b) {
            var ao = typeof a.order === 'number' ? a.order : 0;
            var bo = typeof b.order === 'number' ? b.order : 0;
            if (ao !== bo) return ao - bo;
            return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt);
          });
          return lists;
        });
      });
    }

    function saveList(data) {
      return runTx([STORE_LISTS, STORE_META], 'readwrite', function (tx) {
        var store = tx.store(STORE_LISTS);
        var meta = tx.store(STORE_META);
        return Promise.all([
          (data && data.id) ? store.get(String(data.id)) : Promise.resolve(null),
          loadTombstones(meta)
        ]).then(function (res) {
          var rec = normalizeListRecord(data || {}, res[0]);
          var tombs = res[1];
          var ops = [store.put(rec)];
          if (tombs.study_lists[rec.id]) {
            delete tombs.study_lists[rec.id];
            ops.push(saveTombstones(meta, tombs));
          }
          return Promise.all(ops).then(function () { return rec; });
        });
      });
    }

    function deleteList(listId) {
      if (!listId) return Promise.resolve();
      var targetId = String(listId);
      return runTx([STORE_LISTS, STORE_NOTES, STORE_IMAGES, STORE_META], 'readwrite', function (tx) {
        var listStore = tx.store(STORE_LISTS);
        var noteStore = tx.store(STORE_NOTES);
        var imgStore = tx.store(STORE_IMAGES);
        var meta = tx.store(STORE_META);

        return Promise.all([
          noteStore.getByIndex('listId', targetId),
          loadTombstones(meta)
        ]).then(function (res) {
          var notes = res[0] || [];
          var tombs = res[1];
          var ts = nowIso();
          tombs.study_lists[targetId] = ts;

          var imgLookups = notes.map(function (n) {
            return imgStore.getByIndex('noteId', n.id);
          });
          return Promise.all(imgLookups).then(function (imgArrays) {
            var ops = [listStore.delete(targetId)];
            var seenImg = Object.create(null);
            notes.forEach(function (n, idx) {
              tombs.study_notes[n.id] = ts;
              ops.push(noteStore.delete(n.id));
              (n.imageIds || []).forEach(function (iid) { seenImg[iid] = true; });
              (imgArrays[idx] || []).forEach(function (img) { if (img && img.id) seenImg[img.id] = true; });
            });
            Object.keys(seenImg).forEach(function (iid) { ops.push(imgStore.delete(iid)); });
            ops.push(saveTombstones(meta, tombs));
            return Promise.all(ops);
          });
        });
      });
    }

    /* ==================== STUDY NOTES ==================== */
    function getNotes(listId) {
      return runTx([STORE_NOTES], 'readonly', function (tx) {
        var store = tx.store(STORE_NOTES);
        var p = listId ? store.getByIndex('listId', String(listId)) : store.getAll();
        return p.then(function (notes) {
          notes = notes || [];
          notes.sort(function (a, b) { return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt); });
          return notes;
        });
      });
    }

    function getNote(noteId) {
      if (!noteId) return Promise.resolve(null);
      return runTx([STORE_NOTES], 'readonly', function (tx) {
        return tx.store(STORE_NOTES).get(String(noteId)).then(function (r) { return r || null; });
      });
    }

    function getNoteBySourceRef(sourceRef) {
      if (!sourceRef) return Promise.resolve(null);
      return runTx([STORE_NOTES], 'readonly', function (tx) {
        return tx.store(STORE_NOTES).getByIndex('sourceRef', String(sourceRef)).then(function (list) {
          return (list && list.length > 0) ? list[0] : null;
        });
      });
    }

    function saveNote(data) {
      return runTx([STORE_NOTES, STORE_LISTS, STORE_META], 'readwrite', function (tx) {
        var noteStore = tx.store(STORE_NOTES);
        var listStore = tx.store(STORE_LISTS);
        var meta = tx.store(STORE_META);
        return Promise.all([
          (data && data.id) ? noteStore.get(String(data.id)) : Promise.resolve(null),
          loadTombstones(meta)
        ]).then(function (res) {
          var rec = normalizeNoteRecord(data || {}, res[0]);
          var tombs = res[1];
          var ops = [noteStore.put(rec)];
          if (tombs.study_notes[rec.id]) {
            delete tombs.study_notes[rec.id];
            ops.push(saveTombstones(meta, tombs));
          }
          if (rec.listId) {
            ops.push(listStore.get(rec.listId).then(function (parent) {
              if (parent) {
                parent.updatedAt = rec.updatedAt;
                return listStore.put(parent);
              }
            }));
          }
          return Promise.all(ops).then(function () { return rec; });
        });
      });
    }

    function deleteNote(noteId) {
      if (!noteId) return Promise.resolve();
      var targetId = String(noteId);
      return runTx([STORE_NOTES, STORE_IMAGES, STORE_META], 'readwrite', function (tx) {
        var noteStore = tx.store(STORE_NOTES);
        var imgStore = tx.store(STORE_IMAGES);
        var meta = tx.store(STORE_META);
        return Promise.all([
          noteStore.get(targetId),
          imgStore.getByIndex('noteId', targetId),
          loadTombstones(meta)
        ]).then(function (res) {
          var note = res[0];
          var imgs = res[1] || [];
          var tombs = res[2];
          tombs.study_notes[targetId] = nowIso();
          var seenImg = Object.create(null);
          if (note && Array.isArray(note.imageIds)) {
            note.imageIds.forEach(function (iid) { seenImg[iid] = true; });
          }
          imgs.forEach(function (im) { if (im && im.id) seenImg[im.id] = true; });
          var ops = [noteStore.delete(targetId), saveTombstones(meta, tombs)];
          Object.keys(seenImg).forEach(function (iid) { ops.push(imgStore.delete(iid)); });
          return Promise.all(ops);
        });
      });
    }

    /* ==================== IMAGES ==================== */
    function saveImage(data) {
      return runTx([STORE_IMAGES], 'readwrite', function (tx) {
        var store = tx.store(STORE_IMAGES);
        return ((data && data.id) ? store.get(String(data.id)) : Promise.resolve(null)).then(function (existing) {
          var rec = normalizeImageRecord(data || {}, existing);
          return store.put(rec).then(function () { return rec; });
        });
      });
    }

    function getImagesByIds(ids) {
      if (!Array.isArray(ids) || !ids.length) return Promise.resolve([]);
      return runTx([STORE_IMAGES], 'readonly', function (tx) {
        var store = tx.store(STORE_IMAGES);
        return Promise.all(ids.map(function (id) { return store.get(String(id)); })).then(function (list) {
          return list.filter(Boolean);
        });
      });
    }

    function deleteImage(imageId) {
      if (!imageId) return Promise.resolve();
      return runTx([STORE_IMAGES], 'readwrite', function (tx) {
        return tx.store(STORE_IMAGES).delete(String(imageId));
      });
    }

    function compressImageFile(fileOrBlob, maxDim, quality) {
      var targetMaxDim = typeof maxDim === 'number' && maxDim > 0 ? maxDim : 1600;
      var targetQuality = typeof quality === 'number' && quality > 0 && quality <= 1 ? quality : 0.84;
      return new Promise(function (resolve, reject) {
        if (typeof FileReader === 'undefined') {
          reject(new Error('FileReader를 사용할 수 없는 환경입니다.'));
          return;
        }
        var reader = new FileReader();
        reader.onerror = function () { reject(new Error('이미지 파일 읽기 실패')); };
        reader.onload = function () {
          var rawUrl = reader.result;
          if (typeof Image === 'undefined' || typeof document === 'undefined') {
            resolve({ dataUrl: rawUrl, width: 0, height: 0, sizeBytes: estimateDataUrlBytes(rawUrl) });
            return;
          }
          var img = new Image();
          img.onerror = function () {
            resolve({ dataUrl: rawUrl, width: 0, height: 0, sizeBytes: estimateDataUrlBytes(rawUrl) });
          };
          img.onload = function () {
            var ow = img.naturalWidth || img.width;
            var oh = img.naturalHeight || img.height;
            var scale = Math.min(1, targetMaxDim / Math.max(ow || 1, oh || 1));
            var tw = Math.max(1, Math.round(ow * scale));
            var th = Math.max(1, Math.round(oh * scale));
            var canvas = document.createElement('canvas');
            canvas.width = tw;
            canvas.height = th;
            var ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, tw, th);
            ctx.drawImage(img, 0, 0, tw, th);
            var outUrl = canvas.toDataURL('image/jpeg', targetQuality);
            resolve({
              dataUrl: outUrl,
              width: tw,
              height: th,
              sizeBytes: estimateDataUrlBytes(outUrl)
            });
          };
          img.src = rawUrl;
        };
        reader.readAsDataURL(fileOrBlob);
      });
    }

    /* ==================== KILLER FEATURE: OMR -> STUDY NOTE TRANSFER ==================== */
    function buildWrongNoteMarkdown(item, examTitle) {
      var userLabel = item.userAnswer ? (item.userAnswer + '번') : '미표기';
      var correctLabel = item.correctAnswer ? (item.correctAnswer + '번') : '미등록';
      var lines = [
        '### ' + examTitle + ' · ' + item.questionNo + '번 오답 정리',
        '',
        '[정답] ' + correctLabel + ' (내 선택: ' + userLabel + ')',
        '',
        '| 구분 | 내용 |',
        '| :--- | :--- |',
        '| 시험 | ' + examTitle + ' |',
        '| 과목 | ' + (item.sectionName || '전체 문항') + ' |',
        '| 문항 번호 | ' + item.questionNo + '번 |',
        '| 내 선택 | ' + userLabel + ' |',
        '| 정답 | ' + correctLabel + ' |'
      ];

      if (item.explanation && String(item.explanation).trim()) {
        lines.push('', '### 해설', String(item.explanation).trim());
      } else {
        lines.push('', '💡 핵심 포인트', '- 문제집의 지문과 선택지를 확인하고 틀린 이유를 한 줄로 메모해 두세요.');
      }

      lines.push(
        '',
        '⚠️ 주의',
        '- 블라인드 학습 모드로 해설을 가린 뒤 스스로 정답 근거를 설명할 수 있을 때 마스터로 변경하세요.'
      );
      return lines.join('\n');
    }

    /**
     * Transfer wrong/unanswered questions from a graded OMR attempt into StudyNotes
     * inside unified StudyOmrDB with deterministic deduplication via sourceRef.
     */
    async function transferWrongAnswersToNotes(attempt, options) {
      options = options || {};
      if (!attempt || typeof attempt !== 'object') {
        throw new Error('이관할 채점 기록이 없습니다.');
      }

      // Extract wrong items if not explicitly provided
      var items = Array.isArray(options.wrongItems) ? options.wrongItems : null;
      if (!items) {
        var qCount = Math.max(1, parseInt(attempt.questionCount, 10) || 40);
        var activeQs = Array.isArray(attempt.activeQuestions) && attempt.activeQuestions.length
          ? attempt.activeQuestions
          : null;
        var targets = activeQs || [];
        if (!activeQs) {
          for (var i = 1; i <= qCount; i++) targets.push(i);
        }
        var sections = Array.isArray(attempt.sections) ? attempt.sections : [];
        var sourceScope = attempt.examId || attempt.id || 'temp';
        items = [];
        for (var idx = 0; idx < targets.length; idx++) {
          var q = targets[idx];
          var k = String(q);
          var cAns = parseInt((attempt.answers || {})[k], 10) || 0;
          var uAns = parseInt((attempt.userMarks || {})[k], 10) || 0;
          if (cAns > 0 && uAns !== cAns) {
            var secName = '전체 문항';
            for (var s = 0; s < sections.length; s++) {
              if (q >= sections[s].start && q <= sections[s].end) {
                secName = sections[s].name;
                break;
              }
            }
            items.push({
              questionNo: q,
              sectionName: secName,
              userAnswer: uAns || null,
              correctAnswer: cAns,
              explanation: (attempt.explanations || {})[k] || '',
              explanationImage: (attempt.explanationImages || {})[k] || '',
              sourceRef: 'omr::' + sourceScope + '::q' + q
            });
          }
        }
      }

      if (!items.length) {
        return {
          list: null,
          addedCount: 0,
          skippedCount: 0,
          updatedCount: 0,
          createdNoteIds: [],
          skippedQuestionNos: []
        };
      }

      // 1. Resolve or auto-create target Study List
      var baseTitle = String(attempt.title || 'OMR 시험')
        .replace(/\s*\(\d+회독\)\s*$/, '')
        .replace(/\s*·\s*오답\s*재풀이.*$/, '')
        .trim();
      var allLists = await getLists();
      var targetList = null;

      if (options.listId) {
        targetList = allLists.find(function (l) { return l.id === options.listId; }) || null;
      }
      if (!targetList && attempt.examId) {
        targetList = allLists.find(function (l) { return l.sourceExamId === attempt.examId; }) || null;
      }
      var autoListTitle = 'OMR 오답 · ' + baseTitle;
      if (!targetList) {
        targetList = allLists.find(function (l) { return l.title === autoListTitle; }) || null;
      }
      if (!targetList) {
        targetList = await saveList({
          title: autoListTitle,
          description: 'OMR 채점 결과에서 원클릭으로 이관된 오답 풀이노트입니다.',
          icon: '🎯',
          color: '#dc2626',
          order: allLists.length,
          sourceExamId: attempt.examId || null
        });
      }

      // 2. Transfer each wrong item with sourceRef deduplication
      var addedCount = 0;
      var skippedCount = 0;
      var updatedCount = 0;
      var createdNoteIds = [];
      var skippedQuestionNos = [];

      for (var j = 0; j < items.length; j++) {
        var item = items[j];
        var refKey = item.sourceRef || ('omr::' + (attempt.examId || attempt.id) + '::q' + item.questionNo);
        var existing = await getNoteBySourceRef(refKey);

        if (existing) {
          if (options.updateExisting) {
            existing.rawText = buildWrongNoteMarkdown(item, baseTitle);
            existing.status = 'confused';
            existing.sourceAttemptId = attempt.id || existing.sourceAttemptId;
            await saveNote(existing);
            updatedCount++;
          } else {
            skippedCount++;
            skippedQuestionNos.push(item.questionNo);
          }
          continue;
        }

        var tags = ['OMR오답'];
        if (item.sectionName && item.sectionName !== '전체 문항') {
          tags.push(item.sectionName.replace(/\s+/g, ''));
        }
        tags.push(item.questionNo + '번');

        var noteTitle = '[' + item.questionNo + '번] ' + (item.sectionName && item.sectionName !== '전체 문항' ? (item.sectionName + ' · ') : '') + baseTitle;
        var savedNote = await saveNote({
          listId: targetList.id,
          title: noteTitle,
          rawText: buildWrongNoteMarkdown(item, baseTitle),
          tags: tags,
          status: 'confused',
          starred: false,
          imageIds: [],
          sourceExamId: attempt.examId || null,
          sourceAttemptId: attempt.id || null,
          sourceQuestionNo: item.questionNo,
          sourceRef: refKey
        });

        if (item.explanationImage && String(item.explanationImage).indexOf('data:image/') === 0) {
          var savedImg = await saveImage({
            noteId: savedNote.id,
            role: 'explanation',
            caption: item.questionNo + '번 해설 도표',
            dataUrl: item.explanationImage
          });
          await saveNote({
            id: savedNote.id,
            imageIds: [savedImg.id]
          });
        }

        addedCount++;
        createdNoteIds.push(savedNote.id);
      }

      return {
        list: targetList,
        addedCount: addedCount,
        skippedCount: skippedCount,
        updatedCount: updatedCount,
        createdNoteIds: createdNoteIds,
        skippedQuestionNos: skippedQuestionNos
      };
    }

    /* ==================== SYNC, BACKUP & STATS ==================== */
    function getTombstones() {
      return runTx([STORE_META], 'readonly', function (tx) {
        return loadTombstones(tx.store(STORE_META));
      });
    }

    function exportAllJson() {
      return runTx(ALL_STORES, 'readonly', function (tx) {
        return Promise.all([
          tx.store(STORE_EXAMS).getAll(),
          tx.store(STORE_ATTEMPTS).getAll(),
          tx.store(STORE_LISTS).getAll(),
          tx.store(STORE_NOTES).getAll(),
          tx.store(STORE_IMAGES).getAll()
        ]).then(function (res) {
          return JSON.stringify({
            app: 'StudyOMR',
            version: 1,
            exportedAt: nowIso(),
            exams: res[0] || [],
            attempts: res[1] || [],
            study_lists: res[2] || [],
            study_notes: res[3] || [],
            images: res[4] || []
          }, null, 2);
        });
      });
    }

    function importAllJson(jsonString, mode) {
      var importMode = mode || 'merge';
      var parsed = typeof jsonString === 'string' ? JSON.parse(jsonString) : jsonString;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('올바른 JSON 백업 형식이 아닙니다.');
      }
      if (parsed.app !== 'StudyOMR' && parsed.app !== 'OmrMaster' && parsed.app !== 'SolveNote') {
        throw new Error('지원하지 않는 백업 파일입니다.');
      }

      var exams = Array.isArray(parsed.exams) ? parsed.exams : [];
      var attempts = Array.isArray(parsed.attempts) ? parsed.attempts : [];
      var lists = Array.isArray(parsed.study_lists) ? parsed.study_lists : (Array.isArray(parsed.lists) ? parsed.lists : []);
      var notes = Array.isArray(parsed.study_notes) ? parsed.study_notes : (Array.isArray(parsed.notes) ? parsed.notes : []);
      var images = Array.isArray(parsed.images) ? parsed.images : [];

      return runTx(ALL_STORES, 'readwrite', function (tx) {
        var prep = importMode === 'replace'
          ? Promise.all([
              tx.store(STORE_EXAMS).clear(),
              tx.store(STORE_ATTEMPTS).clear(),
              tx.store(STORE_LISTS).clear(),
              tx.store(STORE_NOTES).clear(),
              tx.store(STORE_IMAGES).clear()
            ])
          : Promise.resolve();

        return prep.then(function () {
          var ops = [];
          exams.forEach(function (e) {
            ops.push(tx.store(STORE_EXAMS).put(normalizeExamRecord(Object.assign({ _preserveUpdatedAt: true }, e))));
          });
          attempts.forEach(function (a) {
            ops.push(tx.store(STORE_ATTEMPTS).put(normalizeAttemptRecord(Object.assign({ _preserveUpdatedAt: true }, a))));
          });
          lists.forEach(function (l) {
            ops.push(tx.store(STORE_LISTS).put(normalizeListRecord(Object.assign({ _preserveUpdatedAt: true }, l))));
          });
          notes.forEach(function (n) {
            ops.push(tx.store(STORE_NOTES).put(normalizeNoteRecord(Object.assign({ _preserveUpdatedAt: true }, n))));
          });
          images.forEach(function (im) {
            ops.push(tx.store(STORE_IMAGES).put(normalizeImageRecord(im)));
          });
          ops.push(tx.store(STORE_META).put({ key: 'seeded_v1', value: true, updatedAt: nowIso() }));
          return Promise.all(ops).then(function () {
            return {
              examsCount: exams.length,
              attemptsCount: attempts.length,
              listsCount: lists.length,
              notesCount: notes.length,
              imagesCount: images.length
            };
          });
        });
      });
    }

    function clearAllData() {
      return runTx(ALL_STORES, 'readwrite', function (tx) {
        return Promise.all(ALL_STORES.map(function (s) { return tx.store(s).clear(); })).then(function () {
          initPromise = null;
          return true;
        });
      });
    }

    function getStats() {
      return runTx([STORE_EXAMS, STORE_ATTEMPTS, STORE_LISTS, STORE_NOTES, STORE_IMAGES], 'readonly', function (tx) {
        return Promise.all([
          tx.store(STORE_EXAMS).count(),
          tx.store(STORE_ATTEMPTS).getAll(),
          tx.store(STORE_LISTS).count(),
          tx.store(STORE_NOTES).getAll(),
          tx.store(STORE_IMAGES).getAll()
        ]).then(function (res) {
          var attempts = res[1] || [];
          var notes = res[3] || [];
          var images = res[4] || [];
          var mastered = notes.filter(function (n) { return n.status === 'mastered'; }).length;
          var totalImageBytes = images.reduce(function (acc, im) {
            return acc + (im && typeof im.sizeBytes === 'number' ? im.sizeBytes : estimateDataUrlBytes(im && im.dataUrl));
          }, 0);
          return {
            examCount: res[0] || 0,
            attemptCount: attempts.length,
            gradedCount: attempts.filter(function (a) { return a.graded; }).length,
            listCount: res[2] || 0,
            noteCount: notes.length,
            masteredCount: mastered,
            imageCount: images.length,
            totalImageBytes: totalImageBytes
          };
        });
      });
    }

    return {
      DB_NAME: DB_NAME,
      init: init,
      getExams: getExams,
      getExam: getExam,
      saveExam: saveExam,
      deleteExam: deleteExam,
      getAttempts: getAttempts,
      getAttempt: getAttempt,
      saveAttempt: saveAttempt,
      deleteAttempt: deleteAttempt,
      getLists: getLists,
      saveList: saveList,
      deleteList: deleteList,
      getNotes: getNotes,
      getNote: getNote,
      getNoteBySourceRef: getNoteBySourceRef,
      saveNote: saveNote,
      deleteNote: deleteNote,
      saveImage: saveImage,
      getImagesByIds: getImagesByIds,
      deleteImage: deleteImage,
      compressImageFile: compressImageFile,
      transferWrongAnswersToNotes: transferWrongAnswersToNotes,
      getTombstones: getTombstones,
      exportAllJson: exportAllJson,
      importAllJson: importAllJson,
      clearAllData: clearAllData,
      getStats: getStats,
      toTimestamp: toTimestamp
    };
  }

  var defaultInstance = createStorageInstance();
  defaultInstance.createStorageInstance = createStorageInstance;

  if (root && typeof root === 'object') root.StudyOmrStorage = defaultInstance;
  if (typeof module !== 'undefined' && module.exports) module.exports = defaultInstance;
})(typeof window !== 'undefined' ? window : globalThis);
