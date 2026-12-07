package com.felix.closet

import android.annotation.SuppressLint
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.Charset
import kotlin.concurrent.thread

/**
 * The Android app is the web app (web/, bundled into assets at build time) in a WebView, plus what a WebView
 * cannot do on its own: pick photos, save a backup file, call model APIs without browser CORS limits,
 * browse shopping platforms to sync orders, fetch product images/metadata, and receive system shares.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSave: String? = null
    @Volatile private var pendingOrdersJson: String? = null
    @Volatile private var pendingShareJson: String? = null
    private val pendingLock = Any()

    private val pickOne = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        deliver(uri?.let { arrayOf(it) })
    }
    private val pickMany = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(50)) { uris ->
        deliver(uris.takeIf { it.isNotEmpty() }?.toTypedArray())
    }
    private val pickDoc = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        deliver(uri?.let { arrayOf(it) })
    }
    private val saveDoc = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val text = pendingSave; pendingSave = null
        if (uri == null || text == null) return@registerForActivityResult
        val ok = runCatching { contentResolver.openOutputStream(uri)!!.use { it.write(text.toByteArray()) } }.isSuccess
        Toast.makeText(this, if (ok) "备份已保存" else "保存失败", Toast.LENGTH_SHORT).show()
    }
    private val orderSyncLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode != RESULT_OK) return@registerForActivityResult
        val mode = res.data?.getStringExtra("mode") ?: return@registerForActivityResult
        if (mode == "orders") {
            val file = File(cacheDir, "pending_orders.json")
            val text = runCatching { file.takeIf { it.exists() }?.readText() }.getOrNull()
            file.delete()
            if (!text.isNullOrBlank()) {
                synchronized(pendingLock) { pendingOrdersJson = text }
                js("window.__closetOrdersReady && __closetOrdersReady()")
            }
        } else if (mode == "screenshot") {
            val file = File(cacheDir, "sync_shot.jpg")
            val bytes = runCatching { file.takeIf { it.exists() }?.readBytes() }.getOrNull()
            file.delete()
            if (bytes != null && bytes.isNotEmpty()) {
                val dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
                val payload = JSONObject().put("type", "images").put("images", JSONArray().put(dataUrl)).toString()
                synchronized(pendingLock) { pendingShareJson = payload }
                js("window.__closetShareReady && __closetShareReady()")
            }
        }
    }

    private fun deliver(uris: Array<Uri>?) { fileCallback?.onReceiveValue(uris); fileCallback = null }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val bg = if (dark) Color.parseColor("#131312") else Color.parseColor("#FAF9F6")

        WindowCompat.setDecorFitsSystemWindows(window, false)
        val root = FrameLayout(this).apply { setBackgroundColor(bg) }
        web = WebView(this).apply { setBackgroundColor(bg) }
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
        // Keep the page clear of the status bar, navigation bar and keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsetsCompat.CONSUMED
        }

        val loader = WebViewAssetLoader.Builder().addPathHandler("/", WebAssets(this)).build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = true
        }
        web.addJavascriptInterface(Bridge(), "ClosetAndroid")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == HOST) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } // links open in the browser
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                val images = params.acceptTypes.any { it.startsWith("image") }
                val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                runCatching {
                    val req = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                    when {
                        images && multiple -> pickMany.launch(req)
                        images -> pickOne.launch(req)
                        else -> pickDoc.launch(arrayOf(
                            "application/json",
                            "text/csv",
                            "text/comma-separated-values",
                            "text/tab-separated-values",
                            "text/plain",
                            "application/octet-stream"
                        ))
                    }
                }.onFailure { deliver(null) }
                return true
            }
        }

        // Back closes the top sheet/page inside the app first, then goes back to 今天, then leaves.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.closetBack ? closetBack() : false") { r ->
                    if (r != "true") { isEnabled = false; onBackPressedDispatcher.onBackPressed(); isEnabled = true }
                }
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl("https://$HOST/index.html")
        handleIncomingIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_SEND) {
            val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
            val subj = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()
            if (intent.type?.startsWith("text/") == true || !text.isNullOrEmpty()) {
                val combined = when {
                    !subj.isNullOrEmpty() && !text.isNullOrEmpty() && !text.contains(subj) -> "$subj\n$text"
                    !text.isNullOrEmpty() -> text
                    !subj.isNullOrEmpty() -> subj
                    else -> ""
                }
                if (combined.isNotEmpty()) {
                    val payload = JSONObject().put("type", "text").put("text", combined).toString()
                    synchronized(pendingLock) { pendingShareJson = payload }
                    js("window.__closetShareReady && __closetShareReady()")
                }
                intent.action = null
                return
            }
            @Suppress("DEPRECATION")
            val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            if (uri != null) {
                intent.action = null
                encodeSharedUris(listOf(uri))
            }
        } else if (action == Intent.ACTION_SEND_MULTIPLE) {
            @Suppress("DEPRECATION")
            val uris = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.take(10)
            if (!uris.isNullOrEmpty()) {
                intent.action = null
                encodeSharedUris(uris)
            }
        }
    }

    private fun encodeSharedUris(uris: List<Uri>) {
        thread {
            val arr = JSONArray()
            for (uri in uris) {
                val dataUrl = runCatching {
                    val raw = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return@runCatching null
                    if (raw.isEmpty() || raw.size > 20 * 1024 * 1024) return@runCatching null
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(raw, 0, raw.size, opts)
                    val maxDim = maxOf(opts.outWidth, opts.outHeight)
                    if (maxDim <= 0) {
                        return@runCatching if (raw.size <= 5 * 1024 * 1024 && ShopBridge.isValidImageBytes(raw, contentResolver.getType(uri))) {
                            "data:image/jpeg;base64," + Base64.encodeToString(raw, Base64.NO_WRAP)
                        } else null
                    }
                    var sample = 1
                    while (maxDim / sample > 2048) sample *= 2
                    val dec = BitmapFactory.Options().apply { inSampleSize = sample }
                    val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size, dec) ?: return@runCatching null
                    val scaled = if (maxOf(bmp.width, bmp.height) > 2048) {
                        val s = 2048f / maxOf(bmp.width, bmp.height)
                        Bitmap.createScaledBitmap(bmp, (bmp.width * s).toInt().coerceAtLeast(1), (bmp.height * s).toInt().coerceAtLeast(1), true)
                            .also { if (it !== bmp) bmp.recycle() }
                    } else bmp
                    val out = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 88, out)
                    scaled.recycle()
                    "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                }.getOrNull()
                if (dataUrl != null) arr.put(dataUrl)
            }
            if (arr.length() > 0) {
                val payload = JSONObject().put("type", "images").put("images", arr).toString()
                synchronized(pendingLock) { pendingShareJson = payload }
                js("window.__closetShareReady && __closetShareReady()")
            }
        }
    }

    private fun js(code: String) = runOnUiThread { if (!isDestroyed) web.evaluateJavascript(code, null) }

    inner class Bridge {
        /** POST to a model API from native code (no CORS). Answers with __closetNative(id, status, text); status -1 = timeout, -2 = network error. */
        @JavascriptInterface
        fun http(id: Int, url: String, headersJson: String, body: String, timeoutMs: Int) {
            thread {
                val (status, text) = try {
                    require(url.startsWith("https://")) { "只支持 https 接口" }
                    val c = URL(url).openConnection() as HttpURLConnection
                    c.requestMethod = "POST"
                    c.connectTimeout = 15000
                    c.readTimeout = timeoutMs.coerceIn(5000, 300000)
                    c.doOutput = true
                    val h = JSONObject(headersJson)
                    for (k in h.keys()) c.setRequestProperty(k, h.getString(k))
                    c.outputStream.use { it.write(body.toByteArray()) }
                    val code = c.responseCode
                    val s = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                    c.disconnect()
                    code to s
                } catch (e: SocketTimeoutException) {
                    -1 to "timeout"
                } catch (e: Exception) {
                    -2 to (e.message ?: e.javaClass.simpleName)
                }
                js("window.__closetNative && __closetNative($id, $status, ${JSONObject.quote(text)})")
            }
        }

        /** Opens the in-app shopping browser for a platform URL. */
        @JavascriptInterface
        fun openOrderSync(platformId: String, platformName: String, url: String, desktopUrl: String) {
            runOnUiThread {
                val intent = Intent(this@MainActivity, OrderSyncActivity::class.java).apply {
                    putExtra("platformId", platformId)
                    putExtra("platformName", platformName)
                    putExtra("url", url)
                    putExtra("desktopUrl", desktopUrl)
                }
                orderSyncLauncher.launch(intent)
            }
        }

        /** Returns and clears pending synced orders JSON produced by OrderSyncActivity. */
        @JavascriptInterface
        fun takePendingOrders(): String? = synchronized(pendingLock) {
            val v = pendingOrdersJson
            pendingOrdersJson = null
            v
        }

        /** Returns and clears pending shared text/images JSON. */
        @JavascriptInterface
        fun takePendingShare(): String? = synchronized(pendingLock) {
            val v = pendingShareJson
            pendingShareJson = null
            v
        }

        /** Downloads an image natively (with browser cookies & referer, no CORS), returning a data URL via __closetNative. */
        @JavascriptInterface
        fun fetchImage(id: Int, url: String, fallbackUrl: String, referer: String) {
            thread {
                val (status, text) = try {
                    val urls = listOf(url, fallbackUrl).map { it.trim() }.filter { it.isNotEmpty() }.distinct()
                    var result: Pair<Int, String>? = null
                    for (target in urls) {
                        val r = downloadImage(target, referer)
                        if (r.first in 200..299) { result = r; break }
                        if (result == null) result = r
                    }
                    result ?: (-2 to "没有可用图片地址")
                } catch (e: SocketTimeoutException) {
                    -1 to "timeout"
                } catch (e: Exception) {
                    -2 to (e.message ?: e.javaClass.simpleName)
                }
                js("window.__closetNative && __closetNative($id, $status, ${JSONObject.quote(text)})")
            }
        }

        /** Fetches a product page URL and extracts title, image URL, and price via __closetNative. */
        @JavascriptInterface
        fun fetchUrlMeta(id: Int, url: String) {
            thread {
                val (status, text) = try {
                    require(ShopBridge.isAllowedBrowserUrl(url)) { "只支持 http/https 链接" }
                    val (code, finalUrl, html) = fetchHtmlWithRedirects(url, 5)
                    if (code !in 200..299) code to html.take(200)
                    else code to ShopBridge.extractOgMeta(html, finalUrl).toString()
                } catch (e: SocketTimeoutException) {
                    -1 to "timeout"
                } catch (e: Exception) {
                    -2 to (e.message ?: e.javaClass.simpleName)
                }
                js("window.__closetNative && __closetNative($id, $status, ${JSONObject.quote(text)})")
            }
        }

        /** Lets the user pick where to save [text] (a backup). */
        @JavascriptInterface
        fun saveFile(name: String, text: String) {
            runOnUiThread { pendingSave = text; saveDoc.launch(name) }
        }

        /** The old native wardrobe in backup format, once; null when there is none or it was already moved. */
        @JavascriptInterface
        fun legacyBackup(): String? {
            val sp = getSharedPreferences("settings", MODE_PRIVATE)
            if (sp.getBoolean("migrated_to_web", false)) return null
            val json = File(filesDir, "closet.json").takeIf { it.exists() }?.readText()
            val imgDir = File(filesDir, "img")
            val out = Legacy.toBackup(json, { name -> File(imgDir, name).takeIf { it.isFile }?.readBytes() }, sp.all)
            if (out == null) sp.edit().putBoolean("migrated_to_web", true).apply()
            return out?.toString()
        }

        /** Called by the web side after the import succeeded; the old files stay on disk as a fallback. */
        @JavascriptInterface
        fun legacyDone() {
            getSharedPreferences("settings", MODE_PRIVATE).edit().putBoolean("migrated_to_web", true).apply()
        }
    }

    private fun downloadImage(startUrl: String, referer: String): Pair<Int, String> {
        require(ShopBridge.isAllowedBrowserUrl(startUrl)) { "不支持的图片地址" }
        return downloadImageLoop(startUrl, referer, MOBILE_CHROME_UA)
    }

    private fun downloadImageLoop(startUrl: String, referer: String, ua: String): Pair<Int, String> {
        var cur = startUrl
        for (hop in 0..3) {
            val c = (URL(cur).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                requestMethod = "GET"
                connectTimeout = 12000
                readTimeout = 20000
                setRequestProperty("User-Agent", ua)
                setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
                if (referer.isNotBlank() && ShopBridge.isAllowedBrowserUrl(referer)) setRequestProperty("Referer", referer)
                runCatching { CookieManager.getInstance().getCookie(cur) }.getOrNull()?.takeIf { it.isNotBlank() }?.let {
                    setRequestProperty("Cookie", it)
                }
            }
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                val next = ShopBridge.resolveUrl(loc, cur)
                if (!ShopBridge.isAllowedBrowserUrl(next)) return -2 to "非法跳转"
                cur = next
                continue
            }
            if (code !in 200..299) {
                c.disconnect()
                return code to "HTTP $code"
            }
            val ct = c.contentType
            val bytes = c.inputStream.use { readLimited(it, 5 * 1024 * 1024) }
            c.disconnect()
            if (bytes == null || !ShopBridge.isValidImageBytes(bytes, ct)) return -2 to "不是有效的图片"
            val mime = when {
                bytes.size >= 4 && bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() -> "image/png"
                bytes.size >= 12 && bytes[8] == 'W'.code.toByte() && bytes[9] == 'E'.code.toByte() -> "image/webp"
                bytes.size >= 3 && bytes[0] == 'G'.code.toByte() && bytes[1] == 'I'.code.toByte() -> "image/gif"
                else -> "image/jpeg"
            }
            return code to ("data:$mime;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP))
        }
        return -2 to "跳转次数过多"
    }

    private fun fetchHtmlWithRedirects(startUrl: String, maxHops: Int): Triple<Int, String, String> {
        var cur = startUrl
        for (hop in 0..maxHops) {
            val c = (URL(cur).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                requestMethod = "GET"
                connectTimeout = 12000
                readTimeout = 15000
                setRequestProperty("User-Agent", MOBILE_CHROME_UA)
                setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
                setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
                runCatching { CookieManager.getInstance().getCookie(cur) }.getOrNull()?.takeIf { it.isNotBlank() }?.let {
                    setRequestProperty("Cookie", it)
                }
            }
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                val next = ShopBridge.resolveUrl(loc, cur)
                if (!ShopBridge.isAllowedBrowserUrl(next)) return Triple(-2, cur, "非法跳转")
                cur = next
                continue
            }
            val ct = c.contentType ?: ""
            val bytes = (if (code < 400) c.inputStream else c.errorStream)?.use { readLimited(it, 256 * 1024) } ?: ByteArray(0)
            c.disconnect()
            val charsetName = Regex("charset=([A-Za-z0-9_-]+)", RegexOption.IGNORE_CASE).find(ct)?.groupValues?.get(1)
            val cs = runCatching { if (charsetName != null) Charset.forName(charsetName) else Charsets.UTF_8 }.getOrDefault(Charsets.UTF_8)
            return Triple(code, cur, String(bytes, cs))
        }
        return Triple(-2, cur, "跳转次数过多")
    }

    private fun readLimited(stream: java.io.InputStream, maxBytes: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = stream.read(buf)
            if (n < 0) break
            total += n
            if (total > maxBytes) return null
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    companion object {
        const val HOST = "appassets.androidplatform.net"
        private const val MOBILE_CHROME_UA =
            "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }
}

/** Serves assets/web/ with explicit MIME types (ES modules need text/javascript). */
class WebAssets(private val act: ComponentActivity) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse {
        val p = path.substringBefore('?').ifEmpty { "index.html" }
        return try {
            val type = MIME[p.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
            val text = type.startsWith("text/") || type.endsWith("json") || type.endsWith("javascript") || type.endsWith("manifest+json")
            WebResourceResponse(type, if (text) "utf-8" else null, act.assets.open("web/$p"))
        } catch (e: IOException) {
            WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())
        }
    }

    companion object {
        val MIME = mapOf(
            "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
            "json" to "application/json", "webmanifest" to "application/manifest+json", "png" to "image/png",
            "jpg" to "image/jpeg", "svg" to "image/svg+xml", "woff2" to "font/woff2", "txt" to "text/plain",
        )
    }
}
