SELECT o.organization_id,
       o.user_id,
       string_agg(o.id::text, ' ' ORDER BY o.checked_in_at, o.id) AS open_check_ins,
       bool_or(o.has_closed_twin) AS checked_out_of_one,
       max(o.checked_in_at) - min(o.checked_in_at) > interval '1 minute' AS far_apart,
       bool_or(o.time_entry_id IS NOT NULL) AS open_has_entry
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
HAVING bool_or(o.has_closed_twin)
    OR (count(*) > 1
        AND (max(o.checked_in_at) - min(o.checked_in_at) > interval '1 minute'
             OR bool_or(o.time_entry_id IS NOT NULL)));
