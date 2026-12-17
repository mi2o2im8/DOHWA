-- 작성 중인 원본과 독자가 읽는 공개본은 별도 테이블에 저장합니다.
create table public.stage_drafts (
    id uuid primary key,
    owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    project jsonb not null check (
        jsonb_typeof(project) = 'object'
        and (jsonb_typeof(project->'episodes') = 'array') is true
    ),
    title text generated always as (project->>'title') stored,
    cover text not null default '',
    episode_id uuid not null,
    scene_id uuid not null,
    episode_number integer not null check (episode_number > 0),
    is_draft boolean not null default true,
    saved_at timestamptz not null default now(),
    unique (id, owner_id)
);

create table public.stage_publications (
    id uuid primary key,
    owner_id uuid not null default auth.uid(),
    project jsonb not null check (
        jsonb_typeof(project) = 'object'
        and (jsonb_typeof(project->'episodes') = 'array') is true
    ),
    title text generated always as (project->>'title') stored,
    cover text not null default '',
    episode_count integer generated always as (jsonb_array_length(project->'episodes')) stored,
    published_at timestamptz not null default now(),
    foreign key (id, owner_id) references public.stage_drafts(id, owner_id) on delete cascade
);

create index stage_drafts_owner_saved_idx
    on public.stage_drafts (owner_id, saved_at desc) where is_draft;

-- 접근 권한
alter table public.stage_drafts enable row level security;
alter table public.stage_publications enable row level security;

revoke all on public.stage_drafts, public.stage_publications from public, anon, authenticated;
grant select, insert, update on public.stage_drafts to authenticated;
grant select on public.stage_publications to anon, authenticated;
grant insert, update on public.stage_publications to authenticated;

create policy stage_drafts_read_own on public.stage_drafts for select to authenticated
    using ((select auth.uid()) = owner_id);
create policy stage_drafts_insert_own on public.stage_drafts for insert to authenticated
    with check ((select auth.uid()) = owner_id);
create policy stage_drafts_update_own on public.stage_drafts for update to authenticated
    using ((select auth.uid()) = owner_id)
    with check ((select auth.uid()) = owner_id);

create policy stage_publications_read on public.stage_publications for select to anon, authenticated
    using (true);
create policy stage_publications_insert_own on public.stage_publications for insert to authenticated
    with check ((select auth.uid()) = owner_id);
create policy stage_publications_update_own on public.stage_publications for update to authenticated
    using ((select auth.uid()) = owner_id)
    with check ((select auth.uid()) = owner_id);

-- 저장 시각은 서버에서 기록합니다.
create function public.stage_set_saved_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.saved_at := statement_timestamp();
    return new;
end;
$$;

create trigger stage_drafts_saved_at
before insert or update on public.stage_drafts
for each row execute function public.stage_set_saved_at();

-- 공개 버튼에서만 공개본을 갱신합니다. 두 쓰기는 함께 성공하거나 롤백됩니다.
create function public.stage_publish(
    work_id uuid, work_owner uuid, work_project jsonb, work_cover text,
    current_episode_id uuid, current_scene_id uuid, current_episode_number integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if work_owner is distinct from auth.uid() then
        raise insufficient_privilege using message = 'Invalid stage work owner';
    end if;

    insert into public.stage_drafts (
        id, owner_id, project, cover, episode_id, scene_id, episode_number, is_draft
    ) values (
        work_id, auth.uid(), work_project, work_cover,
        current_episode_id, current_scene_id, current_episode_number, false
    )
    on conflict (id) do update set
        project = excluded.project, cover = excluded.cover, episode_id = excluded.episode_id,
        scene_id = excluded.scene_id, episode_number = excluded.episode_number, is_draft = false;

    insert into public.stage_publications (id, owner_id, project, cover)
    values (work_id, auth.uid(), work_project, work_cover)
    on conflict (id) do update set
        project = excluded.project, cover = excluded.cover, published_at = statement_timestamp();
end;
$$;

revoke all on function public.stage_publish(uuid, uuid, jsonb, text, uuid, uuid, integer)
    from public, anon;
grant execute on function public.stage_publish(uuid, uuid, jsonb, text, uuid, uuid, integer)
    to authenticated;
