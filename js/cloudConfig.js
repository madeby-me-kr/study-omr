/**
 * StudyOMR Production Public Client Configuration (Seoul Region)
 * - Contains ONLY public Supabase URL and Publishable Key (protected by RLS & JWT).
 * - NEVER place secret keys (sb_secret_*, service_role, GEMINI_API_KEY) in client files.
 */
(function (root) {
  'use strict';

  var DEFAULT_CLOUD_CONFIG = {
    supabaseUrl: 'https://gtbrikxybxvgmavpfkdq.supabase.co',
    supabaseAnonKey: 'sb_publishable_YUt9P77bd1Aq2rR2TqSE3g_mLvS_LJW'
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
