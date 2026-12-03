'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WarpTextParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const FORMAT_META = {
    markdown: { label: 'Markdown', ext: '.md', badge: 'md', canFormat: false },
    sql: { label: 'SQL', ext: '.sql', badge: 'sql', canFormat: true },
    json: { label: 'JSON', ext: '.json', badge: 'json', canFormat: true },
    yaml: { label: 'YAML', ext: '.yml', badge: 'yaml', canFormat: false },
    shell: { label: 'Shell', ext: '.sh', badge: 'shell', canFormat: false },
    code: { label: '代码', ext: '.txt', badge: 'code', canFormat: false },
    url: { label: '链接', ext: '.txt', badge: 'url', canFormat: false },
    text: { label: '纯文本', ext: '.txt', badge: 'text', canFormat: false },
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeHref(url) {
    const trimmed = String(url || '').trim();
    if (/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  // ==================== Format Auto-Detection ====================

  function detectFormat(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return 'text';
    const lines = text.split(/\r?\n/);

    // 1. Pure URL(s)
    const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
    if (nonEmpty.length > 0 && nonEmpty.every((l) => /^https?:\/\/\S+$/i.test(l))) {
      return 'url';
    }

    // 2. Valid JSON object or array
    if (
      (text.startsWith('{') && text.endsWith('}')) ||
      (text.startsWith('[') && text.endsWith(']'))
    ) {
      try {
        JSON.parse(text);
        return 'json';
      } catch {
        // continue
      }
    }

    // 3. Explicit shell shebang always wins over Markdown (# comment) or SQL embedded in scripts
    if (/^#!\/(?:usr\/bin\/env\s+)?(?:ba|z|da)?sh\b/m.test(text)) {
      return 'shell';
    }

    // 4. Compute Markdown score (fenced code blocks / tables / task lists / links / headings)
    let mdScore = 0;
    if (/^```[\w-]*\s*$/m.test(text)) mdScore += 3;
    if (/^#{2,6}\s+\S/m.test(text)) mdScore += 2;
    else if (/^#\s+\S/m.test(text)) mdScore += 2;
    if (/^\s*\|?.+\|.+\n\s*\|?\s*:?-{3,}:?\s*\|/m.test(text)) mdScore += 3; // MD table
    if (/^\s*[-*]\s+\[[ xX]\]\s+/m.test(text)) mdScore += 3; // Task list
    if (/\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(text)) mdScore += 2;
    if (/\*\*[^*\n]+\*\*/.test(text)) mdScore += 1;
    if (/^>\s+\S/m.test(text)) mdScore += 1;
    if (/^\s*[-*+]\s+\S/m.test(text) && lines.length >= 2) mdScore += 1;

    // Strong Markdown (e.g. doc with fenced SQL/JSON code blocks, tables, task lists, heading+body)
    // must win BEFORE SQL/Shell/Code so Markdown docs containing SQL snippets render as Markdown!
    if (mdScore >= 3) {
      return 'markdown';
    }

    // 5. SQL detection (strong query / DDL / DML statements)
    const hasSqlStrong =
      /\bSELECT\b[\s\S]+\bFROM\b/i.test(text) ||
      /\bINSERT\s+INTO\b/i.test(text) ||
      /\bUPDATE\s+[`"\w.]+\s+SET\b/i.test(text) ||
      /\bDELETE\s+FROM\b/i.test(text) ||
      /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i.test(text) ||
      /\bALTER\s+TABLE\b/i.test(text) ||
      /\bDROP\s+(?:TABLE|VIEW|INDEX|DATABASE)\b/i.test(text) ||
      /\bWITH\s+[`"\w]+\s+AS\s*\(/i.test(text);
    if (hasSqlStrong) {
      return 'sql';
    }

    // 6. Shell / CLI commands
    const shellCmdRe =
      /^\s*(?:\$\s+)?(?:curl|wget|git|npm|npx|yarn|pnpm|docker|docker-compose|kubectl|brew|sudo|export|chmod|chown|ssh|scp|rsync|netsh|powershell|xattr|tar|unzip|pip3?|python3?|node)\s+/i;
    const shellHits = nonEmpty.filter((l) => shellCmdRe.test(l)).length;
    if (shellHits >= 1 && (nonEmpty.length === 1 || shellHits / nonEmpty.length >= 0.45)) {
      return 'shell';
    }

    // 7. Source Code (JS/TS/Python/Go/Rust/HTML/CSS)
    let codeScore = 0;
    if (/\b(?:function|const|let|var|import|export|async|await|interface|type)\s+\w+/.test(text)) codeScore += 2;
    if (/\b(?:def|class|elif|lambda)\s+\w+/.test(text)) codeScore += 2;
    if (/\b(?:func|package|struct|impl|fn|pub\s+fn)\s+\w+/.test(text)) codeScore += 2;
    if (/=>\s*\{|\breturn\s+[^;]+;|console\.log\(|print\(/.test(text)) codeScore += 1;
    if (/<\/?[a-zA-Z][\w-]*(\s+[^>]*)?>/.test(text) && /<\/[a-zA-Z][\w-]*>/.test(text)) codeScore += 2;
    if (codeScore >= 2) {
      return 'code';
    }

    // 8. YAML detection (ignore # comments)
    const yamlCandidates = nonEmpty.filter((l) => !l.startsWith('#'));
    const yamlLines = yamlCandidates.filter((l) => /^[\w.-]+\s*:\s*(?:\S.*)?$/.test(l) || /^-\s+\S/.test(l)).length;
    if (yamlCandidates.length >= 2 && yamlLines / yamlCandidates.length >= 0.7 && !text.includes(';')) {
      return 'yaml';
    }

    // 9. Light Markdown (e.g. simple "# 标题\n正文" or "[link](https://...)")
    if (mdScore >= 2) {
      return 'markdown';
    }

    return 'text';
  }

  // ==================== SQL Highlighter & Formatter ====================

  const SQL_KEYWORDS = new Set([
    'SELECT', 'DISTINCT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'AS',
    'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'USING',
    'GROUP', 'BY', 'HAVING', 'ORDER', 'ASC', 'DESC', 'LIMIT', 'OFFSET', 'FETCH',
    'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'MERGE', 'REPLACE',
    'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'TABLE', 'VIEW', 'INDEX', 'DATABASE',
    'SCHEMA', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'UNIQUE', 'DEFAULT',
    'CONSTRAINT', 'CHECK', 'AUTO_INCREMENT', 'SERIAL', 'IF', 'EXISTS', 'CASCADE',
    'UNION', 'ALL', 'INTERSECT', 'EXCEPT', 'WITH', 'RECURSIVE', 'CASE', 'WHEN',
    'THEN', 'ELSE', 'END', 'BETWEEN', 'LIKE', 'ILIKE', 'REGEXP', 'TRUE', 'FALSE',
    'EXPLAIN', 'ANALYZE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'RETURNING',
    'OVER', 'PARTITION', 'WINDOW', 'ROWS', 'RANGE', 'INT', 'INTEGER', 'BIGINT',
    'VARCHAR', 'CHAR', 'TEXT', 'BOOLEAN', 'BOOL', 'DECIMAL', 'NUMERIC', 'FLOAT',
    'DOUBLE', 'DATE', 'TIME', 'DATETIME', 'TIMESTAMP', 'JSON', 'JSONB', 'UUID',
  ]);

  const SQL_FUNCS = new Set([
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'NULLIF', 'IFNULL', 'NVL',
    'CAST', 'CONVERT', 'CONCAT', 'SUBSTRING', 'SUBSTR', 'TRIM', 'LOWER', 'UPPER',
    'LENGTH', 'REPLACE', 'ROUND', 'FLOOR', 'CEIL', 'ABS', 'NOW', 'CURRENT_TIMESTAMP',
    'CURRENT_DATE', 'DATE_TRUNC', 'DATE_FORMAT', 'ROW_NUMBER', 'RANK', 'DENSE_RANK',
    'LAG', 'LEAD', 'JSON_EXTRACT', 'JSON_OBJECT', 'ARRAY_AGG', 'STRING_AGG',
  ]);

  // Single-pass SQL tokenizer (never modifies HTML tags!)
  const SQL_TOKEN_RE =
    /(--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\.|[^'\\])*'|"(?:""|\\.|[^"\\])*"|`(?:``|[^`])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  function highlightSql(sql) {
    const src = String(sql ?? '');
    let out = '';
    let last = 0;
    SQL_TOKEN_RE.lastIndex = 0;
    let m;

    while ((m = SQL_TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      last = m.index + tok.length;

      if (tok.startsWith('--') || tok.startsWith('/*')) {
        out += `<span class="tok-comment">${escapeHtml(tok)}</span>`;
      } else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
        out += `<span class="tok-string">${escapeHtml(tok)}</span>`;
      } else if (/^\d/.test(tok)) {
        out += `<span class="tok-number">${escapeHtml(tok)}</span>`;
      } else {
        const up = tok.toUpperCase();
        if (SQL_KEYWORDS.has(up)) {
          out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
        } else if (SQL_FUNCS.has(up)) {
          out += `<span class="tok-func">${escapeHtml(tok)}</span>`;
        } else {
          out += escapeHtml(tok);
        }
      }
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function formatSql(sql) {
    const src = String(sql ?? '').trim();
    if (!src) return '';

    // Preserve strings & comments as placeholders so formatting never corrupts literals
    const literals = [];
    const masked = src.replace(
      /(--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\.|[^'\\])*'|"(?:""|\\.|[^"\\])*"|`(?:``|[^`])*`)/g,
      (match) => {
        const idx = literals.length;
        literals.push(match);
        return `__WD_SQL_${idx}__`;
      }
    );

    // Collapse whitespace outside literals
    let s = masked.replace(/\s+/g, ' ').trim();

    // Uppercase known SQL keywords
    s = s.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (w) => {
      const up = w.toUpperCase();
      return SQL_KEYWORDS.has(up) || SQL_FUNCS.has(up) ? up : w;
    });

    // Major top-level clause breaks (single-pass longest-first so LEFT JOIN / UNION ALL never split)
    const majorClauses = [
      'UNION ALL',
      'UNION',
      'LEFT OUTER JOIN',
      'RIGHT OUTER JOIN',
      'FULL OUTER JOIN',
      'LEFT JOIN',
      'RIGHT JOIN',
      'INNER JOIN',
      'CROSS JOIN',
      'JOIN',
      'SELECT',
      'FROM',
      'WHERE',
      'GROUP BY',
      'HAVING',
      'ORDER BY',
      'LIMIT',
      'OFFSET',
      'VALUES',
      'SET',
      'RETURNING',
    ];

    const majorClauseRe = new RegExp(
      `[ \\t]+(${majorClauses.map((c) => c.replace(/ /g, '\\s+')).join('|')})\\b`,
      'g'
    );
    s = s.replace(majorClauseRe, '\n$1');

    // Indent AND / OR / ON cleanly under WHERE / JOIN
    s = s.replace(/[ \t]+(AND|OR)\b/g, '\n  $1');
    s = s.replace(/[ \t]+(ON)\b/g, '\n  $1');

    // Break comma-separated SELECT columns nicely when query has SELECT ... FROM
    s = s.replace(/(^|\n)SELECT\s+([\s\S]*?)(?=\nFROM\b|$)/g, (_m, lead, cols) => {
      const parts = cols.split(',').map((c) => c.trim()).filter(Boolean);
      if (parts.length <= 2) return `${lead}SELECT ${parts.join(', ')}`;
      return `${lead}SELECT\n  ${parts.join(',\n  ')}`;
    });

    // Semicolon statement separation
    s = s.replace(/;\s*/g, ';\n\n').trim();

    // Restore strings & comments
    return s.replace(/__WD_SQL_(\d+)__/g, (_m, i) => literals[Number(i)]);
  }

  // ==================== JSON Highlighter & Formatter ====================

  const JSON_TOKEN_RE =
    /("(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\btrue\b|\bfalse\b|\bnull\b)/g;

  function highlightJson(str) {
    const src = String(str ?? '');
    let out = '';
    let last = 0;
    JSON_TOKEN_RE.lastIndex = 0;
    let m;

    while ((m = JSON_TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      last = m.index + tok.length;

      if (tok.startsWith('"')) {
        const after = src.slice(last);
        const isKey = /^\s*:/.test(after);
        out += `<span class="${isKey ? 'tok-key' : 'tok-string'}">${escapeHtml(tok)}</span>`;
      } else if (tok === 'true' || tok === 'false' || tok === 'null') {
        out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
      } else {
        out += `<span class="tok-number">${escapeHtml(tok)}</span>`;
      }
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function formatJson(str) {
    const parsed = JSON.parse(String(str ?? ''));
    return JSON.stringify(parsed, null, 2);
  }

  // ==================== YAML / Shell / Generic Code Highlighters ====================

  function highlightYaml(str) {
    return String(str ?? '')
      .split(/\r?\n/)
      .map((line) => {
        if (/^\s*#/.test(line)) return `<span class="tok-comment">${escapeHtml(line)}</span>`;
        const kv = line.match(/^(\s*(?:-\s+)?)([\w.-]+)(\s*:\s*)(.*)$/);
        if (kv) {
          const [, indent, key, colon, val] = kv;
          let valHtml = escapeHtml(val);
          if (/^(?:true|false|null|~)$/i.test(val.trim())) {
            valHtml = `<span class="tok-keyword">${escapeHtml(val)}</span>`;
          } else if (/^-?\d+(?:\.\d+)?$/.test(val.trim())) {
            valHtml = `<span class="tok-number">${escapeHtml(val)}</span>`;
          } else if (val.trim()) {
            valHtml = `<span class="tok-string">${escapeHtml(val)}</span>`;
          }
          return `${escapeHtml(indent)}<span class="tok-key">${escapeHtml(key)}</span>${escapeHtml(colon)}${valHtml}`;
        }
        return escapeHtml(line);
      })
      .join('\n');
  }

  const SHELL_TOKEN_RE =
    /(#[^\r\n]*|'(?:[^']*)'|"(?:\\.|[^"\\])*"|\$[{(]?[A-Za-z_][A-Za-z0-9_]*[})]?|--?[A-Za-z0-9-]+|\b(?:sudo|export|if|then|else|elif|fi|for|do|done|while|in|echo|curl|git|npm|npx|docker|kubectl|brew|netsh|xattr|cd|ls|rm|mv|cp|mkdir|chmod|ssh|scp|cat|grep|sed|awk|find|tar)\b)/g;

  function highlightShell(str) {
    const src = String(str ?? '');
    let out = '';
    let last = 0;
    SHELL_TOKEN_RE.lastIndex = 0;
    let m;

    while ((m = SHELL_TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      last = m.index + tok.length;

      if (tok.startsWith('#')) out += `<span class="tok-comment">${escapeHtml(tok)}</span>`;
      else if (tok.startsWith("'") || tok.startsWith('"')) out += `<span class="tok-string">${escapeHtml(tok)}</span>`;
      else if (tok.startsWith('$')) out += `<span class="tok-key">${escapeHtml(tok)}</span>`;
      else if (tok.startsWith('-')) out += `<span class="tok-func">${escapeHtml(tok)}</span>`;
      else out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  const CODE_KEYWORDS = new Set([
    'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch',
    'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new', 'class',
    'extends', 'import', 'export', 'from', 'default', 'async', 'await', 'true', 'false',
    'null', 'undefined', 'this', 'typeof', 'instanceof', 'interface', 'type', 'enum',
    'def', 'elif', 'lambda', 'pass', 'with', 'as', 'yield', 'None', 'True', 'False',
    'func', 'package', 'struct', 'go', 'defer', 'pub', 'fn', 'impl', 'match', 'mut',
  ]);

  const CODE_TOKEN_RE =
    /(\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  function highlightCode(str) {
    const src = String(str ?? '');
    let out = '';
    let last = 0;
    CODE_TOKEN_RE.lastIndex = 0;
    let m;

    while ((m = CODE_TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      last = m.index + tok.length;

      if (tok.startsWith('//') || tok.startsWith('/*') || tok.startsWith('#')) {
        out += `<span class="tok-comment">${escapeHtml(tok)}</span>`;
      } else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
        out += `<span class="tok-string">${escapeHtml(tok)}</span>`;
      } else if (/^\d/.test(tok)) {
        out += `<span class="tok-number">${escapeHtml(tok)}</span>`;
      } else if (CODE_KEYWORDS.has(tok)) {
        out += `<span class="tok-keyword">${escapeHtml(tok)}</span>`;
      } else {
        out += escapeHtml(tok);
      }
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function highlightByLang(code, langHint) {
    const lang = String(langHint || '').trim().toLowerCase();
    if (lang === 'sql' || lang === 'mysql' || lang === 'postgres' || lang === 'postgresql' || lang === 'sqlite') {
      return highlightSql(code);
    }
    if (lang === 'json' || lang === 'jsonc') return highlightJson(code);
    if (lang === 'yaml' || lang === 'yml') return highlightYaml(code);
    if (lang === 'sh' || lang === 'bash' || lang === 'zsh' || lang === 'shell' || lang === 'powershell') {
      return highlightShell(code);
    }
    return highlightCode(code);
  }

  // ==================== XSS-Safe Markdown Renderer ====================

  function renderInlineMarkdown(rawLine) {
    // Extract inline code spans first so inner symbols are never formatted
    const codes = [];
    const withPlaceholders = String(rawLine ?? '').replace(/`([^`\n]+)`/g, (_m, inner) => {
      const idx = codes.length;
      codes.push(`<code>${escapeHtml(inner)}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    let safe = escapeHtml(withPlaceholders);

    // Safe Markdown links [label](https://...)
    safe = safe.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
      const cleanUrl = sanitizeHref(url.replace(/&amp;/g, '&'));
      if (!cleanUrl) return label;
      return `<a href="${escapeHtml(cleanUrl)}" data-external-url="${escapeHtml(cleanUrl)}">${label}</a>`;
    });

    // Bold, italic, strikethrough
    safe = safe.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    safe = safe.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    // Restore inline code
    return safe.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codes[Number(i)]);
  }

  function splitTableRow(line) {
    return line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  }

  function renderMarkdown(md) {
    const lines = String(md ?? '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // 1. Fenced code block ```lang
      const fenceMatch = line.match(/^```([\w-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++; // skip closing ```
        const rawCode = codeLines.join('\n');
        const highlighted = highlightByLang(rawCode, lang || detectFormat(rawCode));
        const langBadge = lang ? `<span class="md-code-lang">${escapeHtml(lang)}</span>` : '';
        out.push(`<div class="md-code-wrap">${langBadge}<pre class="code-block"><code>${highlighted}</code></pre></div>`);
        continue;
      }

      // 2. Empty line
      if (!line.trim()) {
        i++;
        continue;
      }

      // 3. Heading # .. ######
      const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        out.push(`<h${level}>${renderInlineMarkdown(hMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // 4. Horizontal rule
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push('<hr />');
        i++;
        continue;
      }

      // 5. Table (header + separator row)
      if (
        i + 1 < lines.length &&
        line.includes('|') &&
        /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
      ) {
        const headers = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const thHtml = headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join('');
        const bodyHtml = rows
          .map((r) => `<tr>${headers.map((_, ci) => `<td>${renderInlineMarkdown(r[ci] || '')}</td>`).join('')}</tr>`)
          .join('');
        out.push(`<div class="md-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
        continue;
      }

      // 6. Blockquote
      if (/^\s*>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${qLines.map(renderInlineMarkdown).join('<br />')}</blockquote>`);
        continue;
      }

      // 7. Unordered / Task list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '');
          const task = rawItem.match(/^\[([ xX])\]\s+(.*)$/);
          if (task) {
            const checked = task[1].toLowerCase() === 'x';
            items.push(`<li class="md-task ${checked ? 'checked' : ''}">${checked ? '☑' : '☐'} ${renderInlineMarkdown(task[2])}</li>`);
          } else {
            items.push(`<li>${renderInlineMarkdown(rawItem)}</li>`);
          }
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // 8. Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // 9. Paragraph (group consecutive plain lines)
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(?:```|#{1,6}\s|>\s?|\s*[-*+]\s+|\s*\d+\.\s+|\s*(?:---+|\*\*\*+|___+)\s*$)/.test(lines[i])
      ) {
        pLines.push(lines[i]);
        i++;
      }
      out.push(`<p>${pLines.map(renderInlineMarkdown).join('<br />')}</p>`);
    }

    return out.join('\n');
  }

  // ==================== Unified Render & Format Helpers ====================

  function extractUrls(text) {
    const matches = String(text || '').match(/https?:\/\/[^\s<>")]+/gi) || [];
    return Array.from(new Set(matches)).filter((u) => Boolean(sanitizeHref(u)));
  }

  function formatText(text, formatHint) {
    const fmt = formatHint && formatHint !== 'auto' ? formatHint : detectFormat(text);
    if (fmt === 'json') return { ok: true, format: 'json', text: formatJson(text) };
    if (fmt === 'sql') return { ok: true, format: 'sql', text: formatSql(text) };
    return { ok: false, format: fmt, text, reason: '当前格式暂不支持自动格式化（支持 SQL / JSON）' };
  }

  function renderPreview(text, formatHint = 'auto') {
    const format = formatHint && formatHint !== 'auto' && FORMAT_META[formatHint]
      ? formatHint
      : detectFormat(text);
    const meta = FORMAT_META[format] || FORMAT_META.text;
    const urls = extractUrls(text);

    if (format === 'markdown') {
      return {
        format,
        meta,
        urls,
        isRich: true,
        html: `<div class="md-preview">${renderMarkdown(text)}</div>`,
      };
    }

    if (format === 'url') {
      const linksHtml = String(text || '')
        .split(/\r?\n/)
        .map((line) => {
          const trimmed = line.trim();
          const clean = sanitizeHref(trimmed);
          if (clean) {
            return `<a class="url-link-line" href="${escapeHtml(clean)}" data-external-url="${escapeHtml(clean)}">${escapeHtml(clean)}</a>`;
          }
          return escapeHtml(line);
        })
        .join('\n');
      return {
        format,
        meta,
        urls,
        isRich: true,
        html: `<div class="url-preview">${linksHtml}</div>`,
      };
    }

    let codeHtml;
    if (format === 'sql') codeHtml = highlightSql(text);
    else if (format === 'json') codeHtml = highlightJson(text);
    else if (format === 'yaml') codeHtml = highlightYaml(text);
    else if (format === 'shell') codeHtml = highlightShell(text);
    else if (format === 'code') codeHtml = highlightCode(text);
    else codeHtml = escapeHtml(text);

    return {
      format,
      meta,
      urls,
      isRich: false,
      html: `<pre class="code-block"><code>${codeHtml}</code></pre>`,
    };
  }

  return {
    FORMAT_META,
    escapeHtml,
    detectFormat,
    formatSql,
    formatJson,
    formatText,
    highlightSql,
    highlightJson,
    highlightYaml,
    highlightShell,
    highlightCode,
    renderMarkdown,
    renderPreview,
    extractUrls,
  };
});
