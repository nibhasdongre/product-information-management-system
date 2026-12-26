-- Staff and admin dashboards, document sharing, Level 2 assignment, document deletion, and the logs
-- that go with them.
--
-- A "document" in the review system is a catalogue (catalog): the review rows, drafts and claims are all
-- keyed by catalog_id. Its uploader is the uploader recorded on the batch submission(s) that extracted it.
-- Shares, Level 2 assignment and deletion are per catalogue too.
--
-- Who may see a catalogue (rvx_can_see): an active admin, its uploader, or anyone it is shared with.
-- Who may review it (rvx_can_review): an admin, its uploader, or anyone shared with permission 'review'.
-- A 'view' share lets someone see the catalogue in lists and dashboards, but not open it for review.

-- ---------------------------------------------------------------------------------------------
-- Schema changes.

alter table batch_submissions add column uploaded_by uuid references app_user (user_id);
update batch_submissions set uploaded_by = (
  select user_id from app_user where role = 'admin' order by created_at, user_id limit 1)
where uploaded_by is null;

alter table review add column assigned_to uuid references app_user (user_id);

create table document_share (
  catalog_id  bigint not null references catalog (catalog_id),
  user_id     uuid not null references app_user (user_id),
  permission  text not null check (permission in ('view', 'review')),
  granted_by  uuid not null references app_user (user_id),
  granted_at  timestamptz not null default now(),
  constraint document_share_unique unique (catalog_id, user_id)
);
create index document_share_user_idx on document_share (user_id);

alter table document_share enable row level security;

-- ---------------------------------------------------------------------------------------------
-- Helpers (rvx_*). Internal: only other functions in this file call them.

create function rvx_uploader(cid bigint) returns uuid
language sql stable security definer set search_path from current as $$
  select b.uploaded_by from batch_submissions b
  where b.uploaded_by is not null
    and b.submission_id in (select x.submission_id from page_extractions x
                            where x.catalog_id = cid and x.submission_id is not null)
  order by b.created_at, b.submission_id limit 1
$$;

create function rvx_share(cid bigint, uid uuid) returns text
language sql stable security definer set search_path from current as $$
  select permission from document_share where catalog_id = cid and user_id = uid
$$;

create function rvx_is_admin(uid uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from app_user where user_id = uid and active and role = 'admin')
$$;

