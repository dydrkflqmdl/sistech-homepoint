-- 답사: 엑셀 "1차 답사" 시트의 필지 목록을 올려 두고, 현장에서 필지마다 답사 결과(작물)와 메모를 적는다.
--
-- 답사 권한은 역할(role)과 별개다. auth.users.raw_app_meta_data의 "survey"가 JSON true인 계정만 쓴다(관리자도 켜야 쓴다).
-- app_metadata는 사용자가 스스로 바꿀 수 없는 칸이다. 권한은 app_role()처럼 auth.users에서 그때그때 읽는다(바꾸면 바로 적용).
-- 이 파일은 누구에게도 권한을 켜지 않는다(저장소가 공개라 누가 답사를 하는지 올리지 않는다). 켜는 방법은 README.
--
--   1) app_survey(): 지금 로그인한 사용자의 답사 권한(true/false). 다른 security definer 함수 안에서만 쓴다.
--      my_survey(): 화면이 로그인 뒤 부르는 RPC. app_survey()와 같은 값이다.
--   2) survey_parcels: 필지 표. 화면은 표를 직접 만지지 않고 RPC로만 읽고 쓴다(anon·authenticated 표 권한 없음, RLS 켬, 정책 없음).
--      필지 구분 키는 (PNU, 7자리 위도, 7자리 경도)다. 같은 PNU에 필지가 둘인 경우가 있기 때문이다.
--      파일 칸(sigun ~ photo)은 올릴 때마다 파일 값으로 바뀌고, 결과 칸(result, memo, result_by, result_by_name, result_at)은 앱에서만 바뀐다.
--      새 파일에 없는 필지는 지우지 않고 removed_at만 채운다(목록에서 빠짐). 다시 파일에 나오면 결과·메모와 함께 돌아온다.
--      모든 행 변경은 public.audit_log에 남는다(기존 감사 트리거).
--   3) list_survey, import_survey, save_survey: 맨 앞에서 로그인과 답사 권한을 확인하고, 없으면 거절한다.
--
-- Supabase CLI(db push)는 파일을 문장 단위로 실행한다(파일 전체가 한 트랜잭션이 아니다).
-- 그래서 모든 문장을 if not exists·create or replace·revoke·grant로 써서 다시 실행해도 결과가 같게 한다.

-- ===================================================================
-- 1) 답사 권한
-- ===================================================================

-- 로그인하지 않았거나(auth.uid() 없음) auth.users에 행이 없으면(지운 계정의 JWT가 아직 살아 있는 경우) false.
-- auth.users를 못 읽는 환경이면 app_role()처럼 JWT의 app_metadata.survey로 대신하고 경고(warning)를 남긴다.
create or replace function public.app_survey() returns boolean
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_meta jsonb;
begin
  if v_uid is null then
    return false;
  end if;
  begin
    select u.raw_app_meta_data into v_meta from auth.users u where u.id = v_uid;
    if not found then
      return false;
    end if;
  exception when others then
    raise warning using message = format('app_survey: auth.users를 읽지 못해 JWT의 survey를 씁니다. (%s: %s)', sqlstate, sqlerrm);
    v_meta := auth.jwt() -> 'app_metadata';
  end;
  -- JSON true만 권한이다. 문자열 "true"나 1은 권한이 아니다.
  return coalesce(v_meta -> 'survey' = 'true'::jsonb, false);
end
$$;

-- app_survey()를 authenticated에 열지 않으려고 security definer로 감싼다.
create or replace function public.my_survey() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select public.app_survey()
$$;

-- ===================================================================
-- 2) 필지 표
-- ===================================================================

