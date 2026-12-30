# Verified PDF copies in an EU bucket

The private media reader for web and Android can select verified copies of specific PDF revisions. It does not migrate files. This is disabled unless explicitly activated. No global bucket change is required. iOS, photos, uploads, exports and generic media reads keep the existing signer.

## Preparation

- Require active membership and fresh, revocable D1 media grants. Maintain exclusive storage controls until all signed URLs expire. Never enable this for a mutable copy. Do not rely on the preflight alone to guarantee immutability.
- Independently verify the source and destination bytes, object names, sizes, media types and ETags. The copy must use the exact same key, have a single-part ETag, and be stored in a private EU bucket without public domains. Verify CORS for authorized web reads.
- The private D1 media Worker can send a revision proof to the authorized server by setting PLAN_PDF_EU_MODE to active. This adds no field to public responses. Roll out the Worker first. Each revision proof is the lowercase SHA-256 hex of the UTF-8 bytes of JSON.stringify([1,prepared.manifest.binding,selection.uploaded_at,selection.revision_number]).
- Build the private index offline from the verified records. Use pdfPin in vercel-app/lib/plan-pdf-eu.ts with the destination account and bucket and the exact authorized org, site, plan id, assetId, key, ref and revision proof. Each entry is pin:etag:size with an unquoted lowercase hex ETag and decimal length in bytes. Separate entries with commas and no whitespace. Never publish the inventory.
- Provide the server with PLAN_PDF_EU_ACCOUNT, PLAN_PDF_EU_BUCKET, PLAN_PDF_EU_INDEX and bucket-specific read-only PLAN_PDF_EU_ACCESS_KEY and PLAN_PDF_EU_SECRET. These must be independent of the legacy credentials. Set PLAN_PDF_EU_MODE to active on the server only after validating the protected preview and the controller prerequisites.

## Checks and rollback

Confirm that an approved revision returns a short-lived URL for the EU origin. Confirm that a revoked user cannot obtain one. Unlisted revisions keep their authorized original. For a selected revision a failed conditional HEAD or inconsistent metadata rejects the batch without signing a fallback for that revision. Missing proof or invalid configuration also rejects the batch. Set the server mode to off first to return to the original signer, then disable proofs on the private Worker. Keep original objects intact.
