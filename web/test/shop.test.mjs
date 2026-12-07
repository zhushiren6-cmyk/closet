import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  decodeFileText, parseShopInput, isClothingItem, classifyOrderItem,
  itemFingerprint, isDuplicateOrderItem, buildSyncSnippet, buildBookmarklet, formatCostPerWear,
} from '../shop.js';
import { Cat } from '../engine.js';
import { parseOrderClassify, VisionError } from '../vision.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extractorPath = path.join(__dirname, '..', 'shop-extractor.js');
const extractorCode = fs.readFileSync(extractorPath, 'utf8');

function loadExtractor() {
  const ctx = {
    URL,
    Date,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Math,
    JSON,
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(extractorCode, ctx);
  return ctx;
}

// ---------------- Minimal DOM shim for shop-extractor.js tests ----------------

class FakeText {
  constructor(v) { this.nodeType = 3; this.nodeValue = String(v ?? ''); this.parentElement = null; }
  get textContent() { return this.nodeValue; }
}

class FakeEl {
  constructor(tag, attrs = {}, kids = [], rect = null) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.style = {};
    this.childNodes = [];
    this.children = [];
    this.parentElement = null;
    this._rect = rect;
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
    for (const k of kids) this.append(k);
  }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs[k] = val;
    if (k === 'id') this.id = val;
    else if (k === 'class') this.className = val;
    else if (k === 'src') this.src = val;
    else if (k === 'href') this.href = val;
    else if (k === 'width') this.width = Number(val) || 0;
    else if (k === 'height') this.height = Number(val) || 0;
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null || n === false) continue;
      if (Array.isArray(n)) { this.append(...n); continue; }
      const child = typeof n === 'string' ? new FakeText(n) : n;
      child.parentElement = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
    }
    return this;
  }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  getBoundingClientRect() { return this._rect ?? { width: 0, height: 0 }; }
  _matchesSingle(sel) {
    sel = sel.trim();
    if (!sel) return false;
    if (sel.includes(',')) return sel.split(',').some(p => this._matchesSingle(p));
    // Handle tag[attr="val"], tag[attr], [attr*="val"], or bare tag
    const tagMatch = sel.match(/^([a-zA-Z0-9]+)?(.*)$/);
    const wantTag = tagMatch[1]?.toUpperCase();
    if (wantTag && this.tagName !== wantTag) return false;
    let rest = tagMatch[2] || '';
    const attrRe = /\[([a-zA-Z0-9:_-]+)(?:(\*?=)"([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(rest)) !== null) {
      const aVal = this.getAttribute(m[1]);
      if (aVal === null) return false;
      if (m[2] === '=' && aVal !== m[3]) return false;
      if (m[2] === '*=' && !aVal.includes(m[3])) return false;
    }
    return true;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const ch of node.children) {
        if (ch._matchesSingle(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

const el = (tag, attrs, ...kids) => new FakeEl(tag, attrs, kids);
const sized = (tag, attrs, rect, ...kids) => new FakeEl(tag, attrs, kids, rect);

function fakeDoc(url, title, bodyKids, headKids = []) {
  const head = el('head', {}, ...headKids);
  const body = el('body', {}, ...bodyKids);
  const root = el('html', {}, head, body);
  return {
    URL: url,
    title,
    head,
    body,
    documentElement: root,
    querySelectorAll: s => root.querySelectorAll(s),
    querySelector: s => root.querySelector(s),
  };
}

// ---------------- shop-extractor.js tests ----------------

test('shop-extractor upgrades CDN thumbnail URLs and detects platforms', () => {
  const ext = loadExtractor();
  assert.equal(ext.__closetDetectPlatform('https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm'), '淘宝');
  assert.equal(ext.__closetDetectPlatform('https://detail.tmall.com/item.htm?id=123'), '天猫');
  assert.equal(ext.__closetDetectPlatform('https://order.jd.com/center/list.action'), '京东');
  assert.equal(ext.__closetDetectPlatform('https://mobile.yangkeduo.com/orders.html'), '拼多多');
  assert.equal(ext.__closetDetectPlatform('https://mall.douyin.com/orders'), '抖音');
  assert.equal(ext.__closetDetectPlatform('https://m.dewu.com/order'), '得物');
  assert.equal(ext.__closetDetectPlatform('https://www.amazon.com/gp/css/order-history'), '亚马逊');

  assert.equal(
    ext.__closetUpgradeImgUrl('//img.alicdn.com/bao/uploaded/i1/123/O1CN01abc.jpg_200x200q90.jpg_.webp'),
    'https://img.alicdn.com/bao/uploaded/i1/123/O1CN01abc.jpg'
  );
  assert.equal(
    ext.__closetUpgradeImgUrl('https://img10.360buyimg.com/n5/s120x120_jfs/t1/1234/abc.jpg'),
    'https://img10.360buyimg.com/n1/jfs/t1/1234/abc.jpg'
  );
  assert.equal(
    ext.__closetUpgradeImgUrl('https://img.pddpic.com/mms-material-img/2025/abc.jpeg?imageView2/2/w/160/q/70'),
    'https://img.pddpic.com/mms-material-img/2025/abc.jpeg?imageView2/2/w/480/q/70'
  );
  assert.equal(
    ext.__closetUpgradeImgUrl('https://p3-aio.ecombdimg.com/obj/ecom-shop-material/abc~tplv-shop:120:120.image'),
    'https://p3-aio.ecombdimg.com/obj/ecom-shop-material/abc~tplv-shop:480:480.image'
  );
  assert.equal(
    ext.__closetUpgradeImgUrl('https://m.media-amazon.com/images/I/71xyz._AC_SX120_.jpg'),
    'https://m.media-amazon.com/images/I/71xyz._AC_SL500_.jpg'
  );
});

test('shop-extractor extracts multi-item orders and skips recommendation zones & chrome', () => {
  const ext = loadExtractor();
  const doc = fakeDoc(
    'https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm',
    '已买到的宝贝',
    [
      el('div', { class: 'page-wrap' },
        el('div', { class: 'order-box' },
          el('div', { class: 'order-header' }, '2026-10-03 订单号: 2948172635461829', el('span', {}, '某某官方旗舰店')),
          el('div', { class: 'item-card' },
            sized('img', { src: '//img.alicdn.com/imgextra/i1/111/O1CN01hoodie.jpg_200x200q90.jpg_.webp' }, { width: 90, height: 90 }),
            el('a', { class: 'item-title', href: '/item.htm?id=987654321' }, '2026秋新款宽松重磅连帽卫衣男'),
            el('div', { class: 'sku-info' }, '颜色分类：黑色;尺码：L'),
            el('div', { class: 'promo' }, '满200减30'),
            el('div', { class: 'price' }, '¥189.00'),
            el('button', {}, '再次购买'),
            el('button', {}, '申请售后'),
          ),
          el('div', { class: 'item-card' },
            sized('img', { 'data-src': 'https://img.alicdn.com/imgextra/i2/222/O1CN01jeans.jpg_160x160.jpg', src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=' }, { width: 90, height: 90 }),
            el('a', { class: 'item-title', href: 'https://detail.tmall.com/item.htm?id=123456789' }, '直筒微喇水洗牛仔裤女'),
            el('div', { class: 'sku-info' }, '颜色分类：复古蓝 S'),
            el('div', { class: 'price' }, '¥229'),
          ),
        ),
        // Single-item order where price lives only in order footer 实付款
        el('div', { class: 'order-box' },
          el('div', { class: 'order-header' }, '2026-09-20 订单号: TB8811223344'),
          el('div', { class: 'item-card' },
            sized('img', { src: 'https://img.alicdn.com/imgextra/i3/333/O1CN01coat.jpg' }, { width: 90, height: 90 }),
            el('a', { class: 'item-title', href: 'https://detail.tmall.com/item.htm?id=555666777' }, '美拉德双面羊绒大衣'),
          ),
          el('div', { class: 'order-footer' }, '实付款 ¥599.00'),
        ),
        // Recommendation section + tiny icon that must be ignored
        el('div', { class: 'rec-section' },
          el('h3', {}, '猜你喜欢'),
          el('div', { class: 'item-card' },
            sized('img', { src: 'https://img.alicdn.com/imgextra/i4/444/rec.jpg' }, { width: 90, height: 90 }),
            el('div', { class: 'item-title' }, '推荐的假商品'),
            el('div', {}, '¥99'),
          ),
        ),
        el('div', { class: 'tiny-badge' },
          sized('img', { src: 'https://img.alicdn.com/tiny.png' }, { width: 20, height: 20 }),
          el('div', {}, 'VIP徽章'),
        ),
      ),
    ]
  );

  const res = ext.__closetExtractOrders(doc, { location: { href: doc.URL } });
  assert.equal(res.app, 'closet-orders');
  assert.equal(res.platform, '淘宝');
  assert.equal(res.items.length, 3);

  assert.equal(res.items[0].rawTitle, '2026秋新款宽松重磅连帽卫衣男');
  assert.equal(res.items[0].sku, '颜色分类：黑色;尺码：L');
  assert.equal(res.items[0].price, 189);
  assert.equal(res.items[0].boughtAt, '2026-10-03');
  assert.equal(res.items[0].orderId, '2948172635461829');
  assert.equal(res.items[0].url, 'https://buyertrade.taobao.com/item.htm?id=987654321');
  assert.equal(res.items[0].imgUrl, 'https://img.alicdn.com/imgextra/i1/111/O1CN01hoodie.jpg');
  assert.equal(res.items[0].imgFallback, 'https://img.alicdn.com/imgextra/i1/111/O1CN01hoodie.jpg_200x200q90.jpg_.webp');

  assert.equal(res.items[1].rawTitle, '直筒微喇水洗牛仔裤女');
  assert.equal(res.items[1].imgUrl, 'https://img.alicdn.com/imgextra/i2/222/O1CN01jeans.jpg');
  assert.equal(res.items[1].price, 229);

  assert.equal(res.items[2].rawTitle, '美拉德双面羊绒大衣');
  assert.equal(res.items[2].price, 599);
  assert.equal(res.items[2].boughtAt, '2026-09-20');
});

test('shop-extractor falls back to JSON-LD and OpenGraph on single product page', () => {
  const ext = loadExtractor();
  const doc = fakeDoc(
    'https://www.zara.cn/cn/zh/wool-coat-p12345.html',
    '羊毛混纺大衣 - ZARA',
    [el('main', {}, el('h1', {}, '羊毛混纺大衣'))],
    [
      el('script', { type: 'application/ld+json' }, JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: '双排扣羊毛混纺大衣',
        image: ['https://static.zara.net/photos/coat.jpg'],
        offers: { '@type': 'Offer', price: '899.00' },
      })),
    ]
  );
  const res = ext.__closetExtractOrders(doc, { location: { href: doc.URL } });
  assert.equal(res.platform, 'ZARA');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].rawTitle, '双排扣羊毛混纺大衣');
  assert.equal(res.items[0].price, 899);
  assert.equal(res.items[0].imgUrl, 'https://static.zara.net/photos/coat.jpg');
});

// ---------------- shop.js parsing tests ----------------

test('parseShopInput handles Closet JSON, generic JSON, quoted CSV, TSV, and Alipay/WeChat bills', () => {
  const closetJson = JSON.stringify({
    app: 'closet-orders',
    platform: '淘宝',
    items: [{ rawTitle: '黑色羊绒针织衫', sku: '黑 M', price: 299, boughtAt: '2026-10-01', orderId: 'T100' }],
  });
  const j1 = parseShopInput(closetJson);
  assert.equal(j1.format, 'json');
  assert.equal(j1.items.length, 1);
  assert.equal(j1.items[0].platform, '淘宝');
  assert.equal(j1.items[0].price, 299);

  const genericJson = JSON.stringify([
    { 商品名称: '白色纯棉T恤', 规格: '白色 L', 实付款: '¥79.50', 下单时间: '2026/09/15', 平台: '京东' },
  ]);
  const j2 = parseShopInput(genericJson);
  assert.equal(j2.items[0].rawTitle, '白色纯棉T恤');
  assert.equal(j2.items[0].price, 79.5);
  assert.equal(j2.items[0].boughtAt, '2026-09-15');
  assert.equal(j2.items[0].platform, '京东');

  const quotedCsv = [
    '商品名称,规格,金额,下单时间,平台',
    '"宽松工装裤,加厚款","卡其色 XL","159.00","2026-10-02","拼多多"',
  ].join('\n');
  const c1 = parseShopInput(quotedCsv);
  assert.equal(c1.format, 'csv');
  assert.equal(c1.items[0].rawTitle, '宽松工装裤,加厚款');
  assert.equal(c1.items[0].sku, '卡其色 XL');

  const tsv = '商品名称\t规格\t价格\n灰色羊绒围巾\t浅灰\t188';
  const t1 = parseShopInput(tsv);
  assert.equal(t1.format, 'tsv');
  assert.equal(t1.items[0].price, 188);

  const alipayCsv = [
    '支付宝交易记录明细查询',
    '账号:[test@example.com]',
    '----------------------------------',
    '交易时间,交易分类,交易对方,商品说明,收/支,金额,当前状态,交易订单号',
    '2026-10-04 12:00:00,服饰装扮,淘宝平台商户,法式黑色茶歇连衣裙,支出,268.00,交易成功,202610040001',
    '2026-10-04 13:00:00,转账,张三,收到退款,收入,50.00,交易成功,202610040002',
  ].join('\n');
  const a1 = parseShopInput(alipayCsv);
  assert.equal(a1.items.length, 1);
  assert.equal(a1.items[0].platform, '淘宝');
  assert.equal(a1.items[0].rawTitle, '法式黑色茶歇连衣裙');
  assert.equal(a1.items[0].price, 268);
  assert.equal(a1.items[0].boughtAt, '2026-10-04');
});

test('decodeFileText decodes UTF-8 BOM and GB18030 Chinese bill bytes', () => {
  const utf8Bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from('商品,价格\n白T恤,59', 'utf8')]);
  assert.equal(decodeFileText(utf8Bom.buffer), '商品,价格\n白T恤,59');

  // GBK/GB18030 bytes for "商品" (C9 CC C6 B7)
  const gbBytes = new Uint8Array([0xC9, 0xCC, 0xC6, 0xB7, 0x2C, 0x39, 0x39]);
  assert.equal(decodeFileText(gbBytes.buffer), '商品,99');
});