create table if not exists public.survey_parcels (
  id             bigint generated always as identity primary key,
  -- 파일 칸(올릴 때마다 파일 값으로 바뀜). 글 칸은 빈 값이면 '', 숫자 칸은 빈 값이면 null.
  sigun          text not null default '',             -- 시군(PNU 앞 5자리로 화면이 채움)
  eupmyeon       text not null default '',             -- 읍면
  seq            double precision,                     -- 답사순서
  priority       text not null default '',             -- 우선
  address        text not null default '',             -- 주소(리 지번)
  pnu            text not null check (pnu ~ '^[0-9]{19}$'),
  area           double precision,                     -- 면적㎡
  jimok          text not null default '',             -- 지목
  uncult         text not null default '',             -- 미경작 판정
  team1          text not null default '',             -- 1팀 판독
  team2          text not null default '',             -- 2팀 판독
  other_crop     text not null default '',             -- 다른 팀 작물
  home           text not null default '',             -- 가까운 비행 홈(담당)
  home_km        double precision,                     -- 홈 거리km
  lat            double precision not null,            -- 소수점 7자리(public.round_coord)로 맞춰 넣는다
  lng            double precision not null,
  photo          text not null default '',             -- 사진 위치
  -- 결과 칸(앱에서만 바뀜, 다시 올려도 그대로)
  result         text check (result in ('마늘', '양파', '미경작', '기타 작물', '확인 불가')),
  memo           text not null default '' check (char_length(memo) <= 2000),
  result_by      uuid,                                 -- 마지막으로 결과·메모를 저장한 사용자(계정을 지워도 남기므로 외래 키 없음)
  result_by_name text,                                 -- 그 사람의 아이디(미션 기록 이름과 같은 규칙)
  result_at      timestamptz,
  -- null이면 목록에 나오는 필지. 값이 있으면 마지막 파일에서 빠진 시각이다(행과 결과는 남는다).
  removed_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint survey_parcels_key unique (pnu, lat, lng)
);

-- RLS를 켜고 정책은 만들지 않는다. 표·시퀀스 권한도 주지 않으므로 anon·authenticated는 API로 읽지도 쓰지도 못한다.
-- "새 테이블 자동 노출"이 켜진 프로젝트는 기본 권한이 붙으므로 모두 거둔다. 읽기·쓰기는 아래 definer RPC만 한다.
alter table public.survey_parcels enable row level security;
revoke all on table public.survey_parcels from public, anon, authenticated;
revoke all on sequence public.survey_parcels_id_seq from public, anon, authenticated;

-- 모든 행 변경을 audit_log에 남긴다(tbl = 'survey_parcels').
create or replace trigger survey_parcels_audit
after insert or update or delete on public.survey_parcels
for each row execute function public.audit_log_on_change();

-- 필지 한 개를 화면에 내려 줄 모양. 시각은 UTC ISO 8601 문자열.
create or replace function public.survey_json(p public.survey_parcels) returns jsonb
language sql stable parallel safe security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id,
    'sigun', p.sigun,
    'eupmyeon', p.eupmyeon,
    'seq', p.seq,
    'priority', p.priority,
    'address', p.address,
    'pnu', p.pnu,
    'area', p.area,
    'jimok', p.jimok,
    'uncult', p.uncult,
    'team1', p.team1,
    'team2', p.team2,
    'other_crop', p.other_crop,
    'home', p.home,
    'home_km', p.home_km,
    'lat', p.lat,
    'lng', p.lng,
    'photo', p.photo,
    'result', p.result,
    'memo', p.memo,
    'result_by_name', p.result_by_name,
    'result_at', public.iso_time(p.result_at)
  )
$$;

-- ===================================================================
-- 3) RPC (security definer: 표 권한이 없는 authenticated 대신 소유자 권한으로 읽고 쓴다)
-- 셋 다 맨 앞에서 로그인과 답사 권한을 확인한다.
-- ===================================================================

-- 목록에 나오는(removed_at is null) 필지 배열. 시군 → 읍면 → 답사순서(빈 값은 뒤) → 번호 순.
create or replace function public.list_survey() returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception using message = '로그인이 필요합니다.', errcode = 'P0001';
  end if;
  if not public.app_survey() then
    raise exception using message = '답사 권한이 없습니다.', errcode = 'P0001';
  end if;
  return (
    select coalesce(jsonb_agg(public.survey_json(p) order by p.sigun, p.eupmyeon, p.seq nulls last, p.id), '[]'::jsonb)
    from public.survey_parcels p
    where p.removed_at is null
  );
end
$$;

