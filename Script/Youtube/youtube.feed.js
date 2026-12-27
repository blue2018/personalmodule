// YouTube 首页/搜索/推荐区：移除广告卡片、Shorts 卡片与商品栏（2026-12-27）
// 独立小脚本：不读写存储、不联网、不打日志；只解析通向卡片列表的数据，其余原样保留。
// 漏网广告的布局名加到 AD，Shorts 布局名加到 SHORTS。
(function () {
  var SECTION_LIST = 49399797, ITEM_SECTION = 50195462, SHELF = 51845067, ELEMENT = 153515154;
  var AD = /(inline_injection_entrypoint_layout|video_display_(full|button_group|carousel)\w*layout|(square|portrait)_image_layout|landscape_image_wide_button_layout|carousel_footered_layout|text_image_button_layout|ads_video_with_context|_ad_with|carousel_ad|text_search_ad|hero_promo_image|statement_banner|primetime_promo|brand_video_shelf|watch_metadata_app_promo|shopping_description_shelf)\w*\.eml|\/pagead\/|aboutthisad|googleadservices\.com/;
  var SHORTS = /(inline_shorts|shorts_(shelf|grid|video_cell|lockup|vertical|carousel))\w*\.eml/;

  function filter(b, hideShorts) {
    var str = "", pos = 0, marks = [], k;
    for (k = 0; k < b.length; k += 8192) str += String.fromCharCode.apply(null, b.subarray(k, k + 8192));

    function encode(v) {
      var out = [];
      for (; v >= 128; v = Math.floor(v / 128)) out.push((v % 128) | 128);
      out.push(v);
      return out;
    }
    // 记录列表/元素字段出现的位置（原生 indexOf，很快），没有它们的分支不必解析
    [SECTION_LIST, ITEM_SECTION, SHELF, ELEMENT].forEach(function (no) {
      var tag = String.fromCharCode.apply(null, encode(no * 8 + 2));
      for (var i = str.indexOf(tag); i >= 0; i = str.indexOf(tag, i + 1)) marks.push(i);
    });
    if (!marks.length) return null;
    marks.sort(function (x, y) { return x - y; });
    function marked(s, e) {
      var lo = 0, hi = marks.length;
      while (lo < hi) { var m = (lo + hi) >> 1; if (marks[m] < s) lo = m + 1; else hi = m; }
      return lo < marks.length && marks[lo] < e;
    }
    function varint(end) {
      var v = 0, m = 1;
      for (var n = 0; n < 10 && pos < end; n++, m *= 128) {
        var c = b[pos++];
        v += (c & 127) * m;
        if (c < 128) return v;
      }
      return -1;
    }
    function parse(s, e) {
      var out = [];
      pos = s;
      while (pos < e) {
        var start = pos, tag = varint(e), no = Math.floor(tag / 8), wt = tag % 8, ds = pos, de, len;
        if (tag < 0 || !no) return null;
        if (wt === 0) { if (varint(e) < 0) return null; de = pos; }
        else if (wt === 1) de = ds + 8;
        else if (wt === 5) de = ds + 4;
        else if (wt === 2) { len = varint(e); if (len < 0) return null; ds = pos; de = ds + len; }
        else return null;
        if (de > e) return null;
        out.push({ no: no, wt: wt, s: start, ds: ds, de: de });
        pos = de;
      }
      return out;
    }
    function has(f, numbers) {
      var fields = marked(f.ds, f.de) && parse(f.ds, f.de);
      return !!fields && fields.some(function (x) { return x.wt === 2 && numbers.indexOf(x.no) >= 0; });
    }

    function join(parts) {
      var size = 0, p = 0, j;
      for (j = 0; j < parts.length; j++) size += parts[j].length;
      var out = new Uint8Array(size);
      for (j = 0; j < parts.length; j++) { out.set(parts[j], p); p += parts[j].length; }
      return out;
    }
    // 播放页视频卡片下挂的商品栏：卡片模型 232954548 的字段 33（内容）和 34（折叠状态）
    var LOCKUP = 232954548, lockupTag = String.fromCharCode.apply(null, encode(LOCKUP * 8 + 2));
    var SHOP = new RegExp("shopping|styled_product_carousel|" + unescape(encodeURIComponent("件商品")));
    function cutShelf(s, e, isModel, depth) {
      var fields = depth < 10 && parse(s, e);
      if (!fields) return null;
      if (isModel && !fields.some(function (f) { return f.no === 33 && f.wt === 2 && SHOP.test(str.slice(f.ds, f.de)); })) return null;
      var parts = [], changed = false;
      fields.forEach(function (f) {
        if (isModel && (f.no === 33 || f.no === 34)) { changed = true; return; }
        var child = !isModel && f.wt === 2 && (f.no === LOCKUP || str.slice(f.ds, f.de).indexOf(lockupTag) >= 0) &&
          cutShelf(f.ds, f.de, f.no === LOCKUP, depth + 1);
        if (child) { changed = true; parts.push(encode(f.no * 8 + 2), encode(child.length), child); }
        else parts.push(b.subarray(f.s, f.de));
      });
      return changed ? join(parts) : null;
    }

    // 返回 { data: 改写后的内容（null 表示没改）, emptied: 列表是否被删空 }
    function walk(s, e, parentNo, depth) {
      var res = { data: null, emptied: false };
      var fields = depth < 24 && parse(s, e);
      if (!fields) return res;
      var inList = parentNo === SECTION_LIST || parentNo === ITEM_SECTION;
      var count = {};
      fields.forEach(function (f) {
        if (f.wt === 2 && has(f, [ELEMENT])) count[f.no] = (count[f.no] || 0) + 1;
      });
      var parts = [], changed = false, dropped = false, items = 0, removed = 0, rest = 0;
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i], child = null, isItem = false;
        if (f.wt === 2) {
          isItem = (inList && (f.no === 1 || f.no === 32)) || count[f.no] >= 2;
          var isSection = false;
          if (isItem) {
            items++;
            isSection = has(f, [SECTION_LIST, ITEM_SECTION, SHELF]);
            var t = str.slice(f.ds, f.de);
            if ((!isSection && (AD.test(t) || (hideShorts && SHORTS.test(t)))) ||
                (dropped && t.length < 3000 && t.indexOf("cell_divider") >= 0)) {
              changed = dropped = true; removed++; continue;
            }
            if (!isSection && t.indexOf(lockupTag) >= 0) {
              var cut = cutShelf(f.ds, f.de, false, 0);
              if (cut) child = { data: cut, emptied: false };
            }
          }
          if ((!isItem || isSection) && (f.no === SECTION_LIST || f.no === ITEM_SECTION || marked(f.ds, f.de)))
            child = walk(f.ds, f.de, f.no, depth + 1);
        }
        if (isItem) dropped = false;
        else rest += f.de - f.s;
        if (child && child.emptied) {
          if (isItem) { changed = dropped = true; removed++; continue; }
          res.emptied = true;
        }
        if (child && child.data) {
          changed = true;
          parts.push(encode(f.no * 8 + 2), encode(child.data.length), child.data);
        } else parts.push(b.subarray(f.s, f.de));
      }
      if (items && removed === items && rest < 500) res.emptied = true;
      if (changed) res.data = join(parts);
      return res;
    }
    return walk(0, b.length, 0, 0).data;
  }

  var out = null;
  try {
    var body = $response.body || $response.bodyBytes;
    if (body) out = filter(body instanceof Uint8Array ? body : new Uint8Array(body), String($argument) !== "false");
  } catch (e) {
    console.log("[YTFeed] 出错，已放行原始数据: " + e);
  }
  $done(out ? { body: out } : {});
})();