test('parseShopInput parses Taobao share tokens and multi-line URLs', () => {
  const tbShare = '89￥ CZ0001 xYz98765432 https://e.tb.cn/h.abc123 「2026新款黑色宽松连帽卫衣」 ¥149 点击链接直接打开';
  const s1 = parseShopInput(tbShare);
  assert.equal(s1.items.length, 1);
  assert.equal(s1.items[0].platform, '淘宝');
  assert.equal(s1.items[0].url, 'https://e.tb.cn/h.abc123');
  assert.equal(s1.items[0].price, 149);
  assert.match(s1.items[0].rawTitle, /黑色宽松连帽卫衣/);

  const urls = [
    'https://item.jd.com/100012345.html 白色牛津纺衬衫 ¥199',
    'https://mobile.yangkeduo.com/goods.html?goods_id=888999 黑色托特包 ¥89',
  ].join('\n');
  const s2 = parseShopInput(urls);
  assert.equal(s2.items.length, 2);
  assert.equal(s2.items[0].platform, '京东');
  assert.equal(s2.items[1].platform, '拼多多');
});

// ---------------- clothing filter, classifier, deduplication ----------------

test('isClothingItem rejects tricky non-clothing compounds and keeps real wardrobe pieces', () => {
  const nonClothing = [
    '牛仔蓝手机壳',
    '维达抽纸整箱装',
    '红茶茶包',
    '防晒霜SPF50',
    '加厚垃圾袋',
    '纯棉洗脸巾',
    '猫眼穿戴甲',
    '增高鞋垫',
    '羽绒被',
    '丝绒口红',
    '木质衣架',
  ];
  for (const title of nonClothing) {
    assert.equal(isClothingItem(title).isClothing, false, `expected skip: ${title}`);
  }

  const clothing = [
    ['始祖鸟硬壳冲锋衣', Cat.OUTER],
    ['勃肯包头拖鞋', Cat.SHOES],
    ['925银粉晶手链', Cat.JEWEL],
    ['法式茶歇连衣裙', Cat.DRESS],
    ['黑色腋下包', Cat.BAG],
    ['防晒衣冰丝外套', Cat.OUTER],
    ['羊绒围巾', Cat.ACC],
    ['黑色西装裤', Cat.BOTTOM],
    ['百褶半身裙', Cat.BOTTOM],
  ];
  for (const [title, expectedCat] of clothing) {
    assert.equal(isClothingItem(title).isClothing, true, `expected keep: ${title}`);
    assert.equal(classifyOrderItem({ rawTitle: title }).cat, expectedCat, `category mismatch for ${title}`);
  }
});

