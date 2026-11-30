-- Use the exact public RSS URL shown in OROBO's integration documentation.
update public.mf_rfq_source_registry
set feed_url = 'https://orobo.co/feeds/ausschreibungen.xml?lang=en',
    access_basis = 'Official public RFQ RSS feed; read-only polling with attribution to OROBO; no buyer identity retained.',
    updated_at = now()
where source = 'orobo';
