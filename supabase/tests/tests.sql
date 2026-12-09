-- supabase/migrations/*.sql 검증. supabase/tests/run.sh가 shim과 마이그레이션을 넣은 새 DB에서 돌린다.
-- psql 변수 cases: public/mission.js로 뽑은 [{input, output}] JSON
-- psql 변수 coord_cases: public/coord.js의 roundCoord로 뽑은 [{input, output}] JSON(사례 파일이 없는 브랜치에서는 [])
-- psql 변수 conn: dblink로 다른 세션을 열 접속 문자열
\set ON_ERROR_STOP on
\pset pager off
-- 현장 사용자 둘(JWT sub). 쓰기 RPC는 auth.uid()가 있어야 한다.
-- 미션 기록의 이름은 JWT의 아이디(app_metadata.login_id → user_metadata.login_id → email 앞부분)로 정해진다.
-- u1은 user_metadata를 스스로 바꾼 경우(바꾼이름1)도 흉내 낸다. 기록에는 app_metadata 값(김현장)이 들어가야 한다.
\set u1 eeeeeeee-0000-0000-0000-000000000001
\set u2 eeeeeeee-0000-0000-0000-000000000002
\set u1_claims '{"email":"u1@sistech.local","app_metadata":{"login_id":"김현장"},"user_metadata":{"login_id":"바꾼이름1"}}'
\set u2_claims '{"email":"u2@sistech.local","app_metadata":{"login_id":"박현장"}}'

-- ---------- 검사 도구 ----------
create schema t;
create table t.results (n serial primary key, name text not null, pass boolean not null, detail text);
grant usage on schema t to public;
grant select, insert on t.results to public;
grant usage on sequence t.results_n_seq to public;

create function t.ok(p_name text, p_cond boolean, p_detail text default null) returns void
language sql as $$ insert into t.results (name, pass, detail) values (p_name, coalesce(p_cond, false), p_detail) $$;

create function t.eq(p_name text, p_got jsonb, p_want jsonb) returns void
language sql as $$
  insert into t.results (name, pass, detail)
  values (p_name, p_got is not distinct from p_want, '받음 ' || coalesce(p_got::text, 'NULL') || ' / 기대 ' || coalesce(p_want::text, 'NULL'))
$$;

-- sql을 현재 롤로 실행하고 오류를 'SQLSTATE: 메시지'로 돌려준다(성공하면 null). 실패한 문장의 효과는 되돌려진다.
create function t.err(p_sql text) returns text
language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;

-- 한국어 오류(P0001)가 정확히 그 문구로 나는지
create function t.raises(p_name text, p_sql text, p_message text) returns void
language sql as $$ select t.eq(p_name, to_jsonb(t.err(p_sql)), to_jsonb('P0001: ' || p_message)) $$;

-- 이름으로 장소 id 찾기(지운 장소는 행이 없어 null)
create function t.pid(p_name text) returns bigint
language sql as $$ select id from public.places where name = p_name $$;

-- save_mission 결과에서 status와 record 일부만 본다
create function t.sm(p_place text, p_mission text, p_fields jsonb, p_base int) returns jsonb
language sql as $$ select public.save_mission(t.pid(p_place), p_mission, p_fields, p_base) $$;

-- 로그인 흉내: PostgREST처럼 JWT 클레임(request.jwt.claims, JSON)과 예전 방식의 request.jwt.claim.sub를 함께 넣는다.
create function t.login(p_sub text, p_claims jsonb default '{}') returns void
language sql as $$
  select set_config('request.jwt.claim.sub', p_sub, false),
         set_config('request.jwt.claims', (coalesce(p_claims, '{}') || jsonb_build_object('sub', p_sub))::text, false)
$$;
-- 로그인하지 않은 상태(대시보드·마이그레이션처럼 JWT 없음)
create function t.logout() returns void
language sql as $$ select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '', false) $$;

\o /dev/null
-- 현장 사용자 u1·u2는 auth.users에 있는 직원 계정이다(role 없음). 쓰기 RPC는 auth.users에 없는 계정을 거절한다.
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  (:'u1', 'u1@sistech.local', '{"login_id":"바꾼이름1"}', '{"provider":"email","login_id":"김현장"}'),
  (:'u2', 'u2@sistech.local', '{}', '{"provider":"email","login_id":"박현장"}');
-- ---------- 구조 ----------
select t.ok('RLS 켜짐(places, missions, audit_log)',
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.places'::regclass, 'public.missions'::regclass, 'public.audit_log'::regclass)));
select t.eq('Realtime 발행물에 두 테이블',
  (select jsonb_agg(tablename order by tablename) from pg_publication_tables where pubname = 'supabase_realtime'),
  '["missions", "places"]');
select t.ok('places에 color 칸 없음', not exists (select from information_schema.columns where table_schema = 'public' and table_name = 'places' and column_name = 'color'));
select t.eq('새 칸: places.deleted_at·updated_by, missions.updated_by',
  (select jsonb_agg(table_name || '.' || column_name || ':' || data_type order by table_name, column_name) from information_schema.columns
   where table_schema = 'public' and (table_name, column_name) in (('places', 'deleted_at'), ('places', 'updated_by'), ('missions', 'updated_by'))),
  '["missions.updated_by:uuid", "places.deleted_at:timestamp with time zone", "places.updated_by:uuid"]');
-- 시기(period)는 20261109170000_drop_places_period.sql로 없앴다. 칸·제약이 남지 않고 유일 제약은 다시 (name, lat, lng)다.
select t.ok('places에 period 칸 없음', not exists (select from information_schema.columns where table_schema = 'public' and table_name = 'places' and column_name = 'period'));
select t.eq('places 유일 제약은 places_name_coord (name, lat, lng) 하나',
  (select jsonb_agg(jsonb_build_array(c.conname, (select jsonb_agg(a.attname order by k.o) from unnest(c.conkey) with ordinality k(n, o)
                                                  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n)))
   from pg_constraint c where c.conrelid = 'public.places'::regclass and c.contype = 'u'),
  '[["places_name_coord", ["name", "lat", "lng"]]]');
select t.ok('places에 시기 제약(places_period_len) 없음', not exists (select from pg_constraint where conrelid = 'public.places'::regclass and conname = 'places_period_len'));
select t.ok('place_json·import_places 본문에 period 없음',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and proname in ('place_json', 'import_places') and prosrc like '%period%'));
-- security definer는 표에 쓰는 RPC 다섯(save_mission·update_memo·import_places·delete_place·clear_mission), 감사 트리거, 로그인 기록 쓰기 셋, 권한 읽기 넷(app_role·my_role·app_survey·my_survey, auth.users를 읽음),
-- 답사 RPC 셋(list_survey·import_survey·save_survey, 표 권한 없는 authenticated 대신 읽고 씀)뿐이다.
select t.eq('security definer 함수 목록',
  (select jsonb_agg(proname::text order by proname) from pg_proc where pronamespace = 'public'::regnamespace and prosecdef),
  '["app_role", "app_survey", "audit_log_on_change", "clear_mission", "delete_place", "import_places", "import_survey", "list_survey", "log_login", "log_logout", "login_logs_on_session", "my_role", "my_survey", "save_mission", "save_survey", "update_memo"]');
select t.ok('security definer 함수는 모두 search_path가 빈 값',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and prosecdef and not ('search_path=""' = any (coalesce(proconfig, '{}')))),
  (select string_agg(proname, ', ') from pg_proc where pronamespace = 'public'::regnamespace and prosecdef and not ('search_path=""' = any (coalesce(proconfig, '{}')))));
select t.ok('나머지 public 함수는 모두 search_path=public',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and not prosecdef and not ('search_path=public' = any (coalesce(proconfig, '{}')))),
  (select string_agg(proname, ', ') from pg_proc where pronamespace = 'public'::regnamespace and not prosecdef and not ('search_path=public' = any (coalesce(proconfig, '{}')))));
select t.ok('definer 함수 소유자는 마이그레이션 실행 롤',
  (select bool_and(pg_get_userbyid(proowner) = current_user) from pg_proc
   where pronamespace = 'public'::regnamespace and prosecdef));
select t.ok('anon은 public 함수 실행 권한이 없음',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and has_function_privilege('anon', oid, 'execute')),
  (select string_agg(proname, ', ') from pg_proc where pronamespace = 'public'::regnamespace and has_function_privilege('anon', oid, 'execute')));
select t.ok('PUBLIC에도 실행 권한이 없음',
  not exists (select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              where p.pronamespace = 'public'::regnamespace and a.grantee = 0 and a.privilege_type = 'EXECUTE'));
select t.ok('authenticated는 RPC 실행 가능',
  has_function_privilege('authenticated', 'public.list_places()', 'execute')
  and has_function_privilege('authenticated', 'public.get_places(bigint[])', 'execute')
  and has_function_privilege('authenticated', 'public.import_places(jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.save_mission(bigint, text, jsonb, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.update_memo(bigint, text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.delete_place(bigint)', 'execute')
  and has_function_privilege('authenticated', 'public.clear_mission(bigint, text, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.mission_names(text)', 'execute'));
select t.ok('update_memo는 3인자 하나뿐(예전 2인자 없음, 셋째 인자 p_base_memo 기본값)',
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'update_memo') = 1
  and to_regprocedure('public.update_memo(bigint, text)') is null
  and (select pronargdefaults = 1 and proargnames = '{p_place_id,p_memo,p_base_memo}'
       from pg_proc where oid = 'public.update_memo(bigint, text, text)'::regprocedure));
select t.ok('authenticated는 public 스키마 USAGE가 있음', has_schema_privilege('authenticated', 'public', 'usage'));
select t.ok('authenticated는 places·missions에 select만(쓰기·truncate 등 없음)',
  has_table_privilege('authenticated', 'public.places', 'select') and has_table_privilege('authenticated', 'public.missions', 'select')
  and not has_table_privilege('authenticated', 'public.places', 'insert,update,delete,truncate,references,trigger')
  and not has_table_privilege('authenticated', 'public.missions', 'insert,update,delete,truncate,references,trigger'));
select t.eq('places·missions 정책은 authenticated select 하나씩',
  (select jsonb_agg(jsonb_build_array(tablename, policyname, cmd, roles::text[], qual) order by tablename)
   from pg_policies where schemaname = 'public' and tablename in ('places', 'missions')),
  '[["missions", "missions_authenticated_select", "SELECT", ["authenticated"], "true"],
    ["places", "places_authenticated_select", "SELECT", ["authenticated"], "true"]]');
select t.ok('authenticated는 places·missions 시퀀스 권한이 없음(행은 RPC만 넣음)',
  not has_sequence_privilege('authenticated', 'public.places_id_seq', 'usage,select,update')
  and not has_sequence_privilege('authenticated', 'public.missions_id_seq', 'usage,select,update'));
select t.ok('anon은 시퀀스 권한이 없음',
  not has_sequence_privilege('anon', 'public.places_id_seq', 'usage,select,update') and not has_sequence_privilege('anon', 'public.missions_id_seq', 'usage,select,update'));
select t.ok('트리거 함수는 authenticated도 직접 실행 못 함',
  not has_function_privilege('authenticated', 'public.places_before_write()', 'execute')
  and not has_function_privilege('authenticated', 'public.missions_before_write()', 'execute')
  and not has_function_privilege('authenticated', 'public.audit_log_on_change()', 'execute'));
select t.eq('places 트리거', (select jsonb_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.places'::regclass and not tgisinternal),
  '["places_audit", "places_before_write"]');
select t.eq('missions 트리거(예전 missions_before_update 대신 missions_before_write)',
  (select jsonb_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.missions'::regclass and not tgisinternal),
  '["missions_audit", "missions_before_write"]');
select t.ok('예전 트리거 함수 missions_before_update는 없음', to_regprocedure('public.missions_before_update()') is null);
select t.ok('anon은 테이블 권한이 없음',
  not has_table_privilege('anon', 'public.places', 'select,insert,update,delete')
  and not has_table_privilege('anon', 'public.missions', 'select,insert,update,delete'));
-- 감사 로그: 정책 없음 + 권한 없음 → API로는 아무도 못 읽고 못 쓴다
select t.eq('audit_log 칸',
  (select jsonb_agg(column_name::text || ':' || data_type order by ordinal_position) from information_schema.columns
   where table_schema = 'public' and table_name = 'audit_log'),
  '["id:bigint", "at:timestamp with time zone", "actor:uuid", "tbl:text", "op:text", "row_id:bigint", "old_row:jsonb", "new_row:jsonb"]');
select t.eq('audit_log.actor 기본값은 auth.uid()',
  (select to_jsonb(column_default) from information_schema.columns where table_schema = 'public' and table_name = 'audit_log' and column_name = 'actor'),
  '"auth.uid()"');
select t.ok('audit_log 정책 없음', not exists (select from pg_policies where schemaname = 'public' and tablename = 'audit_log'));
select t.ok('audit_log: anon·authenticated·service_role 표·시퀀스 권한 없음',
  not has_table_privilege('anon', 'public.audit_log', 'select,insert,update,delete,truncate,references,trigger')
  and not has_table_privilege('authenticated', 'public.audit_log', 'select,insert,update,delete,truncate,references,trigger')
  and not has_table_privilege('service_role', 'public.audit_log', 'select,insert,update,delete,truncate,references,trigger')
  and not has_sequence_privilege('anon', 'public.audit_log_id_seq', 'usage,select,update')
  and not has_sequence_privilege('authenticated', 'public.audit_log_id_seq', 'usage,select,update')
  and not has_sequence_privilege('service_role', 'public.audit_log_id_seq', 'usage,select,update'));

-- ---------- mission_names: JS와 같은 결과 ----------
set role authenticated;
select t.eq('mission_names ' || coalesce(to_jsonb(c ->> 'input')::text, 'null'), to_jsonb(public.mission_names(c ->> 'input')), c -> 'output')
from jsonb_array_elements(:'cases'::jsonb) c;
select t.ok('mission_names 비교 사례 5개 이상', jsonb_array_length(:'cases'::jsonb) >= 5);

-- ---------- round_coord: JS roundCoord와 같은 결과 ----------
select t.ok('round_coord ' || (c ->> 'input'),
  public.round_coord((c ->> 'input')::double precision) = (c ->> 'output')::double precision,
  '받음 ' || public.round_coord((c ->> 'input')::double precision)::text || ' / 기대 ' || (c ->> 'output'))
from jsonb_array_elements(:'coord_cases'::jsonb) c;
select t.ok('round_coord 비교 사례', jsonb_array_length(:'coord_cases'::jsonb) = 0 or jsonb_array_length(:'coord_cases'::jsonb) >= 5);

-- ---------- 쓰기 RPC는 로그인(auth.uid())이 없으면 거절 ----------
-- authenticated 롤이어도 JWT sub가 없으면 로그인하지 않은 것으로 본다. 읽기 RPC는 RLS로 충분해 확인하지 않는다.
select t.raises('sub 없이 import_places', $q$select public.import_places('[]')$q$, '로그인이 필요합니다.');
select t.raises('sub 없이 save_mission', $q$select public.save_mission(1, 'x', '{"done":true}', null)$q$, '로그인이 필요합니다.');
select t.raises('sub 없이 update_memo', $q$select public.update_memo(1, 'x')$q$, '로그인이 필요합니다.');
select t.raises('sub 없이 delete_place', 'select public.delete_place(1)', '로그인이 필요합니다.');
select t.raises('sub 없이 clear_mission', $q$select public.clear_mission(1, 'x', null)$q$, '로그인이 필요합니다.');
select t.eq('읽기 RPC는 sub 없이도 동작(아직 장소 없음)', public.list_places(), '[]');
-- 여기부터 현장 사용자 u1로 로그인한 상태(JWT 클레임에 아이디 포함)
select t.login(:'u1', :'u1_claims');

-- ---------- import_places ----------
select t.eq('프런트가 함께 보내는 line 등 모르는 키는 무시',
  public.import_places('[{"line":2,"name":"L","lat":33.1,"lng":126.5,"color":"red","addressGiven":true}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.ok('authenticated가 마이그레이션 권한만으로 RPC 전체 실행(update_memo·delete_place)',
  public.update_memo(t.pid('L'), '메모') #>> '{place,memo}' = '메모' and public.delete_place(t.pid('L')));
select t.eq('빈 배열은 모두 0', public.import_places('[]'), '{"imported":0,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('첫 가져오기: 2개 삽입',
  public.import_places('[
    {"name":"A","district":"태안군","address":"남면 1","phone":"010-1","memo":"메모1","mission":"M_01 ~ 03","lat":36.12345678912,"lng":126.1,"addressGiven":true},
    {"name":"B","lat":36.2,"lng":126.2}
  ]'),
  '{"imported":2,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('좌표는 7자리로 반올림해 저장', (select to_jsonb(lat) from public.places where name = 'A'), '36.1234568');
select t.eq('빠진 칸은 빈 문자열', (select jsonb_build_array(district, address, phone, memo, mission) from public.places where name = 'B'), '["","","","",""]');
select t.eq('같은 것을 다시: 모두 중복, 갱신 없음',
  public.import_places('[{"name":"A","district":"태안군","address":"남면 1","phone":"010-1","memo":"메모1","mission":"M_01 ~ 03","lat":36.12345678912,"lng":126.1},{"name":"B","lat":36.2,"lng":126.2}]'),
  '{"imported":0,"duplicates":2,"updated":0,"missionChanged":0}');
select t.eq('7자리까지 같은 좌표도 중복',
  public.import_places('[{"name":"A","lat":36.12345679,"lng":126.10000001}]'),
  '{"imported":0,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('이름이 다르면 새 장소', public.import_places('[{"name":"A2","lat":36.12345679,"lng":126.1}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');

-- 미션 기록을 하나 만들어 두고 가져오기가 지우지 않는지 본다
select t.eq('기록 하나 만들기(보낸 이름 "홍길동"은 쓰지 않음)', t.sm('A', 'M_02', '{"worker":"홍길동"}', null) -> 'status', '"ok"');
select t.eq('시군만 다르면 updated 1, missionChanged 0, 전화·메모는 그대로',
  public.import_places('[{"name":"A","district":"서산시","address":"","phone":"999","memo":"바뀐메모","mission":"","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":0}');
select t.eq('갱신 뒤 값', (select jsonb_build_array(district, address, phone, memo, mission) from public.places where name = 'A'),
  '["서산시","남면 1","010-1","메모1","M_01 ~ 03"]');
select t.eq('CSV 칸이 비어 있으면 지우지 않음',
  public.import_places('[{"name":"A","district":"","address":"","mission":"","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('addressGiven=false면 주소를 바꾸지 않음',
  public.import_places('[{"name":"A","address":"다른 주소","addressGiven":false,"lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('addressGiven=false 뒤 주소', (select to_jsonb(address) from public.places where name = 'A'), '"남면 1"');
select t.eq('addressGiven 없으면 주소가 주어진 것으로 봄',
  public.import_places('[{"name":"A","address":"남면 2","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":0}');
select t.eq('미션명이 바뀌면 missionChanged 1',
  public.import_places('[{"name":"A","mission":"M_01 ~ 02","district":"태안군","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":1}');
select t.eq('미션명이 같으면 missionChanged 0(시군만 바뀜)',
  public.import_places('[{"name":"A","mission":"M_01 ~ 02","district":"서산시","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":0}');
select t.eq('가져오기 뒤에도 미션 기록·메모 보존',
  (select jsonb_build_array(p.memo, m.worker, m.version) from public.places p join public.missions m on m.place_id = p.id where p.name = 'A'),
  '["메모1","김현장",1]');
select t.eq('한 번에 같은 장소 두 줄: 1 삽입 1 중복',
  public.import_places('[{"name":"C","lat":35,"lng":127},{"name":"C","lat":35,"lng":127}]'),
  '{"imported":1,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('한 번에 새 장소 + 같은 줄의 다른 미션: 1 삽입, 1 갱신(missionChanged)',
  public.import_places('[{"name":"D","mission":"x1","lat":35.5,"lng":127},{"name":"D","mission":"x2","lat":35.5,"lng":127}]'),
  '{"imported":1,"duplicates":1,"updated":1,"missionChanged":1}');
select t.eq('같은 장소 두 줄은 이름순 정렬 뒤에도 파일 순서대로(마지막 줄 x2가 남음)', (select to_jsonb(mission) from public.places where name = 'D'), '"x2"');
select t.eq('이름 역순으로 보내도 결과는 같음(처리는 이름·좌표 순)',
  public.import_places('[{"name":"Z9","lat":35.6,"lng":127},{"name":"C","lat":35,"lng":127},{"name":"Z1","lat":35.6,"lng":127}]'),
  '{"imported":2,"duplicates":1,"updated":0,"missionChanged":0}');
select t.raises('목록이 배열이 아니면 오류', $q$select public.import_places('{"a":1}')$q$, '가져올 장소 목록이 잘못되었습니다.');
select t.raises('원소가 객체가 아니면 오류', $q$select public.import_places('[{"name":"Q","lat":1,"lng":1}, 3]')$q$, '2번째 장소의 형식이 잘못되었습니다.');
select t.raises('이름 없는 줄은 오류', $q$select public.import_places('[{"name":"","lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.raises('이름 키가 없으면 비어 있음', $q$select public.import_places('[{"lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.raises('이름이 null이면 비어 있음', $q$select public.import_places('[{"name":null,"lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.raises('공백만 있는 이름은 오류(JS trim과 같은 공백 집합)',
  $q$select public.import_places(E'[{"name":" \\u3000\\t\\u00a0 ","lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.raises('이름이 숫자면 오류', $q$select public.import_places('[{"name":123,"lat":1,"lng":1}]')$q$, '1번째 장소: 이름은 문자열이어야 합니다.');
select t.raises('이름이 배열이면 오류', $q$select public.import_places('[{"name":["A"],"lat":1,"lng":1}]')$q$, '1번째 장소: 이름은 문자열이어야 합니다.');
select t.raises('좌표가 문자열이면 오류', $q$select public.import_places('[{"name":"E","lat":"1","lng":1}]')$q$, '1번째 장소: 좌표가 숫자가 아닙니다.');
select t.raises('1e400 좌표는 double로 못 바꿔도 한국어 범위 오류',
  $q$select public.import_places('[{"name":"큰수","lat":1e400,"lng":1}]')$q$, '1번째 장소: 좌표 범위를 벗어났습니다.');
select t.raises('1e-400 좌표도 같은 오류',
  $q$select public.import_places('[{"name":"작은수","lat":1,"lng":-1e-400}]')$q$, '1번째 장소: 좌표 범위를 벗어났습니다.');
select t.raises('double 안이지만 위도 범위 밖이면 값과 함께 오류',
  $q$select public.import_places('[{"name":"범위","lat":1e300,"lng":1}]')$q$, '1번째 장소: 좌표 범위를 벗어났습니다. (위도: 1e+300, 경도: 1)');
select t.raises('중간에 실패하면 모두 되돌림(오류)', $q$select public.import_places('[{"name":"F","lat":1,"lng":1},{"name":"G","lat":1}]')$q$, '2번째 장소: 좌표가 숫자가 아닙니다.');
select t.ok('중간에 실패하면 모두 되돌림(F 없음)', t.pid('F') is null);
select t.raises('오류 문구는 CSV 줄 번호(line) 우선',
  $q$select public.import_places('[{"line":7,"name":"G1","lat":1,"lng":1},{"line":12,"name":"  ","lat":1,"lng":1}]')$q$, '12행: 이름이 비어 있습니다.');
select t.raises('line 행 번호: 좌표 오류', $q$select public.import_places('[{"line":3,"name":"G2","lat":"1","lng":1}]')$q$, '3행: 좌표가 숫자가 아닙니다.');
select t.raises('line 행 번호: 1e400', $q$select public.import_places('[{"line":4,"name":"G3","lat":1,"lng":1e400}]')$q$, '4행: 좌표 범위를 벗어났습니다.');
select t.raises('line이 양의 정수가 아니면 순번 사용', $q$select public.import_places('[{"line":"9","name":"","lat":1,"lng":1},{"line":0,"name":"","lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.raises('line 0도 순번 사용', $q$select public.import_places('[{"line":0,"name":"","lat":1,"lng":1}]')$q$, '1번째 장소: 이름이 비어 있습니다.');
select t.ok('오류 난 가져오기는 아무것도 넣지 않음(G1·G2 없음)', t.pid('G1') is null and t.pid('G2') is null);
select t.eq('긴 텍스트 가져오기',
  public.import_places(jsonb_build_array(jsonb_build_object('name', repeat('긴', 250), 'memo', repeat('m', 2500), 'mission', repeat('x', 300), 'lat', 1.5, 'lng', 1.5))),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('긴 텍스트는 잘라 넣음(이름 200, 메모 2000, 미션 200)',
  (select jsonb_build_array(char_length(name), char_length(memo), char_length(mission)) from public.places where name = repeat('긴', 200)),
  '[200,2000,200]');
-- 이름·시군·주소·미션명은 NFC로 맞추고 앞뒤 공백을 뗀다(전화·메모는 그대로)
select t.eq('NFD로 쓴 이름·시군도 가져오기',
  public.import_places(E'[{"name":" \\u1100\\u1161\\u11a8 ","district":"\\u1110\\u1162\\u110b\\u1161\\u11ab ","address":" 주소 ","mission":" N_1 ~ 2 ","phone":" 010 ","memo":" 메모 ","lat":33.5,"lng":126.5}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('NFC·trim으로 저장(전화·메모는 그대로)',
  (select jsonb_build_array(name, name = E'\uac01', district, address, mission, phone, memo) from public.places where lat = 33.5 and lng = 126.5),
  '["각", true, "태안", "주소", "N_1 ~ 2", " 010 ", " 메모 "]');
select t.eq('같은 이름을 NFC로 다시 가져오면 중복', public.import_places('[{"name":"각","lat":33.5,"lng":126.5}]'),
  '{"imported":0,"duplicates":1,"updated":0,"missionChanged":0}');

-- ---------- 시기(period) 없음 ----------
-- 시기 기능은 없앴다. 예전 화면이 period 키를 보내도 무시하고, 같은 이름·좌표면 시기와 관계없이 한 장소로 합쳐진다.
select t.eq('시기 키가 있어도 그냥 가져오기', public.import_places('[{"name":"시기점","mission":"PA_1 ~ 2","period":"Q1","lat":35.7,"lng":127.7}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('시기점에 기록', public.save_mission(t.pid('시기점'), 'PA_1', '{"flightTime":"Q1분"}', null) -> 'status', '"ok"');
select t.eq('같은 이름·좌표에 다른 시기 키 → 새 장소가 아니라 갱신(duplicates·updated·missionChanged)',
  public.import_places('[{"name":"시기점","mission":"PA_1 ~ 3","period":"Q2","lat":35.7,"lng":127.7}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":1}');
select t.eq('시기점은 한 장소이고 미션명만 바뀌고 기록은 그대로',
  (select jsonb_agg(jsonb_build_array(p.mission, (select jsonb_agg(m.mission || ':' || m.flight_time) from public.missions m where m.place_id = p.id)))
   from public.places p where p.name = '시기점'),
  '[["PA_1 ~ 3", ["PA_1:Q1분"]]]');
select t.eq('한 번에 시기만 다른 두 줄 → 1 삽입, 1 중복',
  public.import_places('[{"name":"시기둘","period":"Q4","lat":35.8,"lng":127.8},{"name":"시기둘","period":"Q3","lat":35.8,"lng":127.8}]'),
  '{"imported":1,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('시기 값의 형식·길이는 더 이상 검사하지 않음(숫자·21자도 무시)',
  public.import_places(jsonb_build_array(jsonb_build_object('line', 3, 'name', 'B', 'period', 1, 'lat', 36.2, 'lng', 126.2),
                                         jsonb_build_object('name', 'B', 'period', repeat('가', 21), 'lat', 36.2, 'lng', 126.2))),
  '{"imported":0,"duplicates":2,"updated":0,"missionChanged":0}');
select t.eq('B는 여전히 한 줄', (select to_jsonb(count(*)::int) from public.places where name = 'B'), '1');
reset role;
select t.ok('표 제약: 같은 (이름, 좌표)는 직접 넣어도 거부',
  t.err($q$insert into public.places (name, lat, lng) values ('시기점', 35.7, 127.7)$q$) like '23505:%');
select t.ok('표에 period 칸이 없어 직접 넣기도 거부',
  t.err($q$insert into public.places (name, lat, lng, period) values ('시기직접', 1, 1, 'Q1')$q$) like '42703:%');
set role authenticated;
-- 화면 JSON(place_json)에 period 키 없음
select t.ok('list_places 원소에 period 키 없음',
  not exists (select from jsonb_array_elements(public.list_places()) e where e ? 'period'));
select t.ok('get_places 원소에 period 키 없음', not (public.get_places(array[t.pid('시기점')]) -> 0 ? 'period'));
select t.ok('update_memo의 place에 period 키 없음', not (public.update_memo(t.pid('시기점'), '시기 메모') -> 'place' ? 'period'));
-- 지운 장소는 실제로 지워진다. 시기 키와 관계없이 같은 이름·좌표로 다시 가져오면 기록 없는 새 장소가 된다.
create temp table period_gone as select t.pid('시기점') as id;
select t.ok('시기점 지우기', public.delete_place((select id from period_gone)));
select t.eq('다른 시기 키로 다시 가져와도 새 장소(imported 1)',
  public.import_places('[{"name":"시기점","period":"Q9","lat":35.7,"lng":127.7}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('새 시기점: 새 id, 옛 기록 없음',
  (select jsonb_build_array(id <> (select id from period_gone), (select count(*) from public.missions m where m.place_id = p.id),
                            exists (select from public.missions m where m.place_id = (select id from period_gone)))
   from public.places p where name = '시기점'),
  '[true, 0, false]');

-- ---------- save_mission ----------
-- A의 미션은 지금 "M_01 ~ 02"(M_01, M_02). 예전 범위의 M_03 기록을 만들 수 없어야 한다.
select t.raises('없는 장소', $q$select public.save_mission(999999, 'M_01', '{"done":false}', null)$q$, '장소를 찾을 수 없습니다.');
select t.raises('장소 id null', $q$select public.save_mission(null, 'M_01', '{"done":false}', null)$q$, '장소를 찾을 수 없습니다.');
select t.raises('장소에 없는 미션', $q$select t.sm('A', 'M_03', '{"done":false}', null)$q$, '이 장소에 없는 미션입니다.');
select t.raises('미션 이름 null', $q$select t.sm('A', null, '{"done":false}', null)$q$, '이 장소에 없는 미션입니다.');
select t.raises('없는 미션 검사가 형식 검사보다 먼저', $q$select t.sm('A', 'M_09', '{"done":"x"}', null)$q$, '이 장소에 없는 미션입니다.');
select t.raises('본문이 객체가 아님', $q$select t.sm('A', 'M_01', '[]', null)$q$, '잘못된 요청 본문입니다.');
select t.raises('본문 null', $q$select t.sm('A', 'M_01', null, null)$q$, '잘못된 요청 본문입니다.');
select t.raises('done이 문자열', $q$select t.sm('A', 'M_01', '{"done":"true"}', null)$q$, '완료 여부는 true/false여야 합니다.');
select t.raises('done이 null', $q$select t.sm('A', 'M_01', '{"done":null}', null)$q$, '완료 여부는 true/false여야 합니다.');
select t.eq('이름(worker)은 쓰지 않으므로 종류를 검사하지 않음(기록 없음 + base 77 → 충돌)', t.sm('A', 'M_01', '{"worker":5}', 77), '{"status":"conflict","record":null}');
select t.raises('flightTime 숫자', $q$select t.sm('A', 'M_01', '{"flightTime":5}', null)$q$, '비행시간은(는) 문자열이어야 합니다.');
select t.raises('batteryNo null', $q$select t.sm('A', 'M_01', '{"batteryNo":null}', null)$q$, '배터리 번호은(는) 문자열이어야 합니다.');
select t.raises('batteryLeft 숫자', $q$select t.sm('A', 'M_01', '{"batteryLeft":45}', null)$q$, '배터리 남은 용량은(는) 문자열이어야 합니다.');
select t.raises('허용 키가 없으면', $q$select t.sm('A', 'M_01', '{"foo":1,"baseVersion":1,"version":3}', null)$q$, '바꿀 내용이 없습니다.');
select t.raises('빈 객체', $q$select t.sm('A', 'M_01', '{}', null)$q$, '바꿀 내용이 없습니다.');
select t.raises('형식 오류가 충돌보다 먼저', $q$select t.sm('A', 'M_01', '{"flightTime":1}', 77)$q$, '비행시간은(는) 문자열이어야 합니다.');
select t.eq('기록이 없는데 base 1이면 충돌(record null)', t.sm('A', 'M_01', '{"worker":"x"}', 1), '{"status":"conflict","record":null}');
select t.ok('충돌이면 기록을 만들지 않음', not exists (select from public.missions where place_id = t.pid('A') and mission = 'M_01'));

select t.eq('새 기록: 이름은 보낸 값 대신 저장자 아이디, 다른 칸은 줄바꿈·탭을 공백 하나로·앞뒤 공백 제거, version 1',
  (select jsonb_build_object('status', r -> 'status', 'worker', r #> '{record,worker}', 'batteryNo', r #> '{record,batteryNo}', 'version', r #> '{record,version}', 'done', r #> '{record,done}',
                             'batteryLeft', r #> '{record,batteryLeft}', 'mission', r #> '{record,mission}', 'keys', (select jsonb_agg(k order by k) from jsonb_object_keys(r -> 'record') k))
   from t.sm('A', 'M_01', E'{"worker":" \\u3000홍\\t\\n길동\\r\\n ","batteryNo":" \\u30003\\t\\n번\\r\\n ","unknown":1}', null) r),
  '{"status":"ok","worker":"김현장","batteryNo":"3 번","version":1,"done":false,"batteryLeft":"","mission":"M_01",
    "keys":["batteryLeft","batteryNo","done","flightTime","mission","updatedAt","version","worker"]}');
select t.ok('updatedAt은 UTC ISO 8601',
  (select (t.sm('A', 'M_01', '{"flightTime":"10분"}', 1) #>> '{record,updatedAt}') ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'));
select t.eq('base null인데 기록이 있으면 충돌(최신 기록과 함께)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,flightTime}') from t.sm('A', 'M_01', '{"worker":"y"}', null) r),
  '["conflict",2,"10분"]');
select t.eq('base가 오래되면 충돌', t.sm('A', 'M_01', '{"worker":"y"}', 1) -> 'status', '"conflict"');
select t.eq('충돌 판정이 남은 용량 검사보다 먼저', t.sm('A', 'M_01', '{"batteryLeft":"abc"}', 1) -> 'status', '"conflict"');
select t.eq('batteryLeft "45%" → "45", version 3',
  (select jsonb_build_array(r #> '{record,batteryLeft}', r #> '{record,version}', r #> '{record,worker}') from t.sm('A', 'M_01', '{"batteryLeft":" 45% "}', 2) r),
  '["45",3,"김현장"]');
select t.eq('batteryLeft "045" → "45"', t.sm('A', 'M_01', '{"batteryLeft":"045"}', 3) #> '{record,batteryLeft}', '"45"');
select t.eq('batteryLeft "100"', t.sm('A', 'M_01', '{"batteryLeft":"100"}', 4) #> '{record,batteryLeft}', '"100"');
select t.eq('batteryLeft "0%" → "0"', t.sm('A', 'M_01', '{"batteryLeft":"0%"}', 5) #> '{record,batteryLeft}', '"0"');
select t.eq('batteryLeft "%" → 빈 칸', t.sm('A', 'M_01', '{"batteryLeft":"%"}', 6) #> '{record,batteryLeft}', '""');
select t.raises('batteryLeft "101"', $q$select t.sm('A', 'M_01', '{"batteryLeft":"101"}', 7)$q$, '마지막 배터리 남은 용량은 0~100 사이 숫자만 적어 주세요.');
select t.raises('batteryLeft "4 5"', $q$select t.sm('A', 'M_01', '{"batteryLeft":"4 5"}', 7)$q$, '마지막 배터리 남은 용량은 0~100 사이 숫자만 적어 주세요.');
select t.raises('batteryLeft "45%%"', $q$select t.sm('A', 'M_01', '{"batteryLeft":"45%%"}', 7)$q$, '마지막 배터리 남은 용량은 0~100 사이 숫자만 적어 주세요.');
select t.raises('batteryLeft "１０"(전각)', $q$select t.sm('A', 'M_01', '{"batteryLeft":"１０"}', 7)$q$, '마지막 배터리 남은 용량은 0~100 사이 숫자만 적어 주세요.');
select t.raises('칸이 빠진 채 완료', $q$select t.sm('A', 'M_01', '{"done":true}', 7)$q$, '완료로 저장하려면 이름, 비행시간, 사용한 배터리 번호, 마지막 배터리 남은 용량을 모두 적어야 합니다.');
select t.eq('완료 실패는 아무것도 쓰지 않음(version 7 그대로)', (select to_jsonb(version) from public.missions where place_id = t.pid('A') and mission = 'M_01'), '7');
select t.eq('네 칸을 채우며 완료',
  (select jsonb_build_array(r -> 'status', r #> '{record,done}', r #> '{record,version}', r #> '{record,batteryLeft}')
   from t.sm('A', 'M_01', '{"done":true,"batteryNo":"3","batteryLeft":"20%"}', 7) r),
  '["ok",true,8,"20"]');
select t.raises('완료된 기록에서 비행시간을 공백으로 비우면 거부', $q$select t.sm('A', 'M_01', '{"flightTime":"  \t "}', 8)$q$, '완료로 저장하려면 이름, 비행시간, 사용한 배터리 번호, 마지막 배터리 남은 용량을 모두 적어야 합니다.');
select t.eq('완료 해제와 함께 비우기는 허용', t.sm('A', 'M_01', '{"done":false,"flightTime":""}', 8) #> '{record,version}', '9');
select t.eq('텍스트는 200자로 자름', (select to_jsonb(char_length(t.sm('A', 'M_01', jsonb_build_object('batteryNo', repeat('가', 250)), 9) #>> '{record,batteryNo}'))), '200');
select t.eq('일부 칸만 바꾸면 다른 칸은 그대로',
  (select jsonb_build_array(r #> '{record,flightTime}', r #> '{record,batteryLeft}', r #> '{record,done}', r #> '{record,version}') from t.sm('A', 'M_01', '{"flightTime":"5분"}', 10) r),
  '["5분","20",false,11]');

-- ---------- authenticated는 표에 직접 쓸 수 없다(쓰기는 RPC만) ----------
-- version을 안 올린 직접 UPDATE·INSERT도, 올린 것도 권한에서 막힌다.
select t.ok('직접 places insert 거부', t.err($q$insert into public.places (name, lat, lng) values ('직접', 1, 2)$q$) like '42501:%');
select t.ok('직접 places update 거부', t.err($q$update public.places set memo = 'x'$q$) like '42501:%');
select t.ok('직접 places delete 거부', t.err('delete from public.places') like '42501:%');
select t.ok('직접 missions insert 거부(version 없이)',
  t.err(format($q$insert into public.missions (place_id, mission, worker) values (%s, 'M_02', '직접')$q$, t.pid('A'))) like '42501:%');
select t.ok('직접 missions update 거부(version 안 올림)', t.err($q$update public.missions set worker = '직접'$q$) like '42501:%');
select t.ok('직접 missions update 거부(version 올림)', t.err($q$update public.missions set worker = '직접', version = version + 1$q$) like '42501:%');
select t.ok('직접 missions delete 거부', t.err('delete from public.missions') like '42501:%');
select t.ok('직접 truncate 거부', t.err('truncate public.missions') like '42501:%' and t.err('truncate public.places cascade') like '42501:%');
select t.eq('직접 쓰기 시도 뒤에도 A의 기록 그대로',
  (select jsonb_agg(jsonb_build_array(mission, version) order by mission) from public.missions where place_id = t.pid('A')),
  '[["M_01", 11], ["M_02", 1]]');
reset role;

-- ---------- 대시보드(postgres)처럼 표 권한이 있는 쓰기도 트리거가 지킨다 ----------
-- 로그인 없이(JWT 없이) 쓰는 것을 흉내 낸다.
select t.logout();
insert into public.places (name, mission, lat, lng) values ('직접', 'K_1 ~ 3', 1.123456789, 2);
select t.eq('직접 삽입도 좌표를 7자리로', (select to_jsonb(lat) from public.places where name = '직접'), '1.1234568');
select t.ok('로그인 없이 쓰면 updated_by null', (select updated_by is null from public.places where name = '직접'));
-- 표 제약(CHECK)은 트리거 뒤에 보므로 범위 안의 미션으로 시험한다
select t.ok('직접 삽입: done인데 칸이 비면 CHECK 위반',
  t.err(format($q$insert into public.missions (place_id, mission, done) values (%s, 'K_1', true)$q$, t.pid('직접'))) like '23514:%');
select t.ok('직접 삽입: 남은 용량에 숫자 아닌 값이면 CHECK 위반',
  t.err(format($q$insert into public.missions (place_id, mission, battery_left) values (%s, 'K_1', '4a')$q$, t.pid('직접'))) like '23514:%');
select t.ok('직접 삽입: 공백뿐인 이름으로 done이면 CHECK 위반',
  t.err(format($q$insert into public.missions (place_id, mission, done, worker, flight_time, battery_no, battery_left) values (%s, 'K_1', true, E'\u3000', '1', '1', '1')$q$, t.pid('직접'))) like '23514:%');
select t.raises('직접 삽입: 범위 밖 미션은 트리거가 거부',
  format($q$insert into public.missions (place_id, mission) values (%s, 'K_4')$q$, t.pid('직접')), '이 장소에 없는 미션입니다.');
select t.raises('직접 삽입: 없는 장소', $q$insert into public.missions (place_id, mission) values (999999, 'K_1')$q$, '장소를 찾을 수 없습니다.');
select t.eq('직접 삽입: version을 5로 줘도 오류 없이 들어감',
  to_jsonb(t.err(format($q$insert into public.missions (place_id, mission, version, worker) values (%s, 'K_1', 5, '직접')$q$, t.pid('직접')))), null);
select t.eq('직접 삽입 version은 트리거가 1로', (select to_jsonb(version) from public.missions where place_id = t.pid('직접') and mission = 'K_1'), '1');
update public.missions set worker = '직접2' where place_id = t.pid('직접') and mission = 'K_1';
select t.eq('version을 안 올린 직접 UPDATE도 트리거가 올림(2)', (select to_jsonb(version) from public.missions where place_id = t.pid('직접') and mission = 'K_1'), '2');
update public.missions set worker = '직접3', version = 100 where place_id = t.pid('직접') and mission = 'K_1';
select t.eq('version을 크게 줘도 이전 값 + 1(3)', (select to_jsonb(version) from public.missions where place_id = t.pid('직접') and mission = 'K_1'), '3');
update public.missions set version = 1 where place_id = t.pid('직접') and mission = 'K_1';
select t.eq('version을 줄여도 이전 값 + 1(4)', (select to_jsonb(version) from public.missions where place_id = t.pid('직접') and mission = 'K_1'), '4');
select t.raises('직접 수정: 범위 밖 미션으로 바꾸기 거부',
  format($q$update public.missions set mission = 'K_9' where place_id = %s and mission = 'K_1'$q$, t.pid('직접')), '이 장소에 없는 미션입니다.');
-- 화면이 들고 있던 오래된 version으로 저장하면 충돌(직접 쓰기가 version을 올렸으므로)
select t.login(:'u1', :'u1_claims');
set role authenticated;
select t.eq('직접 수정 뒤 오래된 version 저장은 충돌(최신 기록과 함께)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,worker}') from t.sm('직접', 'K_1', '{"worker":"화면"}', 1) r),
  '["conflict",4,"직접3"]');
select t.eq('최신 version으로는 저장(이름은 저장자 아이디), updated_by는 로그인 사용자',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,worker}') from t.sm('직접', 'K_1', '{"worker":"화면"}', 4) r), '["ok",5,"김현장"]');
reset role;
select t.ok('RPC로 고친 기록의 updated_by = u1',
  (select updated_by = :'u1'::uuid from public.missions where place_id = t.pid('직접') and mission = 'K_1'));
-- 대시보드에서 장소를 아예 지우는 것(완전 삭제)은 그대로 된다. 기록도 함께 지워진다.
select t.logout();
create temp table direct_gone as select t.pid('직접') as id;
delete from public.places where name = '직접';
select t.ok('대시보드 완전 삭제: 장소와 기록 모두 없음',
  t.pid('직접') is null and not exists (select from public.missions where place_id = (select id from direct_gone)));
select t.login(:'u1', :'u1_claims');
set role authenticated;

-- ---------- list_places ----------
select t.eq('list_places 원소 키',
  (select jsonb_agg(k order by k) from jsonb_object_keys(public.list_places() -> 0) k),
  '["address","createdAt","district","id","lat","lng","memo","mission","missions","name","phone","updatedAt"]');
select t.ok('list_places는 id 순',
  (select bool_and(a < b) from (select (e ->> 'id')::bigint a, lead((e ->> 'id')::bigint) over (order by o) b
                                from jsonb_array_elements(public.list_places()) with ordinality x(e, o)) s where b is not null));
select t.eq('list_places 개수 = 살아 있는 장소 수(지운 L 제외)',
  to_jsonb(jsonb_array_length(public.list_places())), (select to_jsonb(count(*)::int) from public.places where deleted_at is null));
select t.ok('지운 L은 list_places에 없음', not exists (select from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'L'));
select t.eq('기록 없는 장소는 missions []',
  (select e -> 'missions' from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'B'), '[]');
select t.eq('A의 기록은 id 순(M_02 먼저 만들었음)',
  (select jsonb_agg(m -> 'mission') from jsonb_array_elements(public.list_places()) e, jsonb_array_elements(e -> 'missions') m where e ->> 'name' = 'A'),
  '["M_02","M_01"]');
select t.eq('좌표는 숫자, done은 불리언',
  (select jsonb_build_array(jsonb_typeof(e -> 'lat'), jsonb_typeof(e -> 'id'), jsonb_typeof(e #> '{missions,0,done}'), jsonb_typeof(e #> '{missions,0,version}'))
   from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'A'),
  '["number","number","boolean","number"]');

-- ---------- get_places(계약 C2) ----------
select t.eq('get_places: list_places 원소와 같은 모양, id 순, 없는 번호·null·중복은 빠짐',
  public.get_places(array[t.pid('B'), 999999, null, t.pid('A2'), t.pid('A'), t.pid('B')]),
  (select jsonb_agg(e order by (e ->> 'id')::bigint) from jsonb_array_elements(public.list_places()) e where e ->> 'name' in ('A', 'A2', 'B')));
select t.eq('get_places: 지운 장소는 빠짐', public.get_places(array[t.pid('L')]), '[]');
select t.eq('get_places: 빈 배열 → []', public.get_places('{}'), '[]');
select t.eq('get_places: null → []', public.get_places(null), '[]');
select t.ok('get_places: 500개까지는 됨', t.err('select public.get_places(array(select generate_series(1, 500)::bigint))') is null);
select t.raises('get_places: 501개는 오류', 'select public.get_places(array(select generate_series(1, 501)::bigint))', '한 번에 조회할 수 있는 장소는 500개까지입니다.');

-- ---------- update_memo(계약 C1) ----------
select t.raises('메모 null', $q$select public.update_memo(t.pid('A'), null)$q$, '메모는 문자열이어야 합니다.');
select t.raises('메모: 없는 장소', $q$select public.update_memo(999999, 'x')$q$, '장소를 찾을 수 없습니다.');
select t.eq('메모는 줄바꿈 유지', public.update_memo(t.pid('A'), E'첫 줄\n둘째 줄\t') #> '{place,memo}', to_jsonb(E'첫 줄\n둘째 줄\t'::text));
select t.eq('메모는 2000자로 자름', to_jsonb(char_length(public.update_memo(t.pid('A'), repeat('가', 2500)) #>> '{place,memo}')), '2000');
create temp table memo_result as select public.update_memo(t.pid('A'), '메모2') as r;
select t.eq('update_memo 결과는 {status, place}, status ok',
  (select jsonb_build_array(r -> 'status', (select jsonb_agg(k order by k) from jsonb_object_keys(r) k)) from memo_result), '["ok", ["place", "status"]]');
select t.eq('update_memo의 place = list_places 원소', (select r -> 'place' from memo_result),
  (select e from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'A'));
select t.ok('메모를 고치면 updatedAt이 createdAt 이후',
  (select (e ->> 'updatedAt') > (e ->> 'createdAt') from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'A'));
select t.eq('기준 메모가 저장된 것과 같으면 저장(ok)',
  (select jsonb_build_array(r -> 'status', r #> '{place,memo}') from public.update_memo(t.pid('A'), '메모3', '메모2') r), '["ok","메모3"]');
select t.eq('기준 메모가 다르면 충돌, 지금 장소를 돌려줌',
  (select jsonb_build_array(r -> 'status', r #> '{place,memo}', r #> '{place,name}') from public.update_memo(t.pid('A'), '덮어쓰기', '메모2') r),
  '["conflict","메모3","A"]');
select t.eq('충돌이면 저장하지 않음', (select to_jsonb(memo) from public.places where name = 'A'), '"메모3"');
create temp table memo_conflict as select public.update_memo(t.pid('A'), '덮어쓰기', '옛 메모') as r;
select t.eq('충돌 결과의 place도 list_places 원소와 같음', (select r -> 'place' from memo_conflict),
  (select e from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'A'));
select t.eq('저장된 메모가 이미 새 메모와 같으면 ok(같은 요청을 다시 보냄)',
  public.update_memo(t.pid('A'), '메모3', '메모2') -> 'status', '"ok"');
select t.eq('기준 메모 빈 문자열도 비교함', public.update_memo(t.pid('A'), 'y', '') -> 'status', '"conflict"');
select t.eq('기준 메모 null이면 조건 없이 저장', public.update_memo(t.pid('A'), '메모4', null) #> '{place,memo}', '"메모4"');
select t.eq('인자 이름으로 3인자 호출(PostgREST 방식)',
  public.update_memo(p_place_id => t.pid('A'), p_memo => '메모5', p_base_memo => '메모4') -> 'status', '"ok"');
select t.eq('인자 이름으로 2인자 호출(예전 화면)',
  public.update_memo(p_place_id => t.pid('A'), p_memo => '메모6') #> '{place,memo}', '"메모6"');

-- ---------- delete_place(실제 삭제, 계약 C3) ----------
-- 행을 실제로 지운다. 미션 기록은 외래키(on delete cascade)로 함께 지워지고, 다시 등록하면 기록 없는 새 장소다.
select t.ok('지우기 전 A의 기록 있음', exists (select from public.missions where place_id = t.pid('A')));
create temp table gone as select t.pid('A') as id, (select count(*) from public.missions where place_id = t.pid('A')) as n;
select t.ok('delete_place → true', public.delete_place((select id from gone)));
select t.ok('실제 삭제: 장소 행이 없어짐', not exists (select from public.places where id = (select id from gone)));
select t.ok('실제 삭제: 그 장소의 미션 기록도 없어짐(지우기 전에는 있었음)',
  (select n from gone) > 0 and not exists (select from public.missions where place_id = (select id from gone)));
select t.ok('지운 장소는 list_places에서 빠짐', not exists (select from jsonb_array_elements(public.list_places()) e where (e ->> 'id')::bigint = (select id from gone)));
select t.eq('지운 장소는 get_places에서도 빠짐', public.get_places(array[(select id from gone)]), '[]');
select t.ok('다시 지우면 false', not public.delete_place((select id from gone)));
select t.ok('없는 장소 지우기 false', not public.delete_place(999999));
select t.ok('null 장소 지우기 false', not public.delete_place(null));
select t.raises('지운 장소에 미션 저장 → 장소 없음',
  format($q$select public.save_mission(%s, 'M_01', '{"worker":"x"}', 11)$q$, (select id from gone)), '장소를 찾을 수 없습니다.');
select t.raises('지운 장소 메모 → 장소 없음', format($q$select public.update_memo(%s, 'x')$q$, (select id from gone)), '장소를 찾을 수 없습니다.');
select t.raises('지운 장소에 clear_mission → 장소 없음',
  format($q$select public.clear_mission(%s, 'M_01', null)$q$, (select id from gone)), '장소를 찾을 수 없습니다.');
-- 같은 이름·좌표로 다시 가져오면 새 장소다(옛 id·옛 기록·옛 메모는 이어받지 않는다).
select t.eq('지운 장소 다시 가져오기 → imported 1(새 장소)',
  public.import_places('[{"name":"A","district":"서산시","address":"남면 2","phone":"010-1","memo":"메모6","mission":"M_01 ~ 02","lat":36.1234568,"lng":126.1}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('새 장소: 새 id, deleted_at 비어 있음, 값은 CSV 그대로',
  (select jsonb_build_array(id <> (select id from gone), deleted_at is null, district, address, phone, memo, mission) from public.places where name = 'A'),
  '[true, true, "서산시", "남면 2", "010-1", "메모6", "M_01 ~ 02"]');
select t.eq('같은 (이름, 좌표) 행은 하나뿐', (select to_jsonb(count(*)::int) from public.places where name = 'A' and lat = 36.1234568 and lng = 126.1), '1');
select t.eq('새 장소에는 옛 미션 기록이 없음(list_places missions [])',
  (select e -> 'missions' from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'A'), '[]');
select t.ok('옛 장소 id에도 기록이 없음', not exists (select from public.missions where place_id = (select id from gone)));
select t.eq('다시 가져온 뒤 또 가져오면 평소처럼 중복', public.import_places('[{"name":"A","lat":36.1234568,"lng":126.1}]'),
  '{"imported":0,"duplicates":1,"updated":0,"missionChanged":0}');
select t.eq('새 장소의 첫 저장은 version 1(옛 version 11을 잇지 않음)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}') from t.sm('A', 'M_01', '{"worker":"새로"}', null) r), '["ok",1]');
select t.eq('옛 version을 기준으로 저장하면 충돌(기록은 version 1)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}') from t.sm('A', 'M_01', '{"worker":"옛화면"}', 11) r), '["conflict",1]');
-- 지운 뒤 같은 장소를 두 줄로 가져오기: 첫 줄은 새 장소(imported), 둘째 줄은 평소 갱신(미션명 바뀜)
select t.eq('RV 가져오기', public.import_places('[{"name":"RV","mission":"V_1 ~ 2","lat":35.1,"lng":127.1}]') -> 'imported', '1');
select t.eq('RV 기록', t.sm('RV', 'V_2', '{"flightTime":"옛"}', null) -> 'status', '"ok"');
create temp table rv_gone as select t.pid('RV') as id;
select t.ok('RV 지우기', public.delete_place(t.pid('RV')));
select t.eq('지운 장소 + 같은 장소 두 줄: 1 삽입, 1 중복(갱신·missionChanged)',
  public.import_places('[{"name":"RV","mission":"V_1 ~ 3","lat":35.1,"lng":127.1},{"name":"RV","mission":"V_1 ~ 4","lat":35.1,"lng":127.1}]'),
  '{"imported":1,"duplicates":1,"updated":1,"missionChanged":1}');
select t.eq('RV: 새 id, 미션명은 마지막 줄 값, 옛 기록(V_2)은 없음',
  (select jsonb_build_array(p.id <> (select id from rv_gone), p.mission, p.deleted_at is null, (select count(*) from public.missions m where m.place_id = p.id))
   from public.places p where p.name = 'RV'),
  '[true, "V_1 ~ 4", true, 0]');
-- import_places의 되살리기 분기(deleted_at이 찬 행)는 코드에 남아 있다. 지금은 삭제 표시된 행이 생기지 않으므로
-- 대시보드에서 직접 표시한 옛 행으로 그 규칙(같은 id, 기록 보존, 갱신 규칙)만 확인한다.
select t.eq('되살리기 시험 장소 SD', public.import_places('[{"name":"SD","district":"태안군","mission":"SD_1 ~ 2","memo":"옛 메모","lat":35.15,"lng":127.15}]') -> 'imported', '1');
select t.eq('SD 기록', t.sm('SD', 'SD_1', '{"flightTime":"옛"}', null) -> 'status', '"ok"');
create temp table sd_old as select t.pid('SD') as id;
reset role;
update public.places set deleted_at = now() where name = 'SD';
set role authenticated;
select t.ok('옛 삭제 표시 행은 list_places에서 빠짐', not exists (select from jsonb_array_elements(public.list_places()) e where e ->> 'name' = 'SD'));
select t.ok('옛 삭제 표시 행에는 delete_place가 false(이미 지운 장소)', not public.delete_place((select id from sd_old)));
select t.raises('옛 삭제 표시 행에는 clear_mission도 장소 없음', format($q$select public.clear_mission(%s, 'SD_1', null)$q$, (select id from sd_old)), '장소를 찾을 수 없습니다.');
select t.eq('옛 삭제 표시 행을 다시 가져오면 되살림(imported 1)',
  public.import_places('[{"name":"SD","district":"","address":"새 주소","memo":"새 메모","lat":35.15,"lng":127.15}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('되살린 SD: 같은 id, deleted_at 비움, 주소만 CSV로, 메모·미션명 그대로, 옛 기록 보존',
  (select jsonb_build_array(id = (select id from sd_old), deleted_at is null, district, address, memo, mission,
                            (select jsonb_agg(m.mission || ':' || m.flight_time) from public.missions m where m.place_id = p.id))
   from public.places p where name = 'SD'),
  '[true, true, "태안군", "새 주소", "옛 메모", "SD_1 ~ 2", ["SD_1:옛"]]');

-- ---------- clear_mission: 미션 기록 하나 지우기 ----------
select t.eq('지우기 시험 장소(CL_1 ~ 3)', public.import_places('[{"name":"CL","mission":"CL_1 ~ 3","lat":35.25,"lng":127.25}]') -> 'imported', '1');
select t.eq('CL_1 기록(version 1)', t.sm('CL', 'CL_1', '{"flightTime":"1분"}', null) #> '{record,version}', '1');
select t.eq('CL_2 완료 기록', t.sm('CL', 'CL_2', '{"done":true,"worker":"x","flightTime":"2분","batteryNo":"2","batteryLeft":"50"}', null) #> '{record,done}', 'true');
select t.eq('CL_3 기록(version 1)', t.sm('CL', 'CL_3', '{"flightTime":"3분"}', null) #> '{record,version}', '1');
select t.eq('CL_3을 한 번 더 고침(version 2)', t.sm('CL', 'CL_3', '{"flightTime":"3분 30초"}', 1) #> '{record,version}', '2');
select t.eq('clear_mission 결과는 {status, cleared}',
  (select jsonb_agg(k order by k) from jsonb_object_keys(public.clear_mission(t.pid('CL'), 'CL_1', 1)) k), '["cleared", "status"]');
select t.ok('CL_1 기록이 없어짐', not exists (select from public.missions where place_id = t.pid('CL') and mission = 'CL_1'));
select t.eq('list_places에서 CL_1이 빠지고 나머지 기록은 그대로',
  (select jsonb_agg(m -> 'mission') from jsonb_array_elements(public.list_places()) e, jsonb_array_elements(e -> 'missions') m where e ->> 'name' = 'CL'),
  '["CL_2","CL_3"]');
select t.eq('get_places에서도 CL_1이 빠짐',
  (select jsonb_agg(m -> 'mission') from jsonb_array_elements(public.get_places(array[t.pid('CL')]) -> 0 -> 'missions') m), '["CL_2","CL_3"]');
select t.eq('이미 없는 기록 지우기 → cleared false', public.clear_mission(t.pid('CL'), 'CL_1', 1), '{"status":"ok","cleared":false}');
select t.eq('한 번도 없던 미션명 → cleared false', public.clear_mission(t.pid('CL'), 'CL_9', null), '{"status":"ok","cleared":false}');
select t.eq('미션명 null → cleared false', public.clear_mission(t.pid('CL'), null, null), '{"status":"ok","cleared":false}');
select t.eq('미션명은 정확히 일치해야 함(대소문자·공백 다르면 cleared false)',
  jsonb_build_array(public.clear_mission(t.pid('CL'), 'cl_2', null) -> 'cleared', public.clear_mission(t.pid('CL'), ' CL_2', null) -> 'cleared'), '[false, false]');
select t.ok('지워지지 않은 기록은 그대로', exists (select from public.missions where place_id = t.pid('CL') and mission = 'CL_2'));
create temp table cl_conflict as select public.clear_mission(t.pid('CL'), 'CL_3', 1) as r;
select t.eq('버전이 다르면 지우지 않고 conflict(지금 기록 version 2)',
  (select jsonb_build_array(r -> 'status', r #> '{record,mission}', r #> '{record,version}', r ? 'cleared') from cl_conflict), '["conflict","CL_3",2,false]');
select t.eq('conflict의 record는 list_places 기록 원소와 같은 모양',
  (select r -> 'record' from cl_conflict),
  (select m from jsonb_array_elements(public.list_places()) e, jsonb_array_elements(e -> 'missions') m where e ->> 'name' = 'CL' and m ->> 'mission' = 'CL_3'));
select t.ok('conflict면 기록이 지워지지 않음', exists (select from public.missions where place_id = t.pid('CL') and mission = 'CL_3' and version = 2));
select t.eq('미래 version(3)도 다르면 conflict', public.clear_mission(t.pid('CL'), 'CL_3', 3) -> 'status', '"conflict"');
select t.eq('기준 version이 맞으면 지움', public.clear_mission(t.pid('CL'), 'CL_3', 2), '{"status":"ok","cleared":true}');
select t.eq('완료(done)된 기록도 지워짐(기준 version null이면 version 확인 없이)', public.clear_mission(t.pid('CL'), 'CL_2', null), '{"status":"ok","cleared":true}');
select t.ok('CL의 기록이 모두 없어짐', not exists (select from public.missions where place_id = t.pid('CL')));
select t.ok('장소는 그대로 남음', t.pid('CL') is not null);
select t.eq('지운 뒤 같은 미션을 저장하면 새 기록(version 1)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,flightTime}') from t.sm('CL', 'CL_1', '{"flightTime":"새 1분"}', null) r), '["ok",1,"새 1분"]');
select t.eq('지운 뒤 옛 version으로 저장하면 충돌(기록 없음)',
  t.sm('CL', 'CL_2', '{"flightTime":"옛화면"}', 1), '{"status":"conflict","record":null}');
-- 미션명 범위를 줄여 범위 밖이 된 옛 기록도 이름이 맞으면 지울 수 있다
select t.eq('범위 밖이 될 CL_3 다시 만들기', t.sm('CL', 'CL_3', '{"flightTime":"범위"}', null) #> '{record,version}', '1');
select t.eq('범위를 줄이면 missionChanged', public.import_places('[{"name":"CL","mission":"CL_1 ~ 2","lat":35.25,"lng":127.25}]') -> 'missionChanged', '1');
select t.raises('범위 밖 기록은 save_mission으로 못 고침', $q$select t.sm('CL', 'CL_3', '{"flightTime":"x"}', 1)$q$, '이 장소에 없는 미션입니다.');
select t.eq('범위 밖 기록도 clear_mission으로는 지워짐', public.clear_mission(t.pid('CL'), 'CL_3', 1), '{"status":"ok","cleared":true}');
select t.ok('범위 밖 기록이 없어짐', not exists (select from public.missions where place_id = t.pid('CL') and mission = 'CL_3'));
select t.raises('없는 장소 clear_mission', $q$select public.clear_mission(999999, 'CL_1', null)$q$, '장소를 찾을 수 없습니다.');
select t.raises('장소 id null clear_mission', $q$select public.clear_mission(null, 'CL_1', null)$q$, '장소를 찾을 수 없습니다.');
select t.ok('clear_mission은 다른 장소의 같은 이름 기록을 건드리지 않음',
  (select count(*) from public.missions where mission = 'M_01') >= 1 and public.clear_mission(t.pid('CL'), 'M_01', null) = '{"status":"ok","cleared":false}'
  and (select count(*) from public.missions where mission = 'M_01') >= 1);
-- 장소를 지우면 남은 기록도 함께 지워진다
select t.ok('CL 지우기(남은 CL_1 기록도 함께)', public.delete_place(t.pid('CL')));
select t.ok('CL과 CL 기록이 모두 없어짐', t.pid('CL') is null and not exists (select from public.missions where mission like 'CL\_%'));

-- ---------- 범위 밖 기록 ----------
-- 미션명 범위가 줄면 범위 밖 기록은 지우지 않고 남긴다(화면이 숨김). 고칠 수는 없고, 범위가 돌아오면 이어서 고친다.
select t.eq('범위 시험 장소(R_1 ~ 3)', public.import_places('[{"name":"R","mission":"R_1 ~ 3","lat":35.2,"lng":127.2}]') -> 'imported', '1');
select t.eq('R_3 기록(version 1)', t.sm('R', 'R_3', '{"batteryNo":"범위"}', null) #> '{record,version}', '1');
select t.eq('미션명 범위를 줄이면 missionChanged', public.import_places('[{"name":"R","mission":"R_1 ~ 2","lat":35.2,"lng":127.2}]'),
  '{"imported":0,"duplicates":1,"updated":1,"missionChanged":1}');
select t.eq('범위 밖 기록도 list_places에 그대로 나옴',
  (select jsonb_agg(m -> 'mission') from jsonb_array_elements(public.list_places()) e, jsonb_array_elements(e -> 'missions') m where e ->> 'name' = 'R'),
  '["R_3"]');
select t.raises('범위 밖 기록은 save_mission으로 못 고침', $q$select t.sm('R', 'R_3', '{"worker":"x"}', 1)$q$, '이 장소에 없는 미션입니다.');
reset role;
select t.raises('범위 밖 기록은 대시보드 직접 UPDATE도 트리거가 거부',
  format($q$update public.missions set worker = 'x' where place_id = %s and mission = 'R_3'$q$, t.pid('R')), '이 장소에 없는 미션입니다.');
set role authenticated;
select t.eq('범위를 되돌리기', public.import_places('[{"name":"R","mission":"R_1 ~ 3","lat":35.2,"lng":127.2}]') -> 'missionChanged', '1');
select t.eq('범위가 돌아오면 같은 기록을 이어서 고침(version 2)',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,batteryNo}') from t.sm('R', 'R_3', '{"flightTime":"7분"}', 1) r),
  '["ok",2,"범위"]');

-- ---------- 미션 기록 이름 = 저장한 사람의 아이디(화면이 보낸 이름은 쓰지 않음) ----------
select t.eq('이름 시험 장소(W_1 ~ 3)', public.import_places('[{"name":"W","mission":"W_1 ~ 3","lat":35.3,"lng":127.3}]') -> 'imported', '1');
select t.eq('보낸 이름 대신 JWT app_metadata.login_id(사용자가 바꾼 user_metadata는 무시)',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}', r #> '{record,flightTime}') from t.sm('W', 'W_1', '{"worker":"다른 사람","flightTime":"1분"}', null) r),
  '["ok","김현장","1분"]');
select t.eq('이름 값이 문자열이 아니어도 저장자 아이디', t.sm('W', 'W_1', '{"worker":5}', 1) #> '{record,worker}', '"김현장"');
select t.login(:'u2', :'u2_claims');
select t.eq('이름 키 없이 저장하면 기존 이름 유지(다른 사람이 저장해도)',
  (select jsonb_build_array(r #> '{record,worker}', r #> '{record,flightTime}', r #> '{record,version}') from t.sm('W', 'W_1', '{"flightTime":"2분"}', 2) r),
  '["김현장","2분",3]');
select t.ok('이름은 그대로지만 updated_by는 마지막에 쓴 u2', (select updated_by = :'u2'::uuid from public.missions where place_id = t.pid('W') and mission = 'W_1'));
select t.eq('이름 키가 있으면(빈 값이라도) 저장하는 사람(u2)의 아이디로 바뀜', t.sm('W', 'W_1', '{"worker":""}', 3) #> '{record,worker}', '"박현장"');
-- 아이디를 고르는 순서: app_metadata.login_id → user_metadata.login_id → email의 @ 앞부분
select t.login(:'u1', '{"email":"u1@sistech.local","app_metadata":{"login_id":"  "},"user_metadata":{"login_id":" 사용자메타 "}}');
select t.eq('app_metadata.login_id가 비어 있으면 user_metadata.login_id(앞뒤 공백 제거)', t.sm('W', 'W_1', '{"worker":"x"}', 4) #> '{record,worker}', '"사용자메타"');
select t.login(:'u1', '{"email":"xn--4k0bz9vb1i@sistech.local","app_metadata":{"provider":"email"}}');
select t.eq('둘 다 없으면 email의 @ 앞부분(xn--… 그대로)', t.sm('W', 'W_1', '{"worker":"x"}', 5) #> '{record,worker}', '"xn--4k0bz9vb1i"');
select t.login(:'u1', '{}');
select t.raises('아이디를 전혀 알 수 없으면 이름 키가 있는 저장은 거부', $q$select t.sm('W', 'W_1', '{"worker":"x"}', 6)$q$,
  '저장한 사람의 아이디를 알 수 없습니다. 다시 로그인해 주세요.');
select t.eq('아이디를 몰라도 이름 키가 없는 저장은 됨(기존 이름 유지)',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}') from t.sm('W', 'W_1', '{"batteryNo":"1"}', 6) r), '["ok","xn--4k0bz9vb1i"]');
select t.login(:'u1', :'u1_claims');
-- 완료 조건은 그대로: 이름이 빈 기록을 이름 키 없이 완료로 저장하면 거부, 이름 키를 보내면 아이디가 들어가 완료
select t.eq('이름 없이 칸만 채운 새 기록(W_2)은 이름이 빈 칸',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}') from t.sm('W', 'W_2', '{"flightTime":"3분","batteryNo":"2","batteryLeft":"50"}', null) r), '["ok",""]');
select t.raises('이름이 빈 기록을 이름 키 없이 완료로 저장하면 거부', $q$select t.sm('W', 'W_2', '{"done":true}', 1)$q$,
  '완료로 저장하려면 이름, 비행시간, 사용한 배터리 번호, 마지막 배터리 남은 용량을 모두 적어야 합니다.');
select t.eq('이름 키와 함께 완료로 저장하면 저장자 아이디로 완료',
  (select jsonb_build_array(r -> 'status', r #> '{record,done}', r #> '{record,worker}') from t.sm('W', 'W_2', '{"done":true,"worker":""}', 1) r), '["ok",true,"김현장"]');
select t.eq('완료된 기록에 이름을 공백으로 보내도 아이디가 들어가 완료 유지',
  (select jsonb_build_array(r -> 'status', r #> '{record,done}', r #> '{record,worker}') from t.sm('W', 'W_2', '{"worker":"  "}', 2) r), '["ok",true,"김현장"]');

-- ---------- 감사 로그·updated_by ----------
-- 다른 사용자(u2)가 쓰면 그 사용자가 남는다
select t.login(:'u2', :'u2_claims');
select t.eq('u2가 B 메모 저장', public.update_memo(t.pid('B'), 'u2 메모') -> 'status', '"ok"');
select t.eq('u2가 A 기록 저장(이름은 u2의 아이디)',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}') from t.sm('A', 'M_02', '{"worker":"u2"}', null) r), '["ok","박현장"]');
select t.login(:'u1', :'u1_claims');
select t.ok('authenticated: audit_log select 거부', t.err('select * from public.audit_log') like '42501:%');
select t.ok('authenticated: audit_log insert 거부', t.err($q$insert into public.audit_log (tbl, op) values ('places', 'INSERT')$q$) like '42501:%');
select t.ok('authenticated: audit_log update·delete 거부',
  t.err($q$update public.audit_log set tbl = 'x'$q$) like '42501:%' and t.err('delete from public.audit_log') like '42501:%');
reset role;
select t.ok('updated_by: 장소를 만든 사용자(u1)', (select updated_by = :'u1'::uuid from public.places where name = 'A2'));
select t.ok('updated_by: 마지막으로 고친 사용자(u2)',
  (select updated_by = :'u2'::uuid from public.places where name = 'B')
  and (select updated_by = :'u2'::uuid from public.missions where place_id = t.pid('A') and mission = 'M_02'));
select t.ok('감사 로그: 가져오기 INSERT(actor u1, 새 행 전체)',
  exists (select from public.audit_log where tbl = 'places' and op = 'INSERT' and row_id = t.pid('A2')
          and actor = :'u1'::uuid and old_row is null and new_row ->> 'name' = 'A2' and (new_row ->> 'lat')::float8 = 36.1234568));
select t.ok('감사 로그: 메모 UPDATE는 바뀌기 전·뒤 행(actor u2)',
  exists (select from public.audit_log where tbl = 'places' and op = 'UPDATE' and row_id = t.pid('B') and actor = :'u2'::uuid
          and old_row ->> 'memo' = '' and new_row ->> 'memo' = 'u2 메모' and new_row ->> 'updated_by' = :'u2'));
select t.ok('감사 로그: 충돌로 저장하지 않은 메모는 남지 않음',
  not exists (select from public.audit_log where tbl = 'places' and new_row ->> 'memo' = '덮어쓰기'));
select t.ok('감사 로그: delete_place는 places DELETE(actor u1, 지우기 전 행 전체)',
  exists (select from public.audit_log where tbl = 'places' and op = 'DELETE' and row_id = (select id from gone)
          and old_row ->> 'name' = 'A' and new_row is null and actor = :'u1'::uuid));
select t.ok('감사 로그: delete_place로 함께 지워진 미션 기록도 missions DELETE(actor u1, 기록마다 하나)',
  (select count(*) from public.audit_log where tbl = 'missions' and op = 'DELETE' and old_row ->> 'place_id' = (select id from gone)::text
          and actor = :'u1'::uuid) = (select n from gone));
select t.ok('감사 로그: delete_place는 deleted_at을 채우는 UPDATE를 남기지 않음',
  not exists (select from public.audit_log where tbl = 'places' and op = 'UPDATE' and row_id = (select id from gone) and new_row ->> 'deleted_at' is not null));
select t.ok('감사 로그: 옛 삭제 표시 행의 되살림은 deleted_at이 비는 UPDATE',
  exists (select from public.audit_log where tbl = 'places' and op = 'UPDATE' and row_id = (select id from sd_old)
          and old_row ->> 'deleted_at' is not null and new_row ->> 'deleted_at' is null));
select t.ok('감사 로그: clear_mission은 missions DELETE(actor u1, 지우기 전 기록 전체)',
  exists (select from public.audit_log where tbl = 'missions' and op = 'DELETE' and old_row ->> 'mission' = 'CL_1'
          and old_row ->> 'flight_time' = '1분' and old_row ->> 'version' = '1' and new_row is null and actor = :'u1'::uuid)
  and exists (select from public.audit_log where tbl = 'missions' and op = 'DELETE' and old_row ->> 'mission' = 'CL_2' and old_row ->> 'done' = 'true'));
select t.ok('감사 로그: CL_3의 DELETE는 실제로 지운 두 번뿐(충돌로 지우지 않은 시도는 남지 않음)',
  (select count(*) from public.audit_log where tbl = 'missions' and op = 'DELETE' and old_row ->> 'mission' = 'CL_3') = 2);
select t.ok('감사 로그: 미션 기록 UPDATE마다 version이 1씩',
  (select bool_and((new_row ->> 'version')::int = (old_row ->> 'version')::int + 1) from public.audit_log where tbl = 'missions' and op = 'UPDATE')
  and (select count(*) from public.audit_log where tbl = 'missions' and op = 'UPDATE') > 10);
select t.ok('감사 로그: 미션 기록 INSERT는 version 1',
  (select bool_and((new_row ->> 'version')::int = 1) from public.audit_log where tbl = 'missions' and op = 'INSERT'));
select t.ok('감사 로그: 대시보드 완전 삭제는 DELETE(actor null), 함께 지워진 기록도 DELETE',
  exists (select from public.audit_log where tbl = 'places' and op = 'DELETE' and row_id = (select id from direct_gone)
          and old_row ->> 'name' = '직접' and new_row is null and actor is null)
  and exists (select from public.audit_log where tbl = 'missions' and op = 'DELETE' and old_row ->> 'place_id' = (select id from direct_gone)::text));
select t.ok('감사 로그: 실패한(되돌린) 가져오기는 남지 않음', not exists (select from public.audit_log where new_row ->> 'name' in ('F', 'G1', 'G2')));
set role service_role;
select t.ok('service_role: audit_log select 거부', t.err('select * from public.audit_log') like '42501:%');
reset role;
set role authenticated;

-- ---------- 읽기만 가능한 authenticated의 직접 조회(Realtime도 이 권한으로 본다) ----------
select t.ok('authenticated: places·missions 직접 select 가능',
  (select count(*) from public.places) > 0 and (select count(*) from public.missions) > 0);
reset role;

-- ---------- anon은 막힌다 ----------
set role anon;
select t.ok('anon: places select 거부', t.err('select * from public.places') like '42501:%');
select t.ok('anon: missions select 거부', t.err('select * from public.missions') like '42501:%');
select t.ok('anon: places insert 거부', t.err($q$insert into public.places (name, lat, lng) values ('x', 1, 1)$q$) like '42501:%');
select t.ok('anon: audit_log select 거부', t.err('select * from public.audit_log') like '42501:%');
select t.ok('anon: list_places 거부', t.err('select public.list_places()') like '42501:%');
select t.ok('anon: get_places 거부', t.err($q$select public.get_places('{1}')$q$) like '42501:%');
select t.ok('anon: import_places 거부', t.err($q$select public.import_places('[]')$q$) like '42501:%');
select t.ok('anon: save_mission 거부', t.err($q$select public.save_mission(1, 'x', '{}', null)$q$) like '42501:%');
select t.ok('anon: update_memo 거부(2인자·3인자)',
  t.err($q$select public.update_memo(1, 'x')$q$) like '42501:%' and t.err($q$select public.update_memo(1, 'x', 'y')$q$) like '42501:%');
select t.ok('anon: delete_place 거부', t.err('select public.delete_place(1)') like '42501:%');
select t.ok('anon: clear_mission 거부', t.err($q$select public.clear_mission(1, 'x', null)$q$) like '42501:%');
select t.ok('anon: mission_names 거부', t.err($q$select public.mission_names('a1~2')$q$) like '42501:%');
reset role;

-- 정책이 없는 다른 롤은 권한이 있어도 RLS에 막혀 행이 안 보인다
create role rls_probe nologin;
grant usage on schema public to rls_probe;
grant select on public.places, public.audit_log to rls_probe;
set role rls_probe;
select t.ok('정책 없는 롤은 RLS로 0행', (select count(*) from public.places) = 0);
select t.ok('정책 없는 롤은 audit_log도 RLS로 0행', (select count(*) from public.audit_log) = 0);
reset role;
select t.ok('postgres(대시보드)는 audit_log를 읽음', (select count(*) from public.audit_log) > 0);

-- ---------- 여러 세션이 동시에 ----------
create extension dblink;
set role authenticated;
select t.eq('동시성용 장소', public.import_places('[{"name":"동시","mission":"C_1 ~ 2","lat":34,"lng":128}]') -> 'imported', '1');
select t.eq('C_1 기록 만들기(version 1)', t.sm('동시', 'C_1', '{"worker":"처음"}', null) #> '{record,version}', '1');
reset role;

select dblink_connect('a', :'conn');
select dblink_connect('b', :'conn');
select dblink_exec('a', 'set role authenticated');
select dblink_exec('b', 'set role authenticated');
select dblink_exec('a', format('set request.jwt.claim.sub = %L', :'u1'));
select dblink_exec('b', format('set request.jwt.claim.sub = %L', :'u2'));
select dblink_exec('a', format('set request.jwt.claims = %L', (:'u1_claims'::jsonb || jsonb_build_object('sub', :'u1'::text))::text));
select dblink_exec('b', format('set request.jwt.claims = %L', (:'u2_claims'::jsonb || jsonb_build_object('sub', :'u2'::text))::text));

-- 1) 기록이 있을 때 두 세션이 같은 version 1을 기준으로 저장
select dblink_exec('a', 'begin');
select t.eq('세션 A 저장(커밋 전) ok, version 2',
  (select r::jsonb #> '{record,version}' from dblink('a', $q$select t.sm('동시', 'C_1', '{"worker":"A"}', 1)::text$q$) as x(r text)), '2');
select dblink_send_query('b', $q$select t.sm('동시', 'C_1', '{"worker":"B"}', 1)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B는 A가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r1 as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('세션 B는 충돌, 최신 기록(A, version 2)을 받음',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}', r #> '{record,version}') from r1), '["conflict","김현장",2]');
select * from dblink_get_result('b') as x(r text);

-- 2) 기록이 없을 때 두 세션이 모두 base null로 처음 저장
select dblink_exec('a', 'begin');
select t.eq('세션 A 첫 저장(커밋 전) ok',
  (select r::jsonb -> 'status' from dblink('a', $q$select t.sm('동시', 'C_2', '{"worker":"A"}', null)::text$q$) as x(r text)), '"ok"');
select dblink_send_query('b', $q$select t.sm('동시', 'C_2', '{"worker":"B"}', null)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B는 기다림(처음 저장)', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r2 as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('세션 B는 충돌, A가 만든 기록(version 1)을 받음',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}', r #> '{record,version}') from r2), '["conflict","김현장",1]');
select * from dblink_get_result('b') as x(r text);

-- 3) 장소 잠금을 거치지 않는 대시보드 직접 쓰기(postgres)가 version을 안 올려도 트리거가 올리므로 저장은 충돌로 막힌다
select dblink_exec('a', 'reset role');
select dblink_exec('a', 'begin');
select dblink_exec('a', $q$update public.missions set worker = '직접' where mission = 'C_2'$q$);
select dblink_send_query('b', $q$select t.sm('동시', 'C_2', '{"worker":"B2"}', 1)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B는 직접 쓰기가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r3 as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('version을 안 올린 직접 쓰기 뒤의 저장은 충돌',
  (select jsonb_build_array(r -> 'status', r #> '{record,worker}', r #> '{record,version}') from r3), '["conflict","직접",2]');
select * from dblink_get_result('b') as x(r text);
select dblink_exec('a', 'set role authenticated');

-- 4) 저장이 장소 잠금을 기다리는 사이 다른 기기가 장소를 지우고(실제 삭제) 커밋하면 "장소를 찾을 수 없습니다"
select dblink_exec('a', 'begin');
select t.ok('세션 A가 장소 삭제(커밋 전)', (select r from dblink('a', $q$select public.delete_place(t.pid('동시'))$q$) as x(r boolean)));
select dblink_send_query('b', $q$select t.err($x$select t.sm('동시', 'C_1', '{"worker":"늦은 저장"}', 2)$x$)$q$);
select pg_sleep(0.5);
select t.ok('세션 B 저장은 삭제가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r4 as select r from dblink_get_result('b') as x(r text);
select t.eq('삭제 커밋 뒤 기다리던 저장은 장소 없음 오류', (select to_jsonb(r) from r4), '"P0001: 장소를 찾을 수 없습니다."');
select * from dblink_get_result('b') as x(r text);
select t.ok('기다리던 저장은 아무것도 쓰지 않음(장소와 기록이 모두 없고 "늦은 저장" 기록도 없음)',
  t.pid('동시') is null and not exists (select from public.missions where mission in ('C_1', 'C_2'))
  and not exists (select from public.audit_log where tbl = 'missions' and new_row ->> 'worker' = '늦은 저장'));

-- 4-2) clear_mission도 save_mission과 같은 장소 잠금을 거친다. 저장이 끝나기를 기다렸다가 바뀐 version을 보고 충돌로 판정하고,
--      지우기가 먼저면 기다리던 저장은 기록이 없는 것으로 보고 충돌(record null)이 된다.
set role authenticated;
select t.login(:'u1', :'u1_claims');
select t.eq('지우기 동시성용 장소', public.import_places('[{"name":"지움동시","mission":"D_1 ~ 2","lat":34.6,"lng":128.6}]') -> 'imported', '1');
select t.eq('D_1 기록(version 1)', t.sm('지움동시', 'D_1', '{"worker":"처음"}', null) #> '{record,version}', '1');
select t.eq('D_2 기록(version 1)', t.sm('지움동시', 'D_2', '{"worker":"처음"}', null) #> '{record,version}', '1');
reset role;
select dblink_exec('a', 'begin');
select t.eq('세션 A 저장(커밋 전) version 2',
  (select r::jsonb #> '{record,version}' from dblink('a', $q$select t.sm('지움동시', 'D_1', '{"worker":"A"}', 1)::text$q$) as x(r text)), '2');
select dblink_send_query('b', $q$select public.clear_mission(t.pid('지움동시'), 'D_1', 1)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B 지우기는 저장이 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r4b as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('기다리던 지우기는 충돌(version 2), 기록은 그대로',
  (select jsonb_build_array(r -> 'status', r #> '{record,version}', r #> '{record,worker}') from r4b), '["conflict",2,"김현장"]');
select * from dblink_get_result('b') as x(r text);
select t.ok('충돌이면 D_1이 남아 있음', exists (select from public.missions where place_id = t.pid('지움동시') and mission = 'D_1' and version = 2));
select dblink_exec('a', 'begin');
select t.eq('세션 A 지우기(커밋 전) cleared',
  (select r::jsonb from dblink('a', $q$select public.clear_mission(t.pid('지움동시'), 'D_2', 1)::text$q$) as x(r text)), '{"status":"ok","cleared":true}');
select dblink_send_query('b', $q$select t.sm('지움동시', 'D_2', '{"worker":"B"}', 1)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B 저장은 지우기가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r4c as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('기다리던 저장은 충돌(기록 없음)', (select r from r4c), '{"status":"conflict","record":null}');
select * from dblink_get_result('b') as x(r text);
select t.ok('D_2는 지워진 채로 남음', not exists (select from public.missions where place_id = t.pid('지움동시') and mission = 'D_2'));
select dblink_exec('a', 'begin');
select t.ok('세션 A 장소 삭제(커밋 전)', (select r from dblink('a', $q$select public.delete_place(t.pid('지움동시'))$q$) as x(r boolean)));
select dblink_send_query('b', $q$select t.err($x$select public.clear_mission(t.pid('지움동시'), 'D_1', null)$x$)$q$);
select pg_sleep(0.5);
select t.ok('세션 B 지우기는 장소 삭제가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r4d as select r from dblink_get_result('b') as x(r text);
select t.eq('장소 삭제 뒤 기다리던 지우기는 장소 없음 오류', (select to_jsonb(r) from r4d), '"P0001: 장소를 찾을 수 없습니다."');
select * from dblink_get_result('b') as x(r text);
select t.ok('장소와 기록이 모두 없음', t.pid('지움동시') is null and not exists (select from public.missions where mission in ('D_1', 'D_2')));

-- 5) 두 기기가 같은 메모를 같은 기준으로 동시에 저장하면 뒤에 온 쪽은 충돌(계약 C1)
set role authenticated;
select t.login(:'u1', :'u1_claims');
select t.eq('메모 동시성용 장소', public.import_places('[{"name":"메모동시","memo":"처음","lat":34.5,"lng":128.5}]') -> 'imported', '1');
reset role;
select dblink_exec('a', 'begin');
select t.eq('세션 A 메모 저장(커밋 전) ok',
  (select r::jsonb -> 'status' from dblink('a', $q$select public.update_memo(t.pid('메모동시'), 'A의 메모', '처음')::text$q$) as x(r text)), '"ok"');
select dblink_send_query('b', $q$select public.update_memo(t.pid('메모동시'), 'B의 메모', '처음')::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B 메모 저장은 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r5 as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('세션 B는 충돌, A의 메모를 받음', (select jsonb_build_array(r -> 'status', r #> '{place,memo}') from r5), '["conflict","A의 메모"]');
select * from dblink_get_result('b') as x(r text);
select t.eq('메모는 A의 것', (select to_jsonb(memo) from public.places where name = '메모동시'), '"A의 메모"');

-- 6) 두 가져오기가 같은 장소들을 반대 순서로 담아 동시에 실행해도 (이름, 위도, 경도) 순으로 잠가 교착되지 않는다.
--    파일 순서대로 잠갔다면 B가 교착2를 쥔 채 교착1을 기다리고, A가 교착2를 기다려 서로 막힌다(교착).
set role authenticated;
select t.eq('교착 시험 장소 둘', public.import_places('[{"name":"교착1","lat":34.7,"lng":128.7},{"name":"교착2","lat":34.7,"lng":128.7}]') -> 'imported', '2');
reset role;
select dblink_exec('a', 'begin');
select t.eq('세션 A가 교착1을 잠금(가져오기, 커밋 전)',
  (select r::jsonb -> 'duplicates' from dblink('a', $q$select public.import_places('[{"name":"교착1","lat":34.7,"lng":128.7}]')::text$q$, false) as x(r text)), '1');
select dblink_send_query('b', $q$select public.import_places('[{"name":"교착2","district":"B","lat":34.7,"lng":128.7},{"name":"교착1","district":"B","lat":34.7,"lng":128.7}]')::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B는 교착1에서 기다림', dblink_is_busy('b') = 1);
select t.eq('세션 A는 교착2도 바로 잠금(B가 쥐고 있지 않음)',
  (select r::jsonb -> 'duplicates' from dblink('a', $q$select public.import_places('[{"name":"교착2","lat":34.7,"lng":128.7}]')::text$q$, false) as x(r text)), '1');
select dblink_exec('a', 'commit');
create temp table r6 as select r::jsonb as r from dblink_get_result('b', false) as x(r text);
select t.eq('세션 B 가져오기도 끝남(둘 다 시군 갱신)', (select r from r6), '{"imported":0,"duplicates":2,"updated":2,"missionChanged":0}');
select * from dblink_get_result('b') as x(r text);

-- 7) 두 기기가 같은 장소의 다른 미션을 동시에 저장하면(장소 잠금으로 줄 섬) 각 기록에는 각자의 아이디가 들어간다.
--    화면이 보낸 이름(서로 상대 아이디를 적어 보냄)은 쓰지 않는다.
set role authenticated;
select t.eq('이름 동시성용 장소', public.import_places('[{"name":"이름동시","mission":"W_1 ~ 2","lat":34.9,"lng":128.9}]') -> 'imported', '1');
reset role;
select dblink_exec('a', 'begin');
select t.eq('세션 A(김현장)가 W_1 저장(커밋 전, 이름은 "박현장"이라고 보냄)',
  (select r::jsonb #> '{record,worker}' from dblink('a', $q$select t.sm('이름동시', 'W_1', '{"worker":"박현장","flightTime":"A"}', null)::text$q$) as x(r text)), '"김현장"');
select dblink_send_query('b', $q$select t.sm('이름동시', 'W_2', '{"worker":"김현장","flightTime":"B"}', null)::text$q$);
select pg_sleep(0.5);
select t.ok('세션 B(박현장)는 같은 장소라 A가 끝날 때까지 기다림', dblink_is_busy('b') = 1);
select dblink_exec('a', 'commit');
create temp table r7 as select r::jsonb as r from dblink_get_result('b') as x(r text);
select t.eq('세션 B 저장 ok, 이름은 B의 아이디', (select jsonb_build_array(r -> 'status', r #> '{record,worker}') from r7), '["ok","박현장"]');
select * from dblink_get_result('b') as x(r text);
select t.eq('두 기록의 이름·updated_by는 각자의 것',
  (select jsonb_agg(jsonb_build_array(mission, worker, flight_time, updated_by::text) order by mission) from public.missions where place_id = t.pid('이름동시')),
  jsonb_build_array(jsonb_build_array('W_1', '김현장', 'A', :'u1'::text), jsonb_build_array('W_2', '박현장', 'B', :'u2'::text)));
select dblink_disconnect('a');
select dblink_disconnect('b');

-- ===================================================================
-- 로그인 기록(supabase/migrations/20261106120000_login_logs.sql, 20261109130100_login_logs_hardening.sql)
-- ===================================================================

-- ---------- 구조·권한 ----------
-- 앞 구간의 u1 클레임이 남아 있으면 JWT 대비 경로 검사가 흔들리므로 비우고 시작한다.
select t.logout();
select t.ok('login_logs RLS 켜짐', (select relrowsecurity from pg_class where oid = 'public.login_logs'::regclass));
select t.ok('auth.sessions에 로그인 기록 트리거가 있음',
  exists (select from pg_trigger where tgrelid = 'auth.sessions'::regclass and tgname = 'login_logs_on_session' and not tgisinternal));
select t.ok('authenticated는 login_logs에 어떤 권한도 없음(비공개)',
  not has_table_privilege('authenticated', 'public.login_logs', 'select')
  and not has_table_privilege('authenticated', 'public.login_logs', 'insert')
  and not has_table_privilege('authenticated', 'public.login_logs', 'update')
  and not has_table_privilege('authenticated', 'public.login_logs', 'delete'));
select t.ok('anon은 login_logs 권한이 없음',
  not has_table_privilege('anon', 'public.login_logs', 'select,insert,update,delete'));
select t.ok('login_logs 시퀀스는 anon·authenticated 모두 권한 없음',
  not has_sequence_privilege('anon', 'public.login_logs_id_seq', 'usage,select,update')
  and not has_sequence_privilege('authenticated', 'public.login_logs_id_seq', 'usage,select,update'));
select t.ok('authenticated는 로그인 기록 RPC 실행 가능',
  has_function_privilege('authenticated', 'public.log_login(text)', 'execute')
  and has_function_privilege('authenticated', 'public.log_logout()', 'execute'));
select t.ok('list_login_logs 함수는 존재하지 않음',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and proname = 'list_login_logs'));
select t.ok('login_logs에 select 정책이 없음',
  not exists (select from pg_policies where schemaname = 'public' and tablename = 'login_logs'));
select t.ok('트리거 함수는 supabase_auth_admin만 실행 권한',
  has_function_privilege('supabase_auth_admin', 'public.login_logs_on_session()', 'execute')
  and not has_function_privilege('authenticated', 'public.login_logs_on_session()', 'execute')
  and not has_function_privilege('anon', 'public.login_logs_on_session()', 'execute'));
select t.ok('login_logs: 세션당 login 하나 유일 인덱스',
  exists (select from pg_indexes where schemaname = 'public' and tablename = 'login_logs' and indexname = 'login_logs_login_session' and indexdef like 'CREATE UNIQUE INDEX%'));
select t.eq('login_logs.ip는 null 허용·기본값 없음, session_id는 uuid',
  (select jsonb_agg(jsonb_build_array(column_name, data_type, is_nullable, column_default) order by column_name) from information_schema.columns
   where table_schema = 'public' and table_name = 'login_logs' and column_name in ('ip', 'session_id')),
  '[["ip", "text", "YES", null], ["session_id", "uuid", "YES", null]]');
select t.ok('purge_login_logs는 postgres 전용(anon·authenticated·service_role 실행 불가)',
  not has_function_privilege('authenticated', 'public.purge_login_logs(interval)', 'execute')
  and not has_function_privilege('anon', 'public.purge_login_logs(interval)', 'execute')
  and not has_function_privilege('service_role', 'public.purge_login_logs(interval)', 'execute'));

-- 1111: user_metadata만, 6666: app_metadata와 user_metadata가 다름(사용자가 user_metadata를 바꾼 경우)
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  ('11111111-1111-1111-1111-111111111111', 'xn--hong@sistech.local', '{"login_id":"홍길동"}', '{}'),
  ('22222222-2222-2222-2222-222222222222', 'b@sistech.local', '{}', '{}'),
  ('33333333-3333-3333-3333-333333333333', 'c@sistech.local', '{"login_id":"영희"}', '{}'),
  ('44444444-4444-4444-4444-444444444444', 'boom@sistech.local', '{"login_id":"폭탄"}', '{}'),
  ('66666666-6666-6666-6666-666666666666', 'app@sistech.local', '{"login_id":"바꾼이름"}', '{"provider":"email","login_id":"진짜이름"}');

-- ---------- 트리거: 세션 생성 = 로그인 ----------
set role supabase_auth_admin;
insert into auth.sessions (id, user_id, user_agent, ip)
values ('5e550000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Mozilla/5.0 테스트', '203.0.113.7');
insert into auth.sessions (id, user_id, user_agent, ip)
values ('5e550000-0000-0000-0000-000000000006', '66666666-6666-6666-6666-666666666666', 'UA6', '203.0.113.6');
reset role;
select t.eq('세션 생성 → login 행 1개(이메일·아이디·UA·세션 id, IP는 꾸밀 수 있는 값이라 비움)',
  (select jsonb_agg(jsonb_build_array(event, email, login_id, user_agent, ip, session_id)) from public.login_logs
   where user_id = '11111111-1111-1111-1111-111111111111'),
  '[["login", "xn--hong@sistech.local", "홍길동", "Mozilla/5.0 테스트", null, "5e550000-0000-0000-0000-000000000001"]]');
select t.eq('트리거도 아이디는 app_metadata.login_id 먼저',
  (select jsonb_agg(login_id) from public.login_logs where user_id = '66666666-6666-6666-6666-666666666666'), '["진짜이름"]');

-- 트리거 안에서 오류가 나도 세션(로그인)은 막지 않는다
alter table public.login_logs add constraint t_block check (email <> 'boom@sistech.local');
set role supabase_auth_admin;
select t.ok('트리거 안 오류는 삼켜서 세션 insert 성공',
  t.err($q$insert into auth.sessions (user_id, user_agent) values ('44444444-4444-4444-4444-444444444444', 'x')$q$) is null);
select t.ok('user_id가 null인 세션도 오류 없이 들어감',
  t.err($q$insert into auth.sessions (user_id) values (null)$q$) is null);
reset role;
alter table public.login_logs drop constraint t_block;
select t.ok('오류 난 세션은 세션만 남고 기록은 없음',
  (select count(*) from auth.sessions where user_id = '44444444-4444-4444-4444-444444444444') = 1
  and not exists (select from public.login_logs where user_id = '44444444-4444-4444-4444-444444444444'));
select t.ok('user_id 없는 세션은 기록하지 않음', not exists (select from public.login_logs where user_id is null));

-- GoTrue 버전에 따라 user_agent·ip 칸이 없어도 동작한다
alter table auth.sessions drop column user_agent, drop column ip;
set role supabase_auth_admin;
insert into auth.sessions (user_id) values ('33333333-3333-3333-3333-333333333333');
reset role;
select t.eq('user_agent·ip 칸이 없는 세션 테이블 → UA 빈 칸, IP null로 기록',
  (select jsonb_agg(jsonb_build_array(event, email, login_id, user_agent, ip)) from public.login_logs
   where user_id = '33333333-3333-3333-3333-333333333333'),
  '[["login", "c@sistech.local", "영희", "", null]]');
alter table auth.sessions add column user_agent text, add column ip text;

-- ---------- log_login: 트리거가 남긴 직후면 건너뜀 ----------
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select t.eq('트리거 직후 log_login(세션 모름) → 15초 규칙으로 logged:false', public.log_login('UA'), '{"logged": false}');
reset role;
select t.ok('중복이면 행이 늘지 않음',
  (select count(*) from public.login_logs where user_id = '11111111-1111-1111-1111-111111111111') = 1);

-- ---------- log_login: 세션당 한 번(JWT session_id) ----------
-- 같은 세션이면 시간이 지나도 중복이고, 트리거가 비워 둔 IP를 cf-connecting-ip로 채운다(x-forwarded-for는 믿지 않음).
update public.login_logs set occurred_at = occurred_at - interval '1 hour' where user_id = '11111111-1111-1111-1111-111111111111';
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","session_id":"5e550000-0000-0000-0000-000000000001"}', false);
select set_config('request.headers', '{"user-agent":"헤더UA1","cf-connecting-ip":"198.51.100.9","x-forwarded-for":"10.9.9.9","x-real-ip":"10.8.8.8"}', false);
set role authenticated;
select t.eq('같은 세션 log_login → logged:false(1시간 뒤에도)', public.log_login('무시될 UA'), '{"logged": false}');
reset role;
select t.eq('같은 세션 기록에 cf-connecting-ip를 채움(UA는 트리거 값 유지), 행은 하나',
  (select jsonb_agg(jsonb_build_array(user_agent, ip)) from public.login_logs where user_id = '11111111-1111-1111-1111-111111111111'),
  '[["Mozilla/5.0 테스트", "198.51.100.9"]]');
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","session_id":"5e550000-0000-0000-0000-000000000002"}', false);
set role authenticated;
select t.eq('새 세션 log_login → logged:true', public.log_login('무시될 UA'), '{"logged": true}');
select t.eq('그 세션으로 곧바로 다시 → logged:false', public.log_login(''), '{"logged": false}');
reset role;
select t.eq('새 세션 기록: UA·IP는 헤더(인자·x-forwarded-for·x-real-ip 무시), session_id 저장',
  (select jsonb_agg(jsonb_build_array(user_agent, ip, session_id)) from public.login_logs where session_id = '5e550000-0000-0000-0000-000000000002'),
  '[["헤더UA1", "198.51.100.9", "5e550000-0000-0000-0000-000000000002"]]');
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","session_id":"5e550000-0000-0000-0000-000000000003"}', false);
set role authenticated;
select t.eq('15초 안이라도 다른 세션(다른 기기)이면 logged:true', public.log_login(''), '{"logged": true}');
reset role;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","session_id":"세션아님"}', false);
set role authenticated;
select t.eq('session_id가 uuid가 아니면 세션 모름(15초 규칙으로 중복)', public.log_login(''), '{"logged": false}');
reset role;
select t.eq('사용자 1111의 login 행은 세션마다 하나씩 3개',
  (select to_jsonb(count(*)) from public.login_logs where user_id = '11111111-1111-1111-1111-111111111111' and event = 'login'), '3');
select set_config('request.jwt.claims', '', false);
select set_config('request.headers', '', false);

select set_config('request.jwt.claim.sub', '', false);
set role authenticated;
select t.raises('jwt sub 없이 log_login → 로그인 필요', 'select public.log_login()', '로그인이 필요합니다.');
select t.raises('jwt sub 없이 log_logout → 로그인 필요', 'select public.log_logout()', '로그인이 필요합니다.');
reset role;

-- ---------- log_login: 트리거가 없는 프로젝트(대비 경로) ----------
drop trigger login_logs_on_session on auth.sessions;
set role supabase_auth_admin;
insert into auth.sessions (user_id) values ('22222222-2222-2222-2222-222222222222');
reset role;
select t.ok('트리거가 없으면 세션만 생기고 기록은 없음',
  not exists (select from public.login_logs where user_id = '22222222-2222-2222-2222-222222222222'));
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select set_config('request.headers', '{"user-agent":"헤더UA","x-forwarded-for":"198.51.100.1, 10.0.0.1","x-real-ip":"198.51.100.2"}', false);
set role authenticated;
select t.eq('트리거 없음 → log_login이 기록(logged:true)', public.log_login('UA2'), '{"logged": true}');
select t.eq('곧바로 다시 log_login → logged:false', public.log_login(''), '{"logged": false}');
reset role;
select t.eq('대비 경로 기록: UA는 요청 헤더(인자 무시), x-forwarded-for·x-real-ip는 믿지 않아 IP null',
  (select jsonb_agg(jsonb_build_array(event, email, login_id, user_agent, ip)) from public.login_logs
   where user_id = '22222222-2222-2222-2222-222222222222'),
  '[["login", "b@sistech.local", "", "헤더UA", null]]');
update public.login_logs set occurred_at = occurred_at - interval '20 seconds' where user_id = '22222222-2222-2222-2222-222222222222';
set role authenticated;
select t.eq('15초가 지나면 다시 기록', public.log_login(''), '{"logged": true}');
reset role;
select t.eq('기기 정보는 늘 요청 헤더 User-Agent',
  (select to_jsonb(user_agent) from public.login_logs where user_id = '22222222-2222-2222-2222-222222222222' order by id desc limit 1),
  '"헤더UA"');

-- ---------- log_logout ----------
set role authenticated;
select t.eq('log_logout → logged:true', public.log_logout(), '{"logged": true}');
select t.eq('2초 안에 다시 log_logout → logged:false', public.log_logout(), '{"logged": false}');
reset role;
select t.eq('logout 행 1개(헤더 UA, cf-connecting-ip가 없어 IP null)',
  (select jsonb_agg(jsonb_build_array(event, email, login_id, user_agent, ip)) from public.login_logs
   where user_id = '22222222-2222-2222-2222-222222222222' and event = 'logout'),
  '[["logout", "b@sistech.local", "", "헤더UA", null]]');
update public.login_logs set occurred_at = occurred_at - interval '3 seconds' where user_id = '22222222-2222-2222-2222-222222222222' and event = 'logout';
select set_config('request.headers', '{"user-agent":"헤더UA","cf-connecting-ip":" 203.0.113.50 "}', false);
select set_config('request.jwt.claims', '{"session_id":"5e550000-0000-0000-0000-000000000022"}', false);
set role authenticated;
select t.eq('2초가 지나면 다시 logout 기록', public.log_logout(), '{"logged": true}');
reset role;
select t.eq('logout도 cf-connecting-ip(앞뒤 공백 제거)와 session_id를 남김',
  (select jsonb_build_array(ip, session_id) from public.login_logs where user_id = '22222222-2222-2222-2222-222222222222' and event = 'logout' order by id desc limit 1),
  '["203.0.113.50", "5e550000-0000-0000-0000-000000000022"]');
select set_config('request.headers', '', false);
select set_config('request.jwt.claims', '', false);

-- ---------- 길이 제한·JWT 대비·표시 아이디 ----------
-- 사용자 3은 앞의 트리거 검사에서 기록이 있으므로 15초 중복에 걸리지 않게 미룬다
update public.login_logs set occurred_at = occurred_at - interval '20 seconds' where user_id = '33333333-3333-3333-3333-333333333333';
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select set_config('request.headers', jsonb_build_object('user-agent', repeat('가', 600), 'cf-connecting-ip', repeat('9', 150))::text, false);
set role authenticated;
select t.eq('500자 넘는 헤더 UA로 log_login', public.log_login(repeat('나', 600)), '{"logged": true}');
reset role;
select t.eq('UA는 헤더 값을 500자로, IP는 100자로 자름',
  (select jsonb_build_array(char_length(user_agent), left(user_agent, 1), char_length(ip)) from public.login_logs
   where user_id = '33333333-3333-3333-3333-333333333333' order by id desc limit 1),
  '[500, "가", 100]');
select set_config('request.headers', '', false);

-- auth.users의 app_metadata.login_id가 user_metadata.login_id보다 먼저다(사용자가 user_metadata를 바꿔도 그대로)
update public.login_logs set occurred_at = occurred_at - interval '20 seconds' where user_id = '66666666-6666-6666-6666-666666666666';
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select t.eq('app_metadata에 아이디가 있는 사용자 log_login', public.log_login(''), '{"logged": true}');
select t.eq('같은 사용자 log_logout', public.log_logout(), '{"logged": true}');
reset role;
select t.eq('log_login·log_logout 기록의 아이디 = app_metadata 값',
  (select jsonb_agg(login_id order by id) from public.login_logs where user_id = '66666666-6666-6666-6666-666666666666'),
  '["진짜이름", "진짜이름", "진짜이름"]');

-- auth.users에 없는 사용자는 JWT 클레임의 email·app_metadata.login_id·user_metadata.login_id 순으로 채운다
select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);
select set_config('request.jwt.claims', '{"email":"jwt@sistech.local","user_metadata":{"login_id":"철수"}}', false);
set role authenticated;
select t.eq('auth.users에 없는 사용자도 log_login', public.log_login('UA5'), '{"logged": true}');
reset role;
select t.eq('JWT 클레임으로 email·login_id 채움(user_metadata)',
  (select jsonb_build_array(email, login_id) from public.login_logs where user_id = '55555555-5555-5555-5555-555555555555'),
  '["jwt@sistech.local", "철수"]');
select set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);
select set_config('request.jwt.claims', '{"email":"jwt7@sistech.local","app_metadata":{"login_id":"앱아이디"},"user_metadata":{"login_id":"바꾼아이디"}}', false);
set role authenticated;
select t.eq('JWT의 app_metadata.login_id가 있는 사용자 log_login', public.log_login(''), '{"logged": true}');
reset role;
select t.eq('JWT 클레임도 app_metadata.login_id 먼저',
  (select jsonb_build_array(email, login_id) from public.login_logs where user_id = '77777777-7777-7777-7777-777777777777'),
  '["jwt7@sistech.local", "앱아이디"]');
select set_config('request.jwt.claims', '', false);
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

-- ---------- 기록은 postgres(대시보드)로만 읽힌다 ----------
reset role;
select t.ok('postgres는 login_logs를 조회할 수 있음', (select count(*) from public.login_logs) > 0);
select t.ok('postgres 조회: 트리거 기록 내용',
  exists (select from public.login_logs where user_id = '11111111-1111-1111-1111-111111111111' and event = 'login'
    and email = 'xn--hong@sistech.local' and login_id = '홍길동' and user_agent = 'Mozilla/5.0 테스트' and ip = '198.51.100.9'));
set role authenticated;
select t.ok('authenticated: login_logs select 거부', t.err('select * from public.login_logs') like '42501:%');
select t.ok('authenticated: list_login_logs 호출 불가(함수 없음)', t.err('select public.list_login_logs()') like '42883:%');
reset role;

-- ---------- authenticated는 직접 쓸 수 없다 ----------
set role authenticated;
select t.ok('authenticated: login_logs 직접 insert 거부',
  t.err($q$insert into public.login_logs (user_id, event) values ('11111111-1111-1111-1111-111111111111', 'login')$q$) like '42501:%');
select t.ok('authenticated: login_logs 직접 update 거부',
  t.err($q$update public.login_logs set email = 'x'$q$) like '42501:%');
select t.ok('authenticated: login_logs 직접 delete 거부',
  t.err('delete from public.login_logs') like '42501:%');
select t.ok('authenticated: 트리거 함수 직접 실행 거부',
  t.err('select public.login_logs_on_session()') like '42501:%');
select t.ok('authenticated: purge_login_logs 실행 거부', t.err('select public.purge_login_logs()') like '42501:%');
reset role;

-- ---------- anon·service_role은 막힌다 ----------
set role anon;
select t.ok('anon: login_logs select 거부', t.err('select * from public.login_logs') like '42501:%');
select t.ok('anon: log_login 거부', t.err($q$select public.log_login('x')$q$) like '42501:%');
select t.ok('anon: log_logout 거부', t.err('select public.log_logout()') like '42501:%');
select t.ok('anon: purge_login_logs 거부', t.err('select public.purge_login_logs()') like '42501:%');
reset role;
set role service_role;
select t.ok('service_role: purge_login_logs 거부', t.err('select public.purge_login_logs()') like '42501:%');
reset role;

-- 정책 없는 롤은 권한이 있어도 RLS로 0행
grant select on public.login_logs to rls_probe;
set role rls_probe;
select t.ok('정책 없는 롤은 login_logs도 RLS로 0행', (select count(*) from public.login_logs) = 0);
reset role;

-- ---------- 보존 정책: purge_login_logs ----------
insert into public.login_logs (user_id, event, occurred_at) values
  ('99999999-9999-9999-9999-999999999999', 'login', now() - interval '400 days'),
  ('99999999-9999-9999-9999-999999999999', 'logout', now() - interval '200 days');
create temp table logs_before as select count(*) as n from public.login_logs;
select t.eq('purge_login_logs() 기본 1년: 400일 된 기록 1건 지움', to_jsonb(public.purge_login_logs()), '1');
select t.eq('purge_login_logs(180일): 200일 된 기록 1건 지움', to_jsonb(public.purge_login_logs('180 days')), '1');
select t.ok('최근 기록은 남음', (select count(*) from public.login_logs) = (select n - 2 from logs_before));
select t.raises('보존 기간이 음수면 오류', $q$select public.purge_login_logs('-1 day')$q$, '보존 기간은 0 이상이어야 합니다.');
select t.raises('보존 기간 null이면 오류', 'select public.purge_login_logs(null)', '보존 기간은 0 이상이어야 합니다.');

-- ===================================================================
-- 관리자 지정(supabase/migrations/20261106170000_admin_role.sql)
-- shim이 김용문·손두병 행을 넣어 두었고, 마이그레이션이 김용문에게만 role=admin을 병합했어야 한다.
-- (뒤의 표시 아이디 복사 마이그레이션이 login_id도 넣는다)
-- ===================================================================
select t.eq('김용문은 app_metadata.role = admin(기존 provider 보존, login_id 복사됨)',
  (select raw_app_meta_data from auth.users where email = 'xn--4k0bz9vb1i@sistech.local'),
  '{"provider":"email","role":"admin","login_id":"김용문"}');
select t.ok('손두병은 role 없음',
  (select raw_app_meta_data ->> 'role' is null from auth.users where email = 'xn--hu1b84nd3d@sistech.local'));
select t.ok('role=admin은 김용문 한 명뿐',
  (select count(*) from auth.users where raw_app_meta_data ->> 'role' = 'admin') = 1);
-- 멱등: 같은 마이그레이션을 다시 실행해도 모든 행이 그대로다.
create temp table t_users_before as select id, email, raw_user_meta_data, raw_app_meta_data from auth.users;
\ir ../migrations/20261106170000_admin_role.sql
select t.ok('관리자 마이그레이션 재실행 → auth.users 변화 없음(멱등)',
  not exists (
    (select id, email, raw_user_meta_data, raw_app_meta_data from auth.users
     except select * from t_users_before)
    union all
    (select * from t_users_before
     except select id, email, raw_user_meta_data, raw_app_meta_data from auth.users)));
-- auth.users 권한이 없는 롤(rls_probe: auth 스키마 USAGE조차 없음)로 실행해도 오류로 멈추지 않아야 한다(배포가 멈추지 않게).
-- ON_ERROR_STOP이 켜져 있으므로 DO 블록이 오류를 삼키지 못하면 여기서 테스트 파일 전체가 중단된다.
set role rls_probe;
\ir ../migrations/20261106170000_admin_role.sql
reset role;
select t.ok('auth.users 권한 없는 롤로 재실행 → 오류 없이 지나가고 데이터도 그대로',
  (select count(*) from auth.users where raw_app_meta_data ->> 'role' = 'admin') = 1);

-- ===================================================================
-- 표시 아이디 복사(supabase/migrations/20261109130200_login_id_app_metadata.sql, 계약 C4)
-- ===================================================================
select t.eq('마이그레이션이 shim 계정의 login_id를 app_metadata로 복사(다른 키 보존)',
  (select jsonb_agg(jsonb_build_array(email, raw_app_meta_data) order by email) from auth.users
   where id in ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002')),
  '[["xn--4k0bz9vb1i@sistech.local", {"provider":"email","role":"admin","login_id":"김용문"}],
    ["xn--hu1b84nd3d@sistech.local", {"provider":"email","login_id":"손두병"}]]');
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values
  ('c4c40000-0000-0000-0000-000000000001', 'c4-copy@sistech.local', '{"login_id":"복사"}', null),
  ('c4c40000-0000-0000-0000-000000000002', 'c4-keep@sistech.local', '{"login_id":"바꾼이름"}', '{"login_id":"원래이름","provider":"email"}'),
  ('c4c40000-0000-0000-0000-000000000003', 'c4-none@sistech.local', '{}', '{"provider":"email"}'),
  ('c4c40000-0000-0000-0000-000000000004', 'c4-num@sistech.local', '{"login_id":123}', '{}'),
  ('c4c40000-0000-0000-0000-000000000005', 'c4-empty@sistech.local', '{"login_id":""}', '{"login_id":""}');
\ir ../migrations/20261109130200_login_id_app_metadata.sql
select t.eq('표시 아이디 복사 규칙: app_metadata가 null이어도 복사, 이미 있으면 덮지 않음, 없거나 문자열 아니거나 빈 값이면 그대로',
  (select jsonb_agg(jsonb_build_array(email, raw_app_meta_data) order by email) from auth.users where email like 'c4-%'),
  '[["c4-copy@sistech.local", {"login_id":"복사"}],
    ["c4-empty@sistech.local", {"login_id":""}],
    ["c4-keep@sistech.local", {"login_id":"원래이름","provider":"email"}],
    ["c4-none@sistech.local", {"provider":"email"}],
    ["c4-num@sistech.local", {}]]');
create temp table t_users_c4 as select id, raw_user_meta_data, raw_app_meta_data from auth.users;
\ir ../migrations/20261109130200_login_id_app_metadata.sql
select t.ok('표시 아이디 복사 재실행 → 변화 없음(멱등)',
  not exists (
    (select id, raw_user_meta_data, raw_app_meta_data from auth.users except select * from t_users_c4)
    union all
    (select * from t_users_c4 except select id, raw_user_meta_data, raw_app_meta_data from auth.users)));
-- auth 스키마 권한이 없는 롤로 실행해도 알림만 내고 지나가야 한다(ON_ERROR_STOP이라 못 삼키면 여기서 중단)
set role rls_probe;
\ir ../migrations/20261109130200_login_id_app_metadata.sql
reset role;
select t.ok('auth.users 권한 없는 롤로 표시 아이디 복사 재실행 → 오류 없이 지나감',
  not exists (select id, raw_user_meta_data, raw_app_meta_data from auth.users except select * from t_users_c4));

-- ===================================================================
-- 계정 권한(supabase/migrations/20261112100000_roles.sql, 20261112120000_contractor_memo.sql)
-- 관리자(admin)·직원(staff, role 없음이나 모르는 값)·비행팀(contractor). 권한은 JWT가 아니라 auth.users에서 그때그때 읽는다.
-- 비행팀은 장소 보기·미션 기록·메모·로그인 기록을 하고, 가져오기·장소 지우기·미션 기록 지우기(clear_mission)는 정해진 문구로 거절된다.
-- 지운 계정(auth.users에 없음)은 세 쓰기 RPC 모두 거절된다(메모는 따로 "계정을 찾을 수 없다" 문구).
-- ===================================================================
\set r_admin f0000000-0000-0000-0000-000000000001
\set r_staff f0000000-0000-0000-0000-000000000002
\set r_con f0000000-0000-0000-0000-000000000003
\set r_odd f0000000-0000-0000-0000-000000000004
\set r_null f0000000-0000-0000-0000-000000000005
\set r_jwt f0000000-0000-0000-0000-000000000006
\set con_msg '비행팀 계정은 미션 기록과 메모만 할 수 있습니다.'
\set old_con_msg '비행팀 계정은 미션 기록만 할 수 있습니다.'
\set gone_msg '로그인한 계정을 찾을 수 없습니다. 다시 로그인해 주세요.'
reset role;
insert into auth.users (id, email, raw_app_meta_data) values
  (:'r_admin', 'role-admin@sistech.local', '{"provider":"email","role":"admin","login_id":"역할관리"}'),
  (:'r_staff', 'role-staff@sistech.local', '{"provider":"email","login_id":"역할직원"}'),
  (:'r_con', 'role-con@sistech.local', '{"provider":"email","role":"contractor","login_id":"역할비행팀"}'),
  (:'r_odd', 'role-odd@sistech.local', '{"role":"Contractor"}'),
  (:'r_null', 'role-null@sistech.local', null);

-- ---------- 함수 모양·실행 권한 ----------
select t.ok('app_role()·my_role()은 text를 돌려주는 stable security definer, search_path 빈 값',
  (select bool_and(prorettype = 'text'::regtype and provolatile = 's' and prosecdef and 'search_path=""' = any (proconfig) and pronargs = 0)
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role'))
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role')) = 2);
select t.ok('app_role()은 anon·authenticated·PUBLIC 모두 직접 실행 못 함(definer 함수 안에서만 씀)',
  not has_function_privilege('anon', 'public.app_role()', 'execute')
  and not has_function_privilege('authenticated', 'public.app_role()', 'execute')
  and not exists (select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where p.oid = 'public.app_role()'::regprocedure and a.grantee = 0));
select t.ok('my_role()은 authenticated만 실행(anon 안 됨)',
  has_function_privilege('authenticated', 'public.my_role()', 'execute')
  and not has_function_privilege('anon', 'public.my_role()', 'execute'));
select t.ok('바꾼 RPC 넷은 여전히 authenticated 실행 가능, anon 불가',
  has_function_privilege('authenticated', 'public.import_places(jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.update_memo(bigint, text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.delete_place(bigint)', 'execute')
  and has_function_privilege('authenticated', 'public.clear_mission(bigint, text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.import_places(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.update_memo(bigint, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.delete_place(bigint)', 'execute')
  and not has_function_privilege('anon', 'public.clear_mission(bigint, text, integer)', 'execute'));
select t.ok('비행팀 검사는 import_places·update_memo·delete_place·clear_mission에만 있음(save_mission·읽기·로그인 기록에는 없음)',
  (select jsonb_agg(proname::text order by proname) from pg_proc
   where pronamespace = 'public'::regnamespace and prosrc like '%app_role()%' and proname <> 'my_role')
  = '["clear_mission", "delete_place", "import_places", "update_memo"]');
select t.ok('가져오기·지우기의 권한 검사는 허용 목록(admin·staff)이고 로그인 검사 바로 뒤, 새 비행팀 문구',
  (select bool_and(position('auth.uid() is null' in prosrc) > 0
                   and position('coalesce(public.app_role(), '''') not in (''admin'', ''staff'') then' in prosrc) > position('auth.uid() is null' in prosrc)
                   and position('coalesce(public.app_role(), '''') not in (''admin'', ''staff'') then' in prosrc) < position('auth.uid() is null' in prosrc) + 200
                   and position(:'con_msg' in prosrc) > 0
                   and position('= ''contractor''' in prosrc) = 0)
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('import_places', 'delete_place', 'clear_mission'))
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('import_places', 'delete_place', 'clear_mission')) = 3);
select t.ok('메모의 권한 검사는 허용 목록(admin·staff·contractor)이고 로그인 검사 바로 뒤, 계정 없음 문구',
  (select position('auth.uid() is null' in prosrc) > 0
          and position('coalesce(public.app_role(), '''') not in (''admin'', ''staff'', ''contractor'') then' in prosrc) > position('auth.uid() is null' in prosrc)
          and position('coalesce(public.app_role(), '''') not in (''admin'', ''staff'', ''contractor'') then' in prosrc) < position('auth.uid() is null' in prosrc) + 200
          and position(:'gone_msg' in prosrc) > 0
          and position(:'con_msg' in prosrc) = 0
   from pg_proc where oid = 'public.update_memo(bigint, text, text)'::regprocedure));
select t.ok('옛 비행팀 문구("미션 기록만")는 어느 함수에도 남지 않음',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and position(:'old_con_msg' in prosrc) > 0));
set role anon;
select t.ok('anon: my_role 거부', t.err('select public.my_role()') like '42501:%');
select t.ok('anon: app_role 거부', t.err('select public.app_role()') like '42501:%');
reset role;

-- ---------- app_role(): postgres로 직접 부른다(authenticated에는 열지 않음) ----------
select t.logout();
select t.eq('app_role: 로그인 안 함 → null', to_jsonb(public.app_role()), null);
select t.login(:'r_admin', '{"app_metadata":{"role":"contractor"}}');
select t.eq('app_role: 관리자(JWT 값이 아니라 auth.users 값)', to_jsonb(public.app_role()), '"admin"');
select t.login(:'r_staff', '{}');
select t.eq('app_role: role 없음 → staff', to_jsonb(public.app_role()), '"staff"');
select t.login(:'r_con', '{"app_metadata":{"role":"admin"}}');
select t.eq('app_role: 비행팀(JWT에 admin이 있어도 auth.users 값)', to_jsonb(public.app_role()), '"contractor"');
select t.login(:'r_odd', '{}');
select t.eq('app_role: 모르는 값(대소문자 다름) → staff', to_jsonb(public.app_role()), '"staff"');
select t.login(:'r_null', '{}');
select t.eq('app_role: app_metadata가 null → staff', to_jsonb(public.app_role()), '"staff"');
select t.login(:'r_jwt', '{"app_metadata":{"role":"contractor"}}');
select t.eq('app_role: auth.users에 없는 사용자 → null(JWT 값은 보지 않음)', to_jsonb(public.app_role()), null);
select t.login(:'r_jwt', '{"app_metadata":{"role":"admin"}}');
select t.eq('app_role: auth.users에 없는 사용자(JWT에 admin) → null', to_jsonb(public.app_role()), null);

-- ---------- my_role(): 화면이 부르는 RPC ----------
set role authenticated;
select t.logout();
select t.eq('my_role: 로그인 안 함 → null', to_jsonb(public.my_role()), null);
select t.ok('authenticated: app_role 직접 실행 거부', t.err('select public.app_role()') like '42501:%');
select t.login(:'r_admin', '{}');
select t.eq('my_role: 관리자', to_jsonb(public.my_role()), '"admin"');
select t.login(:'r_staff', '{}');
select t.eq('my_role: 직원(role 없음)', to_jsonb(public.my_role()), '"staff"');
select t.login(:'r_con', '{}');
select t.eq('my_role: 비행팀', to_jsonb(public.my_role()), '"contractor"');
select t.login(:'r_odd', '{}');
select t.eq('my_role: 모르는 값 → 직원', to_jsonb(public.my_role()), '"staff"');
select t.login(:'r_jwt', '{"app_metadata":{"role":"contractor"}}');
select t.eq('my_role: auth.users에 없는 사용자 → null', to_jsonb(public.my_role()), null);

-- ---------- 직원: 모든 쓰기 RPC ----------
select t.login(:'r_staff', '{"email":"role-staff@sistech.local","app_metadata":{"login_id":"역할직원"}}');
select t.eq('직원: import_places',
  public.import_places('[{"name":"역할점","mission":"R_01 ~ 02","lat":35.5,"lng":127.5},{"name":"역할지움1","lat":35.6,"lng":127.6},
                         {"name":"역할지움2","lat":35.7,"lng":127.7},{"name":"역할지움3","lat":35.8,"lng":127.8}]'),
  '{"imported":4,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('직원: update_memo', public.update_memo(t.pid('역할점'), '직원메모') #> '{place,memo}', '"직원메모"');
select t.ok('직원: delete_place', public.delete_place(t.pid('역할지움1')));
select t.eq('직원: save_mission', t.sm('역할점', 'R_01', '{"done":false}', null) -> 'status', '"ok"');
select t.eq('직원: clear_mission(지우고 다시 저장하면 새 기록)',
  jsonb_build_array(public.clear_mission(t.pid('역할점'), 'R_01', 1), t.sm('역할점', 'R_01', '{"done":false}', null) #> '{record,version}'),
  '[{"status":"ok","cleared":true}, 1]');
select t.ok('직원: list_places·get_places',
  exists (select from jsonb_array_elements(public.list_places()) e where e ->> 'name' = '역할점')
  and public.get_places(array[t.pid('역할점')]) -> 0 ->> 'name' = '역할점');

-- ---------- 관리자: 모든 쓰기 RPC ----------
select t.login(:'r_admin', '{"email":"role-admin@sistech.local","app_metadata":{"role":"admin","login_id":"역할관리"}}');
select t.eq('관리자: import_places', public.import_places('[{"name":"역할관리점","lat":35.9,"lng":127.9}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
select t.eq('관리자: update_memo', public.update_memo(t.pid('역할점'), '관리자메모') #> '{place,memo}', '"관리자메모"');
select t.ok('관리자: delete_place', public.delete_place(t.pid('역할지움2')));
select t.eq('관리자: save_mission', t.sm('역할점', 'R_02', '{"done":false}', null) -> 'status', '"ok"');
select t.eq('관리자: clear_mission(지우고 다시 저장하면 새 기록)',
  jsonb_build_array(public.clear_mission(t.pid('역할점'), 'R_02', 1), t.sm('역할점', 'R_02', '{"done":false}', null) #> '{record,version}'),
  '[{"status":"ok","cleared":true}, 1]');
select t.eq('관리자: 기록이 있는 장소 준비', public.import_places('[{"name":"역할삭제기록","mission":"RD_1 ~ 2","lat":35.95,"lng":127.95}]') -> 'imported', '1');
select t.eq('관리자: 삭제할 장소에 기록', t.sm('역할삭제기록', 'RD_1', '{"done":false}', null) -> 'status', '"ok"');
create temp table rd_gone as select t.pid('역할삭제기록') as id;
select t.ok('관리자: 기록이 있는 장소 delete_place → true', public.delete_place((select id from rd_gone)));
select t.ok('관리자: delete_place는 장소와 기록을 실제로 지움',
  t.pid('역할삭제기록') is null and not exists (select from public.missions where place_id = (select id from rd_gone)));
select t.ok('관리자: list_places·get_places',
  exists (select from jsonb_array_elements(public.list_places()) e where e ->> 'name' = '역할점')
  and public.get_places(array[t.pid('역할점')]) -> 0 ->> 'name' = '역할점');

-- ---------- 비행팀: 가져오기·지우기 거절, 보기·미션 기록·메모·로그인 기록은 됨 ----------
select t.login(:'r_con', '{"email":"role-con@sistech.local","app_metadata":{"role":"contractor","login_id":"역할비행팀"}}');
select t.raises('비행팀: import_places 거절',
  $q$select public.import_places('[{"name":"비행팀점","lat":34.1,"lng":126.1}]')$q$, :'con_msg');
select t.raises('비행팀: import_places 빈 배열도 거절', $q$select public.import_places('[]')$q$, :'con_msg');
select t.raises('비행팀: import_places 잘못된 목록도 같은 문구(비행팀 검사가 입력 검사보다 먼저)', $q$select public.import_places('{}')$q$, :'con_msg');
select t.eq('비행팀: update_memo 3인자(기준 메모가 지금 값과 같음) 됨',
  (select jsonb_build_array(r -> 'status', r #> '{place,memo}')
   from (select public.update_memo(t.pid('역할점'), '비행팀메모', '관리자메모') r) x),
  '["ok", "비행팀메모"]');
select t.eq('비행팀: update_memo 충돌(기준 메모가 옛 값) → 서버 값을 돌려주고 저장 안 함',
  (select jsonb_build_array(r -> 'status', r #> '{place,memo}')
   from (select public.update_memo(t.pid('역할점'), '비행팀덮어쓰기', '관리자메모') r) x),
  '["conflict", "비행팀메모"]');
select t.eq('비행팀: update_memo 충돌 아님(서버 값이 이미 보낸 값과 같음)',
  public.update_memo(t.pid('역할점'), '비행팀메모', '관리자메모') -> 'status', '"ok"');
select t.raises('비행팀: 없는 장소 update_memo는 장소 없음 문구', 'select public.update_memo(-1, $$x$$)', '장소를 찾을 수 없습니다.');
select t.raises('비행팀: 지운 장소 update_memo도 장소 없음 문구', $q$select public.update_memo(t.pid('역할지움1'), 'x')$q$, '장소를 찾을 수 없습니다.');
select t.raises('비행팀: delete_place 거절', $q$select public.delete_place(t.pid('역할지움3'))$q$, :'con_msg');
select t.raises('비행팀: 없는 장소 delete_place도 같은 문구', 'select public.delete_place(-1)', :'con_msg');
select t.raises('비행팀: clear_mission 거절', $q$select public.clear_mission(t.pid('역할점'), 'R_01', null)$q$, :'con_msg');
select t.raises('비행팀: 없는 장소 clear_mission도 같은 문구(비행팀 검사가 장소 검사보다 먼저)', $q$select public.clear_mission(-1, 'R_01', null)$q$, :'con_msg');
select t.raises('비행팀: 기록 없는 미션명 clear_mission도 같은 문구', $q$select public.clear_mission(t.pid('역할점'), 'R_99', 1)$q$, :'con_msg');
select t.ok('비행팀: 거절된 clear_mission 뒤에도 기록이 그대로(R_01·R_02 있음)',
  (select count(*) from public.missions where place_id = t.pid('역할점') and mission in ('R_01', 'R_02')) = 2);
select t.eq('비행팀: save_mission(직원이 만든 기록 고침)',
  t.sm('역할점', 'R_01', '{"done":false,"batteryNo":"7"}', (select version from public.missions where place_id = t.pid('역할점') and mission = 'R_01')) -> 'status',
  '"ok"');
select t.eq('비행팀: save_mission(관리자가 만든 기록 고침)',
  t.sm('역할점', 'R_02', '{"done":false}', (select version from public.missions where place_id = t.pid('역할점') and mission = 'R_02')) -> 'status',
  '"ok"');
select t.ok('비행팀: list_places', exists (select from jsonb_array_elements(public.list_places()) e where e ->> 'name' = '역할점'));
select t.eq('비행팀: get_places(비행팀이 쓴 메모)', public.get_places(array[t.pid('역할점')]) -> 0 -> 'memo', '"비행팀메모"');
select t.ok('비행팀: log_login·log_logout 오류 없음',
  t.err($q$select public.log_login('비행팀UA')$q$) is null and t.err('select public.log_logout()') is null);
reset role;
select t.ok('비행팀 거절 뒤 데이터 그대로(비행팀점 없음, 지움 상태 그대로), 메모는 비행팀이 쓴 값이고 updated_by는 비행팀',
  t.pid('비행팀점') is null
  and (select memo = '비행팀메모' and updated_by = :'r_con'::uuid from public.places where name = '역할점')
  and (select deleted_at is null from public.places where name = '역할지움3'));
select t.eq('비행팀 미션 기록이 저장됨',
  (select jsonb_agg(jsonb_build_array(mission, done) order by mission) from public.missions where place_id = t.pid('역할점'))
  || (select jsonb_build_array(battery_no) from public.missions where place_id = t.pid('역할점') and mission = 'R_01'),
  '[["R_01", false], ["R_02", false], "7"]');
select t.ok('비행팀 로그인 기록이 남음',
  exists (select from public.login_logs where user_id = :'r_con' and event = 'login'));

-- ---------- 모르는 role 값은 직원과 같다 ----------
set role authenticated;
select t.login(:'r_odd', '{}');
select t.eq('role "Contractor"(모르는 값): update_memo 됨', public.update_memo(t.pid('역할점'), '모르는값') #> '{place,memo}', '"모르는값"');

-- ---------- 권한을 바꾸면 다시 로그인하지 않아도 바로 적용 ----------
select t.login(:'r_staff', '{"app_metadata":{"login_id":"역할직원"}}');
select t.eq('바꾸기 전 직원: update_memo 됨', public.update_memo(t.pid('역할점'), '바꾸기전') #> '{place,memo}', '"바꾸기전"');
reset role;
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"contractor"}' where id = :'r_staff';
select t.eq('직원 → 비행팀으로 바꾼 직후 app_role(같은 JWT)', to_jsonb(public.app_role()), '"contractor"');
set role authenticated;
select t.eq('직원 → 비행팀으로 바꾼 직후 my_role', to_jsonb(public.my_role()), '"contractor"');
select t.eq('직원 → 비행팀으로 바꾼 직후 update_memo 됨', public.update_memo(t.pid('역할점'), '바꾼뒤') #> '{place,memo}', '"바꾼뒤"');
select t.raises('직원 → 비행팀으로 바꾼 직후 delete_place 거절', $q$select public.delete_place(t.pid('역할지움3'))$q$, :'con_msg');
select t.raises('직원 → 비행팀으로 바꾼 직후 clear_mission 거절', $q$select public.clear_mission(t.pid('역할점'), 'R_01', null)$q$, :'con_msg');
select t.raises('직원 → 비행팀으로 바꾼 직후 import_places 거절', $q$select public.import_places('[{"name":"바꾼뒤점","lat":34.4,"lng":126.4}]')$q$, :'con_msg');
reset role;
update auth.users set raw_app_meta_data = raw_app_meta_data - 'role' where id = :'r_con';
select t.login(:'r_con', '{"app_metadata":{"role":"contractor","login_id":"역할비행팀"}}');
select t.eq('비행팀 → role 지움(직원) 직후 app_role(JWT에는 아직 contractor)', to_jsonb(public.app_role()), '"staff"');
set role authenticated;
select t.ok('비행팀 → 직원 직후 delete_place 됨', public.delete_place(t.pid('역할지움3')));
select t.eq('비행팀 → 직원 직후 clear_mission 됨(R_01은 바로 다시 저장해 둠)',
  jsonb_build_array(public.clear_mission(t.pid('역할점'), 'R_01', null), t.sm('역할점', 'R_01', '{"done":false}', null) -> 'status'),
  '[{"status":"ok","cleared":true}, "ok"]');
select t.eq('비행팀 → 직원 직후 import_places 됨', public.import_places('[{"name":"비행팀점","lat":34.1,"lng":126.1}]'),
  '{"imported":1,"duplicates":0,"updated":0,"missionChanged":0}');
reset role;
select t.ok('권한 바꾸기는 login_id 등 다른 app_metadata 키를 건드리지 않음',
  (select raw_app_meta_data from auth.users where id = :'r_staff') = '{"provider":"email","role":"contractor","login_id":"역할직원"}'
  and (select raw_app_meta_data from auth.users where id = :'r_con') = '{"provider":"email","login_id":"역할비행팀"}');

-- ---------- 지운 계정: auth.users에 행이 없으면 JWT가 살아 있어도 쓰기 RPC 거절 ----------
-- 계정을 지워도 받은 JWT는 최대 1시간 쓸 수 있다. 그동안 직원처럼 쓰지 못해야 한다.
\set r_gone_con f0000000-0000-0000-0000-000000000007
\set r_gone_staff f0000000-0000-0000-0000-000000000008
insert into auth.users (id, email, raw_app_meta_data) values
  (:'r_gone_con', 'role-gone-con@sistech.local', '{"provider":"email","role":"contractor","login_id":"지운비행팀"}'),
  (:'r_gone_staff', 'role-gone-staff@sistech.local', '{"provider":"email","login_id":"지운직원"}');
set role authenticated;
select t.login(:'r_gone_con', '{"email":"role-gone-con@sistech.local","app_metadata":{"role":"contractor","login_id":"지운비행팀"}}');
select t.eq('지우기 전 비행팀: my_role', to_jsonb(public.my_role()), '"contractor"');
select t.login(:'r_gone_staff', '{"email":"role-gone-staff@sistech.local","app_metadata":{"login_id":"지운직원"}}');
select t.eq('지우기 전 직원: my_role', to_jsonb(public.my_role()), '"staff"');
select t.eq('지우기 전 직원: update_memo 됨', public.update_memo(t.pid('역할점'), '지우기전') #> '{place,memo}', '"지우기전"');
reset role;
delete from auth.users where id in (:'r_gone_con', :'r_gone_staff');
set role authenticated;
select t.login(:'r_gone_con', '{"email":"role-gone-con@sistech.local","app_metadata":{"role":"contractor","login_id":"지운비행팀"}}');
select t.eq('지운 비행팀(같은 JWT): my_role → null', to_jsonb(public.my_role()), null);
select t.raises('지운 비행팀: import_places 거절', $q$select public.import_places('[{"name":"지운비행팀점","lat":34.2,"lng":126.2}]')$q$, :'con_msg');
select t.raises('지운 비행팀: update_memo 거절(계정 없음 문구)', $q$select public.update_memo(t.pid('역할점'), '지운비행팀메모')$q$, :'gone_msg');
select t.raises('지운 비행팀: delete_place 거절', $q$select public.delete_place(t.pid('비행팀점'))$q$, :'con_msg');
select t.raises('지운 비행팀: clear_mission 거절', $q$select public.clear_mission(t.pid('역할점'), 'R_01', null)$q$, :'con_msg');
select t.login(:'r_gone_staff', '{"email":"role-gone-staff@sistech.local","app_metadata":{"login_id":"지운직원"}}');
select t.eq('지운 직원(같은 JWT): my_role → null', to_jsonb(public.my_role()), null);
select t.raises('지운 직원: import_places 거절', $q$select public.import_places('[{"name":"지운직원점","lat":34.3,"lng":126.3}]')$q$, :'con_msg');
select t.raises('지운 직원: update_memo 거절(계정 없음 문구)', $q$select public.update_memo(t.pid('역할점'), '지운직원메모')$q$, :'gone_msg');
select t.raises('지운 직원: update_memo 3인자도 거절', $q$select public.update_memo(t.pid('역할점'), '지운직원메모', '지우기전')$q$, :'gone_msg');
select t.raises('지운 직원: 없는 장소 update_memo도 계정 검사가 먼저', 'select public.update_memo(-1, $$x$$)', :'gone_msg');
select t.raises('지운 직원: delete_place 거절', $q$select public.delete_place(t.pid('비행팀점'))$q$, :'con_msg');
select t.raises('지운 직원: clear_mission 거절', $q$select public.clear_mission(t.pid('역할점'), 'R_01', null)$q$, :'con_msg');
select t.login(:'r_gone_staff', '{"app_metadata":{"role":"admin"}}');
select t.raises('지운 계정(JWT에 admin): update_memo 거절', $q$select public.update_memo(t.pid('역할점'), 'JWT관리자')$q$, :'gone_msg');
select t.login(:'r_gone_con', '{"app_metadata":{"role":"contractor"}}');
select t.raises('지운 비행팀(JWT에 contractor): update_memo 거절', $q$select public.update_memo(t.pid('역할점'), 'JWT비행팀')$q$, :'gone_msg');
reset role;
select t.ok('지운 계정 거절 뒤 데이터 그대로(새 장소 없음, 메모·기록·지움 상태 그대로)',
  t.pid('지운비행팀점') is null and t.pid('지운직원점') is null
  and (select count(*) from public.missions where place_id = t.pid('역할점') and mission in ('R_01', 'R_02')) = 2
  and (select memo from public.places where name = '역할점') = '지우기전'
  and (select deleted_at is null from public.places where name = '비행팀점'));

-- ---------- auth.users를 못 읽는 환경이면 JWT의 app_metadata.role로 대신 ----------
-- 소유자를 auth.users 권한이 없는 롤로 잠깐 바꿔 흉내 낸다(auth.uid()를 부를 수 있게 스키마 USAGE만 준다).
grant usage on schema auth to rls_probe;
alter function public.app_role() owner to rls_probe;
set client_min_messages = error;
select t.login(:'r_staff', '{"app_metadata":{"role":"contractor"}}');
select t.eq('auth.users를 못 읽으면 JWT 값: contractor', to_jsonb(public.app_role()), '"contractor"');
select t.ok('auth.users를 못 읽으면 조용히 넘어가지 않고 경고를 남김(raise warning)',
  (select prosrc like '%exception when others then%raise warning%' from pg_proc where oid = 'public.app_role()'::regprocedure));
select t.login(:'r_staff', '{"app_metadata":{"role":"admin"}}');
select t.eq('auth.users를 못 읽으면 JWT 값: admin', to_jsonb(public.app_role()), '"admin"');
select t.login(:'r_staff', '{}');
select t.eq('auth.users를 못 읽고 JWT에도 없으면 staff', to_jsonb(public.app_role()), '"staff"');
select t.logout();
select t.eq('auth.users를 못 읽어도 로그인 안 함 → null', to_jsonb(public.app_role()), null);
reset client_min_messages;
alter function public.app_role() owner to current_user;
revoke usage on schema auth from rls_probe;
select t.ok('app_role 소유자 되돌림', (select pg_get_userbyid(proowner) = current_user from pg_proc where oid = 'public.app_role()'::regprocedure));

-- ---------- 마이그레이션을 다시 실행해도 같다(멱등) ----------
-- delete_place는 20261116100000_real_delete.sql이 마지막으로 정의한다. 권한 마이그레이션 둘을 다시 실행하면
-- 옛 정의(soft delete)로 되돌아가므로, 그 둘의 비교 대상에서는 빼고 실제 삭제 마이그레이션은 따로 본다.
create temp table t_roles_acl as
  select proname, proacl::text as acl, prosrc from pg_proc
  where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role', 'import_places', 'update_memo');
create temp table t_del_acl as
  select proname, proacl::text as acl, prosrc from pg_proc
  where pronamespace = 'public'::regnamespace and proname in ('delete_place', 'clear_mission');
\ir ../migrations/20261112120000_contractor_memo.sql
select t.ok('비행팀 메모 마이그레이션만 재실행 → 함수 본문·권한 그대로',
  not exists (
    (select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role', 'import_places', 'update_memo')
     except select * from t_roles_acl)
    union all
    (select * from t_roles_acl
     except select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role', 'import_places', 'update_memo'))));
-- 두 파일을 순서대로 다시 실행해도(db push가 처음부터 다시 도는 경우) 결과가 같아야 한다.
\ir ../migrations/20261112100000_roles.sql
\ir ../migrations/20261112120000_contractor_memo.sql
select t.ok('권한 마이그레이션 둘을 순서대로 재실행 → 함수 본문·권한 그대로',
  not exists (
    (select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role', 'import_places', 'update_memo')
     except select * from t_roles_acl)
    union all
    (select * from t_roles_acl
     except select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_role', 'my_role', 'import_places', 'update_memo'))));
select t.ok('(옛 마이그레이션을 다시 실행하면 delete_place는 soft delete 정의로 돌아감 — 아래에서 실제 삭제 마이그레이션을 다시 실행해 되돌림)',
  (select prosrc like '%set deleted_at = now()%' from pg_proc where oid = 'public.delete_place(bigint)'::regprocedure));

-- 실제 삭제 마이그레이션 재실행: 예전에 삭제 표시만 해 둔 장소(와 그 미션 기록)를 지우고, 함수 본문·권한은 처음 실행 때와 같다.
-- 삭제 표시된 행은 이제 만들어지지 않으므로, 대시보드에서 직접 표시한 옛 행을 흉내 낸다(기록이 딸린 행과 없는 행).
select t.logout();
insert into public.places (name, lat, lng, mission, deleted_at) values
  ('표시만1', 1.5, 1.5, 'SDX_1 ~ 2', now() - interval '1 day'), ('표시만2', 1.6, 1.6, '', now()), ('표시안함', 1.7, 1.7, 'SDX_1 ~ 2', null);
insert into public.missions (place_id, mission) values (t.pid('표시만1'), 'SDX_1'), (t.pid('표시안함'), 'SDX_1');
create temp table sd_marked as select id from public.places where name in ('표시만1', '표시만2');
select t.eq('재실행 전: 삭제 표시된 행 2개와 그 기록 1개', jsonb_build_array((select count(*) from public.places where deleted_at is not null),
  (select count(*) from public.missions where place_id in (select id from sd_marked))), '[2, 1]');
\ir ../migrations/20261116100000_real_delete.sql
select t.ok('실제 삭제 마이그레이션: 삭제 표시된 행이 모두 지워짐(행 0개)', not exists (select from public.places where deleted_at is not null));
select t.ok('실제 삭제 마이그레이션: 삭제 표시된 행의 미션 기록도 함께 지워짐',
  not exists (select from public.missions where place_id in (select id from sd_marked)));
select t.ok('실제 삭제 마이그레이션: 삭제 표시 없는 행과 그 기록은 그대로',
  (select count(*) from public.places where name = '표시안함') = 1 and (select count(*) from public.missions where place_id = t.pid('표시안함')) = 1);
select t.ok('실제 삭제 마이그레이션: 지워진 장소의 감사 로그는 DELETE로 남음',
  (select count(*) from public.audit_log where tbl = 'places' and op = 'DELETE' and row_id in (select id from sd_marked)) = 2);
select t.ok('실제 삭제 마이그레이션 재실행 → delete_place는 실제 삭제 본문(soft delete 아님)',
  (select prosrc like '%delete from public.places%' and prosrc not like '%set deleted_at%' from pg_proc where oid = 'public.delete_place(bigint)'::regprocedure));
select t.ok('실제 삭제 마이그레이션 재실행 → delete_place·clear_mission 본문·권한이 처음 실행 때와 같음',
  not exists (
    (select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('delete_place', 'clear_mission')
     except select * from t_del_acl)
    union all
    (select * from t_del_acl
     except select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('delete_place', 'clear_mission'))));
select t.ok('실제 삭제 마이그레이션: delete_place·clear_mission은 authenticated만 실행(anon·PUBLIC 불가)',
  has_function_privilege('authenticated', 'public.delete_place(bigint)', 'execute')
  and has_function_privilege('authenticated', 'public.clear_mission(bigint, text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.delete_place(bigint)', 'execute')
  and not has_function_privilege('anon', 'public.clear_mission(bigint, text, integer)', 'execute')
  and not exists (select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where p.proname in ('delete_place', 'clear_mission') and p.pronamespace = 'public'::regnamespace
                    and a.grantee = 0 and a.privilege_type = 'EXECUTE'));
select t.ok('실제 삭제 마이그레이션: 두 함수 모두 security definer, search_path 빈 값, 소유자는 마이그레이션 실행 롤',
  (select bool_and(prosecdef and 'search_path=""' = any (proconfig) and pg_get_userbyid(proowner) = current_user)
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('delete_place', 'clear_mission'))
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('delete_place', 'clear_mission')) = 2);
-- 재실행해도 새 기록을 지우지 않고(조건 있는 delete), 두 번 더 돌려도 같다
\ir ../migrations/20261116100000_real_delete.sql
select t.ok('실제 삭제 마이그레이션을 한 번 더 실행해도 표시 없는 장소·기록은 그대로',
  (select count(*) from public.places where name = '표시안함') = 1 and (select count(*) from public.missions where place_id = t.pid('표시안함')) = 1);
-- 문구 마이그레이션(20261116110000_flight_team_message.sql): 운영 DB처럼 import_places에 옛 문구가 남은 상태를 흉내 내고(문구만 다른 정의),
-- 이 파일을 실행하면 새 문구로 돌아오는지 본다. 본문은 최신 정의(20261112120000_contractor_memo.sql)와 문구 외에 같아야 하므로,
-- 위에서 그 파일을 다시 실행한 뒤 비교한 t_roles_acl(import_places 포함)과 같은지로 확인한다.
do $$ begin
  execute replace(pg_get_functiondef('public.import_places(jsonb)'::regprocedure), '비행팀 계정은', '옛 이름 계정은');
end $$;
select t.ok('(시험 준비) import_places에 옛 문구를 넣음',
  (select prosrc like '%옛 이름 계정은%' and prosrc not like '%비행팀 계정은%' from pg_proc where oid = 'public.import_places(jsonb)'::regprocedure));
\ir ../migrations/20261116110000_flight_team_message.sql
select t.ok('문구 마이그레이션 실행 → import_places 본문·권한이 최신 정의와 같음(문구는 새 문구)',
  (select prosrc like '%' || :'con_msg' || '%' and prosrc not like '%옛 이름%' from pg_proc where oid = 'public.import_places(jsonb)'::regprocedure)
  and not exists (
    (select proname, proacl::text, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname = 'import_places'
     except select * from t_roles_acl where proname = 'import_places')
    union all
    (select * from t_roles_acl where proname = 'import_places'
     except select proname, proacl::text, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname = 'import_places')));
select t.ok('문구 마이그레이션: import_places는 authenticated만 실행(anon·PUBLIC 불가)',
  has_function_privilege('authenticated', 'public.import_places(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.import_places(jsonb)', 'execute')
  and not exists (select from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where p.oid = 'public.import_places(jsonb)'::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE'));
select t.ok('문구 마이그레이션: security definer, search_path 빈 값',
  (select prosecdef and 'search_path=""' = any (proconfig) from pg_proc where oid = 'public.import_places(jsonb)'::regprocedure));
set role authenticated;
select t.login(:'r_staff', '{"app_metadata":{"login_id":"역할직원"}}');
select t.raises('문구 마이그레이션 뒤 비행팀 import_places 거절 문구(r_staff는 위에서 비행팀으로 바꿈)',
  $q$select public.import_places('[{"name":"문구점","lat":34.5,"lng":126.5}]')$q$, '비행팀 계정은 미션 기록과 메모만 할 수 있습니다.');
reset role;
select t.logout();
select t.ok('문구 마이그레이션은 표 데이터를 바꾸지 않음(문구점 없음)', t.pid('문구점') is null);
-- 모든 함수에 이전 이름이 남아 있지 않다
select t.ok('어느 함수 본문에도 옛 이름이 없음(다섯 쓰기 RPC의 문구 포함)',
  not exists (select from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%외' || '주%'));
select t.ok('권한 마이그레이션은 auth.users의 role을 바꾸지 않음',
  (select count(*) from auth.users where raw_app_meta_data ->> 'role' = 'contractor') = 1);
select t.logout();

-- ===================================================================
-- 답사(supabase/migrations/20261209100000_survey.sql)
-- 답사 권한은 auth.users의 app_metadata.survey가 JSON true일 때만이다(역할과 별개, 관리자도 켜야 함).
-- 필지 표는 RPC로만 읽고 쓰며, 다시 올려도 결과·메모는 남고, 빠진 필지는 숨겼다가 다시 나오면 결과와 함께 돌아온다.
-- 시험 값은 모두 가짜다(PNU·주소·이름).
-- ===================================================================
\set s_admin f1000000-0000-0000-0000-000000000001
\set s_staff f1000000-0000-0000-0000-000000000002
\set s_con f1000000-0000-0000-0000-000000000003
\set s_on f1000000-0000-0000-0000-000000000004
\set s_on2 f1000000-0000-0000-0000-000000000005
\set s_gone f1000000-0000-0000-0000-000000000006
\set s_on_claims '{"email":"s-on@sistech.local","app_metadata":{"login_id":"답사원"},"user_metadata":{"login_id":"바꾼답사원"}}'
\set s_on2_claims '{"email":"s-on2@sistech.local","app_metadata":{"role":"contractor","login_id":"답사비행"}}'
\set no_survey '답사 권한이 없습니다.'
\set p1 4421012345100010001
\set p2 4482567890100020002
\set p3 4421012345100030003
reset role;
select t.logout();
insert into auth.users (id, email, raw_app_meta_data) values
  (:'s_admin', 's-admin@sistech.local', '{"provider":"email","role":"admin","login_id":"답사없는관리"}'),
  (:'s_staff', 's-staff@sistech.local', '{"provider":"email","login_id":"답사없는직원","survey":false}'),
  (:'s_con', 's-con@sistech.local', '{"provider":"email","role":"contractor","login_id":"답사없는비행","survey":"true"}'),
  (:'s_on', 's-on@sistech.local', '{"provider":"email","login_id":"답사원","survey":true}'),
  (:'s_on2', 's-on2@sistech.local', '{"provider":"email","role":"contractor","login_id":"답사비행","survey":true}');

-- 필지 번호를 PNU·위도로 찾는다(시험 도구, 표 권한 없는 authenticated에서도 쓰려고 definer).
create function t.sid(p_pnu text, p_lat double precision) returns bigint
language sql security definer as $$ select id from public.survey_parcels where pnu = p_pnu and lat = p_lat $$;
-- 지금 서버 값을 base로 save_survey를 부르고 row만 돌려준다(충돌 없는 저장 시험용).
create function t.cur(p_id bigint) returns public.survey_parcels
language sql security definer as $$ select * from public.survey_parcels where id = p_id $$;
create function t.ss(p_id bigint, p_result text, p_memo text) returns jsonb
language sql as $$ select public.save_survey(p_id, p_result, p_memo, (t.cur(p_id)).result, (t.cur(p_id)).memo) -> 'row' $$;
-- list_survey에서 필지 하나(번호로)
create function t.sl(p_id bigint) returns jsonb
language sql as $$ select e from jsonb_array_elements(public.list_survey()) e where (e ->> 'id')::bigint = p_id $$;

-- ---------- 구조·권한 ----------
select t.ok('survey_parcels: RLS 켜짐, 정책 없음',
  (select relrowsecurity from pg_class where oid = 'public.survey_parcels'::regclass)
  and not exists (select from pg_policies where schemaname = 'public' and tablename = 'survey_parcels'));
select t.ok('survey_parcels: anon·authenticated 표·시퀀스 권한 없음(자동 노출이어도)',
  not has_table_privilege('anon', 'public.survey_parcels', 'select,insert,update,delete,truncate,references,trigger')
  and not has_table_privilege('authenticated', 'public.survey_parcels', 'select,insert,update,delete,truncate,references,trigger')
  and not has_sequence_privilege('anon', 'public.survey_parcels_id_seq', 'usage,select,update')
  and not has_sequence_privilege('authenticated', 'public.survey_parcels_id_seq', 'usage,select,update'));
select t.ok('survey_parcels: PUBLIC 표 권한 없음',
  not exists (select from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
              where c.oid = 'public.survey_parcels'::regclass and a.grantee = 0));
select t.eq('survey_parcels 유일 제약은 survey_parcels_key (pnu, lat, lng) 하나',
  (select jsonb_agg(jsonb_build_array(c.conname, (select jsonb_agg(a.attname order by k.o) from unnest(c.conkey) with ordinality k(n, o)
                                                  join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n)))
   from pg_constraint c where c.conrelid = 'public.survey_parcels'::regclass and c.contype = 'u'),
  '[["survey_parcels_key", ["pnu", "lat", "lng"]]]');
select t.eq('survey_parcels 트리거는 감사 하나',
  (select jsonb_agg(tgname::text order by tgname) from pg_trigger where tgrelid = 'public.survey_parcels'::regclass and not tgisinternal),
  '["survey_parcels_audit"]');
select t.ok('survey_parcels는 Realtime 발행물에 없음',
  not exists (select from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'survey_parcels'));
select t.ok('답사 RPC 넷(my_survey·list_survey·import_survey·save_survey)은 authenticated만 실행(anon·PUBLIC 불가)',
  has_function_privilege('authenticated', 'public.my_survey()', 'execute')
  and has_function_privilege('authenticated', 'public.list_survey()', 'execute')
  and has_function_privilege('authenticated', 'public.import_survey(jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.save_survey(bigint, text, text, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.my_survey()', 'execute')
  and not has_function_privilege('anon', 'public.list_survey()', 'execute')
  and not has_function_privilege('anon', 'public.import_survey(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.save_survey(bigint, text, text, text, text)', 'execute'));
select t.ok('app_survey()·survey_json()은 anon·authenticated 모두 직접 실행 못 함',
  not has_function_privilege('anon', 'public.app_survey()', 'execute')
  and not has_function_privilege('authenticated', 'public.app_survey()', 'execute')
  and not has_function_privilege('anon', 'public.survey_json(public.survey_parcels)', 'execute')
  and not has_function_privilege('authenticated', 'public.survey_json(public.survey_parcels)', 'execute'));
select t.ok('답사 RPC 셋은 로그인 검사 바로 뒤에 답사 권한 검사',
  (select bool_and(position('auth.uid() is null' in prosrc) > 0
                   and position('if not public.app_survey() then' in prosrc) > position('auth.uid() is null' in prosrc)
                   and position('if not public.app_survey() then' in prosrc) < position('auth.uid() is null' in prosrc) + 200
                   and position(:'no_survey' in prosrc) > 0)
   from pg_proc where pronamespace = 'public'::regnamespace and proname in ('list_survey', 'import_survey', 'save_survey'))
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('list_survey', 'import_survey', 'save_survey')) = 3);

-- ---------- app_survey(): postgres로 직접 ----------
select t.eq('app_survey: 로그인 안 함 → false', to_jsonb(public.app_survey()), 'false');
select t.login(:'s_on', '{}');
select t.eq('app_survey: survey true → true', to_jsonb(public.app_survey()), 'true');
select t.login(:'s_admin', '{"app_metadata":{"survey":true}}');
select t.eq('app_survey: 관리자라도 survey 없으면 false(JWT 값이 아니라 auth.users 값)', to_jsonb(public.app_survey()), 'false');
select t.login(:'s_gone', '{"app_metadata":{"survey":true}}');
select t.eq('app_survey: auth.users에 없는 사용자 → false(JWT에 true여도)', to_jsonb(public.app_survey()), 'false');

-- ---------- my_survey(): 화면이 부르는 RPC ----------
set role authenticated;
select t.logout();
select t.eq('my_survey: 로그인 안 함 → false', to_jsonb(public.my_survey()), 'false');
select t.login(:'s_on', :'s_on_claims');
select t.eq('my_survey: 권한 있음(직원) → true', to_jsonb(public.my_survey()), 'true');
select t.login(:'s_on2', :'s_on2_claims');
select t.eq('my_survey: 권한 있음(비행팀) → true', to_jsonb(public.my_survey()), 'true');
select t.login(:'s_admin', '{}');
select t.eq('my_survey: 관리자(survey 없음) → false', to_jsonb(public.my_survey()), 'false');
select t.login(:'s_staff', '{}');
select t.eq('my_survey: 직원(survey false) → false', to_jsonb(public.my_survey()), 'false');
select t.login(:'s_con', '{}');
select t.eq('my_survey: 비행팀(survey "true" 문자열) → false', to_jsonb(public.my_survey()), 'false');
select t.ok('authenticated: app_survey 직접 실행 거부', t.err('select public.app_survey()') like '42501:%');

-- ---------- 권한 없는 계정은 세 RPC 모두 거절 ----------
select t.logout();
select t.raises('sub 없이 list_survey', 'select public.list_survey()', '로그인이 필요합니다.');
select t.raises('sub 없이 import_survey', $q$select public.import_survey('[]')$q$, '로그인이 필요합니다.');
select t.raises('sub 없이 save_survey', $q$select public.save_survey(1, '마늘', '', null, null)$q$, '로그인이 필요합니다.');
select t.login(:'s_admin', '{"app_metadata":{"role":"admin","login_id":"답사없는관리","survey":true}}');
select t.raises('관리자(survey 없음): list_survey 거절', 'select public.list_survey()', :'no_survey');
select t.raises('관리자(survey 없음): import_survey 거절',
  format($q$select public.import_survey('[{"pnu":"%s","lat":36.5,"lng":126.5}]')$q$, :'p1'), :'no_survey');
select t.raises('관리자(survey 없음): import_survey 빈 배열도 권한 문구(권한 검사가 입력 검사보다 먼저)', $q$select public.import_survey('[]')$q$, :'no_survey');
select t.raises('관리자(survey 없음): save_survey 거절', $q$select public.save_survey(1, '마늘', '', null, null)$q$, :'no_survey');
select t.login(:'s_staff', '{"app_metadata":{"login_id":"답사없는직원"}}');
select t.raises('직원(survey false): list_survey 거절', 'select public.list_survey()', :'no_survey');
select t.raises('직원(survey false): import_survey 거절',
  format($q$select public.import_survey('[{"pnu":"%s","lat":36.5,"lng":126.5}]')$q$, :'p1'), :'no_survey');
select t.raises('직원(survey false): save_survey 거절', $q$select public.save_survey(1, null, null, null, null)$q$, :'no_survey');
select t.login(:'s_con', '{"app_metadata":{"role":"contractor","login_id":"답사없는비행"}}');
select t.raises('비행팀(survey "true" 문자열): list_survey 거절', 'select public.list_survey()', :'no_survey');
select t.raises('비행팀(survey "true" 문자열): import_survey 거절',
  format($q$select public.import_survey('[{"pnu":"%s","lat":36.5,"lng":126.5}]')$q$, :'p1'), :'no_survey');
select t.raises('비행팀(survey "true" 문자열): save_survey 거절', $q$select public.save_survey(1, '양파', 'x', null, null)$q$, :'no_survey');
select t.login(:'s_gone', '{"app_metadata":{"survey":true,"login_id":"없는계정"}}');
select t.raises('auth.users에 없는 계정(JWT에 survey true): list_survey 거절', 'select public.list_survey()', :'no_survey');
reset role;
select t.ok('거절된 가져오기 뒤 표가 비어 있음', not exists (select from public.survey_parcels));

-- ---------- 가져오기 ----------
set role authenticated;
select t.login(:'s_on', :'s_on_claims');
-- p1은 같은 PNU에 필지가 둘(좌표·면적이 다름). 파일의 답사 결과·메모(result·memo)는 무시한다.
select t.eq('import_survey: PNU가 같고 좌표가 다른 두 필지는 따로 들어감',
  public.import_survey(format($j$[
    {"line":2,"sigun":"서산시","eupmyeon":"가나면","seq":1,"priority":"A","address":" 가리 1 ","pnu":"%1$s","area":100,"jimok":"답",
     "uncult":"1팀만","team1":"마늘","team2":"모름","other_crop":null,"home":"가홈(담당)","home_km":1.2,"lat":36.123456789,"lng":126.1,
     "photo":"사진1","result":"마늘","memo":"파일메모"},
    {"line":3,"sigun":"서산시","eupmyeon":"가나면","seq":2,"priority":"A","address":"가리 1","pnu":"%1$s","area":250.5,"jimok":"전",
     "lat":36.2,"lng":126.2},
    {"line":4,"sigun":"태안군","eupmyeon":"다라읍","seq":1,"priority":"C","address":"다리 3","pnu":"%2$s","lat":36.3,"lng":126.3}
  ]$j$, :'p1', :'p2')::jsonb),
  '{"inserted":3,"updated":0,"removed":0,"restored":0}');
select t.eq('list_survey: 세 필지(시군 → 읍면 → 답사순서 순)',
  (select jsonb_agg(jsonb_build_array(e -> 'pnu', e -> 'seq', e -> 'lat') order by n) from jsonb_array_elements(public.list_survey()) with ordinality x(e, n)),
  format('[["%1$s", 1, 36.1234568], ["%1$s", 2, 36.2], ["%2$s", 1, 36.3]]', :'p1', :'p2')::jsonb);
select t.eq('list_survey 원소 키는 계약 그대로',
  (select jsonb_agg(k order by k) from jsonb_object_keys(public.list_survey() -> 0) k),
  '["address", "area", "eupmyeon", "home", "home_km", "id", "jimok", "lat", "lng", "memo", "other_crop", "photo", "pnu", "priority",
    "result", "result_at", "result_by_name", "seq", "sigun", "team1", "team2", "uncult"]');
select t.eq('list_survey 원소 값(글은 앞뒤 공백 제거, 빈 글은 "", 빈 숫자는 null, 파일 결과·메모는 무시)',
  t.sl(t.sid(:'p1', 36.1234568)) - 'id',
  format('{"sigun":"서산시","eupmyeon":"가나면","seq":1,"priority":"A","address":"가리 1","pnu":"%s","area":100,"jimok":"답",
          "uncult":"1팀만","team1":"마늘","team2":"모름","other_crop":"","home":"가홈(담당)","home_km":1.2,"lat":36.1234568,"lng":126.1,
          "photo":"사진1","result":null,"memo":"","result_by_name":null,"result_at":null}', :'p1')::jsonb);
select t.eq('빠진 칸은 빈 값(home_km·area null)',
  jsonb_build_array(t.sl(t.sid(:'p2', 36.3)) -> 'area', t.sl(t.sid(:'p2', 36.3)) -> 'home_km', t.sl(t.sid(:'p2', 36.3)) -> 'photo'),
  '[null, null, ""]');

-- 입력 검사: 하나라도 틀리면 아무것도 쓰지 않는다
select t.raises('import_survey: 빈 배열 거절', $q$select public.import_survey('[]')$q$, '가져올 필지가 없습니다.');
select t.raises('import_survey: 배열이 아니면 거절', $q$select public.import_survey('{}')$q$, '가져올 필지 목록이 잘못되었습니다.');
select t.raises('import_survey: null 거절', 'select public.import_survey(null)', '가져올 필지 목록이 잘못되었습니다.');
select t.raises('import_survey: 같은 파일 안 키 중복(좌표는 7자리로 맞춘 뒤 비교) 거절, 행 번호 둘',
  format($q$select public.import_survey('[{"line":5,"pnu":"%1$s","lat":36.5,"lng":126.5},{"line":6,"pnu":"%2$s","lat":36.6,"lng":126.6},
                                          {"line":7,"pnu":"%1$s","lat":36.50000001,"lng":126.5}]')$q$, :'p3', :'p2'),
  '7행: 같은 필지(PNU·위도·경도)가 5행에도 있습니다.');
select t.raises('import_survey: line 없으면 N번째 필지',
  format($q$select public.import_survey('[{"pnu":"%1$s","lat":36.5,"lng":126.5},{"pnu":"%1$s","lat":36.5,"lng":126.5}]')$q$, :'p3'),
  '2번째 필지: 같은 필지(PNU·위도·경도)가 1번째 필지에도 있습니다.');
select t.raises('import_survey: 중복이 뒤 행의 다른 오류보다 앞서면 중복을 알림(파일 순서로 첫 오류)',
  format($q$select public.import_survey('[{"line":2,"pnu":"%1$s","lat":36.5,"lng":126.5},{"line":3,"pnu":"%1$s","lat":36.5,"lng":126.5},
                                          {"line":4,"pnu":"1","lat":36.6,"lng":126.6}]')$q$, :'p3'),
  '3행: 같은 필지(PNU·위도·경도)가 2행에도 있습니다.');
select t.raises('import_survey: 다른 오류가 중복보다 앞서면 그 오류를 알림',
  format($q$select public.import_survey('[{"line":2,"pnu":"%1$s","lat":36.5,"lng":126.5},{"line":3,"pnu":"1","lat":36.6,"lng":126.6},
                                          {"line":4,"pnu":"%1$s","lat":36.5,"lng":126.5}]')$q$, :'p3'),
  '3행: PNU는 19자리 숫자여야 합니다.');
select t.raises('import_survey: 같은 행이 중복이면서 글 칸도 틀리면 중복이 먼저(키는 좌표 검사 직후)',
  format($q$select public.import_survey('[{"line":2,"pnu":"%1$s","lat":36.5,"lng":126.5},{"line":3,"pnu":"%1$s","lat":36.5,"lng":126.5,"address":{}}]')$q$, :'p3'),
  '3행: 같은 필지(PNU·위도·경도)가 2행에도 있습니다.');
select t.raises('import_survey: PNU 없음', $q$select public.import_survey('[{"line":2,"lat":36.5,"lng":126.5}]')$q$, '2행: PNU가 비어 있습니다.');
select t.raises('import_survey: PNU 19자리 아님', $q$select public.import_survey('[{"line":2,"pnu":"44210-1","lat":36.5,"lng":126.5}]')$q$,
  '2행: PNU는 19자리 숫자여야 합니다.');
select t.raises('import_survey: 좌표가 숫자 아님',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","lat":"36.5","lng":126.5}]')$q$, :'p3'), '2행: 좌표가 숫자가 아닙니다.');
select t.raises('import_survey: 좌표 범위 밖',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","lat":96.5,"lng":126.5}]')$q$, :'p3'), '2행: 좌표 범위를 벗어났습니다. (위도: 96.5, 경도: 126.5)');
select t.raises('import_survey: 좌표 1e400',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","lat":1e400,"lng":126.5}]')$q$, :'p3'), '2행: 좌표 범위를 벗어났습니다.');
select t.raises('import_survey: 답사순서가 문자열',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","seq":"3","lat":36.5,"lng":126.5}]')$q$, :'p3'), '2행: 답사순서은(는) 숫자여야 합니다.');
select t.raises('import_survey: 면적 1e400',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","area":1e400,"lat":36.5,"lng":126.5}]')$q$, :'p3'), '2행: 면적 범위를 벗어났습니다.');
select t.raises('import_survey: 글 칸이 객체',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","address":{},"lat":36.5,"lng":126.5}]')$q$, :'p3'), '2행: 주소 칸의 형식이 잘못되었습니다.');
select t.raises('import_survey: 원소가 객체 아님', $q$select public.import_survey('[1]')$q$, '1번째 필지의 형식이 잘못되었습니다.');
select t.raises('import_survey: 앞 행이 맞아도 뒤 행이 틀리면 전부 거절',
  format($q$select public.import_survey('[{"line":2,"pnu":"%s","lat":36.5,"lng":126.5},{"line":3,"pnu":"1","lat":36.6,"lng":126.6}]')$q$, :'p3'),
  '3행: PNU는 19자리 숫자여야 합니다.');
reset role;
select t.ok('거절된 가져오기는 아무것도 쓰지 않음(3필지 그대로, p3 없음, 빠진 필지 없음)',
  (select count(*) from public.survey_parcels) = 3 and not exists (select from public.survey_parcels where pnu = :'p3' or removed_at is not null));

-- ---------- save_survey ----------
create temp table s_ids as select t.sid(:'p1', 36.1234568) as a, t.sid(:'p1', 36.2) as b, t.sid(:'p2', 36.3) as c;
grant select on s_ids to authenticated, anon;
set role authenticated;
select t.login(:'s_on', :'s_on_claims');
select t.eq('save_survey: 결과·메모 저장, 적은 사람 아이디(JWT app_metadata.login_id), list 원소와 같은 모양',
  (select jsonb_build_array(r -> 'result', r -> 'memo', r -> 'result_by_name', r ->> 'result_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$', r = t.sl((r ->> 'id')::bigint))
   from (select t.ss((select a from s_ids), ' 마늘 ', '메모A') r) x),
  '["마늘", "메모A", "답사원", true, true]');
select t.eq('save_survey: 다른 필지(태안)에 양파', t.ss((select c from s_ids), '양파', '메모C') -> 'result', '"양파"');
select t.raises('save_survey: 다섯 값 밖의 결과 거절', $q$select public.save_survey((select b from s_ids), '배추', '', null, null)$q$, '답사 결과가 잘못되었습니다.');
select t.raises('save_survey: 없는 번호', $q$select public.save_survey(-1, '마늘', '', null, null)$q$, '필지를 찾을 수 없습니다.');
select t.eq('save_survey: 결과 적기', t.ss((select b from s_ids), '확인 불가', 'x') -> 'result', '"확인 불가"');
select t.eq('save_survey: 결과 비우기(null), 메모 null은 빈 메모',
  (select jsonb_build_array(r -> 'result', r -> 'memo') from (select t.ss((select b from s_ids), null, null) r) x),
  '[null, ""]');
select t.eq('save_survey: 결과 비우기(빈 문자열)',
  (select jsonb_build_array(r -> 'result', r -> 'memo') from (select t.ss((select b from s_ids), '', '빈결과') r) x), '[null, "빈결과"]');
select t.eq('save_survey: 다섯 값 모두 저장됨',
  (select jsonb_agg(t.ss((select b from s_ids), v, '') -> 'result' order by n)
   from unnest(array['마늘', '양파', '미경작', '기타 작물', '확인 불가']) with ordinality u(v, n)),
  '["마늘", "양파", "미경작", "기타 작물", "확인 불가"]');
select t.eq('save_survey: 메모는 2000자로 자름', to_jsonb(length(t.ss((select b from s_ids), null, repeat('가', 2500)) ->> 'memo')), '2000');
select t.login(:'s_on2', :'s_on2_claims');
select t.eq('save_survey: 다른 사람(비행팀 + 답사 권한)이 저장하면 적은 사람이 바뀜',
  t.ss((select b from s_ids), '미경작', '비행팀메모') -> 'result_by_name', '"답사비행"');
reset role;
select t.ok('save_survey는 감사 로그에 남음(쓴 사용자·결과)',
  exists (select from public.audit_log where tbl = 'survey_parcels' and op = 'UPDATE' and row_id = (select a from s_ids)
          and actor = :'s_on'::uuid and new_row ->> 'result' = '마늘' and new_row ->> 'result_by_name' = '답사원')
  and exists (select from public.audit_log where tbl = 'survey_parcels' and op = 'UPDATE' and row_id = (select b from s_ids)
          and actor = :'s_on2'::uuid and new_row ->> 'memo' = '비행팀메모'));
select t.ok('가져오기도 감사 로그에 남음(INSERT 3)',
  (select count(*) from public.audit_log where tbl = 'survey_parcels' and op = 'INSERT') = 3);
select t.ok('표에 result_by(uuid)가 남음', (select result_by = :'s_on'::uuid from public.survey_parcels where id = (select a from s_ids)));

-- ---------- 다시 올리기 ----------
set role authenticated;
select t.login(:'s_on', :'s_on_claims');
-- a는 순서·우선·면적이 바뀌고, b는 그대로, c(태안)는 빠지고, p3이 새로 들어온다. 파일의 결과·메모는 무시.
select t.eq('다시 올리기: 갱신 1·그대로 1·빠짐 1·새 1',
  public.import_survey(format($j$[
    {"line":2,"sigun":"서산시","eupmyeon":"가나면","seq":5,"priority":"B","address":"가리 1","pnu":"%1$s","area":120,"jimok":"답",
     "uncult":"1팀만","team1":"마늘","team2":"모름","home":"가홈(담당)","home_km":1.2,"lat":36.123456789,"lng":126.1,"photo":"사진1",
     "result":"양파","memo":"덮으면안됨"},
    {"line":3,"sigun":"서산시","eupmyeon":"가나면","seq":2,"priority":"A","address":"가리 1","pnu":"%1$s","area":250.5,"jimok":"전",
     "lat":36.2,"lng":126.2},
    {"line":4,"sigun":"서산시","eupmyeon":"가나면","seq":3,"address":"가리 9","pnu":"%2$s","lat":36.4,"lng":126.4}
  ]$j$, :'p1', :'p3')::jsonb),
  '{"inserted":1,"updated":1,"removed":1,"restored":0}');
select t.eq('다시 올리기: 파일 값은 갱신, 결과·메모·적은 사람·시각은 그대로',
  (select jsonb_build_array(e -> 'seq', e -> 'priority', e -> 'area', e -> 'result', e -> 'memo', e -> 'result_by_name', e -> 'result_at' <> 'null')
   from (select t.sl((select a from s_ids)) e) x),
  '[5, "B", 120, "마늘", "메모A", "답사원", true]');
select t.eq('다시 올리기: 바뀌지 않은 필지도 결과 그대로', t.sl((select b from s_ids)) -> 'memo', '"비행팀메모"');
select t.ok('다시 올리기: 빠진 필지는 list_survey에 없음', t.sl((select c from s_ids)) is null and jsonb_array_length(public.list_survey()) = 3);
select t.raises('빠진 필지에는 저장 못 함', $q$select public.save_survey((select c from s_ids), '마늘', '', null, null)$q$, '필지를 찾을 수 없습니다.');
reset role;
select t.ok('빠진 필지는 표에 결과·메모와 함께 남고 removed_at이 찼음',
  (select removed_at is not null and result = '양파' and memo = '메모C' from public.survey_parcels where id = (select c from s_ids)));
select t.ok('바뀌지 않은 필지는 다시 올려도 행을 고치지 않음(감사 로그 UPDATE가 늘지 않음)',
  not exists (select from public.audit_log where tbl = 'survey_parcels' and op = 'UPDATE' and row_id = (select b from s_ids)
              and new_row ->> 'memo' = '비행팀메모' and old_row ->> 'memo' = '비행팀메모'));
set role authenticated;
select t.eq('다시 포함해 올리면 되살아남',
  public.import_survey(format($j$[
    {"line":2,"sigun":"서산시","eupmyeon":"가나면","seq":5,"priority":"B","address":"가리 1","pnu":"%1$s","area":120,"jimok":"답",
     "uncult":"1팀만","team1":"마늘","team2":"모름","home":"가홈(담당)","home_km":1.2,"lat":36.123456789,"lng":126.1,"photo":"사진1"},
    {"line":3,"sigun":"서산시","eupmyeon":"가나면","seq":2,"priority":"A","address":"가리 1","pnu":"%1$s","area":250.5,"jimok":"전",
     "lat":36.2,"lng":126.2},
    {"line":4,"sigun":"서산시","eupmyeon":"가나면","seq":3,"address":"가리 9","pnu":"%2$s","lat":36.4,"lng":126.4},
    {"line":5,"sigun":"태안군","eupmyeon":"다라읍","seq":1,"priority":"C","address":"다리 3","pnu":"%3$s","lat":36.3,"lng":126.3}
  ]$j$, :'p1', :'p3', :'p2')::jsonb),
  '{"inserted":0,"updated":0,"removed":0,"restored":1}');
select t.eq('되살아난 필지는 결과·메모·적은 사람과 함께 돌아옴',
  (select jsonb_build_array(e -> 'result', e -> 'memo', e -> 'result_by_name') from (select t.sl((select c from s_ids)) e) x),
  '["양파", "메모C", "답사원"]');
select t.eq('같은 파일을 또 올리면 모두 0', public.import_survey(format($j$[
    {"line":2,"sigun":"서산시","eupmyeon":"가나면","seq":5,"priority":"B","address":"가리 1","pnu":"%1$s","area":120,"jimok":"답",
     "uncult":"1팀만","team1":"마늘","team2":"모름","home":"가홈(담당)","home_km":1.2,"lat":36.123456789,"lng":126.1,"photo":"사진1"},
    {"line":3,"sigun":"서산시","eupmyeon":"가나면","seq":2,"priority":"A","address":"가리 1","pnu":"%1$s","area":250.5,"jimok":"전",
     "lat":36.2,"lng":126.2},
    {"line":4,"sigun":"서산시","eupmyeon":"가나면","seq":3,"address":"가리 9","pnu":"%2$s","lat":36.4,"lng":126.4},
    {"line":5,"sigun":"태안군","eupmyeon":"다라읍","seq":1,"priority":"C","address":"다리 3","pnu":"%3$s","lat":36.3,"lng":126.3}
  ]$j$, :'p1', :'p3', :'p2')::jsonb), '{"inserted":0,"updated":0,"removed":0,"restored":0}');

-- ---------- 표 직접 접근은 권한이 있어도 실패(RPC로만) ----------
select t.ok('authenticated(답사 권한 있음): survey_parcels select 거부', t.err('select * from public.survey_parcels') like '42501:%');
select t.ok('authenticated(답사 권한 있음): insert 거부',
  t.err(format($q$insert into public.survey_parcels (pnu, lat, lng) values ('%s', 1, 1)$q$, :'p3')) like '42501:%');
select t.ok('authenticated(답사 권한 있음): update 거부', t.err($q$update public.survey_parcels set result = '마늘'$q$) like '42501:%');
select t.ok('authenticated(답사 권한 있음): delete 거부', t.err('delete from public.survey_parcels') like '42501:%');
select t.ok('authenticated(답사 권한 있음): truncate 거부', t.err('truncate public.survey_parcels') like '42501:%');
select t.ok('authenticated: survey_json·app_survey 직접 실행 거부',
  t.err('select public.survey_json(null::public.survey_parcels)') like '42501:%');
select t.login(:'s_staff', '{}');
select t.ok('authenticated(권한 없음): select 거부', t.err('select * from public.survey_parcels') like '42501:%');
select t.ok('authenticated(권한 없음): insert 거부',
  t.err(format($q$insert into public.survey_parcels (pnu, lat, lng) values ('%s', 1, 1)$q$, :'p3')) like '42501:%');
select t.ok('authenticated(권한 없음): update 거부', t.err($q$update public.survey_parcels set result = '마늘'$q$) like '42501:%');
select t.ok('authenticated(권한 없음): delete 거부', t.err('delete from public.survey_parcels') like '42501:%');
reset role;
set role anon;
select t.login(:'s_on', :'s_on_claims');
select t.ok('anon: survey_parcels select·insert·update·delete 거부',
  t.err('select * from public.survey_parcels') like '42501:%'
  and t.err(format($q$insert into public.survey_parcels (pnu, lat, lng) values ('%s', 1, 1)$q$, :'p3')) like '42501:%'
  and t.err($q$update public.survey_parcels set result = '마늘'$q$) like '42501:%'
  and t.err('delete from public.survey_parcels') like '42501:%');
select t.ok('anon: 답사 RPC 넷 실행 거부',
  t.err('select public.my_survey()') like '42501:%' and t.err('select public.list_survey()') like '42501:%'
  and t.err($q$select public.import_survey('[]')$q$) like '42501:%' and t.err($q$select public.save_survey(1, null, null, null, null)$q$) like '42501:%');
reset role;
select t.ok('직접 접근 거부 뒤 데이터 그대로(4필지, 결과 그대로)',
  (select count(*) from public.survey_parcels) = 4
  and (select result from public.survey_parcels where id = (select a from s_ids)) = '마늘');

-- ---------- 권한을 바꾸면 다시 로그인하지 않아도 바로 적용 ----------
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"survey":false}' where id = :'s_on';
set role authenticated;
select t.login(:'s_on', :'s_on_claims');
select t.eq('권한 끈 직후 my_survey → false(같은 JWT)', to_jsonb(public.my_survey()), 'false');
select t.raises('권한 끈 직후 list_survey 거절', 'select public.list_survey()', :'no_survey');
select t.raises('권한 끈 직후 save_survey 거절', $q$select public.save_survey((select a from s_ids), null, '', null, null)$q$, :'no_survey');
reset role;
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"survey":true}' where id = :'s_on';
set role authenticated;
select t.eq('다시 켠 직후 list_survey 됨', to_jsonb(jsonb_array_length(public.list_survey())), '4');
reset role;
select t.ok('권한 켜고 끄기는 다른 app_metadata 키를 건드리지 않음',
  (select raw_app_meta_data from auth.users where id = :'s_on') = '{"provider":"email","login_id":"답사원","survey":true}');

-- ---------- save_survey: 두 사람이 같은 필지를 고칠 때(칸마다 3방향 병합) ----------
-- a는 지금 결과 마늘·메모 메모A. 두 사람(답사원 s_on, 답사비행 s_on2)이 같은 값을 base로 들고 있다.
create function t.audit_n(p_id bigint) returns bigint
language sql security definer as $$ select count(*) from public.audit_log where tbl = 'survey_parcels' and row_id = p_id $$;
set role authenticated;
select t.login(:'s_on', :'s_on_claims');
select t.eq('두 사람: A가 메모만 바꿈 → ok',
  (select jsonb_build_array(r -> 'ok', r -> 'conflict', r #> '{row,result}', r #> '{row,memo}')
   from (select public.save_survey((select a from s_ids), '마늘', 'A새메모', '마늘', '메모A') r) x),
  '[true, false, "마늘", "A새메모"]');
select t.login(:'s_on2', :'s_on2_claims');
select t.eq('두 사람: B가 옛 base로 결과만 바꿈 → A의 메모는 그대로, 결과는 반영, 적은 사람은 B',
  (select jsonb_build_array(r -> 'ok', r -> 'conflict', r #> '{row,result}', r #> '{row,memo}', r #> '{row,result_by_name}')
   from (select public.save_survey((select a from s_ids), '양파', '메모A', '마늘', '메모A') r) x),
  '[true, false, "양파", "A새메모", "답사비행"]');
create temp table s_before as select (t.cur((select a from s_ids))).*, t.audit_n((select a from s_ids)) as audit_n;
select t.login(:'s_on', :'s_on_claims');
select t.eq('두 사람: 같은 칸(결과)을 둘이 다르게 바꿈 → 충돌, 지금 행을 돌려줌',
  (select jsonb_build_array(r -> 'ok', r -> 'conflict', r #> '{row,result}', r #> '{row,memo}', r -> 'row' = t.sl((select a from s_ids)))
   from (select public.save_survey((select a from s_ids), '미경작', 'A새메모', '마늘', 'A새메모') r) x),
  '[false, true, "양파", "A새메모", true]');
select t.eq('두 사람: 같은 칸(메모)을 둘이 다르게 바꿈 → 충돌',
  public.save_survey((select a from s_ids), '양파', 'A가또고침', '양파', '메모A') -> 'conflict', 'true');
select t.eq('한 칸은 충돌, 다른 칸은 괜찮아도 → 충돌(아무것도 안 씀)',
  public.save_survey((select a from s_ids), '확인 불가', 'X', '양파', '옛메모') -> 'conflict', 'true');
select t.eq('서버 값이 이미 새 값과 같으면 충돌 아님(같은 저장을 다시 보냄) → ok',
  (select jsonb_build_array(r -> 'ok', r -> 'conflict', r #> '{row,result}') from (select public.save_survey((select a from s_ids), '양파', 'A새메모', '마늘', 'A새메모') r) x),
  '[true, false, "양파"]');
select t.eq('바뀐 칸이 없으면(새 값 = base) ok, 적은 사람 그대로',
  (select jsonb_build_array(r -> 'ok', r -> 'conflict', r #> '{row,result_by_name}') from (select public.save_survey((select a from s_ids), '양파', 'A새메모', '양파', 'A새메모') r) x),
  '[true, false, "답사비행"]');
select t.eq('비교 전에 맞춤: base 결과 " "는 null, base 메모 null은 ""(새 값도 같으면 변화 없음)',
  public.save_survey((select b from s_ids), null, '', ' ', null) -> 'conflict', 'false');
reset role;
select t.ok('충돌·변화 없음 저장은 행·적은 사람·시각·감사 로그를 바꾸지 않음',
  (select r.result = s.result and r.memo = s.memo and r.result_by = s.result_by and r.result_at = s.result_at and r.updated_at = s.updated_at
          and t.audit_n(r.id) = s.audit_n
   from public.survey_parcels r, s_before s where r.id = s.id));
select t.ok('save_survey는 5인자 하나뿐(예전 3인자 없음)',
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'save_survey') = 1
  and to_regprocedure('public.save_survey(bigint, text, text)') is null
  and (select proargnames = '{p_id,p_result,p_memo,p_base_result,p_base_memo}' from pg_proc where oid = 'public.save_survey(bigint, text, text, text, text)'::regprocedure));

-- ---------- auth.users를 못 읽는 환경이면 JWT의 app_metadata.survey로 대신 ----------
grant usage on schema auth to rls_probe;
alter function public.app_survey() owner to rls_probe;
set client_min_messages = error;
select t.login(:'s_staff', '{"app_metadata":{"survey":true}}');
select t.eq('auth.users를 못 읽으면 JWT 값: true', to_jsonb(public.app_survey()), 'true');
select t.login(:'s_on', '{"app_metadata":{"survey":"true"}}');
select t.eq('auth.users를 못 읽으면 JWT 값: 문자열 "true"는 false', to_jsonb(public.app_survey()), 'false');
select t.login(:'s_on', '{}');
select t.eq('auth.users를 못 읽고 JWT에도 없으면 false', to_jsonb(public.app_survey()), 'false');
select t.ok('auth.users를 못 읽으면 경고를 남김(raise warning)',
  (select prosrc like '%exception when others then%raise warning%' from pg_proc where oid = 'public.app_survey()'::regprocedure));
reset client_min_messages;
alter function public.app_survey() owner to current_user;
revoke usage on schema auth from rls_probe;
select t.logout();

-- ---------- 마이그레이션을 다시 실행해도 같다(멱등) ----------
create temp table t_survey_fn as
  select proname, proacl::text as acl, prosrc from pg_proc
  where pronamespace = 'public'::regnamespace and proname in ('app_survey', 'my_survey', 'survey_json', 'list_survey', 'import_survey', 'save_survey');
create temp table t_survey_rows as select * from public.survey_parcels;
create temp table t_survey_acl as select relacl::text as acl, relrowsecurity from pg_class where oid = 'public.survey_parcels'::regclass;
\ir ../migrations/20261209100000_survey.sql
select t.ok('답사 마이그레이션 재실행 → 함수 본문·권한 그대로',
  not exists (
    (select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_survey', 'my_survey', 'survey_json', 'list_survey', 'import_survey', 'save_survey')
     except select * from t_survey_fn)
    union all
    (select * from t_survey_fn
     except select proname, proacl::text, prosrc from pg_proc
     where pronamespace = 'public'::regnamespace and proname in ('app_survey', 'my_survey', 'survey_json', 'list_survey', 'import_survey', 'save_survey')))
  and (select count(*) from t_survey_fn) = 6);
select t.ok('답사 마이그레이션 재실행 → 표 데이터·권한·RLS 그대로, 트리거 하나',
  not exists ((select * from public.survey_parcels except select * from t_survey_rows) union all (select * from t_survey_rows except select * from public.survey_parcels))
  and (select relacl::text from pg_class where oid = 'public.survey_parcels'::regclass) is not distinct from (select acl from t_survey_acl)
  and (select relrowsecurity from pg_class where oid = 'public.survey_parcels'::regclass)
  and (select count(*) from pg_trigger where tgrelid = 'public.survey_parcels'::regclass and not tgisinternal) = 1);
select t.ok('답사 마이그레이션은 누구에게도 답사 권한을 켜지 않음(시험이 넣은 두 계정만 true)',
  (select jsonb_agg(raw_app_meta_data ->> 'login_id' order by raw_app_meta_data ->> 'login_id') from auth.users where raw_app_meta_data -> 'survey' = 'true')
  = '["답사비행", "답사원"]');

-- ---------- 결과 ----------
\o
\echo
\echo '실패한 항목:'
select n, name, detail from t.results where not pass order by n;
select count(*) filter (where pass) as "통과", count(*) filter (where not pass) as "실패" from t.results;
