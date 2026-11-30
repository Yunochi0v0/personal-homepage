/* CORS 白名单：线上 Pages 域名 + 本地预览端口。
   未命中白名单时不返回 Access-Control-Allow-Origin，浏览器侧直接拦截。 */

const DEFAULT_ORIGINS = [
  "https://yunochi0v0.github.io",
  "http://localhost:8124",
  "http://127.0.0.1:8124",
];

export function allowedOrigins(): string[] {
  const raw = Deno.env.get("ALLOWED_ORIGINS") ?? "";
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_ORIGINS;
}

export function corsHeaders(origin: string | null): Record<string, string> {
  const list = allowedOrigins();
  const ok = origin ? list.includes(origin) : true; // 无 Origin（curl / 同源）放行
  const h: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (ok && origin) h["Access-Control-Allow-Origin"] = origin;
  return h;
}
