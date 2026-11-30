-- Retire the OROBO feed after HTTP 402 on the documented endpoint.
update public.mf_rfq_source_registry
set enabled = false,
    access_basis = 'Disabled after HTTP 402. JBRO uses free RFQ sources only.',
    updated_at = now()
where source = 'orobo' and enabled;
