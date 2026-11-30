-- Phase 11: separate, opt-in approval of a saved account settlement receipt.
-- No ledger mutation, payment request, balance calculation, or automatic submission.
BEGIN;
DO $$ BEGIN
 IF to_regclass('public.expenses') IS NULL OR to_regclass('public.team_members') IS NULL
 OR to_regprocedure('public.erp_preparing_stage_approval_access_v1(text,text)') IS NULL THEN
  RAISE EXCEPTION 'Install the Expenses module and Signature Approval phases 1–10 first.';
 END IF;
END $$;
LOCK TABLE public.app_pages IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.app_pages(page_key,page_name,route_path,module_name,sort_order,is_active,is_assignable,visible_in_sidebar)
SELECT 'expense-settlement-approvals','Expense Settlement Approvals','/next/expenses/approval','Approvals',996,true,true,false
WHERE NOT EXISTS(SELECT 1 FROM public.app_pages WHERE page_key='expense-settlement-approvals');
DO $$ BEGIN
 IF (SELECT count(*) FROM public.app_pages WHERE page_key='expense-settlement-approvals'
 AND route_path='/next/expenses/approval' AND is_active IS TRUE AND is_assignable IS TRUE AND visible_in_sidebar IS FALSE)<>1 THEN
  RAISE EXCEPTION 'Conflicting Expense Settlement Approvals page configuration.';
 END IF;
END $$;
INSERT INTO erp_approvals_private.settings_actions(action_key,title,module_label,display_order)
VALUES('expenses.settlement','Account settlement','Expenses',60)
ON CONFLICT(action_key) DO NOTHING;

-- Never authorize a record using the historical fuzzy name-based expense matcher.
-- The stored user_id must match a member primary key or one unique employee code.
CREATE OR REPLACE FUNCTION erp_approvals_private.expense_settlement_owner_v1(p_user text)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN nullif(btrim(p_user),'') IS NULL THEN NULL
  ELSE (SELECT CASE WHEN count(*)=1 THEN min(m.id::text) END FROM public.team_members m WHERE m.id::text=p_user OR m.employee_code::text=p_user) END
$$;

CREATE OR REPLACE FUNCTION erp_approvals_private.expense_settlement_role_v1(p_actor text,p_role text,p_write boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE route text; features text[];
BEGIN
 IF NOT coalesce(p_actor ~ '^[A-Za-z0-9_-]{1,128}$' AND p_role IN ('own','review'),false) THEN RETURN false; END IF;
 IF p_role='own' THEN route:='/next/expenses'; features:=ARRAY['expenses.view','expenses.settle','expenses.export','expenses.screenshot'];
 ELSE route:='/next/expenses/users'; features:=ARRAY['expenses.users.view','expenses.users.export']; END IF;
 RETURN erp_approvals_private.review_grants_v1(p_actor,features)
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE
  AND p.route_path=route AND lower(btrim(g.access_level::text)) IN ('view','edit','admin'))
 AND EXISTS (SELECT 1 FROM public.team_member_page_access g JOIN public.app_pages p ON p.id::text=g.page_id::text
  WHERE g.team_member_id::text=p_actor AND g.is_enabled IS TRUE AND p.is_active IS TRUE AND p.is_assignable IS TRUE
   AND p.page_key='expense-settlement-approvals' AND p.route_path='/next/expenses/approval'
   AND lower(btrim(g.access_level::text)) IN ('view','edit','admin')
   AND (p_write IS NOT TRUE OR lower(btrim(g.access_level::text)) IN ('edit','admin')));
END $$;
CREATE OR REPLACE FUNCTION erp_approvals_private.expense_settlement_access_v1(p_actor text,p_owner text,p_write boolean)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(p_owner ~ '^[A-Za-z0-9_-]{1,128}$',false)
 AND erp_approvals_private.expense_settlement_role_v1(p_actor,CASE WHEN p_actor=p_owner THEN 'own' ELSE 'review' END,p_write)
