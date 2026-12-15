const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { ADMIN_EMAIL, ADMIN_PASSWORD, isProd } = require('./config');
const { isCurrent } = require('./lib/roadPath');
const { routeSides } = require('./lib/roadSide');

const pool = new Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL, ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined }
    : {
        host: process.env.PG_HOST || 'localhost', port: Number(process.env.PG_PORT || 5432),
        database: process.env.PG_DATABASE || 'kangaroopostiapp',
        user: process.env.PG_USER || 'postgres', password: process.env.PG_PASSWORD || 'postgres',
      }
);

const q = (text, params) => pool.query(text, params);
const one  = async (text, params) => (await q(text, params)).rows[0] || null;
const many = async (text, params) => (await q(text, params)).rows;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','route_owner','rider')),
  city          TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  owner_id      INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS routes (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  owner_id     INTEGER,
  rider_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started','ongoing','paused','completed')),
  started_at   TIMESTAMPTZ,
  paused_at    TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stops (
  id               SERIAL PRIMARY KEY,
  route_id         INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  order_num        INTEGER NOT NULL DEFAULT 0,
  address          TEXT,
  lat              DOUBLE PRECISION NOT NULL,
  lng              DOUBLE PRECISION NOT NULL,
  type             TEXT NOT NULL DEFAULT 'mailbox',
  delivered        BOOLEAN NOT NULL DEFAULT false,
  delivered_at     TIMESTAMPTZ,
  delivered_method TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS location_pings (
  id          SERIAL PRIMARY KEY,
  route_id    INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  rider_id    INTEGER,
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_routes_owner ON routes(owner_id);
CREATE INDEX IF NOT EXISTS idx_routes_rider ON routes(rider_id);
CREATE INDEX IF NOT EXISTS idx_stops_route  ON stops(route_id);

-- the road-following line for a route (one encoded polyline per leg between two stops), computed by the browser
ALTER TABLE routes ADD COLUMN IF NOT EXISTS road_path JSONB;

-- a route owner who may also sign in as a rider (admin gives them the Rider role as well)
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_ride BOOLEAN NOT NULL DEFAULT false;

-- missed-delivery complaints a route owner sends to one of their riders
CREATE TABLE IF NOT EXISTS complaints (
  id          SERIAL PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rider_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_complaints_owner ON complaints(owner_id);
CREATE INDEX IF NOT EXISTS idx_complaints_rider ON complaints(rider_id);
-- open -> accepted (rider took it on) -> resolved (rider marked it done)
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_status_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_status_check CHECK (status IN ('open','accepted','resolved'));

-- where a route is: region (e.g. Satakunta) -> city (e.g. Rauma) -> route. Names are unique ignoring case.
CREATE TABLE IF NOT EXISTS regions (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_regions_name ON regions (lower(name));
CREATE TABLE IF NOT EXISTS cities (
  id         SERIAL PRIMARY KEY,
  region_id  INTEGER NOT NULL REFERENCES regions(id) ON DELETE RESTRICT,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cities_name ON cities (region_id, lower(name));
-- first run only: the area the existing routes are in
INSERT INTO regions (name) SELECT 'Satakunta' WHERE NOT EXISTS (SELECT 1 FROM regions);
INSERT INTO cities (region_id, name) SELECT id, 'Rauma' FROM regions WHERE name = 'Satakunta' AND NOT EXISTS (SELECT 1 FROM cities);

-- one-off data changes, each applied once (by name), so an admin's later rename or delete under Areas sticks
CREATE TABLE IF NOT EXISTS data_seeds (
  name       TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- KAN-36: Eurajoki and Lappi next to Rauma in Satakunta (skips a name the region already has)
WITH seed AS (INSERT INTO data_seeds (name) VALUES ('kan-36-cities') ON CONFLICT DO NOTHING RETURNING name)
INSERT INTO cities (region_id, name)
  SELECT rg.id, c.name FROM seed, regions rg, (VALUES ('Eurajoki'), ('Lappi')) AS c(name)
  WHERE rg.name = 'Satakunta'
    AND NOT EXISTS (SELECT 1 FROM cities x WHERE x.region_id = rg.id AND lower(x.name) = lower(c.name));

-- every route is in one city; created_by is who made it (today the owner, later also an admin or super user)
ALTER TABLE routes ADD COLUMN IF NOT EXISTS city_id    INTEGER REFERENCES cities(id) ON DELETE RESTRICT;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id)  ON DELETE SET NULL;
UPDATE routes SET city_id = (SELECT id FROM cities ORDER BY id LIMIT 1) WHERE city_id IS NULL;
UPDATE routes SET created_by = owner_id WHERE created_by IS NULL AND owner_id IN (SELECT id FROM users);
ALTER TABLE routes ALTER COLUMN city_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_routes_city ON routes(city_id);

-- KAN-38: delivery runs. Each start of a route is one run; route, owner, city and rider are copied (no foreign keys),
-- so a run outlives the route or the people. A finished run is never changed (triggers below). Kept 1 year (cleanUp).
-- The delivery window is Tue 18:00 to Thu 23:00 Finnish time in the ISO week of the given time.
CREATE OR REPLACE FUNCTION kd_window_start(ts TIMESTAMPTZ) RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS
  $$ SELECT (date_trunc('week', ts AT TIME ZONE 'Europe/Helsinki') + interval '1 day 18 hours') AT TIME ZONE 'Europe/Helsinki' $$;
CREATE OR REPLACE FUNCTION kd_window_end(ts TIMESTAMPTZ) RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS
  $$ SELECT (date_trunc('week', ts AT TIME ZONE 'Europe/Helsinki') + interval '3 days 23 hours') AT TIME ZONE 'Europe/Helsinki' $$;
CREATE TABLE IF NOT EXISTS runs (
  id             SERIAL PRIMARY KEY,
  route_id       INTEGER NOT NULL,
  route_name     TEXT NOT NULL,
  owner_id       INTEGER,
  owner_name     TEXT,
  city_id        INTEGER,
  city_name      TEXT,
  rider_id       INTEGER NOT NULL,              -- who started it; stays credited even if the route is reassigned
  rider_name     TEXT NOT NULL,
  iso_year       INTEGER NOT NULL,
  iso_week       INTEGER NOT NULL,
  window_start   TIMESTAMPTZ NOT NULL,
  window_end     TIMESTAMPTZ NOT NULL,
  outside_window BOOLEAN NOT NULL,
  attempt        INTEGER NOT NULL,              -- 1, 2, ... per route and ISO week; only the last one is reported
  started_at     TIMESTAMPTZ NOT NULL,
  finished_at    TIMESTAMPTZ,                   -- also when it was ended (ended_by_*)
  outcome        TEXT,                          -- completed (by the rider, or force-ended by an owner/admin)
  ended_by_id    INTEGER,
  ended_by_name  TEXT,
  ended_by_role  TEXT
);
ALTER TABLE runs DROP CONSTRAINT IF EXISTS runs_outcome_check;
ALTER TABLE runs ADD CONSTRAINT runs_outcome_check CHECK (outcome IN ('completed'));
CREATE UNIQUE INDEX IF NOT EXISTS ux_runs_attempt ON runs(route_id, iso_year, iso_week, attempt);
CREATE UNIQUE INDEX IF NOT EXISTS ux_runs_open    ON runs(route_id) WHERE finished_at IS NULL;   -- one run in progress per route
CREATE INDEX IF NOT EXISTS idx_runs_week    ON runs(iso_year, iso_week);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at);
CREATE TABLE IF NOT EXISTS run_stops (
  id            SERIAL PRIMARY KEY,
  run_id        INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stop_id       INTEGER NOT NULL,
  order_num     INTEGER NOT NULL,
  address       TEXT,
  type          TEXT NOT NULL,
  delivered     BOOLEAN NOT NULL DEFAULT false,
  delivered_at  TIMESTAMPTZ,                    -- the phone's time, clamped to started_at .. received_at
  received_at   TIMESTAMPTZ,                    -- server time
  method        TEXT,                           -- auto | manual
  missed        BOOLEAN NOT NULL DEFAULT false,
  missed_at     TIMESTAMPTZ,
  on_time       BOOLEAN NOT NULL DEFAULT false,
  time_adjusted BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (run_id, stop_id)
);
-- pause, resume and reassignment of a run, with who did it
CREATE TABLE IF NOT EXISTS run_events (
  id        SERIAL PRIMARY KEY,
  run_id    INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  type      TEXT NOT NULL CHECK (type IN ('paused','resumed','reassigned')),
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_id     INTEGER,
  by_name   TEXT,
  by_role   TEXT,
  details   JSONB
);
CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id);
-- append-only: a finished run, its stops and its events can't be changed (deleting, for retention, still works)
CREATE OR REPLACE FUNCTION kd_run_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'runs' THEN
    IF OLD.finished_at IS NOT NULL THEN RAISE EXCEPTION 'RUN_FINISHED: a finished delivery run cannot be changed'; END IF;
  ELSIF EXISTS (SELECT 1 FROM runs WHERE id = NEW.run_id AND finished_at IS NOT NULL) THEN
    RAISE EXCEPTION 'RUN_FINISHED: a finished delivery run cannot be changed';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_runs_frozen ON runs;
CREATE TRIGGER trg_runs_frozen BEFORE UPDATE ON runs FOR EACH ROW EXECUTE FUNCTION kd_run_frozen();
DROP TRIGGER IF EXISTS trg_run_stops_frozen ON run_stops;
CREATE TRIGGER trg_run_stops_frozen BEFORE INSERT OR UPDATE ON run_stops FOR EACH ROW EXECUTE FUNCTION kd_run_frozen();
DROP TRIGGER IF EXISTS trg_run_events_frozen ON run_events;
CREATE TRIGGER trg_run_events_frozen BEFORE INSERT OR UPDATE ON run_events FOR EACH ROW EXECUTE FUNCTION kd_run_frozen();
-- KAN-55: order_mode is the mode now (the rider can switch during the run); any_order is set once the run was ever in
-- any order mode (reports show "Any order"). Added before run_attempts: the view's r.* takes only the columns that exist
-- when it is created.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS order_mode TEXT NOT NULL DEFAULT 'saved';
ALTER TABLE runs ADD COLUMN IF NOT EXISTS any_order  BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE runs DROP CONSTRAINT IF EXISTS runs_order_mode_check;
ALTER TABLE runs ADD CONSTRAINT runs_order_mode_check CHECK (order_mode IN ('saved','any'));
-- KAN-69: a route's prices (euros per delivery week), set by its owner. A run keeps the delivery price it started with,
-- so changing the price later doesn't change weeks already delivered. Added before run_attempts (see above).
ALTER TABLE routes ADD COLUMN IF NOT EXISTS delivery_price NUMERIC(10,2);
ALTER TABLE routes ADD COLUMN IF NOT EXISTS sorting_price  NUMERIC(10,2);
ALTER TABLE runs   ADD COLUMN IF NOT EXISTS price          NUMERIC(10,2);
-- for reports: "Attempt N of N"; earlier attempts in the same week are superseded (kept, not reported)
DROP VIEW IF EXISTS run_attempts;
CREATE VIEW run_attempts AS
  SELECT r.*, MAX(r.attempt) OVER w AS attempt_count, r.attempt < MAX(r.attempt) OVER w AS superseded
  FROM runs r WINDOW w AS (PARTITION BY r.route_id, r.iso_year, r.iso_week);
-- GPS pings belong to a run, so they go with it
ALTER TABLE location_pings ADD COLUMN IF NOT EXISTS run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_pings_run      ON location_pings(run_id);
CREATE INDEX IF NOT EXISTS idx_pings_recorded ON location_pings(recorded_at);
-- once: routes already in progress when runs were introduced get their run, so their delivery isn't lost
WITH seed AS (INSERT INTO data_seeds (name) VALUES ('kan-38-open-runs') ON CONFLICT DO NOTHING RETURNING name),
open AS (
  INSERT INTO runs (route_id, route_name, owner_id, owner_name, city_id, city_name, rider_id, rider_name, iso_year, iso_week,
                    window_start, window_end, outside_window, attempt, started_at)
  SELECT r.id, r.name, r.owner_id, ow.name, r.city_id, ci.name, r.rider_id, rd.name,
         EXTRACT(isoyear FROM r.started_at AT TIME ZONE 'Europe/Helsinki'), EXTRACT(week FROM r.started_at AT TIME ZONE 'Europe/Helsinki'),
         kd_window_start(r.started_at), kd_window_end(r.started_at),
         NOT (r.started_at BETWEEN kd_window_start(r.started_at) AND kd_window_end(r.started_at)), 1, r.started_at
  FROM seed, routes r JOIN users rd ON rd.id = r.rider_id LEFT JOIN users ow ON ow.id = r.owner_id LEFT JOIN cities ci ON ci.id = r.city_id
  WHERE r.status IN ('ongoing','paused') AND r.started_at IS NOT NULL
  RETURNING id, route_id, window_start, window_end, outside_window, started_at)
INSERT INTO run_stops (run_id, stop_id, order_num, address, type, delivered, delivered_at, received_at, method, on_time)
  SELECT o.id, s.id, s.order_num, s.address, s.type, s.delivered, s.delivered_at, s.delivered_at, s.delivered_method,
         s.delivered AND NOT o.outside_window AND s.delivered_at BETWEEN o.window_start AND o.window_end
  FROM open o JOIN stops s ON s.route_id = o.route_id;

-- KAN-39: a complaint is about one route in one delivery week. The rider is filled in from that week's run (the run is
-- empty when the route was not run). Route and city names are copied, like on runs, so reports survive a deleted route.
-- Complaints filed before this have no route ("unknown" in reports). Deleting one marks it withdrawn, with who and when.
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS route_id          INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS route_name        TEXT;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS city_id           INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS city_name         TEXT;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS iso_year          INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS iso_week          INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS run_id            INTEGER REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS stop_id           INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS withdrawn_at      TIMESTAMPTZ;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS withdrawn_by_id   INTEGER;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS withdrawn_by_name TEXT;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS withdrawn_by_role TEXT;
ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_status_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_status_check CHECK (status IN ('open','accepted','resolved','withdrawn'));
CREATE INDEX IF NOT EXISTS idx_complaints_week ON complaints(iso_year, iso_week);

-- KAN-55: delivering in any order. side_bearing: the compass bearing from the road to the mailbox (lib/roadSide.js),
-- worked out from the saved road path, or set by the owner (side_manual, kept when the path is worked out again).
-- NULL = no side: the box is marked whichever way the rider goes. The runs columns are added above, before run_attempts.
ALTER TABLE stops ADD COLUMN IF NOT EXISTS side_bearing DOUBLE PRECISION;
ALTER TABLE stops ADD COLUMN IF NOT EXISTS side_manual  BOOLEAN NOT NULL DEFAULT false;

-- KAN-67: weekly insert lists. A route owner photographs a route's insert paper; Claude reads it into a draft, the
-- owner checks it and publishes it for the route's delivery week. One published list per route and week. Route name and
-- code are copied, like on runs. The photo is kept until the week's window has closed (cleanUp), the list 1 year.
CREATE OR REPLACE FUNCTION kd_week_window_end(y INTEGER, w INTEGER) RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS
  $$ SELECT kd_window_end((to_date(y || '-' || w, 'IYYY-IW') + interval '12 hours') AT TIME ZONE 'Europe/Helsinki') $$;
-- KAN-72: the window start of an ISO week, and of the latest window that has opened (this week's from Tue 18:00, else last week's)
CREATE OR REPLACE FUNCTION kd_week_window_start(y INTEGER, w INTEGER) RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS
  $$ SELECT kd_window_start((to_date(y || '-' || w, 'IYYY-IW') + interval '12 hours') AT TIME ZONE 'Europe/Helsinki') $$;
CREATE OR REPLACE FUNCTION kd_last_window_start() RETURNS TIMESTAMPTZ LANGUAGE sql STABLE AS
  $$ SELECT CASE WHEN now() >= kd_window_start(now()) THEN kd_window_start(now()) ELSE kd_window_start(now() - interval '7 days') END $$;
CREATE TABLE IF NOT EXISTS insert_lists (
  id                SERIAL PRIMARY KEY,
  route_id          INTEGER REFERENCES routes(id) ON DELETE SET NULL,   -- null: not matched to a route yet (draft)
  owner_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_name        TEXT,
  route_code        TEXT,                                               -- as read from the paper, e.g. 28-26606
  iso_year          INTEGER NOT NULL,
  iso_week          INTEGER NOT NULL,
  distribution_date DATE,
  recipient_name    TEXT,
  recipient_address TEXT,
  employee_no       TEXT,
  area_class        TEXT,
  total_products    INTEGER,                                            -- "Yhteensä tuotteita", to check the rows read
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  photo             BYTEA,
  photo_type        TEXT,
  photo_deleted_at  TIMESTAMPTZ,
  created_by        INTEGER,
  published_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_insert_lists_published ON insert_lists(route_id, iso_year, iso_week) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS idx_insert_lists_owner ON insert_lists(owner_id);
CREATE INDEX IF NOT EXISTS idx_insert_lists_week  ON insert_lists(iso_year, iso_week);
CREATE TABLE IF NOT EXISTS insert_items (
  id           SERIAL PRIMARY KEY,
  list_id      INTEGER NOT NULL REFERENCES insert_lists(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  product      TEXT NOT NULL,
  weight_g     INTEGER,
  pcs          INTEGER,
  full_bundles INTEGER,
  single_pcs   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_insert_items_list ON insert_items(list_id);
-- every paper read with Claude, for the monthly limit per owner and the admin's cost log (no foreign keys: kept as a log)
CREATE TABLE IF NOT EXISTS insert_usage (
  id            SERIAL PRIMARY KEY,
  owner_id      INTEGER NOT NULL,
  route_id      INTEGER,
  list_id       INTEGER,
  at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      NUMERIC(10,5) NOT NULL DEFAULT 0,
  ok            BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_insert_usage_owner ON insert_usage(owner_id, at);

-- KAN-68: sorters. A sorter sorts a route's papers and inserts; the rider then collects the bundle. A sorter account is
-- created by a route owner (role 'sorter', owner_id); a rider or the owner themselves can also have the Sorter role
-- (can_sort) and sign in choosing Sorting. The owner assigns sorters to routes. Each route has one sorting per delivery
-- week: started with an expected ready time (eta), then ready. Every change is kept as an event (sorting history).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','route_owner','rider','sorter'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_sort BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS route_sorters (
  route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (route_id, user_id)
);
CREATE TABLE IF NOT EXISTS sortings (
  id              SERIAL PRIMARY KEY,
  route_id        INTEGER REFERENCES routes(id) ON DELETE SET NULL,
  route_name      TEXT NOT NULL,
  owner_id        INTEGER,
  iso_year        INTEGER NOT NULL,
  iso_week        INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'sorting' CHECK (status IN ('sorting','ready')),
  eta             TIMESTAMPTZ,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_by_id   INTEGER,
  started_by_name TEXT,
  ready_at        TIMESTAMPTZ,
  sorted_by_id    INTEGER,
  sorted_by_name  TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_sortings_week ON sortings(route_id, iso_year, iso_week);
CREATE INDEX IF NOT EXISTS idx_sortings_owner ON sortings(owner_id, iso_year, iso_week);
CREATE TABLE IF NOT EXISTS sorting_events (
  id         SERIAL PRIMARY KEY,
  sorting_id INTEGER NOT NULL REFERENCES sortings(id) ON DELETE CASCADE,
  type       TEXT NOT NULL CHECK (type IN ('started','eta','ready','undone')),
  at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  by_id      INTEGER,
  by_name    TEXT,
  eta        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_sorting_events_sorting ON sorting_events(sorting_id);

-- KAN-69: monthly payouts of riders and sorters, from the routes they delivered (runs) and sorted (sortings) from
-- December 2026. A sorting keeps the sorting price it was sorted at, like a run. The owner adds adjustment lines and
-- marks a person's month paid: the month's lines and total are then kept as they were (lines), and nothing changes.
ALTER TABLE sortings ADD COLUMN IF NOT EXISTS price NUMERIC(10,2);
CREATE TABLE IF NOT EXISTS payout_adjustments (
  id              SERIAL PRIMARY KEY,
  owner_id        INTEGER NOT NULL,
  user_id         INTEGER NOT NULL,
  user_name       TEXT NOT NULL,
  year            INTEGER NOT NULL,
  month           INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount          NUMERIC(10,2) NOT NULL,
  note            TEXT NOT NULL,
  created_by_id   INTEGER,
  created_by_name TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payout_adjustments ON payout_adjustments(owner_id, year, month);
CREATE TABLE IF NOT EXISTS payout_months (
  owner_id     INTEGER NOT NULL,
  user_id      INTEGER NOT NULL,
  year         INTEGER NOT NULL,
  month        INTEGER NOT NULL,
  user_name    TEXT NOT NULL,
  total        NUMERIC(10,2) NOT NULL,
  lines        JSONB NOT NULL,
  paid_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_by_id   INTEGER,
  paid_by_name TEXT,
  PRIMARY KEY (owner_id, user_id, year, month)
);
`;

async function init() {
  await q(SCHEMA);
  console.log('✅ Database schema ready');
  // KAN-55, once: the sides of the boxes on routes that already have a road path (new paths work them out when saved)
  if ((await q("INSERT INTO data_seeds (name) VALUES ('kan-55-box-sides') ON CONFLICT DO NOTHING")).rowCount) {
    for (const { id } of await many('SELECT id FROM routes WHERE road_path IS NOT NULL')) await queries.refreshSides(id);
  }
  const admin = await one('SELECT id FROM users WHERE email = $1', [ADMIN_EMAIL]);
  if (!admin) {
    if (!ADMIN_PASSWORD) throw new Error('No admin account exists yet: set ADMIN_EMAIL and ADMIN_PASSWORD to create the first admin');
    await q(
      `INSERT INTO users (name, email, password_hash, role, city) VALUES ($1,$2,$3,'admin','HQ')`,
      ['Admin', ADMIN_EMAIL, bcrypt.hashSync(ADMIN_PASSWORD, 10)]
    );
    console.log(isProd ? `✅ Seed: created admin ${ADMIN_EMAIL}` : `✅ Seed: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD} (development only)`);
  }
}

// users without password_hash
const SAFE_USER = 'id, name, email, role, city, phone, owner_id, can_ride, can_sort, created_at';

const ROUTE_SELECT = `
  SELECT r.id, r.name, r.owner_id, r.rider_id, r.status, r.started_at, r.paused_at, r.completed_at, r.created_at,
         r.city_id, r.created_by, ci.name AS city_name, ci.region_id, rg.name AS region_name,
         r.delivery_price::float8 AS delivery_price, r.sorting_price::float8 AS sorting_price,
         rd.name AS rider_name, ow.name AS owner_name,
         (SELECT COUNT(*)::int FROM stops s WHERE s.route_id = r.id)                 AS stop_count,
         (SELECT COUNT(*)::int FROM stops s WHERE s.route_id = r.id AND s.delivered) AS delivered_count,
         (SELECT x.order_mode FROM runs x WHERE x.route_id = r.id AND x.finished_at IS NULL) AS order_mode,
         (SELECT COALESCE(array_agg(rs.user_id ORDER BY rs.user_id), '{}') FROM route_sorters rs WHERE rs.route_id = r.id) AS sorter_ids,
         -- KAN-72: completed before the latest delivery window opened and no insert list published for that week:
         -- shown as "Insert not available" (the stored status stays completed)
         (r.status = 'completed' AND (r.completed_at IS NULL OR r.completed_at < kd_last_window_start()) AND NOT EXISTS (
           SELECT 1 FROM insert_lists il WHERE il.route_id = r.id AND il.status = 'published'
             AND il.iso_year = EXTRACT(isoyear FROM kd_last_window_start() AT TIME ZONE 'Europe/Helsinki')::int
             AND il.iso_week = EXTRACT(week    FROM kd_last_window_start() AT TIME ZONE 'Europe/Helsinki')::int)) AS no_inserts
  FROM routes r
  LEFT JOIN users rd ON rd.id = r.rider_id
  LEFT JOIN users ow ON ow.id = r.owner_id
  LEFT JOIN cities ci ON ci.id = r.city_id
  LEFT JOIN regions rg ON rg.id = ci.region_id`;

// KAN-67: insert lists without the photo bytes. photo_until: when the photo is deleted (the week's window closes).
const INSERT_LIST_SELECT = `
  SELECT l.id, l.route_id, l.owner_id, ow.name AS owner_name, COALESCE(r.name, l.route_name) AS route_name, l.route_code,
         l.iso_year, l.iso_week, to_char(l.distribution_date, 'YYYY-MM-DD') AS distribution_date, l.recipient_name,
         l.recipient_address, l.employee_no, l.area_class, l.total_products, l.status, l.photo IS NOT NULL AS has_photo,
         l.photo_deleted_at, kd_week_window_end(l.iso_year, l.iso_week) AS photo_until, l.published_at, l.created_at,
         (SELECT COUNT(*)::int FROM insert_items i WHERE i.list_id = l.id) AS item_count
  FROM insert_lists l
  LEFT JOIN routes r ON r.id = l.route_id
  LEFT JOIN users ow ON ow.id = l.owner_id`;

const COMPLAINT_SELECT = `
  SELECT c.*, rd.name AS rider_name, ow.name AS owner_name
  FROM complaints c
  LEFT JOIN users rd ON rd.id = c.rider_id
  LEFT JOIN users ow ON ow.id = c.owner_id`;

// KAN-68: a route's sorting in a delivery week
const SORTING_SELECT = `
  SELECT s.id, s.route_id, s.route_name, s.owner_id, s.iso_year, s.iso_week, s.status, s.eta, s.started_at, s.started_by_name,
         s.ready_at, s.sorted_by_name
  FROM sortings s`;

const queries = {
  // ── Users ────────────────────────────────────────────────────────────────
  getUserByEmail: (email) => one('SELECT * FROM users WHERE email = $1', [email]),
  getUserById:    (id)    => one(`SELECT ${SAFE_USER} FROM users WHERE id = $1`, [Number(id)]),
  getRawUserById: (id)    => one('SELECT * FROM users WHERE id = $1', [Number(id)]),

  getAllOwners: () => many(`
    SELECT ${SAFE_USER},
           (SELECT COUNT(*)::int FROM users r  WHERE r.role = 'rider' AND r.owner_id = u.id) AS rider_count,
           (SELECT COUNT(*)::int FROM users s  WHERE s.role = 'sorter' AND s.owner_id = u.id) AS sorter_count,
           (SELECT COUNT(*)::int FROM routes t WHERE t.owner_id = u.id)                      AS route_count
    FROM users u WHERE u.role = 'route_owner' ORDER BY u.id`),

  getOwnerById: (id) => one(`SELECT ${SAFE_USER} FROM users WHERE id = $1 AND role = 'route_owner'`, [Number(id)]),

  getRidersByOwner: (owner_id) => many(`SELECT ${SAFE_USER} FROM users WHERE role = 'rider' AND owner_id = $1 ORDER BY id`, [Number(owner_id)]),

  countRidersByOwner: async (owner_id) =>
    (await one(`SELECT COUNT(*)::int AS n FROM users WHERE role = 'rider' AND owner_id = $1`, [Number(owner_id)])).n,

  getAllRiders: () => many(`SELECT ${SAFE_USER} FROM users WHERE role = 'rider' ORDER BY id`),

  // KAN-68: everyone who sorts for a route owner: their sorter accounts, their riders with the Sorter role, and the owner
  // themselves when they have it. kind: 'sorter' | 'rider' | 'owner'.
  getSortersByOwner: (owner_id) => many(`
    SELECT ${SAFE_USER}, CASE WHEN role = 'route_owner' THEN 'owner' ELSE role END AS kind FROM users
    WHERE owner_id = $1 AND (role = 'sorter' OR (role = 'rider' AND can_sort)) OR (role = 'route_owner' AND can_sort AND id = $1)
    ORDER BY role = 'route_owner' DESC, name, id`, [Number(owner_id)]),

  // admin: every sorter, with their route owner
  getAllSorters: () => many(`
    SELECT u.id, u.name, u.email, u.role, u.phone, u.owner_id, u.can_sort, u.created_at,
           CASE WHEN u.role = 'route_owner' THEN 'owner' ELSE u.role END AS kind, COALESCE(ow.name, u.name) AS owner_name
    FROM users u LEFT JOIN users ow ON ow.id = u.owner_id
    WHERE u.role = 'sorter' OR (u.role IN ('rider','route_owner') AND u.can_sort)
    ORDER BY COALESCE(ow.name, u.name), u.name`),

  countSortersByOwner: async (owner_id) =>
    (await one(`SELECT COUNT(*)::int AS n FROM users WHERE role = 'sorter' AND owner_id = $1`, [Number(owner_id)])).n,

  // KAN-46 riders directory (admin). Everyone who delivers: riders, plus route owners with the Rider role, who ride
  // all their own routes. Riders have no city of their own, so their cities are those of their routes.
  // No email or phone: the report doesn't need them.
  // KAN-43: the delivery weeks a report can show, newest first: the last 52 ISO weeks (Finnish time) whose window has
  // opened. finished = the window (Thu 23:00) has closed.
  getReportWeeks: () => many(`
    SELECT EXTRACT(isoyear FROM w)::int AS iso_year, EXTRACT(week FROM w)::int AS iso_week,
           kd_window_start(w AT TIME ZONE 'Europe/Helsinki') AS window_start,
           kd_window_end(w AT TIME ZONE 'Europe/Helsinki')   AS window_end,
           kd_window_end(w AT TIME ZONE 'Europe/Helsinki') < now() AS finished
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'Europe/Helsinki'),
                         date_trunc('week', now() AT TIME ZONE 'Europe/Helsinki') - interval '52 weeks', interval '-1 week') AS w
    WHERE kd_window_start(w AT TIME ZONE 'Europe/Helsinki') <= now()
    LIMIT 52`),

  // KAN-43: one row per route in a delivery week, with its reported run (the last attempt) and that week's complaints.
  // The routes are those that existed by the end of the window, plus deleted ones that ran (names copied on the run).
  // outcome: completed (by the rider) | force_ended (by an owner or admin) | in_progress | not_run.
  // Complaints: open = open or accepted; withdrawn ones are left out.
  getWeeklyRoutes: (iso_year, iso_week, window_end) => many(`
    WITH rr AS (SELECT * FROM run_attempts WHERE iso_year = $1 AND iso_week = $2 AND NOT superseded),
    base AS (
      SELECT r.id AS route_id, r.name AS route_name, r.owner_id, r.city_id FROM routes r WHERE r.created_at <= $3
      UNION ALL
      SELECT rr.route_id, rr.route_name, rr.owner_id, rr.city_id FROM rr
      WHERE NOT EXISTS (SELECT 1 FROM routes r WHERE r.id = rr.route_id AND r.created_at <= $3))
    SELECT b.route_id, b.route_name, b.owner_id, COALESCE(ow.name, rr.owner_name) AS owner_name,
           b.city_id, COALESCE(ci.name, rr.city_name) AS city_name, rg.id AS region_id, rg.name AS region_name,
           rr.id AS run_id, rr.rider_id, rr.rider_name, rr.started_at, rr.finished_at, rr.ended_by_name,
           COALESCE(rr.outside_window, false) AS outside_window, rr.attempt, rr.attempt_count, COALESCE(rr.any_order, false) AS any_order,
           CASE WHEN rr.id IS NULL THEN 'not_run' WHEN rr.finished_at IS NULL THEN 'in_progress'
                WHEN rr.ended_by_role IN ('route_owner','admin') THEN 'force_ended' ELSE 'completed' END AS outcome,
           st.stops, st.delivered, st.on_time, st.missed, st.time_adjusted, cp.complaints_open, cp.complaints_resolved
    FROM base b
    LEFT JOIN rr ON rr.route_id = b.route_id
    LEFT JOIN users ow ON ow.id = b.owner_id
    LEFT JOIN cities ci ON ci.id = b.city_id
    LEFT JOIN regions rg ON rg.id = ci.region_id
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::int AS stops, COUNT(*) FILTER (WHERE delivered)::int AS delivered,
             COUNT(*) FILTER (WHERE on_time)::int AS on_time, COUNT(*) FILTER (WHERE missed)::int AS missed,
             COUNT(*) FILTER (WHERE time_adjusted)::int AS time_adjusted
      FROM run_stops WHERE run_id = rr.id) st
    CROSS JOIN LATERAL (
      SELECT COUNT(*) FILTER (WHERE status IN ('open','accepted'))::int AS complaints_open,
             COUNT(*) FILTER (WHERE status = 'resolved')::int AS complaints_resolved
      FROM complaints WHERE route_id = b.route_id AND iso_year = $1 AND iso_week = $2) cp
    ORDER BY owner_name, b.route_name`, [Number(iso_year), Number(iso_week), window_end]),

  getOwnerNames: () => many(`SELECT id, name FROM users WHERE role = 'route_owner' ORDER BY name`),

  // KAN-47/44: everyone who delivers (riders, and route owners with the Rider role) with the owner they ride for;
  // owner_id narrows it to one owner's riders
  getRiderNames: (owner_id = null) => many(`
    SELECT u.id, u.name, ow.id AS owner_id, ow.name AS owner_name
    FROM users u JOIN users ow ON ow.id = CASE WHEN u.role = 'rider' THEN u.owner_id ELSE u.id END
    WHERE (u.role = 'rider' OR (u.role = 'route_owner' AND u.can_ride)) AND ($1::int IS NULL OR ow.id = $1)
    ORDER BY u.name`, [owner_id == null ? null : Number(owner_id)]),

  // The current ISO week (Finnish time) and its window, whether or not the window has opened
  getCurrentWeek: () => one(`
    SELECT EXTRACT(isoyear FROM now() AT TIME ZONE 'Europe/Helsinki')::int AS iso_year,
           EXTRACT(week FROM now() AT TIME ZONE 'Europe/Helsinki')::int AS iso_week,
           kd_window_start(now()) AS window_start, kd_window_end(now()) AS window_end, kd_window_end(now()) < now() AS finished`),

  // KAN-47/44/41: the reported runs (the last attempt of a route in a week), newest first, with their stop counts and
  // complaints (withdrawn left out). Weeks are compared as year * 100 + week, e.g. 202647.
  //   from, to   : week keys (inclusive)          owner_id / rider_id : only that owner's routes / that rider's runs
  //   since      : started after this time        before / limit      : one page of a long history
  // Names come from the users table while the person exists, else the copy on the run (a deleted rider keeps their name).
  // not_delivered: the stop numbers not delivered on a finished run, or marked missed (KAN-28).
  getRuns: ({ from = null, to = null, owner_id = null, rider_id = null, since = null, before = null, limit = null } = {}) => many(`
    SELECT r.id AS run_id, r.iso_year, r.iso_week, r.route_id, r.route_name, r.owner_id, COALESCE(ow.name, r.owner_name) AS owner_name,
           r.city_id, COALESCE(ci.name, r.city_name) AS city_name, rg.id AS region_id, rg.name AS region_name,
           r.rider_id, COALESCE(rd.name, r.rider_name) AS rider_name, r.started_at, r.finished_at, r.ended_by_name,
           r.outside_window, r.attempt, r.attempt_count, r.any_order,
           CASE WHEN r.finished_at IS NULL THEN 'in_progress'
                WHEN r.ended_by_role IN ('route_owner','admin') THEN 'force_ended' ELSE 'completed' END AS outcome,
           st.stops, st.delivered, st.on_time, st.missed, st.time_adjusted, st.not_delivered,
           (SELECT COUNT(*)::int FROM complaints c WHERE c.run_id = r.id AND c.status <> 'withdrawn') AS complaints
    FROM run_attempts r
    LEFT JOIN users ow ON ow.id = r.owner_id
    LEFT JOIN users rd ON rd.id = r.rider_id
    LEFT JOIN cities ci ON ci.id = r.city_id
    LEFT JOIN regions rg ON rg.id = ci.region_id
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::int AS stops, COUNT(*) FILTER (WHERE delivered)::int AS delivered,
             COUNT(*) FILTER (WHERE on_time)::int AS on_time, COUNT(*) FILTER (WHERE missed)::int AS missed,
             COUNT(*) FILTER (WHERE time_adjusted)::int AS time_adjusted,
             COALESCE(array_agg(order_num ORDER BY order_num) FILTER (WHERE missed OR (NOT delivered AND r.finished_at IS NOT NULL)), '{}') AS not_delivered
      FROM run_stops WHERE run_id = r.id) st
    WHERE NOT r.superseded
      AND ($1::int IS NULL OR r.iso_year * 100 + r.iso_week >= $1) AND ($2::int IS NULL OR r.iso_year * 100 + r.iso_week <= $2)
      AND ($3::int IS NULL OR r.owner_id = $3) AND ($4::int IS NULL OR r.rider_id = $4)
      AND ($5::timestamptz IS NULL OR r.started_at > $5) AND ($6::timestamptz IS NULL OR r.started_at < $6)
    ORDER BY r.started_at DESC
    LIMIT $7`,
    [from, to, owner_id == null ? null : Number(owner_id), rider_id == null ? null : Number(rider_id), since, before, limit]),

  // KAN-48/45/44: the complaints of a range of weeks, newest first. A complaint belongs to its delivery week, or, when it
  // has none (filed before KAN-39), to the week it was filed in. withdrawn: include withdrawn ones (KAN-48, KAN-45).
  // hours_to_resolve: from filing to resolved.
  getComplaintsInWeeks: ({ from, to, owner_id = null, rider_id = null, withdrawn = false }) => many(`
    SELECT c.id, c.owner_id, ow.name AS owner_name, c.rider_id, rd.name AS rider_name, c.route_id, c.route_name,
           c.city_id, COALESCE(ci.name, c.city_name) AS city_name, rg.id AS region_id, rg.name AS region_name,
           c.address, c.status, c.iso_year, c.iso_week, c.created_at, c.accepted_at, c.resolved_at,
           c.withdrawn_at, c.withdrawn_by_name,
           CASE WHEN c.resolved_at IS NOT NULL THEN (EXTRACT(epoch FROM c.resolved_at - c.created_at) / 3600)::float8 END AS hours_to_resolve
    FROM complaints c
    LEFT JOIN users ow ON ow.id = c.owner_id
    LEFT JOIN users rd ON rd.id = c.rider_id
    LEFT JOIN cities ci ON ci.id = c.city_id
    LEFT JOIN regions rg ON rg.id = ci.region_id
    WHERE COALESCE(c.iso_year * 100 + c.iso_week,
                   EXTRACT(isoyear FROM c.created_at AT TIME ZONE 'Europe/Helsinki')::int * 100
                   + EXTRACT(week FROM c.created_at AT TIME ZONE 'Europe/Helsinki')::int) BETWEEN $1 AND $2
      AND ($3::int IS NULL OR c.owner_id = $3) AND ($4::int IS NULL OR c.rider_id = $4)
      AND ($5::boolean OR c.status <> 'withdrawn')
    ORDER BY c.created_at DESC`,
    [from, to, owner_id == null ? null : Number(owner_id), rider_id == null ? null : Number(rider_id), !!withdrawn]),

  // KAN-42: an owner's stops in one week that were not delivered (on a finished run) or were marked missed (KAN-28),
  // from the reported runs. delivered_later: marked missed, then delivered after all.
  getWeekMissedStops: (iso_year, iso_week, owner_id) => many(`
    SELECT r.route_id, r.route_name, r.id AS run_id, r.rider_id, COALESCE(rd.name, r.rider_name) AS rider_name,
           rs.stop_id, rs.order_num, rs.address, rs.type, rs.missed, rs.missed_at, rs.delivered AS delivered_later, rs.delivered_at
    FROM run_attempts r
    JOIN run_stops rs ON rs.run_id = r.id
    LEFT JOIN users rd ON rd.id = r.rider_id
    WHERE NOT r.superseded AND r.iso_year = $1 AND r.iso_week = $2 AND r.owner_id = $3
      AND (rs.missed OR (NOT rs.delivered AND r.finished_at IS NOT NULL))
    ORDER BY r.route_name, rs.order_num`, [Number(iso_year), Number(iso_week), Number(owner_id)]),

  getRidersDirectory: () => many(`
    SELECT u.id, u.name, u.role, u.created_at, ow.id AS owner_id, ow.name AS owner_name,
           rt.route_count, rt.cities, lr.started_at AS last_run_at, lr.iso_year AS last_run_year, lr.iso_week AS last_run_week
    FROM users u
    LEFT JOIN users ow ON ow.id = CASE WHEN u.role = 'rider' THEN u.owner_id ELSE u.id END
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::int AS route_count,
             COALESCE(jsonb_agg(DISTINCT jsonb_build_object('id', ci.id, 'name', ci.name, 'region', rg.name))
                      FILTER (WHERE ci.id IS NOT NULL), '[]') AS cities
      FROM routes r LEFT JOIN cities ci ON ci.id = r.city_id LEFT JOIN regions rg ON rg.id = ci.region_id
      WHERE CASE WHEN u.role = 'rider' THEN r.rider_id = u.id ELSE r.owner_id = u.id END) rt
    LEFT JOIN LATERAL (
      SELECT started_at, iso_year, iso_week FROM runs WHERE rider_id = u.id ORDER BY started_at DESC LIMIT 1) lr ON true
    WHERE u.role = 'rider' OR (u.role = 'route_owner' AND u.can_ride)
    ORDER BY ow.name, u.name`),

  createUser: async (name, email, password_hash, role, extra = {}) => {
    try {
      return await one(
        `INSERT INTO users (name, email, password_hash, role, city, phone, owner_id, can_ride, can_sort)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [name, email, password_hash, role, extra.city || '', extra.phone || '', extra.owner_id ?? null, !!extra.can_ride, !!extra.can_sort]
      );
    } catch (e) {
      if (e.code === '23505') throw new Error('EMAIL_EXISTS');
      throw e;
    }
  },

  // only the fields that are provided get changed
  updateUser: (id, data) => one(
    `UPDATE users SET name = COALESCE($2, name), city = COALESCE($3, city),
                      phone = COALESCE($4, phone), email = COALESCE($5, email), can_ride = COALESCE($6, can_ride),
                      can_sort = COALESCE($7, can_sort)
     WHERE id = $1 RETURNING ${SAFE_USER}`,
    [Number(id), data.name ?? null, data.city ?? null, data.phone ?? null, data.email ?? null, data.can_ride ?? null, data.can_sort ?? null]
  ),

  // routes.rider_id is ON DELETE SET NULL, so their routes become unassigned
  deleteUser: (id) => q('DELETE FROM users WHERE id = $1', [Number(id)]),

  // Deleting a route owner removes everything that belongs to them: their routes (stops and GPS pings go with
  // them) and their riders. All or nothing.
  deleteOwnerCascade: async (id) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM routes WHERE owner_id = $1', [Number(id)]);
      await client.query("DELETE FROM users WHERE role IN ('rider','sorter') AND owner_id = $1", [Number(id)]);
      await client.query("DELETE FROM users WHERE role = 'route_owner' AND id = $1", [Number(id)]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
  },

  // returns the user (without hash) or null if no such user with that role
  setPassword: (id, password_hash, role) => one(
    `UPDATE users SET password_hash = $2 WHERE id = $1 AND role = $3 RETURNING ${SAFE_USER}`,
    [Number(id), password_hash, role]
  ),

  // ── Routes ───────────────────────────────────────────────────────────────
  getAllRoutes:      ()         => many(`${ROUTE_SELECT} ORDER BY r.id DESC`),
  getRoutesByOwner:  (owner_id) => many(`${ROUTE_SELECT} WHERE r.owner_id = $1 ORDER BY r.id DESC`, [Number(owner_id)]),
  getRoutesForRider: (rider_id) => many(`${ROUTE_SELECT} WHERE r.rider_id = $1 ORDER BY r.id DESC`, [Number(rider_id)]),
  getRouteById:      (id)       => one(`${ROUTE_SELECT} WHERE r.id = $1`, [Number(id)]),

  createRoute: async (name, owner_id, city_id, created_by) => {
    const { id } = await one('INSERT INTO routes (name, owner_id, city_id, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
      [name, Number(owner_id), Number(city_id), Number(created_by)]);
    return queries.getRouteById(id);
  },

  // city_id is only changed when given
  updateRoute: async (id, data) => {
    await q('UPDATE routes SET name = $2, rider_id = $3, city_id = COALESCE($4, city_id) WHERE id = $1',
      [Number(id), data.name, data.rider_id ?? null, data.city_id ?? null]);
    return queries.getRouteById(id);
  },

  deleteRoute: (id) => q('DELETE FROM routes WHERE id = $1', [Number(id)]), // stops + pings cascade; its runs are kept

  getRoadPath: async (id) => (await one('SELECT road_path FROM routes WHERE id = $1', [Number(id)]))?.road_path || null,
  setRoadPath: (id, roadPath) => q('UPDATE routes SET road_path = $2 WHERE id = $1', [Number(id), JSON.stringify(roadPath)]),

  // KAN-68: a route's sorters are replaced by `ids`; a person who loses the Sorter role comes off all routes
  setRouteSorters: (route_id, ids) => tx(async (c) => {
    await c.query('DELETE FROM route_sorters WHERE route_id = $1', [Number(route_id)]);
    if (ids.length) await c.query('INSERT INTO route_sorters (route_id, user_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING', [Number(route_id), ids]);
  }),
  removeSorterFromRoutes: (user_id) => q('DELETE FROM route_sorters WHERE user_id = $1', [Number(user_id)]),
  getRoutesForSorter: (user_id) => many(`${ROUTE_SELECT} WHERE r.id IN (SELECT route_id FROM route_sorters WHERE user_id = $1) ORDER BY r.name`, [Number(user_id)]),
  getRouteSorterNames: (route_ids) => many(`
    SELECT rs.route_id, u.id, u.name FROM route_sorters rs JOIN users u ON u.id = rs.user_id
    WHERE rs.route_id = ANY($1::int[]) ORDER BY u.name`, [route_ids]),

  assignRoute: (rider_id, route_id) => q('UPDATE routes SET rider_id = $1 WHERE id = $2', [rider_id ? Number(rider_id) : null, Number(route_id)]),

  // ── Areas (regions and their cities) ─────────────────────────────────────
  // regions A-Z, each with its cities A-Z and how many routes each city has
  getAreas: () => many(`
    SELECT rg.id, rg.name,
           COALESCE(json_agg(json_build_object('id', ci.id, 'name', ci.name, 'route_count',
                      (SELECT COUNT(*)::int FROM routes r WHERE r.city_id = ci.id)) ORDER BY lower(ci.name))
                    FILTER (WHERE ci.id IS NOT NULL), '[]') AS cities
    FROM regions rg LEFT JOIN cities ci ON ci.region_id = rg.id
    GROUP BY rg.id ORDER BY lower(rg.name)`),

  getRegionById: (id) => one('SELECT * FROM regions WHERE id = $1', [Number(id)]),
  getCityById:   (id) => one('SELECT * FROM cities WHERE id = $1', [Number(id)]),

  createRegion: (name)           => one('INSERT INTO regions (name) VALUES ($1) RETURNING *', [name]),
  renameRegion: (id, name)       => one('UPDATE regions SET name = $2 WHERE id = $1 RETURNING *', [Number(id), name]),
  deleteRegion: (id)             => q('DELETE FROM regions WHERE id = $1', [Number(id)]),
  createCity:   (region_id, name) => one('INSERT INTO cities (region_id, name) VALUES ($1,$2) RETURNING *', [Number(region_id), name]),
  updateCity:   (id, region_id, name) => one('UPDATE cities SET region_id = $2, name = $3 WHERE id = $1 RETURNING *', [Number(id), Number(region_id), name]),
  deleteCity:   (id)             => q('DELETE FROM cities WHERE id = $1', [Number(id)]),

  // ── Catalog (what the website shows customers) ───────────────────────────
  // routes that have a saved road line (all, or just route `id`), with their area and stop counts.
  // Never rider, owner, status or addresses.
  getCatalogRoutes: (id = null) => many(`
    SELECT r.id, r.name, r.city_id, ci.name AS city_name, ci.region_id, rg.name AS region_name,
           r.road_path->>'key' AS path_key, r.road_path->>'mode' AS path_mode,
           (SELECT COUNT(*)::int FROM stops s WHERE s.route_id = r.id AND s.type = 'mailbox')   AS mailbox_count,
           (SELECT COUNT(*)::int FROM stops s WHERE s.route_id = r.id AND s.type = 'apartment') AS apartment_count
    FROM routes r JOIN cities ci ON ci.id = r.city_id JOIN regions rg ON rg.id = ci.region_id
    WHERE r.road_path IS NOT NULL AND ($1::int IS NULL OR r.id = $1)`, [id === null ? null : Number(id)]),

  // stop positions of many routes, in route order (only used to check a saved road line still matches)
  getStopCoords: (route_ids) => many(
    'SELECT route_id, lat, lng FROM stops WHERE route_id = ANY($1::int[]) ORDER BY route_id, order_num, id', [route_ids]),

  // ── Stops ────────────────────────────────────────────────────────────────
  getStopsByRoute: (route_id) => many('SELECT * FROM stops WHERE route_id = $1 ORDER BY order_num, id', [Number(route_id)]),
  getStopById:     (id)       => one('SELECT * FROM stops WHERE id = $1', [Number(id)]),
  getMaxOrder:     async (route_id) => (await one('SELECT COALESCE(MAX(order_num), 0)::int AS m FROM stops WHERE route_id = $1', [Number(route_id)])).m,

  createStop: (route_id, order_num, address, lat, lng, type) => one(
    'INSERT INTO stops (route_id, order_num, address, lat, lng, type) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [Number(route_id), order_num, address, lat, lng, type]
  ),

  // Insert a stop so it ends up at `position` (1 = first, n+1 = last). The stops after it move down one place and
  // the order numbers are re-packed 1..n. All or nothing, and the route's stops are locked while it happens.
  insertStopAt: async (route_id, position, address, lat, lng, type) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: existing } = await client.query(
        'SELECT id FROM stops WHERE route_id = $1 ORDER BY order_num, id FOR UPDATE', [Number(route_id)]);
      const pos = Math.min(Math.max(Math.trunc(Number(position)) || 1, 1), existing.length + 1);
      const { rows: [created] } = await client.query(
        'INSERT INTO stops (route_id, order_num, address, lat, lng, type) VALUES ($1, 0, $2, $3, $4, $5) RETURNING id',
        [Number(route_id), address, lat, lng, type]);
      const ids = existing.map(r => r.id);
      ids.splice(pos - 1, 0, created.id);
      await client.query(
        'UPDATE stops s SET order_num = t.n FROM unnest($1::int[]) WITH ORDINALITY AS t(id, n) WHERE s.id = t.id', [ids]);
      const { rows: [stop] } = await client.query('SELECT * FROM stops WHERE id = $1', [created.id]);
      await client.query('COMMIT');
      return stop;
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
  },

  // a moved box loses its side (also one the owner set): it is worked out again with the new road path
  updateStop: (id, address, lat, lng, type, order_num) => one(
    `UPDATE stops SET address = $2, lat = $3, lng = $4, type = $5, order_num = $6,
            side_bearing = CASE WHEN lat = $3 AND lng = $4 THEN side_bearing END,
            side_manual  = CASE WHEN lat = $3 AND lng = $4 THEN side_manual ELSE false END
     WHERE id = $1 RETURNING *`,
    [Number(id), address, lat, lng, type, order_num]
  ),

  // KAN-55: the owner sets a box's side (bearing 0–360, or null = no side), or gives it back to the automatic one
  // (manual false: worked out again the next time the road path is saved)
  setStopSide: (id, bearing, manual) => one(
    'UPDATE stops SET side_bearing = $2, side_manual = $3 WHERE id = $1 RETURNING *', [Number(id), bearing, manual]),

  // the automatic sides of a route's boxes (sides: [{ id, bearing }]); boxes the owner set are left alone
  setAutoSides: (route_id, sides) => q(
    `UPDATE stops s SET side_bearing = t.bearing
     FROM unnest($2::int[], $3::float8[]) AS t(id, bearing)
     WHERE s.id = t.id AND s.route_id = $1 AND NOT s.side_manual`,
    [Number(route_id), sides.map(s => s.id), sides.map(s => s.bearing)]),

  deleteStop: (id) => q('DELETE FROM stops WHERE id = $1', [Number(id)]),

  // ── Delivery runs (KAN-38) ───────────────────────────────────────────────
  // Start: resets the stops and opens a new run with a copy of the route, its stops and the rider who started it.
  // The attempt number counts the route's runs in this ISO week. Returns null (nothing changed) while a run is open:
  // the rider ends the current round first.
  startRun: (route_id, user, anyOrder = false) => tx(async (c) => {
    const id = Number(route_id);
    await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [id]);
    if ((await c.query('SELECT 1 FROM runs WHERE route_id = $1 AND finished_at IS NULL', [id])).rowCount) return null;
    await c.query('UPDATE stops SET delivered = false, delivered_at = NULL, delivered_method = NULL WHERE route_id = $1', [id]);
    await c.query("UPDATE routes SET status = 'ongoing', started_at = now() WHERE id = $1", [id]);
    const { rows: [run] } = await c.query(`
      WITH w AS (SELECT EXTRACT(isoyear FROM now() AT TIME ZONE 'Europe/Helsinki')::int AS y,
                        EXTRACT(week    FROM now() AT TIME ZONE 'Europe/Helsinki')::int AS wk,
                        kd_window_start(now()) AS ws, kd_window_end(now()) AS we)
      INSERT INTO runs (route_id, route_name, owner_id, owner_name, city_id, city_name, rider_id, rider_name, iso_year, iso_week,
                        window_start, window_end, outside_window, attempt, started_at, order_mode, any_order, price)
      SELECT r.id, r.name, r.owner_id, ow.name, r.city_id, ci.name, $2, COALESCE(u.name, $3), w.y, w.wk, w.ws, w.we,
             NOT (now() BETWEEN w.ws AND w.we),
             1 + COALESCE((SELECT MAX(x.attempt) FROM runs x WHERE x.route_id = r.id AND x.iso_year = w.y AND x.iso_week = w.wk), 0), now(),
             CASE WHEN $4 THEN 'any' ELSE 'saved' END, $4, r.delivery_price
      FROM routes r CROSS JOIN w
      LEFT JOIN users ow ON ow.id = r.owner_id LEFT JOIN cities ci ON ci.id = r.city_id LEFT JOIN users u ON u.id = $2
      WHERE r.id = $1 RETURNING *`, [id, Number(user.id), user.name || '', Boolean(anyOrder)]);
    await c.query(`INSERT INTO run_stops (run_id, stop_id, order_num, address, type)
                   SELECT $1, id, order_num, address, type FROM stops WHERE route_id = $2`, [run.id, id]);
    return run;
  }),

  // Deliver a stop. delivered_at is the phone's time, clamped between the run's start and now (time_adjusted when
  // clamped); the run's copy of the stop keeps its first delivery. on_time: inside the window of an in-window run.
  deliverStop: (stop_id, route_id, method, phoneTime) => tx(async (c) => {
    const received = new Date();
    const { rows: [route] } = await c.query('SELECT started_at FROM routes WHERE id = $1 FOR UPDATE', [Number(route_id)]);
    const { rows: [run] } = await c.query('SELECT * FROM runs WHERE route_id = $1 AND finished_at IS NULL', [Number(route_id)]);
    const { at, adjusted } = clampDeliveredAt(phoneTime, received, run ? run.started_at : route?.started_at);
    const { rows: [stop] } = await c.query(
      'UPDATE stops SET delivered = true, delivered_at = $2, delivered_method = $3 WHERE id = $1 RETURNING *', [Number(stop_id), at, method]);
    if (run) await c.query(
      `UPDATE run_stops SET delivered = true, delivered_at = $3, received_at = $4, method = $5, time_adjusted = $6, on_time = $7
       WHERE run_id = $1 AND stop_id = $2 AND NOT delivered`,
      [run.id, Number(stop_id), at, received, method, adjusted, !run.outside_window && at >= run.window_start && at <= run.window_end]);
    return stop;
  }),

  // KAN-55: the rider switches the run in progress between the saved order and any order. Returns the run, or null
  // when there is none. any_order stays set once the run was in any order mode.
  setOrderMode: (route_id, anyOrder) => one(
    `UPDATE runs SET order_mode = CASE WHEN $2 THEN 'any' ELSE 'saved' END, any_order = any_order OR $2
     WHERE route_id = $1 AND finished_at IS NULL RETURNING *`, [Number(route_id), Boolean(anyOrder)]),

  // KAN-55: undo a delivery (a box marked by mistake) while the run is in progress. The run's copy of the stop is
  // cleared too, so the next delivery of it is recorded. Returns the stop, or null when there is no run in progress.
  undoDelivery: (stop_id, route_id) => tx(async (c) => {
    await c.query('SELECT id FROM routes WHERE id = $1 FOR UPDATE', [Number(route_id)]);
    const { rows: [run] } = await c.query('SELECT id FROM runs WHERE route_id = $1 AND finished_at IS NULL', [Number(route_id)]);
    if (!run) return null;
    const { rows: [stop] } = await c.query(
      'UPDATE stops SET delivered = false, delivered_at = NULL, delivered_method = NULL WHERE id = $1 RETURNING *', [Number(stop_id)]);
    await c.query(
      `UPDATE run_stops SET delivered = false, delivered_at = NULL, received_at = NULL, method = NULL, on_time = false,
              time_adjusted = false WHERE run_id = $1 AND stop_id = $2`, [run.id, Number(stop_id)]);
    return stop;
  }),

  // KAN-55: work out the sides of a route's boxes again from its saved road path, when the path still matches the
  // stops (a stale path is left alone; the app saves a new one, and that works the sides out)
  refreshSides: async (route_id) => {
    const [roadPath, stops] = [await queries.getRoadPath(route_id), await queries.getStopsByRoute(route_id)];
    if (!isCurrent(roadPath, stops)) return false;
    await queries.setAutoSides(route_id, routeSides(stops, roadPath.legs));
    return true;
  },

  // Completed by the rider (or an owner/admin force-ending it): the run is finished and from then on frozen
  finishRun: (route_id, user) => tx(async (c) => {
    const id = Number(route_id);
    await c.query("UPDATE routes SET status = 'completed', completed_at = now() WHERE id = $1", [id]);
    await c.query(`UPDATE runs SET finished_at = now(), outcome = 'completed', ended_by_id = $2, ended_by_name = $3, ended_by_role = $4
                   WHERE route_id = $1 AND finished_at IS NULL`, [id, user.id, user.name, user.role]);
  }),

  // pause / resume / reassigned, on the route's run in progress (nothing when there is none)
  logRunEvent: (route_id, type, user, details = null) => q(
    `INSERT INTO run_events (run_id, type, by_id, by_name, by_role, details)
     SELECT id, $2, $3, $4, $5, $6 FROM runs WHERE route_id = $1 AND finished_at IS NULL`,
    [Number(route_id), type, user.id, user.name, user.role, details && JSON.stringify(details)]),

  // daily: runs (with their stops, events and pings), GPS pings, and resolved or withdrawn complaints older than 1 year
  // are deleted for good. Open and accepted complaints are kept, however old.
  // KAN-67: insert list photos go once their week's window has closed; drafts never published a week after that; lists
  // and the reading log after 1 year.
  cleanUp: async () => {
    const del = async (sql) => (await q(sql)).rowCount;
    return {
      runs:       await del("DELETE FROM runs WHERE started_at < now() - interval '1 year'"),
      pings:      await del("DELETE FROM location_pings WHERE recorded_at < now() - interval '1 year'"),
      complaints: await del(`DELETE FROM complaints WHERE status IN ('resolved','withdrawn')
                               AND COALESCE(withdrawn_at, resolved_at, created_at) < now() - interval '1 year'`),
      insertPhotos: await del(`UPDATE insert_lists SET photo = NULL, photo_deleted_at = now()
                               WHERE photo IS NOT NULL AND kd_week_window_end(iso_year, iso_week) < now()`),
      insertLists: await del(`DELETE FROM insert_lists WHERE created_at < now() - interval '1 year'
                               OR (status = 'draft' AND kd_week_window_end(iso_year, iso_week) < now() - interval '7 days')`),
      insertReads: await del("DELETE FROM insert_usage WHERE at < now() - interval '1 year'"),
      sortings:    await del("DELETE FROM sortings WHERE started_at < now() - interval '1 year'"),
    };
  },

  // ── Complaints ───────────────────────────────────────────────────────────
  getAllComplaints:       ()         => many(`${COMPLAINT_SELECT} ORDER BY c.id DESC`),
  // the owner and the rider no longer see a withdrawn complaint; admin still does (audit)
  getComplaintsByOwner:   (owner_id) => many(`${COMPLAINT_SELECT} WHERE c.owner_id = $1 AND c.status <> 'withdrawn' ORDER BY c.id DESC`, [Number(owner_id)]),
  getComplaintsForRider:  (rider_id) => many(`${COMPLAINT_SELECT} WHERE c.rider_id = $1 AND c.status <> 'withdrawn' ORDER BY c.id DESC`, [Number(rider_id)]),
  getComplaintById:       (id)       => one(`${COMPLAINT_SELECT} WHERE c.id = $1`, [Number(id)]),

  // KAN-39: the delivery weeks a complaint can be filed for, newest first: the last 12 ISO weeks (Finnish time),
  // counting this week only once its window (Tue 18:00) has opened
  getComplaintWeeks: () => many(`
    SELECT EXTRACT(isoyear FROM w)::int AS iso_year, EXTRACT(week FROM w)::int AS iso_week,
           kd_window_start(w AT TIME ZONE 'Europe/Helsinki') AS window_start,
           kd_window_end(w AT TIME ZONE 'Europe/Helsinki')   AS window_end
    FROM generate_series(date_trunc('week', now() AT TIME ZONE 'Europe/Helsinki'),
                         date_trunc('week', now() AT TIME ZONE 'Europe/Helsinki') - interval '12 weeks', interval '-1 week') AS w
    WHERE kd_window_start(w AT TIME ZONE 'Europe/Helsinki') <= now()
    LIMIT 12`),

  // the route's reported run in that week (the last attempt), or null when it was not run
  getWeekRun: (route_id, iso_year, iso_week) => one(`
    SELECT id, rider_id, rider_name, attempt, started_at, finished_at FROM runs
    WHERE route_id = $1 AND iso_year = $2 AND iso_week = $3 ORDER BY attempt DESC LIMIT 1`,
    [Number(route_id), Number(iso_year), Number(iso_week)]),
  getRunStops: (run_id) => many(`SELECT stop_id AS id, order_num, address, type FROM run_stops WHERE run_id = $1 ORDER BY order_num, stop_id`, [Number(run_id)]),

  createComplaint: async ({ owner_id, rider_id, address, route, iso_year, iso_week, run_id, stop_id }) => {
    const { id } = await one(`
      INSERT INTO complaints (owner_id, rider_id, address, route_id, route_name, city_id, city_name, iso_year, iso_week, run_id, stop_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [Number(owner_id), Number(rider_id), address, route.id, route.name, route.city_id, route.city_name,
       Number(iso_year), Number(iso_week), run_id, stop_id]);
    return queries.getComplaintById(id);
  },

  acceptComplaint: async (id) => {
    await q("UPDATE complaints SET status = 'accepted', accepted_at = now() WHERE id = $1", [Number(id)]);
    return queries.getComplaintById(id);
  },

  resolveComplaint: async (id) => {
    await q("UPDATE complaints SET status = 'resolved', resolved_at = now() WHERE id = $1", [Number(id)]);
    return queries.getComplaintById(id);
  },

  // KAN-39: deleting keeps the complaint for audit as withdrawn, with who did it and when
  withdrawComplaint: (id, user) => q(
    `UPDATE complaints SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by_id = $2, withdrawn_by_name = $3, withdrawn_by_role = $4
     WHERE id = $1`, [Number(id), user.id, user.name, user.role]),

  // ── Weekly insert lists (KAN-67) ─────────────────────────────────────────
  // every route whose name carries a code in brackets (matched in lib/inserts.js)
  getCodedRoutes: () => many("SELECT id, name, owner_id FROM routes WHERE name LIKE '%[%]%'"),

  // papers an owner has had read this calendar month (Helsinki), for the monthly limit
  countInsertReads: async (owner_id) => (await one(`
    SELECT COUNT(*)::int AS n FROM insert_usage
    WHERE owner_id = $1 AND date_trunc('month', at AT TIME ZONE 'Europe/Helsinki') = date_trunc('month', now() AT TIME ZONE 'Europe/Helsinki')`,
    [Number(owner_id)])).n,

  logInsertRead: ({ owner_id, route_id = null, list_id = null, usage = {}, cost_usd = 0, ok = true }) => q(
    `INSERT INTO insert_usage (owner_id, route_id, list_id, input_tokens, output_tokens, cost_usd, ok) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [Number(owner_id), route_id, list_id, usage.input_tokens || 0, usage.output_tokens || 0, cost_usd, ok]),

  // a list with its items, without the photo itself (has_photo: it can still be opened)
  getInsertList: async (id) => {
    const list = await one(`${INSERT_LIST_SELECT} WHERE l.id = $1`, [Number(id)]);
    if (list) list.items = await many('SELECT product, weight_g, pcs, full_bundles, single_pcs FROM insert_items WHERE list_id = $1 ORDER BY position', [list.id]);
    return list;
  },

  // an owner's lists (all owners' when owner_id is null) from the last year, newest week first, with their item counts
  getInsertLists: (owner_id = null) => many(`
    ${INSERT_LIST_SELECT}
    WHERE ($1::int IS NULL OR l.owner_id = $1) AND l.created_at > now() - interval '1 year'
    ORDER BY l.iso_year DESC, l.iso_week DESC, l.route_name, l.id DESC`, [owner_id == null ? null : Number(owner_id)]),

  // the published list of a route in a week, or null
  getPublishedInsertList: async (route_id, iso_year, iso_week) => {
    const row = await one(`SELECT id FROM insert_lists WHERE route_id = $1 AND iso_year = $2 AND iso_week = $3 AND status = 'published'`,
      [Number(route_id), Number(iso_year), Number(iso_week)]);
    return row ? queries.getInsertList(row.id) : null;
  },

  getInsertPhoto: (id) => one('SELECT photo, photo_type FROM insert_lists WHERE id = $1 AND photo IS NOT NULL', [Number(id)]),

  // a new draft from a read paper (fields as from lib/inserts.js cleanList), with its photo
  createInsertList: (d, items, photo) => tx(async (c) => {
    const { rows: [{ id }] } = await c.query(`
      INSERT INTO insert_lists (route_id, owner_id, route_name, route_code, iso_year, iso_week, distribution_date, recipient_name,
                                recipient_address, employee_no, area_class, total_products, photo, photo_type, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [d.route_id, d.owner_id, d.route_name, d.route_code, d.iso_year, d.iso_week, d.distribution_date, d.recipient_name,
       d.recipient_address, d.employee_no, d.area_class, d.total_products, photo?.bytes ?? null, photo?.mediaType ?? null, d.created_by]);
    await insertItems(c, id, items);
    return id;
  }),

  // the owner's corrections to a draft: every field and the items are replaced
  updateInsertList: (id, d, items) => tx(async (c) => {
    await c.query(`
      UPDATE insert_lists SET route_id = $2, route_name = $3, iso_year = $4, iso_week = $5, distribution_date = $6, recipient_name = $7,
             recipient_address = $8, employee_no = $9, area_class = $10, total_products = $11, updated_at = now()
      WHERE id = $1`,
      [Number(id), d.route_id, d.route_name, d.iso_year, d.iso_week, d.distribution_date, d.recipient_name, d.recipient_address,
       d.employee_no, d.area_class, d.total_products]);
    await c.query('DELETE FROM insert_items WHERE list_id = $1', [Number(id)]);
    await insertItems(c, Number(id), items);
  }),

  // Publish a draft for its route and week. Another list already published there: { conflict } unless replace, which
  // deletes that one. Returns { ok: true } or { conflict: true }.
  // KAN-72: publishing starts the route's week. A route completed before the list's delivery window becomes Not started
  // (stops undelivered); one in progress or paused is never touched. Not completed (and not replacing this week's list):
  // { not_completed: status } unless anyway.
  publishInsertList: (id, replace, anyway = false) => tx(async (c) => {
    const { rows: [l] } = await c.query('SELECT route_id, iso_year, iso_week FROM insert_lists WHERE id = $1 FOR UPDATE', [Number(id)]);
    const { rows: [route] } = await c.query('SELECT status FROM routes WHERE id = $1 FOR UPDATE', [l.route_id]);
    const { rows: other } = await c.query(
      `SELECT id FROM insert_lists WHERE route_id = $1 AND iso_year = $2 AND iso_week = $3 AND status = 'published' AND id <> $4 FOR UPDATE`,
      [l.route_id, l.iso_year, l.iso_week, Number(id)]);
    if (other.length && !replace) return { conflict: true };
    if (!other.length && !anyway && route && route.status !== 'completed') return { not_completed: route.status };
    if (other.length) await c.query('DELETE FROM insert_lists WHERE id = ANY($1::int[])', [other.map(o => o.id)]);
    await c.query("UPDATE insert_lists SET status = 'published', published_at = now(), updated_at = now() WHERE id = $1", [Number(id)]);
    const { rowCount: reset } = await c.query(`
      UPDATE routes SET status = 'not_started' WHERE id = $1 AND status = 'completed'
        AND (completed_at IS NULL OR completed_at < kd_week_window_start($2, $3))`, [l.route_id, l.iso_year, l.iso_week]);
    if (reset) await c.query('UPDATE stops SET delivered = false, delivered_at = NULL, delivered_method = NULL WHERE route_id = $1', [l.route_id]);
    return { ok: true, reset: reset > 0 };
  }),

  deleteInsertList: (id) => q('DELETE FROM insert_lists WHERE id = $1', [Number(id)]),

  // admin: the papers read in the last year, newest first, with the owner and route names
  getInsertUsage: () => many(`
    SELECT u.id, u.at, u.owner_id, ow.name AS owner_name, u.route_id, COALESCE(r.name, l.route_name) AS route_name,
           u.input_tokens, u.output_tokens, u.cost_usd::float8 AS cost_usd, u.ok
    FROM insert_usage u
    LEFT JOIN users ow ON ow.id = u.owner_id
    LEFT JOIN routes r ON r.id = u.route_id
    LEFT JOIN insert_lists l ON l.id = u.list_id
    WHERE u.at > now() - interval '1 year'
    ORDER BY u.at DESC`),

  // ── Sorting (KAN-68) ─────────────────────────────────────────────────────
  // the sortings of these routes in one delivery week
  getSortings: (route_ids, iso_year, iso_week) => many(
    `${SORTING_SELECT} WHERE s.route_id = ANY($1::int[]) AND s.iso_year = $2 AND s.iso_week = $3`, [route_ids, Number(iso_year), Number(iso_week)]),
  getSorting: (route_id, iso_year, iso_week) => one(
    `${SORTING_SELECT} WHERE s.route_id = $1 AND s.iso_year = $2 AND s.iso_week = $3`, [Number(route_id), Number(iso_year), Number(iso_week)]),

  // a route's sorting for the week starts (status 'sorting' with an eta) or is marked ready straight away
  createSorting: (route, week, { status, eta }, by) => tx(async (c) => {
    const ready = status === 'ready';
    const { rows: [{ id }] } = await c.query(`
      INSERT INTO sortings (route_id, route_name, owner_id, iso_year, iso_week, status, eta, started_by_id, started_by_name,
                            ready_at, sorted_by_id, sorted_by_name, price)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10 THEN now() END, CASE WHEN $10 THEN $8::int END, CASE WHEN $10 THEN $9 END,
              (SELECT sorting_price FROM routes WHERE id = $1))
      RETURNING id`,
      [route.id, route.name, route.owner_id, week.iso_year, week.iso_week, status, eta, by.id, by.name, ready]);
    await c.query('INSERT INTO sorting_events (sorting_id, type, by_id, by_name, eta) VALUES ($1,$2,$3,$4,$5)', [id, ready ? 'ready' : 'started', by.id, by.name, eta]);
    return id;
  }),

  // type 'eta': a new expected time; 'ready': sorted; 'undone': back to sorting
  updateSorting: (id, type, eta, by) => tx(async (c) => {
    if (type === 'eta')    await c.query("UPDATE sortings SET eta = $2, updated_at = now() WHERE id = $1", [id, eta]);
    if (type === 'ready')  await c.query(`UPDATE sortings SET status = 'ready', ready_at = now(), sorted_by_id = $2, sorted_by_name = $3, updated_at = now(),
                                            price = (SELECT sorting_price FROM routes WHERE id = sortings.route_id) WHERE id = $1`, [id, by.id, by.name]);
    if (type === 'undone') await c.query("UPDATE sortings SET status = 'sorting', ready_at = NULL, sorted_by_id = NULL, sorted_by_name = NULL, updated_at = now() WHERE id = $1", [id]);
    await c.query('INSERT INTO sorting_events (sorting_id, type, by_id, by_name, eta) VALUES ($1,$2,$3,$4,$5)', [id, type, by.id, by.name, eta ?? null]);
  }),

  // ── Payouts (KAN-69) ─────────────────────────────────────────────────────
  // A route's prices (euros per delivery week); null clears one
  setRoutePrices: async (id, delivery_price, sorting_price) => {
    await q('UPDATE routes SET delivery_price = $2, sorting_price = $3 WHERE id = $1', [Number(id), delivery_price, sorting_price]);
    return queries.getRouteById(id);
  },

  // The lines a month pays (Helsinki month, from December 2026): every route delivered (the final attempt of its week,
  // whatever its outcome, paid to its rider) and every route sorted (marked ready, paid to who marked it). A line
  // without a kept price (delivered before the route had one) takes the route's price now: price_now.
  // owner_id / user_id null: all.
  getPayoutLines: (owner_id, year, month, user_id = null) => many(`
    WITH m AS (SELECT make_timestamptz($2, $3, 1, 0, 0, 0, 'Europe/Helsinki') AS a,
                      make_timestamptz($2, $3, 1, 0, 0, 0, 'Europe/Helsinki') + interval '1 month' AS b,
                      timestamptz '2026-12-01 00:00:00 Europe/Helsinki' AS since)
    SELECT 'delivery' AS kind, ra.id AS ref_id, ra.owner_id, ra.owner_name, ra.rider_id AS user_id, ra.rider_name AS user_name,
           ra.route_id, ra.route_name, ra.iso_year, ra.iso_week, ra.started_at AS at, ra.outcome,
           COALESCE(ra.price, rt.delivery_price)::float8 AS price, ra.price IS NULL AS price_now
    FROM run_attempts ra CROSS JOIN m LEFT JOIN routes rt ON rt.id = ra.route_id
    WHERE NOT ra.superseded AND ra.rider_id IS NOT NULL AND ra.started_at >= GREATEST(m.a, m.since) AND ra.started_at < m.b
      AND ($1::int IS NULL OR ra.owner_id = $1) AND ($4::int IS NULL OR ra.rider_id = $4)
    UNION ALL
    SELECT 'sorting', s.id, s.owner_id, ow.name, s.sorted_by_id, s.sorted_by_name, s.route_id, s.route_name, s.iso_year, s.iso_week,
           s.ready_at, NULL, COALESCE(s.price, rt.sorting_price)::float8, s.price IS NULL
    FROM sortings s CROSS JOIN m LEFT JOIN routes rt ON rt.id = s.route_id LEFT JOIN users ow ON ow.id = s.owner_id
    WHERE s.status = 'ready' AND s.sorted_by_id IS NOT NULL AND s.ready_at >= GREATEST(m.a, m.since) AND s.ready_at < m.b
      AND ($1::int IS NULL OR s.owner_id = $1) AND ($4::int IS NULL OR s.sorted_by_id = $4)
    ORDER BY at`, [owner_id == null ? null : Number(owner_id), Number(year), Number(month), user_id == null ? null : Number(user_id)]),

  getPayoutAdjustments: (owner_id, year, month, user_id = null) => many(`
    SELECT a.id, a.owner_id, ow.name AS owner_name, a.user_id, a.user_name, a.year, a.month, a.amount::float8 AS amount, a.note,
           a.created_by_name, a.created_at
    FROM payout_adjustments a LEFT JOIN users ow ON ow.id = a.owner_id
    WHERE a.year = $2 AND a.month = $3 AND ($1::int IS NULL OR a.owner_id = $1) AND ($4::int IS NULL OR a.user_id = $4)
    ORDER BY a.created_at`, [owner_id == null ? null : Number(owner_id), Number(year), Number(month), user_id == null ? null : Number(user_id)]),

  getPayoutAdjustment: (id) => one('SELECT id, owner_id, user_id, year, month FROM payout_adjustments WHERE id = $1', [Number(id)]),

  addPayoutAdjustment: (d) => one(`
    INSERT INTO payout_adjustments (owner_id, user_id, user_name, year, month, amount, note, created_by_id, created_by_name)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [d.owner_id, d.user_id, d.user_name, d.year, d.month, d.amount, d.note, d.by.id, d.by.name]),

  deletePayoutAdjustment: (id) => q('DELETE FROM payout_adjustments WHERE id = $1', [Number(id)]),

  getPaidMonths: (owner_id, year, month, user_id = null) => many(`
    SELECT p.owner_id, ow.name AS owner_name, p.user_id, p.user_name, p.year, p.month, p.total::float8 AS total, p.lines,
           p.paid_at, p.paid_by_name
    FROM payout_months p LEFT JOIN users ow ON ow.id = p.owner_id
    WHERE p.year = $2 AND p.month = $3 AND ($1::int IS NULL OR p.owner_id = $1) AND ($4::int IS NULL OR p.user_id = $4)`,
    [owner_id == null ? null : Number(owner_id), Number(year), Number(month), user_id == null ? null : Number(user_id)]),

  // a person's month is paid: its lines and total are kept as they are now
  markPaid: (d) => one(`
    INSERT INTO payout_months (owner_id, user_id, year, month, user_name, total, lines, paid_by_id, paid_by_name)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING paid_at`,
    [d.owner_id, d.user_id, d.year, d.month, d.user_name, d.total, JSON.stringify(d.lines), d.by.id, d.by.name]),

  unmarkPaid: (owner_id, user_id, year, month) => q(
    'DELETE FROM payout_months WHERE owner_id = $1 AND user_id = $2 AND year = $3 AND month = $4',
    [Number(owner_id), Number(user_id), Number(year), Number(month)]),

  // ── Location ─────────────────────────────────────────────────────────────
  insertPing: (route_id, rider_id, lat, lng) =>
    q(`INSERT INTO location_pings (route_id, rider_id, lat, lng, run_id)
       VALUES ($1,$2,$3,$4,(SELECT id FROM runs WHERE route_id = $1 AND finished_at IS NULL))`, [Number(route_id), Number(rider_id), lat, lng]),
};

// KAN-67: a list's rows, in the order given
const insertItems = (c, list_id, items) => items.length && c.query(
  `INSERT INTO insert_items (list_id, position, product, weight_g, pcs, full_bundles, single_pcs)
   SELECT $1, t.n, t.product, t.weight_g, t.pcs, t.full_bundles, t.single_pcs
   FROM unnest($2::text[], $3::int[], $4::int[], $5::int[], $6::int[]) WITH ORDINALITY AS t(product, weight_g, pcs, full_bundles, single_pcs, n)`,
  [list_id, items.map(i => i.product), items.map(i => i.weight_g), items.map(i => i.pcs), items.map(i => i.full_bundles), items.map(i => i.single_pcs)]);

// runs fn(client) in one transaction: all or nothing
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}

// The phone's delivery time, but never in the future (-> received) and never before the run started (-> started).
// No or an unreadable phone time (an older app): the server time, not marked as adjusted.
function clampDeliveredAt(phoneTime, received, startedAt) {
  const t = phoneTime ? new Date(phoneTime) : null;
  if (!t || Number.isNaN(t.getTime())) return { at: received, adjusted: false };
  if (t > received) return { at: received, adjusted: true };
  if (startedAt && t < new Date(startedAt)) return { at: new Date(startedAt), adjusted: true };
  return { at: t, adjusted: false };
}

async function setRouteStatus(id, status) {
  const stamp = { ongoing: 'started_at', paused: 'paused_at', completed: 'completed_at' }[status];
  await q(`UPDATE routes SET status = $2${stamp ? `, ${stamp} = now()` : ''} WHERE id = $1`, [Number(id), status]);
}

module.exports = { pool, init, queries, setRouteStatus, clampDeliveredAt };
