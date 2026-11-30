/* ============================================================
   数字分身对话代理（v1.52.0）
   POST /functions/v1/twin-chat  { messages, lang, page }
   - 服务端持有 DEEPSEEK_API_KEY，前端永不接触
   - 入参校验 + IP 哈希限流（单 IP / 全站日上限）
   - 透传 DeepSeek 流式响应，转纯文本分块
   - 模型输出 [[MISS]] / [[OFF]] 标记时，去标记并记入 twin_questions
   ============================================================ */

import { buildSystemPrompt } from "../_shared/persona.ts";
import { allowedOrigins, corsHeaders } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const API_KEY = Deno.env.get("DEEPSEEK_API_KEY") ?? "";
const BASE_URL = (Deno.env.get("TWIN_BASE_URL") ?? "https://api.deepseek.com").replace(/\/+$/, "");
const MODEL = Deno.env.get("TWIN_MODEL") ?? "deepseek-chat";
const IP_LIMIT = Number(Deno.env.get("TWIN_IP_LIMIT") ?? "40");
const GLOBAL_LIMIT = Number(Deno.env.get("TWIN_GLOBAL_LIMIT") ?? "2000");
const IP_SALT = Deno.env.get("TWIN_IP_SALT") ?? "twin-salt-v1";
const UPSTREAM_TIMEOUT_MS = 25000;

const MAX_MESSAGES = 12;
const MAX_CHARS_PER_MESSAGE = 400;
const MAX_TOTAL_CHARS = 4000;
const MAX_TOKENS = 400;

type Msg = { role: "user" | "assistant"; content: string };

function json(body: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function err(code: string, message: string, status: number, origin: string | null): Response {
  return json({ error: { code, message } }, status, origin);
}

/* ---------- 入参 ---------- */
function validate(raw: unknown): { messages: Msg[]; lang: "zh" | "en"; page: string } | string {
  if (!raw || typeof raw !== "object") return "请求体必须是 JSON 对象";
  const obj = raw as Record<string, unknown>;
  const list = obj.messages;
  if (!Array.isArray(list) || list.length === 0) return "messages 不能为空";
  if (list.length > MAX_MESSAGES) return "对话轮次过多";

  const out: Msg[] = [];
  let total = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") return "消息格式错误";
    const m = item as Record<string, unknown>;
    const role = m.role;
    const content = typeof m.content === "string" ? m.content.trim() : "";
    if (role !== "user" && role !== "assistant") return "不支持的消息角色";
    if (!content) return "消息不能为空";
    if (content.length > MAX_CHARS_PER_MESSAGE) return "单条消息过长";
    total += content.length;
    out.push({ role, content });
  }
  if (total > MAX_TOTAL_CHARS) return "对话总长度超限";
  if (out[out.length - 1].role !== "user") return "最后一条必须是用户消息";

  const lang = obj.lang === "en" ? "en" : "zh";
  const page = obj.page === "modern" ? "modern" : "index";
  return { messages: out, lang, page };
}

