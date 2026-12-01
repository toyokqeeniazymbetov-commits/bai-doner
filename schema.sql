-- Схема базы данных BAI DONER. Выполните целиком в Supabase: SQL Editor → New query → Run.

create table if not exists categories (
  id bigint generated always as identity primary key,
  name text not null,
  emoji text not null default '🍽️',
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists products (
  id bigint generated always as identity primary key,
  category_id bigint not null references categories(id) on delete restrict,
  name text not null,
  description text not null default '',
  price int not null check (price >= 0),
  image_url text,
  available boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists products_category_idx on products(category_id);

create table if not exists orders (
  id bigint generated always as identity primary key,
  customer_name text not null,
  phone text not null,
  delivery_type text not null check (delivery_type in ('delivery','pickup')),
  address text not null default '',
  comment text not null default '',
  items jsonb not null,
  subtotal int not null,
  delivery_fee int not null default 0,
  total int not null,
  status text not null default 'new'
    check (status in ('new','accepted','preparing','delivering','done','rejected')),
  status_log jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists orders_created_idx on orders(created_at desc);
create index if not exists orders_status_idx on orders(status);

create table if not exists settings (
  id int primary key check (id = 1),
  name text not null default 'Bai Doner',
  phone text not null default '',
  address text not null default '',
  work_hours text not null default '',
  delivery_enabled boolean not null default true,
  pickup_enabled boolean not null default true,
  delivery_fee int not null default 0,
  updated_at timestamptz not null default now()
);

insert into settings (id, name, phone)
values (1, 'Bai Doner', '+7 747 898 24 48')
on conflict (id) do nothing;

-- ЗАЩИТА: включаем Row Level Security и не создаём ни одной политики.
-- Тогда публичный ключ (anon) не может ни читать, ни менять таблицы напрямую.
-- Доступ есть только у серверных функций Vercel через service_role ключ.
alter table categories enable row level security;
alter table products   enable row level security;
alter table orders     enable row level security;
alter table settings   enable row level security;

-- Хранилище для фото блюд. Бакет публичный только на чтение (чтобы картинки
-- показывались на сайте); загружать файлы может лишь сервер.
insert into storage.buckets (id, name, public)
values ('photos', 'photos', true)
on conflict (id) do nothing;
