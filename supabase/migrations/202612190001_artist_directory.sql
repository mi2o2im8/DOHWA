begin;

-- 디렉터리에 공개 등록한 정보만 저장합니다. 마이페이지 프로필을 일괄 공개하지 않습니다.
-- 운영자가 작가의 공개 동의를 확인한 뒤 auth.users.id와 공개 필드를 등록합니다.
-- 공개를 해제하려면 이 테이블에서 해당 행을 삭제합니다.
create table public.artist_public_profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    name text not null check (char_length(btrim(name)) between 1 and 80),
    bio text not null default '' check (char_length(bio) <= 1000),
    field text[] not null default '{}' check (field <@ array['일러스트', '캐릭터', '배경', '웹툰']),
    style text[] not null default '{}' check (style <@ array['SD', '만화풍', '반실사']),
    mood text[] not null default '{}' check (mood <@ array['몽환적인', '따뜻한', '발랄한', '시원한'])
);

alter table public.artist_public_profiles enable row level security;
revoke all on public.artist_public_profiles from public, anon, authenticated;

create index stage_publications_artist_idx
    on public.stage_publications (owner_id, published_at desc, id);

-- 공개 등록 여부와 기존 발행 테이블을 확인하고 화면에 필요한 필드만 반환합니다.
create function public.artist_directory(
    p_id uuid default null,
    p_query text default '',
    p_field text default '',
    p_style text default '',
    p_mood text default '',
    p_offset integer default 0
)
returns table (id uuid, name text, bio text, field text[], style text[], mood text[], works jsonb)
language sql stable security definer set search_path = ''
as $$
    with artists as (
        select a.*
        from public.artist_public_profiles a
        where (p_id is null or a.id = p_id)
          and (p_field = '' or p_field = any(a.field))
          and (p_style = '' or p_style = any(a.style))
          and (p_mood = '' or p_mood = any(a.mood))
          and not exists (
              select 1
              from regexp_split_to_table(lower(normalize(left(btrim(p_query), 100))), '[[:space:]]+') as word
              where word <> ''
                and strpos(lower(normalize(concat_ws(' ', a.name,
                    array_to_string(a.field || a.style || a.mood, ' ')))), word) = 0
          )
        order by a.name, a.id
        limit 13 offset greatest(p_offset, 0)
    )
    select a.id, a.name, a.bio, a.field, a.style, a.mood,
           coalesce(w.items, '[]'::jsonb)
    from artists a
    cross join lateral (
        select jsonb_agg(jsonb_build_object(
            'id', work.id, 'kind', work.kind, 'title', work.title, 'src', work.src
        ) order by work.published_at desc, work.kind, work.id) as items
        from (
            select p.id, 'virtual' as kind, p.title, p.poster as src, p.published_at
            from public.virtual_publications p
            where p.owner_id = a.id
            union all
            select s.id, 'story', s.title, s.cover, s.published_at
            from public.stage_publications s
            where s.owner_id = a.id
            order by published_at desc, kind, id
            limit (case when p_id is null then 3 else null end)
        ) work
    ) w
    order by a.name, a.id;
$$;

revoke all on function public.artist_directory(uuid, text, text, text, text, integer)
    from public, anon, authenticated;
grant execute on function public.artist_directory(uuid, text, text, text, text, integer)
    to anon, authenticated;

commit;