/* ---------- 限流 ---------- */
async function hashIp(req: Request): Promise<string> {
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  const ip = (fwd.split(",")[0] || req.headers.get("cf-connecting-ip") || "unknown").trim();
  const data = new TextEncoder().encode(ip + "|" + IP_SALT);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function gate(ipHash: string): Promise<boolean> {
  if (!SUPABASE_URL || !SERVICE_KEY) return true; // 未配置服务端凭据时不阻塞本地调试
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/twin_gate`, {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_hash: ipHash, p_ip_limit: IP_LIMIT, p_global_limit: GLOBAL_LIMIT }),
    });
    if (!res.ok) return true; // 限流表异常时不误伤访客，靠全站预算兜底
    const data = await res.json();
    return data?.ok !== false;
  } catch {
    return true;
  }
}

/* ---------- 未答问题清单 ---------- */
function recordQuestion(question: string, lang: string, page: string, kind: string): void {
  if (!SUPABASE_URL || !SERVICE_KEY) return;
  const job = fetch(`${SUPABASE_URL}/rest/v1/twin_questions`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      question: question.slice(0, MAX_CHARS_PER_MESSAGE),
      lang,
      page,
      kind,
    }),
  }).catch(() => {});
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(job);
  else job.catch(() => {});
}

/* ---------- 主流程 ---------- */
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") {
    return err("METHOD_NOT_ALLOWED", "只支持 POST", 405, origin);
  }
  if (origin && allowedOrigins().indexOf(origin) === -1) {
    return err("FORBIDDEN_ORIGIN", "不在允许的来源列表", 403, origin);
  }
  if (!API_KEY) {
    return err("NOT_CONFIGURED", "服务端尚未配置模型密钥", 503, origin);
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return err("BAD_REQUEST", "请求体不是合法 JSON", 400, origin);
  }

  const parsed = validate(payload);
  if (typeof parsed === "string") {
    return err("BAD_REQUEST", parsed, 400, origin);
  }

  const allowed = await gate(await hashIp(req));
  if (!allowed) {
    return err("RATE_LIMITED", "今天的对话次数已用完，请明天再来", 429, origin);
  }

  const { messages, lang, page } = parsed;
  const lastQuestion = messages[messages.length - 1].content;

  const body = {
    model: MODEL,
    stream: true,
    temperature: 0.6,
    max_tokens: MAX_TOKENS,
    messages: [{ role: "system", content: buildSystemPrompt(lang) }, ...messages],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (_e) {
    clearTimeout(timer);
    return err("TIMEOUT", "模型响应超时，请稍后再试", 504, origin);
  }

  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    const status = upstream.status === 429 ? 429 : 502;
    const code = upstream.status === 429 ? "UPSTREAM_BUSY" : "UPSTREAM_ERROR";
    console.error("deepseek status", upstream.status);
    return err(code, "模型服务暂时不可用", status, origin);
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(ctl) {
      let sseBuffer = "";
      let headBuffer = "";
      let preview = "";
      let decided = false;
      let marker: "" | "miss" | "offtopic" = "";

      const emit = (text: string) => {
        const clean = text.replace(/\[\[MISS\]\]|\[\[OFF\]\]/g, "");
        if (!clean) return;
        if (preview.length < 160) preview += clean;
        ctl.enqueue(encoder.encode(clean));
      };

      const consume = (text: string, flush = false) => {
        if (decided) {
          emit(text);
          return;
        }
        headBuffer += text;
        const probe = headBuffer.replace(/^\s+/, "");
        if (!flush && probe.length < 8 && !probe.startsWith("[[OFF]]")) return;
        if (probe.startsWith("[[MISS]]")) {
          marker = "miss";
          headBuffer = probe.slice(8);
        } else if (probe.startsWith("[[OFF]]")) {
          marker = "offtopic";
          headBuffer = probe.slice(7);
        } else {
          headBuffer = probe;
        }
        decided = true;
        emit(headBuffer);
        headBuffer = "";
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });

          let idx: number;
          while ((idx = sseBuffer.indexOf("\n")) !== -1) {
            const line = sseBuffer.slice(0, idx).trim();
            sseBuffer = sseBuffer.slice(idx + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            try {
              const chunk = JSON.parse(data);
              const delta = chunk?.choices?.[0]?.delta?.content;
              if (typeof delta === "string" && delta) consume(delta);
            } catch {
              /* 忽略不完整/心跳行 */
            }
          }
        }
        consume("", true);
      } catch (_e) {
        // 上游中断：已输出的内容保留，直接收尾
        console.error("twin stream error", _e);
      } finally {
        clearTimeout(timer);
        try { ctl.close(); } catch { /* noop */ }
        if (marker) {
          recordQuestion(lastQuestion, lang, page, marker === "miss" ? "miss" : "offtopic");
        } else if (/没被写入资料|没被写进资料|没有收录|没被收录/.test(preview)) {
          // 模型偶尔忘写标记：按正文措辞兜底记为 miss，避免漏进未答清单
          recordQuestion(lastQuestion, lang, page, "miss");
        }
        try { reader.cancel(); } catch { /* noop */ }
      }
    },
    cancel() {
      clearTimeout(timer);
      controller.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      "x-twin-mode": "ai",
    },
  });
});
