CREATE TABLE IF NOT EXISTS defect_monitor_records (
  record_id text PRIMARY KEY,
  user_id text NOT NULL,
  reporter_name text NOT NULL,
  found_at timestamptz NOT NULL,
  machine_no text NOT NULL,
  mold_number text NOT NULL,
  mold_name text NOT NULL DEFAULT '',
  record_type text NOT NULL CHECK (record_type IN ('Defect','Loss time','Condition')),
  result_status text NOT NULL DEFAULT '',
  ng_quantity integer NOT NULL DEFAULT 0,
  loss_minutes integer NOT NULL DEFAULT 0,
  defect_minutes integer NOT NULL DEFAULT 0,
  details jsonb NOT NULL,
  expected_slots jsonb NOT NULL DEFAULT '[]'::jsonb,
  images jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','complete')),
  notification_status text NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending','sent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS defect_monitor_found_idx ON defect_monitor_records (found_at DESC);
CREATE INDEX IF NOT EXISTS defect_monitor_machine_idx ON defect_monitor_records (machine_no, found_at DESC);
