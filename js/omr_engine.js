/**
 * StudyOMR Grading, PDF Answer Parser, OMR Templates & Analytics Engine
 * Exposes window.StudyOmrEngine (and module.exports for Node unit testing).
 */
(function (root) {
  'use strict';

  var CIRCLED_TO_NUM = { '①': '1', '②': '2', '③': '3', '④': '4', '⑤': '5' };

  var OMR_TEMPLATES = {
    real_orange: {
      id: 'real_orange',
      name: '주황 표준 OMR',
      desc: '미색 용지 · 세로 10문항열 · 상단 수험번호란',
      layout: 'top_10',
      rowsPerCol: 10,
      tplClass: '',
      swatchBg: '#fdf6dc',
      swatchBorder: '#d4522a',
      swatchAccent: '#fde8bf'
    },
    real_pink: {
      id: 'real_pink',
      name: '분홍 국가자격 OMR',
      desc: '흰 용지 · 원형 마킹 · 세로 20문항열 · 합격기원란',
      layout: 'sidebar_20',
      rowsPerCol: 20,
      tplClass: 'real-tpl-pink',
      swatchBg: '#ffffff',
      swatchBorder: '#c0266a',
      swatchAccent: '#fce7f3'
    },
    real_purple: {
      id: 'real_purple',
      name: '보라 학교·모의 OMR',
      desc: '연미색 용지 · 과목코드 헤더 · 세로 20문항열',
      layout: 'sidebar_20',
      rowsPerCol: 20,
      tplClass: 'real-tpl-purple',
      swatchBg: '#fcfaf0',
      swatchBorder: '#7e22ce',
      swatchAccent: '#eadcf8'
    },
    real_teal: {
      id: 'real_teal',
      name: '청록 공무원·과목형 OMR',
      desc: '과목별 독립 열 · 5문항 음영 · 필적확인란',
      layout: 'sidebar_20',
      rowsPerCol: 20,
      tplClass: 'real-tpl-teal',
      swatchBg: '#ffffff',
      swatchBorder: '#0284c7',
      swatchAccent: '#e0f2fe'
    },
    real_navy: {
      id: 'real_navy',
      name: '네이비 수능·다교시 OMR',
      desc: '아이보리 용지 · 인디고 교시별 박스 · 평가원 스타일',
      layout: 'sidebar_20',
      rowsPerCol: 20,
      tplClass: 'real-tpl-navy',
      swatchBg: '#f8f7ed',
      swatchBorder: '#3730a3',
      swatchAccent: '#c7d2fe'
    },
    card: {
      id: 'card',
      name: '스마트 카드형 (모바일)',
      desc: '한 손 터치 최적화 · 화면 크기 맞춤 1~4열 자동 배치',
      layout: 'card',
      rowsPerCol: 10,
      tplClass: '',
      swatchBg: '#eff6ff',
      swatchBorder: '#1d4ed8',
      swatchAccent: '#dbeafe'
    }
  };

  function normalizeOmrStyle(raw) {
    if (!raw || raw === 'real') return 'real_orange';
    return OMR_TEMPLATES[raw] ? raw : 'real_orange';
  }

  function convertCircledToDigits(str) {
    return String(str || '').replace(/[①②③④⑤]/g, function (ch) {
      return CIRCLED_TO_NUM[ch] || ch;
    });
  }

  function parseQuickAnswersText(rawText, choiceCount) {
    var maxChoice = choiceCount === 5 ? 5 : 4;
    var text = convertCircledToDigits(String(rawText || '')).trim();
    if (!text) return {};

    var answers = {};
    var pairRe = /(?:^|[\s,;])0*(\d{1,3})\s*(?:[:.)-]|▶|>|\s)\s*([1-5])(?=$|[\s,;])/g;
    var pairMatches = [];
    var m;
    while ((m = pairRe.exec(text)) !== null) {
      var qNum = parseInt(m[1], 10);
      var ans = parseInt(m[2], 10);
      if (qNum >= 1 && qNum <= 300 && ans >= 1 && ans <= maxChoice) {
        pairMatches.push([qNum, ans]);
      }
    }

    if (pairMatches.length >= 2 && /[:.)▶>]|0\d{2}/.test(text)) {
      for (var i = 0; i < pairMatches.length; i++) {
        answers[String(pairMatches[i][0])] = pairMatches[i][1];
      }
      return answers;
    }

    var tokens = text.split(/[\s,;]+/).filter(Boolean);
    if (tokens.length >= 2 && tokens.every(function (t) { return /^[1-5]$/.test(t); })) {
      for (var j = 0; j < tokens.length; j++) {
        var val = parseInt(tokens[j], 10);
        if (val >= 1 && val <= maxChoice) answers[String(j + 1)] = val;
      }
      return answers;
    }

    var digitsOnly = text.replace(/[^1-5]/g, '');
    for (var k = 0; k < digitsOnly.length && k < 300; k++) {
      var d = parseInt(digitsOnly[k], 10);
      if (d >= 1 && d <= maxChoice) answers[String(k + 1)] = d;
    }
    return answers;
  }

  function cleanSubjectName(rawName) {
    var name = String(rawName || '').trim();
    return name.replace(/^(?:제\s*\d+\s*과목|\d+\s*과목|\d+\s*[).\]])\s*/g, '').trim();
  }

  function isNoiseSectionName(name) {
    return /(?:모의고사|정답과\s*해설|확정\s*답안)/.test(String(name || '')) ||
      /^(?:기출문제|해설|정답|제?\s*\d+\s*회|전체(?:\s*문항)?)$/i.test(String(name || '').trim());
  }

  function mergeSectionsNormalized(sectionList, maxQ) {
    if (!Array.isArray(sectionList) || !sectionList.length) return [];
    var cleaned = [];
    for (var i = 0; i < sectionList.length; i++) {
      var s = sectionList[i];
      if (!s || !s.name) continue;
      var name = cleanSubjectName(s.name);
      if (!name || name.length > 36 || isNoiseSectionName(name)) continue;
      var st = parseInt(s.start, 10);
      var en = parseInt(s.end, 10);
      if (!st || st < 1) continue;
      if (!en || en < st) en = st;
      if (maxQ && st > maxQ) continue;
      if (maxQ && en > maxQ) en = maxQ;
      cleaned.push({ name: name, key: name.replace(/\s+/g, '').toLowerCase(), start: st, end: en });
    }
    if (!cleaned.length) return [];

    var byKey = {};
    var grouped = [];
    for (var j = 0; j < cleaned.length; j++) {
      var item = cleaned[j];
      if (byKey[item.key]) {
        byKey[item.key].start = Math.min(byKey[item.key].start, item.start);
        byKey[item.key].end = Math.max(byKey[item.key].end, item.end);
      } else {
        byKey[item.key] = { name: item.name, start: item.start, end: item.end };
        grouped.push(byKey[item.key]);
      }
    }
    grouped.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    return grouped;
  }

  function formatQuestionRanges(nums) {
    if (!Array.isArray(nums) || !nums.length) return '';
    var sorted = nums.slice().map(function (n) { return parseInt(n, 10); }).filter(function (n) { return n >= 1; });
    sorted.sort(function (a, b) { return a - b; });
    var uniq = [];
    for (var i = 0; i < sorted.length; i++) {
      if (i === 0 || sorted[i] !== sorted[i - 1]) uniq.push(sorted[i]);
    }
    if (!uniq.length) return '';
    var ranges = [];
    var start = uniq[0];
    var prev = uniq[0];
    for (var j = 1; j < uniq.length; j++) {
      if (uniq[j] === prev + 1) {
        prev = uniq[j];
      } else {
        ranges.push(start === prev ? String(start) : (start + '~' + prev));
        start = uniq[j];
        prev = uniq[j];
      }
    }
    ranges.push(start === prev ? String(start) : (start + '~' + prev));
    return ranges.length > 10 ? (ranges.slice(0, 10).join(', ') + ' 외 ' + (ranges.length - 10) + '구간') : ranges.join(', ');
  }

  function parseAnswerKeyFromPdfText(rawText, fallbackTitle) {
    var text = convertCircledToDigits(String(rawText || ''));
    var lines = text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);

    var title = '';
    var answers = {};
    var sectionBuckets = [];
    var currentBucket = null;
    var hasChoice5 = false;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^(?:문항|번호|문번|정답|배점)(?:\s+(?:문항|번호|문번|정답|배점))*\s*$/i.test(line)) continue;

      var secMatch = line.match(/^(?:(\d+)\s*[).]|제?\s*\d+\s*과목)\s+(.+)$/);
      if (secMatch && !/^[1-5](?:\s+[1-5])*\s*$/.test(secMatch[2].trim()) && !/^\d{1,4}\s*$/.test(secMatch[2].trim())) {
        var secName = secMatch[2].trim().replace(/\s*\(\d+\s*[-~]\s*\d+.*?\)\s*$/, '');
        if (secName && !/^(?:문항번호|정답)/.test(secName) && secName.length <= 40) {
          currentBucket = { name: secName, qs: [] };
          sectionBuckets.push(currentBucket);
          continue;
        }
      }

      var normalized = line
        .replace(/(\d{1,3})\s*(?:번|[:.)▶>=-])\s*([1-5])(?=$|\s|[,;])/g, '$1 $2 ')
        .replace(/[,;|]+/g, ' ');
      var tokens = normalized.split(/\s+/).filter(Boolean);

      var linePairs = [];
      for (var t = 0; t + 1 < tokens.length; ) {
        var tkQ = tokens[t];
        var tkA = tokens[t + 1];
        if (/^\d{1,3}$/.test(tkQ) && /^[1-5]$/.test(tkA)) {
          var qNum = parseInt(tkQ, 10);
          var ansNum = parseInt(tkA, 10);
          if (qNum >= 1 && qNum <= 300) {
            linePairs.push([qNum, ansNum]);
            t += 2;
            continue;
          }
        }
        t += 1;
      }

      if (linePairs.length > 0) {
        for (var p = 0; p < linePairs.length; p++) {
          answers[String(linePairs[p][0])] = linePairs[p][1];
          if (linePairs[p][1] === 5) hasChoice5 = true;
          if (currentBucket) currentBucket.qs.push(linePairs[p][0]);
        }
        continue;
      }

      if (!title && line.length >= 3 && line.length <= 80 && !/^페이지|page\s*\d+/i.test(line)) {
        title = line.replace(/^[●◆■▶※★•\-]+\s*/, '').trim();
      }
    }

    var sections = [];
    for (var s = 0; s < sectionBuckets.length; s++) {
      var b = sectionBuckets[s];
      if (b.qs.length > 0) {
        var minQ = Math.min.apply(null, b.qs);
        var maxQ = Math.max.apply(null, b.qs);
        sections.push({ name: b.name, start: minQ, end: maxQ });
      }
    }

    var maxQuestion = 0;
    Object.keys(answers).forEach(function (k) {
      var n = parseInt(k, 10);
      if (n > maxQuestion) maxQuestion = n;
    });

    return {
      title: title || String(fallbackTitle || '').trim(),
      questionCount: maxQuestion || 40,
      choiceCount: hasChoice5 ? 5 : 4,
      sections: sections,
      answers: answers,
      extractedCount: Object.keys(answers).length
    };
  }

  function parseExplanationsFromText(rawText) {
    var lines = String(rawText || '').split(/\r?\n/);
    var out = {};
    var currentQ = null;
    var buffer = [];

    function flush() {
      if (currentQ && buffer.length) {
        var text = buffer.join('\n').trim();
        if (text && (/[가-힣]{2,}/.test(text) || text.length >= 12)) {
          out[String(currentQ)] = text;
        }
      }
      currentQ = null;
      buffer = [];
    }

    var headerRe = /^0*(\d{1,3})\s*(?:▶|▷|:|번|[).])\s*(.*)$/;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) {
        if (currentQ) buffer.push('');
        continue;
      }
      if (/^(?:문항번호|정답|과목|제?\s*\d+\s*과목)/.test(line)) {
        flush();
        continue;
      }
      var m = line.match(headerRe);
      if (m) {
        var qNum = parseInt(m[1], 10);
        var rest = (m[2] || '').trim();
        if (qNum >= 1 && qNum <= 300) {
          flush();
          currentQ = qNum;
          if (rest) buffer.push(rest);
          continue;
        }
      }
      if (currentQ) buffer.push(line);
    }
    flush();
    return out;
  }

  function groupPdfTextItemsIntoLines(items) {
    if (!Array.isArray(items) || !items.length) return '';
    var positioned = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || !it.str || !it.str.trim()) continue;
      var tr = it.transform || [1, 0, 0, 1, 0, 0];
      positioned.push({ str: it.str.trim(), x: tr[4] || 0, y: tr[5] || 0 });
    }
    positioned.sort(function (a, b) {
      if (Math.abs(b.y - a.y) > 4) return b.y - a.y;
      return a.x - b.x;
    });
    var lines = [];
    var currentY = null;
    var currentTokens = [];
    for (var j = 0; j < positioned.length; j++) {
      var p = positioned[j];
      if (currentY === null || Math.abs(p.y - currentY) <= 4) {
        if (currentY === null) currentY = p.y;
        currentTokens.push(p);
      } else {
        currentTokens.sort(function (a, b) { return a.x - b.x; });
        lines.push(currentTokens.map(function (t) { return t.str; }).join(' '));
        currentY = p.y;
        currentTokens = [p];
      }
    }
    if (currentTokens.length) {
      currentTokens.sort(function (a, b) { return a.x - b.x; });
      lines.push(currentTokens.map(function (t) { return t.str; }).join(' '));
    }
    return lines.join('\n');
  }

  async function processPdfFile(file, onProgress) {
    var pdfLib = (typeof window !== 'undefined' && window.pdfjsLib) || (typeof globalThis !== 'undefined' && globalThis.pdfjsLib);
    if (!pdfLib) throw new Error('오프라인 PDF 엔진(pdf.js)이 로드되지 않았습니다.');
    if (pdfLib.GlobalWorkerOptions && !pdfLib.GlobalWorkerOptions.workerSrc) {
      pdfLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
    }

    var buf = await file.arrayBuffer();
    var pdf = await pdfLib.getDocument({ data: new Uint8Array(buf) }).promise;

    var allLines = [];
    for (var pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      var page = await pdf.getPage(pageNum);
      var textContent = await page.getTextContent();
      var pageText = groupPdfTextItemsIntoLines(textContent.items);
      if (pageText) allLines.push(pageText);
      if (typeof page.cleanup === 'function') page.cleanup();
    }

    var combinedText = allLines.join('\n');
    var fallbackTitle = String(file.name || '').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');
    var parsed = parseAnswerKeyFromPdfText(combinedText, fallbackTitle);
    var parsedExplanations = parseExplanationsFromText(combinedText);
    parsed.explanations = parsedExplanations;
    parsed.explanationCount = Object.keys(parsedExplanations).length;
    parsed.explanationImages = {};

    var hasEmbeddedData = (parsed.extractedCount >= 3 || parsed.explanationCount >= 1);
    var renderLimit = hasEmbeddedData ? Math.min(pdf.numPages, 12) : Math.min(pdf.numPages, 40);

    var pageImages = [];
    if (typeof document !== 'undefined') {
      for (var rp = 1; rp <= renderLimit; rp++) {
        var rPage = await pdf.getPage(rp);
        var baseVp = rPage.getViewport({ scale: 1 });
        var targetMaxDim = hasEmbeddedData ? 1400 : 1550;
        var scale = Math.min(2.0, targetMaxDim / Math.max(baseVp.width || 1, baseVp.height || 1));
        var vp = rPage.getViewport({ scale: Math.max(1.1, scale) });
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await rPage.render({ canvasContext: ctx, viewport: vp }).promise;
        pageImages.push({
          dataUrl: canvas.toDataURL('image/jpeg', 0.85),
          width: canvas.width,
          height: canvas.height
        });
        if (typeof rPage.cleanup === 'function') rPage.cleanup();
        if (typeof onProgress === 'function') {
          onProgress({ done: rp, total: renderLimit, totalPdfPages: pdf.numPages, isImagePdf: !hasEmbeddedData });
        }
      }
    }

    return {
      kind: hasEmbeddedData ? 'parsed_pdf' : 'image_pdf',
      parsed: parsed,
      pageImages: pageImages,
      totalPdfPages: pdf.numPages
    };
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('이미지 로드 실패')); };
      img.src = src;
    });
  }

  function processAnswerImageFile(fileOrBlob, maxDim, quality) {
    maxDim = maxDim || 1800;
    quality = quality || 0.88;
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('파일 읽기 실패')); };
      reader.onload = function () {
        loadImage(reader.result).then(function (img) {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          var scale = Math.min(1, maxDim / Math.max(w || 1, h || 1));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', quality), width: cw, height: ch });
        }).catch(reject);
      };
      reader.readAsDataURL(fileOrBlob);
    });
  }

  async function rotateImageDataUrl(dataUrl, degrees) {
    var img = await loadImage(dataUrl);
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var rad = ((degrees || 90) * Math.PI) / 180;
    var swap = Math.abs(degrees % 180) === 90;
    var canvas = document.createElement('canvas');
    canvas.width = swap ? h : w;
    canvas.height = swap ? w : h;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rad);
    ctx.drawImage(img, -w / 2, -h / 2);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width: canvas.width, height: canvas.height };
  }

  function gradeAttempt(attempt) {
    var qCount = Math.max(1, parseInt(attempt && attempt.questionCount, 10) || 40);
    var activeList = Array.isArray(attempt && attempt.activeQuestions) && attempt.activeQuestions.length > 0
      ? attempt.activeQuestions
      : null;
    var targetQs = activeList ? activeList.slice() : [];
    if (!activeList) {
      for (var i = 1; i <= qCount; i++) targetQs.push(i);
    }

    var keyMap = (attempt && attempt.answers) || {};
    var userMap = (attempt && attempt.userMarks) || {};

    var gradedCount = 0;
    var correctCount = 0;
    var answeredCount = 0;
    var wrongNumbers = [];
    var unansweredNumbers = [];

    for (var idx = 0; idx < targetQs.length; idx++) {
      var q = targetQs[idx];
      var k = String(q);
      var userAns = parseInt(userMap[k], 10) || 0;
      var correctAns = parseInt(keyMap[k], 10) || 0;
      if (userAns > 0) answeredCount++;
      else unansweredNumbers.push(q);

      if (correctAns > 0) {
        gradedCount++;
        if (userAns === correctAns) correctCount++;
        else wrongNumbers.push(q);
      }
    }

    var scorePercent = gradedCount > 0 ? Math.round((correctCount / gradedCount) * 1000) / 10 : 0;
    var sections = Array.isArray(attempt && attempt.sections) && attempt.sections.length > 0
      ? attempt.sections
      : [{ name: '전체 문항', start: 1, end: qCount }];

    var activeSet = Object.create(null);
    for (var t = 0; t < targetQs.length; t++) activeSet[targetQs[t]] = true;

    var sectionResults = [];
    for (var s = 0; s < sections.length; s++) {
      var sec = sections[s];
      var sTotal = 0;
      var sGraded = 0;
      var sCorrect = 0;
      var sAnswered = 0;
      for (var qn = sec.start; qn <= sec.end; qn++) {
        if (!activeSet[qn]) continue;
        sTotal++;
        var sk = String(qn);
        var u = parseInt(userMap[sk], 10) || 0;
        var c = parseInt(keyMap[sk], 10) || 0;
        if (u > 0) sAnswered++;
        if (c > 0) {
          sGraded++;
          if (u === c) sCorrect++;
        }
      }
      if (sTotal > 0) {
        sectionResults.push({
          name: sec.name,
          start: sec.start,
          end: sec.end,
          total: sTotal,
          answered: sAnswered,
          graded: sGraded,
          correct: sCorrect,
          wrong: sGraded - sCorrect,
          scorePercent: sGraded > 0 ? Math.round((sCorrect / sGraded) * 1000) / 10 : 0
        });
      }
    }

    return {
      totalQuestions: targetQs.length,
      answeredCount: answeredCount,
      gradedCount: gradedCount,
      correctCount: correctCount,
      wrongCount: wrongNumbers.length,
      wrongNumbers: wrongNumbers,
      unansweredNumbers: unansweredNumbers,
      scorePercent: scorePercent,
      sectionResults: sectionResults
    };
  }

  function findSectionName(sections, qNum) {
    if (!Array.isArray(sections)) return '전체 문항';
    for (var i = 0; i < sections.length; i++) {
      if (qNum >= sections[i].start && qNum <= sections[i].end) return sections[i].name;
    }
    return '전체 문항';
  }

  /**
   * Extract structured wrong/unanswered question records from an OMR attempt
   * ready for one-click transfer into StudyNotes.
   */
  function extractWrongItemsForNotes(attempt) {
    var summary = gradeAttempt(attempt);
    var scopeKey = (attempt && (attempt.examId || attempt.id)) || 'temp';
    var sections = (attempt && attempt.sections) || [];
    var answers = (attempt && attempt.answers) || {};
    var userMarks = (attempt && attempt.userMarks) || {};
    var explanations = (attempt && attempt.explanations) || {};
    var explanationImages = (attempt && attempt.explanationImages) || {};

    return summary.wrongNumbers.map(function (q) {
      var k = String(q);
      return {
        questionNo: q,
        sectionName: findSectionName(sections, q),
        userAnswer: parseInt(userMarks[k], 10) || null,
        correctAnswer: parseInt(answers[k], 10) || null,
        explanation: explanations[k] || '',
        explanationImage: explanationImages[k] || '',
        sourceRef: 'omr::' + scopeKey + '::q' + q
      };
    });
  }

  /**
   * Aggregate analytics across all exams, graded attempts, and study notes
   * for the Statistics / Review tab.
   */
  function computeAnalytics(exams, attempts, notes) {
    exams = Array.isArray(exams) ? exams : [];
    attempts = Array.isArray(attempts) ? attempts : [];
    notes = Array.isArray(notes) ? notes : [];

    var gradedAttempts = attempts.filter(function (a) { return a && a.graded && a.gradedCount > 0; });
    var totalElapsedSeconds = attempts.reduce(function (acc, a) { return acc + (Number(a && a.elapsedSeconds) || 0); }, 0);
    var totalGradedQ = 0;
    var totalCorrectQ = 0;

    var subjectAgg = Object.create(null);
    var weakMap = Object.create(null);
    var examHistoryMap = Object.create(null);

    gradedAttempts.forEach(function (att) {
      var res = gradeAttempt(att);
      totalGradedQ += res.gradedCount;
      totalCorrectQ += res.correctCount;

      var examKey = att.examId || att.title || att.id;
      var baseTitle = String(att.title || '시험').replace(/\s*\(\d+회독\)\s*$/, '').trim();
      if (!examHistoryMap[examKey]) {
        examHistoryMap[examKey] = { examId: att.examId || null, title: baseTitle, scores: [] };
      }
      examHistoryMap[examKey].scores.push({
        attemptId: att.id,
        scorePercent: res.scorePercent,
        correctCount: res.correctCount,
        gradedCount: res.gradedCount,
        updatedAt: att.updatedAt || att.createdAt || ''
      });

      res.sectionResults.forEach(function (sr) {
        var name = sr.name || '전체 문항';
        if (!subjectAgg[name]) {
          subjectAgg[name] = { name: name, graded: 0, correct: 0, wrong: 0 };
        }
        subjectAgg[name].graded += sr.graded;
        subjectAgg[name].correct += sr.correct;
        subjectAgg[name].wrong += (sr.graded - sr.correct);
      });

      res.wrongNumbers.forEach(function (q) {
        var wKey = (att.examId || att.id) + '::' + q;
        if (!weakMap[wKey]) {
          weakMap[wKey] = {
            examId: att.examId || null,
            attemptId: att.id,
            examTitle: baseTitle,
            questionNo: q,
            sectionName: findSectionName(att.sections, q),
            missCount: 0,
            correctAnswer: (att.answers || {})[String(q)] || null,
            sourceRef: 'omr::' + (att.examId || att.id) + '::q' + q
          };
        }
        weakMap[wKey].missCount += 1;
      });
    });

    var subjectStats = Object.keys(subjectAgg).map(function (name) {
      var row = subjectAgg[name];
      var accuracy = row.graded > 0 ? Math.round((row.correct / row.graded) * 1000) / 10 : 0;
      return {
        name: row.name,
        graded: row.graded,
        correct: row.correct,
        wrong: row.wrong,
        accuracyPercent: accuracy,
        wrongRatePercent: Math.round((100 - accuracy) * 10) / 10
      };
    }).sort(function (a, b) { return a.accuracyPercent - b.accuracyPercent; });

    var weakQuestions = Object.keys(weakMap).map(function (k) { return weakMap[k]; })
      .sort(function (a, b) { return b.missCount - a.missCount || a.questionNo - b.questionNo; })
      .slice(0, 12);

    var examTrends = Object.keys(examHistoryMap).map(function (k) {
      var entry = examHistoryMap[k];
      entry.scores.sort(function (a, b) { return String(a.updatedAt).localeCompare(String(b.updatedAt)); });
      var latest = entry.scores[entry.scores.length - 1];
      var first = entry.scores[0];
      return {
        examId: entry.examId,
        title: entry.title,
        rounds: entry.scores.length,
        firstScore: first ? first.scorePercent : 0,
        latestScore: latest ? latest.scorePercent : 0,
        delta: first && latest ? Math.round((latest.scorePercent - first.scorePercent) * 10) / 10 : 0,
        scores: entry.scores
      };
    });

    var masteredNotes = notes.filter(function (n) { return n.status === 'mastered'; }).length;
    var noteMasteryPercent = notes.length > 0 ? Math.round((masteredNotes / notes.length) * 1000) / 10 : 0;

    return {
      totalExams: exams.length,
      totalAttempts: attempts.length,
      gradedAttemptsCount: gradedAttempts.length,
      overallAccuracyPercent: totalGradedQ > 0 ? Math.round((totalCorrectQ / totalGradedQ) * 1000) / 10 : 0,
      totalElapsedSeconds: totalElapsedSeconds,
      totalNotes: notes.length,
      masteredNotes: masteredNotes,
      noteMasteryPercent: noteMasteryPercent,
      subjectStats: subjectStats,
      weakQuestions: weakQuestions,
      examTrends: examTrends
    };
  }

  var StudyOmrEngine = {
    OMR_TEMPLATES: OMR_TEMPLATES,
    normalizeOmrStyle: normalizeOmrStyle,
    convertCircledToDigits: convertCircledToDigits,
    parseQuickAnswersText: parseQuickAnswersText,
    parseAnswerKeyFromPdfText: parseAnswerKeyFromPdfText,
    parseExplanationsFromText: parseExplanationsFromText,
    formatQuestionRanges: formatQuestionRanges,
    mergeSectionsNormalized: mergeSectionsNormalized,
    processPdfFile: processPdfFile,
    processAnswerImageFile: processAnswerImageFile,
    rotateImageDataUrl: rotateImageDataUrl,
    gradeAttempt: gradeAttempt,
    extractWrongItemsForNotes: extractWrongItemsForNotes,
    computeAnalytics: computeAnalytics
  };

  if (root && typeof root === 'object') root.StudyOmrEngine = StudyOmrEngine;
  if (typeof module !== 'undefined' && module.exports) module.exports = StudyOmrEngine;
})(typeof window !== 'undefined' ? window : globalThis);
