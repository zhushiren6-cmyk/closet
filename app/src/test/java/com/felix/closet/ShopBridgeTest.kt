package com.felix.closet

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShopBridgeTest {
    @Test fun allowsOnlyHttpAndHttpsUrls() {
        assertTrue(ShopBridge.isAllowedBrowserUrl("https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm"))
        assertTrue(ShopBridge.isAllowedBrowserUrl("http://example.com/path"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("taobao://item.taobao.com/item.htm?id=1"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("tbopen://m.taobao.com"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("openapp.jdmobile://virtual"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("pinduoduo://com.xunmeng.pinduoduo"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("intent://scan/#Intent"))
        assertFalse(ShopBridge.isAllowedBrowserUrl("javascript:alert(1)"))
        assertFalse(ShopBridge.isAllowedBrowserUrl(""))
        assertFalse(ShopBridge.isAllowedBrowserUrl(null))
    }

    @Test fun cleansMobileAndDesktopUserAgents() {
        val wvUa = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
        val mobile = ShopBridge.cleanUserAgent(wvUa, desktop = false)
        assertFalse(mobile.contains("; wv"))
        assertTrue(mobile.contains("Android 14"))

        val desktop = ShopBridge.cleanUserAgent(wvUa, desktop = true)
        assertTrue(desktop.contains("Macintosh"))
        assertFalse(desktop.contains("Mobile"))
    }

    @Test fun mergesAndDeduplicatesCollectedItems() {
        val existing = JSONArray()
            .put(JSONObject().put("rawTitle", "黑色卫衣").put("sku", "黑 L").put("imgUrl", "https://img/1.jpg"))
        val incoming = JSONArray()
            .put(JSONObject().put("rawTitle", "黑色卫衣").put("sku", "黑 L").put("imgUrl", "https://img/1.jpg"))
            .put(JSONObject().put("rawTitle", "白色衬衫").put("sku", "白 M").put("imgUrl", "https://img/2.jpg"))
            .put(JSONObject().put("rawTitle", "")) // ignored

        val (merged, added) = ShopBridge.mergeCollectedItems(existing, incoming)
        assertEquals(1, added)
        assertEquals(2, merged.length())
        assertEquals("白色衬衫", merged.getJSONObject(1).getString("rawTitle"))
    }

    @Test fun extractsOpenGraphAndJsonLdMetadata() {
        val html = """
            <html>
              <head>
                <meta property="og:title" content="羊绒针织开衫 &amp; 羊毛外套" />
                <meta content="//cdn.shop.com/pics/cardigan.jpg" property="og:image" />
                <script type="application/ld+json">
                  {"@type":"Product","name":"羊绒针织开衫","image":["/assets/hd.jpg"],"offers":{"price":"329.50"}}
                </script>
              </head>
              <body><h1>羊绒针织开衫</h1></body>
            </html>
        """.trimIndent()
        val meta = ShopBridge.extractOgMeta(html, "https://m.shop.com/product/42")
        assertEquals("羊绒针织开衫", meta.getString("title"))
        assertEquals("https://m.shop.com/assets/hd.jpg", meta.getString("imgUrl"))
        assertEquals(329.5, meta.getDouble("price"), 0.001)

        val ogOnly = """
            <html><head>
              <meta property="og:title" content="牛仔直筒裤" />
              <meta property="og:image" content="//img.alicdn.com/a.jpg" />
            </head></html>
        """.trimIndent()
        val meta2 = ShopBridge.extractOgMeta(ogOnly, "https://detail.tmall.com/item.htm?id=1")
        assertEquals("牛仔直筒裤", meta2.getString("title"))
        assertEquals("https://img.alicdn.com/a.jpg", meta2.getString("imgUrl"))
    }

    @Test fun validatesImageMagicBytesAndRejectsHtmlErrorPages() {
        val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()) + ByteArray(20)
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) + ByteArray(20)
        val webp = "RIFF\u0000\u0000\u0000\u0000WEBP".toByteArray() + ByteArray(16)
        val html = "<!DOCTYPE html><html><body>403 Forbidden</body></html>".toByteArray()

        assertTrue(ShopBridge.isValidImageBytes(jpeg, "application/octet-stream"))
        assertTrue(ShopBridge.isValidImageBytes(png, "image/png"))
        assertTrue(ShopBridge.isValidImageBytes(webp, "image/webp"))
        assertFalse(ShopBridge.isValidImageBytes(html, "image/jpeg"))
        assertFalse(ShopBridge.isValidImageBytes(byteArrayOf(1, 2, 3), "image/jpeg"))
    }
}
