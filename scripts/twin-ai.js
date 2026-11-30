/* ============================================================
   数字分身 AI 客户端（v1.52.0）
   - 主站 index.html 与现代版 modern.html 共用
   - 流式输出（纯文本分块），20s 超时
   - 失败自动降级到页面自带的本地关键词引擎
   - 不写 localStorage，不存对话历史
   - 回滚开关：TWIN_AI_ENABLED = false → 直接使用本地引擎
   ============================================================ */
(function () {
  "use strict";

  var TWIN_AI_ENABLED = true;
  var SUPABASE_URL = "https://tepsjylpqzdpygknlyij.supabase.co";
  var ENDPOINT = SUPABASE_URL + "/functions/v1/twin-chat";
  var TIMEOUT_MS = 22000;
  var MIN_GAP_MS = 1200;
  var MAX_TURNS = 6;

  var NOTES = {
    rate: {
      zh: "今天聊得有点多，先切到离线模式回答你。",
      en: "We've hit today's limit — answering offline for now.",
    },
    offline: {
      zh: "AI 暂时连不上，先用离线模式回答你。",
      en: "Can't reach the AI right now — answering offline.",
    },
  };

  function lang(opts) {
    try {
      var v = opts.getLang && opts.getLang();
      return v === "en" ? "en" : "zh";
    } catch (e) {
      return "zh";
    }
  }

  function init(opts) {
    var body = opts.body;
    var form = opts.form;
    var input = opts.input;
    if (!body || !form || !input) return null;

    var C = opts.classes || { msg: "msg", user: "user", bot: "bot", innerSpan: false };
    var history = [];
    var pending = false;
    var lastSend = 0;
    var current = null; // { ctl, bubble }

    function bubble(who) {
      var div = document.createElement("div");
      div.className = (C.msg + " " + (who === "user" ? C.user : C.bot)).replace(/\s+$/, "");
      if (C.innerSpan) div.appendChild(document.createElement("span"));
      body.appendChild(div);
      body.scrollTop = body.scrollHeight;
      return div;
    }

    function target(el) {
      return C.innerSpan ? el.firstChild || el : el;
    }

    function push(text, who) {
      var el = bubble(who);
      target(el).textContent = text;
      body.scrollTop = body.scrollHeight;
      return el;
    }

    function typing() {
      var el = bubble("bot");
      el.classList.add("tw-typing");
      el.innerHTML =
        '<span class="tw-dot"></span><span class="tw-dot"></span><span class="tw-dot"></span>';
      body.scrollTop = body.scrollHeight;
      return el;
    }

    function note(el, key) {
      var l = lang(opts);
      var n = document.createElement("div");
      n.className = "twin-note";
      n.textContent = (NOTES[key] || NOTES.offline)[l];
      el.parentNode.insertBefore(n, el.nextSibling);
      body.scrollTop = body.scrollHeight;
      return n;
    }

    function setBusy(v) {
      pending = v;
      input.disabled = v;
      var btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = v;
    }

    function finish() {
      setBusy(false);
      body.setAttribute("aria-live", "polite");
      current = null;
    }

    function degrade(question, key) {
      var text = "";
      try {
        text = opts.fallback ? opts.fallback(question) : "";
      } catch (e) {
        text = "";
      }
      if (!text) text = lang(opts) === "en" ? "Let me answer offline for now." : "先用离线模式回答你。";
      var el = push(text, "bot");
      note(el, key || "offline");
      // 降级回答不写入上下文，避免污染后续 AI 对话；同时撤回这条提问，保持 user/assistant 交替
      if (history.length && history[history.length - 1].role === "user") history.pop();
    }

    function send(raw) {
      var q = String(raw || "").trim().slice(0, 400);
      if (!q || pending) return;
      var now = Date.now();
      if (now - lastSend < MIN_GAP_MS) return;
      lastSend = now;

      push(q, "user");
      input.value = "";
      history.push({ role: "user", content: q });
      if (history.length > MAX_TURNS * 2) history = history.slice(-MAX_TURNS * 2);

      var dots = typing();
      setBusy(true);
      body.setAttribute("aria-live", "off");

      var ctl = typeof AbortController === "function" ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (ctl) ctl.abort();
      }, TIMEOUT_MS);
      current = { ctl: ctl, bubble: dots };

      var payload = JSON.stringify({ messages: history, lang: lang(opts), page: opts.page || "index" });

      fetch(opts.endpoint || window.TWIN_ENDPOINT || ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        signal: ctl ? ctl.signal : undefined,
      })
        .then(function (res) {
          if (!res.ok) {
            var code = "";
            return res
              .json()
              .then(function (j) {
                code = (j && j.error && j.error.code) || "";
              })
              .catch(function () {})
              .then(function () {
                throw { kind: code === "RATE_LIMITED" ? "rate" : "offline" };
              });
          }
          return res;
        })
        .then(function (res) {
          if (!res.body || !res.body.getReader) {
            return res.text().then(function (t) {
              return { text: t, streamed: false };
            });
          }
          var reader = res.body.getReader();
          var decoder = new TextDecoder();
          var acc = "";
          var started = false;

          function step() {
            return reader.read().then(function (r) {
              if (r.done) return { text: acc, streamed: true };
              var piece = decoder.decode(r.value, { stream: true });
              if (!piece) return step();
              if (!started) {
                started = true;
                if (dots.parentNode) dots.parentNode.removeChild(dots);
                current.bubble = push("", "bot");
                body.setAttribute("aria-live", "off");
              }
              acc += piece;
              target(current.bubble).textContent = acc;
              body.scrollTop = body.scrollHeight;
              return step();
            });
          }
          return step();
        })
        .then(function (out) {
          clearTimeout(timer);
          var text = out && out.text ? out.text.trim() : "";
          if (!text) throw { kind: "offline" };
          if (dots.parentNode) dots.parentNode.removeChild(dots);
          if (!current.bubble || !current.bubble.parentNode) current.bubble = push("", "bot");
          target(current.bubble).textContent = text;
          history.push({ role: "assistant", content: text });
          finish();
        })
        .catch(function (e) {
          clearTimeout(timer);
          if (dots.parentNode) dots.parentNode.removeChild(dots);
          var streamBubble = current && current.bubble;
          var partial =
            streamBubble && streamBubble !== dots && streamBubble.parentNode
              ? target(streamBubble).textContent.trim()
              : "";
          if (partial) {
            // 已流出一部分就被中断：保留内容，不重复回答
            history.push({ role: "assistant", content: partial });
            finish();
            return;
          }
          if (streamBubble && streamBubble !== dots && streamBubble.parentNode) {
            streamBubble.parentNode.removeChild(streamBubble);
          }
          degrade(q, e && e.kind === "rate" ? "rate" : "offline");
          finish();
        });
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      send(input.value);
    });

    var suggests = opts.suggests;
    if (suggests) {
      suggests.addEventListener("click", function (e) {
        var btn = e.target.closest ? e.target.closest("button[data-q]") : null;
        if (!btn) return;
        send(btn.getAttribute("data-q"));
      });
    }

    if (opts.welcome) {
      push(opts.welcome[lang(opts)], "bot");
    }

    return { send: send };
  }

  window.TwinAI = { init: TWIN_AI_ENABLED ? init : function () { return null; }, enabled: TWIN_AI_ENABLED };
})();
