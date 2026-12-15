package com.jobmonitor.app;

import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.MotionEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import android.app.AlertDialog;
import android.widget.Toast;

/**
 * The employer's application page with autofill: after each page load the shared autofill script runs in the
 * page's main frame with the user's details baked in. It fills empty fields and never submits, presses Next or
 * uploads files. The native bridge confirms AI requests and keeps PC credentials outside the page.
 */
public class ApplyActivity extends WebActivity {
  private String script;
  private TextView title;
  private String original, reviewedPdf;
  private boolean pending;
  private int generation;
  private void configure(String details) {
    try (InputStream in = getAssets().open("autofill.js")) {
      script = "(function () { var DATA = " + details + ";\n" + MainActivity.read(in) + "\n})();";
    } catch (Exception e) { script = null; }
  }

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    String url = getIntent().getStringExtra("url");
    String details = getIntent().getStringExtra("details");
    if (url == null || !url.startsWith("https://")) { finish(); return; }
    original = url;
    reviewedPdf = getIntent().getStringExtra("pdf");
    if (details != null && !"null".equals(details)) configure(details);

    LinearLayout root = new LinearLayout(this);
    root.setOrientation(LinearLayout.VERTICAL);
    LinearLayout bar = new LinearLayout(this);
    bar.setOrientation(LinearLayout.HORIZONTAL);
    bar.setGravity(Gravity.CENTER_VERTICAL);
    bar.setBackgroundColor(Color.rgb(0xF1, 0xF3, 0xF4));
    int p = Math.round(8 * getResources().getDisplayMetrics().density);
    bar.setPadding(p, p / 2, p / 2, p / 2);
    title = new TextView(this);
    title.setText(script == null ? "Job posting" : "Apply — autofill on");
    title.setSingleLine(true); title.setEllipsize(TextUtils.TruncateAt.END);
    bar.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
    Button browser = new Button(this); browser.setText("Browser");
    browser.setOnClickListener(v -> { String u = web.getUrl(); if (u != null) openOutside(Uri.parse(u)); });
    Button close = new Button(this); close.setText("Close");
    close.setOnClickListener(v -> finish());
    Button fill = new Button(this); fill.setText("Fill page");
    fill.setOnClickListener(v -> {
      if (web.getUrl() == null || !web.getUrl().startsWith("https://")) return;
      int page = generation;
      new Thread(() -> {
        try {
          String profile = request("applicant", null);
          runOnUiThread(() -> {
            if (isFinishing() || isDestroyed() || page != generation) return;
            configure(profile);
            web.evaluateJavascript("if(window.__jmFill){window.__jmFill(" + profile + ")}else{" + script + "}", null);
          });
        } catch (Exception ex) { runOnUiThread(() -> Toast.makeText(this, "Cannot load saved details from PC", Toast.LENGTH_LONG).show()); }
      }).start();
    });
    bar.addView(fill);
    bar.addView(browser); bar.addView(close);
    root.addView(bar);

