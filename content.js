"use strict";

// ?s= の値を読み取り、入力欄に入れて送信し、URL から s を取り除く。
// document_start で実行し、サイトのスクリプトが URL を書き換える前に値を確保する。

(() => {
  const PARAM = "s";
  const GUARD_KEY = "adon-autosend:last";
  const GUARD_TTL_MS = 60 * 1000;

  const SITES = {
    "gemini.google.com": {
      conversation: /^\/app\/[^/]+/,
      editor: [
        'rich-textarea .ql-editor[contenteditable="true"]',
        '.ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
      ],
      send: [
        "button.send-button",
        'button[aria-label*="送信"]',
        'button[aria-label*="Send"]',
      ],
    },
    "claude.ai": {
      conversation: /^\/chat\//,
      editor: [
        'div.ProseMirror[contenteditable="true"]',
        'div[contenteditable="true"]',
      ],
      send: [
        'button[aria-label="Send message"]',
        'button[aria-label="メッセージを送信"]',
        'button[aria-label*="Send"]',
        'button[aria-label*="送信"]',
      ],
    },
    "chatgpt.com": {
      conversation: /\/c\//,
      editor: [
        '#prompt-textarea[contenteditable="true"]',
        "#prompt-textarea",
        'div.ProseMirror[contenteditable="true"]',
      ],
      send: [
        'button[data-testid="send-button"]',
        "#composer-submit-button",
      ],
    },
  };
  SITES["chat.openai.com"] = SITES["chatgpt.com"];

  const log = (...a) => console.info("[adon-autosend]", ...a);

  // 同じ文書で二度走らせない
  if (window.__adonAutosendRan) return;
  window.__adonAutosendRan = true;

  const site = SITES[location.hostname];
  if (!site) return;

  const query = new URL(location.href).searchParams.get(PARAM);
  if (query === null) return;

  // ---- URL から s を除く ----
  function stripQuery() {
    const url = new URL(location.href);
    if (!url.searchParams.has(PARAM)) return;
    url.searchParams.delete(PARAM);
    history.replaceState(history.state, "", url.href);
  }

  // SPA のルーターが遷移のときに s を付け直すことがあるため、60 秒間見張って除く
  function stripQueryRepeatedly() {
    stripQuery();
    const end = Date.now() + 60 * 1000;
    const id = setInterval(() => {
      stripQuery();
      if (Date.now() > end) clearInterval(id);
    }, 300);
  }

  // ---- ループ防止: 同じタブで同じ文を短時間に再送しない ----
  function recentlySent(text) {
    try {
      const rec = JSON.parse(sessionStorage.getItem(GUARD_KEY) || "null");
      return !!rec && rec.q === text && Date.now() - rec.ts < GUARD_TTL_MS;
    } catch {
      return false;
    }
  }
  function markSent(text) {
    try {
      sessionStorage.setItem(GUARD_KEY, JSON.stringify({ q: text, ts: Date.now() }));
    } catch {
      /* sessionStorage が使えなくても URL の除去で再送は防げる */
    }
  }

  const text = query.trim();
  // 既存の会話のページでは送信しない（遷移で s が残った URL を再読み込みしたときの再送を防ぐ）
  const inConversation = site.conversation.test(location.pathname);
  if (text === "" || inConversation || recentlySent(text)) {
    log(
      text === "" ? `${PARAM} が空のため送信しない`
        : inConversation ? "会話のページのため送信しない"
        : "直前に送信済みのため送信しない",
    );
    stripQueryRepeatedly();
    return;
  }

  // ---- DOM ユーティリティ ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeoutMs, intervalMs = 200) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(intervalMs);
    }
    return null;
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findFirst(selectors, pred = () => true, label = "") {
    for (const s of selectors) {
      for (const el of document.querySelectorAll(s)) {
        if (isVisible(el) && pred(el)) {
          if (label) log(`${label}: ${s}`);
          return el;
        }
      }
    }
    return null;
  }

  const isTextArea = (el) => el instanceof HTMLTextAreaElement;
  const getText = (el) => (isTextArea(el) ? el.value : el.innerText || "");
  const norm = (s) => s.replace(/\s+/g, " ").trim();

  // 入力欄の中身が一定時間変わらなくなるまで待つ（サイト自身の ?q= 事前入力を待つため）
  async function waitStable(el, quietMs = 600, maxMs = 3000) {
    const end = Date.now() + maxMs;
    let last = getText(el);
    let since = Date.now();
    while (Date.now() < end) {
      await sleep(100);
      const cur = getText(el);
      if (cur !== last) {
        last = cur;
        since = Date.now();
      } else if (Date.now() - since >= quietMs) {
        return;
      }
    }
  }

  // 既存の中身を置き換えて text を入れる
  function setText(el, value) {
    el.focus();
    if (isTextArea(el)) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand("insertText", false, value);
  }

  // execCommand が効かないときの代替。DOM を直接書き換え、エディタの DOM 監視に拾わせる
  function setTextDom(el, value) {
    el.focus();
    el.replaceChildren(
      ...value.split("\n").map((line) => {
        const p = document.createElement("p");
        if (line) p.textContent = line;
        else p.appendChild(document.createElement("br"));
        return p;
      }),
    );
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  }

  const want = norm(text).slice(0, 50);
  const hasText = (el) => !!el && norm(getText(el)).includes(want);

  // 入力欄を毎回探し直して文を入れる。読み込み中の仮の画面が本来の画面に差し替わる場合に備え、
  // 500 ms おいた二度の確認で文が残っていれば完了とする。
  async function fillEditor(timeoutMs) {
    const end = Date.now() + timeoutMs;
    let attempt = 0;
    while (Date.now() < end) {
      const el = findFirst(site.editor);
      if (el && !hasText(el)) {
        attempt++;
        setText(el, text);
        await sleep(300);
        const cur = findFirst(site.editor);
        if (cur && !hasText(cur)) {
          log(`execCommand で入らなかったため DOM を直接書き換える（${attempt} 回目）`);
          setTextDom(cur, text);
          await sleep(300);
        }
      }
      if (hasText(findFirst(site.editor))) {
        await sleep(500);
        const cur = findFirst(site.editor);
        if (hasText(cur)) return cur;
      }
      await sleep(300);
    }
    return null;
  }

  function pressEnter(el) {
    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  // ---- 本体 ----
  async function run() {
    const editor = await waitFor(() => findFirst(site.editor, undefined, "入力欄"), 30000);
    if (!editor) {
      log("入力欄が見つからない");
      return;
    }

    log("事前入力の内容:", JSON.stringify(getText(editor).slice(0, 80)));
    await waitStable(editor);

    const filled = await fillEditor(15000);
    if (!filled) {
      log("入力欄に文を入れられなかった");
      return;
    }

    const button = await waitFor(
      () => findFirst(site.send, (b) => !b.disabled && b.getAttribute("aria-disabled") !== "true", "送信ボタン"),
      10000,
    );

    // 送信操作の直前に記録する。以後の再読み込みでは送信しない。
    markSent(text);
    if (button) {
      button.click();
    } else {
      log("送信ボタンが見つからないため Enter を送る");
      pressEnter(filled);
    }

    // 送信されたか（会話のページへ移ったか、入力欄から文が消えたか）を確認する
    const startPath = location.pathname;
    const sent = await waitFor(() => {
      if (location.pathname !== startPath) return true;
      return !hasText(findFirst(site.editor));
    }, 10000);
    log(sent ? "送信した" : "送信を確認できなかった");
  }

  const start = () =>
    run()
      .catch((e) => log("エラー", e))
      .finally(stripQueryRepeatedly);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