test('classifyOrderItem prioritizes SKU color, extracts material, and trims name to <=12 chars', () => {
  const c1 = classifyOrderItem({
    platform: '淘宝',
    rawTitle: '【2026春季新款爆款】显瘦百搭针织开衫女黑白色可选',
    sku: '颜色分类：卡其色;尺码：M',
    price: 168,
    boughtAt: '2026-10-01',
    url: 'https://item.taobao.com/item.htm?id=99887766',
  });
  assert.equal(c1.keep, true);
  assert.equal(c1.cat, Cat.OUTER);
  assert.equal(c1.color, '卡其');
  assert.ok(c1.name.length >= 2 && c1.name.length <= 12, c1.name);
  assert.equal(c1.source.price, 168);

  const c2 = classifyOrderItem({
    rawTitle: '天然粉晶925银手链女',
    sku: '手围15cm',
  });
  assert.equal(c2.cat, Cat.JEWEL);
  assert.equal(c2.material, '粉晶');
  assert.equal(c2.color, '粉');
});

test('deduplication catches re-synced orders via orderId, productId, rawTitle+sku, and name', () => {
  const d1 = classifyOrderItem({
    platform: '淘宝',
    rawTitle: '黑色重磅连帽卫衣',
    sku: '黑色 L',
    orderId: 'ORD-123456',
    url: 'https://item.taobao.com/item.htm?id=55667788',
  });
  const existing = [{ id: '1', name: '黑色重磅连帽卫衣', source: d1.source }];
  assert.equal(isDuplicateOrderItem(d1, existing), true);

  // Same URL product id with different tracking params
  const d2 = classifyOrderItem({
    platform: '淘宝',
    rawTitle: '另一个标题',
    sku: '黑色 L',
    url: 'https://item.taobao.com/item.htm?id=55667788&spm=a1z09',
  });
  assert.equal(itemFingerprint(d2.source).startsWith('pid:'), true);

  const d3 = classifyOrderItem({
    platform: '京东',
    rawTitle: '白色牛津纺衬衫',
    sku: '白 M',
    orderId: 'JD-999999',
  });
  assert.equal(isDuplicateOrderItem(d3, existing), false);
});

