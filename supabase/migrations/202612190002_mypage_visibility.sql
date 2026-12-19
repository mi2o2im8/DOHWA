begin;

-- 마이페이지 탭별 공개 설정. 행이 없는 기존 계정에도 같은 기본값을 적용합니다.
create table public.mypage_visibility (
    user_id uuid primary key references auth.users(id) on delete cascade,
    portfolio boolean not null default true,
    clips boolean not null default true,
    posts boolean not null default false,
    character boolean not null default false
);

alter table public.mypage_visibility enable row level security;
revoke all on public.mypage_visibility from public, anon, authenticated;
grant select, insert, update on public.mypage_visibility to authenticated;

create policy mypage_visibility_read on public.mypage_visibility for select to authenticated
    using ((select auth.uid()) = user_id);
create policy mypage_visibility_insert on public.mypage_visibility for insert to authenticated
    with check ((select auth.uid()) = user_id);
create policy mypage_visibility_update on public.mypage_visibility for update to authenticated
    using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 공개 목록 조회는 기존 RPC를 쓰고, 등록 폼에서는 본인 행만 읽고 저장합니다.
grant select, insert, update on public.artist_public_profiles to authenticated;
create policy artist_profiles_read_own on public.artist_public_profiles for select to authenticated
    using ((select auth.uid()) = id);
create policy artist_profiles_insert_own on public.artist_public_profiles for insert to authenticated
    with check ((select auth.uid()) = id);
create policy artist_profiles_update_own on public.artist_public_profiles for update to authenticated
    using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- 공개 작가 목록과 상세에서도 잠근 포트폴리오의 작품 카드가 빠지도록 처리합니다.
alter function public.artist_directory(uuid, text, text, text, text, integer)
    rename to artist_directory_with_works;
revoke all on function public.artist_directory_with_works(uuid, text, text, text, text, integer)
    from public, anon, authenticated;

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
    select a.id, a.name, a.bio, a.field, a.style, a.mood,
           case when coalesce(v.portfolio, true) then a.works else '[]'::jsonb end
    from public.artist_directory_with_works(p_id, p_query, p_field, p_style, p_mood, p_offset)
         with ordinality a
    left join public.mypage_visibility v on v.user_id = a.id
    order by a.ordinality;
$$;

revoke all on function public.artist_directory(uuid, text, text, text, text, integer) from public;
grant execute on function public.artist_directory(uuid, text, text, text, text, integer)
    to anon, authenticated;

commit;
