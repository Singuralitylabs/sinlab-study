-- What get_coming_soon_phases() hands to learners (#678): phase headings of coming-soon themes
-- only, and nothing for callers who are not active / trial. Run with `supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

insert into public.learning_themes (id, name, is_published, is_coming_soon, is_deleted)
values
  (9201, 'coming soon', false, true, false),
  (9202, 'draft', false, false, false),
  (9203, 'already published', true, true, false),
  (9204, 'deleted', false, true, true);

insert into public.learning_phases
  (id, theme_id, name, description, display_order, is_published, is_deleted, is_appendix)
values
  (9211, 9201, 'appendix', null, 1, false, false, true),
  (9212, 9201, 'second', 'second description', 3, false, false, false),
  (9213, 9201, 'first', null, 2, true, false, false),
  (9214, 9201, 'removed', null, 4, true, true, false),
  (9221, 9202, 'draft phase', null, 1, true, false, false),
  (9231, 9203, 'published phase', null, 1, true, false, false),
  (9241, 9204, 'phase of a deleted theme', null, 1, true, false, false);

insert into public.users (id, auth_id, email, display_name, status)
values
  (9201, '00000000-0000-0000-0000-000000009201', 'cs-active@example.com', 'A', 'active'),
  (9202, '00000000-0000-0000-0000-000000009202', 'cs-trial@example.com', 'B', 'trial'),
  (9203, '00000000-0000-0000-0000-000000009203', 'cs-rejected@example.com', 'C', 'rejected');

set local role authenticated;

set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-000000009201"}';
select results_eq(
  'select name, description, is_appendix from public.get_coming_soon_phases()
   where theme_id between 9201 and 9204',
  $$values
    ('first'::text, null::text, false),
    ('second', 'second description', false),
    ('appendix', null, true)$$,
  'active: only phases of the coming-soon theme, unpublished ones included, appendices last'
);

set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-000000009202"}';
select is(
  (select count(*)::integer from public.get_coming_soon_phases() where theme_id = 9201),
  3,
  'trial: same list as active'
);

set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-000000009203"}';
select is_empty(
  'select * from public.get_coming_soon_phases()',
  'rejected: nothing'
);

set local request.jwt.claims = '{"sub": "00000000-0000-0000-0000-000000009299"}';
select is_empty(
  'select * from public.get_coming_soon_phases()',
  'unregistered: nothing'
);

reset role;
select * from finish();
rollback;
