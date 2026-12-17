-- 공개 작품에는 마이버추얼의 플레이 표시에 필요한 값만 남깁니다.
create or replace function public.stage_publish(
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

    -- 공개본에는 렌더링용 이미지만 남기고 마이버추얼의 계정 데이터 참조는 제외합니다.
    insert into public.stage_publications (id, owner_id, project, cover)
    values (
        work_id,
        auth.uid(),
        jsonb_set(work_project, '{actors}', coalesce((
            select jsonb_agg(jsonb_build_object(
                'name', actor->'name',
                'thumbnail', actor->'thumbnail',
                'metric', actor->'metric'
            ) order by position)
            from jsonb_array_elements(work_project->'actors') with ordinality as cast_list(actor, position)
        ), '[]'::jsonb)),
        work_cover
    )
    on conflict (id) do update set
        project = excluded.project, cover = excluded.cover, published_at = statement_timestamp();
end;
$$;
