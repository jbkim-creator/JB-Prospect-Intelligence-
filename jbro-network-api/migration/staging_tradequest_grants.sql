GRANT SELECT, INSERT, UPDATE ON jbro_network_staging.tradequest_missions,
  jbro_network_staging.tradequest_claims TO jbro_network_staging_api;
GRANT SELECT, INSERT ON jbro_network_staging.tradequest_xp_ledger TO jbro_network_staging_api;
GRANT USAGE ON SEQUENCE jbro_network_staging.tradequest_missions_id_seq,
  jbro_network_staging.tradequest_claims_id_seq,
  jbro_network_staging.tradequest_xp_ledger_id_seq TO jbro_network_staging_api;
CREATE POLICY staging_tradequest ON jbro_network_staging.tradequest_missions
  TO jbro_network_staging_api USING (true) WITH CHECK (true);
CREATE POLICY staging_tradequest ON jbro_network_staging.tradequest_claims
  TO jbro_network_staging_api USING (true) WITH CHECK (true);
CREATE POLICY staging_tradequest_read ON jbro_network_staging.tradequest_xp_ledger
  FOR SELECT TO jbro_network_staging_api USING (true);
CREATE POLICY staging_tradequest_credit ON jbro_network_staging.tradequest_xp_ledger
  FOR INSERT TO jbro_network_staging_api WITH CHECK (true);
