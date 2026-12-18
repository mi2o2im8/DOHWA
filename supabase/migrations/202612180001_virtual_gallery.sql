begin;

-- 소유자 전용 편집본에서 공개용 대표 이미지만 복사합니다.
create table public.virtual_publications (
    id uuid primary key references public.my_characters(id) on delete cascade,
    owner_id uuid not null references auth.users(id) on delete cascade,
    title text not null check (char_length(title) between 1 and 80),
    artist_name text not null check (char_length(artist_name) between 1 and 80),
    poster text not null check (
        char_length(poster) <= 350000
        and poster ~ '^data:image/(webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$'
    ),
    published_at timestamptz not null default now()
);

create index virtual_publications_owner_idx on public.virtual_publications (owner_id);
create index virtual_publications_date_idx on public.virtual_publications (published_at desc, id);

create table public.virtual_publication_activity (
    publication_id uuid not null references public.virtual_publications(id) on delete cascade,
    viewer_id uuid not null references auth.users(id) on delete cascade,
    liked boolean not null default false,
    primary key (publication_id, viewer_id)
);
create index virtual_publication_activity_viewer_idx
    on public.virtual_publication_activity (viewer_id);

alter table public.virtual_publications enable row level security;
alter table public.virtual_publication_activity enable row level security;
revoke all on public.virtual_publications, public.virtual_publication_activity
    from public, anon, authenticated;

create function public.virtual_my_publications()
returns table (id uuid, title text, artist_name text)
language sql stable security definer set search_path = ''
as $$
    select p.id, p.title, p.artist_name
    from public.virtual_publications p
    where p.owner_id = auth.uid();
$$;

create function public.virtual_publish(p_id uuid, p_title text, p_artist_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
begin
    insert into public.virtual_publications as p (id, owner_id, title, artist_name, poster)
    select c.id, v_owner, btrim(p_title), btrim(p_artist_name), c.thumbnail
    from public.my_characters c
    where c.id = p_id and c.owner_id = v_owner
    on conflict (id) do update
        set title = excluded.title, artist_name = excluded.artist_name, poster = excluded.poster
        where p.owner_id = v_owner;

    if not found then
        raise exception 'Character not found' using errcode = '42501';
    end if;
end;
$$;

create function public.virtual_unpublish(p_id uuid)
returns void
language sql security definer set search_path = ''
as $$
    delete from public.virtual_publications
    where id = p_id and owner_id = auth.uid();
$$;

-- 공개 상세, 같은 작가 목록, 검색 결과에서 동일한 공개 필드만 반환합니다.
create function public.virtual_gallery_list(
    p_query text default '',
    p_sort text default 'recommended',
    p_offset integer default 0,
    p_id uuid default null,
    p_related_to uuid default null
)
returns table (
    id uuid, title text, artist_name text, poster text, like_count bigint, view_count bigint
)
language sql stable security definer set search_path = ''
as $$
    with counts as (
        select a.publication_id, count(*) as views, count(*) filter (where a.liked) as likes
        from public.virtual_publication_activity a
        group by a.publication_id
    )
    select p.id, p.title, p.artist_name, p.poster, coalesce(c.likes, 0), coalesce(c.views, 0)
    from public.virtual_publications p
    left join counts c on c.publication_id = p.id
    where (p_id is null or p.id = p_id)
      and (p_related_to is null or (
          p.id <> p_related_to
          and p.owner_id = (select r.owner_id from public.virtual_publications r where r.id = p_related_to)
      ))
      and (
          strpos(lower(normalize(p.title)), lower(normalize(left(btrim(p_query), 100)))) > 0
          or strpos(lower(normalize(p.artist_name)), lower(normalize(left(btrim(p_query), 100)))) > 0
      )
    order by
        case when p_sort = 'popular' then coalesce(c.likes::numeric / nullif(c.views, 0), 0) end desc,
        case when p_sort in ('popular', 'views') then coalesce(c.views, 0) end desc,
        case when p_sort = 'likes' then coalesce(c.likes, 0) end desc,
        p.published_at desc, p.id
    limit case when p_related_to is null then 25 else 6 end
    offset greatest(p_offset, 0);
$$;

-- 같은 계정의 중복 조회를 막고 좋아요 변경을 재시도해도 같은 상태를 유지합니다.
create function public.virtual_gallery_visit(p_id uuid, p_liked boolean default null)
returns table (liked boolean, like_count bigint, view_count bigint)
language plpgsql security definer set search_path = ''
as $$
declare
    v_viewer uuid := auth.uid();
begin
    if v_viewer is null then
        raise exception 'Sign in required' using errcode = '42501';
    end if;

    insert into public.virtual_publication_activity as a (publication_id, viewer_id, liked)
    select p.id, v_viewer, coalesce(p_liked, false)
    from public.virtual_publications p
    where p.id = p_id
    on conflict (publication_id, viewer_id) do update
        set liked = excluded.liked
        where p_liked is not null and a.liked is distinct from excluded.liked;

    return query
    select coalesce(bool_or(a.liked) filter (where a.viewer_id = v_viewer), false),
           count(*) filter (where a.liked), count(*)
    from public.virtual_publication_activity a
    where a.publication_id = p_id
    having count(*) > 0;
end;
$$;

revoke all on function
    public.virtual_my_publications(),
    public.virtual_publish(uuid, text, text),
    public.virtual_unpublish(uuid),
    public.virtual_gallery_list(text, text, integer, uuid, uuid),
    public.virtual_gallery_visit(uuid, boolean)
    from public, anon, authenticated;

grant execute on function public.virtual_gallery_list(text, text, integer, uuid, uuid)
    to anon, authenticated;
grant execute on function
    public.virtual_my_publications(),
    public.virtual_publish(uuid, text, text),
    public.virtual_unpublish(uuid),
    public.virtual_gallery_visit(uuid, boolean)
    to authenticated;

commit;
