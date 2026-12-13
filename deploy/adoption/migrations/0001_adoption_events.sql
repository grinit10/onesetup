CREATE TABLE adoption_events (
  received_at TEXT NOT NULL,
  reporting_id TEXT NOT NULL,
  surface TEXT NOT NULL CHECK (surface IN ('cli', 'desktop')),
  feature TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  country TEXT
);
