/**
 * StudyOMR AdMob Rewarded Video Client (StudyOmrAdMob)
 * - Uses Capacitor 6 native @capacitor-community/admob plugin (window.Capacitor.Plugins.AdMob)
 * - Safe default IDs: Google official test App ID & Rewarded Unit ID
 * - Enforces daily limit (max 5/day), 60-second cooldown, and +5 AI credits per completed view
 * - Logged-in cloud users: calls StudyOmrCloud.grantAdReward (Supabase Edge Function grant-ad-reward)
 * - Logged-out local users: grants local AI credits capped at 5/day with 60s cooldown
 * - Web (PWA) browsers: degrades gracefully with an Android-app-only guidance message (0 errors)
 */
(function (root) {
  'use strict';

  var TEST_ANDROID_APP_ID = 'ca-app-pub-3940256099942544~3347511713';
  var TEST_REWARDED_UNIT_ID = 'ca-app-pub-3940256099942544/5224354917';
  var DAILY_LIMIT = 5;
  var COOLDOWN_SECONDS = 60;
  var REWARD_CREDITS = 5;
  var LOCAL_STATE_KEY = 'studyomr_ad_reward_state_v1';

  var REWARD_EVENTS = {
    LOADED: 'onRewardedVideoAdLoaded',
    FAILED_TO_LOAD: 'onRewardedVideoAdFailedToLoad',
    SHOWED: 'onRewardedVideoAdShowed',
    FAILED_TO_SHOW: 'onRewardedVideoAdFailedToShow',
    DISMISSED: 'onRewardedVideoAdDismissed',
    REWARDED: 'onRewardedVideoAdReward'
  };

  function createMemoryStorage() {
    var map = Object.create(null);
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[k] = String(v); },
      removeItem: function (k) { delete map[k]; }
    };
  }

  function safeJsonParse(str, fallback) {
    try {
      return str ? JSON.parse(str) : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  // KST (UTC+9) date key (YYYY-MM-DD) to align with server Asia/Seoul daily reset
  function getKstDayKey(nowMs) {
    var kst = new Date((Number(nowMs) || Date.now()) + 9 * 60 * 60 * 1000);
    var y = kst.getUTCFullYear();
    var m = String(kst.getUTCMonth() + 1).padStart(2, '0');
    var d = String(kst.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function createAdMobClient(options) {
    options = options || {};
    var store = options.storage || (typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage());
    var nowFn = typeof options.nowFn === 'function' ? options.nowFn : function () { return Date.now(); };
    var getCapacitor = typeof options.getCapacitor === 'function'
      ? options.getCapacitor
      : function () { return options.capacitor || (root && root.Capacitor) || null; };
    var getCloud = typeof options.getCloudClient === 'function'
      ? options.getCloudClient
      : function () { return options.cloudClient || (root && root.StudyOmrCloud) || null; };
    var getAiAdapter = typeof options.getAiAdapter === 'function'
      ? options.getAiAdapter
      : function () { return options.aiAdapter || (root && root.StudyAIAdapter) || null; };
    var staticConfig = options.config || null;

    var initialized = false;
    var busy = false;

    function getAdConfig() {
      var globalCfg = (root && root.STUDYOMR_CLOUD_CONFIG && typeof root.STUDYOMR_CLOUD_CONFIG === 'object')
        ? root.STUDYOMR_CLOUD_CONFIG
        : {};
      var overrideCfg = staticConfig || {};
      var appId = String(overrideCfg.admobAndroidAppId || globalCfg.admobAndroidAppId || TEST_ANDROID_APP_ID).trim() || TEST_ANDROID_APP_ID;
      var rewardedUnitId = String(overrideCfg.admobRewardedUnitId || globalCfg.admobRewardedUnitId || TEST_REWARDED_UNIT_ID).trim() || TEST_REWARDED_UNIT_ID;
      var isTestUnit = rewardedUnitId === TEST_REWARDED_UNIT_ID || appId === TEST_ANDROID_APP_ID;
      var isTesting = typeof overrideCfg.admobTesting === 'boolean'
        ? overrideCfg.admobTesting
        : (typeof globalCfg.admobTesting === 'boolean' ? (globalCfg.admobTesting || isTestUnit) : isTestUnit);

      return {
        appId: appId,
        rewardedUnitId: rewardedUnitId,
        isTesting: isTesting
      };
    }

    function getNativePlugin() {
      var cap = getCapacitor();
      if (!cap || !cap.Plugins || !cap.Plugins.AdMob) return null;
      var isNative = typeof cap.isNativePlatform === 'function'
        ? Boolean(cap.isNativePlatform())
        : Boolean(cap.isNative);
      var platform = typeof cap.getPlatform === 'function' ? String(cap.getPlatform() || '').toLowerCase() : 'android';
      if (!isNative || (platform && platform !== 'android' && platform !== 'ios')) return null;
      return { plugin: cap.Plugins.AdMob, platform: platform || 'android' };
    }

    function isNativeAvailable() {
      return Boolean(getNativePlugin());
    }

    function readRawState(nowMs) {
      var ts = typeof nowMs === 'number' ? nowMs : nowFn();
      var todayKey = getKstDayKey(ts);
      var parsed = safeJsonParse(store.getItem(LOCAL_STATE_KEY), null);
      if (!parsed || typeof parsed !== 'object') {
        return { dayKey: todayKey, count: 0, lastRewardAtMs: 0 };
      }
      var lastRewardAtMs = Number(parsed.lastRewardAtMs) || 0;
      if (parsed.dayKey !== todayKey) {
        return { dayKey: todayKey, count: 0, lastRewardAtMs: lastRewardAtMs };
      }
      var count = Math.max(0, Math.min(DAILY_LIMIT, Math.floor(Number(parsed.count) || 0)));
      return { dayKey: todayKey, count: count, lastRewardAtMs: lastRewardAtMs };
    }

    function writeRawState(st) {
      try {
        store.setItem(LOCAL_STATE_KEY, JSON.stringify({
          dayKey: st.dayKey,
          count: Math.max(0, Math.min(DAILY_LIMIT, Math.floor(Number(st.count) || 0))),
          lastRewardAtMs: Number(st.lastRewardAtMs) || 0
        }));
      } catch (_e) {}
    }

    function getStatus(nowMs) {
      var ts = typeof nowMs === 'number' ? nowMs : nowFn();
      var raw = readRawState(ts);
      var remainingToday = Math.max(0, DAILY_LIMIT - raw.count);
      var cooldownRemainingSeconds = 0;
      if (raw.lastRewardAtMs > 0) {
        var elapsedMs = ts - raw.lastRewardAtMs;
        if (elapsedMs < COOLDOWN_SECONDS * 1000) {
          cooldownRemainingSeconds = Math.max(1, Math.ceil((COOLDOWN_SECONDS * 1000 - Math.max(0, elapsedMs)) / 1000));
        }
      }
      return {
        dailyUsed: raw.count,
        dailyLimit: DAILY_LIMIT,
        remainingToday: remainingToday,
        cooldownRemainingSeconds: cooldownRemainingSeconds,
        rewardCredits: REWARD_CREDITS,
        canWatchNow: remainingToday > 0 && cooldownRemainingSeconds === 0 && !busy,
        isNativeAvailable: isNativeAvailable(),
        isBusy: busy,
        dayKey: raw.dayKey
      };
    }

    function syncServerStatus(serverData, nowMs) {
      if (!serverData || typeof serverData !== 'object') return getStatus(nowMs);
      var ts = typeof nowMs === 'number' ? nowMs : nowFn();
      var raw = readRawState(ts);
      var nextCount = typeof serverData.dailyUsed === 'number'
        ? Math.max(0, Math.min(DAILY_LIMIT, Math.floor(serverData.dailyUsed)))
        : raw.count;
      var nextLastMs = raw.lastRewardAtMs;
      if (typeof serverData.cooldownRemainingSeconds === 'number') {
        if (serverData.cooldownRemainingSeconds > 0) {
          nextLastMs = ts - Math.max(0, COOLDOWN_SECONDS - serverData.cooldownRemainingSeconds) * 1000;
        } else {
          nextLastMs = 0;
        }
      }
      writeRawState({ dayKey: getKstDayKey(ts), count: nextCount, lastRewardAtMs: nextLastMs });
      return getStatus(ts);
    }

    async function refreshStatusFromServer() {
      var cloud = getCloud();
      if (!cloud || typeof cloud.fetchAdRewardStatus !== 'function' || !cloud.isCloudConfigured() || !cloud.isSignedIn()) {
        return getStatus();
      }
      try {
        var res = await cloud.fetchAdRewardStatus();
        if (res && res.ok) {
          return syncServerStatus(res);
        }
      } catch (_e) {}
      return getStatus();
    }

    function grantLocalReward(nowMs) {
      var ts = typeof nowMs === 'number' ? nowMs : nowFn();
      var st = getStatus(ts);
      if (st.remainingToday <= 0) {
        return {
          ok: false,
          mode: 'local',
          code: 'DAILY_LIMIT_REACHED',
          creditsGranted: 0,
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: 0,
          cooldownRemainingSeconds: 0,
          message: '오늘의 무료 광고 충전 한도(일 5회)를 모두 사용했습니다. 내일 다시 이용해 주세요.'
        };
      }
      if (st.cooldownRemainingSeconds > 0) {
        return {
          ok: false,
          mode: 'local',
          code: 'COOLDOWN_ACTIVE',
          creditsGranted: 0,
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: st.remainingToday,
          cooldownRemainingSeconds: st.cooldownRemainingSeconds,
          message: '잠시 후 다시 시도해 주세요. (' + st.cooldownRemainingSeconds + '초 후 광고 시청 가능)'
        };
      }

      var cloud = getCloud();
      var aiAdapter = getAiAdapter();
      var currentCredits = 0;
      if (cloud && typeof cloud.getPlanMeta === 'function') {
        currentCredits = Number(cloud.getPlanMeta().creditsRemaining) || 0;
      } else if (aiAdapter && typeof aiAdapter.loadConfig === 'function') {
        currentCredits = Number(aiAdapter.loadConfig().creditsRemaining) || 0;
      }
      var nextCredits = currentCredits + REWARD_CREDITS;
      if (cloud && typeof cloud.savePlanMeta === 'function') {
        cloud.savePlanMeta({ creditsRemaining: nextCredits });
      } else if (aiAdapter && typeof aiAdapter.saveConfig === 'function') {
        aiAdapter.saveConfig({ creditsRemaining: nextCredits });
      }

      var nextUsed = st.dailyUsed + 1;
      var nextRemaining = Math.max(0, DAILY_LIMIT - nextUsed);
      writeRawState({
        dayKey: getKstDayKey(ts),
        count: nextUsed,
        lastRewardAtMs: ts
      });

      return {
        ok: true,
        mode: 'local',
        creditsGranted: REWARD_CREDITS,
        creditsRemaining: nextCredits,
        dailyUsed: nextUsed,
        dailyLimit: DAILY_LIMIT,
        remainingToday: nextRemaining,
        cooldownRemainingSeconds: COOLDOWN_SECONDS,
        message: '광고 시청 완료! +' + REWARD_CREDITS + ' AI 크레딧이 충전되었습니다. (오늘 ' + nextUsed + '/' + DAILY_LIMIT + '회)'
      };
    }

    async function ensureNativeInitialized(adMob, cfg) {
      if (initialized) return;
      if (typeof adMob.initialize === 'function') {
        await adMob.initialize({
          initializeForTesting: Boolean(cfg.isTesting)
        });
      }
      initialized = true;
    }

    async function playNativeRewardedVideo(adMob, cfg) {
      await ensureNativeInitialized(adMob, cfg);

      try {
        await adMob.prepareRewardVideoAd({
          adId: cfg.rewardedUnitId,
          isTesting: Boolean(cfg.isTesting)
        });
      } catch (loadErr) {
        return {
          ok: false,
          code: 'AD_LOAD_FAILED',
          message: '광고를 불러오지 못했습니다. 네트워크 상태를 확인한 뒤 잠시 후 다시 시도해 주세요.',
          detail: loadErr && loadErr.message ? loadErr.message : String(loadErr || '')
        };
      }

      var handles = [];
      async function cleanup() {
        for (var i = 0; i < handles.length; i++) {
          try {
            var h = handles[i];
            if (h && typeof h.remove === 'function') await h.remove();
          } catch (_e) {}
        }
        handles = [];
      }

      return await new Promise(function (resolve) {
        var settled = false;
        var earned = false;
        var rewardPayload = null;
        var dismissTimer = null;

        function finish(result) {
          if (settled) return;
          settled = true;
          if (dismissTimer) {
            clearTimeout(dismissTimer);
            dismissTimer = null;
          }
          cleanup().finally(function () {
            resolve(result);
          });
        }

        function onRewardEarned(item) {
          earned = true;
          rewardPayload = item || { type: 'ai_credits', amount: REWARD_CREDITS };
          finish({ ok: true, rewarded: true, rewardItem: rewardPayload });
        }

        Promise.resolve()
          .then(async function () {
            if (typeof adMob.addListener === 'function') {
              handles.push(await adMob.addListener(REWARD_EVENTS.REWARDED, onRewardEarned));
              handles.push(await adMob.addListener(REWARD_EVENTS.DISMISSED, function () {
                if (earned) return;
                // Brief grace period in case native dispatches Dismissed right before Rewarded
                dismissTimer = setTimeout(function () {
                  if (!earned) {
                    finish({
                      ok: false,
                      code: 'AD_DISMISSED_EARLY',
                      message: '광고를 끝까지 시청해야 +' + REWARD_CREDITS + ' AI 크레딧이 지급됩니다.'
                    });
                  }
                }, 150);
              }));
              handles.push(await adMob.addListener(REWARD_EVENTS.FAILED_TO_SHOW, function (err) {
                finish({
                  ok: false,
                  code: 'AD_SHOW_FAILED',
                  message: '광고 재생 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
                  detail: err && err.message ? err.message : ''
                });
              }));
            }

            var showResult = await adMob.showRewardVideoAd();
            if (!settled && showResult && (typeof showResult.amount === 'number' || showResult.type)) {
              onRewardEarned(showResult);
            }
          })
          .catch(function (showErr) {
            finish({
              ok: false,
              code: 'AD_SHOW_FAILED',
              message: '광고 재생에 실패했습니다. 잠시 후 다시 시도해 주세요.',
              detail: showErr && showErr.message ? showErr.message : String(showErr || '')
            });
          });
      });
    }

    async function watchRewardedAd() {
      var st = getStatus();
      var nativeEnv = getNativePlugin();
      if (!nativeEnv) {
        return {
          ok: false,
          isWebFallback: true,
          code: 'WEB_UNSUPPORTED',
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: st.remainingToday,
          cooldownRemainingSeconds: st.cooldownRemainingSeconds,
          message: '보상형 동영상 광고 무료 충전은 Android 앱(StudyOMR) 전용 기능입니다. Android 앱에서 짧은 광고를 보고 +5 AI 크레딧을 충전해 보세요.'
        };
      }

      if (busy) {
        return {
          ok: false,
          code: 'AD_BUSY',
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: st.remainingToday,
          cooldownRemainingSeconds: st.cooldownRemainingSeconds,
          message: '광고를 준비하고 있습니다. 잠시만 기다려 주세요.'
        };
      }

      if (st.remainingToday <= 0) {
        return {
          ok: false,
          code: 'DAILY_LIMIT_REACHED',
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: 0,
          cooldownRemainingSeconds: 0,
          message: '오늘의 무료 광고 충전 한도(일 5회)를 모두 사용했습니다. 내일 다시 이용해 주세요.'
        };
      }

      if (st.cooldownRemainingSeconds > 0) {
        return {
          ok: false,
          code: 'COOLDOWN_ACTIVE',
          dailyUsed: st.dailyUsed,
          dailyLimit: DAILY_LIMIT,
          remainingToday: st.remainingToday,
          cooldownRemainingSeconds: st.cooldownRemainingSeconds,
          message: '잠시 후 다시 시도해 주세요. (' + st.cooldownRemainingSeconds + '초 후 광고 시청 가능)'
        };
      }

      busy = true;
      try {
        var cfg = getAdConfig();
        var playRes = await playNativeRewardedVideo(nativeEnv.plugin, cfg);
        if (!playRes || !playRes.ok || !playRes.rewarded) {
          return Object.assign({
            ok: false,
            dailyUsed: st.dailyUsed,
            dailyLimit: DAILY_LIMIT,
            remainingToday: st.remainingToday,
            cooldownRemainingSeconds: st.cooldownRemainingSeconds
          }, playRes || { code: 'AD_NOT_COMPLETED', message: '광고 시청이 완료되지 않았습니다.' });
        }

        // Reward earned! Logged-in cloud user -> grant-ad-reward Edge Function; logged-out -> local grant
        var cloud = getCloud();
        var isCloudSignedIn = Boolean(
          cloud &&
          typeof cloud.isCloudConfigured === 'function' &&
          typeof cloud.isSignedIn === 'function' &&
          typeof cloud.grantAdReward === 'function' &&
          cloud.isCloudConfigured() &&
          cloud.isSignedIn()
        );

        if (isCloudSignedIn) {
          var reqId = 'ad_' + nowFn().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
          var serverRes = await cloud.grantAdReward({
            adUnitId: cfg.rewardedUnitId,
            requestId: reqId,
            platform: nativeEnv.platform,
            metadata: { rewardItem: playRes.rewardItem || null }
          });
          syncServerStatus(serverRes);
          return serverRes;
        }

        return grantLocalReward();
      } finally {
        busy = false;
      }
    }

    function resetLocalState() {
      try { store.removeItem(LOCAL_STATE_KEY); } catch (_e) {}
    }

    return {
      TEST_ANDROID_APP_ID: TEST_ANDROID_APP_ID,
      TEST_REWARDED_UNIT_ID: TEST_REWARDED_UNIT_ID,
      DAILY_LIMIT: DAILY_LIMIT,
      COOLDOWN_SECONDS: COOLDOWN_SECONDS,
      REWARD_CREDITS: REWARD_CREDITS,
      REWARD_EVENTS: REWARD_EVENTS,
      getAdConfig: getAdConfig,
      isNativeAvailable: isNativeAvailable,
      getStatus: getStatus,
      syncServerStatus: syncServerStatus,
      refreshStatusFromServer: refreshStatusFromServer,
      watchRewardedAd: watchRewardedAd,
      resetLocalState: resetLocalState
    };
  }

  var defaultAdMob = createAdMobClient();
  defaultAdMob.createAdMobClient = createAdMobClient;
  defaultAdMob.getKstDayKey = getKstDayKey;

  if (root && typeof root === 'object') root.StudyOmrAdMob = defaultAdMob;
  if (typeof module !== 'undefined' && module.exports) module.exports = defaultAdMob;
})(typeof window !== 'undefined' ? window : globalThis);
