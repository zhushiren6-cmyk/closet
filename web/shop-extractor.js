// Universal shopping page order/product extractor.
// Classic script (no import/export) so Android WebView.evaluateJavascript, browser bookmarklets,
// and Node vm tests can all execute it directly.
(function (root) {
  'use strict';

  var PLATFORM_RULES = [
    [/(?:^|\.)(?:taobao\.com|tb\.cn)$/i, '淘宝'],
    [/(?:^|\.)tmall\.com$/i, '天猫'],
    [/(?:^|\.)(?:jd\.com|jd\.hk|3\.cn)$/i, '京东'],
    [/(?:^|\.)(?:yangkeduo\.com|pinduoduo\.com)$/i, '拼多多'],
    [/(?:^|\.)(?:douyin\.com|jinritemai\.com)$/i, '抖音'],
    [/(?:^|\.)vip\.com$/i, '唯品会'],
    [/(?:^|\.)(?:dewu\.com|poizon\.com)$/i, '得物'],
    [/(?:^|\.)(?:xiaohongshu\.com|xhslink\.com)$/i, '小红书'],
    [/(?:^|\.)amazon\.[a-z.]+$/i, '亚马逊'],
    [/(?:^|\.)uniqlo\.[a-z.]+$/i, '优衣库'],
    [/(?:^|\.)zara\.[a-z.]+$/i, 'ZARA'],
    [/(?:^|\.)shein\.[a-z.]+$/i, 'SHEIN'],
    [/(?:^|\.)farfetch\.[a-z.]+$/i, 'Farfetch'],
  ];

  function detectPlatform(url) {
    var raw = String(url || '').trim();
    if (raw && !/^[a-z]+:\/\//i.test(raw) && /^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(raw)) {
      raw = 'https://' + raw;
    }
    var host = '';
    try {
      host = new URL(raw, 'https://example.com').hostname.toLowerCase();
    } catch (_) {
      var m = raw.match(/https?:\/\/([^/:?#]+)/i);
      host = m ? m[1].toLowerCase() : '';
    }
    if (!host || host === 'example.com') return '购物平台';
    for (var i = 0; i < PLATFORM_RULES.length; i++) {
      if (PLATFORM_RULES[i][0].test(host)) return PLATFORM_RULES[i][1];
    }
    var cleaned = host.replace(/^(?:www|m|mobile|h5|wap|shop|order|buyertrade)\./i, '');
    var parts = cleaned.split('.');
    return parts.length >= 2 ? parts[0] : cleaned || '购物平台';
  }

  function resolveUrl(raw, baseUrl) {
    var s = String(raw || '').trim();
    if (!s || /^(?:about:blank|javascript:|mailto:|tel:)/i.test(s)) return '';
    if (s.indexOf('//') === 0) s = 'https:' + s;
    if (/^data:image\//i.test(s)) return s;
    try {
      var u = baseUrl ? new URL(s, baseUrl) : new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (_) {
      return /^https?:\/\//i.test(s) ? s : '';
    }
  }

  function upgradeImgUrl(raw, baseUrl) {
    var url = resolveUrl(raw, baseUrl);
    if (!url || /^data:/i.test(url)) return url;
    var out = url;
    if (/alicdn\.com|taobaocdn\.com/i.test(out)) {
      out = out.replace(
        /(\.(?:jpe?g|png|webp|avif))(?:_\d+x\d+[^/?#]*|_sum\.jpe?g[^/?#]*|_q\d+\.jpe?g[^/?#]*|_\.webp)+(?=$|[?#])/i,
        '$1'
      );
      out = out.replace(/(?:_\d+x\d+[^/?#]*|_sum\.jpe?g[^/?#]*|_q\d+\.jpe?g[^/?#]*)(?=$|[?#])/i, '');
    } else if (/360buyimg\.com/i.test(out)) {
      out = out.replace(/\/n\d+\/(?:s\d+x\d+_)?jfs\//i, '/n1/jfs/');
    } else if (/pddpic\.com|yangkeduo\.com/i.test(out)) {
      out = out.replace(/(imageView2\/2\/w\/)\d+/i, '$1480');
    } else if (/ecombdimg\.com|byteimg\.com/i.test(out)) {
      out = out.replace(/:(\d+):(\d+)(?=[^\d]|$)/, function (m, w, h) {
        return Number(w) < 400 || Number(h) < 400 ? ':480:480' : m;
      });
    } else if (/media-amazon\.com|ssl-images-amazon\.com/i.test(out)) {
      out = out.replace(/\._[A-Z0-9,_]+_\./, '._AC_SL500_.');
    }
    return out;
  }

  var REC_ATTR_RE = /recommend|guess[-_]?like|may[-_]?like|related|similar|hot[-_]?sale|footer|nav|sidebar/i;
  var REC_HEAD_RE = /(?:猜你喜欢|为你推荐|看了又看|热销推荐|大家都在买|推荐商品|相似商品|你可能还喜欢|猜你还喜欢|热门榜单|广告)/;

  function attrStr(el) {
    if (!el) return '';
    var cls = typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '';
    var id = el.id || '';
    var aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
    var spm = (el.getAttribute && el.getAttribute('data-spm')) || '';
    return id + ' ' + cls + ' ' + aria + ' ' + spm;
  }

  function hasRecHeading(container) {
    if (!container || !container.children) return false;
    for (var j = 0; j < container.children.length && j < 4; j++) {
      var ch = container.children[j];
      var cls = typeof ch.className === 'string' ? ch.className : '';
      var tag = String(ch.tagName || '').toUpperCase();
      if (/^(?:H[1-6]|HEADER)$/.test(tag) || /title|header|head|caption|label/i.test(cls)) {
        var ct = String(ch.textContent || '').trim();
        if (ct.length <= 28 && REC_HEAD_RE.test(ct)) return true;
      }
    }
    return false;
  }

  function isRecZone(el) {
    var cur = el;
    for (var depth = 0; cur && depth < 8; depth++) {
      var tag = String(cur.tagName || '').toUpperCase();
      if (tag === 'BODY' || tag === 'HTML') break;
      if (tag === 'NAV' || tag === 'FOOTER') return true;
      if (REC_ATTR_RE.test(attrStr(cur))) return true;
      if (depth >= 1 && hasRecHeading(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  var BAD_IMG_RE = /(?:avatar|headimg|icon|logo|badge|tag|sprite|arrow|loading|placeholder|qrcode|blank\.gif|spacer|1x1|star|rating|coupon|redpacket|alipay|wechat|weixin|kefu|service)/i;

  function isBadImgUrl(url) {
    if (!url) return true;
    if (/^(?:about:blank|javascript:)/i.test(url)) return true;
    if (/^data:image\/(?:gif|svg)/i.test(url)) return true;
    if (!/^data:image\//i.test(url) && BAD_IMG_RE.test(url)) return true;
    return false;
  }

  function pickElementImgUrl(el, baseUrl, win) {
    var tag = String(el.tagName || '').toUpperCase();
    var candidates = [];
    if (tag === 'IMG') {
      candidates.push(
        el.currentSrc,
        el.getAttribute && el.getAttribute('src'),
        el.getAttribute && el.getAttribute('data-src'),
        el.getAttribute && el.getAttribute('data-original'),
        el.getAttribute && el.getAttribute('data-lazy-img'),
        el.getAttribute && el.getAttribute('data-ks-lazyload'),
        el.getAttribute && el.getAttribute('data-img'),
        el.getAttribute && el.getAttribute('lazy-src'),
        el.src
      );
    } else {
      var bg = (el.style && el.style.backgroundImage) || '';
      if (!bg && win && typeof win.getComputedStyle === 'function') {
        try { bg = win.getComputedStyle(el).backgroundImage || ''; } catch (_) {}
      }
      if (bg && bg !== 'none') {
        var m = bg.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/i);
        if (m) candidates.push(m[1]);
      }
      if (el.getAttribute) {
        candidates.push(el.getAttribute('data-src'), el.getAttribute('data-original'), el.getAttribute('data-bg'));
      }
    }
    for (var i = 0; i < candidates.length; i++) {
      var resolved = resolveUrl(candidates[i], baseUrl);
      if (resolved && !isBadImgUrl(resolved)) return resolved;
    }
    return '';
  }

  function checkImgDimensions(el) {
    var w = 0, h = 0;
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        var rect = el.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          w = rect.width;
          h = rect.height;
        }
      } catch (_) {}
    }
    if (!w || !h) {
      var aw = Number((el.getAttribute && el.getAttribute('width')) || el.width || 0);
      var ah = Number((el.getAttribute && el.getAttribute('height')) || el.height || 0);
      if (aw > 0 && ah > 0) {
        w = aw;
        h = ah;
      } else if (el.naturalWidth > 0 && el.naturalHeight > 0) {
        w = el.naturalWidth;
        h = el.naturalHeight;
      }
    }
    if (!w || !h) return true; // Synthetic DOM without layout dimensions
    if (w < 42 || h < 42) return false;
    var ratio = w / h;
    if (ratio > 2.6 || ratio < 0.38) return false;
    if (w > 600 && h < 200) return false;
    return true;
  }

  var CHROME_EXACT_RE = /^(?:再次购买|查看物流|确认收货|申请售后|退换|退款|去评价|评价|追评|卖了换钱|加入购物车|联系卖家|联系客服|延长收货|开发票|发票|删除订单|去付款|取消订单|找相似|七天无理由|退货宝|运费险|极速退款|官方立减|先用后付|包邮|假一赔四|正品保障|已签收|交易成功|交易关闭|已完成|待收货|待发货|待评价|待付款|共\d+件|[x×]\s*\d+|实付款|实付|订单详情|更多)$/i;
  var SHOP_NAME_RE = /(?:旗舰店|专卖店|官方店|自营店|工作室)$/;
  var GARMENT_HINT_RE = /(?:衣|衫|裤|裙|外套|大衣|风衣|卫衣|毛衣|针织|西装|夹克|羽绒|马甲|鞋|靴|包|帽|围巾|丝巾|项链|手链|手镯|耳环|耳钉|戒指|眼镜|墨镜|腰带|袜|穿搭|t恤|衬衫|连衣裙|半身裙)/i;
  var PRICE_RE = /[¥￥$]\s*(\d{1,6}(?:\.\d{1,2})?)/g;
  var DATE_RE = /(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/;
  var ORDER_ID_RE = /(?:订单[号编]|Order\s*#?|编号)\s*[:：#]?\s*([A-Za-z0-9-]{8,36})/i;
  var COUPON_PREFIX_RE = /(?:满|减|券|立减|优惠|省|原价)\s*$/;

  function normSpace(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function isChromeText(s) {
    if (!s) return true;
    if (CHROME_EXACT_RE.test(s)) return true;
    if (s.length <= 20 && SHOP_NAME_RE.test(s) && !GARMENT_HINT_RE.test(s)) return true;
    return false;
  }

  function cleanSegmentText(s) {
    return normSpace(s);
  }

  function collectSegments(rootEl) {
    var segs = [];
    var seen = Object.create(null);
    function pushSeg(txt, el) {
      var s = cleanSegmentText(txt);
      if (!s || isChromeText(s)) return;
      var k = s + '::' + (el ? attrStr(el) : '');
      if (seen[k]) return;
      seen[k] = true;
      segs.push({ text: s, el: el });
    }
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        var t = cleanSegmentText(node.nodeValue);
        if (t && !isChromeText(t)) pushSeg(t, node.parentElement);
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = String(node.tagName || '').toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG') return;
      if (tag === 'BUTTON' && isChromeText(cleanSegmentText(node.textContent))) return;
      var cls = attrStr(node);
      if (/title|name|goods-name|product-name|sku|spec|attr|prop/i.test(cls)) {
        var directText = cleanSegmentText(node.textContent);
        if (directText && directText.length <= 160 && !isChromeText(directText)) {
          // If this element has no child blocks with different roles, capture as a cohesive segment too
          pushSeg(directText, node);
        }
      }
      var kids = node.childNodes || [];
      for (var i = 0; i < kids.length; i++) walk(kids[i]);
    }
    walk(rootEl);
    return segs;
  }

  function extractPrice(text, allowBareLabel) {
    if (!text) return null;
    var m;
    PRICE_RE.lastIndex = 0;
    var best = null;
    while ((m = PRICE_RE.exec(text)) !== null) {
      var prefix = text.slice(Math.max(0, m.index - 6), m.index);
      if (COUPON_PREFIX_RE.test(prefix)) continue;
      var val = parseFloat(m[1]);
      if (Number.isFinite(val) && val > 0 && val < 1000000) {
        if (/实付|合计|总价|应付/.test(prefix)) return val;
        if (best === null) best = val;
      }
    }
    if (best !== null) return best;
    if (allowBareLabel) {
      var bm = text.match(/实付(?:款)?\s*[:：]?\s*[¥￥$]?\s*(\d{1,6}(?:\.\d{1,2})?)/);
      if (bm) {
        var bv = parseFloat(bm[1]);
        if (Number.isFinite(bv) && bv > 0) return bv;
      }
    }
    return null;
  }

  function extractDate(text) {
    if (!text) return '';
    var m = text.match(DATE_RE);
    if (!m) return '';
    var y = m[1], mo = m[2].padStart(2, '0'), d = m[3].padStart(2, '0');
    return y + '-' + mo + '-' + d;
  }

  function extractOrderId(text) {
    if (!text) return '';
    var m = text.match(ORDER_ID_RE);
    return m ? m[1] : '';
  }

  function pickBestUrl(itemCard, imgEl, baseUrl) {
    var anchors = itemCard && itemCard.querySelectorAll ? Array.from(itemCard.querySelectorAll('a[href]')) : [];
    var cur = imgEl;
    while (cur && cur !== itemCard) {
      if (String(cur.tagName || '').toUpperCase() === 'A' && cur.getAttribute('href')) {
        if (anchors.indexOf(cur) < 0) anchors.unshift(cur);
        break;
      }
      cur = cur.parentElement;
    }
    var bestUrl = '', bestScore = -1;
    for (var i = 0; i < anchors.length; i++) {
      var href = resolveUrl(anchors[i].getAttribute('href'), baseUrl);
      if (!href) continue;
      var score = 1;
      if (/(?:item|detail|goods|sku|product|\/dp\/|id=|goods_id=|spu)/i.test(href)) score += 5;
      if (/shop|store|seller|logistics|rate|comment|refund/i.test(href)) score -= 2;
      if (score > bestScore) { bestScore = score; bestUrl = href; }
    }
    return bestUrl;
  }

  function isLikelySku(text) {
    if (!text) return false;
    if (/^(?:颜色|尺码|规格|款式|分类|型号)\s*[:：]/.test(text)) return true;
    if (/[;；/]/.test(text) && /(?:黑|白|灰|米|卡其|驼|棕|蓝|绿|红|粉|黄|橙|紫|均码|XS|S|M|L|XL|XXL|\d{2,3}(?:码|cm)?)/i.test(text)) return true;
    if (/^(?:均码|XS|S|M|L|XL|2XL|3XL|\d{2}码)$/i.test(text)) return true;
    return false;
  }

  function isNoiseLine(text) {
    if (!text || text.length < 2) return true;
    if (/^[¥￥$\d.,\s]+$/.test(text)) return true;
    if (/^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}/.test(text) && text.length <= 24) return true;
    if (/^(?:订单[号编]|Order\s*#?)/i.test(text)) return true;
    return false;
  }

  function extractCardFields(itemCard, orderBox, siblingCount, imgEl, rawImgUrl, baseUrl, platform) {
    var segs = collectSegments(itemCard);
    var cardText = normSpace(itemCard.textContent || '');
    var orderText = orderBox ? normSpace(orderBox.textContent || '') : '';

    // 1. rawTitle
    var rawTitle = '';
    for (var i = 0; i < segs.length; i++) {
      var cls = attrStr(segs[i].el);
      if (/(?:title|name|goods-name|product-name)/i.test(cls) && !/(?:shop|store|seller|nick|sku|spec|attr)/i.test(cls)) {
        var t = segs[i].text;
        if (t.length >= 4 && t.length <= 140 && !isNoiseLine(t) && !isLikelySku(t)) {
          rawTitle = t;
          break;
        }
      }
    }
    if (!rawTitle) {
      var longest = '';
      for (var j = 0; j < segs.length; j++) {
        var cand = segs[j].text;
        if (cand.length < 4 || cand.length > 140) continue;
        if (isNoiseLine(cand) || isLikelySku(cand)) continue;
        if (cand.length > longest.length) longest = cand;
      }
      rawTitle = longest;
    }
    if (!rawTitle && imgEl && imgEl.getAttribute) {
      var alt = normSpace(imgEl.getAttribute('alt') || '');
      if (alt.length >= 4 && !isChromeText(alt)) rawTitle = alt;
    }

    // 2. sku
    var sku = '';
    for (var k = 0; k < segs.length; k++) {
      var sCls = attrStr(segs[k].el);
      var sTxt = segs[k].text;
      if (sTxt === rawTitle || isNoiseLine(sTxt)) continue;
      if (/(?:sku|spec|attr|prop|sub)/i.test(sCls) && sTxt.length >= 1 && sTxt.length <= 80) {
        sku = sTxt;
        break;
      }
      if (!sku && isLikelySku(sTxt) && sTxt.length <= 80) {
        sku = sTxt;
      }
    }

    // 3. price
    var price = extractPrice(cardText, false);
    if (price === null && orderBox && siblingCount === 1) {
      price = extractPrice(orderText, true);
    }

    // 4. boughtAt & orderId
    var boughtAt = extractDate(cardText) || extractDate(orderText);
    var orderId = extractOrderId(cardText) || extractOrderId(orderText);

    // 5. url & image
    var url = pickBestUrl(itemCard, imgEl, baseUrl);
    var imgFallback = rawImgUrl;
    var imgUrl = upgradeImgUrl(rawImgUrl, baseUrl);

    return {
      platform: platform,
      rawTitle: rawTitle,
      sku: sku,
      price: price,
      boughtAt: boughtAt,
      orderId: orderId,
      url: url,
      imgUrl: imgUrl,
      imgFallback: imgFallback,
    };
  }

  function countContained(container, nodes) {
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      if (container === nodes[i] || (container.contains && container.contains(nodes[i]))) count++;
    }
    return count;
  }

  function extractSingleProduct(doc, baseUrl, platform, win) {
    var title = '', img = '', price = null;
    // 1. JSON-LD
    var scripts = doc.querySelectorAll ? doc.querySelectorAll('script[type="application/ld+json"]') : [];
    for (var i = 0; i < scripts.length; i++) {
      try {
        var json = JSON.parse(scripts[i].textContent || '');
        var list = Array.isArray(json) ? json : (Array.isArray(json['@graph']) ? json['@graph'] : [json]);
        for (var j = 0; j < list.length; j++) {
          var node = list[j];
          if (!node || typeof node !== 'object') continue;
          var type = String(node['@type'] || '');
          if (!/Product/i.test(type)) continue;
          if (!title && node.name) title = normSpace(node.name);
          if (!img && node.image) {
            var im = Array.isArray(node.image) ? node.image[0] : (typeof node.image === 'object' ? node.image.url : node.image);
            if (im) img = resolveUrl(im, baseUrl);
          }
          if (price === null && node.offers) {
            var off = Array.isArray(node.offers) ? node.offers[0] : node.offers;
            var p = parseFloat(off && (off.price != null ? off.price : off.lowPrice));
            if (Number.isFinite(p) && p > 0) price = p;
          }
        }
      } catch (_) {}
    }

    // 2. OpenGraph / Twitter meta
    var ogTitle = doc.querySelector && doc.querySelector('meta[property="og:title"]');
    if (!title && ogTitle) title = normSpace(ogTitle.getAttribute('content'));
    var ogImg = doc.querySelector && (doc.querySelector('meta[property="og:image"]') || doc.querySelector('meta[name="twitter:image"]'));
    if (!img && ogImg) img = resolveUrl(ogImg.getAttribute('content'), baseUrl);
    var ogPrice = doc.querySelector && (doc.querySelector('meta[property="product:price:amount"]') || doc.querySelector('meta[property="og:price:amount"]'));
    if (price === null && ogPrice) {
      var op = parseFloat(ogPrice.getAttribute('content'));
      if (Number.isFinite(op) && op > 0) price = op;
    }

    // 3. Fallback h1 + largest valid img
    if (!title && doc.querySelector) {
      var h1 = doc.querySelector('h1');
      if (h1) title = normSpace(h1.textContent);
    }
    if (!title && doc.title) title = normSpace(doc.title).replace(/\s*[-_|–—]\s*[^-_|\n]+$/, '').trim();
    if (!img && doc.querySelectorAll) {
      var imgs = doc.querySelectorAll('img');
      var bestArea = -1;
      for (var k = 0; k < imgs.length; k++) {
        if (isRecZone(imgs[k]) || !checkImgDimensions(imgs[k])) continue;
        var u = pickElementImgUrl(imgs[k], baseUrl, win);
        if (!u) continue;
        var area = (imgs[k].naturalWidth || imgs[k].width || 200) * (imgs[k].naturalHeight || imgs[k].height || 200);
        if (area > bestArea) { bestArea = area; img = u; }
      }
    }
    if (price === null && doc.body) {
      price = extractPrice(normSpace((doc.body.textContent || '').slice(0, 4000)), false);
    }

    if (!title || title.length < 3 || !img) return null;
    return {
      platform: platform,
      rawTitle: title.slice(0, 140),
      sku: '',
      price: price,
      boughtAt: '',
      orderId: '',
      url: resolveUrl(baseUrl, baseUrl),
      imgUrl: upgradeImgUrl(img, baseUrl),
      imgFallback: img,
    };
  }

  function collectDocs(rootDoc) {
    var docs = [rootDoc];
    var iframes = rootDoc.querySelectorAll ? rootDoc.querySelectorAll('iframe') : [];
    for (var i = 0; i < iframes.length; i++) {
      try {
        if (iframes[i].contentDocument && docs.indexOf(iframes[i].contentDocument) < 0) {
          docs.push(iframes[i].contentDocument);
        }
      } catch (_) {}
    }
    return docs;
  }

  function extractFromDoc(doc, win, baseUrl, platform) {
    var candidates = [];
    var imgNodes = [];
    var allEls = doc.querySelectorAll ? doc.querySelectorAll('img, [style*="background-image"]') : [];
    for (var i = 0; i < allEls.length; i++) {
      var el = allEls[i];
      if (isRecZone(el)) continue;
      if (!checkImgDimensions(el)) continue;
      var rawImgUrl = pickElementImgUrl(el, baseUrl, win);
      if (!rawImgUrl) continue;
      candidates.push({ el: el, url: rawImgUrl });
      imgNodes.push(el);
    }

    var results = [];
    for (var j = 0; j < candidates.length; j++) {
      var c = candidates[j];
      var itemCard = null;
      var cur = c.el.parentElement;
      for (var d = 0; cur && d < 7; d++) {
        var tag = String(cur.tagName || '').toUpperCase();
        if (tag === 'BODY' || tag === 'HTML') break;
        if (countContained(cur, imgNodes) >= 2) break;
        if (normSpace(cur.textContent || '').length >= 4) itemCard = cur;
        cur = cur.parentElement;
      }
      if (!itemCard) continue;

      var orderBox = null;
      var siblingCount = 1;
      var up = itemCard.parentElement;
      for (var u = 0; up && u < 3; u++) {
        var uTag = String(up.tagName || '').toUpperCase();
        if (uTag === 'BODY' || uTag === 'HTML') break;
        var txt = normSpace(up.textContent || '');
        var cnt = countContained(up, imgNodes);
        if (cnt > 20) break;
        if (DATE_RE.test(txt) || ORDER_ID_RE.test(txt)) {
          orderBox = up;
          siblingCount = cnt;
          break;
        }
        up = up.parentElement;
      }

      var item = extractCardFields(itemCard, orderBox, siblingCount, c.el, c.url, baseUrl, platform);
      if (item.rawTitle && item.rawTitle.length >= 2) {
        results.push(item);
      }
    }
    return results;
  }

  function dedupeItems(items) {
    var out = [];
    var seen = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var key = [
        String(it.imgFallback || it.imgUrl || '').trim(),
        normSpace(it.rawTitle || '').toLowerCase(),
        normSpace(it.sku || '').toLowerCase(),
      ].join('||');
      if (seen[key]) continue;
      seen[key] = true;
      out.push(it);
    }
    return out;
  }

  function extractOrders(doc, win) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    win = win || (typeof window !== 'undefined' ? window : null);
    var pageUrl = (doc && doc.URL) || (win && win.location && win.location.href) || '';
    var pageTitle = (doc && doc.title) || '';
    var platform = detectPlatform(pageUrl);
    if (!doc) {
      return { app: 'closet-orders', version: 1, platform: platform, pageUrl: pageUrl, pageTitle: pageTitle, extractedAt: new Date().toISOString(), items: [] };
    }

    var docs = collectDocs(doc);
    var items = [];
    for (var i = 0; i < docs.length; i++) {
      var dUrl = docs[i].URL || pageUrl;
      var dPlat = detectPlatform(dUrl) || platform;
      items = items.concat(extractFromDoc(docs[i], win, dUrl, dPlat));
    }
    items = dedupeItems(items);
    if (!items.length) {
      var single = extractSingleProduct(doc, pageUrl, platform, win);
      if (single) items.push(single);
    }

    return {
      app: 'closet-orders',
      version: 1,
      platform: platform,
      pageUrl: pageUrl,
      pageTitle: pageTitle,
      extractedAt: new Date().toISOString(),
      items: items,
    };
  }

  root.__closetExtractOrders = extractOrders;
  root.__closetUpgradeImgUrl = upgradeImgUrl;
  root.__closetDetectPlatform = detectPlatform;
})(typeof globalThis !== 'undefined' ? globalThis : window);