create function rvx_can_see(cid bigint, uid uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select coalesce(rvx_is_admin(uid) or rvx_uploader(cid) = uid or rvx_share(cid, uid) is not null, false)
$$;

create function rvx_can_review(cid bigint, uid uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select coalesce(rvx_is_admin(uid) or rvx_uploader(cid) = uid or rvx_share(cid, uid) = 'review', false)
$$;

create function rvx_state(ready boolean, l1 timestamptz, l2 timestamptz, r1 uuid, r2 uuid) returns text
language sql immutable as $$
  select case
    when not coalesce(ready, false) then 'not_ready'
    when l2 is not null then 'done'
    when l1 is null and r1 is null then 'level_1_open'
    when l1 is null then 'level_1_in_progress'
    when r2 is null then 'level_2_open'
    else 'level_2_in_progress' end
$$;

-- The latest claim or takeover at a level, and when that level was finished.
create function rvx_level_log(cid bigint, lvl int) returns jsonb
language sql stable security definer set search_path from current as $$
  select jsonb_build_object(
    'reviewer_id', s.user_id, 'reviewer', (select email from app_user where user_id = s.user_id),
    'action', s.action, 'started_at', s.at,
    'finished_at', (select max(f.at) from review_log f where f.catalog_id = cid and f.level = lvl and f.action = 'finish'))
  from (select l.user_id, l.action, l.at from review_log l
        where l.catalog_id = cid and l.level = lvl and l.action in ('claim', 'takeover')
        order by l.log_id desc limit 1) s
$$;

-- ---------------------------------------------------------------------------------------------
-- Claim rules. rvx_next now takes the catalogue id, so it also works when there is no review row yet.
-- A shared reviewer ('review') may take over a level someone else holds. Level 2 may be claimed only by
-- the person it is assigned to, or by an admin.

drop function rvx_next(review, uuid);

create function rvx_next(cid bigint, r review, uid uuid) returns jsonb
language plpgsql stable security definer set search_path from current as $$
declare
  can_review boolean := rvx_can_review(cid, uid);
  shared_review boolean := rvx_share(cid, uid) = 'review';
  l2_ok boolean := rvx_is_admin(uid) or (r.assigned_to is not null and r.assigned_to = uid);
  view_only text := 'You can view this document but not review it';
begin
  if r.level_1_at is null then
    if r.reviewer_1_id = uid then
      if not can_review then return jsonb_build_object('level', 1, 'action', 'blocked', 'reason', view_only); end if;
      return jsonb_build_object('level', 1, 'action', 'resume');
    elsif r.reviewer_1_id is null then
      if not can_review then return jsonb_build_object('level', 1, 'action', 'blocked', 'reason', view_only); end if;
      return jsonb_build_object('level', 1, 'action', 'claim');
    elsif shared_review then
      return jsonb_build_object('level', 1, 'action', 'takeover', 'held_by', r.reviewer_1_id);
    end if;
    return jsonb_build_object('level', 1, 'action', 'blocked', 'reason', 'Level 1 is being done by another reviewer');
  elsif r.level_2_at is null then
    if r.reviewer_2_id = uid then
      if not can_review then return jsonb_build_object('level', 2, 'action', 'blocked', 'reason', view_only); end if;
      return jsonb_build_object('level', 2, 'action', 'resume');
    elsif r.reviewer_2_id is null then
      if r.reviewer_1_id = uid then
        return jsonb_build_object('level', 2, 'action', 'blocked',
                                  'reason', 'Level 2 must be done by a different person than Level 1');
      end if;
      if not can_review then return jsonb_build_object('level', 2, 'action', 'blocked', 'reason', view_only); end if;
      if not l2_ok then
        return jsonb_build_object('level', 2, 'action', 'blocked', 'reason',
          case when r.assigned_to is null then 'Level 2 has not been assigned yet'
               else 'Level 2 is assigned to another reviewer' end);
      end if;
      return jsonb_build_object('level', 2, 'action', 'claim');
    elsif shared_review and l2_ok then
      return jsonb_build_object('level', 2, 'action', 'takeover', 'held_by', r.reviewer_2_id);
    end if;
    return jsonb_build_object('level', 2, 'action', 'blocked', 'reason', 'Level 2 is being done by another reviewer');
  end if;
  return jsonb_build_object('action', 'blocked', 'reason', 'This catalogue has finished both review levels');
end;
$$;

-- Visibility also gates the work itself: someone whose share was removed loses their open level.
create or replace function rvx_hold(cid bigint, lvl int) returns app_user
language plpgsql stable security definer set search_path from current as $$
declare u app_user; r review; holder uuid; done timestamptz;
begin
  u := rvx_actor();
  if lvl is null or lvl not in (1, 2) then
    raise exception 'level must be 1 or 2';
  end if;
  if not rvx_can_see(cid, u.user_id) then
    raise exception 'you do not have access to this catalogue' using errcode = '42501';
  end if;
  select * into r from review where catalog_id = cid;
  holder := case lvl when 1 then r.reviewer_1_id else r.reviewer_2_id end;
  done := case lvl when 1 then r.level_1_at else r.level_2_at end;
  if not found or holder is distinct from u.user_id then
    raise exception 'you have not opened level % of this catalogue', lvl using errcode = '42501';
  end if;
  if done is not null then
    raise exception 'level % of this catalogue is already finished', lvl;
  end if;
  return u;
end;
$$;

-- Lists only the catalogues this person may see.
create or replace function rv_list_catalogs() returns jsonb
language plpgsql stable security definer set search_path from current as $$
declare u app_user; out jsonb := '[]'::jsonb; c record; r review; nx jsonb; ready boolean;
begin
  u := rvx_actor();
  for c in select ca.catalog_id, ca.catalog_name, ca.page_count, b.brand_name
           from catalog ca join brand b using (brand_id)
           where rvx_can_see(ca.catalog_id, u.user_id)
           order by ca.catalog_name, ca.catalog_id loop
    select * into r from review where catalog_id = c.catalog_id;
    ready := rvx_ready(c.catalog_id);
    nx := rvx_next(c.catalog_id, r, u.user_id);
    out := out || jsonb_build_array(jsonb_build_object(
      'catalog_id', c.catalog_id, 'catalog_name', c.catalog_name, 'brand_name', c.brand_name,
      'page_count', c.page_count, 'ready', ready,
      'state', rvx_state(ready, r.level_1_at, r.level_2_at, r.reviewer_1_id, r.reviewer_2_id),
      'level_1_by', (select email from app_user where user_id = r.reviewer_1_id), 'level_1_at', r.level_1_at,
      'level_2_by', (select email from app_user where user_id = r.reviewer_2_id), 'level_2_at', r.level_2_at,
      'can_open', ready and nx ->> 'action' in ('claim', 'resume', 'takeover'),
      'mine', ready and nx ->> 'action' = 'resume',
      'action', case when ready then nx ->> 'action' end,
      'level', case when ready then nx -> 'level' end,
      'blocked_reason', case when ready and nx ->> 'action' = 'blocked' then nx ->> 'reason' end));
  end loop;
  return out;
end;
$$;

-- Open the catalogue for the next level this person may do. A takeover is logged with who held it.
create or replace function rv_open(cid bigint) returns jsonb
language plpgsql security definer set search_path from current as $$
declare u app_user; r review; nx jsonb; lvl int;
begin
  u := rvx_actor();
  if not exists (select 1 from catalog where catalog_id = cid) then
    raise exception 'unknown catalogue';
  end if;
  if not rvx_can_see(cid, u.user_id) then
    raise exception 'you do not have access to this catalogue' using errcode = '42501';
  end if;
  if not rvx_ready(cid) then
    raise exception 'this catalogue is not ready for review: some pages have not been extracted yet';
  end if;
  insert into review (catalog_id) values (cid) on conflict do nothing;
  select * into r from review where catalog_id = cid for update;
  nx := rvx_next(cid, r, u.user_id);
  if nx ->> 'action' = 'blocked' then
    raise exception '%', nx ->> 'reason';
  end if;
  lvl := (nx ->> 'level')::int;
  if nx ->> 'action' = 'claim' then
    if lvl = 1 then
      update review set reviewer_1_id = u.user_id where catalog_id = cid;
    else
      update review set reviewer_2_id = u.user_id where catalog_id = cid;
    end if;
    perform rvx_log(cid, lvl, 'claim', null, null, null);
  elsif nx ->> 'action' = 'takeover' then
    if lvl = 1 then
      update review set reviewer_1_id = u.user_id where catalog_id = cid;
    else
      update review set reviewer_2_id = u.user_id where catalog_id = cid;
    end if;
    perform rvx_log(cid, lvl, 'takeover', null, null, jsonb_build_object('held_by', (nx ->> 'held_by')::uuid));
  end if;
  return rv_progress(cid, lvl);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Staff dashboard: the caller's own uploads.

create function rv_staff_dashboard() returns jsonb
language plpgsql stable security definer set search_path from current as $$
declare
  u app_user; c record; r review; nx jsonb; ready boolean;
  docs jsonb := '[]'::jsonb; n_ext int := 0; n_p1 int := 0; n_c1 int := 0;
begin
  u := rvx_actor();
  for c in select ca.catalog_id, ca.catalog_name, ca.page_count, b.brand_name
           from catalog ca join brand b using (brand_id)
           where rvx_uploader(ca.catalog_id) = u.user_id
           order by ca.catalog_name, ca.catalog_id loop
    select * into r from review where catalog_id = c.catalog_id;
    ready := rvx_ready(c.catalog_id);
    nx := rvx_next(c.catalog_id, r, u.user_id);
    if ready then n_ext := n_ext + 1; end if;
    if ready and r.level_1_at is null then n_p1 := n_p1 + 1; end if;
    if r.level_1_at is not null then n_c1 := n_c1 + 1; end if;
    docs := docs || jsonb_build_array(jsonb_build_object(
      'catalog_id', c.catalog_id, 'catalog_name', c.catalog_name, 'brand_name', c.brand_name,
      'page_count', c.page_count, 'ready', ready,
      'state', rvx_state(ready, r.level_1_at, r.level_2_at, r.reviewer_1_id, r.reviewer_2_id),
      'level_1_by', (select email from app_user where user_id = r.reviewer_1_id), 'level_1_at', r.level_1_at,
      'level_2_by', (select email from app_user where user_id = r.reviewer_2_id), 'level_2_at', r.level_2_at,
      'action', case when ready then nx ->> 'action' end,
      'level', case when ready then nx -> 'level' end,
      'blocked_reason', case when ready and nx ->> 'action' = 'blocked' then nx ->> 'reason' end));
  end loop;
  return jsonb_build_object(
    'counts', jsonb_build_object('extraction_completed', n_ext, 'review1_pending', n_p1, 'review1_completed', n_c1),
    'documents', docs);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Admin dashboard and document detail.

create function admin_dashboard() returns jsonb
language plpgsql stable security definer set search_path from current as $$
declare counts jsonb; docs jsonb;
begin
  perform rvx_admin();
  with d as (
    select c.catalog_id, c.catalog_name, b.brand_name, c.page_count, rvx_ready(c.catalog_id) as ready,
           rvx_uploader(c.catalog_id) as uploader, r.level_1_at, r.level_2_at,
           r.reviewer_1_id, r.reviewer_2_id, r.assigned_to
    from catalog c
    join brand b on b.brand_id = c.brand_id
    left join review r on r.catalog_id = c.catalog_id
  )
  select jsonb_build_object(
           'extraction_completed', count(*) filter (where ready),
           'review1_pending', count(*) filter (where ready and level_1_at is null),
           'review2_pending', count(*) filter (where ready and level_1_at is not null and level_2_at is null),
           'review2_completed', count(*) filter (where level_2_at is not null)),
         coalesce(jsonb_agg(jsonb_build_object(
           'catalog_id', d.catalog_id, 'catalog_name', d.catalog_name, 'brand_name', d.brand_name,
           'page_count', d.page_count, 'ready', d.ready,
           'uploader', (select email from app_user where user_id = d.uploader),
           'state', rvx_state(d.ready, d.level_1_at, d.level_2_at, d.reviewer_1_id, d.reviewer_2_id),
           'level_1_by', (select email from app_user where user_id = d.reviewer_1_id), 'level_1_at', d.level_1_at,
           'level_2_by', (select email from app_user where user_id = d.reviewer_2_id), 'level_2_at', d.level_2_at,
           'reviewer_2_id', d.reviewer_2_id,
           'assigned_to', (select email from app_user where user_id = d.assigned_to), 'assigned_to_id', d.assigned_to,
           'review2_pending', coalesce(d.ready and d.level_1_at is not null and d.level_2_at is null, false))
           order by d.catalog_name, d.catalog_id), '[]'::jsonb)
  into counts, docs from d;
  return jsonb_build_object('counts', counts, 'documents', docs);
end;
$$;

create function admin_document_detail(cid bigint) returns jsonb
language plpgsql stable security definer set search_path from current as $$
declare c record; up uuid; r review;
begin
  perform rvx_admin();
  select ca.catalog_name, b.brand_name, ca.page_count into c
    from catalog ca join brand b on b.brand_id = ca.brand_id where ca.catalog_id = cid;
  if not found then raise exception 'unknown document'; end if;
  up := rvx_uploader(cid);
  select * into r from review where catalog_id = cid;
  return jsonb_build_object(
    'catalog_id', cid, 'catalog_name', c.catalog_name, 'brand_name', c.brand_name, 'page_count', c.page_count,
    'ready', rvx_ready(cid),
    'state', rvx_state(rvx_ready(cid), r.level_1_at, r.level_2_at, r.reviewer_1_id, r.reviewer_2_id),
    'uploader', (select jsonb_build_object('user_id', user_id, 'email', email) from app_user where user_id = up),
    'level_1', rvx_level_log(cid, 1),
    'level_2', rvx_level_log(cid, 2),
    'level_2_assigned_to', (select jsonb_build_object('user_id', user_id, 'email', email)
                            from app_user where user_id = r.assigned_to),
    'shares', coalesce((select jsonb_agg(jsonb_build_object(
                 'user_id', s.user_id, 'email', a.email, 'permission', s.permission,
                 'granted_by', g.email, 'granted_at', s.granted_at) order by a.email)
               from document_share s
               join app_user a on a.user_id = s.user_id
               left join app_user g on g.user_id = s.granted_by
               where s.catalog_id = cid), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object(
                 'at', l.at, 'by', coalesce(a.email, l.user_id::text), 'level', l.level,
                 'action', l.action, 'detail', l.detail) order by l.log_id)
               from review_log l left join app_user a on a.user_id = l.user_id
               where l.catalog_id = cid
                 and l.action in ('claim', 'takeover', 'release', 'finish', 'assign_level2', 'share', 'unshare')),
               '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Admin actions on documents. Each one is logged.

create function admin_assign_level2(cid bigint, uid uuid) returns jsonb
language plpgsql security definer set search_path from current as $$
declare a app_user; r review; t app_user;
begin
  a := rvx_admin();
  select * into t from app_user where user_id = uid and active;
  if not found then raise exception 'that person is not an active user'; end if;
  select * into r from review where catalog_id = cid for update;
  if not found or r.level_1_at is null then
    raise exception 'Level 1 must be finished before Level 2 can be assigned';
  end if;
  if r.level_2_at is not null then raise exception 'Level 2 is already finished'; end if;
  if r.reviewer_2_id is not null then raise exception 'Level 2 has already been started'; end if;
  if r.reviewer_1_id = uid then raise exception 'Level 2 must be done by a different person than Level 1'; end if;
  update review set assigned_to = uid where catalog_id = cid;
  -- The assignee needs to see and review the document, so the assignment includes a review share.
  insert into document_share (catalog_id, user_id, permission, granted_by)
    values (cid, uid, 'review', a.user_id)
    on conflict (catalog_id, user_id) do update set permission = 'review', granted_by = excluded.granted_by,
                                                    granted_at = now();
  perform rvx_log(cid, 2, 'assign_level2', null, null, jsonb_build_object('user_id', uid, 'email', t.email));
  return jsonb_build_object('catalog_id', cid, 'assigned_to', uid, 'email', t.email);
end;
$$;

create function admin_share_document(cid bigint, uid uuid, perm text) returns jsonb
language plpgsql security definer set search_path from current as $$
declare a app_user; t app_user;
begin
  a := rvx_admin();
  if perm not in ('view', 'review') then raise exception 'permission must be view or review'; end if;
  if not exists (select 1 from catalog where catalog_id = cid) then raise exception 'unknown document'; end if;
  select * into t from app_user where user_id = uid and active;
  if not found then raise exception 'that person is not an active user'; end if;
  insert into document_share (catalog_id, user_id, permission, granted_by) values (cid, uid, perm, a.user_id)
    on conflict (catalog_id, user_id) do update set permission = excluded.permission,
                                                    granted_by = excluded.granted_by, granted_at = now();
  perform rvx_log(cid, null, 'share', null, null, jsonb_build_object('user_id', uid, 'email', t.email, 'permission', perm));
  return jsonb_build_object('catalog_id', cid, 'user_id', uid, 'email', t.email, 'permission', perm);
end;
$$;

create function admin_unshare_document(cid bigint, uid uuid) returns void
language plpgsql security definer set search_path from current as $$
declare a app_user; t app_user; s document_share;
begin
  a := rvx_admin();
  delete from document_share where catalog_id = cid and user_id = uid returning * into s;
  if not found then raise exception 'that person is not shared on this document'; end if;
  select * into t from app_user where user_id = uid;
  -- An unshared person who was assigned Level 2 and has not started it loses the assignment too.
  update review set assigned_to = null
    where catalog_id = cid and assigned_to = uid and reviewer_2_id is null;
  perform rvx_log(cid, null, 'unshare', null, null,
                  jsonb_build_object('user_id', uid, 'email', t.email, 'permission', s.permission));
end;
$$;

-- Hard delete of a catalogue and everything under it. The log row goes first and has no foreign key, so it stays.
create function admin_delete_document(cid bigint) returns jsonb
language plpgsql security definer set search_path from current as $$
declare a app_user; c record; up uuid;
begin
  a := rvx_admin();
  select ca.catalog_id, ca.catalog_name, ca.page_count, ca.storage_path into c
    from catalog ca where ca.catalog_id = cid for update;
  if not found then raise exception 'unknown document'; end if;
  if exists (select 1 from page_extractions where catalog_id = cid and status in ('reserved', 'submitted')) then
    raise exception 'extraction is still running for this document; delete it when that finishes';
  end if;
  up := rvx_uploader(cid);
  perform rvx_log(cid, null, 'delete_document', null, null, jsonb_build_object(
    'catalog_name', c.catalog_name, 'pages', c.page_count, 'storage_path', c.storage_path,
    'uploader', (select email from app_user where user_id = up)));
  delete from product where extraction_id in (select extraction_id from page_extractions where catalog_id = cid);
  delete from extraction_attempts where extraction_id in (select extraction_id from page_extractions where catalog_id = cid);
  delete from extraction_data where extraction_id in (select extraction_id from page_extractions where catalog_id = cid);
  delete from page_extractions where catalog_id = cid;
  delete from review_edit where catalog_id = cid;
  delete from review_page_seen where catalog_id = cid;
  delete from document_share where catalog_id = cid;
  delete from review where catalog_id = cid;
  delete from catalog where catalog_id = cid;
  return jsonb_build_object('deleted', cid, 'catalog_name', c.catalog_name);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Staff logs and password resets (the reset email is sent by the server route; this records it).

create function admin_user_logs(uid uuid) returns jsonb
language plpgsql stable security definer set search_path from current as $$
begin
  perform rvx_admin();
  if not exists (select 1 from app_user where user_id = uid) then raise exception 'unknown user'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'log_id', l.log_id, 'at', l.at, 'catalog_id', l.catalog_id, 'catalog_name', ca.catalog_name,
      'level', l.level, 'action', l.action, 'product_id', l.product_id, 'page', l.page, 'detail', l.detail)
      order by l.log_id desc)
    from review_log l left join catalog ca on ca.catalog_id = l.catalog_id
    where l.user_id = uid), '[]'::jsonb);
