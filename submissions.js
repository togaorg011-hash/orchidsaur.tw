/* 蘭獸網站：05「與獸同行」民眾投稿
   - 讀取：只抓「已核准」的投稿，顯示在與獸同行頁面
   - 送出：照片先在瀏覽器縮小，再連同文字送到網站自己的後台（/api/submit），一律「待審核」，
     由管理員在後台（orchidsaur.tw/admin）核准後才公開。
   - 搬家過渡期：如果網站還沒接上新後台（例如還在 GitHub Pages），會自動改用舊的 Supabase，
     等新後台確認正常、舊投稿搬完後，就可以把下面 OLD 那一段刪掉。 */
(function () {
  var MAX_SIDE = 1400, MAX_BYTES = 1150000;

  /* 把照片縮到最長邊 1400px 的 JPEG，檔案過大就降低品質 */
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), obj = window.URL.createObjectURL(file);
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, MAX_SIDE / Math.max(w, h));
        var c = document.createElement('canvas');
        c.width = Math.round(w * s); c.height = Math.round(h * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        window.URL.revokeObjectURL(obj);
        var q = 0.85;
        (function attempt() {
          c.toBlob(function (b) {
            if (!b) return reject(new Error('photo'));
            if (b.size > MAX_BYTES && q > 0.4) { q -= 0.15; return attempt(); }
            if (b.size > MAX_BYTES) return reject(new Error('photo-size'));
            resolve(b);
          }, 'image/jpeg', q);
        })();
      };
      img.onerror = function () { window.URL.revokeObjectURL(obj); reject(new Error('photo')); };
      img.src = obj;
    });
  }
  function blobToDataUrl(b) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('photo')); };
      fr.readAsDataURL(b);
    });
  }

  /* ===== 新後台 ===== */
  var apiReady = fetch('/api/submissions', { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('api ' + r.status); return r.json(); })
    .then(function (d) { return { ok: true, items: d.items || [] }; })
    .catch(function () { return { ok: false }; });

  function fetchApproved() {
    return apiReady.then(function (a) { return a.ok ? a.items : OLD.fetchApproved(); });
  }

  function submit(data) {
    return apiReady.then(function (a) {
      if (!a.ok) return OLD.submit(data);
      return shrink(data.file).then(blobToDataUrl).then(function (photo) {
        return fetch('/api/submit', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: data.title, nickname: data.nickname, location: data.location, story: data.story, photo: photo, consent: true, website: data.website || '', lang: data.lang || 'zh' })
        });
      }).then(function (r) {
        if (r.ok) return;
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (d.error === 'bad_photo' || d.error === 'photo_too_large') throw new Error('photo');
          throw new Error(d.error === 'rate_limited' ? 'rate' : 'save ' + r.status);
        });
      });
    });
  }

  /* ===== OLD：舊的 Supabase（只在新後台還沒接上時使用） ===== */
  var OLD = (function () {
    var URL_BASE = 'https://fcdovmbqawnwgbrwvyhe.supabase.co';
    var KEY = 'sb_publishable_QxJVNBjZXRV9mRH12vqnGw_2k48rOjy';   /* 公開用的金鑰，不是祕密金鑰 */
    var BUCKET = 'submission-photos';
    function headers(extra) { var h = { apikey: KEY, Authorization: 'Bearer ' + KEY }; for (var k in extra) h[k] = extra[k]; return h; }
    function photoUrl(path) { return URL_BASE + '/storage/v1/object/public/' + BUCKET + '/' + encodeURIComponent(path); }
    function uuid() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
    return {
      fetchApproved: function () {
        var q = '/rest/v1/submissions?select=id,created_at,title,nickname,location,story,photo_path&status=eq.approved&order=created_at.asc&limit=500';
        return fetch(URL_BASE + q, { headers: headers() })
          .then(function (r) { if (!r.ok) throw new Error('read ' + r.status); return r.json(); })
          .then(function (rows) { return rows.map(function (r) { r.photo_url = photoUrl(r.photo_path); return r; }); });
      },
      submit: function (data) {
        var path = uuid() + '.jpg';
        return shrink(data.file).then(function (blob) {
          return fetch(URL_BASE + '/storage/v1/object/' + BUCKET + '/' + path, { method: 'POST', headers: headers({ 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }), body: blob });
        }).then(function (r) {
          if (!r.ok) throw new Error('upload ' + r.status);
          return fetch(URL_BASE + '/rest/v1/submissions', {
            method: 'POST', headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
            body: JSON.stringify({ title: data.title, nickname: data.nickname, location: data.location, story: data.story, photo_path: path, consent: true, status: 'pending' })
          });
        }).then(function (r) { if (!r.ok) throw new Error('save ' + r.status); });
      }
    };
  })();

  window.orchidSB = { fetchApproved: fetchApproved, submit: submit };
})();
