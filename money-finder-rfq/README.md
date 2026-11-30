# JBRO RFQ collector

The scheduled collector reads only enabled public feeds whose
`mf_rfq_source_registry.terms_status` is `approved`.

- NetROQ: public Atom feed with conditional requests.
- OROBO is disabled after its RSS endpoint returned HTTP 402. Scheduled runs skip it.
- The collector stores public RFQ metadata and available qualification fields. No buyer contact details are retained.
- Imported records receive a qualification row and a human-review route.
  Expired records are excluded; records without deadline or destination stay
  lower-priority review items. Existing human decisions are not overwritten.
- Each source records its last success, last error, failure streak and poll
  count. A failed source fails the workflow and leaves its cursor unchanged.
- No offers or supplier messages are sent by the collector.

## Add a source

1. Confirm that access is free and that a publicly documented feed/API and its terms allow read-only
   automated collection for internal commercial review.
2. Add the HTTPS endpoint and exact host to `mf_rfq_source_registry`.
3. Keep the source disabled and in `review` until access terms are confirmed.
4. The collector supports Atom/RSS feeds and OROBO's incremental JSON API.
   Other JSON formats need a reviewed adapter before activation.

No public-sector tender sources are enabled. Supplier outreach remains a
separate, human-approved action.
