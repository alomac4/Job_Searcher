package com.jobmonitor.app;

import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Job Monitor on the phone: the PC runs the searches; this screen shows the PC's Job Monitor (home Wi-Fi or Tailscale).
 * First start: the PC's address and a 6-digit pairing code from the PC's Settings, traded once for the access token.
 */
public class MainActivity extends WebActivity {
  private SharedPreferences prefs;
  private String origin;
  private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
  private boolean foreground, waiting;
  private final Runnable reconnect = () -> {
    if (foreground && waiting) connectSaved();
  };

  private void connectSaved() {
    handler.removeCallbacks(reconnect);
    waiting = false;
    String server = prefs.getString("server", null), token = prefs.getString("token", null);
    if (server == null || token == null) showSetup(null); else showApp(server, token);
  }

  @Override protected void onResume() {
    super.onResume();
    foreground = true;
    if (waiting) handler.post(reconnect);
  }

  @Override protected void onPause() {
    foreground = false;
    handler.removeCallbacks(reconnect);
    super.onPause();
  }

  private void offline(WebView failed, String server) {
    if (web != failed || isFinishing() || isDestroyed()) return;
    waiting = true;
    web = null;
    LinearLayout panel = new LinearLayout(this);
    panel.setOrientation(LinearLayout.VERTICAL);
    panel.setGravity(Gravity.CENTER);
    panel.setPadding(dp(24), dp(40), dp(24), dp(24));
    panel.addView(text("Waiting for your PC", 24));
    panel.addView(text("Keep Job Monitor running on " + server + " and check Wi-Fi or Tailscale. Your pairing is saved. Retrying every 10 seconds.", 16));
    Button retry = new Button(this);
    retry.setText("Retry now");
    retry.setOnClickListener(v -> connectSaved());
    panel.addView(retry);
    Button change = new Button(this);
    change.setText("Pair with another PC");
    change.setOnClickListener(v -> showSetup(null));
    panel.addView(change);
    setContentView(panel);
    handler.post(() -> failed.destroy());
    if (foreground) handler.postDelayed(reconnect, 10000);
  }

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    prefs = getSharedPreferences("jobmonitor", MODE_PRIVATE);
    connectSaved();
  }

  // ---------------------------------------------------------------- setup
  private void showSetup(String error) {
    waiting = false;
    handler.removeCallbacks(reconnect);
    web = null;
    int pad = dp(20);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(pad, dp(40), pad, pad);
    TextView title = text("Connect to your PC", 24); title.setTypeface(Typeface.DEFAULT_BOLD);
    box.addView(title);
    box.addView(text("Job Monitor runs its searches on your PC. On the PC open Settings → Phone and other devices: switch on "
        + "\"Allow devices on my home network\", quit from the system tray and reopen Job Monitor, then press \"Show pairing code\".", 15));
    EditText addr = new EditText(this);
    addr.setHint("PC address, e.g. 192.168.1.20:3100");
    addr.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    addr.setText(prefs.getString("server", ""));
    box.addView(addr);
    EditText code = new EditText(this);
    code.setHint("6-digit pairing code");
    code.setInputType(InputType.TYPE_CLASS_NUMBER);
    box.addView(code);
    TextView err = text(error == null ? "" : error, 14);
    err.setTextColor(0xFFB3261E);
    Button go = new Button(this);
    go.setText("Connect");
    box.addView(go);
    box.addView(err);
    go.setOnClickListener(v -> {
      String server = normalize(addr.getText().toString());
      String c = code.getText().toString().replaceAll("\\D", "");
      if (server.isEmpty() || c.length() != 6) { err.setText("Enter the PC address and the 6 digits shown on the PC."); return; }
      go.setEnabled(false); err.setText("Connecting…");
      new Thread(() -> {
        String result;
        try { result = pair(server, c); } catch (Exception e) { result = "!" + "Can't reach " + server + " (" + e.getMessage() + "). Is the PC on, on the same Wi-Fi or Tailscale, and is phone access switched on?"; }
        final String r = result;
        runOnUiThread(() -> {
          if (r.startsWith("!")) { go.setEnabled(true); err.setText(r.substring(1)); return; }
          prefs.edit().putString("server", server).putString("token", r).apply();
          showApp(server, r);
        });
      }).start();
    });
    ScrollView sv = new ScrollView(this);
    sv.addView(box);
    setContentView(sv);
  }

  /** Returns the token, or "!message". */
  private static String pair(String server, String code) throws Exception {
    HttpURLConnection c = (HttpURLConnection) new URL("http://" + server + "/api/pair").openConnection();
    c.setInstanceFollowRedirects(false);
    c.setConnectTimeout(8000); c.setReadTimeout(8000);
    c.setRequestMethod("POST"); c.setDoOutput(true);
    c.setRequestProperty("Content-Type", "application/json");
    try (OutputStream o = c.getOutputStream()) { o.write(new JSONObject().put("code", code).toString().getBytes(StandardCharsets.UTF_8)); }
    int status = c.getResponseCode();
    InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
    String body = in == null ? "{}" : read(in);
    JSONObject j = new JSONObject(body.isEmpty() ? "{}" : body);
    if (status == 200 && j.optString("token").length() > 0) return j.getString("token");
    return "!" + j.optString("error", "The PC answered HTTP " + status + ".");
  }

  private static String normalize(String s) {
    s = s.trim().replaceFirst("^(?i)https?://", "").replaceAll("/.*$", "");
    if (s.isEmpty()) return s;
    return s.contains(":") ? s : s + ":3100";
  }

  // ---------------------------------------------------------------- the app
  private void showApp(String server, String token) {
    origin = "http://" + server;
    web = newWebView();
    web.addJavascriptInterface(new Bridge(), "JobMonitorAndroid");
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (u.toString().startsWith(origin + "/")) return false;
        openOutside(u); // employer pages ("Apply ↗") open in the phone's browser; the bridge stays on our pages only
        return true;
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (r.isForMainFrame()) offline(v, server);
      }
      @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, android.webkit.WebResourceResponse response) {
        if (r.isForMainFrame() && response.getStatusCode() >= 500) offline(v, server);
      }
    });
    setContentView(web);
    web.loadUrl(origin + "/#token=" + Uri.encode(token));
  }

  /** Called by the web UI's "Apply · autofill" button. */
  private class Bridge {
    @JavascriptInterface public void openApply(String url, String detailsJson) {
      openReviewed(url,detailsJson,null);
    }
    @JavascriptInterface public void openReviewed(String url, String detailsJson, String pdf) {
      if (pdf != null && (!pdf.startsWith("JVBERi") || pdf.length()>350000)) return;
      if (url == null || !url.startsWith("https://")) return;
      Intent i = new Intent(MainActivity.this, ApplyActivity.class);
      i.putExtra("url", url);
      i.putExtra("pdf",pdf);
      i.putExtra("details", detailsJson == null ? "{}" : detailsJson);
      startActivity(i);
    }
    @JavascriptInterface public void forgetPc() {
      runOnUiThread(() -> { prefs.edit().remove("token").apply(); showSetup(null); });
    }
  }

  // ---------------------------------------------------------------- helpers
  private TextView text(String s, int sp) {
    TextView t = new TextView(this);
    t.setText(s); t.setTextSize(sp); t.setPadding(0, dp(6), 0, dp(10)); t.setGravity(Gravity.START);
    t.setTextAlignment(View.TEXT_ALIGNMENT_VIEW_START);
    return t;
  }
  private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
  static String read(InputStream in) throws java.io.IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[8192]; int n;
    while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
    return b.toString("UTF-8");
  }
}