test('buildSyncSnippet and buildBookmarklet produce syntactically valid JS', () => {
  const snippet = buildSyncSnippet(extractorCode);
  assert.doesNotThrow(() => new Function(snippet));
  const bmk = buildBookmarklet(extractorCode);
  assert.ok(bmk.startsWith('javascript:'));
  const decoded = decodeURIComponent(bmk.slice('javascript:'.length));
  assert.doesNotThrow(() => new Function(decoded));
});

test('formatCostPerWear formats edge cases accurately', () => {
  assert.equal(formatCostPerWear(null, 3), '');
  assert.equal(formatCostPerWear(0, 0), '');
  assert.equal(formatCostPerWear(199, 0), '¥199 · 还没穿过');
  assert.equal(formatCostPerWear(199, 6), '¥199 · 每次 ¥33');
  assert.equal(formatCostPerWear(15.5, 10), '¥15.5 · 每次 ¥1.6');
});

// ---------------- vision.js batch classifier parser ----------------

test('parseOrderClassify parses fenced JSON, filters non-clothing, and normalizes fields', () => {
  const raw = '```json\n{"items":[{"i":0,"keep":true,"name":"卡其色风衣外套","cat":"外套","color":"卡其色","warmth":2,"occasions":["通勤","日常","胡扯"]},{"i":1,"keep":false,"reason":"手机壳"}]}\n```';
  const map = parseOrderClassify(raw);
  assert.equal(map.size, 2);
  assert.equal(map.get(0).keep, true);
  assert.equal(map.get(0).cat, Cat.OUTER);
  assert.equal(map.get(0).color, '卡其');
  assert.deepEqual(map.get(0).occasions, ['通勤', '日常']);
  assert.equal(map.get(1).keep, false);
  assert.equal(map.get(1).reason, '手机壳');

  assert.throws(() => parseOrderClassify('这不是json'), VisionError);
});
