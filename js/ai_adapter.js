/**
 * StudyOMR Commercial AI & Multi-Problem Crop Adapter (StudyAIAdapter)
 * Modes:
 *  - 'proxy' (Commercial Default): Calls Supabase Edge Function ai-proxy using user JWT (API key hidden on server)
 *  - 'local_test': Local developer/tester mode (direct Gemini test key or zero-key offline heuristic/formatter)
 * Exposes window.StudyAIAdapter (and module.exports for Node unit testing).
 */
(function (root) {
  'use strict';

  var CONFIG_KEY = 'studyomr_ai_adapter_v1';

  var DEFAULT_CONFIG = {
    mode: 'proxy', // 'proxy' | 'local_test'
    proxyUrl: '',  // e.g. https://<project-ref>.supabase.co/functions/v1/ai-proxy
    proxyAuthToken: '',
    proxyApiKey: '',
    localApiKey: '',
    model: 'gemini-2.5-flash-lite',
    creditsRemaining: 20,
    planTier: 'free'
  };

  function loadConfig() {
    var cfg = Object.assign({}, DEFAULT_CONFIG);
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(CONFIG_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (parsed.mode === 'proxy' || parsed.mode === 'local_test') cfg.mode = parsed.mode;
            if (typeof parsed.proxyUrl === 'string') cfg.proxyUrl = parsed.proxyUrl.trim();
            if (typeof parsed.proxyAuthToken === 'string') cfg.proxyAuthToken = parsed.proxyAuthToken.trim();
            if (typeof parsed.proxyApiKey === 'string') cfg.proxyApiKey = parsed.proxyApiKey.trim();
            if (typeof parsed.localApiKey === 'string') cfg.localApiKey = parsed.localApiKey.trim();
            if (typeof parsed.model === 'string' && parsed.model.trim()) cfg.model = parsed.model.trim();
            if (typeof parsed.creditsRemaining === 'number' && isFinite(parsed.creditsRemaining)) {
              cfg.creditsRemaining = Math.max(0, Math.floor(parsed.creditsRemaining));
            }
            if (typeof parsed.planTier === 'string') cfg.planTier = parsed.planTier;
          }
        }
      }
    } catch (_e) {}
    return cfg;
  }

  function saveConfig(next) {
    var merged = Object.assign({}, loadConfig(), next || {});
    merged.proxyUrl = String(merged.proxyUrl || '').trim();
    merged.proxyAuthToken = String(merged.proxyAuthToken || '').trim();
    merged.proxyApiKey = String(merged.proxyApiKey || '').trim();
    merged.localApiKey = String(merged.localApiKey || '').trim();
    merged.model = String(merged.model || DEFAULT_CONFIG.model).trim();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CONFIG_KEY, JSON.stringify(merged));
      }
    } catch (_e) {}
    return merged;
  }

  function isReadyForAiCall(cfg) {
    cfg = cfg || loadConfig();
    if (cfg.mode === 'proxy') {
      return Boolean(cfg.proxyUrl && /^https:\/\/.+/i.test(cfg.proxyUrl) && cfg.proxyAuthToken);
    }
    return Boolean(cfg.localApiKey);
  }

  function dataUrlToParts(dataUrl) {
    var m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!m) throw new Error('올바른 이미지 DataURL 형식이 아닙니다.');
    return { mimeType: m[1], base64: m[2] };
  }

  function extractJsonFromText(text) {
    var raw = String(text || '').trim();
    var fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) raw = fence[1].trim();
    try {
      return JSON.parse(raw);
    } catch (_e) {
      var s = raw.indexOf('{');
      var e = raw.lastIndexOf('}');
      if (s !== -1 && e > s) return JSON.parse(raw.slice(s, e + 1));
      throw new Error('AI 응답 JSON 파싱 실패');
    }
  }

  async function invokeAiBackend(action, params, cfg) {
    cfg = cfg || loadConfig();
    var prompt = String((params && params.prompt) || '').trim();
    var wantJson = Boolean(params && params.wantJson);
    var imageDataUrl = params && params.imageDataUrl;
    var imgParts = imageDataUrl ? dataUrlToParts(imageDataUrl) : null;

    if (cfg.mode === 'proxy') {
      var cloudCfg = (root && root.StudyOmrCloud && typeof root.StudyOmrCloud.getConfig === 'function')
        ? root.StudyOmrCloud.getConfig()
        : ((root && root.STUDYOMR_CLOUD_CONFIG) || {});
      var effectiveProxyUrl = cfg.proxyUrl || (cloudCfg.supabaseUrl ? (String(cloudCfg.supabaseUrl).replace(/\/+$/, '') + '/functions/v1/ai-proxy') : '');
      var effectiveApiKey = cfg.proxyApiKey || cloudCfg.supabaseAnonKey || '';
      var token = String(cfg.proxyAuthToken || '').trim();
      if (!effectiveProxyUrl || !token || /^sb_publishable_/i.test(token)) {
        throw new Error('서버 AI 프록시 사용을 위해 클라우드 계정으로 로그인해 주세요. (또는 로컬 테스트 모드를 선택하세요.)');
      }
      var reqId = 'req_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      var proxyHeaders = {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
        'x-request-id': reqId
      };
      if (effectiveApiKey) {
        proxyHeaders['apikey'] = effectiveApiKey;
      }
      var res = await fetch(effectiveProxyUrl, {
        method: 'POST',
        headers: proxyHeaders,
        body: JSON.stringify({
          action: action,
          requestId: reqId,
          prompt: prompt,
          wantJson: wantJson,
          model: cfg.model,
          imageBase64: imgParts ? imgParts.base64 : undefined,
          imageMimeType: imgParts ? imgParts.mimeType : undefined
        })
      });
      var data = await res.json().catch(function () { return {}; });
      if (typeof data.creditsRemaining === 'number') {
        saveConfig({ creditsRemaining: data.creditsRemaining });
      }
      if (!res.ok || !data.ok) {
        var proxyErr = new Error(data.message || ('AI 프록시 오류 (HTTP ' + res.status + ')'));
        proxyErr.status = res.status;
        proxyErr.code = data.code || (res.status === 402 ? 'INSUFFICIENT_CREDITS' : 'AI_PROXY_ERROR');
        if (typeof data.creditsRemaining === 'number') proxyErr.creditsRemaining = data.creditsRemaining;
        throw proxyErr;
      }
      return data.text || '';
    }

    // Local developer test mode (direct Gemini call using user-supplied test key)
    if (!cfg.localApiKey) {
      throw new Error('로컬 테스트용 AI 키가 설정되지 않았습니다. [설정/플랜]에서 입력하거나 오프라인 분할/포매터를 사용해 주세요.');
    }
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(cfg.model || DEFAULT_CONFIG.model) + ':generateContent?key=' + encodeURIComponent(cfg.localApiKey);
    var parts = [{ text: prompt }];
    if (imgParts) {
      parts.push({ inlineData: { mimeType: imgParts.mimeType, data: imgParts.base64 } });
    }
    var body = {
      contents: [{ role: 'user', parts: parts }],
      generationConfig: { temperature: wantJson ? 0.0 : 0.2, maxOutputTokens: 8192 }
    };
    if (wantJson) body.generationConfig.responseMimeType = 'application/json';

    var gRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    var gData = await gRes.json().catch(function () { return {}; });
    if (!gRes.ok) {
      var msg = (gData && gData.error && gData.error.message) ? gData.error.message : ('HTTP ' + gRes.status);
      throw new Error('로컬 테스트 AI 호출 오류: ' + msg);
    }
    var out = '';
    try {
      var cParts = gData.candidates[0].content.parts;
      for (var i = 0; i < cParts.length; i++) if (cParts[i].text) out += cParts[i].text;
    } catch (_e2) {}
    if (!out) throw new Error('AI 응답이 비어 있습니다.');
    return out;
  }

  /* ==================== MULTI-PROBLEM TEXT SPLITTER & MATCHER ==================== */
  function normalizeProblemNumber(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var m = s.match(/0*(\d{1,4})/);
    return m ? String(parseInt(m[1], 10)) : '';
  }

  function parseProblemSectionHeader(line) {
    var trimmed = String(line || '').trim();
    if (!trimmed || trimmed[0] === '|') return null;

    var cleaned = trimmed
      .replace(/^#{1,4}\s+/, '')
      .replace(/^[💡📌📝✅🔹🔸▪️•\-*]+\s*/, '')
      .trim();
    var unwrapped = cleaned.replace(/\*\*|__/g, '').trim();

    if (/^\d+\s*번\s*(?:핵심|요약|정리|최종\s*정답|정답|주의|포인트|의|과|와|은|는|이|가|에서|처럼)/.test(unwrapped)) {
      return null;
    }

    var m1 = unwrapped.match(/^[\[\(]?(?:문제\s*)?0*(\d{1,4})\s*번[\]\)]?(?:\s*[.:)\-–—]\s*(.*)|\s+(.*)|$)/);
    if (m1) {
      var num1 = String(parseInt(m1[1], 10));
      var rest1 = (m1[2] || m1[3] || '').trim();
      var hasExplicitPunct = /^[\[\(]?(?:문제\s*)?0*\d{1,4}\s*번[\]\)]?\s*[.:)\-–—]/.test(unwrapped);
      var isHeadingLine = /^#{1,4}\s+/.test(trimmed) || /^\*\*/.test(cleaned);
      if (hasExplicitPunct || isHeadingLine || (rest1.length > 0 && rest1.length <= 48 && !/[.?!]$/.test(rest1))) {
        return {
          number: num1,
          displayNumber: num1 + '번',
          title: rest1 ? (num1 + '번 ' + rest1) : (num1 + '번 문제 해설')
        };
      }
    }

    var m2 = unwrapped.match(/^(?:문제|Q\.?|NO\.?)\s*0*(\d{1,4})(?:\s*[.:)\-–—]\s*(.*)|\s+(.*)|$)/i);
    if (m2) {
      var num2 = String(parseInt(m2[1], 10));
      var rest2 = (m2[2] || m2[3] || '').trim();
      if (rest2.length <= 48) {
        return {
          number: num2,
          displayNumber: num2 + '번',
          title: rest2 ? (num2 + '번 ' + rest2) : (num2 + '번 문제 해설')
        };
      }
    }

    var m3 = unwrapped.match(/^0(\d{2,3})(?:\s*[.:)\-–—]\s*(.*)|\s+([가-힣A-Za-z(].*))$/);
    if (m3) {
      var num3 = String(parseInt(m3[1], 10));
      var rest3 = (m3[2] || m3[3] || '').trim();
      return {
        number: num3,
        displayNumber: num3 + '번',
        title: rest3 ? (num3 + '번 ' + rest3) : (num3 + '번 문제 해설')
      };
    }

    return null;
  }

  function stripShareBoilerplate(rawText) {
    if (!rawText) return '';
    var lines = String(rawText).replace(/\r\n?/g, '\n').split('\n');
    var ignoreExact = { 'log in': true, 'sign up for free': true, '복사': true, 'copy': true };
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (ignoreExact[t.toLowerCase()]) continue;
      if (/^\d+(?:s|초|m|분)\s*동안\s*처리함$/i.test(t)) continue;
      out.push(lines[i]);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function splitBatchExplanations(rawText) {
    var cleaned = stripShareBoilerplate(rawText);
    if (!cleaned) return { sections: [], map: {} };
    var lines = cleaned.split('\n');
    var sections = [];
    var current = null;

    for (var i = 0; i < lines.length; i++) {
      var hdr = parseProblemSectionHeader(lines[i]);
      if (hdr) {
        if (current) sections.push(current);
        current = { number: hdr.number, displayNumber: hdr.displayNumber, title: hdr.title, lines: [lines[i]] };
      } else if (current) {
        current.lines.push(lines[i]);
      }
    }
    if (current) sections.push(current);

    var map = Object.create(null);
    var finalized = sections.map(function (sec) {
      var body = sec.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      var item = { number: sec.number, displayNumber: sec.displayNumber, title: sec.title, body: body };
      if (!map[item.number]) map[item.number] = item;
      return item;
    });
    return { sections: finalized, map: map };
  }

  function matchDetectedToExplanations(results, splitRes) {
    if (!Array.isArray(results) || !splitRes || !Array.isArray(splitRes.sections)) return results;
    var used = Object.create(null);

    for (var i = 0; i < results.length; i++) {
      var item = results[i];
      var norm = normalizeProblemNumber(item.number);
      if (norm && splitRes.map[norm]) {
        item.number = norm;
        item.title = splitRes.map[norm].title || item.title;
        item.explanation = splitRes.map[norm].body;
        item.matchSource = 'pasted';
        used[norm] = true;
      }
    }

    var unmatched = splitRes.sections.filter(function (s) { return !used[s.number]; });
    var uIdx = 0;
    for (var r = 0; r < results.length && uIdx < unmatched.length; r++) {
      if (!results[r].explanation) {
        var nextSec = unmatched[uIdx++];
        if (!results[r].number) results[r].number = nextSec.number;
        results[r].title = nextSec.title || results[r].title;
        results[r].explanation = nextSec.body;
        results[r].matchSource = 'pasted';
      }
    }
    return results;
  }

  /* ==================== IMAGE CROP & HEURISTIC SPLITTER ==================== */
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  function normalizeBBox(bbox) {
    if (!Array.isArray(bbox) || bbox.length < 4) return null;
    var ymin = Number(bbox[0]), xmin = Number(bbox[1]), ymax = Number(bbox[2]), xmax = Number(bbox[3]);
    if (!isFinite(ymin) || !isFinite(xmin) || !isFinite(ymax) || !isFinite(xmax)) return null;
    if (ymax <= 1.01 && xmax <= 1.01 && ymin >= 0 && xmin >= 0) {
      ymin *= 1000; xmin *= 1000; ymax *= 1000; xmax *= 1000;
    }
    ymin = clamp(Math.round(ymin), 0, 990);
    xmin = clamp(Math.round(xmin), 0, 990);
    ymax = clamp(Math.round(ymax), ymin + 10, 1000);
    xmax = clamp(Math.round(xmax), xmin + 10, 1000);
    return [ymin, xmin, ymax, xmax];
  }

  function loadImageEl(dataUrl) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('이미지 로드 실패')); };
      img.src = dataUrl;
    });
  }

  async function cropImageByNormalizedBox(dataUrl, bbox, padY, padX) {
    var box = normalizeBBox(bbox);
    if (!box) throw new Error('유효하지 않은 크롭 좌표입니다.');
    var py = typeof padY === 'number' ? padY : 12;
    var px = typeof padX === 'number' ? padX : (typeof padY === 'number' ? padY : 30);

    var ymin = clamp(box[0] - py, 0, 995);
    var xmin = clamp(box[1] - px, 0, 995);
    var ymax = clamp(box[2] + py, ymin + 5, 1000);
    var xmax = clamp(box[3] + px, xmin + 5, 1000);

    var img = await loadImageEl(dataUrl);
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    var sx = Math.floor((xmin / 1000) * iw);
    var sy = Math.floor((ymin / 1000) * ih);
    var sw = Math.max(10, Math.min(iw - sx, Math.ceil(((xmax - xmin) / 1000) * iw)));
    var sh = Math.max(10, Math.min(ih - sy, Math.ceil(((ymax - ymin) / 1000) * ih)));

    var scale = sw > 1400 ? (1400 / sw) : 1;
    var outW = Math.max(1, Math.round(sw * scale));
    var outH = Math.max(1, Math.round(sh * scale));
    var canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    var outUrl = canvas.toDataURL('image/jpeg', 0.88);
    return {
      dataUrl: outUrl,
      width: outW,
      height: outH,
      sizeBytes: Math.floor(((outUrl.length - outUrl.indexOf(',') - 1) * 3) / 4),
      bbox: [ymin, xmin, ymax, xmax]
    };
  }

  async function detectProblemsHeuristic(dataUrl) {
    var img = await loadImageEl(dataUrl);
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    var scanW = 300;
    var scanH = Math.max(100, Math.round((ih / iw) * scanW));
    var canvas = document.createElement('canvas');
    canvas.width = scanW;
    canvas.height = scanH;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, scanW, scanH);

    var pixels = ctx.getImageData(0, 0, scanW, scanH).data;
    var leftCol = Math.floor(scanW * 0.08);
    var rightCol = Math.floor(scanW * 0.90);
    var rowHasInk = new Array(scanH);

    for (var y = 0; y < scanH; y++) {
      var dark = 0;
      for (var x = leftCol; x < rightCol; x++) {
        var idx = (y * scanW + x) * 4;
        if ((pixels[idx] * 0.299 + pixels[idx + 1] * 0.587 + pixels[idx + 2] * 0.114) < 215) dark++;
      }
      rowHasInk[y] = dark >= 3;
    }

    var gapTol = Math.max(4, Math.round(scanH * 0.018));
    var smoothed = rowHasInk.slice();
    for (var yIdx = 0; yIdx < scanH; ) {
      if (!smoothed[yIdx]) {
        var gs = yIdx;
        while (yIdx < scanH && !smoothed[yIdx]) yIdx++;
        if (gs > 0 && yIdx < scanH && (yIdx - gs) <= gapTol) {
          for (var k = gs; k < yIdx; k++) smoothed[k] = true;
        }
      } else {
        yIdx++;
      }
    }

    var minBandH = Math.max(18, Math.round(scanH * 0.075));
    var bands = [];
    for (var r = 0; r < scanH; ) {
      if (smoothed[r]) {
        var bs = r;
        while (r < scanH && smoothed[r]) r++;
        if ((r - bs) >= minBandH && r > scanH * 0.08 && bs < scanH * 0.94) {
          bands.push([
            clamp(Math.floor((bs / scanH) * 1000) - 8, 0, 990),
            40,
            clamp(Math.ceil((r / scanH) * 1000) + 8, 10, 1000),
            960
          ]);
        }
      } else {
        r++;
      }
    }
    if (!bands.length) bands.push([50, 30, 950, 970]);
    return bands.map(function (b, idx) {
      return { number: '', title: '추출 영역 ' + (idx + 1), bbox: b };
    });
  }

  /* ==================== HIGH-LEVEL AI OPERATIONS ==================== */
  async function extractAnswerKeyFromImages(imageDataUrls, cfg, onProgress) {
    cfg = cfg || loadConfig();
    if (!Array.isArray(imageDataUrls) || !imageDataUrls.length) {
      throw new Error('인식할 답지 이미지가 없습니다.');
    }

    var mergedAnswers = {};
    var mergedExplanations = {};
    var mergedSections = [];
    var detectedTitle = '';
    var detectedChoiceCount = 4;

    var prompt =
      '이 답지/해설 이미지에서 실제 문항번호(1~300), 정답(1~5 숫자), 해설 본문, 과목 구간을 JSON으로 추출하세요.\n' +
      '반드시 JSON만 반환하세요:\n' +
      '{"title":"시험명","choiceCount":4,"sections":[{"name":"과목명","start":1,"end":20}],"answers":{"1":2},"explanations":{"1":"해설 내용"}}';

    for (var i = 0; i < imageDataUrls.length; i++) {
      var raw = await invokeAiBackend('scan_answer_key', {
        prompt: prompt,
        imageDataUrl: imageDataUrls[i],
        wantJson: true
      }, cfg);
      var parsed = extractJsonFromText(raw);
      if (parsed.title && !detectedTitle) detectedTitle = String(parsed.title).trim();
      if (parseInt(parsed.choiceCount, 10) === 5) detectedChoiceCount = 5;

      if (parsed.answers && typeof parsed.answers === 'object') {
        Object.keys(parsed.answers).forEach(function (k) {
          var q = parseInt(String(k).replace(/\D+/g, ''), 10);
          var a = parseInt(String(parsed.answers[k]), 10);
          if (q >= 1 && q <= 300 && a >= 1 && a <= 5) {
            mergedAnswers[String(q)] = a;
            if (a === 5) detectedChoiceCount = 5;
          }
        });
      }
      if (parsed.explanations && typeof parsed.explanations === 'object') {
        Object.keys(parsed.explanations).forEach(function (k) {
          var q = parseInt(String(k).replace(/\D+/g, ''), 10);
          var exp = String(parsed.explanations[k] || '').trim();
          if (q >= 1 && q <= 300 && exp) mergedExplanations[String(q)] = exp;
        });
      }
      if (Array.isArray(parsed.sections)) {
        parsed.sections.forEach(function (s) {
          if (s && s.name) mergedSections.push(s);
        });
      }
      if (typeof onProgress === 'function') {
        onProgress({
          done: i + 1,
          total: imageDataUrls.length,
          extractedCount: Object.keys(mergedAnswers).length,
          explanationCount: Object.keys(mergedExplanations).length
        });
      }
    }

    var maxQ = Object.keys(mergedAnswers).reduce(function (m, k) { return Math.max(m, parseInt(k, 10) || 0); }, 0);
    return {
      title: detectedTitle,
      questionCount: maxQ || 40,
      choiceCount: detectedChoiceCount,
      sections: mergedSections,
      answers: mergedAnswers,
      explanations: mergedExplanations,
      extractedCount: Object.keys(mergedAnswers).length,
      explanationCount: Object.keys(mergedExplanations).length
    };
  }

  async function detectProblemsWithAI(imageDataUrl, cfg, targetNumbersHint) {
    cfg = cfg || loadConfig();
    var hint = (targetNumbersHint && targetNumbersHint.length)
      ? ('참고 문항 번호: [' + targetNumbersHint.join(', ') + ']\n')
      : '';
    var prompt =
      '이 시험지 이미지에서 개별 문제 영역을 찾아 JSON으로 반환하세요.\n' +
      hint +
      'bbox는 [ymin, xmin, ymax, xmax] (0~1000 정수)이며 문제 번호와 선택지 끝이 잘리지 않게 넉넉히 잡으세요.\n' +
      '형식: {"problems":[{"number":"1","title":"핵심 주제","bbox":[120,40,420,960]}]}';

    var raw = await invokeAiBackend('detect_problems', {
      prompt: prompt,
      imageDataUrl: imageDataUrl,
      wantJson: true
    }, cfg);
    var parsed = extractJsonFromText(raw);
    var list = Array.isArray(parsed && parsed.problems) ? parsed.problems : [];
    return list.map(function (p, idx) {
      var box = normalizeBBox(p && p.bbox);
      if (!box) return null;
      var num = normalizeProblemNumber(p.number);
      return {
        number: num,
        title: String(p.title || (num ? num + '번 문제' : '문제 ' + (idx + 1))).trim(),
        bbox: box
      };
    }).filter(Boolean).sort(function (a, b) { return a.bbox[0] - b.bbox[0]; });
  }

  async function generateExplanationFromImageWithAI(croppedDataUrl, problemNumber, cfg) {
    cfg = cfg || loadConfig();
    var prompt =
      '이 문제 캡처 이미지를 읽고 수험생용 오답 풀이노트 해설을 정확히 작성하세요.\n' +
      '구성: **정답:**, 조건 표(| 항목 | 내용 |), ①②③ 단계별 풀이, 💡 **핵심 포인트:**, ⚠️ **주의:**\n' +
      (problemNumber ? ('(문항 번호: ' + problemNumber + '번)') : '');
    return await invokeAiBackend('generate_explanation', {
      prompt: prompt,
      imageDataUrl: croppedDataUrl,
      wantJson: false
    }, cfg);
  }

  async function polishExplanationWithAI(rawText, problemTitle, cfg) {
    cfg = cfg || loadConfig();
    if (!rawText || !rawText.trim()) throw new Error('다듬을 해설 내용을 입력해 주세요.');
    var prompt =
      '아래 오답 해설의 내용과 용어를 누락 없이 유지하면서 정답·핵심·주의·표·수식 중심으로 읽기 좋게 정리해 주세요.\n' +
      (problemTitle ? ('제목: ' + problemTitle + '\n\n') : '\n') +
      rawText.slice(0, 16000);
    return await invokeAiBackend('polish_explanation', {
      prompt: prompt,
      wantJson: false
    }, cfg);
  }

  async function testConnection(cfg) {
    cfg = cfg || loadConfig();
    var reply = await invokeAiBackend('polish_explanation', {
      prompt: 'Reply OK only.',
      wantJson: false
    }, cfg);
    return { ok: true, mode: cfg.mode, reply: String(reply || '').slice(0, 30) };
  }

  var StudyAIAdapter = {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    isReadyForAiCall: isReadyForAiCall,
    normalizeProblemNumber: normalizeProblemNumber,
    stripShareBoilerplate: stripShareBoilerplate,
    splitBatchExplanations: splitBatchExplanations,
    matchDetectedToExplanations: matchDetectedToExplanations,
    normalizeBBox: normalizeBBox,
    cropImageByNormalizedBox: cropImageByNormalizedBox,
    detectProblemsHeuristic: detectProblemsHeuristic,
    extractAnswerKeyFromImages: extractAnswerKeyFromImages,
    detectProblemsWithAI: detectProblemsWithAI,
    generateExplanationFromImageWithAI: generateExplanationFromImageWithAI,
    polishExplanationWithAI: polishExplanationWithAI,
    testConnection: testConnection
  };

  if (root && typeof root === 'object') root.StudyAIAdapter = StudyAIAdapter;
  if (typeof module !== 'undefined' && module.exports) module.exports = StudyAIAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