$$;
CREATE OR REPLACE FUNCTION public.erp_expense_settlement_approval_access_v1(p_actor text,p_role text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT erp_approvals_private.expense_settlement_role_v1(p_actor,p_role,false)
$$;

-- Bind exactly the saved receipt, not the employee's changing live balance.
-- Attachment references are bound, not cryptographic hashes of image bytes.
CREATE OR REPLACE FUNCTION erp_approvals_private.expense_settlement_source_v1(p_expense text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE raw jsonb; owner_id text; in_amount text; out_amount text;
BEGIN
 SELECT to_jsonb(e) INTO raw FROM public.expenses e WHERE e.id::text=p_expense;
 IF raw IS NULL OR regexp_replace(lower(coalesce(raw->>'reason','')),'[^a-z0-9]','','g')<>'settledmyaccount' THEN RETURN NULL; END IF;
 owner_id:=erp_approvals_private.expense_settlement_owner_v1(raw->>'user_id');
 in_amount:=coalesce(raw->>'cash_in','0'); out_amount:=coalesce(raw->>'cash_out','0');
 IF owner_id IS NULL OR in_amount !~ '^[0-9]{1,16}([.][0-9]{1,24})?$' OR out_amount !~ '^[0-9]{1,16}([.][0-9]{1,24})?$' THEN RETURN NULL; END IF;
 IF in_amount::numeric>0 AND out_amount::numeric>0 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('reportKind','saved-expense-settlement-v1','expenseId',p_expense,
  'sourceOwner',owner_id,'storedUserId',raw->>'user_id','memberName',raw->>'team_member_name',
  'date',raw->>'expense_date','createdAt',coalesce(raw->>'notion_created_time',raw->>'created_at'),
  'reason',raw->>'reason','fundsType',raw->>'funds_type','settledBy',raw->>'from_location','recipient',raw->>'to_location',
  'cashIn',in_amount,'cashOut',out_amount,'receipt',coalesce(nullif(raw->>'receipt_number',''),nullif(raw->>'orders_raw',''),raw->>'orders_names'),
  'receiptRaw',raw->'orders_raw','receiptNames',raw->'orders_names','screenshots',coalesce(raw->'screenshot',raw->'files_media'));
END $$;

-- Only the owner may browse their own settlement history; reviewers navigate
-- to assigned requests from Approvals Center. No raw attachments, aliases or
-- other employee data are serialized in this list.
CREATE OR REPLACE FUNCTION public.erp_expense_settlement_approval_list_v1(p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE output jsonb;
BEGIN
 IF NOT erp_approvals_private.expense_settlement_role_v1(p_actor,'own',false) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('expenseId',q.doc->>'expenseId','date',q.doc->>'date','createdAt',q.doc->>'createdAt',
  'fundsType',q.doc->>'fundsType','cashIn',q.doc->>'cashIn','cashOut',q.doc->>'cashOut','receipt',q.doc->>'receipt') ORDER BY q.doc->>'createdAt' DESC,q.doc->>'expenseId' DESC),'[]'::jsonb)
 INTO output FROM (
  SELECT erp_approvals_private.expense_settlement_source_v1(e.id::text) AS doc
  FROM public.expenses e
  WHERE e.user_id::text IN (p_actor,(SELECT m.employee_code::text FROM public.team_members m WHERE m.id::text=p_actor))
    AND erp_approvals_private.expense_settlement_owner_v1(e.user_id::text)=p_actor
    AND regexp_replace(lower(coalesce(e.reason::text,'')),'[^a-z0-9]','','g')='settledmyaccount'
  ORDER BY e.notion_created_time DESC NULLS LAST,e.id::text DESC LIMIT 100
 ) q WHERE q.doc IS NOT NULL;
 RETURN jsonb_build_object('ok',true,'items',output);
END $$;

CREATE OR REPLACE FUNCTION public.erp_expense_settlement_approval_v1(
 p_expense text,p_actor text,p_actor_name text,p_operation text,
 p_request text DEFAULT NULL,p_revision text DEFAULT NULL,p_signature text DEFAULT NULL,
 p_decision text DEFAULT NULL,p_reason text DEFAULT NULL,p_confirmed boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a constant text:='expenses.settlement';
 r erp_approvals_private.requests%ROWTYPE; doc jsonb; policy jsonb; result jsonb; details jsonb;
 subject text; owner_id text; revision text; signature_id text; can_write boolean; can_submit boolean; can_act boolean;
 cert jsonb; signer_count int; n int; approvers jsonb;
BEGIN
 IF NOT coalesce(p_expense ~ '^[A-Za-z0-9_-]{1,128}$' AND p_operation IN ('read','submit','decide','certificate','center'),false)
 OR NOT erp_approvals_private.valid_actor_v1(p_actor,p_actor_name) THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
 -- Require an explicit pilot access and an eligible source role even before resolving a receipt.
 IF NOT (erp_approvals_private.expense_settlement_role_v1(p_actor,'own',false) OR erp_approvals_private.expense_settlement_role_v1(p_actor,'review',false)) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 subject:='expense-settlement:'||p_expense;
 -- Serialize electronic decisions only. Existing ledger rows are read/locked, never written.
 IF p_operation IN ('submit','decide') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('erp-expense-settlement:'||subject,0));
  PERFORM 1 FROM public.expenses WHERE id::text=p_expense FOR SHARE;
 END IF;
 doc:=erp_approvals_private.expense_settlement_source_v1(p_expense);
 owner_id:=doc->>'sourceOwner';
 IF doc IS NULL OR NOT erp_approvals_private.expense_settlement_access_v1(p_actor,owner_id,p_operation IN ('submit','decide')) THEN RETURN erp_approvals_private.error_v1('not_found'); END IF;
 IF p_operation='center' THEN
  -- Metadata check for a specific historical cycle; never exposes a form or ink.
  IF p_request !~ '^[1-9][0-9]{0,18}$' OR p_request IS NULL THEN RETURN erp_approvals_private.error_v1('invalid_request'); END IF;
  IF NOT EXISTS(SELECT 1 FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject AND q.owner_member_id=owner_id
    AND (q.owner_member_id=p_actor OR EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=q.id AND z.member_id=p_actor))) THEN
   RETURN erp_approvals_private.error_v1('not_found');
  END IF;
  SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.id::text=p_request AND q.action_key=a AND q.subject_key=subject;
  RETURN jsonb_build_object('ok',true,'stale',r.superseded_at IS NULL AND r.status IN ('pending','approved')
   AND r.document_revision<>erp_approvals_private.revision_v1(r.owner_member_id,doc));
 END IF;
 SELECT * INTO r FROM erp_approvals_private.requests q WHERE q.action_key=a AND q.subject_key=subject AND q.superseded_at IS NULL;
 IF (r.id IS NULL AND p_actor<>owner_id) OR (r.id IS NOT NULL AND (r.owner_member_id<>owner_id OR (p_actor<>owner_id AND NOT EXISTS(SELECT 1 FROM erp_approvals_private.assignments z WHERE z.request_id=r.id AND z.member_id=p_actor)))) THEN
  RETURN erp_approvals_private.error_v1('not_found');
 END IF;
 IF NOT erp_approvals_private.valid_document_v1(owner_id,doc) THEN RETURN erp_approvals_private.error_v1('invalid_document'); END IF;
 revision:=erp_approvals_private.revision_v1(owner_id,doc);
 can_write:=erp_approvals_private.expense_settlement_access_v1(p_actor,owner_id,true);
 -- Only a new request reads the current rule. In-flight cycles keep the exact
 -- original reviewer list even if administrators later turn the rule off.
 IF r.id IS NULL THEN
  policy:=erp_approvals_private.settings_current_v1(a);
 ELSE policy:=r.workflow_snapshot; END IF;
 can_submit:=can_write AND owner_id=p_actor AND
   (CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false)
      ELSE r.status='returned' OR (r.status IN ('pending','approved') AND r.document_revision<>revision) END);
 can_act:=can_write AND r.id IS NOT NULL AND r.status='pending'
   AND r.document_revision=revision AND erp_approvals_private.can_decide_v1(r.id,p_actor);
 SELECT id::text INTO signature_id FROM erp_signatures_private.versions WHERE member_id=p_actor ORDER BY id DESC LIMIT 1;
 IF p_operation='submit' THEN
  IF NOT can_submit OR p_confirmed IS NOT TRUE OR p_revision IS DISTINCT FROM revision OR p_request IS DISTINCT FROM r.id::text THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  approvers:=policy->'approvers';
  -- A configured but inaccessible approver would strand any new cycle.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(approvers) z WHERE NOT erp_approvals_private.expense_settlement_access_v1(z->>'memberId',owner_id,true)) THEN
   RETURN erp_approvals_private.error_v1('approver_access_required');
  END IF;
  IF r.id IS NULL THEN
   policy:=jsonb_build_object('mode',policy->>'mode','approvers',approvers,'policyRevision',policy->>'revision');
  END IF;
  RETURN public.erp_approval_start_v1(a,subject,owner_id,p_actor,p_actor_name,doc,policy,r.id::text,
   CASE WHEN r.id IS NULL OR r.status='returned' THEN 'submit' ELSE 'reconcile' END);
 ELSIF p_operation='decide' THEN
  IF NOT can_act OR p_request IS DISTINCT FROM r.id::text OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN public.erp_approval_decide_v1(p_request,a,subject,p_actor,p_actor_name,p_decision,p_reason,p_confirmed,p_revision,p_signature,owner_id,doc);
 ELSIF p_operation='certificate' THEN
  IF r.id IS NULL OR r.status<>'approved' OR r.document_revision<>revision OR p_revision IS DISTINCT FROM revision THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  SELECT count(*) INTO n FROM erp_approvals_private.assignments z WHERE z.request_id=r.id;
  SELECT count(*),jsonb_agg(jsonb_build_object('name',d.actor_name,'decidedAt',d.decided_at,'version',d.signature_version_id::text,
    'ordinal',z.ordinal,'png',v.png_base64,'digest',d.signature_sha256) ORDER BY z.ordinal)
   INTO signer_count,cert FROM erp_approvals_private.decisions d
   JOIN erp_approvals_private.assignments z ON z.request_id=d.request_id AND z.member_id=d.actor_member_id
   JOIN erp_signatures_private.versions v ON v.id=d.signature_version_id AND v.member_id=d.actor_member_id AND v.sha256=d.signature_sha256
   WHERE d.request_id=r.id AND d.decision='approve' AND d.document_revision=r.document_revision;
  IF signer_count<>(CASE WHEN r.workflow_mode='single' THEN 1 ELSE n END) OR signer_count<1 THEN RETURN erp_approvals_private.error_v1('forbidden_or_stale'); END IF;
  RETURN jsonb_build_object('ok',true,'document',doc,'certificate',jsonb_build_object('orderNumber',p_expense,'actionKey',a,
    'cycle',r.cycle_number,'mode',r.workflow_mode,'closedAt',r.closed_at,'revision',revision,'signatures',cert));
 END IF;
 IF r.id IS NOT NULL THEN
  result:=public.erp_approval_get_v1(r.id::text,a,subject,p_actor,false,false,owner_id,doc);
  IF result->>'ok'<>'true' THEN RETURN result; END IF;
  details:=result->'request';
 END IF;
 RETURN jsonb_build_object('ok',true,'document',doc,'currentRevision',revision,
  'ruleEnabled',CASE WHEN r.id IS NULL THEN coalesce((policy->>'requireSignature')::boolean,false) ELSE true END,
  'request',details,'canSubmit',can_submit,'canAct',can_act,'signatureVersion',CASE WHEN can_act THEN signature_id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION erp_approvals_private.expense_settlement_owner_v1(text),erp_approvals_private.expense_settlement_role_v1(text,text,boolean),erp_approvals_private.expense_settlement_access_v1(text,text,boolean),erp_approvals_private.expense_settlement_source_v1(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.erp_expense_settlement_approval_access_v1(text,text),public.erp_expense_settlement_approval_list_v1(text),public.erp_expense_settlement_approval_v1(text,text,text,text,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erp_expense_settlement_approval_access_v1(text,text),public.erp_expense_settlement_approval_list_v1(text),public.erp_expense_settlement_approval_v1(text,text,text,text,text,text,text,text,text,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
