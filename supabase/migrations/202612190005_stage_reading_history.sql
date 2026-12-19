begin;

-- 공개 작품을 읽는 위치와 선택을 계정별로 저장합니다.
create table public.stage_reading_history (
    reader_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    publication_id uuid not null references public.stage_publications(id) on delete cascade,
    publication_version timestamptz not null,
    checkpoint jsonb not null check (
        jsonb_typeof(checkpoint) = 'object'
        and ((checkpoint ?& array['episode', 'startEpisode', 'scene', 'line', 'total', 'turns', 'scores', 'history', 'choice'])) is true
        and (jsonb_typeof(checkpoint->'scores') = 'array') is true
        and (jsonb_typeof(checkpoint->'history') = 'array') is true
    ),
    updated_at timestamptz not null default statement_timestamp(),
    primary key (reader_id, publication_id)
);

create index stage_reading_history_recent_idx
    on public.stage_reading_history (reader_id, updated_at desc, publication_id);

alter table public.stage_reading_history enable row level security;
revoke all on public.stage_reading_history from public, anon, authenticated;
grant select, insert, update on public.stage_reading_history to authenticated;

create policy stage_reading_history_read_own on public.stage_reading_history
    for select to authenticated using ((select auth.uid()) = reader_id);
create policy stage_reading_history_insert_own on public.stage_reading_history
    for insert to authenticated with check ((select auth.uid()) = reader_id);
create policy stage_reading_history_update_own on public.stage_reading_history
    for update to authenticated
    using ((select auth.uid()) = reader_id)
    with check ((select auth.uid()) = reader_id);

-- 서버 시각을 사용하고 저장 도중 발행본이 갱신되면 이전 진행 위치의 덮어쓰기를 막습니다.
create function public.stage_update_reading_history()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if not exists (
        select 1 from public.stage_publications
        where id = new.publication_id and published_at = new.publication_version
    ) then
        raise exception 'The story publication was updated' using errcode = '23514';
    end if;

    new.updated_at := statement_timestamp();
    return new;
end;
$$;

create trigger stage_reading_history_set_updated_at
    before insert or update on public.stage_reading_history
    for each row execute function public.stage_update_reading_history();

-- 최근에 읽은 장르를 우선하고, 이미 읽은 작품은 같은 조건에서 뒤로 보냅니다.
-- 각 계정의 읽기 기록은 기존 RLS를 거쳐 현재 사용자에게만 보입니다.
create function public.stage_recommended_publications(p_limit integer default 5)
returns table (id uuid)
language sql stable security invoker set search_path = ''
as $$
    with recent as (
        select r.publication_id, r.updated_at
        from public.stage_reading_history r
        where r.reader_id = (select auth.uid())
        order by r.updated_at desc, r.publication_id
        limit 24
    ), interests as (
        select case when p.project->>'genre' = '미스터리' then '미스테리' else p.project->>'genre' end as genre,
               sum(1.0 / (1.0 + greatest(0, extract(epoch from (now() - r.updated_at))) / 604800)) as score
        from recent r
        join public.stage_publications p on p.id = r.publication_id
        group by 1
    )
    select p.id
    from public.stage_publications p
    left join interests i
        on i.genre = case when p.project->>'genre' = '미스터리' then '미스테리' else p.project->>'genre' end
    order by exists (
        select 1 from public.stage_reading_history r
        where r.reader_id = (select auth.uid()) and r.publication_id = p.id
    ), coalesce(i.score, 0) desc, p.published_at desc, p.id
    limit greatest(1, least(24, coalesce(p_limit, 5)));
$$;

revoke all on function public.stage_recommended_publications(integer) from public, anon, authenticated;
grant execute on function public.stage_recommended_publications(integer) to authenticated;

commit;
