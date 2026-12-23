/**
 * StudyOMR AI Smart Explanation Formatter (StudyFormatter)
 * XSS-safe Markdown + Math + Callout + Table + Step formatter for study notes.
 * Exposes window.StudyFormatter (and module.exports for Node unit testing).
 */
(function (root) {
  'use strict';

  var ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readBracedGroup(str, startIdx) {
    var i = startIdx;
    while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i += 1;
    if (i >= str.length || str[i] !== '{') return null;
    var depth = 0;
    var contentStart = i + 1;
    for (var j = i; j < str.length; j += 1) {
      if (str[j] === '\\' && j + 1 < str.length) {
        j += 1;
        continue;
      }
      if (str[j] === '{') depth += 1;
      else if (str[j] === '}') {
        depth -= 1;
        if (depth === 0) return { content: str.slice(contentStart, j), endIdx: j + 1 };
      }
    }
    return null;
  }

  function replaceFracAndSqrt(str) {
    var out = '';
    var i = 0;
    while (i < str.length) {
      if (str[i] === '\\') {
        var fracMatch = str.slice(i).match(/^\\(?:d|t)?frac(?![a-zA-Z])/);
        if (fracMatch) {
          var g1 = readBracedGroup(str, i + fracMatch[0].length);
          if (g1) {
            var g2 = readBracedGroup(str, g1.endIdx);
            if (g2) {
              out += '(' + replaceFracAndSqrt(g1.content.trim()) + ' / ' + replaceFracAndSqrt(g2.content.trim()) + ')';
              i = g2.endIdx;
              continue;
            }
          }
        }
        var sqrtMatch = str.slice(i).match(/^\\sqrt(?![a-zA-Z])/);
        if (sqrtMatch) {
          var idxAfterSqrt = i + sqrtMatch[0].length;
          var rootOrder = '';
          if (str[idxAfterSqrt] === '[') {
            var closeBracket = str.indexOf(']', idxAfterSqrt + 1);
            if (closeBracket !== -1) {
              rootOrder = str.slice(idxAfterSqrt + 1, closeBracket).trim();
              idxAfterSqrt = closeBracket + 1;
            }
          }
          var gRoot = readBracedGroup(str, idxAfterSqrt);
          if (gRoot) {
            out += (rootOrder ? rootOrder : '') + '√(' + replaceFracAndSqrt(gRoot.content.trim()) + ')';
            i = gRoot.endIdx;
            continue;
          }
        }
      }
      out += str[i];
      i += 1;
    }
    return out;
  }

  function unwrapTexCommands(str) {
    var out = '';
    var i = 0;
    var cmdRe = /^\\(text|textbf|textit|mathrm|mathbf|mathit|mathsf|mathcal|operatorname|boldsymbol|boxed)(?![a-zA-Z])/;
    while (i < str.length) {
      if (str[i] === '\\') {
        var m = str.slice(i).match(cmdRe);
        if (m) {
          var g = readBracedGroup(str, i + m[0].length);
          if (g) {
            var inner = unwrapTexCommands(g.content).trim();
            out += (m[1] === 'boxed') ? ('[[' + inner + ']]') : inner;
            i = g.endIdx;
            continue;
          }
        }
      }
      out += str[i];
      i += 1;
    }
    return out;
  }

  function normalizeMathAndSymbols(text) {
    if (text == null) return '';
    var s = String(text);
    s = s.replace(/\\\[/g, '').replace(/\\\]/g, '');
    s = s.replace(/\\\(/g, '').replace(/\\\)/g, '');
    s = s.replace(/\$\$([\s\S]*?)\$\$/g, function (_, inner) { return inner.trim(); });
    s = s.replace(/(^|[^\\$\w])\$(?!\s)((?:[^\s$\\]|[^\s$][^$\n]*?[^\s$\\]))\$(?![0-9])/g, '$1$2');
    s = s.replace(/\\(?:left|right)(?![a-zA-Z])/g, '');
    s = s.replace(/\\[,;:!]/g, ' ');
    s = unwrapTexCommands(s);
    s = replaceFracAndSqrt(s);
    s = s
      .replace(/\\times(?![a-zA-Z])/g, '×')
      .replace(/\\div(?![a-zA-Z])/g, '÷')
      .replace(/\\leq?(?![a-zA-Z])/g, '≤')
      .replace(/\\geq?(?![a-zA-Z])/g, '≥')
      .replace(/\\neq?(?![a-zA-Z])/g, '≠')
      .replace(/\\approx(?![a-zA-Z])/g, '≈')
      .replace(/\\pm(?![a-zA-Z])/g, '±')
      .replace(/\\Rightarrow(?![a-zA-Z])/g, '⇒')
      .replace(/\\(?:rightarrow|to)(?![a-zA-Z])/g, '→')
      .replace(/\\leftarrow(?![a-zA-Z])/g, '←')
      .replace(/\\cdot(?![a-zA-Z])/g, '·')
      .replace(/\\%/g, '%')
      .replace(/[ \t]{2,}/g, ' ');
    return s;
  }

  function cleanTitleCandidate(line) {
    var s = normalizeMathAndSymbols(line);
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/^\s*#{1,6}\s*/, '');
    s = s.replace(/^\s*>+\s*/, '');
    s = s.replace(/^\s*[-*•▪]\s+/, '');
    s = s.replace(/\*\*/g, '').replace(/__/g, '').replace(/==/g, '').replace(/~~/g, '');
    s = s.replace(/[#*`\[\]【】]/g, '');
    return s.replace(/\s+/g, ' ').trim();
  }

  function trimToMaxLen(text, maxLen) {
    if (text.length <= maxLen) return text;
    if (maxLen <= 1) return text.slice(0, maxLen);
    return text.slice(0, maxLen - 1).trimEnd() + '…';
  }

  function extractAutoTitle(rawText, fallback) {
    var fb = typeof fallback === 'string' && fallback.trim() ? fallback : '새 문제 해설';
    if (rawText == null || typeof rawText !== 'string') return fb;

    var text = rawText.replace(/\r\n?/g, '\n').replace(ZERO_WIDTH_RE, '');
    var lines = text.split('\n');
    var inFence = false;
    var candidates = [];

    for (var i = 0; i < lines.length; i += 1) {
      var raw = lines[i];
      if (/^\s*```/.test(raw)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      var trimmed = raw.trim();
      if (!trimmed) continue;
      if (/^(?:---|[*]{3}|===)$/.test(trimmed)) continue;
      if (/^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed)) continue;
      if (/^(?:#[A-Za-z0-9가-힣ㄱ-ㅎㅏ-ㅣ_]+\s*)+$/.test(trimmed)) continue;

      var cleaned = cleanTitleCandidate(trimmed);
      if (!cleaned) continue;

      var isHeading = /^#{1,6}\s+\S/.test(trimmed);
      var hasProblemIndicator =
        /(?:^|[\s\[(#【])(?:문제|Q\d+|\d+\s*번)(?=$|[\s\].:：)#】가-힣])/i.test(trimmed) ||
        /\[문제\]|【문제】/.test(trimmed);

      var priority = hasProblemIndicator ? 1 : (isHeading ? 2 : 3);
      candidates.push({ cleaned: cleaned, priority: priority, index: candidates.length });
    }

    if (candidates.length === 0) return fb;
    var best = candidates[0];
    for (var j = 1; j < candidates.length; j += 1) {
      if (candidates[j].priority < best.priority) best = candidates[j];
    }

    var chosen = best.cleaned;
    if (chosen === '문제' && best.index + 1 < candidates.length) {
      chosen = '문제: ' + candidates[best.index + 1].cleaned;
    }
    return trimToMaxLen(chosen, 42);
  }

  function extractAutoTags(rawText) {
    if (rawText == null || typeof rawText !== 'string') return [];
    var stripped = rawText
      .replace(ZERO_WIDTH_RE, '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`\n]*`/g, ' ');

    var tags = [];
    var seen = Object.create(null);
    var re = /(?:^|[\s,(（\[])#([A-Za-z0-9가-힣ㄱ-ㅎㅏ-ㅣ_]+)/g;
    var match;
    while ((match = re.exec(stripped)) !== null) {
      var tag = match[1];
      if (!seen[tag]) {
        seen[tag] = true;
        tags.push(tag);
        if (tags.length >= 5) break;
      }
    }
    return tags;
  }

  function formatInline(text) {
    if (!text) return '';
    var parts = String(text).split(/(`[^`\n]+`)/g);
    var out = '';

    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i];
      if (!part) continue;
      if (part.length >= 2 && part[0] === '`' && part[part.length - 1] === '`') {
        out += '<code class="fmt-inline-code">' + escapeHtml(part.slice(1, -1)) + '</code>';
        continue;
      }
      var normalized = normalizeMathAndSymbols(part);
      var safe = escapeHtml(normalized);
      safe = safe.replace(/\*\*([^*\n][^\n]*?)\*\*/g, '<strong class="fmt-strong">$1</strong>');
      safe = safe.replace(/__([^\n_](?:[^\n]*?[^\n_])?)__/g, '<strong class="fmt-strong">$1</strong>');
      safe = safe.replace(/==([^=\n][^\n]*?)==/g, '<mark class="fmt-mark">$1</mark>');
      safe = safe.replace(/\[\[([^\]\n]+?)\]\]/g, '<span class="fmt-boxed-val">$1</span>');
      safe = safe.replace(/\^\{([^{}\n]+)\}/g, '<sup>$1</sup>');
      safe = safe.replace(/_\{([^{}\n]+)\}/g, '<sub>$1</sub>');
      out += safe;
    }
    return out;
  }

  var CALLOUT_META = {
    answer: { cls: 'fmt-callout-answer', label: '✅ 정답' },
    key: { cls: 'fmt-callout-key', label: '💡 핵심 포인트' },
    warn: { cls: 'fmt-callout-warn', label: '⚠️ 주의 · 오답 포인트' },
    formula: { cls: 'fmt-callout-formula', label: '📐 공식 · 개념' }
  };

  var LEADING_EMOJI_RE = /^(?:[\u2600-\u27BF\uFE0F]|[\uD83C-\uDBFF][\uDC00-\uDFFF])+\s*/;

  function parseCalloutStart(line) {
    if (!line) return null;
    var rest = line.trim();
    if (!rest) return null;

    var hasPrefixDecor = false;
    while (LEADING_EMOJI_RE.test(rest)) {
      hasPrefixDecor = true;
      rest = rest.replace(LEADING_EMOJI_RE, '');
    }

    var hadOpenBold = false;
    if (rest.slice(0, 2) === '**' || rest.slice(0, 2) === '__') {
      hadOpenBold = true;
      hasPrefixDecor = true;
      rest = rest.slice(2).trimStart();
    }
    while (LEADING_EMOJI_RE.test(rest)) {
      hasPrefixDecor = true;
      rest = rest.replace(LEADING_EMOJI_RE, '');
    }

    var hadOpenBracket = false;
    if (rest[0] === '[' || rest[0] === '【') {
      hadOpenBracket = true;
      hasPrefixDecor = true;
      rest = rest.slice(1).trimStart();
    }

    var patterns = [
      { type: 'answer', re: /^(정답|해답|답|Answer)(?![A-Za-z])/i },
      { type: 'key', re: /^((?:\d+\s*번\s+)?(?:한\s*줄\s*요약|핵심\s*(?:포인트|요약|정리|개념|내용)?|요약|정리|포인트|결론)|Summary|Key(?:\s*(?:Point|Summary|Takeaway))?)(?![A-Za-z])/i },
      { type: 'warn', re: /^(오답\s*(?:이유|포인트)|주의\s*(?:사항|할\s*점|점)?|함정|실수\s*(?:포인트|유형)?|참고|Warning|Tip|팁)(?![A-Za-z])/i },
      { type: 'formula', re: /^(공식|정의|원리|법칙|암기|개념|Formula)(?![A-Za-z])/i }
    ];

    var matchedType = null;
    var matchedKeyword = '';
    var after = '';
    for (var i = 0; i < patterns.length; i += 1) {
      var m = rest.match(patterns[i].re);
      if (m) {
        matchedType = patterns[i].type;
        matchedKeyword = m[1];
        after = rest.slice(m[0].length);
        break;
      }
    }
    if (!matchedType) return null;

    var hadCloseBracket = false;
    var hadCloseBold = false;
    var hadSeparator = false;
    var trimmedAfter = after.trimStart();

    if (trimmedAfter[0] === ']' || trimmedAfter[0] === '】') {
      hadCloseBracket = true;
      trimmedAfter = trimmedAfter.slice(1).trimStart();
    }
    if (trimmedAfter.slice(0, 2) === '**' || trimmedAfter.slice(0, 2) === '__') {
      hadCloseBold = true;
      trimmedAfter = trimmedAfter.slice(2).trimStart();
    }
    if (/^[:：\-–—]/.test(trimmedAfter)) {
      hadSeparator = true;
      trimmedAfter = trimmedAfter.slice(1).trimStart();
    }
    if (trimmedAfter.slice(0, 2) === '**' || trimmedAfter.slice(0, 2) === '__') {
      hadCloseBold = true;
      trimmedAfter = trimmedAfter.slice(2).trimStart();
    }

    var isEnglish = /^[A-Za-z]/.test(matchedKeyword);
    var isShortAnswer = /^(정답|해답|답)$/i.test(matchedKeyword);
    var validMarker =
      hadSeparator ||
      (hadOpenBracket && hadCloseBracket) ||
      (hadOpenBold && hadCloseBold) ||
      hasPrefixDecor ||
      trimmedAfter.length === 0;

    if (!validMarker && isShortAnswer && /^(?:은|는)(?:\s|$)/.test(trimmedAfter)) {
      validMarker = true;
      trimmedAfter = trimmedAfter.replace(/^(?:은|는)\s*/, '');
    } else if (!validMarker && isShortAnswer && !isEnglish && /^\s+\S/.test(after)) {
      validMarker = true;
    } else if (!validMarker) {
      return null;
    }

    if (hadOpenBold && !hadCloseBold && trimmedAfter.slice(0, 2) === '**') {
      trimmedAfter = trimmedAfter.slice(2).trimStart();
    }
    return { type: matchedType, bodyText: trimmedAfter };
  }

  function isHrLine(line) { return /^\s*(?:---|[*]{3}|===)\s*$/.test(line); }
  function isHeadingLine(line) { return /^\s*(#{1,4})\s+(.+?)\s*$/.test(line); }
  function isTableSeparatorLine(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line) ||
      /^\s*\|\s*:?-{2,}:?\s*\|\s*$/.test(line);
  }
  function isOrderedItemLine(line) { return /^\s*\d+[.)]\s+.+$/.test(line); }
  function isBulletItemLine(line) { return /^\s*[-*•▪]\s+.+$/.test(line); }
  function isBlockquoteLine(line) { return /^\s*>\s?(.*)$/.test(line); }
  function isCircledStepLine(line) { return /^\s*[①②③④⑤⑥⑦⑧⑨⑩]\s+.+$/.test(line); }

  function splitTableRow(line) {
    var trimmed = line.trim();
    if (trimmed[0] === '|') trimmed = trimmed.slice(1);
    if (trimmed[trimmed.length - 1] === '|') trimmed = trimmed.slice(0, -1);
    var cells = [];
    var current = '';
    for (var i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
        current += '|';
        i += 1;
      } else if (trimmed[i] === '|') {
        cells.push(current.trim());
        current = '';
      } else {
        current += trimmed[i];
      }
    }
    cells.push(current.trim());
    return cells;
  }

  function isStandaloneFormulaLine(line) {
    var s = normalizeMathAndSymbols(line).trim();
    if (!s || s.length > 100) return false;
    if (/^\s*\$\$[\s\S]+\$\$\s*$/.test(line)) return true;
    return (
      (/=/.test(s) && (/\d/.test(s) || /(?:MAX|MIN)\s*\(/i.test(s)) && /[+\-×÷*/()]/.test(s)) &&
      !/^[-*•▪\d]+[.)]\s/.test(line) &&
      !/^[①②③④⑤⑥⑦⑧⑨⑩]\s/.test(line) &&
      !/^[^:=]{1,22}:/.test(s)
    );
  }

  function normalizeAiCopyText(rawText) {
    if (rawText == null || typeof rawText !== 'string') return '';
    var s = rawText
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(ZERO_WIDTH_RE, '')
      .replace(/−/g, '-');
    s = s.replace(/([^\n]*[=])\n+([^\n]{1,30})\n+[ \t]*\t[ \t]*(?=\n|$)/g, '$1 [[$2]]');
    return s.replace(/\n{3,}/g, '\n\n');
  }

  function renderCalloutBody(lines) {
    if (!lines || !lines.length) return '';
    var hasSub = lines.some(function (l) {
      return isOrderedItemLine(l) || isBulletItemLine(l) || isBlockquoteLine(l);
    });
    if (!hasSub) return lines.map(formatInline).join('<br>');
    return renderBlockLines(lines, { plainParagraphAsInline: true, insideCallout: true });
  }

  function renderBlockLines(lines, options) {
    var opts = options || {};
    var html = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i += 1; continue; }

      if (/^\s*\$\$/.test(line)) {
        var singleDisplay = line.match(/^\s*\$\$([\s\S]+?)\$\$\s*$/);
        if (singleDisplay) {
          html.push('<div class="fmt-math-block">' + formatInline(singleDisplay[1].trim()) + '</div>');
          i += 1;
          continue;
        }
        var mathLines = [line.replace(/^\s*\$\$/, '')];
        i += 1;
        while (i < lines.length && !/\$\$\s*$/.test(lines[i])) { mathLines.push(lines[i]); i += 1; }
        if (i < lines.length) { mathLines.push(lines[i].replace(/\$\$\s*$/, '')); i += 1; }
        html.push('<div class="fmt-math-block">' + formatInline(mathLines.join(' ').trim()) + '</div>');
        continue;
      }

      if (/^\s*```/.test(line)) {
        i += 1;
        var codeLines = [];
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
        if (i < lines.length) i += 1;
        html.push('<pre class="fmt-code"><code>' + escapeHtml(codeLines.join('\n')) + '</code></pre>');
        continue;
      }

      if (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        var headers = splitTableRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1 && !/^\s*```/.test(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        var thead = '<thead><tr>' + headers.map(function (h) { return '<th>' + formatInline(h) + '</th>'; }).join('') + '</tr></thead>';
        var tbody = '<tbody>' + rows.map(function (row) {
          var tds = [];
          for (var c = 0; c < headers.length; c += 1) {
            tds.push('<td>' + formatInline(row[c] != null ? row[c] : '') + '</td>');
          }
          return '<tr>' + tds.join('') + '</tr>';
        }).join('') + '</tbody>';
        html.push('<div class="fmt-table-wrap"><table class="fmt-table">' + thead + tbody + '</table></div>');
        continue;
      }

      if (isHrLine(line)) {
        html.push('<hr class="fmt-hr">');
        i += 1;
        continue;
      }

      var headingMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        var level = headingMatch[1].length;
        var hTag = level <= 2 ? 'h3' : 'h4';
        var hCls = level <= 2 ? 'fmt-h' : 'fmt-h-sub';
        html.push('<' + hTag + ' class="' + hCls + '">' + formatInline(headingMatch[2].trim()) + '</' + hTag + '>');
        i += 1;
        continue;
      }

      if (isBlockquoteLine(line)) {
        var quoteLines = [];
        while (i < lines.length) {
          var qm = lines[i].match(/^\s*>\s?(.*)$/);
          if (!qm) break;
          quoteLines.push(qm[1]);
          i += 1;
        }
        html.push('<blockquote class="fmt-quote">' + quoteLines.map(formatInline).join('<br>') + '</blockquote>');
        continue;
      }

      var callout = !opts.insideCallout ? parseCalloutStart(line) : null;
      if (callout) {
        var cBody = [];
        if (callout.bodyText) cBody.push(callout.bodyText);
        i += 1;
        while (
          i < lines.length &&
          lines[i].trim() &&
          !isHeadingLine(lines[i]) &&
          !isHrLine(lines[i]) &&
          !/^\s*```/.test(lines[i]) &&
          !(lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) &&
          !parseCalloutStart(lines[i])
        ) {
          cBody.push(lines[i].trim());
          i += 1;
        }
        var meta = CALLOUT_META[callout.type];
        html.push(
          '<div class="fmt-callout ' + meta.cls + '">' +
          '<div class="fmt-callout-label">' + meta.label + '</div>' +
          '<div class="fmt-callout-body">' + renderCalloutBody(cBody) + '</div>' +
          '</div>'
        );
        continue;
      }

      if (!opts.insideCallout && isCircledStepLine(line)) {
        var cm = line.match(/^\s*([①②③④⑤⑥⑦⑧⑨⑩])\s+(.+)$/);
        if (cm) {
          html.push('<div class="fmt-step-heading"><span class="fmt-step-badge">' + escapeHtml(cm[1]) + '</span><span>' + formatInline(cm[2].trim()) + '</span></div>');
          i += 1;
          continue;
        }
      }

      if (isOrderedItemLine(line)) {
        var olItems = [];
        while (i < lines.length) {
          var om = lines[i].match(/^\s*\d+[.)]\s+(.+)$/);
          if (!om) break;
          olItems.push('<li>' + formatInline(om[1].trim()) + '</li>');
          i += 1;
        }
        html.push('<ol class="fmt-ol">' + olItems.join('') + '</ol>');
        continue;
      }

      if (isBulletItemLine(line)) {
        var ulItems = [];
        while (i < lines.length) {
          var um = lines[i].match(/^\s*[-*•▪]\s+(.+)$/);
          if (!um) break;
          ulItems.push('<li>' + formatInline(um[1].trim()) + '</li>');
          i += 1;
        }
        html.push('<ul class="fmt-ul">' + ulItems.join('') + '</ul>');
        continue;
      }

      if (!opts.insideCallout && isStandaloneFormulaLine(line)) {
        html.push('<div class="fmt-math-block">' + formatInline(line.trim()) + '</div>');
        i += 1;
        continue;
      }

      var pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\s*```/.test(lines[i]) &&
        !isHrLine(lines[i]) &&
        !isHeadingLine(lines[i]) &&
        !isBlockquoteLine(lines[i]) &&
        !isOrderedItemLine(lines[i]) &&
        !isBulletItemLine(lines[i]) &&
        !isCircledStepLine(lines[i]) &&
        !isStandaloneFormulaLine(lines[i]) &&
        !(lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) &&
        (opts.insideCallout || !parseCalloutStart(lines[i]))
      ) {
        pLines.push(lines[i].trim());
        i += 1;
      }
      if (pLines.length > 0) {
        var rendered = pLines.map(formatInline).join('<br>');
        html.push(opts.plainParagraphAsInline ? rendered : ('<p class="fmt-p">' + rendered + '</p>'));
      }
    }

    return html.join('\n');
  }

  function formatToHtml(rawText) {
    if (rawText == null) return '';
    var text = normalizeAiCopyText(String(rawText));
    if (!text.trim()) return '';
    return renderBlockLines(text.split('\n'), { insideCallout: false });
  }

  function cleanPlainSnippet(rawText, maxLen) {
    var limit = typeof maxLen === 'number' && maxLen > 0 ? maxLen : 110;
    if (rawText == null || typeof rawText !== 'string') return '';
    var s = rawText.replace(/\r\n?/g, '\n').replace(ZERO_WIDTH_RE, '');
    s = s.replace(/```[^\n]*\n?/g, ' ').replace(/```/g, ' ');
    s = s.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ');
    s = normalizeMathAndSymbols(s);
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/^\s*#{1,6}\s+/gm, '').replace(/^\s*>+\s?/gm, '').replace(/^\s*[-*•▪]\s+/gm, '');
    s = s.replace(/\*\*|__|==|~~/g, '').replace(/[`*|]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    return s ? trimToMaxLen(s, limit) : '';
  }

  function normalizePastedHtml(html) {
    if (html == null || typeof html !== 'string' || !html.trim()) return '';
    var result = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|h[1-6]|blockquote|pre)>/gi, '\n\n')
      .replace(/<\/(?:div|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
    return result.replace(/\r\n?/g, '\n').replace(ZERO_WIDTH_RE, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  var StudyFormatter = {
    escapeHtml: escapeHtml,
    extractAutoTitle: extractAutoTitle,
    extractAutoTags: extractAutoTags,
    normalizeMathAndSymbols: normalizeMathAndSymbols,
    normalizeAiCopyText: normalizeAiCopyText,
    formatToHtml: formatToHtml,
    cleanPlainSnippet: cleanPlainSnippet,
    normalizePastedHtml: normalizePastedHtml
  };

  if (root && typeof root === 'object') root.StudyFormatter = StudyFormatter;
  if (typeof module !== 'undefined' && module.exports) module.exports = StudyFormatter;
})(typeof window !== 'undefined' ? window : globalThis);
