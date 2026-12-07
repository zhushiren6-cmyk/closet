// Shopping platform definitions, order input parsing (JSON/CSV/share text),
// local clothing classifier, deduplication, browser sync script generator, and cost-per-wear.
import { Cat, OCCASIONS, COLOR_NAMES, normalizeCat, normalizeColor } from './engine.js';

export const SHOP_PLATFORMS = [
  { id: 'taobao', name: '淘宝 / 天猫', note: '已买到的宝贝', url: 'https://main.m.taobao.com/olist/index.html', desktopUrl: 'https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm' },
  { id: 'jd', name: '京东', note: '我的订单', url: 'https://wqs.jd.com/order/orderlist_merge.shtml', desktopUrl: 'https://order.jd.com/center/list.action' },
  { id: 'pdd', name: '拼多多', note: '个人中心订单', url: 'https://mobile.yangkeduo.com/orders.html' },
  { id: 'douyin', name: '抖音商城', note: '电商订单', url: 'https://mall.douyin.com' },
  { id: 'vip', name: '唯品会', note: '品牌特卖订单', url: 'https://m.vip.com/user-order-list.html' },
  { id: 'dewu', name: '得物', note: '购买记录', url: 'https://m.dewu.com' },
  { id: 'xhs', name: '小红书商城', note: '订单与商品', url: 'https://www.xiaohongshu.com' },
  { id: 'amazon', name: '亚马逊', note: 'Order History', url: 'https://www.amazon.com/gp/css/order-history' },
];

/** Decodes uploaded CSV/JSON/TXT bytes as UTF-8, falling back to GB18030 for Chinese exports. */
export function decodeFileText(arrayBuffer) {
  let text = new TextDecoder('utf-8').decode(arrayBuffer);
  if (text.includes('\uFFFD')) {
    try {
      const gb = new TextDecoder('gb18030').decode(arrayBuffer);
      if (gb && !gb.includes('\uFFFD')) text = gb;
    } catch { /* runtime without gb18030 */ }
  }
  return text.replace(/^\uFEFF/, '');
}

