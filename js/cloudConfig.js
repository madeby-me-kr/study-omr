/**
 * StudyOMR Production Public Client Configuration (Seoul Region)
 * - Contains ONLY public Supabase URL, Publishable Key (protected by RLS & JWT),
 *   and public AdMob App/Unit IDs (defaults to Google official test IDs; production IDs
 *   are injected at build time via ADMOB_ANDROID_APP_ID / ADMOB_REWARDED_UNIT_ID).
 * - NEVER place secret keys (sb_secret_*, service_role, GEMINI_API_KEY) in client files.
 */
(function (root) {
  'use strict';

  var DEFAULT_CLOUD_CONFIG = {
    supabaseUrl: 'https://gtbrikxybxvgmavpfkdq.supabase.co',
    supabaseAnonKey: 'sb_publishable_YUt9P77bd1Aq2rR2TqSE3g_mLvS_LJW',
    admobAndroidAppId: 'ca-app-pub-3940256099942544~3347511713',
    admobRewardedUnitId: 'ca-app-pub-3940256099942544/5224354917',
    admobTesting: true
  };

  if (root && typeof root === 'object') {
    if (!root.STUDYOMR_CLOUD_CONFIG || typeof root.STUDYOMR_CLOUD_CONFIG !== 'object') {
      root.STUDYOMR_CLOUD_CONFIG = Object.assign({}, DEFAULT_CLOUD_CONFIG);
    } else {
      root.STUDYOMR_CLOUD_CONFIG = Object.assign({}, DEFAULT_CLOUD_CONFIG, root.STUDYOMR_CLOUD_CONFIG);
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DEFAULT_CLOUD_CONFIG;
  }
})(typeof window !== 'undefined' ? window : globalThis);
