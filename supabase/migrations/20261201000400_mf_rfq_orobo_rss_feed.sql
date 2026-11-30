-- Use OROBO's documented public RFQ RSS feed after the changes API returned HTTP 402.
update public.mf_rfq_source_registry
set feed_url = 'https://orobo.co/ausschreibungen/feed.xml?lang=en',
    access_basis = 'Official public RFQ RSS feed; read-only polling with attribution to OROBO; no buyer identity retained.',
    updated_at = now()
where source = 'orobo';
