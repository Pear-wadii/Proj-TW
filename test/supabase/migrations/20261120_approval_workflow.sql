-- FDMS: Flow อนุมัติเอกสาร + แก้ปัญหาเวอร์ชันไม่เปลี่ยน
-- รันครั้งเดียวใน Supabase Dashboard → SQL Editor (รันซ้ำได้ ไม่ทำให้ข้อมูลเสีย)

-- 1) สถานะการอนุมัติของเอกสาร (ข้อมูลเดิมทั้งหมด = อนุมัติแล้ว)
alter table documents add column if not exists status text not null default 'approved';
alter table documents add column if not exists pending_changes jsonb;
alter table documents add column if not exists review jsonb;
alter table documents add column if not exists created_by text;
alter table documents add column if not exists updated_at timestamptz default now();

-- 2) สถานะการอนุมัติของแต่ละเวอร์ชันไฟล์
alter table document_versions add column if not exists status text not null default 'approved';
alter table document_versions add column if not exists reviewed_by text;
alter table document_versions add column if not exists reviewed_at timestamptz;
alter table document_versions add column if not exists review_note text default '';

-- 3) สาเหตุที่อัปโหลดเวอร์ชันใหม่แล้วเวอร์ชันไม่เปลี่ยน: ถ้ามี unique บน document_id อย่างเดียว
--    เอกสารหนึ่งฉบับจะมีได้แค่ 1 เวอร์ชัน → ลบ constraint/index นั้นออก
do $$
declare r record;
begin
  for r in
    select con.conname
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = con.conkey[1]
    where c.relname = 'document_versions' and con.contype in ('u', 'p')
      and array_length(con.conkey, 1) = 1 and a.attname = 'document_id'
  loop
    execute format('alter table document_versions drop constraint %I', r.conname);
  end loop;
  for r in
    select i.relname
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    join pg_class c on c.oid = x.indrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = x.indkey[0]
    where c.relname = 'document_versions' and x.indisunique and not x.indisprimary
      and x.indnatts = 1 and a.attname = 'document_id'
  loop
    execute format('drop index if exists %I', r.relname);
  end loop;
end $$;

-- 4) สิทธิ์ตามบทบาทจริง: พนักงานอัปโหลด/แก้ไขแล้วส่งอนุมัติ, หัวหน้าอนุมัติ, Admin ดูเอกสารได้อย่างเดียว
--    (รองรับทั้งคอลัมน์ permissions แบบ jsonb และ text[])
do $$
declare t text;
begin
  select data_type into t from information_schema.columns where table_name = 'roles' and column_name = 'permissions';
  if t = 'jsonb' then
    update roles set permissions = permissions || '["documents.submit"]'::jsonb
      where id = 'operator' and not permissions ? 'documents.submit';
    update roles set permissions = permissions || '["documents.submit", "documents.approve"]'::jsonb
      where id = 'manager' and not permissions ? 'documents.approve';
    update roles set locked = true,
      permissions = '["dashboard.view","documents.view","categories.manage","users.manage","positions.manage","access.manage","logs.view","reports.view","settings.manage"]'::jsonb
      where id = 'admin';
  else
    update roles set permissions = permissions || array['documents.submit']
      where id = 'operator' and not ('documents.submit' = any(permissions));
    update roles set permissions = permissions || array['documents.submit', 'documents.approve']
      where id = 'manager' and not ('documents.approve' = any(permissions));
    update roles set locked = true,
      permissions = array['dashboard.view','documents.view','categories.manage','users.manage','positions.manage','access.manage','logs.view','reports.view','settings.manage']
      where id = 'admin';
  end if;
end $$;

-- 5) Storage bucket "documents" ต้องรับไฟล์ PDF / Word / Excel ไม่เกิน 10 MB
update storage.buckets
set file_size_limit = 10485760,
    allowed_mime_types = array[
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
where id = 'documents';

-- 6) โครงสร้างบทบาทตามความเป็นจริง: ผู้บริหาร → หัวหน้าแผนก (+ รองหัวหน้า) → พนักงาน · ผู้ดูแลระบบ (ฝ่ายไอที) แยกต่างหาก
alter table users add column if not exists pending_role jsonb; -- คำขอแต่งตั้งที่รอผู้บริหารอนุมัติ

do $$
declare t text;
begin
  select data_type into t from information_schema.columns where table_name = 'roles' and column_name = 'permissions';
  if not exists (select 1 from roles where id = 'executive') then
    if t = 'jsonb' then
      insert into roles (id, name, description, locked, permissions) values ('executive', 'ผู้บริหาร (Executive)',
        'ดูภาพรวมและรายงาน อนุมัติการแต่งตั้งหัวหน้า และอนุมัติเอกสารแทนแผนกที่ยังไม่มีหัวหน้า', false,
        '["dashboard.view","documents.view","documents.approve","users.approve","logs.view","reports.view"]'::jsonb);
    else
      insert into roles (id, name, description, locked, permissions) values ('executive', 'ผู้บริหาร (Executive)',
        'ดูภาพรวมและรายงาน อนุมัติการแต่งตั้งหัวหน้า และอนุมัติเอกสารแทนแผนกที่ยังไม่มีหัวหน้า', false,
        array['dashboard.view','documents.view','documents.approve','users.approve','logs.view','reports.view']);
    end if;
  end if;
