/**
 * StudyOMR Commercial Cloud Client (StudyOmrCloud)
 * Pure Vanilla JS + native fetch (0 external SDKs / 0 CDNs).
 *
 * - Cloud Mode (when window.STUDYOMR_CLOUD_CONFIG or Settings has supabaseUrl + supabaseAnonKey):
 *   Supabase Auth (email/password login, signup, magic link, logout),
 *   PostgREST two-way incremental sync (exams, attempts, study_lists, study_notes),
 *   Edge Functions: ai-proxy, redeem-pass, report-ai-content, delete-account.
 * - Demo / Local Mode (when cloud keys are not configured):
 *   100% offline-first operation + local pass-code simulation:
 *   SOMR-DEMO-30DAY (1-month focus pass +200 credits) & SOMR-DEMO-PACK (+100 credits).
 */
(function (root) {
  'use strict';

  var SESSION_KEY = 'studyomr_cloud_session_v1';
  var PLAN_META_KEY = 'studyomr_plan_meta_v1';
  var LOCAL_REPORTS_KEY = 'studyomr_local_ai_reports_v1';

  var DEMO_PASS_CODES = {
    'SOMR-DEMO-30DAY': {
      planType: 'focus_pass_30d',
      planTier: 'pass_30d',
      creditsGrant: 200,
      durationDays: 30,
      message: '체험용 1개월 집중 패스가 활성화되었습니다! (+200 AI 크레딧 · 30일)'
    },
    'SOMR-DEMO-PACK': {
      planType: 'credit_pack_100',
      planTier: null,
      creditsGrant: 100,
      durationDays: 0,
      message: '체험용 100 AI 크레딧 팩이 즉시 적립되었습니다!'
    }
  };

  function createMemoryStorage() {
    var map = Object.create(null);
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[k] = String(v); },
      removeItem: function (k) { delete map[k]; }
    };
  }

  function trimSlash(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function safeJsonParse(str, fallback) {
    try {
      return str ? JSON.parse(str) : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  function createCloudClient(options) {
    options = options || {};
    var store = options.storage || (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());
    var fetchImpl = options.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    var aiAdapter = options.aiAdapter || (root && root.StudyAIAdapter) || null;
    var syncAdapter = options.syncAdapter || (root && root.StudySyncAdapter) || null;
    var staticConfig = options.config || null;

    function getConfig() {
      var globalCfg = (root && root.STUDYOMR_CLOUD_CONFIG && typeof root.STUDYOMR_CLOUD_CONFIG === 'object')
        ? root.STUDYOMR_CLOUD_CONFIG
        : {};
      var syncCfg = syncAdapter && typeof syncAdapter.loadConfig === 'function'
        ? syncAdapter.loadConfig()
        : {};
      var overrideCfg = staticConfig || {};

      var hasStaticUrl = Boolean(overrideCfg && Object.prototype.hasOwnProperty.call(overrideCfg, 'supabaseUrl'));
      var hasStaticKey = Boolean(overrideCfg && Object.prototype.hasOwnProperty.call(overrideCfg, 'supabaseAnonKey'));

      var supabaseUrl = trimSlash(
        hasStaticUrl ? overrideCfg.supabaseUrl : (syncCfg.supabaseUrl || globalCfg.supabaseUrl || '')
      );
      var supabaseAnonKey = String(
        hasStaticKey ? overrideCfg.supabaseAnonKey : (syncCfg.supabaseAnonKey || globalCfg.supabaseAnonKey || '')
      ).trim();

      return {
        supabaseUrl: supabaseUrl,
        supabaseAnonKey: supabaseAnonKey,
        lastSyncedAt: syncCfg.lastSyncedAt || ''
      };
    }

    function isCloudConfigured() {
      var cfg = getConfig();
      return /^https:\/\/.+/i.test(cfg.supabaseUrl) && Boolean(cfg.supabaseAnonKey);
    }

    function getMode() {
      return isCloudConfigured() ? 'cloud' : 'demo';
    }

    function getSession() {
      var parsed = safeJsonParse(store.getItem(SESSION_KEY), null);
      if (!parsed || typeof parsed !== 'object' || !parsed.accessToken) return null;
      return parsed;
    }

    function saveSession(session) {
      if (!session) {
        store.removeItem(SESSION_KEY);
        syncAiAdapterProxyCredentials(null);
        return null;
      }
      store.setItem(SESSION_KEY, JSON.stringify(session));
      syncAiAdapterProxyCredentials(session);
      return session;
    }

    function isSignedIn() {
      var s = getSession();
      return Boolean(s && s.accessToken && s.user && s.user.id);
    }

    function getPlanMeta() {
      var def = {
        planTier: 'free',
        planExpiresAt: null,
        creditsRemaining: 20,
        redeemedDemoCodes: []
      };
      var stored = safeJsonParse(store.getItem(PLAN_META_KEY), null);
      if (!stored && aiAdapter && typeof aiAdapter.loadConfig === 'function') {
        var aiCfg = aiAdapter.loadConfig();
        if (typeof aiCfg.creditsRemaining === 'number') def.creditsRemaining = aiCfg.creditsRemaining;
        if (aiCfg.planTier) def.planTier = aiCfg.planTier;
      }
      var merged = Object.assign({}, def, stored || {});
      if (!Array.isArray(merged.redeemedDemoCodes)) merged.redeemedDemoCodes = [];
      return merged;
    }

    function savePlanMeta(patch) {
      var next = Object.assign({}, getPlanMeta(), patch || {});
      store.setItem(PLAN_META_KEY, JSON.stringify(next));
      if (aiAdapter && typeof aiAdapter.saveConfig === 'function') {
        aiAdapter.saveConfig({
          planTier: next.planTier,
          creditsRemaining: next.creditsRemaining
        });
      }
      return next;
    }

    function isUserJwtToken(token, anonKey) {
      var t = String(token || '').trim();
      if (!t) return false;
      if (anonKey && t === String(anonKey).trim()) return false;
      if (/^sb_publishable_/i.test(t) || /^sb_secret_/i.test(t)) return false;
      return true;
    }

    function buildHeaders(cfg, session, extra) {
      var headers = Object.assign({}, extra || {});
      if (cfg && cfg.supabaseAnonKey) {
        headers['apikey'] = cfg.supabaseAnonKey;
      }
      if (session && isUserJwtToken(session.accessToken, cfg && cfg.supabaseAnonKey)) {
        headers['Authorization'] = 'Bearer ' + session.accessToken;
      }
      return headers;
    }

    function syncAiAdapterProxyCredentials(session) {
      if (!aiAdapter || typeof aiAdapter.saveConfig !== 'function') return;
      var cfg = getConfig();
      if (session && isUserJwtToken(session.accessToken, cfg.supabaseAnonKey) && isCloudConfigured()) {
        aiAdapter.saveConfig({
          mode: 'proxy',
          proxyUrl: cfg.supabaseUrl + '/functions/v1/ai-proxy',
          proxyAuthToken: session.accessToken,
          proxyApiKey: cfg.supabaseAnonKey
        });
      } else {
        var current = aiAdapter.loadConfig ? aiAdapter.loadConfig() : {};
        if (current.mode === 'proxy') {
          aiAdapter.saveConfig({
            proxyAuthToken: '',
            proxyApiKey: isCloudConfigured() ? cfg.supabaseAnonKey : ''
          });
        }
      }
    }

    async function checkAuthHealth() {
      if (!isCloudConfigured()) {
        return { ok: false, code: 'CLOUD_NOT_CONFIGURED', message: 'Supabase 연결 설정이 비어 있습니다.' };
      }
      var cfg = getConfig();
      var r = await requestJson(cfg.supabaseUrl + '/auth/v1/settings', {
        method: 'GET',
        headers: buildHeaders(cfg, null)
      });
      return { ok: r.ok, status: r.status, data: r.data, supabaseUrl: cfg.supabaseUrl };
    }

    async function requestJson(url, opts) {
      if (!fetchImpl) throw new Error('fetch API를 사용할 수 없는 환경입니다.');
      var res = await fetchImpl(url, opts);
      var text = await res.text();
      var data = text ? safeJsonParse(text, { raw: text }) : {};
      return { ok: res.ok, status: res.status, data: data };
    }

    /* ==================== SUPABASE AUTH ==================== */
    async function signInWithPassword(email, password) {
      var em = String(email || '').trim();
      var pw = String(password || '');
      if (!em || !pw) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '이메일과 비밀번호를 모두 입력해 주세요.' };
      }
      if (!isCloudConfigured()) {
        return { ok: false, code: 'CLOUD_NOT_CONFIGURED', message: 'Supabase URL과 Anon Key가 설정되지 않아 데모/로컬 모드로 동작 중입니다.' };
      }
      var cfg = getConfig();
      var r = await requestJson(cfg.supabaseUrl + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: buildHeaders(cfg, null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email: em, password: pw })
      });
      if (!r.ok || !r.data || !r.data.access_token) {
        return {
          ok: false,
          status: r.status,
          code: 'AUTH_FAILED',
          message: (r.data && (r.data.error_description || r.data.msg || r.data.message)) || '이메일 또는 비밀번호를 확인해 주세요.'
        };
      }
      var session = saveSession({
        accessToken: r.data.access_token,
        refreshToken: r.data.refresh_token || '',
        expiresAt: r.data.expires_at ? r.data.expires_at * 1000 : (Date.now() + 3600 * 1000),
        user: {
          id: r.data.user && r.data.user.id ? r.data.user.id : '',
          email: (r.data.user && r.data.user.email) || em
        }
      });
      if (syncAdapter && typeof syncAdapter.saveConfig === 'function') {
        syncAdapter.saveConfig({ userEmail: session.user.email });
      }
      await fetchProfile().catch(function () { return null; });
      return { ok: true, session: session, message: '클라우드 계정에 로그인되었습니다.' };
    }

    async function signUp(email, password, displayName) {
      var em = String(email || '').trim();
      var pw = String(password || '');
      if (!em || pw.length < 6) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '유효한 이메일과 6자 이상의 비밀번호를 입력해 주세요.' };
      }
      if (!isCloudConfigured()) {
        return { ok: false, code: 'CLOUD_NOT_CONFIGURED', message: 'Supabase 연결 설정 후 회원가입을 진행할 수 있습니다.' };
      }
      var cfg = getConfig();
      var r = await requestJson(cfg.supabaseUrl + '/auth/v1/signup', {
        method: 'POST',
        headers: buildHeaders(cfg, null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: em,
          password: pw,
          data: { display_name: String(displayName || '').trim() }
        })
      });
      if (!r.ok) {
        return {
          ok: false,
          status: r.status,
          code: 'SIGNUP_FAILED',
          message: (r.data && (r.data.msg || r.data.error_description || r.data.message)) || '회원가입에 실패했습니다.'
        };
      }
      if (r.data && r.data.access_token) {
        var session = saveSession({
          accessToken: r.data.access_token,
          refreshToken: r.data.refresh_token || '',
          expiresAt: r.data.expires_at ? r.data.expires_at * 1000 : (Date.now() + 3600 * 1000),
          user: {
            id: r.data.user && r.data.user.id ? r.data.user.id : '',
            email: (r.data.user && r.data.user.email) || em
          }
        });
        if (syncAdapter && typeof syncAdapter.saveConfig === 'function') {
          syncAdapter.saveConfig({ userEmail: session.user.email });
        }
        await fetchProfile().catch(function () { return null; });
        return { ok: true, session: session, requiresConfirmation: false, message: '회원가입 및 로그인이 완료되었습니다! (가입 보너스 20 크레딧 지급)' };
      }
      return { ok: true, session: null, requiresConfirmation: true, message: '인증 메일을 발송했습니다. 이메일 확인 후 로그인해 주세요.' };
    }

    async function sendMagicLink(email) {
      var em = String(email || '').trim();
      if (!em || em.indexOf('@') === -1) {
        return { ok: false, code: 'VALIDATION_ERROR', message: '올바른 이메일 주소를 입력해 주세요.' };
      }
      if (!isCloudConfigured()) {
        return { ok: false, code: 'CLOUD_NOT_CONFIGURED', message: 'Supabase 연결 설정 후 매직 링크 로그인을 사용할 수 있습니다.' };
      }
      var cfg = getConfig();
      var r = await requestJson(cfg.supabaseUrl + '/auth/v1/otp', {
        method: 'POST',
        headers: buildHeaders(cfg, null, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email: em, create_user: true })
      });
      if (!r.ok) {
        return {
          ok: false,
          status: r.status,
          code: 'MAGIC_LINK_FAILED',
          message: (r.data && (r.data.msg || r.data.message)) || '매직 링크 전송에 실패했습니다.'
        };
      }
      return { ok: true, message: '로그인 매직 링크를 이메일로 보냈습니다.' };
    }

    async function signOut() {
      var session = getSession();
      if (isCloudConfigured() && session && isUserJwtToken(session.accessToken, getConfig().supabaseAnonKey)) {
        var cfg = getConfig();
        await requestJson(cfg.supabaseUrl + '/auth/v1/logout', {
          method: 'POST',
          headers: buildHeaders(cfg, session)
        }).catch(function () { return null; });
      }
      saveSession(null);
      if (syncAdapter && typeof syncAdapter.saveConfig === 'function') {
        syncAdapter.saveConfig({ userEmail: '' });
      }
      return { ok: true, message: '로그아웃되었습니다.' };
    }

    async function fetchProfile() {
      var session = getSession();
      if (!isCloudConfigured() || !session || !session.user || !session.user.id) {
        return { ok: true, mode: 'demo', profile: getPlanMeta() };
      }
      var cfg = getConfig();
      var url = cfg.supabaseUrl + '/rest/v1/profiles?id=eq.' + encodeURIComponent(session.user.id) + '&select=*';
      var r = await requestJson(url, {
        method: 'GET',
        headers: buildHeaders(cfg, session)
      });
      if (!r.ok || !Array.isArray(r.data) || !r.data.length) {
        return { ok: false, status: r.status, code: 'PROFILE_FETCH_FAILED', message: '프로필 정보를 불러오지 못했습니다.' };
      }
      var p = r.data[0];
      var updated = savePlanMeta({
        planTier: p.plan_tier || 'free',
        planExpiresAt: p.plan_expires_at || null,
        creditsRemaining: typeof p.ai_credits_balance === 'number' ? p.ai_credits_balance : 0
      });
      return { ok: true, mode: 'cloud', profile: updated };
    }

    /* ==================== POSTGREST INCREMENTAL SYNC ==================== */
    function toRemoteExam(uid, e) {
      return {
        user_id: uid,
        client_id: e.id,
        title: e.title || '새 시험',
        description: e.description || '',
        question_count: e.questionCount || 40,
        choice_count: e.choiceCount === 5 ? 5 : 4,
        sections: e.sections || [],
        answers: e.answers || {},
        explanations: e.explanations || {},
        deleted_at: null,
        updated_at: e.updatedAt || new Date().toISOString()
      };
    }

    function fromRemoteExam(r) {
      return {
        id: r.client_id || r.id,
        title: r.title,
        description: r.description || '',
        questionCount: r.question_count || 40,
        choiceCount: r.choice_count === 5 ? 5 : 4,
        sections: r.sections || [],
        answers: r.answers || {},
        explanations: r.explanations || {},
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        _preserveUpdatedAt: true
      };
    }

    function toRemoteAttempt(uid, a) {
      return {
        user_id: uid,
        client_id: a.id,
        exam_client_id: a.examId || null,
        is_temp: Boolean(a.isTemp),
        title: a.title || '임시시험',
        question_count: a.questionCount || 40,
        choice_count: a.choiceCount === 5 ? 5 : 4,
        sections: a.sections || [],
        answers: a.answers || {},
        explanations: a.explanations || {},
        user_marks: a.userMarks || {},
        uncertain: a.uncertain || {},
        revealed: a.revealed || {},
        header_meta: a.headerMeta || {},
        active_questions: a.activeQuestions || null,
        grading_mode: a.gradingMode || 'full',
        auto_show_explanation: Boolean(a.autoShowExplanation),
        graded: Boolean(a.graded),
        elapsed_seconds: a.elapsedSeconds || 0,
        score_percent: a.scorePercent,
        correct_count: a.correctCount || 0,
        graded_count: a.gradedCount || 0,
        deleted_at: null,
        updated_at: a.updatedAt || new Date().toISOString()
      };
    }

    function fromRemoteAttempt(r) {
      return {
        id: r.client_id || r.id,
        examId: r.exam_client_id || null,
        isTemp: Boolean(r.is_temp),
        title: r.title,
        questionCount: r.question_count || 40,
        choiceCount: r.choice_count === 5 ? 5 : 4,
        sections: r.sections || [],
        answers: r.answers || {},
        explanations: r.explanations || {},
        userMarks: r.user_marks || {},
        uncertain: r.uncertain || {},
        revealed: r.revealed || {},
        headerMeta: r.header_meta || {},
        activeQuestions: r.active_questions || null,
        gradingMode: r.grading_mode || 'full',
        autoShowExplanation: Boolean(r.auto_show_explanation),
        graded: Boolean(r.graded),
        elapsedSeconds: r.elapsed_seconds || 0,
        scorePercent: typeof r.score_percent === 'number' ? r.score_percent : null,
        correctCount: r.correct_count || 0,
        gradedCount: r.graded_count || 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        _preserveUpdatedAt: true
      };
    }

    function toRemoteList(uid, l) {
      return {
        user_id: uid,
        client_id: l.id,
        title: l.title || '새 리스트',
        description: l.description || '',
        icon: l.icon || '📘',
        color: l.color || '#2563eb',
        sort_order: typeof l.order === 'number' ? l.order : 0,
        source_exam_client_id: l.sourceExamId || null,
        deleted_at: null,
        updated_at: l.updatedAt || new Date().toISOString()
      };
    }

    function fromRemoteList(r) {
      return {
        id: r.client_id || r.id,
        title: r.title,
        description: r.description || '',
        icon: r.icon || '📘',
        color: r.color || '#2563eb',
        order: typeof r.sort_order === 'number' ? r.sort_order : 0,
        sourceExamId: r.source_exam_client_id || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        _preserveUpdatedAt: true
      };
    }

    function toRemoteNote(uid, n) {
      return {
        user_id: uid,
        client_id: n.id,
        list_client_id: n.listId || '',
        title: n.title || '새 문제 해설',
        raw_text: n.rawText || '',
        tags: Array.isArray(n.tags) ? n.tags : [],
        status: n.status || 'confused',
        starred: Boolean(n.starred),
        source_exam_client_id: n.sourceExamId || null,
        source_attempt_client_id: n.sourceAttemptId || null,
        source_question_no: n.sourceQuestionNo || null,
        source_ref: n.sourceRef || null,
        deleted_at: null,
        updated_at: n.updatedAt || new Date().toISOString()
      };
    }

    function fromRemoteNote(r) {
      return {
        id: r.client_id || r.id,
        listId: r.list_client_id || '',
        title: r.title,
        rawText: r.raw_text || '',
        tags: Array.isArray(r.tags) ? r.tags : [],
        status: r.status || 'confused',
        starred: Boolean(r.starred),
        sourceExamId: r.source_exam_client_id || null,
        sourceAttemptId: r.source_attempt_client_id || null,
        sourceQuestionNo: r.source_question_no || null,
        sourceRef: r.source_ref || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        _preserveUpdatedAt: true
      };
    }

    async function syncNow(localDb) {
      var now = new Date().toISOString();
      if (!isCloudConfigured()) {
        return {
          ok: true,
          mode: 'demo',
          pushed: 0,
          pulled: 0,
          deletedLocal: 0,
          deletedRemote: 0,
          lastSyncedAt: now,
          message: '로컬/데모 모드에서는 모든 변경 사항이 기기 내 StudyOmrDB에 자동 저장됩니다.'
        };
      }
      var session = getSession();
      if (!session || !session.accessToken || !session.user || !session.user.id) {
        return { ok: false, code: 'UNAUTHORIZED', message: '클라우드 동기화를 실행하려면 먼저 로그인해 주세요.' };
      }
      if (!localDb || !syncAdapter) {
        return { ok: false, code: 'MISSING_DEPENDENCY', message: '로컬 저장소 또는 동기화 어댑터를 찾을 수 없습니다.' };
      }

      var cfg = getConfig();
      var uid = session.user.id;
      var headers = buildHeaders(cfg, session, { 'Content-Type': 'application/json' });

      var tables = ['exams', 'attempts', 'study_lists', 'study_notes'];
      var remoteRaw = {};
      var remoteActive = {};
      var remoteDeleted = {};

      for (var t = 0; t < tables.length; t++) {
        var tbl = tables[t];
        var pullUrl = cfg.supabaseUrl + '/rest/v1/' + tbl + '?user_id=eq.' + encodeURIComponent(uid) + '&select=*';
        var pullRes = await requestJson(pullUrl, { method: 'GET', headers: headers });
        if (!pullRes.ok) {
          return {
            ok: false,
            status: pullRes.status,
            code: 'SYNC_PULL_FAILED',
            message: tbl + ' 원격 데이터를 불러오지 못했습니다. (HTTP ' + pullRes.status + ')'
          };
        }
        remoteRaw[tbl] = Array.isArray(pullRes.data) ? pullRes.data : [];
        remoteActive[tbl] = [];
        remoteDeleted[tbl] = {};
        remoteRaw[tbl].forEach(function (row) {
          var cid = row.client_id || row.id;
          if (row.deleted_at) {
            remoteDeleted[tbl][cid] = row.deleted_at;
          } else {
            if (tbl === 'exams') remoteActive[tbl].push(fromRemoteExam(row));
            else if (tbl === 'attempts') remoteActive[tbl].push(fromRemoteAttempt(row));
            else if (tbl === 'study_lists') remoteActive[tbl].push(fromRemoteList(row));
            else remoteActive[tbl].push(fromRemoteNote(row));
          }
        });
      }

      var localData = await Promise.all([
        localDb.getExams(),
        localDb.getAttempts(),
        localDb.getLists(),
        localDb.getNotes(),
        localDb.getTombstones()
      ]);

      var plan = syncAdapter.planTwoWaySync({
        localExams: localData[0],
        localAttempts: localData[1],
        localLists: localData[2],
        localNotes: localData[3],
        localDeleted: localData[4],
        remoteExams: remoteActive.exams,
        remoteAttempts: remoteActive.attempts,
        remoteLists: remoteActive.study_lists,
        remoteNotes: remoteActive.study_notes,
        remoteDeleted: remoteDeleted
      });

      var pushed = 0;
      var pulled = 0;
      var deletedLocal = 0;
      var deletedRemote = 0;

      var converters = {
        exams: { toRemote: toRemoteExam, saveLocal: localDb.saveExam, delLocal: localDb.deleteExam },
        attempts: { toRemote: toRemoteAttempt, saveLocal: localDb.saveAttempt, delLocal: localDb.deleteAttempt },
        study_lists: { toRemote: toRemoteList, saveLocal: localDb.saveList, delLocal: localDb.deleteList },
        study_notes: { toRemote: toRemoteNote, saveLocal: localDb.saveNote, delLocal: localDb.deleteNote }
      };

      for (var i = 0; i < tables.length; i++) {
        var name = tables[i];
        var diff = plan[name];
        var conv = converters[name];

        if (diff.toPushRemote.length > 0) {
          var rows = diff.toPushRemote.map(function (item) { return conv.toRemote(uid, item); });
          var pushRes = await requestJson(
            cfg.supabaseUrl + '/rest/v1/' + name + '?on_conflict=user_id,client_id',
            {
              method: 'POST',
              headers: Object.assign({}, headers, { 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
              body: JSON.stringify(rows)
            }
          );
          if (!pushRes.ok) {
            return { ok: false, status: pushRes.status, code: 'SYNC_PUSH_FAILED', message: name + ' 동기화 업로드 실패 (HTTP ' + pushRes.status + ')' };
          }
          pushed += rows.length;
        }

        for (var dr = 0; dr < diff.toDeleteRemote.length; dr++) {
          var delItem = diff.toDeleteRemote[dr];
          await requestJson(
            cfg.supabaseUrl + '/rest/v1/' + name + '?user_id=eq.' + encodeURIComponent(uid) + '&client_id=eq.' + encodeURIComponent(delItem.id),
            {
              method: 'PATCH',
              headers: Object.assign({}, headers, { 'Prefer': 'return=minimal' }),
              body: JSON.stringify({ deleted_at: delItem.deletedAt || now })
            }
          );
          deletedRemote++;
        }

        for (var sl = 0; sl < diff.toSaveLocal.length; sl++) {
          await conv.saveLocal(diff.toSaveLocal[sl]);
          pulled++;
        }

        for (var dl = 0; dl < diff.toDeleteLocal.length; dl++) {
          await conv.delLocal(diff.toDeleteLocal[dl]);
          deletedLocal++;
        }
      }

      if (syncAdapter && typeof syncAdapter.saveConfig === 'function') {
        syncAdapter.saveConfig({ lastSyncedAt: now });
      }
      await fetchProfile().catch(function () { return null; });

      return {
        ok: true,
        mode: 'cloud',
        pushed: pushed,
        pulled: pulled,
        deletedLocal: deletedLocal,
        deletedRemote: deletedRemote,
        lastSyncedAt: now,
        message: '클라우드 동기화 완료 (업로드 ' + pushed + '건 · 내려받기 ' + pulled + '건)'
      };
    }

    /* ==================== EDGE FUNCTIONS ==================== */
    async function invokeAiProxy(payload) {
      if (!isCloudConfigured()) {
        return {
          ok: false,
          status: 400,
          code: 'CLOUD_NOT_CONFIGURED',
          message: '서버 AI 프록시 연동이 설정되지 않았습니다. [설정/플랜]에서 Supabase를 연결하거나 오프라인 기능을 이용해 주세요.'
        };
      }
      var session = getSession();
      if (!session || !session.accessToken) {
        return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'AI 프록시 사용을 위해 로그인이 필요합니다.' };
      }
      var cfg = getConfig();
      var reqId = (payload && payload.requestId) || ('req_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8));
      var r = await requestJson(cfg.supabaseUrl + '/functions/v1/ai-proxy', {
        method: 'POST',
        headers: buildHeaders(cfg, session, {
          'Content-Type': 'application/json',
          'x-request-id': reqId
        }),
        body: JSON.stringify(Object.assign({}, payload, { requestId: reqId }))
      });

      if (r.data && typeof r.data.creditsRemaining === 'number') {
        savePlanMeta({ creditsRemaining: r.data.creditsRemaining });
      }

      if (r.status === 402 || (r.data && r.data.code === 'INSUFFICIENT_CREDITS')) {
        return {
          ok: false,
          status: 402,
          code: 'INSUFFICIENT_CREDITS',
          creditsRemaining: (r.data && typeof r.data.creditsRemaining === 'number') ? r.data.creditsRemaining : 0,
          creditsRequired: (r.data && r.data.creditsRequired) || 1,
          message: (r.data && r.data.message) || 'AI 크레딧이 모두 소진되었습니다. 짧은 광고를 보고 무료 충전하거나 이용권 코드를 등록해 주세요.'
        };
      }

      if (!r.ok || !r.data || !r.data.ok) {
        return {
          ok: false,
          status: r.status,
          code: (r.data && r.data.code) || 'AI_PROXY_ERROR',
          message: (r.data && r.data.message) || ('AI 프록시 오류 (HTTP ' + r.status + ')')
        };
      }

      return {
        ok: true,
        status: 200,
        text: r.data.text || '',
        modelUsed: r.data.modelUsed || '',
        creditsCharged: r.data.creditsCharged || 0,
        creditsRemaining: r.data.creditsRemaining,
        requestId: r.data.requestId || reqId
      };
    }

    async function redeemPassCode(rawCode) {
      var code = String(rawCode || '').trim().toUpperCase();
      if (!code) {
        return { ok: false, code: 'EMPTY_CODE', message: '이용권 코드를 입력해 주세요.' };
      }

      // Demo / local simulation mode when cloud keys are not configured,
      // OR when cloud is configured but user is trying offline demo codes before login
      var session = getSession();
      var signedInNow = Boolean(session && isUserJwtToken(session.accessToken, getConfig().supabaseAnonKey));
      if (!isCloudConfigured() || (!signedInNow && Object.prototype.hasOwnProperty.call(DEMO_PASS_CODES, code))) {
        var demoSpec = DEMO_PASS_CODES[code];
        if (!demoSpec) {
          return {
            ok: false,
            mode: 'demo',
            code: 'INVALID_CODE',
            message: '유효하지 않은 이용권 코드입니다. 데모 모드에서는 SOMR-DEMO-30DAY 또는 SOMR-DEMO-PACK을 입력해 체험해 보세요.'
          };
        }
        var current = getPlanMeta();
        if (current.redeemedDemoCodes.indexOf(code) !== -1) {
          return {
            ok: false,
            mode: 'demo',
            code: 'ALREADY_REDEEMED',
            message: '이미 등록된 체험 코드입니다. (데이터 초기화 후 다시 체험할 수 있습니다.)'
          };
        }
        var nowMs = Date.now();
        var nextTier = demoSpec.planTier || current.planTier || 'free';
        var nextExpiresAt = current.planExpiresAt;
        if (demoSpec.durationDays > 0) {
          var baseMs = current.planExpiresAt ? Math.max(nowMs, Date.parse(current.planExpiresAt) || nowMs) : nowMs;
          nextExpiresAt = new Date(baseMs + demoSpec.durationDays * 86400 * 1000).toISOString();
        }
        var nextCredits = (Number(current.creditsRemaining) || 0) + demoSpec.creditsGrant;
        var nextRedeemed = current.redeemedDemoCodes.concat([code]);
        savePlanMeta({
          planTier: nextTier,
          planExpiresAt: nextExpiresAt,
          creditsRemaining: nextCredits,
          redeemedDemoCodes: nextRedeemed
        });
        return {
          ok: true,
          mode: 'demo',
          planTier: nextTier,
          planExpiresAt: nextExpiresAt,
          creditsGranted: demoSpec.creditsGrant,
          creditsRemaining: nextCredits,
          message: demoSpec.message
        };
      }

      // Cloud mode -> Edge Function redeem-pass
      if (!signedInNow) {
        return {
          ok: false,
          status: 401,
          code: 'UNAUTHORIZED',
          message: '실제 이용권 코드를 등록하려면 먼저 클라우드 계정에 로그인해 주세요. (비로그인 체험 코드: SOMR-DEMO-30DAY)'
        };
      }
      var cfg = getConfig();
      var r = await requestJson(cfg.supabaseUrl + '/functions/v1/redeem-pass', {
        method: 'POST',
        headers: buildHeaders(cfg, session, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ code: code })
      });

      if (!r.ok || !r.data || !r.data.ok) {
        return {
          ok: false,
          mode: 'cloud',
          status: r.status,
          code: (r.data && r.data.code) || 'REDEEM_FAILED',
          message: (r.data && r.data.message) || '이용권 코드 적용에 실패했습니다.'
        };
      }

      savePlanMeta({
        planTier: r.data.planTier || 'pass_30d',
        planExpiresAt: r.data.planExpiresAt || null,
        creditsRemaining: typeof r.data.creditsRemaining === 'number' ? r.data.creditsRemaining : getPlanMeta().creditsRemaining
      });

      return {
        ok: true,
        mode: 'cloud',
        status: 200,
        planTier: r.data.planTier,
        planExpiresAt: r.data.planExpiresAt,
        creditsGranted: r.data.creditsGranted,
        creditsRemaining: r.data.creditsRemaining,
        message: r.data.message || '이용권이 성공적으로 적용되었습니다!'
      };
    }

    async function grantAdReward(payload) {
      payload = payload || {};
      if (!isCloudConfigured()) {
        return { ok: false, mode: 'demo', code: 'CLOUD_NOT_CONFIGURED', message: '클라우드 서버가 설정되지 않았습니다.' };
      }
      var session = getSession();
      var cfg = getConfig();
      if (!session || !isUserJwtToken(session.accessToken, cfg.supabaseAnonKey)) {
        return { ok: false, mode: 'cloud', status: 401, code: 'UNAUTHORIZED', message: '클라우드 계정 로그인이 필요합니다.' };
      }
      var reqId = String(payload.requestId || ('ad_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)));
      var r = await requestJson(cfg.supabaseUrl + '/functions/v1/grant-ad-reward', {
        method: 'POST',
        headers: buildHeaders(cfg, session, {
          'Content-Type': 'application/json',
          'x-request-id': reqId
        }),
        body: JSON.stringify({
          adUnitId: payload.adUnitId || '',
          requestId: reqId,
          platform: payload.platform || 'android',
          metadata: payload.metadata || {}
        })
      });

      if (r.data && typeof r.data.creditsRemaining === 'number') {
        savePlanMeta({ creditsRemaining: r.data.creditsRemaining });
      }

      if (!r.ok || !r.data || !r.data.ok) {
        return {
          ok: false,
          mode: 'cloud',
          status: r.status,
          code: (r.data && r.data.code) || 'AD_REWARD_FAILED',
          creditsGranted: 0,
          creditsRemaining: (r.data && typeof r.data.creditsRemaining === 'number') ? r.data.creditsRemaining : getPlanMeta().creditsRemaining,
          dailyUsed: (r.data && typeof r.data.dailyUsed === 'number') ? r.data.dailyUsed : 0,
          dailyLimit: (r.data && typeof r.data.dailyLimit === 'number') ? r.data.dailyLimit : 5,
          remainingToday: (r.data && typeof r.data.remainingToday === 'number') ? r.data.remainingToday : 0,
          cooldownRemainingSeconds: (r.data && typeof r.data.cooldownRemainingSeconds === 'number') ? r.data.cooldownRemainingSeconds : 0,
          message: (r.data && r.data.message) || '광고 보상 지급에 실패했습니다.'
        };
      }

      return {
        ok: true,
        mode: 'cloud',
        status: 200,
        creditsGranted: typeof r.data.creditsGranted === 'number' ? r.data.creditsGranted : 5,
        creditsRemaining: typeof r.data.creditsRemaining === 'number' ? r.data.creditsRemaining : getPlanMeta().creditsRemaining,
        dailyUsed: typeof r.data.dailyUsed === 'number' ? r.data.dailyUsed : 1,
        dailyLimit: typeof r.data.dailyLimit === 'number' ? r.data.dailyLimit : 5,
        remainingToday: typeof r.data.remainingToday === 'number' ? r.data.remainingToday : 4,
        cooldownRemainingSeconds: typeof r.data.cooldownRemainingSeconds === 'number' ? r.data.cooldownRemainingSeconds : 60,
        requestId: r.data.requestId || reqId,
        message: r.data.message || '광고 시청 보상으로 +5 AI 크레딧이 충전되었습니다!'
      };
    }

    async function fetchAdRewardStatus() {
      if (!isCloudConfigured()) {
        return { ok: false, mode: 'demo', code: 'CLOUD_NOT_CONFIGURED' };
      }
      var session = getSession();
      var cfg = getConfig();
      if (!session || !isUserJwtToken(session.accessToken, cfg.supabaseAnonKey)) {
        return { ok: false, mode: 'cloud', status: 401, code: 'UNAUTHORIZED' };
      }
      var r = await requestJson(cfg.supabaseUrl + '/functions/v1/grant-ad-reward', {
        method: 'GET',
        headers: buildHeaders(cfg, session)
      });
      if (!r.ok || !r.data || !r.data.ok) {
        return { ok: false, mode: 'cloud', status: r.status, code: (r.data && r.data.code) || 'AD_STATUS_FAILED' };
      }
      if (typeof r.data.creditsRemaining === 'number') {
        savePlanMeta({ creditsRemaining: r.data.creditsRemaining });
      }
      return {
        ok: true,
        mode: 'cloud',
        status: 200,
        creditsRemaining: r.data.creditsRemaining,
        dailyUsed: r.data.dailyUsed,
        dailyLimit: r.data.dailyLimit,
        remainingToday: r.data.remainingToday,
        cooldownRemainingSeconds: r.data.cooldownRemainingSeconds
      };
    }

    async function reportAiContent(payload) {
      payload = payload || {};
      var targetType = String(payload.targetType || 'ai_explanation').trim();
      var reason = String(payload.reason || '').trim();
      var detail = String(payload.detail || '').trim();
      if (!reason) {
        return { ok: false, code: 'REASON_REQUIRED', message: '신고 사유를 선택하거나 입력해 주세요.' };
      }

      if (!isCloudConfigured()) {
        var list = safeJsonParse(store.getItem(LOCAL_REPORTS_KEY), []);
        if (!Array.isArray(list)) list = [];
        var rec = {
          id: 'rep_local_' + Date.now().toString(36),
          targetType: targetType,
          reason: reason,
          detail: detail,
          createdAt: new Date().toISOString()
        };
        list.push(rec);
        store.setItem(LOCAL_REPORTS_KEY, JSON.stringify(list.slice(-50)));
        return {
          ok: true,
          mode: 'demo',
          reportId: rec.id,
          message: '신고가 기록되었습니다. AI 해설 품질 개선에 반영하겠습니다.'
        };
      }

      var cfg = getConfig();
      var session = getSession();
      var headers = buildHeaders(cfg, session, { 'Content-Type': 'application/json' });

      var r = await requestJson(cfg.supabaseUrl + '/functions/v1/report-ai-content', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ targetType: targetType, reason: reason, detail: detail })
      });

      if (!r.ok || !r.data || !r.data.ok) {
        return {
          ok: false,
          mode: 'cloud',
          status: r.status,
          code: (r.data && r.data.code) || 'REPORT_FAILED',
          message: (r.data && r.data.message) || '신고 접수에 실패했습니다.'
        };
      }
      return {
        ok: true,
        mode: 'cloud',
        status: r.status,
        reportId: r.data.reportId || null,
        message: r.data.message || '신고가 정상적으로 접수되었습니다.'
      };
    }

    async function deleteAccount(confirmText) {
      var norm = String(confirmText || '').trim().toUpperCase();
      if (norm !== 'DELETE' && norm !== '삭제') {
        return { ok: false, code: 'CONFIRMATION_REQUIRED', message: '영구 삭제 확인 문구("삭제" 또는 "DELETE")를 정확히 입력해 주세요.' };
      }

      if (isCloudConfigured() && isSignedIn()) {
        var cfg = getConfig();
        var session = getSession();
        var r = await requestJson(cfg.supabaseUrl + '/functions/v1/delete-account', {
          method: 'POST',
          headers: buildHeaders(cfg, session, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ confirm: 'DELETE' })
        });
        if (!r.ok || !r.data || !r.data.ok) {
          return {
            ok: false,
            mode: 'cloud',
            status: r.status,
            code: (r.data && r.data.code) || 'DELETE_FAILED',
            message: (r.data && r.data.message) || '클라우드 계정 삭제에 실패했습니다.'
          };
        }
        saveSession(null);
        store.removeItem(PLAN_META_KEY);
        store.removeItem(LOCAL_REPORTS_KEY);
        if (syncAdapter && typeof syncAdapter.saveConfig === 'function') {
          syncAdapter.saveConfig({ userEmail: '', lastSyncedAt: '' });
        }
        return {
          ok: true,
          mode: 'cloud',
          deletedStorageFiles: r.data.deletedStorageFiles || 0,
          message: r.data.message || '계정과 모든 클라우드 데이터가 영구 삭제되었습니다.'
        };
      }

      // Demo / Local mode cleanup
      saveSession(null);
      store.removeItem(PLAN_META_KEY);
      store.removeItem(LOCAL_REPORTS_KEY);
      if (aiAdapter && typeof aiAdapter.saveConfig === 'function') {
        aiAdapter.saveConfig({ planTier: 'free', creditsRemaining: 20 });
      }
      return {
        ok: true,
        mode: 'demo',
        message: '로컬/데모 계정 및 이용권 상태가 완전히 삭제되었습니다.'
      };
    }

    function resetDemoState() {
      store.removeItem(PLAN_META_KEY);
      store.removeItem(LOCAL_REPORTS_KEY);
      saveSession(null);
      if (aiAdapter && typeof aiAdapter.saveConfig === 'function') {
        aiAdapter.saveConfig({ planTier: 'free', creditsRemaining: 20 });
      }
    }

    return {
      DEMO_PASS_CODES: DEMO_PASS_CODES,
      getConfig: getConfig,
      isCloudConfigured: isCloudConfigured,
      getMode: getMode,
      checkAuthHealth: checkAuthHealth,
      getSession: getSession,
      isSignedIn: isSignedIn,
      getPlanMeta: getPlanMeta,
      savePlanMeta: savePlanMeta,
      signInWithPassword: signInWithPassword,
      signUp: signUp,
      sendMagicLink: sendMagicLink,
      signOut: signOut,
      fetchProfile: fetchProfile,
      syncNow: syncNow,
      invokeAiProxy: invokeAiProxy,
      redeemPassCode: redeemPassCode,
      grantAdReward: grantAdReward,
      fetchAdRewardStatus: fetchAdRewardStatus,
      reportAiContent: reportAiContent,
      deleteAccount: deleteAccount,
      resetDemoState: resetDemoState
    };
  }

  var defaultClient = createCloudClient();
  defaultClient.createCloudClient = createCloudClient;

  if (root && typeof root === 'object') root.StudyOmrCloud = defaultClient;
  if (typeof module !== 'undefined' && module.exports) module.exports = defaultClient;
})(typeof window !== 'undefined' ? window : globalThis);
