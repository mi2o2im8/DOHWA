begin;

-- 공개본에는 합성된 프레임 시트만 추가합니다. 기존 작품은 NULL로 유지합니다.
alter table public.virtual_publications
    add column motion_sheet text
    check (
        char_length(motion_sheet) <= 1800000
        and motion_sheet ~ '^data:image/webp;base64,[A-Za-z0-9+/]+=*$'
    );

-- 기존 공개 처리와 움직임 저장이 함께 성공하거나 함께 롤백됩니다.
create function public.virtual_publish_motion(
    p_id uuid, p_title text, p_artist_name text, p_motion_sheet text
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
    if p_motion_sheet is null then
        raise exception 'Motion preview required' using errcode = '22004';
    end if;

    perform public.virtual_publish(p_id, p_title, p_artist_name);

    update public.virtual_publications
    set motion_sheet = p_motion_sheet
    where id = p_id and owner_id = auth.uid();
end;
$$;

-- 갤러리 목록 응답의 용량을 늘리지 않고 상세 진입 시 단건 조회합니다.
create function public.virtual_public_motion(p_id uuid)
returns text
language sql stable security definer set search_path = ''
as $$
    select motion_sheet from public.virtual_publications where id = p_id;
$$;

revoke all on function public.virtual_publish_motion(uuid, text, text, text),
    public.virtual_public_motion(uuid) from public, anon, authenticated;
grant execute on function public.virtual_publish_motion(uuid, text, text, text) to authenticated;
grant execute on function public.virtual_public_motion(uuid) to anon, authenticated;

commit;
