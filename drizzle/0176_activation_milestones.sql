CREATE UNIQUE INDEX IF NOT EXISTS product_events_activation_milestone_uq
ON product_events (user_id, event)
WHERE event IN ('activation.second_active_day', 'activation.active_week_2');
