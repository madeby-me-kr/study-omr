/**
 * StudyOMR Commercial Sync, Plan & WebView-Safe Backup Adapter (StudySyncAdapter)
 * - Commercial subscription/credit tier definitions (Free / Pro / 1-Month Focus Pass)
 * - Supabase multi-table two-way sync diff planner (exams, attempts, study_lists, study_notes)
 * - WebView-compatible safe JSON backup export/import helpers (Blob + Share + Clipboard + Modal fallback)
 */
(function (root) {
  'use strict';

  var SYNC_CFG_KEY = 'studyomr_sync_config_v1';

  var PLAN_TIERS = [
    {
      id: 'free',
      name: '무료 기본 (Free)',
      priceLabel: '무료',
      creditsLabel: '가입 20 + 광고 무료 충전 (일 최대 +25)',
      features: [
        'OMR 5종 + 카드형 무제한 채점',
        '오프라인 PDF 답지 자동 파싱 무제한',
        '로컬 풀이노트 · 블라인드 학습 · 포매터 무제한',
        'Android 앱 보상형 광고 시청으로 매일 +5 AI 크레딧 무료 충전 (일 5회)'
      ]
    },
    {
      id: 'pro',
      name: 'Pro 플랜',
      priceLabel: '프로모션 · 코드 적용',
      creditsLabel: '매월 150 AI 크레딧',
      badge: '확장',
      features: [
        'AI 답지/해설 인식 · 다중 문제 자동 크롭 대폭 확대',
        'Supabase 멀티기기 실시간 클라우드 동기화',
        '클라우드 이미지 저장소 2GB',
        '과목별·취약 문항·회독 추이 심화 리포트'
      ]
    },
    {
      id: 'pass_30d',
      name: '1개월 집중 패스',
      priceLabel: '이용권 · 프로모션 코드',
      creditsLabel: '200 AI 크레딧 즉시 지급 (30일)',
      badge: '시험 직전 추천',
      features: [
        '30일 단기 집중 학습용 이용권 코드 적용',
        'Pro 전체 기능 + 대용량 200 AI 크레딧',
        '만료 후에도 로컬/클라우드 노트 열람 및 JSON 백업 유지'
      ]
    }
  ];

  var DEFAULT_SYNC_CONFIG = {
    mode: 'local_only', // 'local_only' | 'supabase'
    supabaseUrl: '',
    supabaseAnonKey: '',
    userEmail: '',
    autoSync: true,
    lastSyncedAt: ''
  };

  function toTs(val) {
    if (typeof val === 'number' && isFinite(val)) return val;
    if (typeof val === 'string' && val) {
      var p = Date.parse(val);
      if (!isNaN(p)) return p;
    }
    return 0;
  }

  function loadConfig() {
    var cfg = Object.assign({}, DEFAULT_SYNC_CONFIG);
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(SYNC_CFG_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (parsed.mode === 'local_only' || parsed.mode === 'supabase') cfg.mode = parsed.mode;
            if (typeof parsed.supabaseUrl === 'string') cfg.supabaseUrl = parsed.supabaseUrl.trim();
            if (typeof parsed.supabaseAnonKey === 'string') cfg.supabaseAnonKey = parsed.supabaseAnonKey.trim();
            if (typeof parsed.userEmail === 'string') cfg.userEmail = parsed.userEmail.trim();
            cfg.autoSync = parsed.autoSync !== false;
            if (typeof parsed.lastSyncedAt === 'string') cfg.lastSyncedAt = parsed.lastSyncedAt;
          }
        }
      }
    } catch (_e) {}
    return cfg;
  }

  function saveConfig(next) {
    var merged = Object.assign({}, loadConfig(), next || {});
    merged.supabaseUrl = String(merged.supabaseUrl || '').trim();
    merged.supabaseAnonKey = String(merged.supabaseAnonKey || '').trim();
    merged.userEmail = String(merged.userEmail || '').trim();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(merged));
      }
    } catch (_e) {}
    return merged;
  }

  function isSupabaseConfigured(cfg) {
    cfg = cfg || loadConfig();
    return cfg.mode === 'supabase' && /^https:\/\/.+/i.test(cfg.supabaseUrl) && Boolean(cfg.supabaseAnonKey);
  }

  function diffCollection(localList, remoteList, localDelMap, remoteDelMap) {
    var localMap = Object.create(null);
    (localList || []).forEach(function (x) { if (x && x.id) localMap[x.id] = x; });
    var remoteMap = Object.create(null);
    (remoteList || []).forEach(function (x) { if (x && x.id) remoteMap[x.id] = x; });

    var allIds = Object.create(null);
    Object.keys(localMap).forEach(function (id) { allIds[id] = true; });
    Object.keys(remoteMap).forEach(function (id) { allIds[id] = true; });

    var toSaveLocal = [];
    var toPushRemote = [];
    var toDeleteLocal = [];
    var toDeleteRemote = [];

    Object.keys(allIds).forEach(function (id) {
      var l = localMap[id];
      var r = remoteMap[id];
      var lDel = toTs(localDelMap && localDelMap[id]);
      var rDel = toTs(remoteDelMap && remoteDelMap[id]);

      if (l && !r) {
        if (rDel > toTs(l.updatedAt || l.createdAt)) toDeleteLocal.push(id);
        else toPushRemote.push(l);
      } else if (r && !l) {
        if (lDel > toTs(r.updatedAt || r.createdAt)) toDeleteRemote.push({ id: id, deletedAt: localDelMap[id] });
        else toSaveLocal.push(r);
      } else if (l && r) {
        var lTs = toTs(l.updatedAt || l.createdAt);
        var rTs = toTs(r.updatedAt || r.createdAt);
        if (rTs - lTs > 1500) toSaveLocal.push(r);
        else if (lTs - rTs > 1500) toPushRemote.push(l);
      }
    });

    return {
      toSaveLocal: toSaveLocal,
      toPushRemote: toPushRemote,
      toDeleteLocal: toDeleteLocal,
      toDeleteRemote: toDeleteRemote
    };
  }

  /**
   * Pure two-way diff planner across all 4 synced entities (exams, attempts, study_lists, study_notes).
   */
  function planTwoWaySync(state) {
    state = state || {};
    var lDel = state.localDeleted || {};
    var rDel = state.remoteDeleted || {};
    return {
      exams: diffCollection(state.localExams, state.remoteExams, lDel.exams, rDel.exams),
      attempts: diffCollection(state.localAttempts, state.remoteAttempts, lDel.attempts, rDel.attempts),
      study_lists: diffCollection(state.localLists, state.remoteLists, lDel.study_lists, rDel.study_lists),
      study_notes: diffCollection(state.localNotes, state.remoteNotes, lDel.study_notes, rDel.study_notes)
    };
  }

  /**
   * WebView-compatible safe JSON export:
   * 1) Try Web Share API with File (Android Capacitor / modern mobile browsers)
   * 2) Fallback to Blob anchor download (desktop/mobile web)
   * 3) Always returns the JSON text so UI can also show a copyable fallback modal in strict WebViews.
   */
  async function exportBackupSafe(jsonString, filename) {
    var fname = filename || ('studyomr-backup-' + new Date().toISOString().slice(0, 10) + '.json');

    // Attempt 1: Web Share API (best on Android WebView / mobile PWA)
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File !== 'undefined') {
        var file = new File([jsonString], fname, { type: 'application/json' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: 'StudyOMR 백업 파일',
            text: 'StudyOMR 시험·풀이노트 통합 백업 JSON입니다.',
            files: [file]
          });
          return { method: 'share', filename: fname, json: jsonString };
        }
      }
    } catch (shareErr) {
      // If user explicitly cancelled share sheet, don't force download
      if (shareErr && shareErr.name === 'AbortError') {
        return { method: 'cancelled', filename: fname, json: jsonString };
      }
    }

    // Attempt 2: Standard Blob download (works in browsers and permissive WebViews)
    try {
      if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
        var blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = fname;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        return { method: 'download', filename: fname, json: jsonString };
      }
    } catch (_dlErr) {}

    return { method: 'manual', filename: fname, json: jsonString };
  }

  function validateBackupJson(rawText) {
    var parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, reason: 'JSON 객체 형식이 아닙니다.' };
    }
    if (parsed.app !== 'StudyOMR' && parsed.app !== 'OmrMaster' && parsed.app !== 'SolveNote') {
      return { valid: false, reason: 'StudyOMR 호환 백업 파일이 아닙니다.' };
    }
    return {
      valid: true,
      app: parsed.app,
      examsCount: Array.isArray(parsed.exams) ? parsed.exams.length : 0,
      attemptsCount: Array.isArray(parsed.attempts) ? parsed.attempts.length : 0,
      listsCount: Array.isArray(parsed.study_lists) ? parsed.study_lists.length : (Array.isArray(parsed.lists) ? parsed.lists.length : 0),
      notesCount: Array.isArray(parsed.study_notes) ? parsed.study_notes.length : (Array.isArray(parsed.notes) ? parsed.notes.length : 0)
    };
  }

  var StudySyncAdapter = {
    PLAN_TIERS: PLAN_TIERS,
    DEFAULT_SYNC_CONFIG: DEFAULT_SYNC_CONFIG,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    isSupabaseConfigured: isSupabaseConfigured,
    planTwoWaySync: planTwoWaySync,
    exportBackupSafe: exportBackupSafe,
    validateBackupJson: validateBackupJson
  };

  if (root && typeof root === 'object') root.StudySyncAdapter = StudySyncAdapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = StudySyncAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
