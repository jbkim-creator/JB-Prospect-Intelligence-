GRANT SELECT, INSERT, UPDATE ON
  jbro_network_staging.closing_desk_cases, jbro_network_staging.trade_match_lines
  TO jbro_network_staging_api;
GRANT USAGE ON SEQUENCE
  jbro_network_staging.closing_desk_cases_id_seq, jbro_network_staging.trade_match_lines_id_seq
  TO jbro_network_staging_api;
CREATE POLICY staging_operations ON jbro_network_staging.closing_desk_cases
  TO jbro_network_staging_api USING (true) WITH CHECK (true);
CREATE POLICY staging_operations ON jbro_network_staging.trade_match_lines
  TO jbro_network_staging_api USING (true) WITH CHECK (true);
