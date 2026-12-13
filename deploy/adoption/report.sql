SELECT surface, COUNT(DISTINCT reporting_id) AS installations
FROM adoption_events
GROUP BY surface;

SELECT surface, feature, COUNT(*) AS runs, COUNT(DISTINCT reporting_id) AS installations
FROM adoption_events
WHERE feature <> 'first-run'
GROUP BY surface, feature
ORDER BY runs DESC;

SELECT country, COUNT(*) AS events, COUNT(DISTINCT reporting_id) AS installations
FROM adoption_events
WHERE country IS NOT NULL
GROUP BY country
ORDER BY installations DESC;
