-- 048: two old rules on customers taken off (brief W92o3, from the W92o review); 11 Dec 2026.
-- NOT APPLIED by W92o3. The lead applies it, with Wayne's yes.
-- Nothing in the Worker needs it, so it can go on before or after a push. APPLY IT AS ONE TRANSACTION (`apply_migration`,
-- or the SQL editor's one multi-statement run).
--
-- Before: customers has two row level security policies from before there was a Worker (002), when the website was to read
--   the database itself: "Users can view own customer data" and "Users can update own customer data". They let someone
--   signed in to Supabase see and change every column of their own row, the store credit balance among them. Nobody can use
--   them today: no role they would hold has a right to read or change customers.
-- After: neither is there. Row level security stays on, so a right given to `anon` or `authenticated` by mistake shows and
--   changes nothing. The same goes for the ten other tables with an old "Users can view own …" policy: each looks the reader
--   up in customers, and would find nobody. Every role that can read customers (the Worker's, postgres and Supabase's own)
--   passes by such rules, so nothing that works today changes.
--   Example: somebody runs GRANT UPDATE ON customers TO authenticated. With the two there, anyone signed in on the website
--   could give themselves £500 of store credit from their own browser. Without them that changes no row.
--
-- What changes, exactly: two policies dropped. No row, column, right or function is touched.
--
-- Locks: customers (ACCESS EXCLUSIVE: every sale and sign-in waits) for a moment; nothing is read. lock_timeout is 5s: if a
-- long transaction holds the table it stops rather than queueing everything behind it; run it again.
--
-- Check first (read-only). Expect each as shown; if not, stop and tell the builder.
--   * the two are there as 002 wrote them, and no other:
--         SELECT string_agg(policyname || ', ' || cmd || ', ' || permissive || ', ' || array_to_string(roles, ' ') || ': ' || qual || COALESCE(' with check ' || with_check, ''), '; ' ORDER BY policyname) AS rules FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers';
--     -> Users can update own customer data, UPDATE, PERMISSIVE, public: (auth.uid() = auth_user_id); Users can view own customer data, SELECT, PERMISSIVE, public: (auth.uid() = auth_user_id)
--   * nobody they would hold may touch a customer (so nothing is using them):
--         SELECT count(*) AS held FROM pg_roles WHERE rolname NOT LIKE 'pg\_%' AND NOT rolbypassrls AND NOT rolsuper AND has_any_column_privilege(oid, 'public.customers', 'SELECT, INSERT, UPDATE');
--     -> 0
--
-- Checks after applying (each answers as shown):
--   * no rule is left on customers, and row level security is still on:
--         SELECT (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers') AS rules, relrowsecurity FROM pg_class WHERE oid = 'public.customers'::regclass;
--     -> 0, true
--   * the Worker passes by rules of this kind, so it reads and writes customers as before:
--         SELECT rolbypassrls FROM pg_roles WHERE rolname = 'paddock_worker';
--     -> true

SET LOCAL lock_timeout = '5s';

DROP POLICY "Users can view own customer data" ON public.customers;
DROP POLICY "Users can update own customer data" ON public.customers;

-- Down (any time, as one transaction; nothing needs them back):
--   CREATE POLICY "Users can view own customer data" ON public.customers FOR SELECT USING (auth.uid() = auth_user_id);
--   CREATE POLICY "Users can update own customer data" ON public.customers FOR UPDATE USING (auth.uid() = auth_user_id);
