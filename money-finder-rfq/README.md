# JBRO RFQ collector

The scheduled collector reads only public Atom/RSS feeds recorded in
`mf_rfq_source_registry` with both `enabled = true` and
`terms_status = 'approved'`. It stores public record IDs, titles,
same-host canonical links, and publication dates in Supabase. It never
submits offers, downloads attachments, or stores buyer contact details.

## Add a source

1. Confirm the feed is publicly accessible and its terms permit read-only
   automated collection for internal commercial review.
2. Create a source registry row with a stable lowercase ID, HTTPS feed URL,
   exact feed hostname, the terms URL, and a concise access basis.
3. Keep `enabled = false` and `terms_status = 'review'` until the review is
   complete. Enable only after the terms allow this use.
4. The collector accepts Atom and RSS 2.0. Feed links must use HTTPS and the
   registered host; query strings and fragments are removed from record URLs.
5. Public records enter the review route. Supplier outreach and offers are
   always a separate, human-approved action.

The only source pre-registered in this migration is NetROQ. Other sites must
not be scraped or added until their feed access and terms are verified.
