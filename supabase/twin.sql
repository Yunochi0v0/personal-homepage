-- ============================================================
-- 数字分身 AI（v1.52.0）
-- 1) twin_usage    限流计数（IP 哈希 + 日期，不存明文 IP）
-- 2) twin_questions 未答/越界问题清单（供站主补知识库）
-- 3) twin_gate      原子限流闸门（单 IP + 全站日上限）
-- 4) twin_prune     清理 30 天前数据（可选，Supabase Cron 调用）
-- 安全：两张表均开启 RLS 且不建 anon 策略，仅 service_role 可读写。
-- ============================================================

create table if not exists public.twin_usage (
  ip_hash text not null,
  day     date not null default current_date,
  count   integer not null default 0,
  primary key (ip_hash, day)
);

create table if not exists public.twin_questions (
  id         bigserial primary key,
  question   text not null,
  lang       text not null default 'zh',
  page       text not null default 'index',
  kind       text not null default 'miss',   -- miss=知识库没收录 / offtopic=越界或敏感
  status     text not null default 'new',    -- new / resolved / ignored
  created_at timestamptz not null default now()
);

create index if not exists twin_questions_created_idx
  on public.twin_questions (created_at desc);
create index if not exists twin_questions_kind_idx
  on public.twin_questions (kind, status);

alter table public.twin_usage     enable row level security;
alter table public.twin_questions enable row level security;
-- 不创建任何策略：anon / authenticated 一律无权限，只有 service_role 绕过 RLS。

-- 原子自增并返回是否放行。单 IP 与全站双阈值。
create or replace function public.twin_gate(
  p_hash         text,
  p_ip_limit     integer default 40,
  p_global_limit integer default 2000
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
  g integer;
begin
  insert into public.twin_usage (ip_hash, day, count)
  values (p_hash, current_date, 1)
  on conflict (ip_hash, day)
    do update set count = public.twin_usage.count + 1
  returning count into n;

  select coalesce(sum(count), 0) into g
  from public.twin_usage
  where day = current_date;

  return jsonb_build_object(
    'ok',      n <= p_ip_limit and g <= p_global_limit,
    'ip',      n,
    'global',  g,
    'ip_limit', p_ip_limit,
    'global_limit', p_global_limit
  );
end;
$$;

revoke all on function public.twin_gate(text, integer, integer) from anon, authenticated, public;
grant execute on function public.twin_gate(text, integer, integer) to service_role;

-- 清理旧数据，避免表无限增长。建议 Supabase Cron 每天跑一次：
--   select public.twin_prune(90);
create or replace function public.twin_prune(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.twin_usage where day < current_date - p_days;
  get diagnostics removed = row_count;
  delete from public.twin_questions
   where created_at < now() - make_interval(days => p_days)
     and status <> 'new';
  return removed;
end;
$$;

revoke all on function public.twin_prune(integer) from anon, authenticated, public;
grant execute on function public.twin_prune(integer) to service_role;

-- 显式授权：service_role 绕过 RLS，但仍需要表 / 序列权限
grant usage on schema public to service_role;
grant all on table public.twin_usage to service_role;
grant all on table public.twin_questions to service_role;
grant usage, select on sequence public.twin_questions_id_seq to service_role;

-- 站主查看未答问题清单：
--   select created_at, kind, lang, page, question
--   from public.twin_questions
--   where status = 'new'
--   order by created_at desc limit 50;
