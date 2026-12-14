package com.jobmonitor.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

/** What both screens share: a WebView with file uploads (resume, attachments) and the back button. */
public abstract class WebActivity extends Activity {
  private static final int PICK_FILES = 41;
  protected WebView web;
  private ValueCallback<Uri[]> pending;

  protected WebView newWebView() {
    WebView w = new WebView(this);
    w.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    WebSettings s = w.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(true);
    s.setSupportMultipleWindows(false); // target=_blank links come through shouldOverrideUrlLoading
    s.setBuiltInZoomControls(true);
    s.setDisplayZoomControls(false);
    w.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        if (pending != null) pending.onReceiveValue(null);
        pending = cb;
        try { startActivityForResult(p.createIntent(), PICK_FILES); }
        catch (ActivityNotFoundException e) { pending = null; Toast.makeText(WebActivity.this, "No app to pick files with.", Toast.LENGTH_LONG).show(); return false; }
        return true;
      }
    });
    return w;
  }

  @Override protected void onActivityResult(int req, int result, Intent data) {
    if (req == PICK_FILES && pending != null) {
      pending.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
      pending = null;
      return;
    }
    super.onActivityResult(req, result, data);
  }

  protected void openOutside(Uri u) {
    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); }
    catch (ActivityNotFoundException e) { Toast.makeText(this, "No app opens " + u.getScheme() + " links.", Toast.LENGTH_LONG).show(); }
  }

  @SuppressWarnings("deprecation")
  @Override public void onBackPressed() {
    if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
  }
}
