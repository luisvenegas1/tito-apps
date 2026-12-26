-- Quincenal real (dos días fijos del mes, p. ej. 15 y 30). 'biweekly' sigue siendo cada 14 días.
-- Va sola: Postgres no permite usar un valor nuevo de enum en la misma transacción que lo crea.
alter type public.recurrence_freq add value if not exists 'semimonthly';
