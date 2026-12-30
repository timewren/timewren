SELECT format(
  E'Employees with double check-ins: %s\nExtra open check-ins: %s\nEmployees already checked out of one, skipped: %s\nEmployees, newest over a day old: %s\nEmployees to look at by hand first: %s',
  count(*) FILTER (WHERE NOT checked_out_of_one),
  coalesce(sum(n - 1) FILTER (WHERE NOT checked_out_of_one), 0),
  count(*) FILTER (WHERE checked_out_of_one),
  count(*) FILTER (WHERE newest < now() - interval '1 day'),
  count(*) FILTER (WHERE NOT checked_out_of_one
                     AND (newest - oldest > interval '1 minute' OR has_entry))
)
FROM (
  SELECT count(*) AS n,
         min(o.checked_in_at) AS oldest,
         max(o.checked_in_at) AS newest,
         bool_or(o.time_entry_id IS NOT NULL) AS has_entry,
         bool_or(o.has_closed_twin) AS checked_out_of_one
  FROM (
    SELECT a.*,
           EXISTS (
             SELECT 1
             FROM check_ins c
             WHERE c.user_id = a.user_id
               AND c.organization_id = a.organization_id
               AND c.checked_out_at > c.checked_in_at
               AND c.checked_out_at > a.checked_in_at
               AND c.checked_in_at BETWEEN a.checked_in_at - interval '1 minute'
                                       AND a.checked_in_at + interval '1 minute'
           ) AS has_closed_twin
    FROM check_ins a
    WHERE a.checked_out_at IS NULL
  ) o
  GROUP BY o.organization_id, o.user_id
  HAVING count(*) > 1 OR bool_or(o.has_closed_twin)
) d;
