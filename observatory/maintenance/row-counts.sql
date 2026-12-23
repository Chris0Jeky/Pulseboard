-- Read-only. One row to compare a D1 database with its restored copy (docs/HOSTING.md, "Backup and restore").
SELECT (SELECT version FROM schema_version WHERE id = 1) AS schema,
  (SELECT COUNT(*) FROM events) AS events,
  (SELECT COUNT(*) FROM statistics) AS statistics,
  (SELECT COUNT(*) FROM statistics_dimensions) AS dimensions,
  (SELECT COUNT(*) FROM product_events) AS product_events,
  (SELECT COUNT(*) FROM voice_feedback) AS feedback,
  (SELECT COUNT(*) FROM voice_survey) AS surveys,
  (SELECT COUNT(*) FROM probe_history) AS probe_history;