    web = newWebView();
    web.addJavascriptInterface(new Taps(), "JobMonitorApply");
    web.setWebViewClient(new WebViewClient() {
      @Override public void onPageStarted(WebView v, String u, android.graphics.Bitmap icon) { generation++; }
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        String s = r.getUrl().getScheme();
        if ("https".equals(s) || "http".equals(s)) return false;   // stay in the apply screen (sign-in, next steps)
        openOutside(r.getUrl());                                     // mailto:, tel:, intent: ...
        return true;
      }
      @Override public void onPageFinished(WebView v, String u) {
        title.setText(v.getTitle() == null ? u : v.getTitle());
        if (script != null && u != null && u.startsWith("https://")) v.evaluateJavascript(script, null);
      }
    });
    root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
    setContentView(root);
    web.loadUrl(url);
  }

  private String request(String path, JSONObject body) throws Exception {
    android.content.SharedPreferences prefs = getSharedPreferences("jobmonitor", MODE_PRIVATE);
    HttpURLConnection c = (HttpURLConnection)new URL("http://" + prefs.getString("server","") + "/api/" + path).openConnection();
    c.setInstanceFollowRedirects(false);
    c.setConnectTimeout(10000); c.setReadTimeout(320000);
    c.setRequestProperty("Authorization","Bearer " + prefs.getString("token",""));
    try {
      if (body != null) {
        c.setRequestMethod("POST"); c.setDoOutput(true);
        c.setRequestProperty("Content-Type","application/json");
        try (java.io.OutputStream out = c.getOutputStream()) { out.write(body.toString().getBytes(StandardCharsets.UTF_8)); }
      }
      if (c.getResponseCode() != 200) throw new java.io.IOException("PC request failed");
      try (InputStream in = c.getInputStream()) { return MainActivity.read(in); }
    } finally { c.disconnect(); }
  }
  private void finishDraft(int page, String json) {
    pending = false;
    if (!isFinishing() && !isDestroyed() && page == generation)
      web.evaluateJavascript("window.__jmDraft && window.__jmDraft(" + json + ")",null);
  }

  /** A real tap at WebView pixels: some dropdown widgets ignore clicks made by scripts. */
  private class Taps {
    @JavascriptInterface public boolean hasResume() { return reviewedPdf != null; }
    @JavascriptInterface public void requestResume() {
      runOnUiThread(() -> {
        if (reviewedPdf == null || isFinishing() || web.getUrl() == null || !web.getUrl().startsWith("https://")) return;
        int page=generation;
        new AlertDialog.Builder(ApplyActivity.this).setTitle("Attach reviewed resume?")
          .setMessage("Share Resume.pdf with " + Uri.parse(web.getUrl()).getHost() + "?")
          .setNegativeButton("Cancel",(d,i)->sendResume(page,null))
          .setOnCancelListener(d->sendResume(page,null))
          .setPositiveButton("Attach",(d,i)->sendResume(page,reviewedPdf)).show();
      });
    }
    @JavascriptInterface public void letterPdf(String text) {
      if (text == null || text.length()>5000) return;
      runOnUiThread(()->{
        if (pending || script==null || web.getUrl()==null || !web.getUrl().startsWith("https://")) return;
        pending=true;
        int page=generation;
        new AlertDialog.Builder(ApplyActivity.this).setTitle("Attach cover letter?")
          .setMessage("Prepare Cover-Letter.pdf on your PC for " + Uri.parse(web.getUrl()).getHost() + "?\n\n" + text)
          .setNegativeButton("Cancel",(d,i)->finishDraft(page,"{\"error\":\"Cancelled\"}"))
          .setOnCancelListener(d->finishDraft(page,"{\"error\":\"Cancelled\"}"))
          .setPositiveButton("Attach",(d,i)->new Thread(()->{
            try {
              String result=request("cover-letter/pdf",new JSONObject().put("text",text));
              runOnUiThread(()->finishDraft(page,result));
            } catch(Exception ex) {
              runOnUiThread(()->finishDraft(page,"{\"error\":\"Check PC connection and shorten the letter to one page.\"}"));
            }
          }).start()).show();
      });
    }
    private void sendResume(int page, String pdf) {
      if (page == generation && !isDestroyed()) web.evaluateJavascript("window.__jmResume && window.__jmResume(" + (pdf == null ? "null" : JSONObject.quote(pdf)) + ")",null);
    }
    @JavascriptInterface public void draft(String question, int limit) {
      if (question == null || question.length() > 1200) return;
      runOnUiThread(() -> {
        if (pending || script == null || web.getUrl() == null || !web.getUrl().startsWith("https://")) return;
        pending = true;
        int page = generation;
        new AlertDialog.Builder(ApplyActivity.this).setTitle("Draft with AI?")
          .setMessage("Use the saved posting and resume evidence to answer:\n\n" + question)
          .setNegativeButton("Cancel",(d,i)->finishDraft(page,"{\"error\":\"Cancelled\"}"))
          .setOnCancelListener(d->finishDraft(page,"{\"error\":\"Cancelled\"}"))
          .setPositiveButton("Draft",(d,i)->new Thread(()->{
            try {
              String result = request("application-answer", new JSONObject().put("question",question).put("url",original).put("limit",limit));
              runOnUiThread(()->finishDraft(page,result));
            } catch(Exception ex) {
              runOnUiThread(()->finishDraft(page,"{\"error\":\"Check the PC connection and AI settings.\"}"));
            }
          }).start()).show();
      });
    }
    @JavascriptInterface public void click(float x, float y) {
      runOnUiThread(() -> {
        if (script == null || x < 0 || y < 0 || x > web.getWidth() || y > web.getHeight()) return;
        long t = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0);
        MotionEvent up = MotionEvent.obtain(t, t + 60, MotionEvent.ACTION_UP, x, y, 0);
        web.dispatchTouchEvent(down); web.dispatchTouchEvent(up);
        down.recycle(); up.recycle();
      });
    }
  }

  @Override protected void onDestroy() {
    if (web != null) { web.destroy(); web = null; }
    super.onDestroy();
  }
}
