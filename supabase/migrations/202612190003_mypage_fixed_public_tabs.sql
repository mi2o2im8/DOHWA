begin;

-- 포트폴리오와 붓씬은 항상 공개합니다. 이전 설정에서 잠근 행도 복구합니다.
update public.mypage_visibility
set portfolio = true, clips = true
where not portfolio or not clips;

alter table public.mypage_visibility
    add constraint mypage_visibility_fixed_public_check check (portfolio and clips);

-- 작가 목록·상세는 기존 공개 발행본을 다시 그대로 반환합니다.
drop function public.artist_directory(uuid, text, text, text, text, integer);
alter function public.artist_directory_with_works(uuid, text, text, text, text, integer)
    rename to artist_directory;
grant execute on function public.artist_directory(uuid, text, text, text, text, integer)
    to anon, authenticated;

commit;
