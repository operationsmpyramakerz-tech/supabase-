-- ERP Signature Foundation V1. Run in the ERP Supabase SQL editor.
-- Existing account and order tables are not changed.
BEGIN;

CREATE SCHEMA IF NOT EXISTS erp_signatures_private;
REVOKE ALL ON SCHEMA erp_signatures_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS erp_signatures_private.versions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id text NOT NULL CHECK (member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    png_base64 text NOT NULL CHECK (length(png_base64) BETWEEN 100 AND 300000 AND png_base64 ~ '^[A-Za-z0-9+/]+={0,2}$'),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    method text NOT NULL CHECK (method IN ('draw', 'upload')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS erp_signature_member_version_idx ON erp_signatures_private.versions(member_id, id DESC);

-- The rows are snapshots. No replacement may mutate or remove an old version.
ALTER TABLE erp_signatures_private.versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp_signatures_private.versions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA erp_signatures_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS erp_signatures_private.password_attempts (
    member_id text PRIMARY KEY CHECK (member_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempt_count integer NOT NULL CHECK (attempt_count >= 0)
);
ALTER TABLE erp_signatures_private.password_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE erp_signatures_private.password_attempts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.erp_signature_current_v1(p_member_id text, p_include_image boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE v_current erp_signatures_private.versions%ROWTYPE;
BEGIN
    IF p_member_id IS NULL OR p_member_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
        RAISE EXCEPTION 'Invalid signature member';
    END IF;
    SELECT * INTO v_current FROM erp_signatures_private.versions
        WHERE member_id = p_member_id ORDER BY id DESC LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('version', NULL, 'created_at', NULL, 'method', NULL); END IF;
    RETURN jsonb_build_object(
        'version', v_current.id::text,
        'created_at', v_current.created_at,
        'method', v_current.method,
        'png', CASE WHEN p_include_image IS TRUE THEN v_current.png_base64 ELSE NULL END
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_signature_attempt_v1(p_member_id text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE v_attempt erp_signatures_private.password_attempts%ROWTYPE;
BEGIN
    IF p_member_id IS NULL OR p_member_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
        RAISE EXCEPTION 'Invalid signature member';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-attempt:' || p_member_id, 0));
    SELECT * INTO v_attempt FROM erp_signatures_private.password_attempts WHERE member_id = p_member_id;
    IF NOT FOUND OR v_attempt.window_started_at <= clock_timestamp() - interval '15 minutes' THEN
        INSERT INTO erp_signatures_private.password_attempts(member_id, window_started_at, attempt_count)
        VALUES(p_member_id, clock_timestamp(), 1)
        ON CONFLICT (member_id) DO UPDATE SET window_started_at = EXCLUDED.window_started_at, attempt_count = 1;
        RETURN true;
    END IF;
    IF v_attempt.attempt_count >= 8 THEN RETURN false; END IF;
    UPDATE erp_signatures_private.password_attempts SET attempt_count = attempt_count + 1 WHERE member_id = p_member_id;
    RETURN true;
END;
$$;

-- Caller must be the authenticated Next server service role. The server
-- verifies the password on replacement; this transaction rejects stale writes
-- and concurrent first-time submissions so neither can silently replace ink.
CREATE OR REPLACE FUNCTION public.erp_signature_save_v1(
    p_member_id text, p_expected_version text, p_png text, p_digest text, p_method text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE v_current bigint; v_new erp_signatures_private.versions%ROWTYPE;
BEGIN
    IF p_member_id IS NULL OR p_member_id !~ '^[A-Za-z0-9_-]{1,128}$' THEN
        RAISE EXCEPTION 'Invalid signature member';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('erp-signature-version:' || p_member_id, 0));
    SELECT id INTO v_current FROM erp_signatures_private.versions WHERE member_id = p_member_id ORDER BY id DESC LIMIT 1;
    IF v_current::text IS DISTINCT FROM p_expected_version THEN
        RETURN jsonb_build_object('conflict', true);
    END IF;
    INSERT INTO erp_signatures_private.versions(member_id, png_base64, sha256, method)
    VALUES (p_member_id, p_png, p_digest, p_method)
    RETURNING * INTO v_new;
    RETURN jsonb_build_object('version', v_new.id::text, 'created_at', v_new.created_at, 'method', v_new.method);
END;
$$;

REVOKE ALL ON FUNCTION public.erp_signature_current_v1(text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_signature_attempt_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.erp_signature_save_v1(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_signature_current_v1(text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.erp_signature_attempt_v1(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.erp_signature_save_v1(text, text, text, text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
