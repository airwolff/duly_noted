-- Town Hall Streams (THS) — contract step (ADR 0026).
--
-- Drops the legacy claim_pending_meeting(), which the expand migration
-- (20261202120000_ths_source_expand.sql) narrowed to YouTube rows and
-- replaced with claim_pending_meeting_v2().
--
-- Safe to apply against the running worker (CLAUDE.md §6, expand/contract):
-- the worker has called v2 since #33 (c5d61cb), and Render's live worker
-- build was confirmed at 27d04a3 on 2026-12-10, with its logs showing clean
-- idle v2 claims. No other code calls the legacy function.
--
-- DROP-side DDL uses IF EXISTS (CLAUDE.md §6).

drop function if exists public.claim_pending_meeting();
