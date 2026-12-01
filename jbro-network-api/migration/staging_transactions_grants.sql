-- These grants only apply to the server login's private API role.
GRANT SELECT, INSERT, UPDATE ON jbro_network_staging.reward_deals,
  jbro_network_staging.reward_settlements, jbro_network_staging.reward_contracts,
  jbro_network_staging.deal_rooms, jbro_network_staging.deal_sale_contracts,
  jbro_network_staging.deal_execution_events TO jbro_network_staging_api;
GRANT SELECT, INSERT ON jbro_network_staging.reward_contributors,
  jbro_network_staging.reward_receipts, jbro_network_staging.reward_contract_assents,
  jbro_network_staging.deal_sale_assents, jbro_network_staging.promo_fee_coupons
  TO jbro_network_staging_api;
GRANT INSERT ON jbro_network_staging.reward_audit, jbro_network_staging.deal_room_audit
  TO jbro_network_staging_api;
GRANT USAGE ON SEQUENCE jbro_network_staging.reward_deals_id_seq,
  jbro_network_staging.reward_contributors_id_seq, jbro_network_staging.reward_receipts_id_seq,
  jbro_network_staging.reward_settlements_id_seq, jbro_network_staging.reward_audit_id_seq,
  jbro_network_staging.reward_contracts_id_seq, jbro_network_staging.reward_contract_assents_id_seq,
  jbro_network_staging.deal_rooms_id_seq, jbro_network_staging.deal_sale_contracts_id_seq,
  jbro_network_staging.deal_sale_assents_id_seq, jbro_network_staging.deal_execution_events_id_seq,
  jbro_network_staging.deal_room_audit_id_seq, jbro_network_staging.promo_fee_coupons_id_seq
  TO jbro_network_staging_api;

DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'reward_deals', 'reward_settlements', 'reward_contracts', 'deal_rooms',
    'deal_sale_contracts', 'deal_execution_events', 'reward_contributors',
    'reward_receipts', 'reward_contract_assents', 'deal_sale_assents', 'promo_fee_coupons'
  ] LOOP
    EXECUTE format('CREATE POLICY transactions_api ON jbro_network_staging.%I TO jbro_network_staging_api USING (true) WITH CHECK (true)', table_name);
  END LOOP;
  CREATE POLICY transactions_audit ON jbro_network_staging.reward_audit
    FOR INSERT TO jbro_network_staging_api WITH CHECK (true);
  CREATE POLICY transactions_audit ON jbro_network_staging.deal_room_audit
    FOR INSERT TO jbro_network_staging_api WITH CHECK (true);
END
$policies$;