-- 엑셀에서 읽은 필지 목록을 한 트랜잭션으로 반영한다. 하나라도 틀리면 아무것도 쓰지 않는다.
-- rows: [{line, sigun, eupmyeon, seq, priority, address, pnu, area, jimok, uncult, team1, team2, other_crop, home, home_km, lat, lng, photo}, ...]
--   line은 엑셀 행 번호(화면이 넣는다). 오류 문구는 line이 있으면 "N행", 없으면 "N번째 필지"로 시작한다.
--   모르는 키(result·memo 포함)는 무시한다. 결과·메모는 앱에서만 적는다.
-- 검사: 객체인지, PNU가 19자리 숫자인지, 좌표가 숫자이고 범위 안인지, 숫자 칸(seq·area·home_km)이 숫자 또는 null인지,
--   글 칸이 문자열·숫자·null인지, 같은 파일 안에 같은 키(PNU, 7자리 위도, 7자리 경도)가 또 있는지.
--   글 칸은 유니코드 NFC로 맞추고 앞뒤 공백(JS trim과 같은 집합)을 뗀 뒤 200자로 자른다.
-- 반영:
--   - 키가 같은 필지가 있으면 파일 칸만 바꾼다(바뀐 것이 있을 때만, updated). 결과 칸은 그대로다.
--   - 목록에서 빠져 있던 필지(removed_at)가 다시 나오면 되살린다(restored). 결과·메모가 그대로 돌아온다.
--   - 새 필지는 넣는다(inserted).
--   - 이번 파일에 없는 기존 필지는 removed_at을 채운다(removed). 행과 결과는 지우지 않는다.
-- 가져오기 둘이 동시에 돌면 "빠진 필지" 판정이 엉키므로 트랜잭션 잠금(advisory)으로 줄 세운다.
create or replace function public.import_survey(rows jsonb) returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  r jsonb;
  i int := 0;
  v_where text;
  v_pnu text;
  v_lat double precision;
  v_lng double precision;
  v_num double precision;
  v_key text;
  v_label text;
  v_obj jsonb;
  -- 1단계에서 모으는 값(파일 순서, i번째 = i번째 필지). plpgsql 배열 덧붙이기는 제자리라 행 수에 비례한다.
  a_where text[] := '{}';           -- 위치("N행" 또는 "N번째 필지")
  a_key text[] := '{}';             -- 키(PNU|7자리 위도|7자리 경도)
  a_obj jsonb[] := '{}';            -- 검사를 통과해 정리한 행(표 칸 이름)
  v_err text;
  v_dup int;
  v_first int;
  x public.survey_parcels;
  v_id bigint;
  v_removed_at timestamptz;
  v_count int;
  v_inserted int := 0;
  v_updated int := 0;
  v_restored int := 0;
  v_removed int := 0;
