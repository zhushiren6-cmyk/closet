package com.felix.closet

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** Pure-Kotlin helpers for the shopping sync browser, image/metadata fetcher, and unit tests. */
object ShopBridge {
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    fun isAllowedBrowserUrl(url: String?): Boolean {
        val s = url?.trim() ?: return false
        if (s.isEmpty()) return false
        return try {
            val uri = URI(s)
            val scheme = uri.scheme?.lowercase() ?: return false
            (scheme == "http" || scheme == "https") && !uri.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }

    fun cleanUserAgent(defaultUa: String, desktop: Boolean): String {
        if (desktop) return DESKTOP_UA
        return defaultUa
            .replace("; wv", "")
            .replace(";wv", "")
            .replace(Regex("\\s{2,}"), " ")
            .trim()
    }

    private fun dedupeKey(obj: JSONObject): String {
        val img = obj.optString("imgFallback").ifEmpty { obj.optString("imgUrl") }.trim()
        val title = obj.optString("rawTitle").trim().lowercase()
        val sku = obj.optString("sku").trim().lowercase()
        return "$img||$title||$sku"
    }

    fun mergeCollectedItems(existing: JSONArray, incoming: JSONArray): Pair<JSONArray, Int> {
        val merged = JSONArray()
        val seen = HashSet<String>()
        for (i in 0 until existing.length()) {
            val obj = existing.optJSONObject(i) ?: continue
            seen.add(dedupeKey(obj))
            merged.put(obj)
        }
        var added = 0
        for (i in 0 until incoming.length()) {
            val obj = incoming.optJSONObject(i) ?: continue
            if (obj.optString("rawTitle").trim().isEmpty()) continue
            val key = dedupeKey(obj)
            if (seen.add(key)) {
                merged.put(obj)
                added++
            }
        }
        return merged to added
    }

    fun resolveUrl(raw: String?, baseUrl: String): String {
        var s = raw?.trim() ?: return ""
        if (s.isEmpty()) return ""
        if (s.startsWith("//")) s = "https:$s"
        return try {
            val u = URI(baseUrl).resolve(s)
            val sc = u.scheme?.lowercase() ?: return ""
            if (sc == "http" || sc == "https") u.toString() else ""
        } catch (_: Exception) {
            if (s.startsWith("http://") || s.startsWith("https://")) s else ""
        }
    }

    private fun decodeHtml(s: String): String = s
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace(Regex("&#(\\d+);")) { m ->
            m.groupValues[1].toIntOrNull()?.toChar()?.toString() ?: m.value
        }
        .replace(Regex("&#x([0-9a-fA-F]+);")) { m ->
            m.groupValues[1].toIntOrNull(16)?.toChar()?.toString() ?: m.value
        }

    private fun findMeta(html: String, key: String): String {
        val metaRe = Regex("<meta\\b([^>]+)>", RegexOption.IGNORE_CASE)
        val attrRe = Regex("""([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
        for (m in metaRe.findAll(html)) {
            val attrs = HashMap<String, String>()
            for (a in attrRe.findAll(m.groupValues[1])) {
                val k = a.groupValues[1].lowercase()
                val v = a.groupValues[2].ifEmpty { a.groupValues[3] }
                attrs[k] = v
            }
            val prop = attrs["property"]?.lowercase() ?: attrs["name"]?.lowercase() ?: continue
            if (prop == key.lowercase()) {
                val c = attrs["content"]?.trim() ?: ""
                if (c.isNotEmpty()) return decodeHtml(c)
            }
        }
        return ""
    }

    private fun extractLdProduct(html: String): Triple<String, String, Double?> {
        val scriptRe = Regex(
            """<script\b[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>([\s\S]*?)</script>""",
            RegexOption.IGNORE_CASE
        )
        for (m in scriptRe.findAll(html)) {
            val body = m.groupValues[1].trim()
            if (body.isEmpty()) continue
            val nodes = ArrayList<JSONObject>()
            runCatching {
                if (body.startsWith("[")) {
                    val arr = JSONArray(body)
                    for (i in 0 until arr.length()) arr.optJSONObject(i)?.let(nodes::add)
                } else {
                    val obj = JSONObject(body)
                    val g = obj.optJSONArray("@graph")
                    if (g != null) {
                        for (i in 0 until g.length()) g.optJSONObject(i)?.let(nodes::add)
                    } else {
                        nodes.add(obj)
                    }
                }
            }
            for (n in nodes) {
                val t = n.opt("@type")?.toString() ?: ""
                if (!t.contains("Product", ignoreCase = true)) continue
                val name = n.optString("name").trim()
                val imgAny = n.opt("image")
                val img = when (imgAny) {
                    is String -> imgAny
                    is JSONArray -> (0 until imgAny.length()).firstNotNullOfOrNull { idx ->
                        val v = imgAny.opt(idx)
                        when (v) {
                            is String -> v.takeIf { it.isNotBlank() }
                            is JSONObject -> v.optString("url").takeIf { it.isNotBlank() }
                            else -> null
                        }
                    } ?: ""
                    is JSONObject -> imgAny.optString("url")
                    else -> ""
                }.trim()
                val offAny = n.opt("offers")
                val offObj = when (offAny) {
                    is JSONObject -> offAny
                    is JSONArray -> offAny.optJSONObject(0)
                    else -> null
                }
                val priceRaw = offObj?.opt("price")?.toString() ?: offObj?.opt("lowPrice")?.toString() ?: ""
                val price = priceRaw.toDoubleOrNull()?.takeIf { it > 0 }
                if (name.isNotEmpty() || img.isNotEmpty() || price != null) {
                    return Triple(decodeHtml(name), decodeHtml(img), price)
                }
            }
        }
        return Triple("", "", null)
    }

    fun extractOgMeta(html: String, pageUrl: String): JSONObject {
        val (ldTitle, ldImg, ldPrice) = extractLdProduct(html)
        var title = ldTitle.ifEmpty { findMeta(html, "og:title") }
            .ifEmpty { findMeta(html, "twitter:title") }
        if (title.isEmpty()) {
            val h1 = Regex("<h1\\b[^>]*>([\\s\\S]*?)</h1>", RegexOption.IGNORE_CASE).find(html)
            if (h1 != null) title = decodeHtml(h1.groupValues[1].replace(Regex("<[^>]+>"), " ")).replace(Regex("\\s+"), " ").trim()
        }
        if (title.isEmpty()) {
            val t = Regex("<title\\b[^>]*>([\\s\\S]*?)</title>", RegexOption.IGNORE_CASE).find(html)
            if (t != null) title = decodeHtml(t.groupValues[1].replace(Regex("\\s+"), " ")).trim()
        }
        val rawImg = ldImg
            .ifEmpty { findMeta(html, "og:image") }
            .ifEmpty { findMeta(html, "twitter:image") }
        val imgUrl = resolveUrl(rawImg, pageUrl)

        var price = ldPrice
        if (price == null) {
            val metaPrice = findMeta(html, "product:price:amount").ifEmpty { findMeta(html, "og:price:amount") }
            price = metaPrice.toDoubleOrNull()?.takeIf { it > 0 }
        }

        val out = JSONObject()
        out.put("title", title.take(140))
        out.put("imgUrl", imgUrl)
        if (price != null) out.put("price", price)
        out.put("url", pageUrl)
        return out
    }

    fun isValidImageBytes(bytes: ByteArray, contentType: String?): Boolean {
        if (bytes.size < 16) return false
        val head = bytes.copyOfRange(0, minOf(bytes.size, 128)).toString(Charsets.ISO_8859_1).trimStart().lowercase()
        if (head.startsWith("<html") || head.startsWith("<!doctype") || head.startsWith("<head")
            || head.startsWith("<script") || head.startsWith("{\"") || head.startsWith("<svg")
        ) {
            return false
        }
        val b0 = bytes[0].toInt() and 0xFF
        val b1 = bytes[1].toInt() and 0xFF
        val b2 = bytes[2].toInt() and 0xFF
        val b3 = bytes[3].toInt() and 0xFF
        // JPEG
        if (b0 == 0xFF && b1 == 0xD8 && b2 == 0xFF) return true
        // PNG
        if (b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47) return true
        // GIF
        if (b0 == 'G'.code && b1 == 'I'.code && b2 == 'F'.code) return true
        // WEBP (RIFF....WEBP)
        if (b0 == 'R'.code && b1 == 'I'.code && b2 == 'F'.code && b3 == 'F'.code &&
            bytes[8].toInt() == 'W'.code && bytes[9].toInt() == 'E'.code &&
            bytes[10].toInt() == 'B'.code && bytes[11].toInt() == 'P'.code
        ) return true
        // AVIF / HEIF (....ftyp)
        if (bytes[4].toInt() == 'f'.code && bytes[5].toInt() == 't'.code &&
            bytes[6].toInt() == 'y'.code && bytes[7].toInt() == 'p'.code
        ) return true

        val ct = contentType?.lowercase()?.trim() ?: ""
        return ct.startsWith("image/") && !ct.contains("svg")
    }
}
