begin;

-- 공개 게시글과 비공개 쓰기 권한
create table public.community_posts (
    id uuid primary key,
    owner_id uuid not null references auth.users(id) on delete cascade,
    author_name text not null check (char_length(author_name) between 1 and 40),
    category text not null check (category in (
        '원화', '일러스트', '만화', '이펙트', '애니메이션', '질문ㆍ피드백', '자유 게시판'
    )),
    title text not null check (char_length(btrim(title)) between 1 and 80),
    body text not null check (char_length(btrim(body)) between 1 and 3000),
    media jsonb not null default '[]' check (jsonb_typeof(media) = 'array'),
    search_text text generated always as (title || ' ' || body || ' ' || author_name) stored,
    created_at timestamptz not null default now()
);

create index community_posts_date_idx on public.community_posts (created_at desc, id);
create index community_posts_category_date_idx on public.community_posts (category, created_at desc, id);
alter table public.community_posts enable row level security;
revoke all on public.community_posts from public, anon, authenticated;
grant select on public.community_posts to anon, authenticated;
create policy community_posts_read on public.community_posts
    for select to anon, authenticated using (true);

-- 공개 커뮤니티에서 재생할 첨부 파일과 소유자별 업로드 폴더
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'dohwa-community-media', 'dohwa-community-media', true, 5242880,
    array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
);

create policy community_media_upload on storage.objects
    for insert to authenticated with check (
        bucket_id = 'dohwa-community-media'
        and split_part(name, '/', 1) = (select auth.uid())::text
        and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm)$'
    );

create policy community_media_owner_read on storage.objects
    for select to authenticated using (
        bucket_id = 'dohwa-community-media'
        and split_part(name, '/', 1) = (select auth.uid())::text
    );

-- 저장된 게시글의 첨부는 저장 실패 정리 또는 중복 요청으로 삭제하지 않습니다.
create policy community_media_remove_unused on storage.objects
    for delete to authenticated using (
        bucket_id = 'dohwa-community-media'
        and split_part(name, '/', 1) = (select auth.uid())::text
        and not exists (
            select 1
            from public.community_posts p
            where p.id::text = split_part(storage.objects.name, '/', 2)
              and p.media @> jsonb_build_array(jsonb_build_object('path', storage.objects.name))
        )
    );

-- 게시글 소유자, 실제 Storage 메타데이터 및 첨부 한도를 확인한 뒤 저장
create function public.community_save_post(
    p_id uuid,
    p_category text,
    p_title text,
    p_body text,
    p_paths text[],
    p_edit boolean default false
)
returns text[]
language plpgsql security definer set search_path = ''
as $$
declare
    v_owner uuid := auth.uid();
    v_previous public.community_posts%rowtype;
    v_name text;
    v_path text;
    v_mime text;
    v_size bigint;
    v_media jsonb := '[]';
    v_removed text[];
begin
    if v_owner is null then
        raise exception '로그인 후 게시글을 작성할 수 있어요.' using errcode = '42501';
    end if;
    if p_id is null or p_paths is null or cardinality(p_paths) > 2 then
        raise exception '첨부 파일 목록을 확인하거나 두 개 이하로 선택해 주세요.' using errcode = '22023';
    end if;
    select * into v_previous from public.community_posts where id = p_id for update;
    if (v_previous.id is not null and v_previous.owner_id <> v_owner)
       or (p_edit and v_previous.id is null) then
        raise exception '게시글 수정 권한을 확인해 주세요.' using errcode = '42501';
    end if;

    foreach v_path in array p_paths loop
        if v_path is null
           or split_part(v_path, '/', 1) <> v_owner::text
           or split_part(v_path, '/', 2) <> p_id::text
           or v_media @> jsonb_build_array(jsonb_build_object('path', v_path)) then
            raise exception '첨부 파일 목록을 확인해 주세요.' using errcode = '22023';
        end if;
        select o.metadata ->> 'mimetype', (o.metadata ->> 'size')::bigint into v_mime, v_size
        from storage.objects o
        where o.bucket_id = 'dohwa-community-media' and o.name = v_path;
        if v_size is null or v_size < 1 or v_mime is null then
            raise exception '업로드된 첨부 파일을 확인할 수 없어요.' using errcode = '22023';
        end if;
        if v_mime in ('image/jpeg', 'image/png', 'image/webp') and v_size <= 1048576 then
            v_media := v_media || jsonb_build_array(jsonb_build_object('path', v_path, 'type', 'image'));
        elsif v_mime in ('video/mp4', 'video/webm') and v_size <= 5242880 and cardinality(p_paths) = 1 then
            v_media := v_media || jsonb_build_array(jsonb_build_object('path', v_path, 'type', 'video'));
        else
            raise exception '이미지 2장(장당 1MB) 또는 영상 1개(5MB)까지 첨부할 수 있어요.' using errcode = '22023';
        end if;
    end loop;

    if v_previous.id is null then
        select nullif(btrim(p.nickname), '') into v_name
        from public.profiles p where p.id = v_owner;
        insert into public.community_posts (id, owner_id, author_name, category, title, body, media)
        values (p_id, v_owner, left(coalesce(v_name, '작가'), 40), p_category, btrim(p_title), btrim(p_body), v_media);
    else
        update public.community_posts
        set category = p_category, title = btrim(p_title), body = btrim(p_body), media = v_media
        where id = p_id;
    end if;

    select coalesce(array_agg(m ->> 'path'), array[]::text[]) into v_removed
    from jsonb_array_elements(v_previous.media) m
    where not (m ->> 'path' = any(p_paths));
    return v_removed;
end;
$$;

-- 게시글 삭제에 성공하면 해당 첨부의 Storage 경로를 돌려줍니다.
create function public.community_delete_post(p_id uuid)
returns text[]
language plpgsql security definer set search_path = ''
as $$
declare
    v_media jsonb;
begin
    delete from public.community_posts where id = p_id and owner_id = auth.uid()
    returning media into v_media;
    if not found then
        raise exception '게시글 삭제 권한을 확인해 주세요.' using errcode = '42501';
    end if;
    return array(select item ->> 'path' from jsonb_array_elements(v_media) item);
end;
$$;

revoke all on function public.community_save_post(uuid,text,text,text,text[],boolean)
    from public, anon, authenticated;
revoke all on function public.community_delete_post(uuid) from public, anon, authenticated;
grant execute on function public.community_save_post(uuid,text,text,text,text[],boolean) to authenticated;
grant execute on function public.community_delete_post(uuid) to authenticated;

commit;