begin
  if auth.uid() is null then
    raise exception using message = '로그인이 필요합니다.', errcode = 'P0001';
  end if;
  if not public.app_survey() then
    raise exception using message = '답사 권한이 없습니다.', errcode = 'P0001';
  end if;
  if rows is null or jsonb_typeof(rows) <> 'array' then
    raise exception using message = '가져올 필지 목록이 잘못되었습니다.', errcode = 'P0001';
  end if;
  if jsonb_array_length(rows) = 0 then
    raise exception using message = '가져올 필지가 없습니다.', errcode = 'P0001';
  end if;

  -- 1단계: 파일 순서대로 검사하고 값을 정리한다. 첫 오류에서 멈추고 아무것도 쓰지 않는다.
  -- 같은 키 검사는 행마다 하지 않고 끝에서 한 번에 한다(행마다 하면 행 수의 제곱 시간).
  -- 그래도 알리는 오류는 파일 순서로 첫 오류다: 검사 오류가 나면 거기서 멈추고(v_err), 그 행까지 모은 키에서
  -- 더 앞선 중복이 있으면 중복을 알린다. 키는 좌표 검사 직후 모으므로, 예전처럼 같은 행의 중복이 숫자·글 칸 오류보다 먼저다.
  begin
  for r in select e.value from jsonb_array_elements(rows) with ordinality as e (value, n) order by e.n loop
    i := i + 1;
    v_where := case
      when jsonb_typeof(r -> 'line') = 'number' and (r ->> 'line') ~ '^[1-9][0-9]{0,8}$' then (r ->> 'line') || '행'
      else i || '번째 필지'
    end;
    a_where := array_append(a_where, v_where);
    if jsonb_typeof(r) <> 'object' then
      raise exception using message = format('%s의 형식이 잘못되었습니다.', v_where), errcode = 'P0001';
    end if;

    if coalesce(jsonb_typeof(r -> 'pnu'), 'null') not in ('string', 'number') then
      raise exception using message = format('%s: PNU가 비어 있습니다.', v_where), errcode = 'P0001';
    end if;
    v_pnu := public.js_trim(normalize(r ->> 'pnu', NFC));
    if v_pnu !~ '^[0-9]{19}$' then
      raise exception using message = format('%s: PNU는 19자리 숫자여야 합니다.', v_where), errcode = 'P0001';
    end if;

    if coalesce(jsonb_typeof(r -> 'lat'), '') <> 'number' or coalesce(jsonb_typeof(r -> 'lng'), '') <> 'number' then
      raise exception using message = format('%s: 좌표가 숫자가 아닙니다.', v_where), errcode = 'P0001';
    end if;
    -- JSON 숫자는 자릿수 제한이 없어 1e400처럼 double을 넘는 값이 올 수 있다.
    begin
      v_lat := public.round_coord((r ->> 'lat')::double precision);
      v_lng := public.round_coord((r ->> 'lng')::double precision);
    exception when numeric_value_out_of_range or invalid_text_representation then
      raise exception using message = format('%s: 좌표 범위를 벗어났습니다.', v_where), errcode = 'P0001';
    end;
    if abs(v_lat) > 90 or abs(v_lng) > 180 then
      raise exception using
        message = format('%s: 좌표 범위를 벗어났습니다. (위도: %s, 경도: %s)', v_where, v_lat, v_lng),
        errcode = 'P0001';
    end if;

    a_key := array_append(a_key, v_pnu || '|' || v_lat || '|' || v_lng);

    v_obj := jsonb_build_object('pnu', v_pnu, 'lat', v_lat, 'lng', v_lng);
    for v_key, v_label in
      select * from (values ('seq', '답사순서'), ('area', '면적'), ('home_km', '홈 거리')) as f (k, l)
    loop
      if coalesce(jsonb_typeof(r -> v_key), 'null') = 'null' then
        v_num := null;
      elsif jsonb_typeof(r -> v_key) <> 'number' then
        raise exception using message = format('%s: %s은(는) 숫자여야 합니다.', v_where, v_label), errcode = 'P0001';
      else
        begin
          v_num := (r ->> v_key)::double precision;
        exception when numeric_value_out_of_range or invalid_text_representation then
          raise exception using message = format('%s: %s 범위를 벗어났습니다.', v_where, v_label), errcode = 'P0001';
        end;
      end if;
      v_obj := v_obj || jsonb_build_object(v_key, v_num);
    end loop;
    for v_key, v_label in
      select * from (values ('sigun', '시군'), ('eupmyeon', '읍면'), ('priority', '우선'), ('address', '주소'),
                            ('jimok', '지목'), ('uncult', '미경작 판정'), ('team1', '1팀 판독'), ('team2', '2팀 판독'),
                            ('other_crop', '다른 팀 작물'), ('home', '가까운 비행 홈'), ('photo', '사진 위치')) as f (k, l)
    loop
      if coalesce(jsonb_typeof(r -> v_key), 'null') not in ('null', 'string', 'number') then
        raise exception using message = format('%s: %s 칸의 형식이 잘못되었습니다.', v_where, v_label), errcode = 'P0001';
      end if;
      v_obj := v_obj || jsonb_build_object(v_key, left(public.js_trim(normalize(coalesce(r ->> v_key, ''), NFC)), 200));
    end loop;
    a_obj := array_append(a_obj, v_obj);
  end loop;
  exception when sqlstate 'P0001' then
    v_err := sqlerrm;   -- plpgsql 변수는 예외 뒤에도 값이 남는다(모은 배열 포함)
  end;

  -- 같은 키가 두 번째로 나온 행 중 파일에서 가장 앞선 것
  select d.n, d.f into v_dup, v_first
  from (select u.n, min(u.n) over (partition by u.k) as f from unnest(a_key) with ordinality as u (k, n)) d
  where d.n > d.f
  order by d.n
  limit 1;
  if found then
    raise exception using
      message = format('%s: 같은 필지(PNU·위도·경도)가 %s에도 있습니다.', a_where[v_dup], a_where[v_first]),
      errcode = 'P0001';
  end if;
  if v_err is not null then
    raise exception using message = v_err, errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('public.import_survey'));

  -- 2단계: 넣거나 고치거나 되살린다.
  for x in
    select c.* from unnest(a_obj) as o (v) cross join lateral jsonb_populate_record(null::public.survey_parcels, o.v) c
    order by c.pnu, c.lat, c.lng
  loop
    select p.id, p.removed_at into v_id, v_removed_at
    from public.survey_parcels p
    where p.pnu = x.pnu and p.lat = x.lat and p.lng = x.lng
    for no key update;
    if not found then
      insert into public.survey_parcels
        (sigun, eupmyeon, seq, priority, address, pnu, area, jimok, uncult, team1, team2, other_crop, home, home_km, lat, lng, photo)
      values
        (x.sigun, x.eupmyeon, x.seq, x.priority, x.address, x.pnu, x.area, x.jimok, x.uncult, x.team1, x.team2, x.other_crop, x.home, x.home_km, x.lat, x.lng, x.photo);
      v_inserted := v_inserted + 1;
      continue;
    end if;

    update public.survey_parcels p set
      sigun = x.sigun, eupmyeon = x.eupmyeon, seq = x.seq, priority = x.priority, address = x.address,
      area = x.area, jimok = x.jimok, uncult = x.uncult, team1 = x.team1, team2 = x.team2,
      other_crop = x.other_crop, home = x.home, home_km = x.home_km, photo = x.photo,
      removed_at = null, updated_at = now()
    where p.id = v_id
      and (p.removed_at is not null
           or (p.sigun, p.eupmyeon, p.seq, p.priority, p.address, p.area, p.jimok, p.uncult, p.team1, p.team2, p.other_crop, p.home, p.home_km, p.photo)
              is distinct from
              (x.sigun, x.eupmyeon, x.seq, x.priority, x.address, x.area, x.jimok, x.uncult, x.team1, x.team2, x.other_crop, x.home, x.home_km, x.photo));
    get diagnostics v_count = row_count;
    if v_removed_at is not null then
      v_restored := v_restored + 1;
    elsif v_count > 0 then
      v_updated := v_updated + 1;
    end if;
  end loop;

  -- 3단계: 이번 파일에 없는 필지는 목록에서 뺀다(행과 결과는 남김).
  update public.survey_parcels p set removed_at = now(), updated_at = now()
  where p.removed_at is null
    and (p.pnu || '|' || p.lat || '|' || p.lng) not in (select unnest(a_key));
  get diagnostics v_removed = row_count;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated, 'removed', v_removed, 'restored', v_restored);