end;
$$;

create function admin_note_password_reset(uid uuid) returns jsonb
language plpgsql security definer set search_path from current as $$
declare t app_user;
begin
  perform rvx_admin();
  select * into t from app_user where user_id = uid;
  if not found then raise exception 'unknown user'; end if;
  perform rvx_log(null, null, 'password_reset', null, null, jsonb_build_object('user_id', uid, 'email', t.email));
  return jsonb_build_object('user_id', uid, 'email', t.email);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reviewers read catalogue PDFs straight from the private bucket. Tighten the read policy so that only
-- people who may see a document can read its file.

create function can_read_catalog_file(object_name text) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from catalog c
                 where c.storage_path = object_name and is_active_user() and rvx_can_see(c.catalog_id, auth.uid()))
$$;
revoke all on function can_read_catalog_file(text) from public, anon;
grant execute on function can_read_catalog_file(text) to authenticated;

do $$
begin
  if to_regclass('storage.objects') is not null then
    execute format('drop policy if exists %I on storage.objects', 'pim_read_catalogs_' || current_schema());
    execute format(
      'create policy %I on storage.objects for select to authenticated using (bucket_id = ''catalogs'' and can_read_catalog_file(name))',
      'pim_read_catalogs_' || current_schema());
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- Who may call what, as in the review-stage migration: every rv_, rvx_ and admin_ function is closed to
-- anon and to signed-in users, and the public ones are opened again to signed-in users.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = current_schema()
             and (p.proname like 'rv\_%' or p.proname like 'rvx\_%' or p.proname like 'admin\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'rv\_%' or f.proname like 'admin\_%' then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end
$$;