end $$;

-- ตำแหน่ง "ผู้บริหาร (CEO)" เดิมเป็นบทบาทหัวหน้า → เปลี่ยนเป็นบทบาทผู้บริหาร
update positions set role_id = 'executive' where name like 'ผู้บริหาร%' and role_id = 'manager';
update users u set role_id = 'executive' from positions p where u.position_id = p.id and p.role_id = 'executive';

-- 7) รหัสผ่าน: เลิกใช้รหัสผ่านลัด (1234 / admin123) แล้ว ทุกบัญชีเข้าระบบด้วยรหัสผ่านจริงเท่านั้น
alter table users add column if not exists must_change_password boolean not null default false;

-- รหัสผ่านทดสอบเดาง่าย → ทุกบัญชีต้องตั้งรหัสผ่านใหม่เองตอนเข้าระบบครั้งถัดไป
update users set must_change_password = true;

-- บัญชี admin เดิมเข้าได้ผ่านรหัสผ่านลัดเท่านั้น (รหัสจริงไม่ใช่ admin123)
-- ►► แก้ข้อความ 'ใส่รหัสผ่านชั่วคราวที่นี่' ในบรรทัดด้านล่างเป็นรหัสผ่านชั่วคราว (อย่างน้อย 8 ตัวอักษร) ก่อนกด Run ◄◄
--    ถ้าไม่แก้ ส่วนนี้จะถูกข้ามไป และรหัสผ่าน admin จะยังเป็นแบบเดิม
do $$
declare temp_password text := 'ใส่รหัสผ่านชั่วคราวที่นี่';
begin
  if temp_password = 'ใส่รหัสผ่านชั่วคราวที่นี่' or length(temp_password) < 8 then
    raise notice 'ข้ามการตั้งรหัสผ่าน admin (ยังไม่ได้แก้รหัสผ่านชั่วคราว)';
  else
    update users set password_hash = extensions.crypt(temp_password, extensions.gen_salt('bf', 10)), must_change_password = true
      where username = 'admin';
  end if;
end $$;

-- 8) เก็บถาวรแทนการลบเอกสาร และคำขอเพิ่มสิทธิ์หมวดหมู่ที่รอหัวหน้าแผนกเจ้าของหมวดหมู่อนุมัติ
alter table documents add column if not exists archive jsonb;
alter table categories add column if not exists pending_access jsonb not null default '[]'::jsonb;

-- 9) หมวดหมู่ "เอกสารลับ": ผู้ดูแลระบบไม่เห็นแม้รายการเอกสาร (การเงิน/เงินเดือน/บุคคล/สูตรผลิต)
alter table categories add column if not exists confidential boolean not null default false;
update categories set confidential = true
  where name ilike '%การเงิน%' or name ilike '%บัญชี%' or name ilike '%บุคคล%' or name ilike '%เงินเดือน%'
     or name ilike '%วิจัย%' or name ilike '%R&D%' or name ilike '%สูตร%' or name ilike '%OEM%';
-- ตรวจรายการที่ถูกติดป้าย แล้วเพิ่ม/ลดเองได้ที่เมนู หมวดหมู่เอกสาร:  select name, confidential from categories;

-- 10) คำขอสร้างแผนก: ผู้ดูแลระบบขอ → ผู้บริหารอนุมัติ แล้วระบบสร้างแผนก ตำแหน่ง หมวดหมู่ และสิทธิ์ข้ามแผนก
create table if not exists department_requests (
  id text primary key,
  name text not null,
  status text not null default 'pending',   -- pending | approved | rejected
  requested_by text,
  requested_at timestamptz default now(),
  reviewed_by text,
  reviewed_at timestamptz,
  review_note text default '',
  data jsonb not null default '{}'::jsonb   -- ตำแหน่งหัวหน้า/พนักงาน หัวหน้า สิทธิ์ข้ามแผนก
);
-- หมายเหตุ: ตารางนี้ทำงานแบบเดียวกับตารางอื่น (ใช้คีย์ anon) ถ้าตารางอื่นเปิด RLS ไว้ ต้องเพิ่ม policy ให้ตารางนี้ด้วย

-- 11) สิทธิ์เอกสารข้ามแผนกที่รอผู้บริหารอนุมัติ
alter table documents add column if not exists pending_share jsonb;