end
$$;

-- 필지 한 개의 답사 결과와 메모를 저장한다. 두 사람이 같은 필지를 고쳐도 앞사람의 값을 조용히 덮지 않게 칸마다 3방향으로 합친다.
--   p_result·p_memo: 저장할 새 값. p_base_result·p_base_memo: 화면이 마지막으로 본 서버 값.
--   비교 전에 결과는 NFC·앞뒤 공백 정리 뒤 ''를 null로, 메모는 null을 ''로 맞춘다. 새 메모는 2000자로 자른다(update_memo와 같다).
--   칸마다: 새 값 = base면 그 칸은 손대지 않는다(서버 값 유지). 다르면 서버 값 = base일 때만 쓰고,
--   서버 값이 이미 새 값과 같으면 쓸 것이 없고(같은 저장을 다시 보냄), 그 밖에는 충돌이다.
--   충돌이 하나라도 있으면 아무것도 쓰지 않고 {"ok": false, "conflict": true, "row": 지금 행}을 돌려준다(예외 아님).
--   성공이면 {"ok": true, "conflict": false, "row": 저장 뒤 행}. 실제로 바뀐 칸이 없으면 쓰지 않는다(result_by·result_at·감사 로그 그대로).
--   row는 list_survey 원소와 같은 모양이다.
--   쓸 때 result_by·result_by_name·result_at을 저장한 사람·시각으로 채운다(결과를 비울 때도).
--   아이디는 save_mission의 이름과 같은 규칙: JWT의 app_metadata.login_id → user_metadata.login_id → email의 @ 앞부분.
--   예외: 로그인·답사 권한, 다섯 값 밖의 결과('답사 결과가 잘못되었습니다.'), 목록에서 빠진 필지(removed_at)나 없는 번호('필지를 찾을 수 없습니다.'),
--   아이디를 알 수 없음.
-- 예전 3인자 판(덮어쓰기)은 지운다. 재실행해도 되게 if exists.
drop function if exists public.save_survey(bigint, text, text);
create or replace function public.save_survey(p_id bigint, p_result text, p_memo text, p_base_result text, p_base_memo text)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_result text;
  v_memo text;
  v_base_result text;
  v_base_memo text;
  v_set_result boolean;
  v_set_memo boolean;
  v_claims jsonb;
  v_name text;
  v_row public.survey_parcels;
