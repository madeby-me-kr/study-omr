/**
 * StudyOMR (OMR 풀이노트) — Unified Commercial App Controller
 * 4 Tabs: OMR 채점 | 풀이노트 | 통계/회독 | 설정/플랜
 */
(function () {
  'use strict';

  var Storage = window.StudyOmrStorage;
  var Engine = window.StudyOmrEngine;
  var Formatter = window.StudyFormatter;
  var AI = window.StudyAIAdapter;
  var Sync = window.StudySyncAdapter;
  var Cloud = window.StudyOmrCloud;
  var AdMob = window.StudyOmrAdMob;

  var STATUS_META = {
    confused: { label: '😵 헷갈림', cls: 'chip-amber', next: 'reviewing' },
    reviewing: { label: '🔄 복습중', cls: 'chip-blue', next: 'mastered' },
    mastered: { label: '✅ 마스터', cls: 'chip-green', next: 'confused' }
  };

  var state = {
    activeTab: 'omr', // 'omr' | 'notes' | 'stats' | 'settings'
    omrSub: 'home',   // 'home' | 'key' | 'sheet' | 'result'
    notesSub: 'home', // 'home' | 'list' | 'editor' | 'reader' | 'batch'
    exams: [],
    attempts: [],
    lists: [],
    notes: [],
    // OMR runtime
    currentAttempt: null,
    pendingLaunchExam: null,
    lastTransferredListId: null,
    activeSectionFilter: 'all',
    zoomScale: 1,
    omrColsMode: 'auto',
    omrStyle: Engine.normalizeOmrStyle(typeof localStorage !== 'undefined' ? localStorage.getItem('studyomr_sheet_style') : 'real_orange'),
    timerId: null,
    timerPaused: false,
    // Key setup
    keySetupMode: 'library', // 'library' | 'temp_start' | 'temp_grade'
    pendingTempConfig: null,
    editingExamId: null,
    setupPhotos: [],
    setupAnswers: {},
    setupExplanations: {},
    setupExplanationImages: {},
    setupQuestionCount: 40,
    setupChoiceCount: 4,
    editingExpQ: 1,
    editingExpImgTemp: null,
    viewingExpQ: 1,
    // Notes runtime
    currentListId: null,
    currentNoteId: null,
    notesSearch: '',
    notesHomeFilter: 'all',
    notesListFilter: 'all',
    listBlindMode: false,
    readerBlindMode: false,
    editingListId: null,
    modalListIcon: '📘',
    modalListColor: '#2563eb',
    editor: {
      noteId: null,
      listId: null,
      status: 'confused',
      starred: false,
      images: [],
      deletedImageIds: []
    },
    batch: {
      listId: null,
      pages: [],
      results: [],
      busy: false
    },
    cropAdjust: {
      resultIndex: -1,
      bbox: [100, 40, 450, 960]
    },
    adCooldownTimerId: null,
    lastBackAt: 0
  };

  function $(id) { return document.getElementById(id); }

  function esc(str) {
    return Formatter.escapeHtml(str == null ? '' : String(str));
  }

  function showToast(msg, durationMs) {
    var box = $('toast-container');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, durationMs || 2600);
  }

  function formatDuration(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    var mm = String(m).padStart(2, '0');
    var ss = String(r).padStart(2, '0');
    return h > 0 ? (h + ':' + mm + ':' + ss) : (mm + ':' + ss);
  }

  function formatDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function modeLabel(mode) {
    if (mode === 'instant_reveal') return '바로채점 · 정답 즉시 표시';
    if (mode === 'instant_hide') return '바로채점 · 정답 터치 확인';
    return '완전채점';
  }

  function openModal(id) { var el = $(id); if (el) el.classList.remove('hidden'); }
  function closeModal(id) { var el = $(id); if (el) el.classList.add('hidden'); }

  function openLightbox(src, caption) {
    $('lightbox-img').src = src;
    $('lightbox-caption').textContent = caption || '이미지 크게 보기';
    openModal('modal-lightbox');
  }

  /* ==================== DATA REFRESH & HEADER ==================== */
  async function refreshAllData() {
    var res = await Promise.all([
      Storage.getExams(),
      Storage.getAttempts(),
      Storage.getLists(),
      Storage.getNotes()
    ]);
    state.exams = res[0] || [];
    state.attempts = res[1] || [];
    state.lists = res[2] || [];
    state.notes = res[3] || [];
    updateHeaderCreditPill();
  }

  function updateHeaderCreditPill() {
    var cfg = AI.loadConfig();
    var pill = $('header-credit-pill');
    if (pill) {
      pill.textContent = '⚡ ' + cfg.creditsRemaining;
    }
    if ($('key-low-credit-bar')) {
      $('key-low-credit-bar').classList.toggle('hidden', cfg.creditsRemaining > 2);
    }
    if ($('low-credit-badge')) {
      $('low-credit-badge').textContent = '현재 잔여: ' + cfg.creditsRemaining + ' 크레딧';
    }
  }

  function isInsufficientCreditsError(err) {
    if (!err) return false;
    if (err.code === 'INSUFFICIENT_CREDITS' || err.status === 402) return true;
    var msg = String(err.message || '');
    return /INSUFFICIENT_CREDITS|크레딧이\s*(?:모두\s*소진|부족)/i.test(msg);
  }

  function setAdRewardStatusMessage(msg, kind, source) {
    var targets = [];
    if (!source || source === 'settings') targets.push($('ad-reward-status'));
    if (!source || source === 'modal') targets.push($('modal-ad-reward-status'));
    targets.forEach(function (el) {
      if (!el) return;
      if (!msg) {
        el.className = 'scan-status hidden';
        el.textContent = '';
        return;
      }
      el.textContent = msg;
      el.className = 'scan-status' + (kind ? (' ' + kind) : '');
    });
  }

  function syncAdRewardUi() {
    if (!AdMob || typeof AdMob.getStatus !== 'function') return;
    var st = AdMob.getStatus();
    var label;
    var disabled = false;

    if (st.isBusy) {
      label = '🎬 광고를 준비하고 있습니다...';
      disabled = true;
    } else if (st.remainingToday <= 0) {
      label = '✅ 오늘의 무료 광고 충전 완료 (오늘 ' + st.dailyUsed + '/' + st.dailyLimit + '회)';
      disabled = true;
    } else if (st.cooldownRemainingSeconds > 0) {
      label = '⏳ ' + st.cooldownRemainingSeconds + '초 후 다시 시청 가능 (오늘 ' + st.dailyUsed + '/' + st.dailyLimit + '회)';
      disabled = true;
    } else {
      label = '🎬 짧은 광고 보고 +' + st.rewardCredits + ' AI 크레딧 무료 충전 (오늘 ' + st.dailyUsed + '/' + st.dailyLimit + '회)';
      disabled = false;
    }

    document.querySelectorAll('[data-watch-ad-reward]').forEach(function (btn) {
      btn.textContent = label;
      btn.disabled = disabled;
    });

    if ($('ad-reward-quota-badge')) {
      $('ad-reward-quota-badge').textContent = '오늘 ' + st.dailyUsed + '/' + st.dailyLimit + '회';
      $('ad-reward-quota-badge').className = 'chip ' + (st.remainingToday > 0 ? 'chip-green' : 'chip-gray');
    }

    var webNote = '📱 보상형 동영상 광고 무료 충전은 Android 앱(StudyOMR) 전용 기능입니다. 웹(PWA)에서는 오프라인 PDF 파싱과 로컬 풀이노트를 무료로 이용할 수 있습니다.';
    [$('ad-reward-platform-note'), $('modal-ad-reward-platform-note')].forEach(function (el) {
      if (!el) return;
      if (!st.isNativeAvailable) {
        el.textContent = webNote;
        el.classList.remove('hidden');
      } else {
        el.textContent = '';
        el.classList.add('hidden');
      }
    });

    if (st.cooldownRemainingSeconds > 0 && !state.adCooldownTimerId) {
      state.adCooldownTimerId = setInterval(function () {
        var cur = AdMob.getStatus();
        if (cur.cooldownRemainingSeconds <= 0) {
          clearInterval(state.adCooldownTimerId);
          state.adCooldownTimerId = null;
        }
        syncAdRewardUi();
      }, 1000);
    } else if (st.cooldownRemainingSeconds <= 0 && state.adCooldownTimerId) {
      clearInterval(state.adCooldownTimerId);
      state.adCooldownTimerId = null;
    }
  }

  function openLowCreditsModal(customMessage) {
    updateHeaderCreditPill();
    if ($('low-credit-message')) {
      $('low-credit-message').textContent = customMessage ||
        'AI 답지 인식·다중 문제 크롭·해설 다듬기에는 AI 크레딧이 필요합니다. 짧은 보상형 광고를 시청하면 무료로 +5 크레딧이 즉시 충전됩니다!';
    }
    setAdRewardStatusMessage('', '', 'modal');
    syncAdRewardUi();
    openModal('modal-low-credits');
  }

  async function handleWatchAdReward(source) {
    if (!AdMob || typeof AdMob.watchRewardedAd !== 'function') return;
    setAdRewardStatusMessage('광고를 준비하는 중입니다...', '', source);
    syncAdRewardUi();
    try {
      var res = await AdMob.watchRewardedAd();
      updateHeaderCreditPill();
      syncAdRewardUi();

      if (res && res.isWebFallback) {
        setAdRewardStatusMessage(res.message, '', source);
        showToast('📱 보상형 광고 충전은 Android 앱 전용 기능입니다.');
        return;
      }

      if (!res || !res.ok) {
        var errMsg = (res && res.message) || '광고 보상을 지급하지 못했습니다.';
        setAdRewardStatusMessage(errMsg, 'error', source);
        showToast(errMsg);
        return;
      }

      var okMsg = (res.message || '광고 시청 보상으로 +5 AI 크레딧이 충전되었습니다!') +
        ' (잔여 ' + res.creditsRemaining + ' 크레딧 · 오늘 남은 ' + res.remainingToday + '회)';
      setAdRewardStatusMessage(okMsg, 'success', source);
      if (state.activeTab === 'settings') await renderSettingsTab();
      showToast('🎉 +5 AI 크레딧 무료 충전 완료! (잔여 ' + res.creditsRemaining + ')');
    } catch (err) {
      var msg = (err && err.message) || '광고 재생 중 오류가 발생했습니다.';
      setAdRewardStatusMessage(msg, 'error', source);
      syncAdRewardUi();
      showToast(msg);
    }
  }

  function updateTopBar() {
    var backBtn = $('btn-header-back');
    var titleEl = $('header-title');
    var subEl = $('header-subtitle');
    var showBack = false;

    if (state.activeTab === 'omr') {
      showBack = state.omrSub !== 'home';
      if (state.omrSub === 'home') {
        titleEl.textContent = 'StudyOMR';
        subEl.textContent = 'OMR 채점 · 오답 풀이노트';
      } else if (state.omrSub === 'key') {
        titleEl.textContent = '시험 · 답지 등록';
        subEl.textContent = '오프라인 PDF 파싱 · AI 인식';
      } else if (state.omrSub === 'sheet') {
        titleEl.textContent = (state.currentAttempt && state.currentAttempt.title) || 'OMR 답안지';
        subEl.textContent = modeLabel(state.currentAttempt && state.currentAttempt.gradingMode);
      } else if (state.omrSub === 'result') {
        titleEl.textContent = '채점 결과';
        subEl.textContent = '틀린 문제 원클릭 풀이노트 이관';
      }
    } else if (state.activeTab === 'notes') {
      showBack = state.notesSub !== 'home';
      titleEl.textContent = state.notesSub === 'batch' ? '다중 문제 크롭' : '풀이노트';
      subEl.textContent = state.notesSub === 'reader' ? '블라인드 학습 · 완성 매뉴얼' : '과목별 오답 · AI 스마트 정리';
    } else if (state.activeTab === 'stats') {
      titleEl.textContent = '통계 · 회독 분석';
      subEl.textContent = '과목별 정답률 · 취약 문항 TOP';
    } else {
      titleEl.textContent = '설정 · 플랜';
      subEl.textContent = '무료 충전 · 플랜 · AI/동기화';
    }
    backBtn.classList.toggle('hidden', !showBack);
  }

  async function switchTab(tabName) {
    if (state.activeTab === 'omr' && state.omrSub === 'sheet' && tabName !== 'omr') {
      stopTimer();
    }
    state.activeTab = tabName;

    ['omr', 'notes', 'stats', 'settings'].forEach(function (t) {
      var p = $('panel-' + t);
      if (p) p.classList.toggle('hidden', t !== tabName);
    });
    document.querySelectorAll('.bottom-nav-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });

    await refreshAllData();
    if (tabName === 'omr') {
      if (state.omrSub === 'home') renderOmrHome();
    } else if (tabName === 'notes') {
      if (state.notesSub === 'home') renderNotesHome();
      else if (state.notesSub === 'list') renderNotesListDetail();
    } else if (tabName === 'stats') {
      renderAnalyticsTab();
    } else if (tabName === 'settings') {
      renderSettingsTab();
    }
    updateTopBar();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function setOmrSub(sub) {
    if (state.omrSub === 'sheet' && sub !== 'sheet') stopTimer();
    state.omrSub = sub;
    ['home', 'key', 'sheet', 'result'].forEach(function (s) {
      var el = $('omr-sub-' + s);
      if (el) el.classList.toggle('hidden', s !== sub);
    });
    updateTopBar();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function setNotesSub(sub) {
    state.notesSub = sub;
    ['home', 'list', 'editor', 'reader', 'batch'].forEach(function (s) {
      var el = $('notes-sub-' + s);
      if (el) el.classList.toggle('hidden', s !== sub);
    });
    updateTopBar();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  async function handleHeaderBack() {
    if (state.activeTab === 'omr') {
      if (state.omrSub === 'key' && state.keySetupMode === 'temp_grade' && state.currentAttempt) {
        setOmrSub('sheet');
        startTimer();
        return true;
      }
      if (state.omrSub !== 'home') {
        await refreshAllData();
        renderOmrHome();
        setOmrSub('home');
        return true;
      }
    } else if (state.activeTab === 'notes') {
      if (state.notesSub === 'editor' || state.notesSub === 'reader' || state.notesSub === 'batch') {
        await openStudyList(state.currentListId, true);
        return true;
      }
      if (state.notesSub === 'list') {
        await refreshAllData();
        renderNotesHome();
        setNotesSub('home');
        return true;
      }
    }
    return false;
  }

  /* ==================== TAB 1: OMR HOME ==================== */
  function renderOmrHome() {
    $('omr-stat-exams').textContent = String(state.exams.length);
    $('omr-stat-attempts').textContent = String(state.attempts.length);

    var q = ($('exam-search-input').value || '').trim().toLowerCase();
    var filteredExams = state.exams.filter(function (ex) {
      return !q || String(ex.title || '').toLowerCase().includes(q);
    });

    var exEl = $('saved-exams-list');
    if (!filteredExams.length) {
      exEl.innerHTML = '<div class="empty-state">저장된 시험이 없습니다. [+ 새 시험 &amp; 답지 등록]으로 추가해 보세요.</div>';
    } else {
      exEl.innerHTML = filteredExams.map(function (ex) {
        var ansCnt = Object.keys(ex.answers || {}).length;
        var expCnt = Object.keys(Object.assign({}, ex.explanations || {}, ex.explanationImages || {})).length;
        var attCnt = state.attempts.filter(function (a) { return a.examId === ex.id; }).length;
        return (
          '<article class="list-card">' +
          '<div class="list-card-top"><h4 class="list-card-title">' + esc(ex.title) + '</h4>' +
          '<span class="chip chip-blue">' + ex.questionCount + '문항 · ' + (ex.choiceCount || 4) + '지</span></div>' +
          '<div class="list-card-meta"><span>정답 ' + ansCnt + '/' + ex.questionCount + '</span>' +
          '<span>해설 ' + expCnt + '/' + ex.questionCount + '</span><span>응시 ' + attCnt + '회</span></div>' +
          '<div class="list-card-actions">' +
          '<button class="btn btn-primary btn-sm" data-exam-action="launch" data-id="' + esc(ex.id) + '" type="button">OMR 풀기</button>' +
          '<button class="btn btn-outline btn-sm" data-exam-action="edit" data-id="' + esc(ex.id) + '" type="button">답지 수정</button>' +
          '<button class="btn btn-danger btn-sm" data-exam-action="delete" data-id="' + esc(ex.id) + '" type="button">삭제</button>' +
          '</div></article>'
        );
      }).join('');
    }

    var attEl = $('recent-attempts-list');
    var recent = state.attempts.slice(0, 10);
    if (!recent.length) {
      attEl.innerHTML = '<div class="empty-state">아직 응시 기록이 없습니다. 샘플 모의고사나 임시시험을 시작해 보세요!</div>';
    } else {
      attEl.innerHTML = recent.map(function (att) {
        var marked = Object.keys(att.userMarks || {}).length;
        var total = (att.activeQuestions && att.activeQuestions.length) || att.questionCount;
        var badge = att.graded
          ? '<span class="chip chip-green">' + att.scorePercent + '% (' + att.correctCount + '/' + att.gradedCount + ')</span>'
          : '<span class="chip chip-amber">' + (att.isTemp ? '임시시험' : '진행중') + ' · ' + marked + '/' + total + '</span>';
        return (
          '<article class="list-card">' +
          '<div class="list-card-top"><h4 class="list-card-title">' + esc(att.title) + '</h4>' + badge + '</div>' +
          '<div class="list-card-meta"><span>' + esc(modeLabel(att.gradingMode)) + '</span>' +
          '<span>' + formatDuration(att.elapsedSeconds) + '</span><span>' + formatDate(att.updatedAt) + '</span></div>' +
          '<div class="list-card-actions">' +
          (att.graded ? '<button class="btn btn-secondary btn-sm" data-att-action="result" data-id="' + esc(att.id) + '" type="button">결과 · 오답이관</button>' : '') +
          '<button class="btn btn-primary btn-sm" data-att-action="resume" data-id="' + esc(att.id) + '" type="button">' + (att.graded ? 'OMR 보기' : '이어 풀기') + '</button>' +
          '<button class="btn btn-danger btn-sm" data-att-action="delete" data-id="' + esc(att.id) + '" type="button">삭제</button>' +
          '</div></article>'
        );
      }).join('');
    }
  }

  /* ==================== TAB 1: KEY SETUP & PDF/AI SCAN ==================== */
  function parseSectionsInput(raw, total) {
    var str = String(raw || '').trim();
    if (!str) return [{ name: '전체 문항', start: 1, end: total }];
    var parts = str.split(/[\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var out = [];
    parts.forEach(function (part) {
      var m = part.match(/^(.+?)\s+(\d+)\s*[-~]\s*(\d+)$/);
      if (m) {
        var st = Math.max(1, Number(m[2]));
        var en = Math.min(total, Math.max(st, Number(m[3])));
        out.push({ name: m[1].trim(), start: st, end: en });
      }
    });
    return out.length ? out : [{ name: str, start: 1, end: total }];
  }

  function formatSectionsText(sections) {
    return Array.isArray(sections) ? sections.map(function (s) { return s.name + ' ' + s.start + '-' + s.end; }).join(', ') : '';
  }

  function setScanStatus(msg, kind) {
    var el = $('scan-status-banner');
    if (!msg) { el.className = 'scan-status hidden'; el.textContent = ''; return; }
    el.textContent = msg;
    el.className = 'scan-status' + (kind ? (' ' + kind) : '');
  }

  function openKeySetup(opts) {
    opts = opts || {};
    state.keySetupMode = opts.mode || 'library';
    state.pendingTempConfig = opts.tempConfig || null;
    state.editingExamId = opts.exam ? opts.exam.id : null;
    state.setupPhotos = [];

    $('btn-start-temp-with-loaded-key').classList.add('hidden');
    $('btn-save-key-and-grade').classList.add('hidden');
    $('btn-save-exam').classList.add('hidden');

    if (opts.mode === 'temp_start' && opts.tempConfig) {
      state.setupQuestionCount = opts.tempConfig.questionCount || 40;
      state.setupChoiceCount = opts.tempConfig.choiceCount || 4;
      state.setupAnswers = {};
      state.setupExplanations = {};
      state.setupExplanationImages = {};
      $('key-setup-heading').textContent = '임시시험 답지 먼저 등록';
      $('key-setup-badge').textContent = modeLabel(opts.tempConfig.gradingMode);
      $('setup-title').value = '임시시험 (' + formatDate(new Date().toISOString()) + ')';
      $('setup-sections').value = '';
      $('btn-start-temp-with-loaded-key').classList.remove('hidden');
    } else if (opts.mode === 'temp_grade' && state.currentAttempt) {
      var att = state.currentAttempt;
      state.setupQuestionCount = att.questionCount;
      state.setupChoiceCount = att.choiceCount || 4;
      state.setupAnswers = Object.assign({}, att.answers || {});
      state.setupExplanations = Object.assign({}, att.explanations || {});
      state.setupExplanationImages = Object.assign({}, att.explanationImages || {});
      $('key-setup-heading').textContent = '임시시험 답지 등록 및 채점';
      $('key-setup-badge').textContent = '임시시험 채점';
      $('setup-title').value = att.title || '임시시험';
      $('setup-sections').value = formatSectionsText(att.sections);
      $('btn-save-key-and-grade').classList.remove('hidden');
    } else if (opts.exam) {
      var ex = opts.exam;
      state.setupQuestionCount = ex.questionCount;
      state.setupChoiceCount = ex.choiceCount || 4;
      state.setupAnswers = Object.assign({}, ex.answers || {});
      state.setupExplanations = Object.assign({}, ex.explanations || {});
      state.setupExplanationImages = Object.assign({}, ex.explanationImages || {});
      $('key-setup-heading').textContent = '시험 · 정답지 수정';
      $('key-setup-badge').textContent = '시험 편집';
      $('setup-title').value = ex.title || '';
      $('setup-sections').value = formatSectionsText(ex.sections);
      $('btn-save-exam').classList.remove('hidden');
    } else {
      state.setupQuestionCount = 40;
      state.setupChoiceCount = 4;
      state.setupAnswers = {};
      state.setupExplanations = {};
      state.setupExplanationImages = {};
      $('key-setup-heading').textContent = '새 시험 & 답지 등록';
      $('key-setup-badge').textContent = '정답지 등록';
      $('setup-title').value = '';
      $('setup-sections').value = '';
      $('btn-save-exam').classList.remove('hidden');
    }

    $('setup-qcount').value = String(state.setupQuestionCount);
    $('setup-choice-count').value = String(state.setupChoiceCount);
    $('setup-quick-answers').value = '';
    $('setup-quick-explanations').value = '';
    setScanStatus('', '');
    renderSetupPhotos();
    renderVerifyGrid();
    setOmrSub('key');
  }

  function renderSetupPhotos() {
    var strip = $('uploaded-photos-strip');
    $('btn-run-ai-scan').disabled = state.setupPhotos.length === 0;
    if (!state.setupPhotos.length) { strip.classList.add('hidden'); strip.innerHTML = ''; return; }
    strip.classList.remove('hidden');
    strip.innerHTML = state.setupPhotos.map(function (p, idx) {
      return (
        '<div class="photo-thumb-card">' +
        '<img src="' + p.dataUrl + '" alt="페이지 ' + (idx + 1) + '" data-photo-act="zoom" data-idx="' + idx + '" />' +
        '<div class="photo-thumb-tools">' +
        '<button class="btn-mini" type="button" data-photo-act="rotate" data-idx="' + idx + '">↻</button>' +
        '<button class="btn-mini" type="button" data-photo-act="remove" data-idx="' + idx + '">삭제</button>' +
        '</div></div>'
      );
    }).join('');
  }

  function renderVerifyGrid() {
    var total = Math.max(1, Math.min(300, Number($('setup-qcount').value) || state.setupQuestionCount || 40));
    var cCount = Number($('setup-choice-count').value) || state.setupChoiceCount || 4;
    state.setupQuestionCount = total;
    state.setupChoiceCount = cCount;

    var filled = 0;
    var expCnt = 0;
    var html = [];
    for (var q = 1; q <= total; q++) {
      var k = String(q);
      var ans = Number(state.setupAnswers[k] || 0);
      if (ans >= 1 && ans <= cCount) filled++;
      var hasExp = Boolean((state.setupExplanations[k] || '').trim() || state.setupExplanationImages[k]);
      if (hasExp) expCnt++;
      var btns = '';
      for (var c = 1; c <= cCount; c++) {
        btns += '<button type="button" class="key-chip' + (ans === c ? ' selected' : '') + '" data-vq="' + q + '" data-vc="' + c + '">' + c + '</button>';
      }
      html.push(
        '<div class="verify-row"><span class="verify-qnum">' + q + '.</span>' +
        '<div class="verify-choices">' + btns + '</div>' +
        '<button type="button" class="btn-key-exp' + (hasExp ? ' has-exp' : '') + '" data-edit-exp-q="' + q + '">' + (hasExp ? '해설✓' : '해설') + '</button></div>'
      );
    }
    $('verify-grid').innerHTML = html.join('');
    $('verify-summary').textContent = '입력된 정답: ' + filled + ' / ' + total + '문항 · 해설: ' + expCnt + '문항';
  }

  async function handleAnswerFilesUpload(fileList) {
    var files = Array.from(fileList || []);
    if (!files.length) return;
    setScanStatus('파일을 분석하고 있습니다...', '');
    var pdfCount = 0;
    try {
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
        if (isPdf) {
          var pdfRes = await Engine.processPdfFile(f, function (prog) {
            setScanStatus('오프라인 PDF 변환 중 (' + prog.done + '/' + prog.total + '쪽)...', '');
          });
          if (pdfRes.pageImages && pdfRes.pageImages.length) state.setupPhotos.push.apply(state.setupPhotos, pdfRes.pageImages);
          if (pdfRes.kind === 'parsed_pdf' && pdfRes.parsed.extractedCount > 0) {
            applyParsedKey(pdfRes.parsed);
            pdfCount += pdfRes.parsed.extractedCount;
          }
        } else {
          state.setupPhotos.push(await Engine.processAnswerImageFile(f, 1600, 0.85));
        }
      }
      renderSetupPhotos();
      if (pdfCount > 0) {
        setScanStatus('오프라인 PDF 파싱 완료! 총 ' + pdfCount + '문항 정답을 무료로 불러왔습니다.', 'success');
      } else {
        setScanStatus(state.setupPhotos.length + '장의 페이지가 준비되었습니다. [✨ AI 답지·해설 인식]을 실행하거나 아래 빠른 입력을 사용하세요.', '');
      }
    } catch (err) {
      setScanStatus(err.message || '파일 처리 실패', 'error');
    }
  }

  function applyParsedKey(parsed) {
    if (!parsed) return;
    if (parsed.title && !$('setup-title').value.trim()) $('setup-title').value = parsed.title;
    if (parsed.questionCount && parsed.questionCount > state.setupQuestionCount) {
      state.setupQuestionCount = parsed.questionCount;
      $('setup-qcount').value = String(parsed.questionCount);
    }
    if (parsed.choiceCount === 5) {
      state.setupChoiceCount = 5;
      $('setup-choice-count').value = '5';
    }
    if (Array.isArray(parsed.sections) && parsed.sections.length && !$('setup-sections').value.trim()) {
      $('setup-sections').value = formatSectionsText(Engine.mergeSectionsNormalized(parsed.sections, state.setupQuestionCount));
    }
    state.setupAnswers = Object.assign({}, state.setupAnswers, parsed.answers || {});
    state.setupExplanations = Object.assign({}, state.setupExplanations, parsed.explanations || {});
    renderVerifyGrid();
  }

  /* ==================== TAB 1: OMR SHEET & 3 MODES ==================== */
  function getActiveQuestionNumbers(att) {
    if (Array.isArray(att.activeQuestions) && att.activeQuestions.length) {
      return att.activeQuestions.slice().sort(function (a, b) { return a - b; });
    }
    var arr = [];
    for (var q = 1; q <= att.questionCount; q++) arr.push(q);
    return arr;
  }

  async function openAttemptInOmr(attemptId) {
    var att = await Storage.getAttempt(attemptId);
    if (!att) { showToast('시험 기록을 찾을 수 없습니다.'); return; }
    state.currentAttempt = att;
    state.activeSectionFilter = 'all';
    state.timerPaused = false;
    $('btn-timer-toggle').textContent = '⏸';
    renderOmrControls();
    renderOmrSheet();
    applyOmrZoom(state.zoomScale);
    setOmrSub('sheet');
    if (!att.graded) startTimer();
  }

  function startTimer() {
    stopTimer();
    if (!state.currentAttempt || state.timerPaused) return;
    state.timerId = setInterval(function () {
      if (!state.currentAttempt || state.timerPaused || state.activeTab !== 'omr' || state.omrSub !== 'sheet') return;
      state.currentAttempt.elapsedSeconds = (state.currentAttempt.elapsedSeconds || 0) + 1;
      $('omr-timer').textContent = formatDuration(state.currentAttempt.elapsedSeconds);
      if (state.currentAttempt.elapsedSeconds % 10 === 0) Storage.saveAttempt(state.currentAttempt).catch(function () {});
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
    if (state.currentAttempt) Storage.saveAttempt(state.currentAttempt).catch(function () {});
  }

  function renderOmrControls() {
    var att = state.currentAttempt;
    if (!att) return;
    var badge = $('omr-badge');
    badge.textContent = att.isTemp ? '임시시험' : (att.activeQuestions ? '오답 재풀이' : '저장 시험');
    badge.className = 'chip ' + (att.isTemp ? 'chip-amber' : 'chip-blue');
    $('omr-exam-title').textContent = att.title || 'OMR 시험';
    $('omr-timer').textContent = formatDuration(att.elapsedSeconds);
    $('omr-style-select').value = state.omrStyle;
    $('omr-mode-select').value = att.gradingMode || 'full';
    $('omr-auto-exp-toggle').checked = Boolean(att.autoShowExplanation);
    $('omr-cols-select').value = state.omrColsMode;
    $('omr-cols-wrap').classList.toggle('hidden', state.omrStyle !== 'card');

    var hasKey = Object.keys(att.answers || {}).length > 0;
    $('btn-omr-upload-key').classList.toggle('hidden', !att.isTemp && hasKey);
    $('btn-omr-view-result').classList.toggle('hidden', !att.graded);
    $('btn-omr-grade-now').classList.toggle('hidden', att.isTemp && !hasKey);

    var tabsEl = $('omr-section-tabs');
    var sections = Array.isArray(att.sections) && att.sections.length ? att.sections : [{ name: '전체 문항', start: 1, end: att.questionCount }];
    if (sections.length <= 1 || (att.activeQuestions && att.activeQuestions.length)) {
      tabsEl.innerHTML = '<button class="section-tab active" data-sec="all" type="button">전체 문항</button>';
    } else {
      var btns = ['<button class="section-tab' + (state.activeSectionFilter === 'all' ? ' active' : '') + '" data-sec="all" type="button">전체</button>'];
      sections.forEach(function (sec, idx) {
        btns.push('<button class="section-tab' + (state.activeSectionFilter === String(idx) ? ' active' : '') + '" data-sec="' + idx + '" type="button">' + esc(sec.name) + ' (' + sec.start + '~' + sec.end + ')</button>');
      });
      tabsEl.innerHTML = btns.join('');
    }
    updateOmrProgress();
  }

  function updateOmrProgress() {
    var att = state.currentAttempt;
    if (!att) return;
    var nums = getActiveQuestionNumbers(att);
    var marked = nums.filter(function (q) { return Number((att.userMarks || {})[String(q)]) > 0; }).length;
    $('omr-progress-text').textContent = marked + ' / ' + nums.length + ' 마킹';
  }

  function buildOmrRowState(att, qNum) {
    var key = String(qNum);
    var userChoice = Number((att.userMarks || {})[key] || 0);
    var correctChoice = Number((att.answers || {})[key] || 0);
    var mode = att.gradingMode || 'full';
    var isRevealed = Boolean((att.revealed || {})[key]);
    var canEval = correctChoice >= 1 && (att.graded || ((mode === 'instant_reveal' || mode === 'instant_hide') && userChoice >= 1));
    var isCorrect = canEval && userChoice === correctChoice;
    var isWrong = canEval && userChoice !== correctChoice;
    var showCorrect = canEval && (att.graded || mode === 'instant_reveal' || (mode === 'instant_hide' && (isCorrect || isRevealed)));
    var hasExp = Boolean((att.explanations || {})[key] || (att.explanationImages || {})[key]);
    return {
      key: key, userChoice: userChoice, correctChoice: correctChoice, mode: mode,
      isFlagged: Boolean((att.uncertain || {})[key]), isRevealed: isRevealed,
      canEval: canEval, isCorrect: isCorrect, isWrong: isWrong, showCorrect: showCorrect, hasExp: hasExp
    };
  }

  function buildRealOmrRow(att, qNum, idxInCol, perCol) {
    var st = buildOmrRowState(att, qNum);
    var cCount = att.choiceCount || 4;
    var rowCls = 'real-omr-row';
    if (Math.floor(idxInCol / 5) % 2 === 1) rowCls += ' real-band-alt';
    if (idxInCol % 5 === 4 && idxInCol < perCol - 1) rowCls += ' real-split-5';
    if (st.isCorrect) rowCls += ' row-correct';
    else if (st.isWrong) rowCls += ' row-wrong';

    var bubbles = '';
    for (var c = 1; c <= cCount; c++) {
      var bc = 'real-bubble';
      if (st.userChoice === c) bc += st.canEval ? (st.isCorrect ? ' bubble-correct' : ' bubble-wrong') : ' marked';
      else if (st.showCorrect && st.correctChoice === c) bc += ' bubble-answer-reveal';
      bubbles += '<button type="button" class="' + bc + '" data-q="' + qNum + '" data-c="' + c + '">' + c + '</button>';
    }
    var status = '';
    if (st.canEval) {
      status += '<span class="real-grade-ox ' + (st.isCorrect ? 'ok' : 'no') + '">' + (st.isCorrect ? 'O' : 'X') + '</span>';
      if (st.mode === 'instant_hide' && st.isWrong && !st.isRevealed && !att.graded) {
        status += '<button type="button" class="real-btn-reveal" data-reveal-q="' + qNum + '">정답</button>';
      }
      if (st.hasExp && st.showCorrect) {
        status += '<button type="button" class="real-btn-exp" data-view-exp-q="' + qNum + '">해설</button>';
      }
    }
    return '<div class="' + rowCls + '" id="omr-row-' + qNum + '" data-col-idx="' + idxInCol + '" data-per-col="' + perCol + '">' +
      '<div class="real-omr-qcell' + (st.isFlagged ? ' flagged' : '') + '" data-flag-q="' + qNum + '">' + qNum + '</div>' +
      '<div class="real-omr-bubbles">' + bubbles + '</div><div class="real-omr-status">' + status + '</div></div>';
  }

  function buildCardOmrRow(att, qNum) {
    var st = buildOmrRowState(att, qNum);
    var cCount = att.choiceCount || 4;
    var rowCls = 'omr-row' + (st.isCorrect ? ' row-correct' : (st.isWrong ? ' row-wrong' : ''));
    var bubbles = '';
    for (var c = 1; c <= cCount; c++) {
      var bc = 'omr-bubble';
      if (st.userChoice === c) bc += st.canEval ? (st.isCorrect ? ' bubble-correct' : ' bubble-wrong') : ' marked';
      else if (st.showCorrect && st.correctChoice === c) bc += ' bubble-answer-reveal';
      bubbles += '<button type="button" class="' + bc + '" data-q="' + qNum + '" data-c="' + c + '">' + c + '</button>';
    }
    var status = '';
    if (st.canEval) {
      status += '<span class="grade-badge ' + (st.isCorrect ? 'ok' : 'no') + '">' + (st.isCorrect ? 'O' : 'X') + '</span>';
      if (st.mode === 'instant_hide' && st.isWrong && !st.isRevealed && !att.graded) {
        status += '<button type="button" class="btn-reveal-ans" data-reveal-q="' + qNum + '">정답</button>';
      }
      if (st.hasExp && st.showCorrect) {
        status += '<button type="button" class="btn-exp-chip" data-view-exp-q="' + qNum + '">해설</button>';
      }
    }
    return '<div class="' + rowCls + '" id="omr-row-' + qNum + '">' +
      '<div class="omr-q-left"><span class="omr-qnum" data-flag-q="' + qNum + '">' + String(qNum).padStart(2, '0') + '</span>' +
      '<button type="button" class="omr-flag' + (st.isFlagged ? ' active' : '') + '" data-flag-q="' + qNum + '">?</button></div>' +
      '<div class="omr-bubbles">' + bubbles + '</div><div class="omr-row-status">' + status + '</div></div>';
  }

  function buildRealOmrSheet(att, nums, tpl) {
    var cCount = att.choiceCount || 4;
    var headNums = '';
    for (var c = 1; c <= cCount; c++) headNums += '<span>' + c + '</span>';
    var colsHtml = '';
    for (var i = 0; i < nums.length; i += tpl.rowsPerCol) {
      var chunk = nums.slice(i, i + tpl.rowsPerCol);
      var rows = chunk.map(function (q, idx) { return buildRealOmrRow(att, q, idx, tpl.rowsPerCol); }).join('');
      var subBar = tpl.layout === 'sidebar_20' && tpl.id !== 'real_pink'
        ? '<div class="real-col-subject-bar">' + chunk[0] + '~' + chunk[chunk.length - 1] + '번</div>' : '';
      colsHtml += '<div class="real-omr-col">' + subBar + '<div class="real-omr-col-head"><span class="real-omr-col-qhead">문항</span><div class="real-omr-col-chead">' + headNums + '</div></div>' + rows + '</div>';
    }
    var meta = att.headerMeta || { examDigits: ['', '', '', '', '', '', '', ''], period: '1', testType: 'A' };
    var digits = Array.isArray(meta.examDigits) ? meta.examDigits : ['', '', '', '', '', ''];
    var idCount = tpl.layout === 'top_10' ? 8 : 6;
    var idCols = '';
    for (var col = 0; col < idCount; col++) {
      var v = digits[col] || '';
      var dBtns = '';
      for (var d = 0; d <= 9; d++) dBtns += '<button type="button" class="real-bubble real-bubble-sm' + (String(d) === String(v) ? ' marked' : '') + '" data-id-col="' + col + '" data-id-digit="' + d + '">' + d + '</button>';
      idCols += '<div class="real-omr-id-col"><div class="real-omr-id-write">' + esc(v) + '</div><div class="real-omr-digit-col">' + dBtns + '</div></div>';
    }

    if (tpl.layout === 'sidebar_20') {
      var wish = tpl.id === 'real_pink' ? '<div class="real-wish-panel">수험자 여러분의 합격을 기원합니다.</div>' : '';
      return '<div class="real-omr-paper"><div class="real-omr-timing-track"></div><div class="real-side-layout">' +
        '<aside class="real-side-panel"><div class="real-side-box"><div class="real-omr-box-title">성명 · 응시정보</div><div class="real-side-box-body">수험생 · ' + esc(tpl.name) + '</div></div>' +
        '<div class="real-side-box"><div class="real-omr-box-title">수험번호</div><div class="real-omr-id-cols" style="justify-content:center;">' + idCols + '</div></div></aside>' +
        '<div class="real-side-main"><div class="real-sheet-banner-title">' + esc(att.title || 'OMR 답안카드') + '</div>' +
        '<div class="real-omr-answer-columns">' + colsHtml + wish + '</div></div></div><div class="real-omr-timing-track"></div></div>';
    }

    return '<div class="real-omr-paper"><div class="real-omr-top-frame"><div class="real-omr-id-section">' +
      '<div class="real-omr-id-block"><div class="real-omr-box-title">수험번호</div><div class="real-omr-id-cols">' + idCols + '</div></div></div>' +
      '<div class="real-omr-right-main"><div class="real-omr-meta-grid">' +
      '<div class="real-omr-meta-cell"><span>성명</span><span class="real-omr-meta-val">수험생</span></div>' +
      '<div class="real-omr-meta-cell"><span>고사명</span><span class="real-omr-meta-val">' + esc(att.title || 'OMR') + '</span></div>' +
      '<div class="real-omr-meta-cell"><span>문항수</span><span class="real-omr-meta-val">' + att.questionCount + '문항</span></div>' +
      '<div class="real-omr-meta-cell"><span>채점방식</span><span class="real-omr-meta-val">' + esc(modeLabel(att.gradingMode)) + '</span></div>' +
      '<div class="real-omr-meta-cell"><span>감독</span><span class="real-omr-meta-val">인</span></div></div>' +
      '<div class="real-omr-answer-columns">' + colsHtml + '</div></div></div><div class="real-omr-timing-track"></div></div>';
  }

  function renderOmrSheet() {
    var att = state.currentAttempt;
    if (!att) return;
    var nums = getActiveQuestionNumbers(att);
    if (state.activeSectionFilter !== 'all') {
      var sec = (att.sections || [])[Number(state.activeSectionFilter)];
      if (sec) nums = nums.filter(function (q) { return q >= sec.start && q <= sec.end; });
    }
    var canvas = $('omr-sheet-canvas');
    var header = $('omr-card-header');
    var grid = $('omr-grid');
    var tpl = Engine.OMR_TEMPLATES[Engine.normalizeOmrStyle(state.omrStyle)];

    canvas.classList.remove('real-omr-mode', 'real-tpl-pink', 'real-tpl-purple', 'real-tpl-teal', 'real-tpl-navy');
    if (tpl.layout !== 'card') {
      canvas.classList.add('real-omr-mode');
      if (tpl.tplClass) canvas.classList.add(tpl.tplClass);
      header.classList.add('hidden');
      grid.style.display = 'block';
      grid.innerHTML = buildRealOmrSheet(att, nums, tpl);
      return;
    }

    header.classList.remove('hidden');
    grid.style.display = 'grid';
    var cols = state.omrColsMode === 'auto' ? (window.innerWidth >= 1024 ? 4 : (window.innerWidth >= 720 ? 2 : 1)) : (Number(state.omrColsMode) || 1);
    grid.style.setProperty('--omr-cols', String(cols));
    var blockSize = cols === 1 ? 10 : Math.ceil(nums.length / cols);
    var blocks = [];
    for (var i = 0; i < nums.length; i += blockSize) {
      var chunk = nums.slice(i, i + blockSize);
      blocks.push('<div class="omr-block"><div class="omr-block-title"><span>' + chunk[0] + '번 ~ ' + chunk[chunk.length - 1] + '번</span><span>' + chunk.length + '문항</span></div>' +
        chunk.map(function (q) { return buildCardOmrRow(att, q); }).join('') + '</div>');
    }
    grid.innerHTML = blocks.join('');
  }

  function applyOmrZoom(scale) {
    state.zoomScale = Math.max(0.65, Math.min(2.2, Math.round(scale * 100) / 100));
    $('omr-sheet-canvas').style.transform = 'scale(' + state.zoomScale + ')';
    $('btn-zoom-reset').textContent = Math.round(state.zoomScale * 100) + '%';
  }

  /* ==================== TAB 1: RESULT + ONE-CLICK TRANSFER ==================== */
  async function openResultView(attempt) {
    state.currentAttempt = attempt;
    state.lastTransferredListId = null;
    var summary = Engine.gradeAttempt(attempt);

    $('result-score-percent').textContent = summary.scorePercent + '%';
    $('result-score-fraction').textContent = summary.correctCount + ' / ' + summary.gradedCount + ' 정답';
    $('result-exam-title').textContent = attempt.title || '채점 결과';
    $('result-mode-badge').textContent = modeLabel(attempt.gradingMode);
    $('result-time-badge').textContent = '소요시간 ' + formatDuration(attempt.elapsedSeconds);
    $('result-detail-line').textContent = '총 ' + summary.gradedCount + '문항 중 정답 ' + summary.correctCount + '개 · 오답/미표기 ' + summary.wrongNumbers.length + '개';

    var hasWrong = summary.wrongNumbers.length > 0;
    $('result-transfer-box').classList.toggle('hidden', !hasWrong);
    $('btn-open-transferred-list').classList.add('hidden');
    $('result-transfer-hint').textContent = '오답 ' + summary.wrongNumbers.length + '문항의 정답·내 답·해설·도표 이미지를 풀이노트로 즉시 이관하며 중복을 자동 방지합니다.';
    $('btn-retry-wrong').classList.toggle('hidden', !hasWrong);
    $('btn-save-temp-to-library').classList.toggle('hidden', !attempt.isTemp);

    $('result-section-bars').innerHTML = summary.sectionResults.map(function (s) {
      return '<div class="sec-bar-row"><div class="sec-bar-head"><span>' + esc(s.name) + ' (' + s.start + '~' + s.end + ')</span>' +
        '<span>' + s.correct + '/' + s.graded + ' (' + s.scorePercent + '%)</span></div>' +
        '<div class="sec-bar-track"><div class="sec-bar-fill" style="width:' + s.scorePercent + '%"></div></div></div>';
    }).join('');

    $('result-wrong-list').innerHTML = !hasWrong
      ? '<span class="chip chip-green">만점입니다! 틀린 문제가 없습니다.</span>'
      : summary.wrongNumbers.map(function (q) { return '<button type="button" class="wrong-chip" data-jump-q="' + q + '">' + q + '번</button>'; }).join('');

    renderResultComparison(attempt, summary);
    setOmrSub('result');
  }

  function renderResultComparison(att, summary) {
    summary = summary || Engine.gradeAttempt(att);
    var filter = $('result-review-filter').value || 'wrong';
    var allNums = getActiveQuestionNumbers(att);
    var nums = filter === 'wrong' ? summary.wrongNumbers
      : (filter === 'with_exp' ? allNums.filter(function (q) { return Boolean((att.explanations || {})[String(q)] || (att.explanationImages || {})[String(q)]); }) : allNums);

    if (!nums.length) {
      $('result-comparison-table').innerHTML = '<div class="empty-state">표시할 문항이 없습니다.</div>';
      return;
    }
    $('result-comparison-table').innerHTML = nums.map(function (q) {
      var k = String(q);
      var u = (att.userMarks || {})[k];
      var c = (att.answers || {})[k];
      var ok = u && c && Number(u) === Number(c);
      var exp = (att.explanations || {})[k] || '';
      var img = (att.explanationImages || {})[k] || '';
      return '<article class="comp-card ' + (ok ? 'is-correct' : 'is-wrong') + '">' +
        '<div class="comp-card-head"><div style="display:flex;align-items:center;gap:8px;"><strong>' + q + '번</strong>' +
        '<span class="chip ' + (ok ? 'chip-green' : 'chip-red') + '">' + (ok ? '정답' : '오답') + '</span>' +
        '<span style="font-size:13px;">내 답 <b>' + (u ? u + '번' : '미표기') + '</b> · 정답 <b style="color:var(--green)">' + (c ? c + '번' : '-') + '</b></span></div>' +
        '<button type="button" class="btn btn-outline btn-sm" data-jump-q="' + q + '">OMR 보기</button></div>' +
        (img ? '<img src="' + img + '" class="comp-card-exp-img" data-zoom-src="' + img + '" alt="해설 도표" />' : '') +
        (exp ? '<div class="comp-card-exp">' + esc(exp) + '</div>' : '') + '</article>';
    }).join('');
  }

  async function handleOneClickTransferWrongAnswers() {
    if (!state.currentAttempt) return;
    var wrongItems = Engine.extractWrongItemsForNotes(state.currentAttempt);
    if (!wrongItems.length) {
      showToast('이관할 오답 문항이 없습니다.');
      return;
    }
    var res = await Storage.transferWrongAnswersToNotes(state.currentAttempt, { wrongItems: wrongItems });
    await refreshAllData();
    if (res.list) {
      state.lastTransferredListId = res.list.id;
      $('btn-open-transferred-list').classList.remove('hidden');
    }
    if (res.addedCount > 0 && res.skippedCount > 0) {
      $('result-transfer-hint').textContent = '새로 ' + res.addedCount + '문항을 "' + res.list.title + '"에 이관했고, 이미 저장된 ' + res.skippedCount + '문항은 중복 방지되었습니다.';
      showToast('📚 ' + res.addedCount + '문항 이관 완료! (중복 ' + res.skippedCount + '건 건너뜀)');
    } else if (res.addedCount > 0) {
      $('result-transfer-hint').textContent = '오답 ' + res.addedCount + '문항을 "' + res.list.title + '" 풀이노트로 즉시 이관했습니다!';
      showToast('📚 오답 ' + res.addedCount + '문항을 풀이노트로 보냈습니다!');
    } else {
      $('result-transfer-hint').textContent = '이미 모든 오답 문항(' + res.skippedCount + '건)이 풀이노트에 등록되어 있어 중복 생성을 방지했습니다.';
      showToast('이미 풀이노트에 등록된 오답입니다 (중복 방지됨).');
    }
  }

  /* ==================== TAB 2: STUDY NOTES (LISTS, EDITOR, READER, BLIND, BATCH) ==================== */
  function getListById(id) { return state.lists.find(function (l) { return l.id === id; }) || null; }
  function getNotesByList(id) { return state.notes.filter(function (n) { return n.listId === id; }); }

  function filterNotes(notes, query, filterKey) {
    return notes.filter(function (n) {
      if (filterKey === 'starred' && !n.starred) return false;
      if (filterKey === 'confused' && n.status !== 'confused') return false;
      if (filterKey === 'reviewing' && n.status !== 'reviewing') return false;
      if (filterKey === 'mastered' && n.status !== 'mastered') return false;
      if (query) {
        var hay = [n.title || '', n.rawText || '', (n.tags || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(query) === -1) return false;
      }
      return true;
    });
  }

  function renderNoteCardHtml(note, opts) {
    opts = opts || {};
    var st = STATUS_META[note.status] || STATUS_META.confused;
    var snippet = Formatter.cleanPlainSnippet(note.rawText || '', 100) || (note.imageIds && note.imageIds.length ? ('📷 첨부 이미지 ' + note.imageIds.length + '장') : '내용 없음');
    var tags = (note.tags || []).slice(0, 4).map(function (t) { return '<span class="tag-pill">#' + esc(t) + '</span>'; }).join('');
    return '<button type="button" class="note-card-btn" data-open-note="' + esc(note.id) + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap;"><span class="chip ' + st.cls + '">' + st.label + '</span>' +
      (note.sourceRef ? '<span class="chip chip-red">OMR 연동</span>' : '') +
      (note.imageIds && note.imageIds.length ? '<span class="chip chip-gray">📷 ' + note.imageIds.length + '</span>' : '') +
      '</div><span>' + (note.starred ? '⭐' : '') + '</span></div>' +
      '<strong style="font-size:15px;">' + esc(note.title) + '</strong>' +
      '<p class="note-card-preview' + (opts.blind ? ' is-blind' : '') + '">' + esc(snippet) + '</p>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">' +
      '<div style="display:flex;gap:4px;flex-wrap:wrap;">' + tags + '</div>' +
      '<span style="font-size:11.5px;color:var(--text-muted);">' + formatDate(note.updatedAt) + '</span></div></button>';
  }

  function renderNotesHome() {
    var mastered = state.notes.filter(function (n) { return n.status === 'mastered'; }).length;
    $('notes-stats-strip').innerHTML =
      '<div class="kpi-card"><span class="kpi-num">' + state.lists.length + '</span><span class="kpi-label">과목 리스트</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + state.notes.length + '</span><span class="kpi-label">전체 노트</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + (state.notes.length - mastered) + '</span><span class="kpi-label">복습 필요</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + mastered + '</span><span class="kpi-label">마스터</span></div>';

    var q = state.notesSearch.trim().toLowerCase();
    $('btn-notes-search-clear').classList.toggle('hidden', !q);
    var listsEl = $('study-lists-container');
    if (!state.lists.length) {
      listsEl.innerHTML = '<div class="empty-state">리스트가 없습니다. 새 과목 리스트를 만들거나 OMR 오답을 보내보세요!</div>';
    } else {
      listsEl.innerHTML = state.lists.map(function (l) {
        var ns = getNotesByList(l.id);
        var done = ns.filter(function (n) { return n.status === 'mastered'; }).length;
        var pct = ns.length ? Math.round((done / ns.length) * 100) : 0;
        return '<button type="button" class="study-list-btn" data-open-list="' + esc(l.id) + '">' +
          '<div class="study-list-icon" style="background:' + esc(l.color) + '20;color:' + esc(l.color) + ';">' + esc(l.icon || '📘') + '</div>' +
          '<div class="study-list-body"><h3>' + esc(l.title) + '</h3><p>' + esc(l.description || '오답 · AI 해설 노트') + '</p>' +
          '<p>' + ns.length + '문제 · 마스터 ' + pct + '%</p></div><span>›</span></button>';
      }).join('');
    }

    var searchBox = $('notes-search-results');
    if (q || state.notesHomeFilter !== 'all') {
      searchBox.classList.remove('hidden');
      var matched = filterNotes(state.notes, q, state.notesHomeFilter);
      searchBox.innerHTML = matched.length
        ? matched.map(function (n) { return renderNoteCardHtml(n, { blind: false }); }).join('')
        : '<div class="empty-state">조건에 일치하는 노트가 없습니다.</div>';
    } else {
      searchBox.classList.add('hidden');
    }
  }

  async function openStudyList(listId, forceList) {
    await refreshAllData();
    var list = getListById(listId);
    if (!list) { renderNotesHome(); setNotesSub('home'); return; }
    state.currentListId = list.id;
    var ns = getNotesByList(list.id);
    if (!ns.length && !forceList) {
      await openNoteEditor(null, list.id);
      return;
    }
    renderNotesListDetail();
    setNotesSub('list');
  }

  function renderNotesListDetail() {
    var list = getListById(state.currentListId);
    if (!list) return;
    var allNs = getNotesByList(list.id);
    $('list-detail-title').textContent = (list.icon || '📘') + ' ' + list.title;
    $('list-detail-desc').textContent = list.description || '';
    $('list-detail-count').textContent = allNs.length + '문제';

    var bBtn = $('btn-toggle-list-blind');
    bBtn.classList.toggle('active', state.listBlindMode);
    bBtn.setAttribute('aria-pressed', String(state.listBlindMode));
    bBtn.textContent = state.listBlindMode ? '👀 해설 보이기' : '🙈 해설 가리고 풀기';

    var filtered = filterNotes(allNs, '', state.notesListFilter);
    $('list-notes-container').innerHTML = filtered.length
      ? filtered.map(function (n) { return renderNoteCardHtml(n, { blind: state.listBlindMode }); }).join('')
      : '<div class="empty-state">표시할 문제 해설이 없습니다.</div>';
  }

  async function openNoteEditor(noteId, listId) {
    var targetListId = listId || state.currentListId || (state.lists[0] && state.lists[0].id);
    var note = noteId ? await Storage.getNote(noteId) : null;
    if (note) targetListId = note.listId;
    var imgs = (note && note.imageIds && note.imageIds.length) ? await Storage.getImagesByIds(note.imageIds) : [];

    state.currentListId = targetListId;
    state.editor = {
      noteId: note ? note.id : null,
      listId: targetListId,
      status: note ? note.status : 'confused',
      starred: note ? Boolean(note.starred) : false,
      images: imgs.slice(),
      deletedImageIds: []
    };

    var list = getListById(targetListId);
    $('editor-list-badge').textContent = list ? ((list.icon || '📘') + ' ' + list.title) : '리스트';
    $('note-title-input').value = note ? note.title : '';
    $('note-tags-input').value = note && note.tags ? note.tags.map(function (t) { return '#' + t; }).join(' ') : '';
    $('note-raw-textarea').value = note ? note.rawText : '';
    syncEditorControls();
    renderEditorImages();
    updateEditorPreview();
    setNotesSub('editor');
  }

  function syncEditorControls() {
    $('note-status-group').querySelectorAll('.seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-status') === state.editor.status);
    });
    $('btn-note-star').textContent = state.editor.starred ? '⭐ 중요' : '☆ 중요';
  }

  function renderEditorImages() {
    var el = $('editor-images-list');
    el.innerHTML = state.editor.images.map(function (im, idx) {
      return '<div class="editor-img-card"><img src="' + im.dataUrl + '" data-ed-img-act="zoom" data-idx="' + idx + '" alt="첨부" />' +
        '<div style="display:flex;justify-content:space-between;padding:4px;"><span style="font-size:11px;font-weight:700;">' + (im.role === 'explanation' ? '해설' : '문제') + '</span>' +
        '<button type="button" class="btn-mini" data-ed-img-act="del" data-idx="' + idx + '">✕</button></div></div>';
    }).join('');
  }

  function updateEditorPreview() {
    var live = $('chk-live-preview').checked;
    $('editor-preview-card').classList.toggle('hidden', !live);
    if (!live) return;
    var raw = $('note-raw-textarea').value || '';
    $('editor-preview-title').textContent = $('note-title-input').value.trim() || Formatter.extractAutoTitle(raw, '미리보기 제목');
    $('editor-preview-body').innerHTML = raw.trim() ? Formatter.formatToHtml(raw) : '<p class="panel-sub">해설을 입력하면 실시간으로 구조화됩니다.</p>';
  }

  async function saveEditorNote() {
    var raw = ($('note-raw-textarea').value || '').trim();
    var title = ($('note-title-input').value || '').trim() || Formatter.extractAutoTitle(raw, '캡처 문제 노트');
    if (!raw && !state.editor.images.length) { showToast('해설 내용이나 이미지를 1개 이상 입력해 주세요.'); return; }
    var tags = ($('note-tags-input').value || '').split(/[\s,]+/).map(function (t) { return t.replace(/^#+/, '').trim(); }).filter(Boolean);
    if (!tags.length && raw) tags = Formatter.extractAutoTags(raw);

    var saved = await Storage.saveNote({
      id: state.editor.noteId || undefined,
      listId: state.editor.listId,
      title: title,
      rawText: raw,
      tags: tags,
      status: state.editor.status,
      starred: state.editor.starred,
      imageIds: []
    });

    var finalIds = [];
    for (var i = 0; i < state.editor.images.length; i++) {
      var im = state.editor.images[i];
      var sImg = await Storage.saveImage({
        id: im.isTemp ? undefined : im.id,
        noteId: saved.id,
        role: im.role || 'problem',
        caption: im.caption || '',
        dataUrl: im.dataUrl,
        width: im.width,
        height: im.height
      });
      finalIds.push(sImg.id);
    }
    for (var d = 0; d < state.editor.deletedImageIds.length; d++) {
      await Storage.deleteImage(state.editor.deletedImageIds[d]);
    }
    await Storage.saveNote({ id: saved.id, imageIds: finalIds });
    await refreshAllData();
    showToast('풀이노트가 저장되었습니다.');
    await openNoteReader(saved.id);
  }

  async function openNoteReader(noteId) {
    await refreshAllData();
    var note = state.notes.find(function (n) { return n.id === noteId; });
    if (!note) return;
    state.currentNoteId = note.id;
    state.currentListId = note.listId;
    state.readerBlindMode = state.listBlindMode;

    var list = getListById(note.listId);
    var st = STATUS_META[note.status] || STATUS_META.confused;
    $('reader-list-badge').textContent = list ? ((list.icon || '📘') + ' ' + list.title) : '리스트';
    var stBtn = $('btn-reader-status');
    stBtn.className = 'chip ' + st.cls;
    stBtn.textContent = st.label;
    $('btn-reader-star').textContent = note.starred ? '⭐' : '☆';
    $('reader-tags').innerHTML = (note.tags || []).map(function (t) { return '<span class="tag-pill">#' + esc(t) + '</span>'; }).join('');
    $('reader-title').textContent = note.title;
    $('reader-meta').textContent = '수정: ' + formatDate(note.updatedAt) + (note.sourceRef ? ' · OMR 오답 연동' : '');

    var imgs = note.imageIds && note.imageIds.length ? await Storage.getImagesByIds(note.imageIds) : [];
    var pImgs = imgs.filter(function (im) { return im.role !== 'explanation'; });
    var eImgs = imgs.filter(function (im) { return im.role === 'explanation'; });
    $('reader-problem-images').innerHTML = pImgs.map(function (im) { return '<img src="' + im.dataUrl + '" data-zoom-src="' + im.dataUrl + '" alt="문제 이미지" />'; }).join('');
    $('reader-expl-images').innerHTML = eImgs.map(function (im) { return '<img src="' + im.dataUrl + '" data-zoom-src="' + im.dataUrl + '" alt="해설 도표" />'; }).join('');
    $('reader-body').innerHTML = note.rawText ? Formatter.formatToHtml(note.rawText) : '<p class="panel-sub">텍스트 해설이 없습니다.</p>';

    syncReaderBlindUi();
    var siblings = getNotesByList(note.listId);
    var idx = siblings.findIndex(function (n) { return n.id === note.id; });
    $('btn-reader-prev').disabled = idx <= 0;
    $('btn-reader-next').disabled = idx === -1 || idx >= siblings.length - 1;
    $('btn-reader-prev').dataset.targetId = idx > 0 ? siblings[idx - 1].id : '';
    $('btn-reader-next').dataset.targetId = (idx !== -1 && idx < siblings.length - 1) ? siblings[idx + 1].id : '';
    setNotesSub('reader');
  }

  function syncReaderBlindUi() {
    var b = $('btn-reader-blind-toggle');
    b.classList.toggle('active', state.readerBlindMode);
    b.setAttribute('aria-pressed', String(state.readerBlindMode));
    b.textContent = state.readerBlindMode ? '👀 해설 보이기' : '🙈 해설 가리고 풀기';
    $('reader-blind-cover').classList.toggle('hidden', !state.readerBlindMode);
    $('reader-body').classList.toggle('hidden', state.readerBlindMode);
    $('reader-expl-images').classList.toggle('hidden', state.readerBlindMode);
  }

  /* ==================== TAB 2: BATCH MULTI-CROP ==================== */
  function openBatchCropView(listId) {
    state.batch = { listId: listId || state.currentListId, pages: [], results: [], busy: false };
    var list = getListById(state.batch.listId);
    $('batch-list-badge').textContent = list ? ((list.icon || '📘') + ' ' + list.title) : '다중 크롭';
    $('batch-raw-textarea').value = '';
    $('batch-progress-box').classList.add('hidden');
    $('batch-results-section').classList.add('hidden');
    renderBatchPages();
    renderBatchResults();
    setNotesSub('batch');
  }

  function renderBatchPages() {
    $('batch-pages-list').innerHTML = state.batch.pages.map(function (p, idx) {
      return '<div class="photo-thumb-card"><img src="' + p.dataUrl + '" data-zoom-src="' + p.dataUrl + '" alt="페이지" />' +
        '<div class="photo-thumb-tools"><span style="font-size:11px;">' + (idx + 1) + '쪽</span>' +
        '<button type="button" class="btn-mini" data-batch-rm-page="' + idx + '">삭제</button></div></div>';
    }).join('');
  }

  function renderBatchResults() {
    var sec = $('batch-results-section');
    var saveBtn = $('btn-batch-save-all');
    if (!state.batch.results.length) { sec.classList.add('hidden'); saveBtn.disabled = true; return; }
    sec.classList.remove('hidden');
    var checkedCnt = state.batch.results.filter(function (r) { return r.checked; }).length;
    $('batch-results-summary').textContent = state.batch.results.length + '개 추출 · ' + checkedCnt + '개 선택';
    saveBtn.disabled = checkedCnt === 0;

    $('batch-results-list').innerHTML = state.batch.results.map(function (item, idx) {
      return '<div class="panel" data-batch-idx="' + idx + '">' +
        '<div style="display:flex;gap:6px;align-items:center;margin-bottom:8px;">' +
        '<input type="checkbox" data-batch-field="checked" ' + (item.checked ? 'checked' : '') + ' />' +
        '<input type="text" data-batch-field="number" value="' + esc(item.number) + '" placeholder="번호" style="width:64px;padding:6px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);" />' +
        '<input type="text" data-batch-field="title" value="' + esc(item.title) + '" placeholder="문제 제목" style="flex:1;padding:6px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);" />' +
        (item.pageIndex >= 0 ? '<button type="button" class="btn btn-outline btn-sm" data-batch-act="crop">✂️</button>' : '') +
        '<button type="button" class="btn btn-danger btn-sm" data-batch-act="del">✕</button></div>' +
        (item.croppedDataUrl ? '<img src="' + item.croppedDataUrl + '" class="exp-img-preview" data-zoom-src="' + item.croppedDataUrl + '" alt="크롭 문제" style="margin-bottom:8px;" />' : '') +
        '<textarea rows="3" data-batch-field="explanation" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);">' + esc(item.explanation) + '</textarea></div>';
    }).join('');
  }

  async function runBatchCrop(mode) {
    var rawText = ($('batch-raw-textarea').value || '').trim();
    if (!state.batch.pages.length && !rawText) { showToast('문제 사진이나 해설 텍스트를 먼저 입력해 주세요.'); return; }
    $('batch-progress-box').classList.remove('hidden');
    $('batch-progress-text').textContent = mode === 'ai' ? 'AI가 문제 영역을 분석하고 있습니다...' : '오프라인 여백 기준으로 문제를 분할 중입니다...';

    try {
      var splitRes = AI.splitBatchExplanations(rawText);
      var targetNums = splitRes.sections.map(function (s) { return s.number; });
      var results = [];

      if (!state.batch.pages.length) {
        splitRes.sections.forEach(function (sec, idx) {
          results.push({ id: 'b_' + idx, checked: true, pageIndex: -1, number: sec.number, title: sec.title, bbox: null, croppedDataUrl: '', explanation: sec.body });
        });
      } else {
        for (var p = 0; p < state.batch.pages.length; p++) {
          var page = state.batch.pages[p];
          var detected = mode === 'ai'
            ? await AI.detectProblemsWithAI(page.dataUrl, AI.loadConfig(), targetNums)
            : await AI.detectProblemsHeuristic(page.dataUrl);
          for (var k = 0; k < detected.length; k++) {
            var crop = await AI.cropImageByNormalizedBox(page.dataUrl, detected[k].bbox, 12, 30);
            results.push({
              id: 'b_' + p + '_' + k,
              checked: true,
              pageIndex: p,
              number: detected[k].number,
              title: detected[k].title,
              bbox: crop.bbox,
              croppedDataUrl: crop.dataUrl,
              croppedWidth: crop.width,
              croppedHeight: crop.height,
              explanation: ''
            });
          }
        }
        if (rawText) AI.matchDetectedToExplanations(results, splitRes);
      }

      state.batch.results = results;
      renderBatchResults();
      updateHeaderCreditPill();
      showToast(results.length + '개의 문제를 추출했습니다!');
    } catch (err) {
      showToast('분석 오류: ' + (err.message || '실패'));
      if (isInsufficientCreditsError(err)) {
        openLowCreditsModal(err.message);
      }
    } finally {
      $('batch-progress-box').classList.add('hidden');
    }
  }

  /* ==================== TAB 3: ANALYTICS / REVIEW ==================== */
  function renderAnalyticsTab() {
    var an = Engine.computeAnalytics(state.exams, state.attempts, state.notes);
    $('analytics-kpi-grid').innerHTML =
      '<div class="kpi-card"><span class="kpi-num">' + an.gradedAttemptsCount + '</span><span class="kpi-label">채점 완료 응시</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + an.overallAccuracyPercent + '%</span><span class="kpi-label">평균 정답률</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + an.noteMasteryPercent + '%</span><span class="kpi-label">노트 마스터율</span></div>' +
      '<div class="kpi-card"><span class="kpi-num">' + formatDuration(an.totalElapsedSeconds) + '</span><span class="kpi-label">누적 풀이 시간</span></div>';

    var subEl = $('analytics-subject-bars');
    if (!an.subjectStats.length) {
      subEl.innerHTML = '<div class="empty-state">채점된 시험 기록이 쌓이면 과목별 정답률과 오답률이 자동으로 표시됩니다.</div>';
    } else {
      subEl.innerHTML = an.subjectStats.map(function (s) {
        return '<div class="sec-bar-row"><div class="sec-bar-head"><span>' + esc(s.name) + '</span>' +
          '<span>정답률 ' + s.accuracyPercent + '% · 오답률 ' + s.wrongRatePercent + '% (' + s.correct + '/' + s.graded + ')</span></div>' +
          '<div class="sec-bar-track"><div class="sec-bar-fill" style="width:' + s.accuracyPercent + '%"></div></div></div>';
      }).join('');
    }

    var weakEl = $('analytics-weak-list');
    if (!an.weakQuestions.length) {
      weakEl.innerHTML = '<div class="empty-state">아직 누적된 오답 문항이 없습니다.</div>';
    } else {
      weakEl.innerHTML = an.weakQuestions.map(function (w) {
        var linked = state.notes.some(function (n) { return n.sourceRef === w.sourceRef; });
        return '<div class="list-card"><div class="list-card-top"><strong>[' + w.questionNo + '번] ' + esc(w.examTitle) + '</strong>' +
          '<span class="chip chip-red">오답 ' + w.missCount + '회</span></div>' +
          '<div class="list-card-meta"><span>과목: ' + esc(w.sectionName) + '</span><span>정답: ' + (w.correctAnswer ? w.correctAnswer + '번' : '-') + '</span>' +
          (linked ? '<span class="chip chip-green">풀이노트 등록됨</span>' : '<span class="chip chip-amber">풀이노트 미등록</span>') + '</div></div>';
      }).join('');
    }

    var trendEl = $('analytics-trend-list');
    if (!an.examTrends.length) {
      trendEl.innerHTML = '<div class="empty-state">시험을 1회 이상 채점하면 회독 점수 추이가 표시됩니다.</div>';
    } else {
      trendEl.innerHTML = an.examTrends.map(function (t) {
        var deltaTxt = t.delta > 0 ? ('+' + t.delta + '%p') : (t.delta + '%p');
        return '<div class="list-card"><div class="list-card-top"><strong>' + esc(t.title) + '</strong>' +
          '<span class="chip chip-blue">' + t.rounds + '회독 · 최근 ' + t.latestScore + '%</span></div>' +
          '<div class="list-card-meta"><span>첫 점수 ' + t.firstScore + '%</span><span>변화 ' + deltaTxt + '</span></div></div>';
      }).join('');
    }
  }

  /* ==================== TAB 4: SETTINGS / PLAN / CLOUD / BACKUP ==================== */
  async function renderSettingsTab() {
    var aiCfg = AI.loadConfig();
    var syncCfg = Sync.loadConfig();
    var planMeta = Cloud ? Cloud.getPlanMeta() : { planTier: aiCfg.planTier, planExpiresAt: null, creditsRemaining: aiCfg.creditsRemaining };

    var tierObj = Sync.PLAN_TIERS.find(function (p) { return p.id === planMeta.planTier; }) || Sync.PLAN_TIERS[0];
    $('settings-plan-status').textContent = '현재 플랜: ' + tierObj.name + ' · 잔여 ' + planMeta.creditsRemaining + ' 크레딧';
    $('settings-plan-badge').textContent = String(planMeta.planTier || 'free').toUpperCase();
    var expEl = $('settings-plan-expiry');
    if (expEl) {
      if (planMeta.planExpiresAt) {
        var expDate = new Date(planMeta.planExpiresAt);
        expEl.textContent = '이용권 만료 예정일: ' + expDate.getFullYear() + '-' + String(expDate.getMonth() + 1).padStart(2, '0') + '-' + String(expDate.getDate()).padStart(2, '0');
        expEl.classList.remove('hidden');
      } else {
        expEl.textContent = '';
        expEl.classList.add('hidden');
      }
    }

    // Cloud Account Card & Pass code demo badge visibility
    var cloudCfg = Cloud ? Cloud.getConfig() : { supabaseUrl: '', supabaseAnonKey: '' };
    var isCloud = Boolean(Cloud && Cloud.isCloudConfigured());
    var session = Cloud ? Cloud.getSession() : null;
    var signedIn = Boolean(isCloud && session && session.user && session.user.id);
    var cloudHost = cloudCfg.supabaseUrl ? cloudCfg.supabaseUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') : '';

    // Keep SOMR-DEMO-30DAY visible before sign-in for seamless offline trial; hide once signed into live cloud
    if ($('pass-demo-badge')) $('pass-demo-badge').classList.toggle('hidden', signedIn);
    if ($('pass-demo-hint')) $('pass-demo-hint').classList.toggle('hidden', signedIn);

    if ($('cloud-mode-desc')) {
      if (signedIn && cloudHost) {
        $('cloud-mode-desc').textContent = '서울 실서버 연결됨 (' + cloudHost + ') · 멀티기기 클라우드 동기화·실제 이용권·AI 프록시 활성화';
      } else if (isCloud && cloudHost) {
        $('cloud-mode-desc').textContent = '실서버 연결 준비됨 (' + cloudHost + ') · 로그인 전에는 무료 오프라인 체험(체험 코드 SOMR-DEMO-30DAY)으로 동작하며, 이메일 로그인 시 클라우드 동기화가 활성화됩니다.';
      } else {
        $('cloud-mode-desc').textContent = '기본값은 비로그인 오프라인 로컬(IndexedDB)이며, Supabase 연결 시 멀티기기 동기화를 지원합니다.';
      }
    }
    if ($('cloud-auth-badge')) {
      $('cloud-auth-badge').textContent = signedIn
        ? ('클라우드 연결됨 · ' + cloudHost)
        : (isCloud ? ('실서버 대기 (' + cloudHost + ')') : '로컬/데모 모드');
      $('cloud-auth-badge').className = 'chip ' + (signedIn ? 'chip-green' : (isCloud ? 'chip-blue' : 'chip-gray'));
    }
    if ($('cloud-auth-logged-out')) $('cloud-auth-logged-out').classList.toggle('hidden', signedIn);
    if ($('cloud-auth-logged-in')) $('cloud-auth-logged-in').classList.toggle('hidden', !signedIn);
    if (signedIn && $('cloud-user-email')) {
      $('cloud-user-email').textContent = session.user.email || '로그인 사용자';
    }
    if ($('cloud-last-sync')) {
      $('cloud-last-sync').textContent = '마지막 동기화: ' + (syncCfg.lastSyncedAt ? formatDate(syncCfg.lastSyncedAt) : '아직 기록 없음');
    }

    $('plan-tiers-grid').innerHTML = Sync.PLAN_TIERS.map(function (tier) {
      var active = tier.id === planMeta.planTier;
      return '<div class="plan-card' + (active ? ' active' : '') + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><strong>' + esc(tier.name) + '</strong>' +
        (tier.badge ? '<span class="chip chip-amber">' + esc(tier.badge) + '</span>' : '') + '</div>' +
        '<div class="plan-price">' + esc(tier.priceLabel) + '</div>' +
        '<span class="chip chip-blue">' + esc(tier.creditsLabel) + '</span>' +
        '<ul class="plan-features">' + tier.features.map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul>' +
        '<button type="button" class="btn ' + (active ? 'btn-secondary' : 'btn-primary') + ' btn-sm" data-sim-plan="' + tier.id + '">' +
        (active ? '현재 적용 중' : '플랜 체험 전환') + '</button></div>';
    }).join('');

    $('cfg-ai-mode').value = aiCfg.mode;
    $('cfg-ai-proxy-url').value = aiCfg.proxyUrl || (cloudCfg.supabaseUrl ? (cloudCfg.supabaseUrl + '/functions/v1/ai-proxy') : '');
    $('cfg-ai-proxy-token').value = aiCfg.proxyAuthToken;
    $('cfg-ai-local-key').value = aiCfg.localApiKey;
    $('cfg-ai-model').value = aiCfg.model;
    $('cfg-ai-proxy-group').classList.toggle('hidden', aiCfg.mode !== 'proxy');
    $('cfg-ai-local-group').classList.toggle('hidden', aiCfg.mode !== 'local_test');

    var effectiveSyncMode = syncCfg.supabaseUrl ? syncCfg.mode : (isCloud ? 'supabase' : syncCfg.mode);
    $('cfg-sync-mode').value = effectiveSyncMode;
    $('cfg-sync-url').value = syncCfg.supabaseUrl || cloudCfg.supabaseUrl || '';
    $('cfg-sync-anon-key').value = syncCfg.supabaseAnonKey || cloudCfg.supabaseAnonKey || '';
    $('cfg-sync-supabase-group').classList.toggle('hidden', effectiveSyncMode !== 'supabase');

    var stats = await Storage.getStats();
    $('settings-storage-stats').textContent =
      '저장 현황: 시험 ' + stats.examCount + '개 · 응시 ' + stats.attemptCount + '회 · 리스트 ' + stats.listCount + '개 · 노트 ' + stats.noteCount + '개 · 이미지 ' + stats.imageCount + '장 (' + formatBytes(stats.totalImageBytes) + ')';
    syncAdRewardUi();
  }

  function setPassRedeemStatus(msg, kind) {
    var el = $('pass-redeem-status');
    if (!el) return;
    if (!msg) { el.className = 'scan-status hidden'; el.textContent = ''; return; }
    el.textContent = msg;
    el.className = 'scan-status' + (kind ? (' ' + kind) : '');
  }

  function openReportAiModal(targetType) {
    if ($('report-ai-target') && targetType) $('report-ai-target').value = targetType;
    if ($('report-ai-detail')) $('report-ai-detail').value = '';
    if ($('report-ai-status')) $('report-ai-status').textContent = '';
    openModal('modal-report-ai');
  }

  function openDeleteAccountModal() {
    $('delete-acc-step-1').classList.remove('hidden');
    $('delete-acc-step-2').classList.add('hidden');
    $('btn-delete-acc-back').classList.add('hidden');
    $('btn-delete-acc-next').classList.remove('hidden');
    $('btn-delete-acc-execute').classList.add('hidden');
    $('btn-delete-acc-execute').disabled = true;
    $('input-delete-acc-confirm').value = '';
    $('delete-acc-status').textContent = '';
    openModal('modal-delete-account');
  }

  /* ==================== EVENT BINDING ==================== */
  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.bottom-nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
      });
    });

    $('btn-header-back').addEventListener('click', handleHeaderBack);
    if ($('header-credit-pill')) {
      $('header-credit-pill').addEventListener('click', function () {
        openLowCreditsModal();
      });
    }
    if ($('btn-low-credit-go-pass')) {
      $('btn-low-credit-go-pass').addEventListener('click', async function () {
        closeModal('modal-low-credits');
        await switchTab('settings');
        if ($('input-pass-code')) $('input-pass-code').focus();
      });
    }
    $('btn-toggle-theme').addEventListener('click', function () {
      var dark = document.body.classList.toggle('dark');
      try { localStorage.setItem('studyomr_theme', dark ? 'dark' : 'light'); } catch (_e) {}
    });

    // OMR Home
    $('temp-qcount').addEventListener('change', function (e) {
      $('temp-qcount-custom').classList.toggle('hidden', e.target.value !== 'custom');
    });
    $('btn-start-temp').addEventListener('click', async function () {
      var qCount = $('temp-qcount').value === 'custom' ? (Number($('temp-qcount-custom').value) || 40) : (Number($('temp-qcount').value) || 40);
      var cCount = Number($('temp-choice-count').value) || 4;
      var gMode = $('temp-grading-mode').value || 'full';
      if (gMode !== 'full') {
        openKeySetup({ mode: 'temp_start', tempConfig: { questionCount: qCount, choiceCount: cCount, gradingMode: gMode } });
        return;
      }
      var att = await Storage.saveAttempt({
        examId: null, isTemp: true, title: '임시시험 (' + formatDate(new Date().toISOString()) + ')',
        questionCount: qCount, choiceCount: cCount, sections: [{ name: '전체 문항', start: 1, end: qCount }],
        answers: {}, userMarks: {}, gradingMode: 'full', graded: false, elapsedSeconds: 0
      });
      await openAttemptInOmr(att.id);
    });
    $('btn-start-temp-with-key').addEventListener('click', function () {
      var qCount = $('temp-qcount').value === 'custom' ? (Number($('temp-qcount-custom').value) || 40) : (Number($('temp-qcount').value) || 40);
      openKeySetup({ mode: 'temp_start', tempConfig: { questionCount: qCount, choiceCount: Number($('temp-choice-count').value) || 4, gradingMode: $('temp-grading-mode').value || 'instant_reveal' } });
    });
    $('btn-new-exam').addEventListener('click', function () { openKeySetup({ mode: 'library' }); });
    $('exam-search-input').addEventListener('input', renderOmrHome);

    $('saved-exams-list').addEventListener('click', async function (e) {
      var btn = e.target.closest('[data-exam-action]');
      if (!btn) return;
      var act = btn.getAttribute('data-exam-action');
      var id = btn.getAttribute('data-id');
      var ex = state.exams.find(function (x) { return x.id === id; });
      if (act === 'launch' && ex) {
        state.pendingLaunchExam = ex;
        $('launch-exam-title').textContent = ex.title;
        $('launch-exam-meta').textContent = ex.questionCount + '문항 · ' + (ex.choiceCount || 4) + '지선다 · 정답 ' + Object.keys(ex.answers || {}).length + '개';
        openModal('modal-launch-exam');
      } else if (act === 'edit' && ex) {
        openKeySetup({ mode: 'library', exam: ex });
      } else if (act === 'delete') {
        await Storage.deleteExam(id);
        await refreshAllData();
        renderOmrHome();
        showToast('시험을 삭제했습니다.');
      }
    });

    $('recent-attempts-list').addEventListener('click', async function (e) {
      var btn = e.target.closest('[data-att-action]');
      if (!btn) return;
      var act = btn.getAttribute('data-att-action');
      var id = btn.getAttribute('data-id');
      if (act === 'resume') await openAttemptInOmr(id);
      else if (act === 'result') { var att = await Storage.getAttempt(id); if (att) openResultView(att); }
      else if (act === 'delete') { await Storage.deleteAttempt(id); await refreshAllData(); renderOmrHome(); showToast('응시 기록을 삭제했습니다.'); }
    });

    // Launch Modal
    $('btn-launch-start').addEventListener('click', async function () {
      var ex = state.pendingLaunchExam;
      if (!ex) return;
      var modeRadio = document.querySelector('input[name="launch-mode"]:checked');
      var gMode = modeRadio ? modeRadio.value : 'full';
      closeModal('modal-launch-exam');
      var round = state.attempts.filter(function (a) { return a.examId === ex.id; }).length + 1;
      var att = await Storage.saveAttempt({
        examId: ex.id, isTemp: false, title: ex.title + ' (' + round + '회독)',
        questionCount: ex.questionCount, choiceCount: ex.choiceCount || 4,
        sections: ex.sections, answers: Object.assign({}, ex.answers || {}),
        explanations: Object.assign({}, ex.explanations || {}),
        explanationImages: Object.assign({}, ex.explanationImages || {}),
        userMarks: {}, gradingMode: gMode, graded: false, elapsedSeconds: 0
      });
      await openAttemptInOmr(att.id);
    });
    $('btn-launch-edit-key').addEventListener('click', function () {
      closeModal('modal-launch-exam');
      if (state.pendingLaunchExam) openKeySetup({ mode: 'library', exam: state.pendingLaunchExam });
    });

    // Key Setup Events
    $('answer-photo-input').addEventListener('change', function (e) { handleAnswerFilesUpload(e.target.files); e.target.value = ''; });
    $('btn-open-ai-settings-from-key').addEventListener('click', function () { switchTab('settings'); });
    $('btn-run-ai-scan').addEventListener('click', async function () {
      if (!state.setupPhotos.length) return;
      setScanStatus('AI가 답지와 해설을 분석하고 있습니다...', '');
      try {
        var res = await AI.extractAnswerKeyFromImages(state.setupPhotos.map(function (p) { return p.dataUrl; }), AI.loadConfig(), function (prog) {
          setScanStatus('AI 분석 중 (' + prog.done + '/' + prog.total + '쪽 · 정답 ' + prog.extractedCount + '개)...', '');
        });
        applyParsedKey(res);
        updateHeaderCreditPill();
        setScanStatus('AI 인식 완료! 정답 ' + res.extractedCount + '개 · 해설 ' + res.explanationCount + '개', 'success');
      } catch (err) {
        setScanStatus(err.message || 'AI 인식 실패', 'error');
        if (isInsufficientCreditsError(err)) {
          openLowCreditsModal(err.message);
        }
      }
    });
    $('uploaded-photos-strip').addEventListener('click', async function (e) {
      var el = e.target.closest('[data-photo-act]');
      if (!el) return;
      var idx = Number(el.getAttribute('data-idx'));
      var act = el.getAttribute('data-photo-act');
      if (act === 'remove') { state.setupPhotos.splice(idx, 1); renderSetupPhotos(); }
      else if (act === 'rotate' && state.setupPhotos[idx]) { state.setupPhotos[idx] = await Engine.rotateImageDataUrl(state.setupPhotos[idx].dataUrl, 90); renderSetupPhotos(); }
      else if (act === 'zoom' && state.setupPhotos[idx]) openLightbox(state.setupPhotos[idx].dataUrl, '답지 페이지 ' + (idx + 1));
    });
    $('setup-qcount').addEventListener('change', renderVerifyGrid);
    $('setup-choice-count').addEventListener('change', renderVerifyGrid);
    $('btn-apply-quick-answers').addEventListener('click', function () {
      var parsed = Engine.parseQuickAnswersText($('setup-quick-answers').value, Number($('setup-choice-count').value) || 4);
      var cnt = Object.keys(parsed).length;
      if (!cnt) { showToast('인식할 수 있는 정답 숫자가 없습니다.'); return; }
      state.setupAnswers = Object.assign({}, state.setupAnswers, parsed);
      renderVerifyGrid();
      showToast(cnt + '개 정답을 반영했습니다.');
    });
    $('btn-apply-quick-explanations').addEventListener('click', function () {
      var parsed = Engine.parseExplanationsFromText($('setup-quick-explanations').value);
      var cnt = Object.keys(parsed).length;
      if (!cnt) { showToast('인식할 해설 형식이 없습니다.'); return; }
      state.setupExplanations = Object.assign({}, state.setupExplanations, parsed);
      renderVerifyGrid();
      showToast(cnt + '문항 해설을 반영했습니다.');
    });
    $('btn-clear-key-answers').addEventListener('click', function () { state.setupAnswers = {}; renderVerifyGrid(); });
    $('verify-grid').addEventListener('click', function (e) {
      var expBtn = e.target.closest('[data-edit-exp-q]');
      if (expBtn) {
        var q = Number(expBtn.getAttribute('data-edit-exp-q'));
        state.editingExpQ = q;
        $('edit-exp-title').textContent = q + '번 문항 해설 편집';
        $('edit-exp-answer-badge').textContent = state.setupAnswers[String(q)] ? ('정답: ' + state.setupAnswers[String(q)] + '번') : '정답 미입력';
        $('edit-exp-textarea').value = state.setupExplanations[String(q)] || '';
        state.editingExpImgTemp = state.setupExplanationImages[String(q)] || null;
        $('edit-exp-img-wrap').classList.toggle('hidden', !state.editingExpImgTemp);
        if (state.editingExpImgTemp) $('edit-exp-img-preview').src = state.editingExpImgTemp;
        openModal('modal-edit-explanation');
        return;
      }
      var chip = e.target.closest('[data-vq]');
      if (!chip) return;
      var qk = chip.getAttribute('data-vq');
      var vc = Number(chip.getAttribute('data-vc'));
      if (state.setupAnswers[qk] === vc) delete state.setupAnswers[qk];
      else state.setupAnswers[qk] = vc;
      renderVerifyGrid();
    });
    $('input-edit-exp-img').addEventListener('change', async function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      var comp = await Storage.compressImageFile(f, 1200, 0.85);
      state.editingExpImgTemp = comp.dataUrl;
      $('edit-exp-img-preview').src = comp.dataUrl;
      $('edit-exp-img-wrap').classList.remove('hidden');
    });
    $('btn-edit-exp-remove-img').addEventListener('click', function () {
      state.editingExpImgTemp = null;
      $('edit-exp-img-wrap').classList.add('hidden');
    });
    $('btn-edit-exp-save').addEventListener('click', function () {
      var k = String(state.editingExpQ);
      var txt = ($('edit-exp-textarea').value || '').trim();
      if (txt) state.setupExplanations[k] = txt; else delete state.setupExplanations[k];
      if (state.editingExpImgTemp) state.setupExplanationImages[k] = state.editingExpImgTemp; else delete state.setupExplanationImages[k];
      closeModal('modal-edit-explanation');
      renderVerifyGrid();
      showToast(k + '번 해설을 저장했습니다.');
    });

    $('btn-cancel-key-setup').addEventListener('click', handleHeaderBack);
    $('btn-save-exam').addEventListener('click', async function () {
      var title = ($('setup-title').value || '').trim();
      if (!title) { showToast('시험 제목을 입력해 주세요.'); return; }
      var qCount = Math.max(1, Math.min(300, Number($('setup-qcount').value) || 40));
      var cCount = Number($('setup-choice-count').value) || 4;
      await Storage.saveExam({
        id: state.editingExamId || undefined,
        title: title, questionCount: qCount, choiceCount: cCount,
        sections: parseSectionsInput($('setup-sections').value, qCount),
        answers: state.setupAnswers, explanations: state.setupExplanations, explanationImages: state.setupExplanationImages
      });
      await refreshAllData();
      renderOmrHome();
      setOmrSub('home');
      showToast('시험 보관함에 저장했습니다.');
    });
    $('btn-start-temp-with-loaded-key').addEventListener('click', async function () {
      var qCount = Math.max(1, Math.min(300, Number($('setup-qcount').value) || 40));
      var cCount = Number($('setup-choice-count').value) || 4;
      var gMode = (state.pendingTempConfig && state.pendingTempConfig.gradingMode) || 'instant_reveal';
      var att = await Storage.saveAttempt({
        examId: null, isTemp: true, title: ($('setup-title').value || '').trim() || '임시시험',
        questionCount: qCount, choiceCount: cCount,
        sections: parseSectionsInput($('setup-sections').value, qCount),
        answers: state.setupAnswers, explanations: state.setupExplanations, explanationImages: state.setupExplanationImages,
        userMarks: {}, gradingMode: gMode, graded: false, elapsedSeconds: 0
      });
      await openAttemptInOmr(att.id);
    });
    $('btn-save-key-and-grade').addEventListener('click', async function () {
      if (!state.currentAttempt) return;
      var att = state.currentAttempt;
      att.answers = Object.assign({}, state.setupAnswers);
      att.explanations = Object.assign({}, state.setupExplanations);
      att.explanationImages = Object.assign({}, state.setupExplanationImages);
      att.graded = true;
      var sum = Engine.gradeAttempt(att);
      att.scorePercent = sum.scorePercent; att.correctCount = sum.correctCount; att.gradedCount = sum.gradedCount;
      state.currentAttempt = await Storage.saveAttempt(att);
      openResultView(state.currentAttempt);
    });

    // OMR Sheet Events
    $('omr-style-select').addEventListener('change', function (e) {
      state.omrStyle = Engine.normalizeOmrStyle(e.target.value);
      try { localStorage.setItem('studyomr_sheet_style', state.omrStyle); } catch (_e) {}
      renderOmrControls();
      renderOmrSheet();
    });
    $('btn-open-omr-gallery').addEventListener('click', function () {
      var cur = Engine.normalizeOmrStyle(state.omrStyle);
      $('omr-gallery-grid').innerHTML = Object.keys(Engine.OMR_TEMPLATES).map(function (k) {
        var t = Engine.OMR_TEMPLATES[k];
        return '<button type="button" class="omr-tpl-card' + (cur === t.id ? ' selected' : '') + '" data-pick-tpl="' + t.id + '">' +
          '<div class="omr-tpl-swatch" style="background:' + t.swatchBg + ';border-color:' + t.swatchBorder + ';">' +
          '<div style="height:8px;border-radius:3px;background:' + t.swatchAccent + ';"></div>' +
          '<div class="omr-swatch-bars"><span class="omr-swatch-pill" style="border-color:' + t.swatchBorder + ';"></span><span class="omr-swatch-pill filled"></span><span class="omr-swatch-pill" style="border-color:' + t.swatchBorder + ';"></span></div></div>' +
          '<span class="omr-tpl-name">' + esc(t.name) + '</span><span class="omr-tpl-desc">' + esc(t.desc) + '</span></button>';
      }).join('');
      openModal('modal-omr-gallery');
    });
    $('omr-gallery-grid').addEventListener('click', function (e) {
      var c = e.target.closest('[data-pick-tpl]');
      if (!c) return;
      state.omrStyle = Engine.normalizeOmrStyle(c.getAttribute('data-pick-tpl'));
      try { localStorage.setItem('studyomr_sheet_style', state.omrStyle); } catch (_e) {}
      closeModal('modal-omr-gallery');
      renderOmrControls();
      renderOmrSheet();
    });
    $('omr-mode-select').addEventListener('change', async function (e) {
      if (!state.currentAttempt) return;
      if (e.target.value !== 'full' && !Object.keys(state.currentAttempt.answers || {}).length) {
        showToast('바로채점은 정답지가 필요합니다.');
        e.target.value = 'full';
        return;
      }
      state.currentAttempt.gradingMode = e.target.value;
      await Storage.saveAttempt(state.currentAttempt);
      renderOmrControls();
      renderOmrSheet();
    });
    $('omr-auto-exp-toggle').addEventListener('change', async function (e) {
      if (!state.currentAttempt) return;
      state.currentAttempt.autoShowExplanation = Boolean(e.target.checked);
      await Storage.saveAttempt(state.currentAttempt);
    });
    $('omr-cols-select').addEventListener('change', function (e) { state.omrColsMode = e.target.value; renderOmrSheet(); });
    $('btn-zoom-in').addEventListener('click', function () { applyOmrZoom(state.zoomScale + 0.15); });
    $('btn-zoom-out').addEventListener('click', function () { applyOmrZoom(state.zoomScale - 0.15); });
    $('btn-zoom-reset').addEventListener('click', function () { applyOmrZoom(1); });
    $('btn-timer-toggle').addEventListener('click', function () {
      state.timerPaused = !state.timerPaused;
      $('btn-timer-toggle').textContent = state.timerPaused ? '▶' : '⏸';
      if (state.timerPaused) stopTimer(); else startTimer();
    });
    $('omr-section-tabs').addEventListener('click', function (e) {
      var t = e.target.closest('[data-sec]');
      if (!t) return;
      state.activeSectionFilter = t.getAttribute('data-sec');
      renderOmrControls();
      renderOmrSheet();
    });
    $('omr-grid').addEventListener('click', async function (e) {
      var att = state.currentAttempt;
      if (!att) return;
      var idB = e.target.closest('[data-id-col]');
      if (idB) {
        att.headerMeta = att.headerMeta || { examDigits: ['', '', '', '', '', '', '', ''] };
        var col = Number(idB.getAttribute('data-id-col'));
        var dig = idB.getAttribute('data-id-digit');
        att.headerMeta.examDigits[col] = att.headerMeta.examDigits[col] === dig ? '' : dig;
        renderOmrSheet();
        await Storage.saveAttempt(att);
        return;
      }
      var b = e.target.closest('[data-q][data-c]');
      if (b) {
        var q = Number(b.getAttribute('data-q'));
        var c = Number(b.getAttribute('data-c'));
        var k = String(q);
        att.userMarks = att.userMarks || {};
        att.revealed = att.revealed || {};
        if (att.userMarks[k] === c) { delete att.userMarks[k]; delete att.revealed[k]; }
        else { att.userMarks[k] = c; if (att.gradingMode === 'instant_hide') delete att.revealed[k]; }
        renderOmrSheet();
        updateOmrProgress();
        await Storage.saveAttempt(att);
        if (att.autoShowExplanation && att.userMarks[k] && att.gradingMode === 'instant_reveal' && ((att.explanations || {})[k] || (att.explanationImages || {})[k])) {
          openViewExplanationModal(q);
        }
        return;
      }
      var rev = e.target.closest('[data-reveal-q]');
      if (rev) {
        var rq = Number(rev.getAttribute('data-reveal-q'));
        att.revealed = att.revealed || {};
        att.revealed[String(rq)] = true;
        renderOmrSheet();
        await Storage.saveAttempt(att);
        return;
      }
      var vExp = e.target.closest('[data-view-exp-q]');
      if (vExp) { openViewExplanationModal(Number(vExp.getAttribute('data-view-exp-q'))); return; }
      var flag = e.target.closest('[data-flag-q]');
      if (flag) {
        var fq = String(flag.getAttribute('data-flag-q'));
        att.uncertain = att.uncertain || {};
        if (att.uncertain[fq]) delete att.uncertain[fq]; else att.uncertain[fq] = true;
        renderOmrSheet();
        await Storage.saveAttempt(att);
      }
    });

    $('btn-omr-upload-key').addEventListener('click', function () { openKeySetup({ mode: 'temp_grade' }); });
    $('btn-omr-grade-now').addEventListener('click', async function () {
      var att = state.currentAttempt;
      if (!att) return;
      if (!Object.keys(att.answers || {}).length) { openKeySetup({ mode: 'temp_grade' }); return; }
      stopTimer();
      att.graded = true;
      var sum = Engine.gradeAttempt(att);
      att.scorePercent = sum.scorePercent; att.correctCount = sum.correctCount; att.gradedCount = sum.gradedCount;
      state.currentAttempt = await Storage.saveAttempt(att);
      openResultView(state.currentAttempt);
    });
    $('btn-omr-view-result').addEventListener('click', function () { if (state.currentAttempt) openResultView(state.currentAttempt); });
    $('btn-omr-reset-marks').addEventListener('click', async function () {
      if (!state.currentAttempt) return;
      state.currentAttempt.userMarks = {}; state.currentAttempt.revealed = {}; state.currentAttempt.graded = false;
      await Storage.saveAttempt(state.currentAttempt);
      renderOmrControls(); renderOmrSheet(); showToast('마킹을 초기화했습니다.');
    });

    // Result View Events (Including Killer Feature!)
    $('btn-send-wrong-to-notes').addEventListener('click', handleOneClickTransferWrongAnswers);
    $('btn-open-transferred-list').addEventListener('click', async function () {
      var targetId = state.lastTransferredListId;
      await switchTab('notes');
      if (targetId) await openStudyList(targetId, true);
    });
    $('btn-retry-wrong').addEventListener('click', async function () {
      var att = state.currentAttempt;
      if (!att) return;
      var sum = Engine.gradeAttempt(att);
      if (!sum.wrongNumbers.length) return;
      var next = await Storage.saveAttempt({
        examId: att.examId, isTemp: att.isTemp, title: att.title + ' · 오답 재풀이 (' + sum.wrongNumbers.length + '문항)',
        questionCount: att.questionCount, choiceCount: att.choiceCount, sections: att.sections,
        answers: Object.assign({}, att.answers || {}), explanations: Object.assign({}, att.explanations || {}),
        explanationImages: Object.assign({}, att.explanationImages || {}),
        userMarks: {}, activeQuestions: sum.wrongNumbers, gradingMode: 'instant_hide', graded: false, elapsedSeconds: 0
      });
      await openAttemptInOmr(next.id);
    });
    $('btn-retry-all').addEventListener('click', async function () {
      var att = state.currentAttempt;
      if (!att) return;
      var next = await Storage.saveAttempt({
        examId: att.examId, isTemp: att.isTemp, title: att.title + ' (재응시)',
        questionCount: att.questionCount, choiceCount: att.choiceCount, sections: att.sections,
        answers: Object.assign({}, att.answers || {}), explanations: Object.assign({}, att.explanations || {}),
        explanationImages: Object.assign({}, att.explanationImages || {}),
        userMarks: {}, gradingMode: att.gradingMode || 'full', graded: false, elapsedSeconds: 0
      });
      await openAttemptInOmr(next.id);
    });
    $('btn-save-temp-to-library').addEventListener('click', async function () {
      var att = state.currentAttempt;
      if (!att) return;
      var ex = await Storage.saveExam({
        title: att.title, questionCount: att.questionCount, choiceCount: att.choiceCount,
        sections: att.sections, answers: att.answers, explanations: att.explanations, explanationImages: att.explanationImages
      });
      att.examId = ex.id; att.isTemp = false;
      state.currentAttempt = await Storage.saveAttempt(att);
      $('btn-save-temp-to-library').classList.add('hidden');
      showToast('시험 보관함에 저장했습니다.');
    });
    $('btn-review-omr').addEventListener('click', function () { if (state.currentAttempt) openAttemptInOmr(state.currentAttempt.id); });
    $('result-review-filter').addEventListener('change', function () { if (state.currentAttempt) renderResultComparison(state.currentAttempt); });
    $('omr-sub-result').addEventListener('click', function (e) {
      var j = e.target.closest('[data-jump-q]');
      if (j && state.currentAttempt) {
        var q = Number(j.getAttribute('data-jump-q'));
        state.activeSectionFilter = 'all';
        renderOmrControls(); renderOmrSheet(); setOmrSub('sheet');
        setTimeout(function () { var r = $('omr-row-' + q); if (r) { r.scrollIntoView({ behavior: 'smooth', block: 'center' }); r.classList.add('row-highlight'); } }, 60);
      }
    });

    // Notes Home & List
    $('notes-search-input').addEventListener('input', function (e) { state.notesSearch = e.target.value || ''; renderNotesHome(); });
    $('btn-notes-search-clear').addEventListener('click', function () { state.notesSearch = ''; $('notes-search-input').value = ''; renderNotesHome(); });
    $('notes-home-filter-chips').addEventListener('click', function (e) {
      var c = e.target.closest('.filter-chip');
      if (!c) return;
      state.notesHomeFilter = c.getAttribute('data-filter');
      $('notes-home-filter-chips').querySelectorAll('.filter-chip').forEach(function (x) { x.classList.toggle('active', x === c); });
      renderNotesHome();
    });
    $('notes-list-filter-chips').addEventListener('click', function (e) {
      var c = e.target.closest('.filter-chip');
      if (!c) return;
      state.notesListFilter = c.getAttribute('data-filter');
      $('notes-list-filter-chips').querySelectorAll('.filter-chip').forEach(function (x) { x.classList.toggle('active', x === c); });
      renderNotesListDetail();
    });
    $('btn-new-study-list').addEventListener('click', function () { openStudyListModal(null); });
    $('btn-edit-current-list').addEventListener('click', function () { openStudyListModal(getListById(state.currentListId)); });
    $('btn-delete-current-list').addEventListener('click', async function () {
      var l = getListById(state.currentListId);
      if (!l || !window.confirm('"' + l.title + '" 리스트를 삭제할까요?')) return;
      await Storage.deleteList(l.id);
      await refreshAllData();
      renderNotesHome(); setNotesSub('home'); showToast('리스트를 삭제했습니다.');
    });
    $('study-lists-container').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-open-list]');
      if (btn) openStudyList(btn.getAttribute('data-open-list'), false);
    });
    $('panel-notes').addEventListener('click', function (e) {
      var nb = e.target.closest('[data-open-note]');
      if (nb) openNoteReader(nb.getAttribute('data-open-note'));
    });

    $('btn-new-note').addEventListener('click', function () { openNoteEditor(null, state.currentListId); });
    $('btn-toggle-list-blind').addEventListener('click', function () { state.listBlindMode = !state.listBlindMode; renderNotesListDetail(); });
    $('btn-open-batch-crop').addEventListener('click', function () { openBatchCropView(state.currentListId); });
    $('btn-editor-to-batch').addEventListener('click', function () { openBatchCropView(state.editor.listId); });
    $('btn-editor-back-list').addEventListener('click', function () { openStudyList(state.editor.listId, true); });
    $('btn-editor-cancel').addEventListener('click', function () { openStudyList(state.editor.listId, true); });
    $('btn-editor-save').addEventListener('click', saveEditorNote);
    $('note-status-group').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (!b) return;
      state.editor.status = b.getAttribute('data-status');
      syncEditorControls();
    });
    $('btn-note-star').addEventListener('click', function () { state.editor.starred = !state.editor.starred; syncEditorControls(); });
    $('note-title-input').addEventListener('input', updateEditorPreview);
    $('note-raw-textarea').addEventListener('input', updateEditorPreview);
    $('chk-live-preview').addEventListener('change', updateEditorPreview);
    $('btn-pick-problem-img').addEventListener('click', function () { $('file-problem-img').click(); });
    $('btn-pick-expl-img').addEventListener('click', function () { $('file-expl-img').click(); });
    $('file-problem-img').addEventListener('change', async function (e) {
      for (var i = 0; i < e.target.files.length; i++) {
        var c = await Storage.compressImageFile(e.target.files[i], 1600, 0.84);
        state.editor.images.push({ id: 'tmp_' + Date.now() + '_' + i, isTemp: true, role: 'problem', dataUrl: c.dataUrl, width: c.width, height: c.height });
      }
      e.target.value = ''; renderEditorImages();
    });
    $('file-expl-img').addEventListener('change', async function (e) {
      for (var i = 0; i < e.target.files.length; i++) {
        var c = await Storage.compressImageFile(e.target.files[i], 1600, 0.84);
        state.editor.images.push({ id: 'tmp_' + Date.now() + '_' + i, isTemp: true, role: 'explanation', dataUrl: c.dataUrl, width: c.width, height: c.height });
      }
      e.target.value = ''; renderEditorImages();
    });
    $('editor-images-list').addEventListener('click', function (e) {
      var el = e.target.closest('[data-ed-img-act]');
      if (!el) return;
      var idx = Number(el.getAttribute('data-idx'));
      var im = state.editor.images[idx];
      if (!im) return;
      if (el.getAttribute('data-ed-img-act') === 'zoom') openLightbox(im.dataUrl, '첨부 이미지');
      else {
        if (!im.isTemp && im.id) state.editor.deletedImageIds.push(im.id);
        state.editor.images.splice(idx, 1);
        renderEditorImages();
      }
    });
    $('btn-paste-clipboard').addEventListener('click', async function () {
      try {
        var txt = await navigator.clipboard.readText();
        if (txt && txt.trim()) { $('note-raw-textarea').value = txt.trim(); updateEditorPreview(); showToast('클립보드 내용을 붙여넣었습니다.'); }
      } catch (_e) { showToast('입력창을 길게 눌러 붙여넣어 주세요.'); }
    });
    $('btn-auto-format-now').addEventListener('click', function () {
      var raw = $('note-raw-textarea').value || '';
      if (!raw.trim()) return;
      var cleaned = Formatter.normalizeMathAndSymbols(Formatter.normalizeAiCopyText(raw)).trim();
      $('note-raw-textarea').value = cleaned;
      if (!$('note-title-input').value.trim()) $('note-title-input').value = Formatter.extractAutoTitle(cleaned, '');
      updateEditorPreview();
      showToast('✨ AI 스마트 포매터로 정리했습니다.');
    });
    $('btn-ai-polish-note').addEventListener('click', async function () {
      var raw = ($('note-raw-textarea').value || '').trim();
      if (!raw) return;
      try {
        var polished = await AI.polishExplanationWithAI(raw, $('note-title-input').value.trim(), AI.loadConfig());
        $('note-raw-textarea').value = polished.trim();
        updateEditorPreview();
        updateHeaderCreditPill();
        showToast('🪄 AI 다듬기 완료!');
      } catch (err) {
        showToast(err.message || 'AI 다듬기 실패');
        if (isInsufficientCreditsError(err)) {
          openLowCreditsModal(err.message);
        }
      }
    });

    // Reader Events
    $('btn-reader-back-list').addEventListener('click', function () { openStudyList(state.currentListId, true); });
    $('btn-reader-edit').addEventListener('click', function () { openNoteEditor(state.currentNoteId, state.currentListId); });
    $('btn-reader-delete').addEventListener('click', async function () {
      if (!state.currentNoteId || !window.confirm('이 노트를 삭제할까요?')) return;
      await Storage.deleteNote(state.currentNoteId);
      showToast('노트를 삭제했습니다.');
      await openStudyList(state.currentListId, true);
    });
    $('btn-reader-status').addEventListener('click', async function () {
      var note = state.notes.find(function (n) { return n.id === state.currentNoteId; });
      if (!note) return;
      note.status = (STATUS_META[note.status] || STATUS_META.confused).next;
      await Storage.saveNote(note);
      await openNoteReader(note.id);
    });
    $('btn-reader-star').addEventListener('click', async function () {
      var note = state.notes.find(function (n) { return n.id === state.currentNoteId; });
      if (!note) return;
      note.starred = !note.starred;
      await Storage.saveNote(note);
      await openNoteReader(note.id);
    });
    $('btn-reader-blind-toggle').addEventListener('click', function () { state.readerBlindMode = !state.readerBlindMode; syncReaderBlindUi(); });
    $('reader-blind-cover').addEventListener('click', function () { state.readerBlindMode = false; syncReaderBlindUi(); });
    $('btn-reader-prev').addEventListener('click', function (e) { if (e.currentTarget.dataset.targetId) openNoteReader(e.currentTarget.dataset.targetId); });
    $('btn-reader-next').addEventListener('click', function (e) { if (e.currentTarget.dataset.targetId) openNoteReader(e.currentTarget.dataset.targetId); });

    // Batch Multi-Crop Events
    $('btn-batch-back-list').addEventListener('click', function () { openStudyList(state.batch.listId, true); });
    $('btn-batch-cancel').addEventListener('click', function () { openStudyList(state.batch.listId, true); });
    $('btn-batch-pick-images').addEventListener('click', function () { $('file-batch-images').click(); });
    $('file-batch-images').addEventListener('change', async function (e) {
      for (var i = 0; i < e.target.files.length; i++) {
        var c = await Storage.compressImageFile(e.target.files[i], 1800, 0.86);
        state.batch.pages.push({ dataUrl: c.dataUrl, width: c.width, height: c.height });
      }
      e.target.value = ''; renderBatchPages();
    });
    $('batch-pages-list').addEventListener('click', function (e) {
      var rm = e.target.closest('[data-batch-rm-page]');
      if (rm) { state.batch.pages.splice(Number(rm.getAttribute('data-batch-rm-page')), 1); renderBatchPages(); }
    });
    $('btn-batch-clear-text').addEventListener('click', function () { $('batch-raw-textarea').value = ''; });
    $('btn-batch-analyze-ai').addEventListener('click', function () { runBatchCrop('ai'); });
    $('btn-batch-split-offline').addEventListener('click', function () { runBatchCrop('offline'); });
    $('btn-batch-add-manual').addEventListener('click', async function () {
      var hasPage = state.batch.pages.length > 0;
      var box = [100, 40, 450, 960];
      var crop = hasPage ? await AI.cropImageByNormalizedBox(state.batch.pages[0].dataUrl, box, 0) : null;
      state.batch.results.push({ id: 'm_' + Date.now(), checked: true, pageIndex: hasPage ? 0 : -1, number: '', title: '새 문제', bbox: hasPage ? box : null, croppedDataUrl: crop ? crop.dataUrl : '', explanation: '' });
      renderBatchResults();
    });
    $('batch-results-list').addEventListener('input', function (e) {
      var card = e.target.closest('[data-batch-idx]');
      if (!card) return;
      var item = state.batch.results[Number(card.getAttribute('data-batch-idx'))];
      var f = e.target.getAttribute('data-batch-field');
      if (item && f && f !== 'checked') item[f] = e.target.value;
    });
    $('batch-results-list').addEventListener('click', function (e) {
      var card = e.target.closest('[data-batch-idx]');
      if (!card) return;
      var idx = Number(card.getAttribute('data-batch-idx'));
      var item = state.batch.results[idx];
      if (!item) return;
      if (e.target.getAttribute('data-batch-field') === 'checked') { item.checked = e.target.checked; renderBatchResults(); return; }
      var act = e.target.closest('[data-batch-act]');
      if (!act) return;
      if (act.getAttribute('data-batch-act') === 'del') { state.batch.results.splice(idx, 1); renderBatchResults(); }
      else if (act.getAttribute('data-batch-act') === 'crop' && item.pageIndex >= 0) {
        state.cropAdjust = { resultIndex: idx, bbox: (item.bbox || [100, 40, 450, 960]).slice() };
        $('crop-stage-img').src = state.batch.pages[item.pageIndex].dataUrl;
        $('crop-ymin').value = state.cropAdjust.bbox[0]; $('crop-xmin').value = state.cropAdjust.bbox[1];
        $('crop-ymax').value = state.cropAdjust.bbox[2]; $('crop-xmax').value = state.cropAdjust.bbox[3];
        syncCropOverlay(); openModal('modal-crop');
      }
    });
    ['crop-ymin', 'crop-ymax', 'crop-xmin', 'crop-xmax'].forEach(function (id) { $(id).addEventListener('input', syncCropOverlay); });
    $('btn-crop-apply').addEventListener('click', async function () {
      var item = state.batch.results[state.cropAdjust.resultIndex];
      if (item && state.batch.pages[item.pageIndex]) {
        var crop = await AI.cropImageByNormalizedBox(state.batch.pages[item.pageIndex].dataUrl, state.cropAdjust.bbox, 0);
        item.bbox = crop.bbox; item.croppedDataUrl = crop.dataUrl;
        renderBatchResults();
      }
      closeModal('modal-crop');
    });
    $('btn-batch-save-all').addEventListener('click', async function () {
      var sel = state.batch.results.filter(function (r) { return r.checked; });
      if (!sel.length) return;
      for (var i = 0; i < sel.length; i++) {
        var it = sel[i];
        var note = await Storage.saveNote({
          listId: state.batch.listId,
          title: (it.title || '').trim() || (it.number ? it.number + '번 문제' : '캡처 문제'),
          rawText: (it.explanation || '').trim(),
          tags: Formatter.extractAutoTags(it.explanation || ''),
          status: 'confused', starred: false, imageIds: []
        });
        if (it.croppedDataUrl) {
          var img = await Storage.saveImage({ noteId: note.id, role: 'problem', dataUrl: it.croppedDataUrl });
          await Storage.saveNote({ id: note.id, imageIds: [img.id] });
        }
      }
      showToast(sel.length + '개 문제를 풀이노트에 일괄 저장했습니다!');
      await openStudyList(state.batch.listId, true);
    });

    // Study List Modal
    $('study-list-icon-picker').addEventListener('click', function (e) {
      var b = e.target.closest('.picker-item');
      if (!b) return;
      state.modalListIcon = b.getAttribute('data-icon');
      $('study-list-icon-picker').querySelectorAll('.picker-item').forEach(function (x) { x.classList.toggle('active', x === b); });
    });
    $('study-list-color-picker').addEventListener('click', function (e) {
      var b = e.target.closest('.color-dot');
      if (!b) return;
      state.modalListColor = b.getAttribute('data-color');
      $('study-list-color-picker').querySelectorAll('.color-dot').forEach(function (x) { x.classList.toggle('active', x === b); });
    });
    $('btn-save-study-list').addEventListener('click', async function () {
      var name = ($('input-study-list-name').value || '').trim();
      if (!name) { showToast('리스트 이름을 입력해 주세요.'); return; }
      var saved = await Storage.saveList({
        id: state.editingListId || undefined,
        title: name, description: ($('input-study-list-desc').value || '').trim(),
        icon: state.modalListIcon, color: state.modalListColor, order: state.lists.length
      });
      closeModal('modal-study-list');
      await refreshAllData();
      if (state.notesSub === 'list' && state.currentListId === saved.id) renderNotesListDetail();
      else renderNotesHome();
      showToast('리스트가 저장되었습니다.');
    });

    // Settings Tab Events: Pass Code Redemption
    if ($('pass-demo-badge')) {
      $('pass-demo-badge').addEventListener('click', function () {
        $('input-pass-code').value = 'SOMR-DEMO-30DAY';
        $('input-pass-code').focus();
      });
    }
    if ($('btn-redeem-pass-code')) {
      $('btn-redeem-pass-code').addEventListener('click', async function () {
        var code = ($('input-pass-code').value || '').trim();
        if (!code) {
          setPassRedeemStatus('이용권 코드를 입력해 주세요.', 'error');
          return;
        }
        setPassRedeemStatus('이용권 코드를 확인하는 중...', '');
        try {
          var res = await Cloud.redeemPassCode(code);
          if (!res.ok) {
            setPassRedeemStatus(res.message || '이용권 코드 적용에 실패했습니다.', 'error');
            showToast(res.message || '이용권 적용 실패');
            return;
          }
          $('input-pass-code').value = '';
          setPassRedeemStatus(res.message + ' (현재 잔여 ' + res.creditsRemaining + ' 크레딧)', 'success');
          updateHeaderCreditPill();
          await renderSettingsTab();
          showToast('🎟️ ' + res.message);
        } catch (err) {
          setPassRedeemStatus(err.message || '이용권 처리 중 오류가 발생했습니다.', 'error');
        }
      });
    }

    // Settings Tab Events: Cloud Account Auth & Sync
    if ($('btn-cloud-signin')) {
      $('btn-cloud-signin').addEventListener('click', async function () {
        $('cloud-auth-status').textContent = '로그인 중...';
        var res = await Cloud.signInWithPassword($('cloud-auth-email').value, $('cloud-auth-password').value);
        $('cloud-auth-status').textContent = res.message || '';
        if (res.ok) {
          $('cloud-auth-password').value = '';
          if (AdMob && typeof AdMob.refreshStatusFromServer === 'function') {
            await AdMob.refreshStatusFromServer();
          }
          updateHeaderCreditPill();
          await renderSettingsTab();
          showToast('☁️ ' + res.message);
        }
      });
    }
    if ($('btn-cloud-signup')) {
      $('btn-cloud-signup').addEventListener('click', async function () {
        $('cloud-auth-status').textContent = '회원가입 처리 중...';
        var res = await Cloud.signUp($('cloud-auth-email').value, $('cloud-auth-password').value, '');
        $('cloud-auth-status').textContent = res.message || '';
        if (res.ok) {
          updateHeaderCreditPill();
          await renderSettingsTab();
          showToast('☁️ ' + res.message);
        }
      });
    }
    if ($('btn-cloud-magic-link')) {
      $('btn-cloud-magic-link').addEventListener('click', async function () {
        $('cloud-auth-status').textContent = '매직 링크 전송 중...';
        var res = await Cloud.sendMagicLink($('cloud-auth-email').value);
        $('cloud-auth-status').textContent = res.message || '';
        if (res.ok) showToast('✉️ ' + res.message);
      });
    }
    if ($('btn-cloud-sync-demo')) {
      $('btn-cloud-sync-demo').addEventListener('click', async function () {
        var res = await Cloud.syncNow(Storage);
        $('cloud-auth-status').textContent = res.message || '';
        showToast(res.message || '동기화 확인 완료');
      });
    }
    if ($('btn-cloud-sync-now')) {
      $('btn-cloud-sync-now').addEventListener('click', async function () {
        $('cloud-sync-live-status').textContent = '동기화 중...';
        var res = await Cloud.syncNow(Storage);
        $('cloud-sync-live-status').textContent = res.message || '';
        if (res.ok) {
          await refreshAllData();
          await renderSettingsTab();
          showToast('☁️ ' + res.message);
        }
      });
    }
    if ($('btn-cloud-signout')) {
      $('btn-cloud-signout').addEventListener('click', async function () {
        var res = await Cloud.signOut();
        updateHeaderCreditPill();
        await renderSettingsTab();
        showToast(res.message || '로그아웃되었습니다.');
      });
    }

    // 2-Step Account & Data Deletion Modal Events
    if ($('btn-open-delete-account-modal')) {
      $('btn-open-delete-account-modal').addEventListener('click', openDeleteAccountModal);
    }
    if ($('btn-delete-acc-next')) {
      $('btn-delete-acc-next').addEventListener('click', function () {
        $('delete-acc-step-1').classList.add('hidden');
        $('delete-acc-step-2').classList.remove('hidden');
        $('btn-delete-acc-next').classList.add('hidden');
        $('btn-delete-acc-back').classList.remove('hidden');
        $('btn-delete-acc-execute').classList.remove('hidden');
        $('input-delete-acc-confirm').focus();
      });
    }
    if ($('btn-delete-acc-back')) {
      $('btn-delete-acc-back').addEventListener('click', openDeleteAccountModal);
    }
    if ($('input-delete-acc-confirm')) {
      $('input-delete-acc-confirm').addEventListener('input', function (e) {
        var v = String(e.target.value || '').trim().toUpperCase();
        $('btn-delete-acc-execute').disabled = !(v === 'DELETE' || v === '삭제');
      });
    }
    if ($('btn-delete-acc-execute')) {
      $('btn-delete-acc-execute').addEventListener('click', async function () {
        var confirmVal = $('input-delete-acc-confirm').value;
        $('delete-acc-status').textContent = '영구 삭제를 진행하고 있습니다...';
        var res = await Cloud.deleteAccount(confirmVal);
        if (!res.ok) {
          $('delete-acc-status').textContent = res.message || '계정 삭제에 실패했습니다.';
          return;
        }
        await Storage.clearAllData();
        if (AdMob && typeof AdMob.resetLocalState === 'function') AdMob.resetLocalState();
        await Storage.init();
        await refreshAllData();
        closeModal('modal-delete-account');
        updateHeaderCreditPill();
        await renderSettingsTab();
        showToast('🗑️ ' + res.message);
      });
    }

    // AI Content Report Modal Events
    if ($('btn-report-ai-submit')) {
      $('btn-report-ai-submit').addEventListener('click', async function () {
        $('report-ai-status').textContent = '신고를 접수하는 중...';
        var res = await Cloud.reportAiContent({
          targetType: $('report-ai-target').value,
          reason: $('report-ai-reason').value,
          detail: $('report-ai-detail').value
        });
        if (!res.ok) {
          $('report-ai-status').textContent = res.message || '신고 접수 실패';
          return;
        }
        closeModal('modal-report-ai');
        showToast('🚩 ' + res.message);
      });
    }

    // Settings Tab Events: Plan Simulation & Adapters
    $('plan-tiers-grid').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-sim-plan]');
      if (!btn) return;
      var tierId = btn.getAttribute('data-sim-plan');
      var credits = tierId === 'pro' ? 150 : (tierId === 'pass_30d' ? 200 : 20);
      if (Cloud) {
        Cloud.savePlanMeta({ planTier: tierId, creditsRemaining: credits });
      } else {
        AI.saveConfig({ planTier: tierId, creditsRemaining: credits });
      }
      updateHeaderCreditPill();
      renderSettingsTab();
      showToast('로컬 체험 플랜이 ' + tierId.toUpperCase() + ' (' + credits + ' 크레딧)로 전환되었습니다.');
    });
    $('cfg-ai-mode').addEventListener('change', function (e) {
      $('cfg-ai-proxy-group').classList.toggle('hidden', e.target.value !== 'proxy');
      $('cfg-ai-local-group').classList.toggle('hidden', e.target.value !== 'local_test');
    });
    $('btn-save-ai-adapter').addEventListener('click', function () {
      AI.saveConfig({
        mode: $('cfg-ai-mode').value,
        proxyUrl: $('cfg-ai-proxy-url').value,
        proxyAuthToken: $('cfg-ai-proxy-token').value,
        localApiKey: $('cfg-ai-local-key').value,
        model: $('cfg-ai-model').value
      });
      $('cfg-ai-status').textContent = 'AI 어댑터 설정 저장됨';
      showToast('AI 연결 설정이 저장되었습니다.');
    });
    $('btn-test-ai-adapter').addEventListener('click', async function () {
      $('cfg-ai-status').textContent = '연결 확인 중...';
      try {
        var r = await AI.testConnection(AI.loadConfig());
        $('cfg-ai-status').textContent = '연결 성공 (' + r.mode + ')';
        showToast('AI 연결 테스트 성공!');
      } catch (err) {
        $('cfg-ai-status').textContent = err.message || '연결 실패';
      }
    });
    $('cfg-sync-mode').addEventListener('change', function (e) {
      $('cfg-sync-supabase-group').classList.toggle('hidden', e.target.value !== 'supabase');
    });
    $('btn-save-sync-adapter').addEventListener('click', function () {
      Sync.saveConfig({
        mode: $('cfg-sync-mode').value,
        supabaseUrl: $('cfg-sync-url').value,
        supabaseAnonKey: $('cfg-sync-anon-key').value
      });
      $('cfg-sync-status').textContent = '동기화 어댑터 설정 저장됨';
      renderSettingsTab();
      showToast('동기화 설정이 저장되었습니다.');
    });

    // WebView-Safe Backup & Restore
    $('btn-export-backup-safe').addEventListener('click', async function () {
      var json = await Storage.exportAllJson();
      var res = await Sync.exportBackupSafe(json);
      if (res.method === 'manual') {
        openJsonTextModal('export', json);
      } else if (res.method !== 'cancelled') {
        showToast('백업 JSON 내보내기 완료 (' + res.method + ')');
      }
    });
    $('btn-export-backup-text').addEventListener('click', async function () {
      openJsonTextModal('export', await Storage.exportAllJson());
    });
    $('input-import-backup-file').addEventListener('change', async function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        var res = await Storage.importAllJson(await f.text(), 'merge');
        await refreshAllData(); renderSettingsTab();
        showToast('복원 완료 (시험 ' + res.examsCount + ' · 노트 ' + res.notesCount + ')');
      } catch (err) {
        showToast('복원 실패: ' + err.message);
      }
    });
    $('btn-import-backup-text').addEventListener('click', function () { openJsonTextModal('import', ''); });
    $('btn-json-copy').addEventListener('click', async function () {
      try {
        await navigator.clipboard.writeText($('modal-json-textarea').value);
        showToast('백업 JSON 텍스트를 클립보드에 복사했습니다.');
      } catch (_e) {
        $('modal-json-textarea').select();
        document.execCommand('copy');
        showToast('백업 텍스트를 복사했습니다.');
      }
    });
    $('btn-json-apply-restore').addEventListener('click', async function () {
      try {
        var raw = $('modal-json-textarea').value;
        var check = Sync.validateBackupJson(raw);
        if (!check.valid) { showToast(check.reason); return; }
        var res = await Storage.importAllJson(raw, 'merge');
        closeModal('modal-json-text');
        await refreshAllData(); renderSettingsTab();
        showToast('복원 완료 (시험 ' + res.examsCount + ' · 노트 ' + res.notesCount + ')');
      } catch (err) {
        showToast('JSON 복원 오류: ' + err.message);
      }
    });
    $('btn-reset-all-data').addEventListener('click', async function () {
      if (!window.confirm('기기 내 모든 시험, 응시 기록, 풀이노트를 삭제하고 초기 샘플 상태로 재설정할까요?')) return;
      await Storage.clearAllData();
      if (Cloud && typeof Cloud.resetDemoState === 'function') Cloud.resetDemoState();
      if (AdMob && typeof AdMob.resetLocalState === 'function') AdMob.resetLocalState();
      await Storage.init();
      await refreshAllData();
      updateHeaderCreditPill();
      renderSettingsTab();
      showToast('로컬 데이터가 안전하게 초기화되었습니다.');
    });

    // Global image zoom, AI report trigger, AdMob reward trigger & modal close
    document.addEventListener('click', function (e) {
      var adBtn = e.target.closest('[data-watch-ad-reward]');
      if (adBtn) { handleWatchAdReward(adBtn.getAttribute('data-watch-ad-reward')); return; }
      var repBtn = e.target.closest('[data-report-ai]');
      if (repBtn) { openReportAiModal(repBtn.getAttribute('data-report-ai')); return; }
      var zoom = e.target.closest('[data-zoom-src]');
      if (zoom) { openLightbox(zoom.getAttribute('data-zoom-src'), '이미지 확대'); return; }
      var cl = e.target.closest('.modal-close');
      if (cl) { closeModal(cl.getAttribute('data-close')); return; }
      if (e.target.classList.contains('modal-backdrop') && e.target.id) closeModal(e.target.id);
    });
    $('btn-view-exp-prev').addEventListener('click', function () { navigateViewExp(-1); });
    $('btn-view-exp-next').addEventListener('click', function () { navigateViewExp(1); });

    // Capacitor Hardware Back Button
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      try {
        window.Capacitor.Plugins.App.addListener('backButton', async function () {
          var openBackdrop = document.querySelector('.modal-backdrop:not(.hidden)');
          if (openBackdrop && openBackdrop.id) { closeModal(openBackdrop.id); return; }
          if (await handleHeaderBack()) return;
          if (state.activeTab !== 'omr') { switchTab('omr'); return; }
          var now = Date.now();
          if (now - state.lastBackAt < 2000) window.Capacitor.Plugins.App.exitApp();
          else { state.lastBackAt = now; showToast('한 번 더 누르면 앱이 종료됩니다.'); }
        });
      } catch (_e) {}
    }
  }

  function openStudyListModal(list) {
    state.editingListId = list ? list.id : null;
    $('modal-study-list-heading').textContent = list ? '리스트 수정' : '새 과목 리스트';
    $('input-study-list-name').value = list ? list.title : '';
    $('input-study-list-desc').value = list ? (list.description || '') : '';
    state.modalListIcon = list ? (list.icon || '📘') : '📘';
    state.modalListColor = list ? (list.color || '#2563eb') : '#2563eb';
    openModal('modal-study-list');
  }

  function syncCropOverlay() {
    var ymin = Number($('crop-ymin').value), ymax = Math.max(Number($('crop-ymax').value), ymin + 20);
    var xmin = Number($('crop-xmin').value), xmax = Math.max(Number($('crop-xmax').value), xmin + 20);
    state.cropAdjust.bbox = [ymin, xmin, ymax, xmax];
    var ov = $('crop-box-overlay');
    ov.style.top = (ymin / 10) + '%'; ov.style.left = (xmin / 10) + '%';
    ov.style.height = ((ymax - ymin) / 10) + '%'; ov.style.width = ((xmax - xmin) / 10) + '%';
    $('crop-coords-label').textContent = '상 ' + Math.round(ymin / 10) + '% · 하 ' + Math.round(ymax / 10) + '% · 좌 ' + Math.round(xmin / 10) + '% · 우 ' + Math.round(xmax / 10) + '%';
  }

  function openViewExplanationModal(qNum) {
    var att = state.currentAttempt;
    if (!att) return;
    state.viewingExpQ = qNum;
    var k = String(qNum);
    var u = (att.userMarks || {})[k];
    var c = (att.answers || {})[k];
    var ok = u && c && Number(u) === Number(c);
    $('view-exp-title').textContent = qNum + '번 문항 해설';
    $('view-exp-status-row').innerHTML =
      '<span class="chip ' + (ok ? 'chip-green' : 'chip-red') + '">' + (u ? (ok ? '정답 (O)' : '오답 (X)') : '미표기') + '</span>' +
      '<span class="chip chip-blue">정답: ' + (c ? c + '번' : '-') + '</span>' +
      '<span class="chip chip-gray">내 답: ' + (u ? u + '번' : '미표기') + '</span>';
    var img = (att.explanationImages || {})[k];
    $('view-exp-image-wrap').classList.toggle('hidden', !img);
    if (img) $('view-exp-img').src = img;
    var exp = (att.explanations || {})[k] || '';
    $('view-exp-content').innerHTML = exp ? Formatter.formatToHtml(exp) : '<p class="panel-sub">등록된 해설이 없습니다.</p>';
    openModal('modal-explanation');
  }

  function navigateViewExp(delta) {
    if (!state.currentAttempt) return;
    var nums = getActiveQuestionNumbers(state.currentAttempt);
    var idx = nums.indexOf(state.viewingExpQ);
    if (idx + delta >= 0 && idx + delta < nums.length) openViewExplanationModal(nums[idx + delta]);
  }

  function openJsonTextModal(mode, content) {
    var isExport = mode === 'export';
    $('modal-json-text-title').textContent = isExport ? 'WebView 호환 JSON 백업 텍스트' : 'JSON 백업 텍스트 붙여넣기 복원';
    $('modal-json-text-desc').textContent = isExport
      ? '파일 다운로드가 제한된 모바일 WebView 환경에서는 아래 JSON을 전체 복사해 메모장이나 메신저에 보관하세요.'
      : '복사해 둔 StudyOMR 백업 JSON 텍스트를 아래에 붙여넣고 [복원 실행]을 누르세요.';
    $('modal-json-textarea').value = content || '';
    $('modal-json-textarea').readOnly = isExport;
    $('btn-json-copy').classList.toggle('hidden', !isExport);
    $('btn-json-apply-restore').classList.toggle('hidden', isExport);
    openModal('modal-json-text');
  }

  function initPinchZoom() {
    var vp = $('omr-viewport');
    if (!vp) return;
    var startDist = 0, startScale = 1;
    vp.addEventListener('touchstart', function (e) {
      if (e.touches && e.touches.length === 2) {
        startDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        startScale = state.zoomScale;
      }
    }, { passive: true });
    vp.addEventListener('touchmove', function (e) {
      if (e.touches && e.touches.length === 2 && startDist > 0) {
        var d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        applyOmrZoom(startScale * (d / startDist));
      }
    }, { passive: true });
    vp.addEventListener('touchend', function (e) { if (!e.touches || e.touches.length < 2) startDist = 0; }, { passive: true });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  async function boot() {
    try {
      if (localStorage.getItem('studyomr_theme') === 'dark') document.body.classList.add('dark');
    } catch (_e) {}
    bindEvents();
    initPinchZoom();
    registerServiceWorker();
    await Storage.init();
    await refreshAllData();
    if (AdMob && typeof AdMob.refreshStatusFromServer === 'function') {
      AdMob.refreshStatusFromServer().then(function () {
        updateHeaderCreditPill();
        syncAdRewardUi();
      }).catch(function () {});
    }
    syncAdRewardUi();
    renderOmrHome();
    updateTopBar();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