const cleanUrl = (u, allowData = false) => {
  const s = String(u ?? '').trim();
  if (!s) return '';
  if (allowData && /^data:image\//i.test(s)) return s;
  return /^https?:\/\//i.test(s) ? s : '';
};

const parsePriceVal = v => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  const s = String(v ?? '').replace(/,/g, '');
  const m = s.match(/(\d{1,6}(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 && n < 1000000 ? Math.round(n * 100) / 100 : null;
};

const parseDateVal = v => {
  const m = String(v ?? '').match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
};

const detectPlatformFromText = text => {
  const s = String(text ?? '');
  if (/taobao\.com|tb\.cn|【淘宝】|淘口令|淘宝/i.test(s)) return '淘宝';
  if (/tmall\.com|天猫/i.test(s)) return '天猫';
  if (/jd\.com|jd\.hk|3\.cn|京东/i.test(s)) return '京东';
  if (/yangkeduo\.com|pinduoduo\.com|拼多多/i.test(s)) return '拼多多';
  if (/douyin\.com|jinritemai\.com|抖音/i.test(s)) return '抖音';
  if (/vip\.com|唯品会/i.test(s)) return '唯品会';
  if (/dewu\.com|poizon\.com|得物/i.test(s)) return '得物';
  if (/xiaohongshu\.com|xhslink\.com|小红书/i.test(s)) return '小红书';
  if (/amazon\.[a-z.]+|亚马逊/i.test(s)) return '亚马逊';
  if (/uniqlo|优衣库/i.test(s)) return '优衣库';
  return '';
};

function normalizeRawItem(raw, fallbackPlatform = '') {
  if (!raw || typeof raw !== 'object') return null;
  const pick = (...keys) => {
    for (const k of keys) {
      if (raw[k] != null && String(raw[k]).trim() !== '') return raw[k];
    }
    return '';
  };
  const rawTitle = String(pick('rawTitle', 'title', 'name', 'itemTitle', 'goodsName', 'productName',
    '商品名称', '宝贝标题', '商品标题', '商品说明', '商品', '名称', '标题')).replace(/\s+/g, ' ').trim();
  const url = cleanUrl(pick('url', 'link', 'itemUrl', '商品链接', '链接'));
  const imgUrl = cleanUrl(pick('imgUrl', 'img', 'image', 'pic', 'picUrl', '图片', '主图', '商品图片'), true);
  const imgFallback = cleanUrl(pick('imgFallback'), true) || imgUrl;
  if (!rawTitle && !url) return null;
  const platform = String(pick('platform', 'source', '来源', '平台')).trim()
    || detectPlatformFromText(`${url} ${raw.shop ?? ''}`) || fallbackPlatform || '购物导入';
  return {
    platform,
    rawTitle: rawTitle || url,
    sku: String(pick('sku', 'spec', 'skuText', 'attr', '颜色分类', '规格', '属性', '款式')).replace(/\s+/g, ' ').trim(),
    price: parsePriceVal(pick('price', 'amount', 'payAmount', 'actualPrice', '实付款', '实付', '单价', '金额', '金额(元)', '价格')),
    boughtAt: parseDateVal(pick('boughtAt', 'date', 'orderTime', 'payTime', 'createdAt', '下单时间', '成交时间', '支付时间', '交易时间', '购买日期', '日期')),
    orderId: String(pick('orderId', 'orderNo', 'tid', '订单号', '订单编号')).trim(),
    url,
    imgUrl,
    imgFallback,
  };
}

/** RFC-4180 CSV / TSV parser supporting quoted fields, embedded newlines, and escaped quotes. */
function parseDelimited(text, delim) {
  const rows = [];
  let row = [], cell = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell); cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

const CSV_HEADER_RE = /^(?:商品|宝贝|标题|名称|title|name|金额|实付|价格|price|交易|订单)/i;

function tryParseCsv(text) {
  const lines = text.split(/\r?\n/).slice(0, 30);
  const tabScore = lines.reduce((n, l) => n + (l.split('\t').length >= 3 ? 1 : 0), 0);
  const commaScore = lines.reduce((n, l) => n + (l.split(',').length >= 3 ? 1 : 0), 0);
  if (!tabScore && !commaScore) return null;
  const delim = tabScore > commaScore ? '\t' : ',';
  const rows = parseDelimited(text, delim);
  if (rows.length < 2) return null;

  let headerIdx = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const r = rows[i].map(c => c.trim());
    if (r.length >= 3 && r.filter(c => CSV_HEADER_RE.test(c) || /商品|名称|标题|title|name/i.test(c)).length >= 2) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx < 0) {
    // Allow simple 2-column CSV if first row looks like headers
    const r0 = rows[0].map(c => c.trim());
    if (r0.length >= 2 && r0.some(c => /商品|宝贝|标题|名称|title|name/i.test(c))) headerIdx = 0;
    else return null;
  }

  const headers = rows[headerIdx].map(c => c.trim());
  const items = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r.some(c => c.trim())) continue;
    const rec = {};
    headers.forEach((h, idx) => { if (h) rec[h] = (r[idx] ?? '').trim(); });
    const io = rec['收/支'] ?? rec['收支'] ?? rec['收支类型'] ?? '';
    if (io === '收入') continue;
    if (!rec['平台'] && !rec['platform'] && !rec['来源'] && rec['交易对方']) {
      rec.platform = detectPlatformFromText(rec['交易对方']) || '账单导出';
    }
    if (!rec['商品名称'] && !rec['商品'] && !rec['title'] && !rec['name'] && rec['商品说明']) {
      rec.rawTitle = rec['商品说明'];
    }
    const norm = normalizeRawItem(rec, '文件导入');
    if (norm) items.push(norm);
  }
  return items.length ? { platform: items[0].platform || '文件导入', items, format: delim === '\t' ? 'tsv' : 'csv' } : null;
}

