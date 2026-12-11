/* 蘭獸網站：內容載入器
   把 content/ 資料夾裡的 JSON 內容檔讀進來，顯示在 01 起源傳說、03 冒險足跡、04 生態圖鑑。
   （02 天賦鑑定的題目在 content/personality.json，由 index.html 自己讀取）
   一般更新內容用後台（orchidsaur.tw/admin）修改；後台存過的內容會優先使用，
   content/*.json 是最初的內容，也是後台還沒改過時的備用版本。 */
(function () {
  var FILES = { origin: 'origin', journey: 'journey', science: 'science' };
  var LANGS = ['zh', 'en', 'ja'];

  /* 取得指定語言的文字；該語言沒填的話，先用中文頂替 */
  function pick(obj, lang) {
    if (obj == null) return '';
    if (typeof obj === 'string') return obj;
    return (obj[lang] && String(obj[lang]).trim()) ? obj[lang] : (obj.zh || '');
  }

  /* 內文小寫法（Markdown）轉成網頁：### 小標、- 清單、1. 編號清單、> 引言、**粗體**、*斜體*、[文字](網址) */
  function escHtml(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function inline(t) {
    return escHtml(t)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/\*(.+?)\*/g, '<i>$1</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\[([^\]]+)\]\((#[\w-]+)\)/g, '<a href="$2">$1</a>');   /* 站內連結，例如 [去測驗](#test) */
  }
  function md(src) {
    if (!src) return '';
    var blocks = String(src).replace(/\r\n?/g, '\n').split(/\n{2,}/), out = [];
    blocks.forEach(function (b) {
      b = b.trim(); if (!b) return;
      var lines = b.split('\n');
      if (/^###\s+/.test(b)) {
        out.push('<h3>' + inline(b.replace(/^###\s+/, '')) + '</h3>');
      } else if (lines.every(function (l) { return /^>\s?/.test(l); })) {
        out.push('<blockquote>' + inline(lines.map(function (l) { return l.replace(/^>\s?/, ''); }).join('<br>')) + '</blockquote>');
      } else if (lines.every(function (l) { return /^-\s+/.test(l); })) {
        out.push('<ul>' + lines.map(function (l) { return '<li>' + inline(l.replace(/^-\s+/, '')) + '</li>'; }).join('') + '</ul>');
      } else if (lines.every(function (l) { return /^\d+\.\s+/.test(l); })) {
        out.push('<ol>' + lines.map(function (l) { return '<li>' + inline(l.replace(/^\d+\.\s+/, '')) + '</li>'; }).join('') + '</ol>');
      } else {
        out.push('<p>' + inline(lines.join('<br>')) + '</p>');
      }
    });
    return out.join('\n');
  }
  window.orchidMd = md;

  function buildItems(list, lang) {
    return list.map(function (it) {
      var photos = (it.photos || []).map(function (p) {
        return { src: escHtml(p.src), cap: escHtml(pick(p.caption, lang)), focus: escHtml(p.focus || ''), ai: !!p.ai };
      });
      return [escHtml(pick(it.title, lang)), escHtml(pick(it.summary, lang)), md(pick(it.body, lang)), escHtml(it.date || ''), photos, it.lat == null ? null : it.lat, it.lng == null ? null : it.lng];
    });
  }

  /* 04 與獸同行：把「已核准」的民眾投稿轉成卡片（文字一律先跳脫，避免被塞入網頁語法） */
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var BY = { zh: '投稿人', en: 'Submitted by', ja: '投稿者' };
  function buildStory(rows, lang) {
    return rows.map(function (r) {
      var story = String(r.story || '');
      var summary = story.length > 70 ? story.slice(0, 70) + '…' : story;
      var body = '<p><b>' + BY[lang] + '：' + esc(r.nickname) + '</b></p>' + story.replace(/\r\n?/g, '\n').split(/\n+/).filter(Boolean).map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');
      return [esc(r.title || r.location), esc(summary), body, String(r.created_at || '').slice(0, 10), [{ src: r.photo_url, cap: '', focus: '' }], null, null, r.location || ''];
    });
  }
  function loadSubmissions() {
    if (!window.orchidSB) return Promise.resolve([]);
    return window.orchidSB.fetchApproved().catch(function (e) { console.warn('投稿載入失敗', e); return []; });
  }

  /* 後台改過的內容存在資料庫（/api/content）；還沒改過的區塊，用 content/ 資料夾裡的 JSON */
  var apiContent = fetch('/api/content', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { return (d && d.content) || {}; })
    .catch(function () { return {}; });
  function getContent(key) {
    return apiContent.then(function (c) {
      if (c[key]) return c[key];
      return fetch('content/' + key + '.json', { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('content/' + key + '.json ' + r.status);
        return r.json();
      });
    });
  }
  window.orchidContent = getContent;

  function loadQuiz() {
    return getContent('quiz').catch(function () { return []; });
  }

  /* 瀏覽統計：只送「目前語言」，不送任何個人資料 */
  function sendStat(path, lang) {
    try {
      fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: lang }), keepalive: true }).catch(function () {});
    } catch (e) {}
  }
  window.orchidStat = sendStat;
  setTimeout(function () { sendStat('hit', window.currentLangForStats ? window.currentLangForStats() : 'zh'); }, 800);

  function load() {
    var keys = Object.keys(FILES);
    return Promise.all([loadQuiz(), loadSubmissions()]).then(function (r) { window.orchidQuiz = r[0]; window.orchidStoryRows = r[1]; }).then(function () { return Promise.all(keys.map(function (k) {
      return getContent(k);
    })); }).then(function (res) {
      keys.forEach(function (k, n) {
        window.orchidData = window.orchidData || {};
        window.orchidData[k] = res[n];
        LANGS.forEach(function (lang) { sectionsData[lang][k].items = buildItems(res[n], lang); });
      });
      LANGS.forEach(function (lang) { sectionsData[lang].story.items = buildStory(window.orchidStoryRows || [], lang); });
      renderUI();
      if (location.hash && document.getElementById(location.hash.slice(1))) go(location.hash.slice(1), false);
    }).catch(function (e) {
      console.error('內容載入失敗', e);
      var m = document.createElement('div');
      m.style.cssText = 'position:fixed;left:0;right:0;bottom:0;background:#7a2b2b;color:#fff;padding:10px 16px;font-size:14px;z-index:9998;text-align:center';
      m.textContent = '內容載入失敗，請重新整理頁面。（' + e.message + '）';
      document.body.appendChild(m);
    });
  }
  load();
})();
