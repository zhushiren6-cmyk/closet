package com.felix.closet

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.ScaleDrawable
import android.os.Bundle
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.FileOutputStream

/**
 * In-app shopping browser: lets the user log into Taobao / JD / PDD / etc., scroll their order list,
 * tap 「读取本页」 across pages to accumulate product cards, and return them to the web wardrobe.
 */
class OrderSyncActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var progress: ProgressBar
    private lateinit var titlePill: TextView
    private lateinit var uaBtn: Button
    private lateinit var statusLine: TextView
    private lateinit var readBtn: Button
    private lateinit var importBtn: Button

    private var platformName = "购物平台"
    private var mobileStartUrl = "https://main.m.taobao.com/olist/index.html"
    private var desktopStartUrl = ""
    private var defaultUa = ""
    private var desktopMode = false
    private var collected = JSONArray()
    private var extractorJs: String? = null

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        platformName = intent.getStringExtra("platformName")?.takeIf { it.isNotBlank() } ?: "购物平台"
        mobileStartUrl = intent.getStringExtra("url")?.takeIf { ShopBridge.isAllowedBrowserUrl(it) }
            ?: "https://main.m.taobao.com/olist/index.html"
        desktopStartUrl = intent.getStringExtra("desktopUrl")?.takeIf { ShopBridge.isAllowedBrowserUrl(it) } ?: ""

        val dark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val bg = Color.parseColor(if (dark) "#131312" else "#FAF9F6")
        val tile = Color.parseColor(if (dark) "#1F1E1C" else "#EFEDE8")
        val ink = Color.parseColor(if (dark) "#ECEAE5" else "#1D1D1B")
        val onInk = Color.parseColor(if (dark) "#131312" else "#FFFFFF")
        val sub = Color.parseColor(if (dark) "#8F8B84" else "#8D8A83")
        val line = Color.parseColor(if (dark) "#2A2826" else "#E7E3DC")
        val accent = Color.parseColor(if (dark) "#9DB5A2" else "#5E7363")

        WindowCompat.setDecorFitsSystemWindows(window, false)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
        }
        setContentView(root)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsetsCompat.CONSUMED
        }

        fun iconBtn(label: String, onClick: (View) -> Unit) = Button(this).apply {
            text = label
            textSize = 16f
            setTextColor(ink)
            background = null
            minWidth = 0; minHeight = 0
            setPadding(dp(10), dp(8), dp(10), dp(8))
            setOnClickListener(onClick)
        }

        // Top navigation bar
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), dp(6), dp(6), dp(6))
        }
        topBar.addView(iconBtn("✕") { confirmClose() })
        topBar.addView(iconBtn("←") { if (web.canGoBack()) web.goBack() else confirmClose() })

        titlePill = TextView(this).apply {
            text = platformName
            textSize = 13f
            setTextColor(ink)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(7), dp(12), dp(7))
            background = GradientDrawable().apply {
                setColor(tile)
                cornerRadius = dp(18).toFloat()
            }
            setOnClickListener { showUrlDialog() }
        }
        topBar.addView(titlePill, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(4); marginEnd = dp(4)
        })

        uaBtn = Button(this).apply {
            text = "电脑版"
            textSize = 12f
            setTextColor(sub)
            background = null
            minWidth = 0; minHeight = 0
            setPadding(dp(8), dp(8), dp(8), dp(8))
            setOnClickListener { toggleDesktopMode() }
        }
        topBar.addView(uaBtn)
        topBar.addView(iconBtn("↻") { web.reload() })
        topBar.addView(iconBtn("⋮") { anchor -> showMoreMenu(anchor) })
        root.addView(topBar)

        // 2dp horizontal progress bar
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            visibility = View.GONE
            progressDrawable = LayerDrawable(arrayOf(
                ColorDrawable(line),
                ScaleDrawable(ColorDrawable(accent), Gravity.START, 1f, -1f)
            ))
        }
        root.addView(progress, LinearLayout.LayoutParams(-1, dp(2)))

        // WebView
        val progressBar = progress
        web = WebView(this).apply {
            val wv = this
            setBackgroundColor(bg)
            defaultUa = settings.userAgentString
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(true)
                builtInZoomControls = true
                displayZoomControls = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                setSupportMultipleWindows(false)
                userAgentString = ShopBridge.cleanUserAgent(defaultUa, desktopMode)
            }
            CookieManager.getInstance().apply {
                setAcceptCookie(true)
                setAcceptThirdPartyCookies(wv, true)
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val u = request.url?.toString() ?: return true
                    return !ShopBridge.isAllowedBrowserUrl(u)
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    super.onPageFinished(view, url)
                    val title = view.title?.takeIf { it.isNotBlank() }
                    titlePill.text = title ?: (url ?: platformName)
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onProgressChanged(view: WebView, newProgress: Int) {
                    progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
                    progressBar.progress = newProgress
                }

                override fun onReceivedTitle(view: WebView, title: String?) {
                    if (!title.isNullOrBlank()) titlePill.text = title
                }
            }
        }
        root.addView(web, LinearLayout.LayoutParams(-1, 0, 1f))

        // Hairline divider
        root.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, dp(1)))

        // Bottom control bar
        val bottom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
            setPadding(dp(16), dp(10), dp(16), dp(12))
        }
        statusLine = TextView(this).apply {
            text = "登录${platformName}并滑到订单列表，点击「读取本页」"
            textSize = 12f
            setTextColor(sub)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        bottom.addView(statusLine)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(10), 0, 0)
        }
        readBtn = Button(this).apply {
            text = "读取本页"
            textSize = 14f
            isAllCaps = false
            setTextColor(ink)
            background = GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                setStroke(dp(1), ink)
                cornerRadius = dp(22).toFloat()
            }
            setPadding(dp(18), 0, dp(18), 0)
            setOnClickListener { readCurrentPage() }
        }
        importBtn = Button(this).apply {
            text = "导入 0 件"
            textSize = 14f
            isAllCaps = false
            setTextColor(onInk)
            isEnabled = false
            alpha = 0.35f
            background = GradientDrawable().apply {
                setColor(ink)
                cornerRadius = dp(22).toFloat()
            }
            setPadding(dp(18), 0, dp(18), 0)
            setOnClickListener { finishWithOrders() }
        }
        btnRow.addView(readBtn, LinearLayout.LayoutParams(0, dp(42), 1f).apply { marginEnd = dp(10) })
        btnRow.addView(importBtn, LinearLayout.LayoutParams(0, dp(42), 1f))
        bottom.addView(btnRow)
        root.addView(bottom)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else confirmClose()
            }
        })

        web.loadUrl(mobileStartUrl)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    private fun updateImportBtn() {
        val n = collected.length()
        importBtn.text = "导入 $n 件"
        importBtn.isEnabled = n > 0
        importBtn.alpha = if (n > 0) 1f else 0.35f
    }

    private fun toggleDesktopMode() {
        desktopMode = !desktopMode
        uaBtn.text = if (desktopMode) "手机版" else "电脑版"
        web.settings.userAgentString = ShopBridge.cleanUserAgent(defaultUa, desktopMode)
        val cur = web.url ?: ""
        if (desktopMode && desktopStartUrl.isNotEmpty() && cur.startsWith(mobileStartUrl.substringBefore('?'))) {
            web.loadUrl(desktopStartUrl)
        } else if (!desktopMode && desktopStartUrl.isNotEmpty() && cur.startsWith(desktopStartUrl.substringBefore('?'))) {
            web.loadUrl(mobileStartUrl)
        } else {
            web.reload()
        }
    }

    private fun showUrlDialog() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(web.url ?: mobileStartUrl)
            setSelection(text.length)
            setSingleLine(true)
        }
        AlertDialog.Builder(this)
            .setTitle("打开网址")
            .setView(input)
            .setNegativeButton("取消", null)
            .setPositiveButton("前往") { _, _ ->
                var u = input.text.toString().trim()
                if (u.isNotEmpty() && !u.startsWith("http://") && !u.startsWith("https://")) u = "https://$u"
                if (ShopBridge.isAllowedBrowserUrl(u)) web.loadUrl(u)
                else Toast.makeText(this, "只支持 http/https 网址", Toast.LENGTH_SHORT).show()
            }
            .show()
    }

    private fun showMoreMenu(anchor: View) {
        val menu = PopupMenu(this, anchor)
        menu.menu.add(0, 1, 0, "截屏给 AI 识别")
        menu.menu.add(0, 2, 1, "清除登录状态")
        menu.menu.add(0, 3, 2, "清空已读取列表")
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> captureScreenshotAndFinish()
                2 -> {
                    CookieManager.getInstance().removeAllCookies(null)
                    CookieManager.getInstance().flush()
                    WebStorage.getInstance().deleteAllData()
                    web.reload()
                    Toast.makeText(this, "已清除登录状态", Toast.LENGTH_SHORT).show()
                }
                3 -> {
                    collected = JSONArray()
                    updateImportBtn()
                    statusLine.text = "已清空读取列表"
                }
            }
            true
        }
        menu.show()
    }

    private fun loadExtractorJs(): String {
        extractorJs?.let { return it }
        val js = assets.open("web/shop-extractor.js").bufferedReader().use { it.readText() }
        extractorJs = js
        return js
    }

    private fun readCurrentPage() {
        readBtn.isEnabled = false
        statusLine.text = "正在读取本页商品…"
        val js = runCatching { loadExtractorJs() }.getOrElse {
            readBtn.isEnabled = true
            statusLine.text = "读取脚本加载失败"
            return
        }
        val script = "(function(){\n$js\n;return JSON.stringify(window.__closetExtractOrders(document, window));\n})();"
        web.evaluateJavascript(script) { raw ->
            readBtn.isEnabled = true
            try {
                if (raw == null || raw == "null") {
                    statusLine.text = "本页暂未读取到数据，可刷新或改用右上角 ⋮ 截屏识别"
                    return@evaluateJavascript
                }
                val jsonStr = JSONTokener(raw).nextValue() as? String
                if (jsonStr.isNullOrBlank()) {
                    statusLine.text = "本页返回为空，请滚动到订单区域后再试"
                    return@evaluateJavascript
                }
                val res = JSONObject(jsonStr)
                val incoming = res.optJSONArray("items") ?: JSONArray()
                val (merged, added) = ShopBridge.mergeCollectedItems(collected, incoming)
                collected = merged
                updateImportBtn()
                val pageCount = incoming.length()
                val total = collected.length()
                statusLine.text = if (pageCount == 0) {
                    "本页暂未检测到商品卡片，请滑到订单列表后再试（或点 ⋮ 截屏识别）"
                } else {
                    "本页读到 $pageCount 件，新增 $added 件，累计 $total 件"
                }
            } catch (e: Exception) {
                statusLine.text = "解析失败：${e.message ?: "请尝试右上角 ⋮ 截屏识别"}"
            }
        }
    }

    private fun finishWithOrders() {
        if (collected.length() == 0) return
        val payload = JSONObject()
            .put("app", "closet-orders")
            .put("version", 1)
            .put("platform", platformName)
            .put("items", collected)
        File(cacheDir, "pending_orders.json").writeText(payload.toString())
        setResult(RESULT_OK, Intent().putExtra("mode", "orders"))
        finish()
    }

    private fun captureScreenshotAndFinish() {
        if (web.width <= 0 || web.height <= 0) {
            Toast.makeText(this, "页面还没加载好", Toast.LENGTH_SHORT).show()
            return
        }
        val ok = runCatching {
            val bmp = Bitmap.createBitmap(web.width, web.height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            web.draw(canvas)
            FileOutputStream(File(cacheDir, "sync_shot.jpg")).use { out ->
                bmp.compress(Bitmap.CompressFormat.JPEG, 88, out)
            }
            bmp.recycle()
        }.isSuccess
        if (!ok) {
            Toast.makeText(this, "截屏失败", Toast.LENGTH_SHORT).show()
            return
        }
        setResult(RESULT_OK, Intent().putExtra("mode", "screenshot"))
        finish()
    }

    private fun confirmClose() {
        val n = collected.length()
        if (n == 0) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("还没导入这 $n 件")
            .setMessage("直接关闭会丢失本次已读取的商品。")
            .setNegativeButton("继续浏览", null)
            .setPositiveButton("直接关闭") { _, _ ->
                setResult(RESULT_CANCELED)
                finish()
            }
            .show()
    }
}