function parseShareChunk(chunk, defaultPlatform) {
  const urlMatch = chunk.match(/https?:\/\/[^\s<>"'）】]+/i);
  const url = urlMatch ? cleanUrl(urlMatch[0].replace(/[，。,.!！?？]+$/, '')) : '';
  const platform = detectPlatformFromText(chunk) || defaultPlatform || '链接导入';
  const price = parsePriceVal(chunk.match(/(?:[¥￥$]\s*\d{1,6}(?:\.\d{1,2})?|\d{1,6}(?:\.\d{1,2})?\s*元)/)?.[0]);
  const boughtAt = parseDateVal(chunk);

  let cleaned = chunk
    .replace(/https?:\/\/[^\s<>"'）】]+/gi, ' ')
    .replace(/【(?:淘宝|天猫|京东|拼多多|抖音|得物|小红书|唯品会)[^】]*】/g, ' ')
    .replace(/[¥￥$]\s*[A-Za-z0-9]{4,16}\s*[¥￥$]/g, ' ')
    .replace(/\b\d{1,3}[¥￥]\s*[A-Z]{2}\d{4}\b/g, ' ')
    .replace(/\b(?:CZ|HU|MF|CA|ZH|TK|DY)[A-Z0-9]{4,10}\b/g, ' ')
    .replace(/(?:复制这段.*?打开|点击链接直接打开|或者打开.*?APP|打开.*?APP|下单后.*|复制这条信息.*|口令.*)/gi, ' ')
    .replace(/(?:[¥￥$]\s*\d{1,6}(?:\.\d{1,2})?|\d{1,6}(?:\.\d{1,2})?\s*元)/g, ' ')
    .replace(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/g, ' ')
    .replace(/[「」『』【】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned && !url) return null;
  const skuMatch = cleaned.match(/(?:颜色|尺码|规格)\s*[:：]\s*([^\n]+)/);
  const sku = skuMatch ? skuMatch[1].trim() : '';
  if (skuMatch) cleaned = cleaned.replace(skuMatch[0], '').trim();

  return {
    platform,
    rawTitle: cleaned || url,
    sku,
    price,
    boughtAt,
    orderId: '',
    url,
    imgUrl: '',
    imgFallback: '',
  };
}

/** Parses Closet sync JSON, generic order JSON, CSV/TSV, or shopping share text / links. */
export function parseShopInput(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!src) return { platform: '', items: [], format: 'empty' };

  // 1. JSON
  if (src.startsWith('{') || src.startsWith('[')) {
    try {
      const data = JSON.parse(src);
      const arr = Array.isArray(data) ? data
        : Array.isArray(data?.items) ? data.items
        : Array.isArray(data?.orders) ? data.orders
        : Array.isArray(data?.data) ? data.data
        : Array.isArray(data?.list) ? data.list
        : null;
      if (arr) {
        const plat = String(data?.platform ?? '').trim();
        const items = arr.map(x => normalizeRawItem(x, plat)).filter(Boolean);
        return { platform: plat || items[0]?.platform || '文件导入', items, format: 'json' };
      }
    } catch { /* fall through to CSV / text */ }
  }

  // 2. CSV / TSV
  const csv = tryParseCsv(src);
  if (csv) return csv;

  // 3. Share text / URLs / multi-line lists
  const docPlat = detectPlatformFromText(src);
  const blocks = /\n\s*\n/.test(src) ? src.split(/\n\s*\n/) : [src];
  const chunks = [];
  for (const b of blocks) {
    const lines = b.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const independentCount = lines.filter(l => /https?:\/\//i.test(l) || (l.length >= 6 && !/^(?:点击链接|打开|复制|下单)/.test(l))).length;
    if (lines.length >= 2 && independentCount >= 2 && !/淘口令|【淘宝】|点击链接直接打开/.test(b)) {
      chunks.push(...lines);
    } else {
      chunks.push(b);
    }
  }
  const items = chunks.map(c => parseShareChunk(c, docPlat)).filter(Boolean);
  return { platform: items[0]?.platform || docPlat || '链接导入', items, format: 'text' };
}

// ---------------- local clothing filter & classifier ----------------

const NON_CLOTHING_RE = /(?:手机壳|保护壳|保护套|数据线|充电器|充电宝|耳机|音响|电脑|笔记本电脑|平板|鼠标|键盘|显示器|路由器|抽纸|纸巾|卫生纸|卷纸|湿巾|洗脸巾|棉柔巾|棉签|化妆棉|洗衣液|洗衣凝珠|洗衣粉|柔顺剂|洗发水|护发素|沐浴露|洗手液|牙膏|牙刷|洗面奶|洁面|面霜|乳液|爽肤水|精华|眼霜|防晒霜|防晒乳|防晒喷雾|面膜|口红|唇釉|唇膏|粉底|气垫|散粉|眼影|睫毛膏|眉笔|卸妆|香水|美甲|穿戴甲|假睫毛|美瞳|隐形眼镜|猫粮|狗粮|猫砂|冻干|猫条|宠物|零食|坚果|饼干|薯片|巧克力|糖果|面包|包子|小笼包|蛋糕|牛奶|酸奶|咖啡|茶叶|茶包|奶茶|饮料|矿泉水|水果|蔬菜|生鲜|鸡蛋|大米|食用油|酱油|调料|调味|调料包|方便面|螺蛳粉|自热锅|外卖|话费|流量|充值|会员|月卡|年卡|电影票|门票|图书|绘本|教材|笔记本|手账|签字笔|钢笔|垃圾袋|保鲜膜|保鲜袋|压缩袋|真空袋|收纳袋|洗衣袋|收纳箱|收纳盒|衣架|裤架|衣柜|鞋柜|挂钩|拖把|扫把|抹布|枕头|枕套|四件套|被子|被套|羽绒被|蚕丝被|床单|床笠|毛巾|浴巾|地毯|窗帘|水杯|保温杯|马克杯|茶杯|锅|碗|盘子|碟|筷子|菜刀|砧板|药品|胶囊|片剂|维生素|益生菌|钙片|鱼油|保健品|玩具|乐高|盲盒|手办|贴纸|晴雨伞|雨伞|太阳伞|折叠伞|暖宝宝|暖贴|鞋垫|增高垫|防磨贴|鞋油|清洗剂|去污|除臭|表情包|方向盘套|坐垫|脚垫|汽车用品)/i;

const BAG_ALLOW_RE = /(?:单肩包|斜挎包|手提包|托特包|双肩包|背包|腋下包|水桶包|链条包|邮差包|饺子包|流浪包|剑桥包|波士顿包|凯莉包|铂金包|帆布包|帆布袋|购物袋|电脑包|钱包|卡包|零钱包|胸包|腰包|手拿包|晚宴包|妈咪包|旅行包|书包|女包|男包|真皮包|皮包|小方包|云朵包|菜篮子|tote|crossbody|backpack|handbag|clutch|satchel|\bbag\b)/i;

const CLOTHING_ALLOW_RE = /(?:上装|上衣|衬衫|衬衣|t恤|tee|卫衣|毛衣|针织衫|针织|打底衫|背心|吊带|polo|马甲|雪纺衫|防晒衣|防晒衫|罩衫|短袖|长袖|内搭|套头衫|开衫|下装|裤|牛仔裤|西装裤|西裤|阔腿裤|休闲裤|运动裤|卫裤|工装裤|短裤|热裤|打底裤|瑜伽裤|半身裙|半裙|短裙|长裙|百褶裙|a字裙|伞裙|鱼尾裙|连衣裙|吊带裙|衬衫裙|针织裙|礼服|旗袍|外套|大衣|风衣|夹克|羽绒服|棉服|棉衣|西装|西服|冲锋衣|硬壳|软壳|皮衣|牛仔衣|棒球服|摇粒绒|抓绒|斗篷|鞋|靴|运动鞋|跑鞋|板鞋|帆布鞋|老爹鞋|小白鞋|乐福|牛津鞋|玛丽珍|高跟鞋|凉鞋|拖鞋|凉拖|穆勒|勃肯|雪地靴|马丁靴|切尔西|皮鞋|单鞋|德训|首饰|手链|手串|手镯|项链|颈链|锁骨链|吊坠|戒指|指环|耳环|耳钉|耳坠|耳夹|耳骨夹|胸针|发簪|水晶|珍珠|翡翠|玉镯|玛瑙|琥珀|银饰|金饰|925银|足金|k金|帽子|鸭舌帽|棒球帽|渔夫帽|贝雷帽|毛线帽|针织帽|草帽|遮阳帽|礼帽|围巾|丝巾|披肩|围脖|腰带|皮带|袜子|长袜|短袜|船袜|丝袜|连裤袜|手套|眼镜|墨镜|太阳镜|平光镜|发夹|发箍|发圈|鲨鱼夹|抓夹|配饰|领带|领结|shirt|t-shirt|blouse|sweater|hoodie|cardigan|knit|jacket|coat|trench|blazer|vest|dress|skirt|jeans|pants|trousers|shorts|leggings|sneaker|boots|loafers|sandals|heels|shoes|scarf|hat|cap|beanie|belt|sunglasses|necklace|bracelet|earring|ring|jewelry|jewellery)/i;

export function isClothingItem(rawTitle, sku = '') {
  const combined = `${rawTitle ?? ''} ${sku ?? ''}`.replace(/(?:买即送|下单送|送|赠)(?:衣架|收纳袋|防尘袋|洗衣袋)/g, '').trim();
  if (!combined) return { isClothing: false, reason: '缺少商品名称' };
  const non = combined.match(NON_CLOTHING_RE);
  if (non) return { isClothing: false, reason: `非服饰：${non[0]}` };
  if (CLOTHING_ALLOW_RE.test(combined) || BAG_ALLOW_RE.test(combined)) {
    return { isClothing: true, reason: '' };
  }
  return { isClothing: false, reason: '未识别为衣物鞋包饰品' };
}

const EXTRA_COLOR_RULES = [
  [['花', '格', '条纹', '印花', '拼色', '波点', '迷彩', '碎花', '千鸟格'], '花色'],
  [['藏青', '深蓝', '海军', '藏蓝'], '藏青'],
  [['牛仔', '丹宁'], '牛仔蓝'],
  [['米', '奶白', '杏', '燕麦', '象牙', '奶油', '米白'], '米'],
  [['卡其'], '卡其'],
  [['驼', '焦糖', '奶茶棕', '美拉德'], '驼'],
  [['咖', '棕', '褐', '巧克力', '摩卡'], '棕'],
  [['灰', '炭灰', '深灰', '浅灰'], '灰'],
  [['黑', '曜石'], '黑'],
  [['白', '月光'], '白'],
  [['绿', '墨绿', '军绿', '鼠尾草', '牛油果', '薄荷', '绿幽灵'], '绿'],
  [['粉', '藕粉', '粉晶', '草莓晶'], '粉'],
  [['红', '酒红', '勃艮第', '砖红', '红纹'], '红'],
  [['黄', '姜黄', '鹅黄', '黄水晶'], '黄'],
  [['橙', '橘'], '橙'],
  [['紫', '香芋', '薰衣草', '紫水晶'], '紫'],
  [['蓝', '雾霾蓝', '天蓝', '浅蓝', '海蓝'], '蓝'],
  [['银'], '灰'],
  [['金'], '黄'],
];

function matchColorOnly(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  if (COLOR_NAMES.includes(s)) return s;
  for (const [keys, c] of EXTRA_COLOR_RULES) {
    if (keys.some(k => s.includes(k))) return c;
  }
  return '';
}

function inferCat(text) {
  const s = String(text ?? '');
  if (/(?:半身裙|半裙|短裙|长裙|百褶裙|a字裙|伞裙|鱼尾裙|包臀裙|西装裤|牛仔裤|阔腿裤|休闲裤|运动裤|卫裤|工装裤|短裤|热裤|打底裤|瑜伽裤)/i.test(s)) return Cat.BOTTOM;
  if (/连衣裙|吊带裙|衬衫裙|针织裙|旗袍|礼服/i.test(s)) return Cat.DRESS;
  if (/(?:防晒衣|防晒服|防晒开衫|针织开衫|开衫|冲锋衣|羽绒服|棉服|风衣|大衣|西装|西服|夹克|马甲|外套|皮衣|摇粒绒)/i.test(s)) return Cat.OUTER;
  if (/(?:玛丽珍|乐福|勃肯|德训|切尔西|穆勒|芭蕾舞鞋|马丁靴|雪地靴|拖鞋|凉拖|凉鞋|运动鞋|跑鞋|板鞋|帆布鞋|老爹鞋|小白鞋|皮鞋|单鞋|高跟鞋|鞋|靴)/i.test(s)) return Cat.SHOES;
  if (/(?:手链|手串|手镯|项链|颈链|锁骨链|吊坠|戒指|指环|耳环|耳钉|耳坠|耳夹|胸针|发簪|粉晶|白水晶|黄水晶|紫水晶|水晶|珍珠|925银|足金|首饰)/i.test(s)) return Cat.JEWEL;
  if (BAG_ALLOW_RE.test(s) || /(?:托特|腋下|双肩|斜挎|单肩|邮差|钱包|卡包)/i.test(s)) return Cat.BAG;
  if (/(?:围巾|丝巾|披肩|围脖|帽子|鸭舌帽|棒球帽|渔夫帽|贝雷帽|毛线帽|针织帽|草帽|遮阳帽|腰带|皮带|袜|手套|墨镜|太阳镜|眼镜|发夹|发箍|发圈|鲨鱼夹|配饰)/i.test(s)) return Cat.ACC;
  return normalizeCat(s);
}

function inferWarmth(text, cat) {
  if (/(?:羽绒|棉服|棉衣|加绒|羊绒|羊毛|大衣|毛呢|摇粒绒|抓绒|毛衣|雪地靴|羊羔毛|加厚|保暖|冬季|冬款)/i.test(text)) return 3;
  if (/(?:短袖|t恤|吊带|背心|防晒|冰丝|雪纺|真丝|薄款|夏款|夏季|凉鞋|拖鞋|凉拖|短裤|热裤|墨镜|太阳镜)/i.test(text)) return 1;
  if (cat === Cat.OUTER && /风衣|西装|夹克|开衫/.test(text)) return 2;
  return 2;
}

function inferOccasions(text) {
  const out = [];
  if (/(?:运动|跑鞋|瑜伽|健身|速干|冲锋衣|卫裤|球鞋|户外|登山|徒步)/i.test(text)) out.push('运动');
  if (/(?:西装|西服|衬衫|衬衣|风衣|乐福|牛津|托特|通勤|职业)/i.test(text)) out.push('通勤');
  if (/(?:连衣裙|碎花|茶歇|法式|蕾丝|吊带|玛丽珍|珍珠|耳环|项链|高跟|约会)/i.test(text)) out.push('约会');
  if (/(?:礼服|晚宴|西服|正装|旗袍|真丝)/i.test(text)) out.push('正式');
  if (!out.includes('日常') && (out.length === 0 || !out.includes('运动'))) out.unshift('日常');
  return [...new Set(out)].filter(x => OCCASIONS.includes(x)).slice(0, 3);
}

const JEWEL_MATERIALS = ['粉晶', '白水晶', '黄水晶', '紫水晶', '绿幽灵', '海蓝宝', '月光石', '拉长石', '草莓晶',
  '红纹石', '黑曜石', '石榴石', '碧玺', '发晶', '水晶', '珍珠', '黄金', '足金', '18K金', 'K金', '925银', '纯银', '翡翠', '和田玉', '玛瑙', '琥珀'];

function inferMaterial(text, cat) {
  if (cat !== Cat.JEWEL) return '';
  for (const m of JEWEL_MATERIALS) {
    if (text.toUpperCase().includes(m.toUpperCase())) return m;
  }
  return '';
}

function cleanProductName(rawTitle, sku, cat, color) {
  let s = String(rawTitle ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]{1,18}\)/g, ' ')
    .replace(/20\d{2}(?:春|夏|秋|冬)?(?:新款|新品)?/g, ' ')
    .replace(/(?:爆款|网红|显瘦|显白|高级感|气质|百搭|ins风|韩版|港风|纯欲|小众|设计感|重工|官方|正品|包邮|热卖|清仓|特价|同款|男女同款|女款|男款|新款|春季|夏季|秋季|冬季|春秋|春夏|秋冬|官方旗舰店|旗舰店)/gi, ' ')
    .replace(/\b(?:均码|XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL)\b/gi, ' ')
    .replace(/[\/|,，;；·!！?？]+/g, ' ')
    .replace(/\s+/g, '')
    .trim();

  if (!s || s.length < 2) {
    const prefix = color === '花色' ? '印花' : `${color}色`;
    return `${prefix}${cat}`.slice(0, 12);
  }
  if (color && color !== '灰' && color !== '花色' && !s.includes(color)) {
    const prefix = s.length + color.length + 1 <= 12 ? `${color}色` : color;
    s = `${prefix}${s}`;
  }
  return s.slice(0, 12);
}

export function itemFingerprint(src) {
  const s = src ?? {};
  const plat = String(s.platform ?? '').trim().toLowerCase();
  const oid = String(s.orderId ?? '').trim();
  const rawTitle = String(s.rawTitle ?? '').replace(/\s+/g, '').toLowerCase().slice(0, 80);
  const sku = String(s.sku ?? '').replace(/\s+/g, '').toLowerCase().slice(0, 40);
  const url = String(s.url ?? '').trim();
  let prodId = '';
  const m = url.match(/[?&](?:id|itemId|goods_id|skuId)=(\d{5,})/i)
    || url.match(/\/(\d{6,})\.html/i)
    || url.match(/\/dp\/([A-Z0-9]{10})/i);
  if (m) prodId = m[1];
  if (oid && (prodId || rawTitle)) return `oid:${plat}|${oid}|${prodId || rawTitle}|${sku}`;
  if (prodId) return `pid:${plat}|${prodId}|${sku}|${s.boughtAt || ''}`;
  return `txt:${plat}|${rawTitle}|${sku}|${s.boughtAt || ''}|${s.price ?? ''}`;
}

export function classifyOrderItem(raw) {
  const norm = normalizeRawItem(raw) ?? {
    platform: String(raw?.platform ?? '购物导入'),
    rawTitle: String(raw?.rawTitle ?? raw?.name ?? ''),
    sku: String(raw?.sku ?? ''),
    price: parsePriceVal(raw?.price),
    boughtAt: parseDateVal(raw?.boughtAt),
    orderId: String(raw?.orderId ?? ''),
    url: cleanUrl(raw?.url),
    imgUrl: cleanUrl(raw?.imgUrl, true),
    imgFallback: cleanUrl(raw?.imgFallback, true),
  };
  const check = isClothingItem(norm.rawTitle, norm.sku);
  const combined = `${norm.rawTitle} ${norm.sku}`;
  const cat = inferCat(combined);
  const color = matchColorOnly(norm.sku) || matchColorOnly(norm.rawTitle) || normalizeColor('');
  const warmth = inferWarmth(combined, cat);
  const occasions = inferOccasions(combined);
  const material = inferMaterial(combined, cat);
  const name = cleanProductName(norm.rawTitle, norm.sku, cat, color);
  const source = {
    platform: norm.platform,
    price: norm.price,
    boughtAt: norm.boughtAt,
    sku: norm.sku,
    url: norm.url,
    orderId: norm.orderId,
    rawTitle: norm.rawTitle,
    imgUrl: norm.imgUrl,
    imgFallback: norm.imgFallback,
    fp: itemFingerprint(norm),
  };
  return {
    keep: check.isClothing,
    skipReason: check.reason,
    name,
    cat,
    color,
    warmth,
    occasions,
    material,
    source,
  };
}

export function isDuplicateOrderItem(draft, existingItems) {
  const fp = draft?.source?.fp;
  const rt = String(draft?.source?.rawTitle ?? '').replace(/\s+/g, '').toLowerCase();
  const sk = String(draft?.source?.sku ?? '').replace(/\s+/g, '').toLowerCase();
  const pl = String(draft?.source?.platform ?? '').trim().toLowerCase();
  const nm = String(draft?.name ?? '').trim();

  for (const it of existingItems ?? []) {
    if (fp && it.source?.fp && it.source.fp === fp) return true;
    const itRt = String(it.source?.rawTitle ?? '').replace(/\s+/g, '').toLowerCase();
    const itSk = String(it.source?.sku ?? '').replace(/\s+/g, '').toLowerCase();
    const itPl = String(it.source?.platform ?? '').trim().toLowerCase();
    if (rt && itRt && itRt === rt && itSk === sk && (!pl || !itPl || pl === itPl)) return true;
    if (nm && it.name === nm) return true;
  }
  return false;
}

/** Builds a self-contained browser console / bookmarklet script wrapping web/shop-extractor.js. */
export function buildSyncSnippet(extractorSource) {
  const body = String(extractorSource ?? '').trim();
  return `(function __closetSyncRun(){try{${body}
var res=window.__closetExtractOrders(document,window);
var prev=Array.isArray(window.__closetCollected)?window.__closetCollected:[];
var seen={};var merged=[];
function pushAll(arr){for(var i=0;i<arr.length;i++){var x=arr[i];var k=(x.imgFallback||x.imgUrl||'')+'||'+(x.rawTitle||'').trim()+'||'+(x.sku||'').trim();if(seen[k])continue;seen[k]=1;merged.push(x);}}
pushAll(prev);pushAll(res.items||[]);window.__closetCollected=merged;
var payload={app:'closet-orders',version:1,platform:res.platform,pageUrl:res.pageUrl,extractedAt:new Date().toISOString(),items:merged};
var json=JSON.stringify(payload);
var old=document.getElementById('__closet-sync-bar');if(old)old.remove();
var bar=document.createElement('div');bar.id='__closet-sync-bar';
bar.style.cssText='position:fixed;right:14px;bottom:14px;z-index:2147483647;background:#FAF9F6;color:#1D1D1B;border:1px solid #E7E3DC;border-radius:12px;padding:12px 14px;box-shadow:0 8px 28px rgba(0,0,0,.18);font:13px/1.4 -apple-system,sans-serif;max-width:300px;';
var row=document.createElement('div');row.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;';
var title=document.createElement('strong');title.textContent='衣橱同步 · 已提取 '+merged.length+' 件';
var close=document.createElement('button');close.textContent='×';close.style.cssText='border:0;background:none;font-size:18px;cursor:pointer;color:#8D8A83;padding:0 4px;';
close.onclick=function(){bar.remove();};row.appendChild(title);row.appendChild(close);
var btns=document.createElement('div');btns.style.cssText='display:flex;flex-wrap:wrap;gap:6px;';
function mkBtn(txt,primary,fn){var b=document.createElement('button');b.textContent=txt;b.style.cssText='border-radius:16px;padding:6px 12px;font-size:12px;cursor:pointer;border:1px solid #1D1D1B;'+(primary?'background:#1D1D1B;color:#fff;':'background:transparent;color:#1D1D1B;');b.onclick=fn;return b;}
var msg=document.createElement('div');msg.style.cssText='font-size:11px;color:#5E7363;margin-top:6px;';
btns.appendChild(mkBtn('复制同步数据',true,function(){
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(function(){msg.textContent='已复制，回「衣橱」粘贴即可';},fallbackCopy);}
  else fallbackCopy();
  function fallbackCopy(){var ta=document.createElement('textarea');ta.value=json;ta.style.cssText='position:fixed;opacity:0;';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');msg.textContent='已复制，回「衣橱」粘贴即可';}catch(e){msg.textContent='复制受限，请点下载 JSON';}ta.remove();}
}));
btns.appendChild(mkBtn('下载 JSON',false,function(){
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([json],{type:'application/json'}));a.download='closet-orders.json';document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},2000);msg.textContent='已下载 closet-orders.json';
}));
btns.appendChild(mkBtn('再读一次',false,function(){__closetSyncRun();}));
bar.appendChild(row);bar.appendChild(btns);bar.appendChild(msg);document.body.appendChild(bar);
}catch(e){alert('提取失败：'+(e&&e.message||e));}})();`;
}

export function buildBookmarklet(extractorSource) {
  return 'javascript:' + encodeURIComponent(buildSyncSnippet(extractorSource));
}

export function formatCostPerWear(price, wearCount = 0) {
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return '';
  const pStr = Number.isInteger(p) ? String(p) : String(Math.round(p * 100) / 100);
  if (wearCount > 0) {
    const raw = p / wearCount;
    const perStr = raw < 10 && !Number.isInteger(raw) ? raw.toFixed(1).replace(/\.0$/, '') : String(Math.round(raw));
    return `¥${pStr} · 每次 ¥${perStr}`;
  }
  return `¥${pStr} · 还没穿过`;
}