begin
  if auth.uid() is null then
    raise exception using message = '로그인이 필요합니다.', errcode = 'P0001';
  end if;
  if not public.app_survey() then
    raise exception using message = '답사 권한이 없습니다.', errcode = 'P0001';
  end if;

  v_result := nullif(public.js_trim(normalize(coalesce(p_result, ''), NFC)), '');
  if v_result is not null and v_result not in ('마늘', '양파', '미경작', '기타 작물', '확인 불가') then
    raise exception using message = '답사 결과가 잘못되었습니다.', errcode = 'P0001';
  end if;
  v_memo := left(coalesce(p_memo, ''), 2000);
  v_base_result := nullif(public.js_trim(normalize(coalesce(p_base_result, ''), NFC)), '');
  v_base_memo := coalesce(p_base_memo, '');

  begin
    v_claims := auth.jwt();
  exception when others then
    v_claims := null;
  end;
  v_name := coalesce(
    nullif(public.clean_text(v_claims #>> '{app_metadata,login_id}'), ''),
    nullif(public.clean_text(v_claims #>> '{user_metadata,login_id}'), ''),
    nullif(public.clean_text(split_part(v_claims ->> 'email', '@', 1)), ''));
  if v_name is null then
    raise exception using message = '저장한 사람의 아이디를 알 수 없습니다. 다시 로그인해 주세요.', errcode = 'P0001';
  end if;

  -- 행을 잠그고 읽어 비교와 저장 사이에 다른 저장이 끼지 못하게 한다(동시 저장은 줄 서서 뒤엣것이 바뀐 값을 보고 판정된다).
  select * into v_row from public.survey_parcels where id = p_id and removed_at is null for no key update;
  if not found then
    raise exception using message = '필지를 찾을 수 없습니다.', errcode = 'P0001';
  end if;

  if (v_result is distinct from v_base_result and v_row.result is distinct from v_base_result and v_row.result is distinct from v_result)
     or (v_memo <> v_base_memo and v_row.memo <> v_base_memo and v_row.memo <> v_memo) then
    return jsonb_build_object('ok', false, 'conflict', true, 'row', public.survey_json(v_row));
  end if;
  -- 여기 오면 충돌 없음: 바꾸려는 칸은 서버 값이 base이거나 이미 새 값이다.
  v_set_result := v_result is distinct from v_base_result and v_row.result is distinct from v_result;
  v_set_memo := v_memo <> v_base_memo and v_row.memo <> v_memo;
  if not v_set_result and not v_set_memo then
    return jsonb_build_object('ok', true, 'conflict', false, 'row', public.survey_json(v_row));
  end if;

  update public.survey_parcels set
    result = case when v_set_result then v_result else result end,
    memo = case when v_set_memo then v_memo else memo end,
    result_by = auth.uid(),
    result_by_name = left(v_name, 200),
    result_at = now(),
    updated_at = now()
  where id = p_id
  returning * into v_row;
  return jsonb_build_object('ok', true, 'conflict', false, 'row', public.survey_json(v_row));
end
$$;

-- ===================================================================
-- 함수 실행 권한
-- 새 함수는 "자동 노출" 설정이면 anon·authenticated에게도 기본 권한이 붙으므로 반드시 거둔다.
-- app_survey()·survey_json()은 definer 함수 안에서만 쓰므로 authenticated에게도 주지 않는다.
-- ===================================================================
revoke all on function
  public.app_survey(),
  public.survey_json(public.survey_parcels)
from public, anon, authenticated;
revoke all on function
  public.my_survey(),
  public.list_survey(),
  public.import_survey(jsonb),
  public.save_survey(bigint, text, text, text, text)
from public, anon;
grant execute on function
  public.my_survey(),
  public.list_survey(),
  public.import_survey(jsonb),
  public.save_survey(bigint, text, text, text, text)
to authenticated;

-- PostgREST가 새 RPC를 바로 쓰도록 스키마 캐시를 다시 읽게 한다.
notify pgrst, 'reload schema';
